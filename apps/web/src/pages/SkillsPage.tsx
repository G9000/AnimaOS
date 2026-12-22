import { useEffect, useState, type ReactNode } from 'react';
import { DaemonHttpError } from '@animaos/sdk';
import type { Skill, SkillDraftProposer, SkillFile } from '@animaos/sdk';

import { PhosphorIcon } from '../components/PhosphorIcon';
import { SkillDraftCard } from '../components/skills/SkillDraftCard';
import { SkillSupportingFiles } from '../components/skills/SkillSupportingFiles';
import {
  SkillEditor,
  type SkillEditorValue,
} from '../components/skills/SkillEditor';
import { COMPANION_UNREACHABLE, formatWhen } from '../lib/approvals';
import { daemon } from '../lib/daemon-api';
import {
  EDIT_NEEDS_REVIEW,
  FILE_PROBLEM_FIX,
  REVIEW_WARNING,
  STATUS_LABELS,
  invisibleNote,
  moreFileDraftsNote,
  revealInvisible,
  skillExistsProblem,
  splitFileDrafts,
} from '../lib/skills';
import { mergedSkill, skillReview } from '../lib/skill-review';
import { useSkills } from '../hooks/useSkills';

export interface SkillsPageProps {
  /** `LiveState.skillsVersion`. */
  version: number;
  /** `LiveState.epoch`. */
  epoch: number;
  online: boolean;
  onOpenSession: (proposer: SkillDraftProposer) => void;
  /** How the companion learns from finished tasks: its review switch and
   *  the task reviews that propose skills. */
  learning?: ReactNode;
  /** Pending draft count for the Settings navigation badge. */
  onPendingCountChange?: (count: number) => void;
}

type Editing = {
  skill: Skill | null;
  initial?: SkillEditorValue;
  expectedHash?: string;
  note?: string;
};
type Review = { skill: Skill; file: SkillFile; note: string | null };

/** Shown when a save is refused (409) while a file draft waits in the folder
 *  it would write to. */
const FILE_UNREVIEWED_HINT =
  'It is listed under New skills to keep as a draft found in the skills folder.';

/** Spec §15.4: skills with switches and status, drafts with a diff and
 *  Approve / Edit / Reject, an editor with a preview, New, Delete, and
 *  Import. */
