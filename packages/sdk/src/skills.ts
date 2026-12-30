import type { DaemonClient } from './client.js';
import type {
  SkillEvaluationSuite,
  SkillEvaluationSuiteRecord,
  SkillEvaluationReport,
} from './skill-evaluations.js';

/** What the owner can rely on (spec §8.1): only `active` skills load. */
export type SkillStatus = 'active' | 'changed' | 'missing' | 'invalid';

/** Inert package bytes, reviewed and pinned with SKILL.md. */
export interface SkillSupportingFile {
  path: string;
  content: string;
  /** Omitted for UTF-8 text. Binary media uses canonical base64. */
  encoding?: 'utf8' | 'base64';
}
export const MAX_SKILL_SUPPORTING_FILES = 256;
export const MAX_SKILL_SUPPORTING_FILE_BYTES = 8 * 1024 * 1024;
export const MAX_SKILL_PACKAGE_BYTES = 32 * 1024 * 1024;

/** A registered skill, pinned to the hash the owner approved. */
export interface Skill {
  instructionsHash?: string;
  agentCreated?: boolean;
  lastUsedAtMs?: number | null;
  slug: string;
  /** The approved front matter's, never a changed file's. */
  name: string;
  description: string;
  enabled: boolean;
  status: SkillStatus;
  approvedHash: string;
  approvedAtMs: number;
  updatedAtMs: number;
}

/** What a SKILL.md holds now. Not approved: show it as text only. */
export interface SkillFile {
  files?: SkillSupportingFile[];
  /** Send it back to approve exactly this content; null when unreadable. */
  hash: string | null;
  name: string | null;
  description: string | null;
  body: string | null;
  problem: string | null;
}

export interface SkillDetail {
  skill: Skill | null;
  file: SkillFile | null;
}

export type SkillDraftSource = 'agent' | 'import' | 'file';
export type SkillDraftStatus = 'pending' | 'approved' | 'rejected';

export interface SkillRunRef {
  agentId: string;
  sessionId: string;
  runId: string;
}

export type SkillDraftProposer = SkillRunRef;

export interface ObservedSkill {
  slug: string;
  /** Package hash at the time of the native load. */
  version: string;
}

/** An owner can rule out a repair. A reason cannot certify one. */
export type SkillFeedbackReason =
  | 'wrong_skill'
  | 'missing_prerequisite'
  | 'transient_outage'
  | 'denied'
  | 'unknown_outcome';

/** A recommendation only. Reading feedback never retries a tool or changes a skill. */
export interface SkillDiagnosis {
  kind:
    | SkillFeedbackReason
    | 'conflicting_feedback'
    | 'changed_base'
    | 'ambiguous'
    | 'insufficient_evidence'
    /** Work with one skill version was checked. The reviewer decides whether
     *  the owner corrected it. */
    | 'checked_use'
    | 'repeatable_method';
  action:
    | 'discovery_feedback'
    | 'explain_setup'
    | 'retry_safe_read'
    | 'report_outage'
    | 'respect_denial'
    | 'reconcile_first'
    | 'review'
    | 'propose_patch'
    | 'propose_skill';
  reason: string;
  proof?: {
    target: ObservedSkill | null;
    correctionId?: string;
    anchors: string[];
    /** Null when the owner attested to this use without an output report. */
    reportSha256: string | null;
  };
}

export interface SkillRunFeedback extends SkillRunRef {
  diagnosis: SkillDiagnosis;
  /** Host checks apply to the run's output, never to a particular skill. */
  outputCheck: {
    reportSha256: string;
    verdict: 'met' | 'not_met' | 'inconclusive';
  } | null;
  observations: Array<
    ObservedSkill & {
      status: 'completed' | 'failed' | 'cancelled';
      loadedAtMs: number;
      corrected: boolean;
      ownerAttested: boolean;
      stale: boolean;
    }
  >;
  reviews: Array<{
    id: string;
    runId: string;
    sourceRunId: string;
    skill: ObservedSkill | null;
    reason?: SkillFeedbackReason;
    requestedAtMs: number;
    stale: boolean;
    requiresComparison: boolean;
  }>;
}

export interface GitHubSkillSource {
  /** Exact original instruction file, retained for literal owner review. */
  originalSkillText?: string | null;
  repository: string;
  commit: string;
  path: string;
  sourceUrl: string;
  /** Hash of the original retrieved package, before canonical skill formatting. */
  packageHash: string;
  /** Repository metadata excluded from the runnable skill package. */
  ignoredPaths: string[];
}

/** One captured file, identified by its retrieved bytes and final HTTPS URL. */
export interface UrlSkillSourceFile {
  path: string;
  sourceUrl: string;
  sha256: string;
  sizeBytes: number;
}

/** An observed HTTPS document and its referenced or selected package files.
 * This is a capture, not a complete repository or an immutable commit. */
export interface UrlSkillSource {
  requestedUrl: string;
  /** Final document URL after redirects. */
  sourceUrl: string;
  observedAtMs: number;
  /** Hash of the original retrieved package, before canonical formatting. */
  packageHash: string;
  /** Exact original instruction file, including metadata and formatting. */
  originalSkillText?: string | null;
  coverage: 'referenced_files';
  files: UrlSkillSourceFile[];
}

