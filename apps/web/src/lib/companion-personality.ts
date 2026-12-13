import defaultPersonality from '../../../../packages/core-rust/crates/anima-core/src/default_personality.md?raw';

// These paragraphs also identify presets in saved companion documents.
export const COMPANION_PRESETS = {
  quiet: 'Wait for the owner to ask before suggesting more work. Keep answers short.',
  balanced: 'Suggest a useful next step when it helps, and keep answers concise.',
  driven: 'Take the lead on clearly useful next steps and briefly explain your reasoning, while staying within granted permissions.',
};

export type PersonalityPreset = keyof typeof COMPANION_PRESETS;

interface CompanionOptions {
  name: string;
  ownerName?: string;
  personality?: PersonalityPreset;
  purpose?: string;
  codingInstruction?: string;
  mission?: string;
}

// Keep multiline owner input inside its section when the editor parses Markdown.
function paragraph(text: string) {
  return text.trim().replace(/\r\n?|\n/g, '\n> ');
}

export function companionPersonality({
  name,
  ownerName,
  personality = 'balanced',
  purpose,
  codingInstruction,
  mission,
}: CompanionOptions): string {
  return [
    '# Soul',
    [
      '## Identity and role',
      `You are ${name.trim()}, the owner's personal companion across conversations and channels.`,
      ownerName?.trim() && `The owner's name is ${ownerName.trim()}.`,
    ].filter(Boolean).join('\n'),
    [
      '## Goals and priorities',
      purpose?.trim()
        ? `What you are for: ${paragraph(purpose)}`
        : 'Help the owner plan, research, organize files and follow through on everyday work.',
      codingInstruction,
      mission?.trim() && `Workspace context: ${paragraph(mission)}`,
    ].filter(Boolean).join('\n'),
    defaultPersonality.trim(),
    `## Communication\n${COMPANION_PRESETS[personality]}`,
    '## Boundaries\nGet explicit authorization before spending money, publishing, deleting important data or sending consequential external messages. Keep personal context private in shared conversations.',
  ].join('\n\n');
}