export function SkillsPage({
  version,
  epoch,
  online,
  onOpenSession,
  learning = null,
  onPendingCountChange,
}: SkillsPageProps) {
  const view = useSkills({ version, epoch, enabled: online });
  useEffect(() => {
    onPendingCountChange?.(online && view.loaded ? view.pending.length : 0);
  }, [online, view.loaded, view.pending.length, onPendingCountChange]);
  // Task reviews belong to the companion, so they show even when the
  // skills folder cannot be read.
  const learningSection = learning && (
    <section
      className="sk-section skills-section skills-learning"
      aria-labelledby="skills-learning"
    >
      <div className="sk-section-head">
        <div className="sk-section-text">
          <h2 id="skills-learning" className="sk-section-title">
            How it learns
          </h2>
          <p className="sk-section-desc">
            After a task it can look back and suggest skills or facts. Nothing
            changes until you approve it.
          </p>
        </div>
      </div>
      {learning}
    </section>
  );
  const [editing, setEditing] = useState<Editing | null>(null);
  const [review, setReview] = useState<Review | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // The folder of the last save, for the hint when it was refused.
  const [savedSlug, setSavedSlug] = useState<string | null>(null);

  // A new action does not keep showing the last one's notice.
  const begin = () => {
    setNotice(null);
    setSavedSlug(null);
  };
  const detailOf = async (skill: Skill) => {
    begin();
    try {
      return await daemon.skill(skill.slug);
    } catch (caught) {
      setNotice(
        caught instanceof DaemonHttpError
          ? caught.message
          : COMPANION_UNREACHABLE,
      );
      return null;
    }
  };
  const edit = async (skill: Skill) => {
    const detail = await detailOf(skill);
    if (!detail) return;
    // Saving would approve whatever is in the editor: a file that changed
    // since the owner approved it, or that has a problem, is reviewed first.
    if (
      detail.file &&
      (detail.file.problem !== null ||
        detail.file.hash !== (detail.skill?.approvedHash ?? skill.approvedHash))
    ) {
      setEditing(null);
      setReview({ skill, file: detail.file, note: EDIT_NEEDS_REVIEW });
      return;
    }
    setEditing({
      skill,
      ...(detail.file
        ? {}
        : {
            note: 'The skill folder is missing. Saving will recreate these instructions with no supporting files.',
          }),
      initial: {
        slug: skill.slug,
        name: skill.name,
        description: skill.description,
        body: detail.file?.body ?? '',
        files: detail.file ? detail.file.files : [],
      },
    });
  };
  const merge = async (source: Skill, target: Skill) => {
    begin();
    try {
      const [from, into] = await Promise.all([daemon.skill(source.slug), daemon.skill(target.slug)]);
      const initial = mergedSkill(source, target, from, into);
      setEditing({ skill: target, expectedHash: target.approvedHash, initial,
        note: 'Review the combined instructions for ' + target.name + '. After saving, you can archive ' + source.name + ' separately.' });
    } catch (error) {
      setNotice(error instanceof Error ? error.message : COMPANION_UNREACHABLE);
    }
  };
  const [openedAt] = useState(Date.now);
  const maintenance = online ? skillReview(view.skills, openedAt) : [];
  const openReview = async (skill: Skill) => {
    const detail = await detailOf(skill);
    if (detail?.file) setReview({ skill, file: detail.file, note: null });
  };

  const reviewed = review && {
    name: revealInvisible(review.file.name ?? ''),
    description: revealInvisible(review.file.description ?? ''),
    body: revealInvisible(review.file.body ?? ''),
  };
  const reviewNote =
    reviewed &&
    invisibleNote(
      reviewed.name.count + reviewed.description.count + reviewed.body.count,
    );
  const shown = splitFileDrafts(view.pending);
  const moreFiles = moreFileDraftsNote(shown.hidden);
  const error = view.error ?? notice;
  // A save refused while a file draft waits in its folder: say where it is.
  const unreviewedFile =
    view.errorStatus === 409 &&
    savedSlug !== null &&
    view.pending.some((draft) => draft.id === `file:${savedSlug}`);

  if (view.unavailable) {
    return (
      <div className="skills-page">
        <p className="skills-empty" role="status">
          {view.unavailable}
        </p>
        {learningSection}
      </div>
    );
  }

  return (
    <div className="skills-page">
      {error && (
        <p className="skills-error" role="alert">
          {error}
          {unreviewedFile && ` ${FILE_UNREVIEWED_HINT}`}
        </p>
      )}
      {view.pending.length > 0 && (
        <section className="skills-section skills-pending" aria-label="New skills to keep">
          {shown.shown.map((draft) => (
            <SkillDraftCard
              key={draft.id}
              draft={draft}
              onApprove={(target, approval) => {
                begin();
                return view.approveDraft(target, approval);
              }}
              onReject={(target) => {
                begin();
                return view.rejectDraft(target);
              }}
              onOpenSession={onOpenSession}
            />
          ))}
          {moreFiles && <p className="skills-empty">{moreFiles}</p>}
        </section>
      )}
      {maintenance.length > 0 && (
        <section className="sk-section skills-section" aria-label="Skill maintenance">
          <h2 className="sk-section-title">Review learned skills</h2>
          {maintenance.map(({ skill, stale, match, identical }) => (
            <div key={skill.slug} className="settings-item">
              <div className="settings-item-text">
                <strong>{revealInvisible(skill.name).text}</strong>
                <small>{skill.lastUsedAtMs ? 'Last used ' + new Date(skill.lastUsedAtMs).toLocaleDateString() : 'No recorded use'}
                  {stale && ' · Inactive for over 30 days'}
                  {match && ' · ' + (identical ? 'Matching instructions in ' : 'Similar description to ') + revealInvisible(match.name).text}
                  {!skill.enabled && ' · Disabled'}</small>
              </div>
              {match && <button type="button" className="studio-tool-button" onClick={() => void merge(skill, match)}>
                Review merge into {revealInvisible(match.name).text}
              </button>}
              <button type="button" className="studio-tool-button" onClick={() => void view.setEnabled(skill, !skill.enabled)}>
                {skill.enabled ? 'Archive' : 'Restore'}
              </button>
            </div>
          ))}
        </section>
      )}
      <section className="sk-section skills-section" aria-labelledby="skills-list">
        <div className="sk-section-head">
          <div className="sk-section-text">
            <h2 id="skills-list" className="sk-section-title">
              Your skills
            </h2>
            <p className="sk-section-desc">
              Instructions it follows for one kind of task. Type /name in a
              chat to use one.
            </p>
          </div>
          <div className="sk-section-action">
          <button
            type="button"
            className="ui-button is-primary"
            onClick={() => {
              begin();
              setEditing({ skill: null });
            }}
          >
            <PhosphorIcon name="plus" />
            New skill
          </button>
          <label className="ui-button skills-import">
            <PhosphorIcon name="upload" />
            Import SKILL.md
            <input
              type="file"
              accept=".md,text/markdown"
              className="skills-import-input"
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = '';
                if (file) {
                  begin();
                  void view.importFile(file);
                }
              }}
            />
          </label>
          <label className="ui-button skills-import">
            <PhosphorIcon name="folder" size={16} />
            Import skill folder
            <input
              type="file"
              multiple
              {...{ webkitdirectory: '' }}
              className="skills-import-input"
              onChange={(event) => {
                const files = Array.from(event.target.files ?? []);
                event.target.value = '';
                if (files.length) {
                  begin();
                  void view.importFolder(files);
                }
              }}
            />
          </label>
          </div>
        </div>
        {editing && (
          <>
            {editing.note && (
              <p className="skill-draft-warning" role="note">
                {editing.note}
              </p>
            )}
            <SkillEditor
              key={JSON.stringify([editing.skill?.slug, editing.note])}
              initial={editing.initial}
              slugLocked={editing.skill !== null}
              saveLabel="Save skill"
              checkProblem={
                editing.skill === null
                  ? (value) =>
                      view.skills.some((skill) => skill.slug === value.slug)
                        ? skillExistsProblem(value.slug)
                        : null
                  : undefined
              }
              onSave={async (value) => {
                begin();
                setSavedSlug(value.slug);
                const kept = await view.save(value.slug, {
                  ...(editing.expectedHash ? { expectedHash: editing.expectedHash } : {}),
                  name: value.name,
                  description: value.description,
                  body: value.body,
                  ...(value.files !== undefined ? { files: value.files } : {}),
                });
                if (kept) setEditing(null);
                return kept;
              }}
              onCancel={() => setEditing(null)}
            />
          </>
        )}
        {review && reviewed && (
          <section
            className="skill-review"
            aria-label={`Review changes to ${revealInvisible(review.skill.name).text}`}
          >
            <p className="skill-draft-warning" role="note">
              {REVIEW_WARNING}
            </p>
            {review.note && (
              <p className="skill-draft-warning" role="note">
                {review.note}
              </p>
            )}
            {reviewNote && (
              <p className="skill-draft-warning" role="note">
                {reviewNote}
              </p>
            )}
            {review.file.problem ? (
              <>
                <p className="skill-draft-warning" role="note">
                  {review.file.problem}
                </p>
                <p className="skill-draft-warning" role="note">
                  {FILE_PROBLEM_FIX}
                </p>
              </>
            ) : (
              <>
                {reviewed.name.text && <strong>{reviewed.name.text}</strong>}
                {reviewed.description.text && (
                  <p className="skill-draft-description">
                    {reviewed.description.text}
                  </p>
                )}
                <pre className="skill-body">{reviewed.body.text}</pre>
                <SkillSupportingFiles files={review.file.files} />
              </>
            )}
            <div className="skill-actions">
              <button
                type="button"
                className="studio-tool-button"
                disabled={!review.file.hash || review.file.problem !== null}
                onClick={async () => {
                  if (!review.file.hash) return;
                  begin();
                  // Refused (the file changed again, or is gone): read it
                  // again so the review shows what is there now.
                  if (await view.approveChanged(review.skill, review.file.hash))
                    setReview(null);
                  else await openReview(review.skill);
                }}
              >
                Approve this version
              </button>
              <button
                type="button"
                className="studio-tool-button"
                onClick={() => setReview(null)}
              >
                Close
              </button>
            </div>
          </section>
        )}
        {view.loaded && view.skills.length === 0 ? (
          <div className="sk-card">
            <p className="sk-empty">
              No skills yet. Write one, import a SKILL.md, or approve a draft.
            </p>
          </div>
        ) : (
          <div className="sk-card skills-table-wrap">
            <table className="skills-table">
              <thead className="sr-only">
                <tr>
                  <th scope="col">Skill</th>
                  <th scope="col">Last improved</th>
                  <th scope="col">On</th>
                </tr>
              </thead>
              <tbody>
                {view.skills.map((skill) => (
                  <tr key={skill.slug}>
                    <th
                      scope="row"
                      aria-label={revealInvisible(skill.name).text}
                    >
                      <span className="skills-row-head">
                        <span className="skills-row-name">
                          {revealInvisible(skill.name).text}
                        </span>
                        <span
                          className={`sk-badge skills-status skills-status-${skill.status}`}
                        >
                          {STATUS_LABELS[skill.status]}
                        </span>
                      </span>
                      <span className="skills-description">
                        {revealInvisible(skill.description).text}
                      </span>
                      <code className="skills-slug">/{skill.slug}</code>
                      <details className="sk-disclosure skills-row-manage">
                        <summary>Manage</summary>
                        <div className="skill-actions">
                          {skill.status === 'changed' && (
                            <button
                              type="button"
                              className="ui-button"
                              onClick={() => void openReview(skill)}
                            >
                              <PhosphorIcon name="eye" />
                              Review
                            </button>
                          )}
                          <button
                            type="button"
                            className="ui-button"
                            onClick={() => void edit(skill)}
                          >
                            <PhosphorIcon name="pencil" />
                            Edit
                          </button>
                          {confirming === skill.slug ? (
                            <>
                              <span className="skills-confirm">
                                Its folder moves to the workspace trash.
                              </span>
                              <button
                                type="button"
                                className="ui-button is-danger"
                                onClick={async () => {
                                  begin();
                                  if (await view.remove(skill))
                                    setConfirming(null);
                                }}
                              >
                                Delete
                              </button>
                              <button
                                type="button"
                                className="ui-button"
                                onClick={() => setConfirming(null)}
                              >
                                Keep
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              className="ui-button is-quiet"
                              onClick={() => setConfirming(skill.slug)}
                            >
                              <PhosphorIcon name="trash" />
                              Delete
                            </button>
                          )}
                        </div>
                      </details>
                    </th>
                    <td className="skills-when">
                      <time
                        className="sk-meta"
                        dateTime={new Date(skill.updatedAtMs).toISOString()}
                      >
                        {formatWhen(skill.updatedAtMs)}
                      </time>
                    </td>
                    <td className="skills-on sk-row">
                      <input
                        type="checkbox"
                        role="switch"
                        checked={skill.enabled}
                        aria-label={`${revealInvisible(skill.name).text} is ${skill.enabled ? 'on' : 'off'}`}
                        onChange={(event) => {
                          begin();
                          void view.setEnabled(skill, event.target.checked);
                        }}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {learningSection}
      {view.decided.length > 0 && (
        <details className="sk-disclosure skills-decided-details">
          <summary>Recently decided</summary>
          <ul className="sk-card skills-decided">
            {view.decided.map((draft) => (
              <li key={draft.id} className="sk-row">
                <div className="sk-row-main">
                  <div className="sk-row-text">
                    <span className="sk-row-title">
                      {revealInvisible(draft.name).text}
                    </span>
                    <span className="sk-row-desc">
                      <code>/{draft.slug}</code> ·{' '}
                      <span>
                        {draft.status === 'approved' ? 'Approved' : 'Rejected'}
                      </span>
                    </span>
                  </div>
                  {draft.decidedAtMs !== null && (
                    <time
                      className="sk-meta"
                      dateTime={new Date(draft.decidedAtMs).toISOString()}
                    >
                      {formatWhen(draft.decidedAtMs)}
                    </time>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
