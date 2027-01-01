import {
  executionTargetId,
  type Approval,
  type ApprovalMatcher,
} from '@animaos/sdk';

import { MAX_MATCHER_VALUE_CHARS, revealHiddenCharacters } from './approvals';
import { codingAgentDetails, codingAgentHeadline } from './needs-you';
import { toolLabel } from './tool-labels';

/** A request as a question, with answers named by what they do. */
export interface RequestWords {
  question: string;
  yes: string;
  no: string;
  /** The question says what happens, so nothing more needs saying. */
  specific?: boolean;
}

const WORDS: Readonly<Record<string, RequestWords>> = {
  desktop_observe: {
    question: 'Look at your desktop once?',
    yes: 'Allow once',
    no: 'Deny',
  },
  desktop_act: {
    question: 'Perform this desktop action once?',
    yes: 'Allow once',
    no: 'Deny',
  },
  write_file: {
    question: 'Save this file?',
    yes: 'Save file',
    no: 'Don’t save',
  },
  write_document: {
    question: 'Save this file?',
    yes: 'Save file',
    no: 'Don’t save',
  },
  edit_file: {
    question: 'Change this file?',
    yes: 'Change it',
    no: 'Don’t change it',
  },
  multi_edit: {
    question: 'Change this file?',
    yes: 'Change it',
    no: 'Don’t change it',
  },
  web_fetch: {
    question: 'Open this page?',
    yes: 'Open it',
    no: 'Don’t open it',
  },
  mail_create_draft: {
    question: 'Save this email draft?',
    yes: 'Save draft',
    no: 'Don’t save',
  },
  discord_change: {
    question: 'Do this in Discord?',
    yes: 'Do it',
    no: 'Don’t do it',
  },
  telegram_change: {
    question: 'Do this in Telegram?',
    yes: 'Do it',
    no: 'Don’t do it',
  },
  mail_send_message: {
    question: 'Send this email?',
    yes: 'Send email',
    no: 'Don’t send',
  },
  send_email: {
    question: 'Send this email?',
    yes: 'Send email',
    no: 'Don’t send',
  },
};

const COMMAND: RequestWords = {
  question: 'Run this command?',
  yes: 'Run it',
  no: 'Don’t run it',
};

function runsCommand(approval: Approval): boolean {
  return (
    approval.class === 'exec' &&
    (approval.tool === 'bash' || approval.tool === 'bg_start')
  );
}

export function requestWords(approval: Approval): RequestWords {
  if (approval.tool === 'execution_run') {
    const id = executionTargetId(approval);
    return {
      ...COMMAND,
      question: id
        ? `Run this command on target “${id}”?`
        : 'Command target unavailable',
      specific: true,
    };
  }
  if (runsCommand(approval)) return { ...COMMAND, specific: true };
  if (Object.hasOwn(WORDS, approval.tool))
    return { ...WORDS[approval.tool], specific: true };
  const coding = codingAgentHeadline(approval);
  return {
    question: coding
      ? `${revealHiddenCharacters(coding)}. OK?`
      : `Allow “${revealHiddenCharacters(toolLabel(approval.tool))}”?`,
    yes: 'Allow',
    no: 'Don’t allow',
    specific: coding !== null,
  };
}

/** What the owner decides on: one command, labelled parts, or the request
 *  exactly as it was made when it cannot be shown in full any other way. */
export type RequestContent =
  | { kind: 'command'; text: string }
  | {
      kind: 'rows';
      rows: { label: string; value: string }[];
      /** The rows leave something out, so the original goes with them. */
      partial: boolean;
    }
  | { kind: 'raw' };

/** Line breaks and tabs show as themselves; anything else unseen would let
 *  text look different from what it is. */
const UNSEEN = /[^\P{Cc}\n\t]|[\p{Cf}\p{Zl}\p{Zp}]/u;

function argumentLabel(key: string): string {
  const words = key
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .trim()
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function requestContent(approval: Approval): RequestContent {
  if (approval.argumentsTruncated) return { kind: 'raw' };
  const coding = codingAgentDetails(approval);
  if (coding) return { kind: 'rows', rows: coding, partial: true };
  try {
    const args: unknown = JSON.parse(approval.arguments);
    // Reading it back must give the same text: that rules out a repeated
    // name, whose first value would otherwise go unseen.
    if (
      typeof args !== 'object' ||
      args === null ||
      Array.isArray(args) ||
      JSON.stringify(args) !== approval.arguments
    )
      return { kind: 'raw' };
    const entries = Object.entries(args).map(([key, value]) => ({
      key,
      value: typeof value === 'string' ? value : JSON.stringify(value),
    }));
    if (
      entries.length === 0 ||
      entries.some(
        ({ key, value }) =>
          !/^[\w-]*[a-z0-9][\w-]*$/i.test(key) ||
          !value.trim() ||
          UNSEEN.test(value),
      )
    )
      return { kind: 'raw' };
    if (
      runsCommand(approval) &&
      entries.length === 1 &&
      entries[0].key === 'command'
    )
      return { kind: 'command', text: entries[0].value };
    return {
      kind: 'rows',
      rows: entries.map(({ key, value }) => ({
        label: argumentLabel(key),
        value,
      })),
      partial: false,
    };
  } catch {
    // Unrecognized requests stay visible as they were made.
    return { kind: 'raw' };
  }
}

/** What not being asked again would cover, in words. */
export function coverage(tool: string, matcher: ApprovalMatcher): string {
  // The model chose these values: show hidden characters as escapes.
  const value = revealHiddenCharacters(matcher.value);
  switch (matcher.kind) {
    case 'command_prefix':
      if (tool === 'discord_change') return `Discord actions like “${value}”`;
      if (tool === 'telegram_change') return `Telegram action “${value}”`;
      return `Commands starting with “${value}”`;
    case 'path_glob':
      return `Files matching “${value}”`;
    case 'domain':
      return `${value} and its subdomains`;
    case 'any':
      return `Everything “${revealHiddenCharacters(toolLabel(tool))}” does`;
  }
}

export function matcherReady(matcher: ApprovalMatcher): boolean {
  return (
    matcher.kind === 'any' ||
    (matcher.value.trim() !== '' &&
      matcher.value.length <= MAX_MATCHER_VALUE_CHARS)
  );
}