/** A draft waiting for the owner, or decided (spec §8.2). Untrusted: the
 *  model or a file wrote it, so show it as text, never as markup. */
export interface SkillDraft {
  files?: SkillSupportingFile[];
  /** An immutable public GitHub source for an imported package. */
  githubSource?: GitHubSkillSource | null;
  /** Original HTTPS source capture retained for owner review. */
  urlSource?: UrlSkillSource | null;
  /** `skd_<uuid>`, or `file:<slug>` for a SKILL.md without a record. */
  id: string;
  slug: string;
  name: string;
  description: string;
  body: string;
  source: SkillDraftSource;
  proposedBy: SkillDraftProposer | null;
  baseHash: string | null;
  currentHash: string | null;
  /** The skill was approved again since this draft was made. */
  stale: boolean;
  /** A file draft's hash: send it back to approve it. */
  fileHash: string | null;
  createdAtMs: number;
  status: SkillDraftStatus;
  decidedAtMs: number | null;
  /** Why a file draft's SKILL.md is not valid. */
  problem: string | null;
  /** The learning review/proposal that produced this pending draft. */
  learningSource?: {
    agentId: string;
    reviewId: string;
    proposalId: string;
    sourceRunId: string;
    sessionId: string;
    evidenceDigest: string;
    decisionVersion: number;
  } | null;
}

export interface SkillInput {
  /** Reject a reviewed merge if the approved target changed. */
  expectedHash?: string;
  /** Absent keeps existing supporting files; [] removes them. */
  files?: SkillSupportingFile[];
  name: string;
  description: string;
  body: string;
  /** Absent: a new skill starts on, an existing one keeps its switch. */
  enabled?: boolean;
}

export interface SkillDraftApproval {
  files?: SkillSupportingFile[];
  /** The owner's edit of the body. */
  body?: string;
  /** Required for a file draft: the `fileHash` the owner reviewed. */
  hash?: string;
}

export interface ApprovedSkillDraft {
  skill: Skill;
  draft: SkillDraft;
}

/** The daemon's limits (spec §8.1, §16). */
export const MAX_SKILL_BODY_BYTES = 32 * 1024;
export const MAX_SKILL_NAME_CHARS = 64;
export const MAX_SKILL_DESCRIPTION_CHARS = 300;
/** The daemon also reserves `import` and the Windows device names (con, prn, aux, nul, com0-com9, lpt0-lpt9); the web checks them in lib/skills.ts. */
export const SKILL_SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;

function skillPath(slug: string): string {
  return `/api/skills/${encodeURIComponent(slug)}`;
}

function draftPath(id: string): string {
  return `/api/skill-drafts/${encodeURIComponent(id)}`;
}

function feedbackPath(agentId: string, runId: string): string {
  return `/api/agents/${encodeURIComponent(agentId)}/runs/${encodeURIComponent(runId)}/skill-feedback`;
}

export class SkillsClient {
  constructor(private readonly client: DaemonClient) {}

  runFeedback(agentId: string, runId: string): Promise<SkillRunFeedback> {
    return this.client.requestJson<SkillRunFeedback>(
      feedbackPath(agentId, runId),
    );
  }

  /** Use null for unknown attribution. A later correction may reference its own turn in the same chat. */
  correctRun(
    turn: SkillRunRef,
    skill: ObservedSkill | null,
    sourceRunId?: string,
    reason?: SkillFeedbackReason,
  ): Promise<SkillRunFeedback> {
    return this.client.requestJson<SkillRunFeedback>(
      feedbackPath(turn.agentId, turn.runId),
      {
        method: 'POST',
        body: {
          sessionId: turn.sessionId,
          skill: skill && { slug: skill.slug, version: skill.version },
          sourceRunId,
          reason,
        },
      },
    );
  }

  async attestUse(turn: SkillRunRef, skill: ObservedSkill): Promise<Skill> {
    const { agentId, sessionId, runId } = turn;
    const response = await this.client.requestJson<{ skill: Skill }>(
      `${skillPath(skill.slug)}/feedback`,
      {
        method: 'POST',
        body: {
          agentId,
          sessionId,
          runId,
          version: skill.version,
          ownerAttested: true,
        },
      },
    );
    return response.skill;
  }

  /** Every skill by slug; the daemon rescans the folder first. */
  async list(options: { signal?: AbortSignal } = {}): Promise<Skill[]> {
    const response = await this.client.requestJson<{ skills: Skill[] }>(
      '/api/skills',
      { signal: options.signal },
    );
    return response.skills;
  }

