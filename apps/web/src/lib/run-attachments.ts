import type { Run, UploadedAttachment } from '@animaos/sdk';
import { attachmentMetadata } from './attachments';

export type KnownRunAttachments = Readonly<
  Record<string, readonly UploadedAttachment[]>
>;
export const EMPTY_RUN_ATTACHMENTS: KnownRunAttachments = {};
export function rememberRunAttachments(
  current: KnownRunAttachments,
  agentId: string,
  sessionId: string,
  key: string,
  attachments: readonly UploadedAttachment[],
): KnownRunAttachments {
  const metadata = attachments
    .map(attachmentMetadata)
    .filter((item): item is UploadedAttachment => item !== null);
  if (!metadata.length) return current;
  const next = {
    ...current,
    [`${agentId}\u0000${sessionId}\u0000${key}`]: metadata,
  };
  // Why: older files are normally in history by now.
  return Object.fromEntries(Object.entries(next).slice(-200));
}
export function attachmentsForRun(
  current: KnownRunAttachments,
  run: Pick<Run, 'agentId' | 'sessionId' | 'id' | 'idempotencyKey' | 'input'>,
): readonly UploadedAttachment[] {
  const prefix = `${run.agentId}\u0000${run.sessionId}\u0000`;
  const metadata =
    current[`${prefix}run:${run.id}`] ??
    (run.idempotencyKey
      ? current[`${prefix}request:${run.idempotencyKey}`]
      : undefined) ??
    [];
  return run.input.attachmentIds.flatMap((id) => {
    const attachment = metadata.find((item) => item.id === id);
    return attachment ? [attachment] : [];
  });
}
