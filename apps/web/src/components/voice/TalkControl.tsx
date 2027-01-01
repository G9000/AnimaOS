import { useLayoutEffect, useRef } from 'react';
import { Button } from '@ui-sdk/react/button';
import type { TalkController } from '../../hooks/useTalk';
import { AgentCharacter } from '../character/AgentCharacter';
import { talkMood } from './talk-mood';
import { PhosphorIcon } from '../PhosphorIcon';
import { useVoiceMeter, VoiceMeter } from './VoiceMeter';

export function TalkButton({
  talk,
  compact,
  disabled,
}: {
  talk: TalkController;
  compact: boolean;
  disabled: boolean;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);
  useLayoutEffect(() => {
    if (
      wasOpen.current &&
      !talk.open &&
      document.activeElement === document.body
    )
      button.current?.focus({ preventScroll: true });
    wasOpen.current = talk.open;
  }, [talk.open]);
  if (talk.open) return null;
  return (
    <Button
      ref={button}
      className={compact ? 'composer-icon' : 'composer-talk'}
      aria-label="Talk"
      title="Talk hands-free"
      disabled={disabled}
      onClick={talk.show}
    >
      {compact ? (
        <PhosphorIcon name="speaker" />
      ) : (
        <>
          <AgentCharacter agentId={talk.agentId} still />
          Talk
        </>
      )}
    </Button>
  );
}

function TalkMeter({ meter }: Pick<TalkController, 'meter'>) {
  const { levels, onLevel } = useVoiceMeter();
  useLayoutEffect(() => meter(onLevel), [meter, onLevel]);
  return <VoiceMeter levels={levels} />;
}

export function TalkPanel({ talk }: { talk: TalkController }) {
  const panel = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    panel.current
      ?.querySelector<HTMLButtonElement>('button:not(:disabled)')
      ?.focus({ preventScroll: true });
  }, []);
  return (
    <div ref={panel} className="talk-panel" role="group" aria-label="Talk">
      {talk.error ? (
        <>
          <span role="alert">{talk.error}</span>
          <a
            href={
              /Whisper|microphone|recording/i.test(talk.error)
                ? '#/you/microphone'
                : '#/you/voice'
            }
          >
            Voice settings
          </a>
          <Button className="studio-tool-button" onClick={talk.close}>
            Dismiss
          </Button>
        </>
      ) : talk.active ? (
        <>
          <span
            className="talk-state"
            role="status"
            data-muted={talk.muted || talk.approval || undefined}
          >
            <AgentCharacter agentId={talk.agentId} mood={talkMood(talk)} />
            <span>{talk.label}</span>
            {!talk.muted && !talk.approval && <TalkMeter meter={talk.meter} />}
          </span>
          {talk.skip && (
            <Button className="studio-tool-button" onClick={talk.skipReply}>
              Skip reply
            </Button>
          )}
          <Button
            className="studio-tool-button"
            aria-label={talk.muted ? 'Unmute microphone' : 'Mute microphone'}
            disabled={talk.approval}
            data-agent-confirm={
              talk.muted
                ? 'Resumes listening and sending spoken messages to this chat.'
                : undefined
            }
            onClick={talk.toggleMute}
          >
            {talk.muted ? 'Unmute' : 'Mute'}
          </Button>
          <Button
            className="studio-tool-button talk-end"
            aria-keyshortcuts="Escape"
            onClick={talk.close}
          >
            End Talk
          </Button>
        </>
      ) : (
        <>
          <span className="talk-disclosure">
            <strong>Hands-free Talk</strong>
            Your mic stays on. Whisper transcribes speech on the computer
            running AnimaOS. Anima sends your words to this chat when you pause.
            Speak to interrupt.
            {talk.browser &&
              ' Your browser may use an online service to read replies.'}
          </span>
          <Button
            className="studio-tool-button talk-start"
            data-agent-confirm="Turns on the microphone and automatically sends speech to this chat until Talk ends."
            onClick={talk.start}
          >
            <PhosphorIcon name="mic" /> Start talking
          </Button>
          <Button
            className="studio-tool-button"
            aria-keyshortcuts="Escape"
            onClick={talk.close}
          >
            Cancel
          </Button>
        </>
      )}
    </div>
  );
}