  async get(
    slug: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<SkillDetail> {
    return this.client.requestJson<SkillDetail>(skillPath(slug), {
      signal: options.signal,
    });
  }

  /** Creates or replaces a skill's content, which approves it. */
  async save(slug: string, input: SkillInput): Promise<Skill> {
    const body: SkillInput = {
      name: input.name,
      description: input.description,
      body: input.body,
    };
    if (input.expectedHash !== undefined)
      body.expectedHash = input.expectedHash;
    if (input.enabled !== undefined) body.enabled = input.enabled;
    if (input.files !== undefined) body.files = input.files;
    const response = await this.client.requestJson<{ skill: Skill }>(
      skillPath(slug),
      { method: 'PUT', body },
    );
    return response.skill;
  }

  async setEnabled(slug: string, enabled: boolean): Promise<Skill> {
    const response = await this.client.requestJson<{ skill: Skill }>(
      skillPath(slug),
      { method: 'PATCH', body: { enabled } },
    );
    return response.skill;
  }

  /** Moves the skill's folder to the workspace trash. */
  async remove(slug: string): Promise<{ trashPath: string | null }> {
    const response = await this.client.requestJson<{
      deleted: boolean;
      trashPath: string | null;
    }>(skillPath(slug), { method: 'DELETE' });
    return { trashPath: response.trashPath };
  }

  /** Approves a changed skill's current file, reviewed as `hash`. */
  async approve(slug: string, hash: string): Promise<Skill> {
    const response = await this.client.requestJson<{ skill: Skill }>(
      `${skillPath(slug)}/approve`,
      { method: 'POST', body: { hash } },
    );
    return response.skill;
  }

  /** `pending`: oldest first, files without a record included. `decided`:
   *  the last 30 days, newest first. */
  async drafts(options: {
    status: 'pending' | 'decided';
    signal?: AbortSignal;
  }): Promise<SkillDraft[]> {
    const search = new URLSearchParams({ status: options.status });
    const response = await this.client.requestJson<{ drafts: SkillDraft[] }>(
      `/api/skill-drafts?${search.toString()}`,
      { signal: options.signal },
    );
    return response.drafts;
  }

  async approveDraft(
    id: string,
    approval: SkillDraftApproval = {},
  ): Promise<ApprovedSkillDraft> {
    const body: SkillDraftApproval = {};
    if (approval.body !== undefined) body.body = approval.body;
    if (approval.hash !== undefined) body.hash = approval.hash;
    if (approval.files !== undefined) body.files = approval.files;
    return this.client.requestJson<ApprovedSkillDraft>(
      `${draftPath(id)}/approve`,
      { method: 'POST', body },
    );
  }

  async rejectDraft(id: string): Promise<SkillDraft> {
    const response = await this.client.requestJson<{ draft: SkillDraft }>(
      `${draftPath(id)}/reject`,
      { method: 'POST' },
    );
    return response.draft;
  }

  async evaluationSuite(
    slug: string,
  ): Promise<SkillEvaluationSuiteRecord | null> {
    const response = await this.client.requestJson<{
      suite: SkillEvaluationSuiteRecord | null;
    }>(`${skillPath(slug)}/evaluation-suite`);
    return response.suite;
  }

  async setEvaluationSuite(
    slug: string,
    suite: SkillEvaluationSuite,
    options: { onlyIfMissing?: boolean } = {},
  ): Promise<SkillEvaluationSuiteRecord> {
    const suffix = options.onlyIfMissing ? '?onlyIfMissing=true' : '';
    const response = await this.client.requestJson<{
      suite: SkillEvaluationSuiteRecord;
    }>(`${skillPath(slug)}/evaluation-suite${suffix}`, {
      method: 'PUT',
      body: suite,
    });
    return response.suite;
  }

  /** Starts a fresh bounded comparison; never approves the candidate. */
  async evaluateDraft(
    id: string,
    approval: SkillDraftApproval = {},
  ): Promise<SkillEvaluationReport> {
    const response = await this.client.requestJson<{
      evaluation: SkillEvaluationReport;
    }>(`${draftPath(id)}/evaluation`, { method: 'POST', body: approval });
    return response.evaluation;
  }

  async draftEvaluation(
    id: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<SkillEvaluationReport | null> {
    const response = await this.client.requestJson<{
      evaluation: SkillEvaluationReport | null;
    }>(`${draftPath(id)}/evaluation`, { signal: options.signal });
    return response.evaluation;
  }

  /** Logical stop; physical transport custody remains visible until retirement. */
  async cancelDraftEvaluation(id: string): Promise<SkillEvaluationReport> {
    const response = await this.client.requestJson<{
      evaluation: SkillEvaluationReport;
    }>(`${draftPath(id)}/evaluation/cancel`, { method: 'POST' });
    return response.evaluation;
  }

  /** Imports a SKILL.md as a pending draft (spec §8.4). */
  async importFile(
    file: Blob,
    options: {
      filename?: string;
      slug?: string;
      files?: SkillSupportingFile[];
    } = {},
  ): Promise<SkillDraft> {
    const form = new FormData();
    form.append('file', file, options.filename ?? 'SKILL.md');
    if (options.slug) form.append('slug', options.slug);
    if (options.files !== undefined)
      form.append('files', JSON.stringify(options.files));
    const response = await this.client.requestJson<{ draft: SkillDraft }>(
      '/api/skills/import',
      { method: 'POST', body: form },
    );
    return response.draft;
  }
}
