import { useId, useState } from 'react';
import { Button } from '@ui-sdk/react/button';
import { Switch, SwitchThumb } from '@ui-sdk/react/switch';
import {
  DEFAULT_REPLY_PREFERENCES,
  ReplyDisplay,
  saveReplyPreferences,
  useReplyPreferences,
} from '../../lib/reply-preferences';
import { MarkdownMessage } from '../MarkdownMessage';
import { SettingsChoice, SettingsLine, SettingsMore } from './SettingsKit';

const examples = {
  math: 'For a circle with radius $r = 4$, the area is\n\n$$\nA = \\pi r^2 = 16\\pi \\approx 50.27\n$$',
  diagram:
    '```mermaid\nflowchart LR\n  accTitle: Review process\n  A[Draft] --> B[Review] --> C[Ready]\n```',
  code: '```ts\nconst files = ["cover.pdf", "index.pdf", "field-guide.pdf"];\nconst paths = files.map(file => `project/print/approved/${file}`);\n```',
};

type Example = keyof typeof examples;

const options = [
  { value: 'math', label: 'Math' },
  { value: 'diagram', label: 'Diagram' },
  { value: 'code', label: 'Code' },
] as const;

const choices = [
  ['math', 'Render math', 'Display LaTeX as equations.', 'math'],
  ['diagrams', 'Preview diagrams', 'Draw Mermaid charts locally.', 'diagram'],
  ['wrapCode', 'Wrap long code lines', 'Fit code to the chat width.', 'code'],
  ['lineNumbers', 'Show line numbers', 'Keep numbers out of copies.', 'code'],
] as const;

export function ReplySettings({ group }: { group: string }) {
  const id = useId();
  const display = useReplyPreferences();
  const [open, setOpen] = useState(false);
  const [example, setExample] = useState<Example>('math');
  const customized = choices.some(
    ([key]) => display[key] !== DEFAULT_REPLY_PREFERENCES[key],
  );

  return (
    <SettingsMore
      title="Rich replies"
      part="replies"
      group={group}
      value={
        display.math
          ? display.diagrams
            ? 'Math and diagrams'
            : 'Math'
          : display.diagrams
            ? 'Diagrams'
            : 'Source text'
      }
      onOpenChange={setOpen}
    >
      {choices.map(([key, label, description, sample]) => (
        <SettingsLine
          key={key}
          as="label"
          label={label}
          description={<span id={id + key}>{description}</span>}
        >
          <Switch
            aria-label={label}
            aria-describedby={id + key}
            checked={display[key]}
            onCheckedChange={(checked) => {
              saveReplyPreferences({ [key]: checked });
              setExample(sample);
            }}
          >
            <SwitchThumb />
          </Switch>
        </SettingsLine>
      ))}
      <div className="reply-preview">
        <SettingsLine label="Preview">
          <SettingsChoice<Example>
            label="Reply preview"
            options={options}
            value={example}
            onChange={setExample}
          />
        </SettingsLine>
        {open && (
          <ReplyDisplay.Provider value={display}>
            <MarkdownMessage key={example}>{examples[example]}</MarkdownMessage>
          </ReplyDisplay.Provider>
        )}
        <div className="reply-preview-foot">
          <span>For all chats in this browser</span>
          <Button
            type="button"
            className="ui-button"
            disabled={!customized}
            onClick={() => saveReplyPreferences(DEFAULT_REPLY_PREFERENCES)}
          >
            Reset rich replies
          </Button>
        </div>
      </div>
    </SettingsMore>
  );
}
