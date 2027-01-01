import { useCallback, useEffect, useRef, useState } from 'react';
import {
  DaemonHttpError,
  type Skill,
  type SkillDraft,
  type SkillDraftApproval,
  type SkillInput,
} from '@animaos/sdk';

import { COMPANION_UNREACHABLE } from '../lib/approvals';
import { daemon } from '../lib/daemon-api';

export interface SkillsOptions {
  version: number;
  epoch: number;
  enabled: boolean;
}

export interface SkillsView {
  skills: Skill[];
  pending: SkillDraft[];
  decided: SkillDraft[];
  loaded: boolean;
  error: string | null;
  errorStatus: number | null;
  unavailable: string | null;
  refresh: () => void;
  save: (slug: string, input: SkillInput) => Promise<boolean>;
  setEnabled: (skill: Skill, enabled: boolean) => Promise<boolean>;
  remove: (skill: Skill) => Promise<boolean>;
  approveChanged: (skill: Skill, hash: string) => Promise<boolean>;
  approveDraft: (
    draft: SkillDraft,
    approval?: SkillDraftApproval,
  ) => Promise<boolean>;
  rejectDraft: (draft: SkillDraft) => Promise<boolean>;
  importFile: (file: File) => Promise<boolean>;
  importFolder: (files: File[]) => Promise<boolean>;
}

function message(error: unknown): string {
  return error instanceof DaemonHttpError
    ? error.message
    : COMPANION_UNREACHABLE;
}

export function useSkills({
  version,
  epoch,
  enabled,
}: SkillsOptions): SkillsView {
  const [skills, setSkills] = useState<Skill[]>([]);
  const [pending, setPending] = useState<SkillDraft[]>([]);
  const [decided, setDecided] = useState<SkillDraft[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [readError, setReadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionStatus, setActionStatus] = useState<number | null>(null);
  const [unavailable, setUnavailable] = useState<string | null>(null);
  const reading = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    reading.current?.abort();
    const controller = new AbortController();
    reading.current = controller;
    const { signal } = controller;
    try {
      const [nextSkills, nextPending, nextDecided] = await Promise.all([
        daemon.listSkills({ signal }),
        daemon.listSkillDrafts({ status: 'pending', signal }),
        daemon.listSkillDrafts({ status: 'decided', signal }),
      ]);
      if (signal.aborted) return;
      setSkills(nextSkills);
      setPending(nextPending);
      setDecided(nextDecided);
      setUnavailable(null);
      setReadError(null);
      setLoaded(true);
    } catch (caught) {
      if (signal.aborted) return;
      if (caught instanceof DaemonHttpError && caught.status === 409) {
        setUnavailable(caught.message);
        setReadError(null);
      } else {
        setReadError(message(caught));
      }
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    // eslint-disable-next-line react/set-state-in-effect
    void load();
  }, [enabled, version, epoch, load]);

  useEffect(() => () => reading.current?.abort(), []);

  const refresh = useCallback(() => void load(), [load]);

  // Why: the page must not depend on the stream,
  // so an action reads before it answers.
  const act = useCallback(
    async (work: () => Promise<unknown>) => {
      setActionError(null);
      setActionStatus(null);
      try {
        await work();
      } catch (caught) {
        setActionError(message(caught));
        if (caught instanceof DaemonHttpError) {
          setActionStatus(caught.status);
          // Why: the item changed or is gone, so show what is there now.
          if (caught.status === 404 || caught.status === 409) await load();
        }
        return false;
      }
      await load();
      return true;
    },
    [load],
  );

  return {
    skills,
    pending,
    decided,
    loaded,
    error: actionError ?? readError,
    errorStatus: actionError ? actionStatus : null,
    unavailable,
    refresh,
    save: (slug, input) => act(() => daemon.saveSkill(slug, input)),
    setEnabled: (skill, value) =>
      act(() => daemon.setSkillEnabled(skill.slug, value)),
    remove: (skill) => act(() => daemon.deleteSkill(skill.slug)),
    approveChanged: (skill, hash) =>
      act(() => daemon.approveSkill(skill.slug, hash)),
    approveDraft: (draft, approval = {}) =>
      act(() => daemon.approveSkillDraft(draft.id, approval)),
    rejectDraft: (draft) => act(() => daemon.rejectSkillDraft(draft.id)),
    importFile: (file) => act(() => daemon.importSkill(file)),
    importFolder: async (files) => {
      const main = files.filter(
        (file) =>
          file.webkitRelativePath.split('/').length === 2 &&
          file.name === 'SKILL.md',
      );
      const total = files.reduce((bytes, file) => bytes + file.size, 0);
      if (
        main.length !== 1 ||
        files.length > 33 ||
        total > 512 * 1024 ||
        files.some((file) => file.name !== 'SKILL.md' && file.size > 64 * 1024)
      ) {
        setActionError(
          'Choose a skill folder with one SKILL.md and up to 32 supporting text files (64 KiB each, 512 KiB total).',
        );
        setActionStatus(null);
        return false;
      }
      const prefix = main[0].webkitRelativePath.slice(0, -'SKILL.md'.length);
      try {
        const supporting = await Promise.all(
          files
            .filter((file) => file !== main[0])
            .map(async (file) => ({
              path: file.webkitRelativePath.slice(prefix.length),
              content: new TextDecoder('utf-8', { fatal: true }).decode(
                await file.arrayBuffer(),
              ),
            })),
        );
        return act(() => daemon.importSkill(main[0], supporting));
      } catch {
        setActionError('Every supporting file must be UTF-8 text.');
        setActionStatus(null);
        return false;
      }
    },
  };
}
