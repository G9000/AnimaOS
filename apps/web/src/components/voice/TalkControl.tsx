import { useLayoutEffect, useRef, useState } from 'react';
import { Checkbox, CheckboxIndicator } from '@ui-sdk/react/checkbox';
import { Button } from '@ui-sdk/react/button';
import type { TalkController } from '../../hooks/useTalk';
import { readLiveAutoSend, saveLiveAutoSend } from '../../lib/voice-preference';
import { canShareScreen, type LiveViewKind } from '../../lib/live-screen';
import { AgentCharacter } from '../character/AgentCharacter';
import { talkMood } from './talk-mood';
import { CallTimer } from './CallTime';
import { LiveCall, LivePreview } from './LiveCall';
import { LiveModelPicker, useLiveModels } from './LiveModelPicker';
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
  const liveButton = useRef<HTMLButtonElement>(null);
  const fromLive = useRef(false);
  const wasOpen = useRef(false);
  useLayoutEffect(() => {
    if (
      wasOpen.current &&
      !talk.open &&
      document.activeElement === document.body
    )
      (fromLive.current && liveButton.current
        ? liveButton.current
        : button.current
      )?.focus({ preventScroll: true });
    wasOpen.current = talk.open;
  }, [talk.open]);
  if (talk.open) return null;
  return (
    <>
      {talk.startLive && (
        <Button
          ref={liveButton}
          className={compact ? 'composer-icon' : 'composer-talk composer-live'}
          aria-label="Live"
          title="Live voice, camera and screen sharing"
          disabled={disabled}
          onClick={() => {
            fromLive.current = true;
            talk.showLive();
          }}
        >
          <PhosphorIcon name="computer" />
          {!compact && 'Live'}
        </Button>
      )}
      {talk.regularTalk && (
        <Button
          ref={button}
          className={compact ? 'composer-icon' : 'composer-talk'}
          aria-label="Talk"
          title="Talk hands-free"
          disabled={disabled}
          onClick={() => {
            fromLive.current = false;
            talk.show();
          }}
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
      )}
    </>
  );
}

function TalkMeter({ meter }: Pick<TalkController, 'meter'>) {
  const { levels, onLevel } = useVoiceMeter();
  useLayoutEffect(() => meter(onLevel), [meter, onLevel]);
  return <VoiceMeter levels={levels} />;
}

function liveConfirmation(automatic: boolean, tasks = true) {
  if (!tasks) return 'Turns on the microphone for local conversation.';
  return automatic
    ? 'Turns on the microphone. Proposed tasks go to the chat model automatically after four seconds.'
    : 'Turns on the microphone for local conversation. Each suggested task requires confirmation.';
}

function LiveSetup({ talk }: { talk: TalkController }) {
  const [automatic, setAutomatic] = useState(readLiveAutoSend);
  const { models, model, choose } = useLiveModels();
  const tasks = model?.tasks ?? true;
  const about = tasks ? ' live-task-info' : ' live-talk-only';
  const start = (view?: LiveViewKind) =>
    talk.startLive?.(automatic, view, model);
  return (
    <div className="live-setup">
      <h2>Talk with Anima</h2>
      <p className="live-intro" id="live-mic-info">
        Voice runs on your AnimaOS computer.
        {tasks && ' Keep talking while Anima works.'}
      </p>
      {model && (
        <LiveModelPicker models={models} model={model} onChoose={choose} />
      )}
      <div className="live-start-options">
        <Button
          className="studio-tool-button talk-start"
          data-agent-confirm={liveConfirmation(automatic, tasks)}
          onClick={() => start()}
          aria-describedby={
            'live-mic-info' + (tasks ? ' live-auto-info' : '') + about
          }
        >
          <PhosphorIcon name="mic" size={20} /> Start Live
        </Button>
        <CameraButton
          onClick={() => start('camera')}
          describedBy={'live-screen-info' + about}
        />
        <ShareButton
          onClick={() => start('screen')}
          describedBy={'live-screen-info' + about}
        />
      </div>
      <p className="live-screen-note" id="live-screen-info">
        Camera and screen send one frame per second to this voice model, along
        with your mic.{tasks && ' You approve each task.'}
        {!canShareScreen() &&
          ' Screen sharing needs a supported desktop browser on localhost or HTTPS.'}
      </p>
      {tasks ? (
        <TaskSetup
          talk={talk}
          automatic={automatic}
          onAutomatic={setAutomatic}
        />
      ) : (
        <p className="live-talk-only" id="live-talk-only">
          This model can talk and see. It can’t send tasks to chat or hang up
          when you say goodbye.
        </p>
      )}
    </div>
  );
}

function TaskSetup({
  talk,
  automatic,
  onAutomatic,
}: {
  talk: TalkController;
  automatic: boolean;
  onAutomatic: (automatic: boolean) => void;
}) {
  return (
    <div className="live-tasks">
      <label className="talk-automatic" data-agent-hidden>
        <Checkbox
          checked={automatic}
          aria-describedby="live-auto-info live-task-info"
          onCheckedChange={(checked, details) => {
            if (details.source === 'agent') return details.cancel();
            onAutomatic(checked === true);
            saveLiveAutoSend(checked === true);
          }}
        >
          <CheckboxIndicator aria-hidden="true">
            <PhosphorIcon name="check" size={14} />
          </CheckboxIndicator>
        </Checkbox>
        Send tasks automatically
      </label>
      <p id="live-auto-info">
        {automatic
          ? 'Voice only, after 4 seconds. Speak again to cancel.'
          : 'You review each task before it goes to chat.'}
      </p>
      <p id="live-task-info">
        Harder requests go as text to <strong>{talk.model}</strong>. Chat
        permissions and provider charges apply.
      </p>
      {talk.localChat && (
        <p className="live-warning">
          Running both models on the same GPU can slow or stop Live.
        </p>
      )}
    </div>
  );
}

function TalkSetup({
  talk,
  onLive,
}: {
  talk: TalkController;
  onLive: () => void;
}) {
  return (
    <>
      <span className="talk-disclosure">
        <strong>Hands-free Talk</strong>
        Your mic stays on. Whisper transcribes speech on the computer running
        AnimaOS. Anima sends your words to this chat when you pause. Speak to
        interrupt.
        {talk.browser &&
          ' Your browser may use an online service to read replies.'}
        {talk.liveAllowed && !talk.startLive && (
          <>
            {' '}
            <a href="#/you/live-voice" onClick={talk.close}>
              Enable MiniCPM Live for voice, camera and screen sharing
            </a>
          </>
        )}
      </span>
      <Button
        className="studio-tool-button talk-start"
        data-agent-confirm="Turns on the microphone and automatically sends speech to this chat until Talk ends."
        onClick={talk.start}
      >
        <PhosphorIcon name="mic" /> Start talking
      </Button>
      {talk.startLive && (
        <Button className="studio-tool-button" onClick={onLive}>
          Live
        </Button>
      )}
      <Button
        className="studio-tool-button talk-cancel"
        aria-keyshortcuts="Escape"
        onClick={talk.close}
      >
        Cancel
      </Button>
    </>
  );
}

interface ViewButtonProps {
  onClick: () => void;
  disabled?: boolean;
  describedBy?: string;
  round?: string;
}

function ShareButton({
  onClick,
  disabled,
  describedBy,
  round = '',
}: ViewButtonProps) {
  return (
    <Button
      className={'studio-tool-button talk-share' + round}
      data-agent-hidden
      disabled={disabled || !canShareScreen()}
      aria-describedby={describedBy}
      title={
        !canShareScreen()
          ? 'Use a supported desktop browser on localhost or HTTPS'
          : round
            ? undefined
            : 'Choose a window, tab or screen'
      }
      onClick={onClick}
    >
      <PhosphorIcon name="computer" size={round ? 16 : undefined} />{' '}
      <span className="talk-label">Share screen</span>
    </Button>
  );
}

function CameraButton({
  onClick,
  disabled,
  describedBy,
  round = '',
}: ViewButtonProps) {
  return (
    <Button
      className={'studio-tool-button talk-share talk-camera' + round}
      data-agent-hidden
      disabled={disabled}
      aria-describedby={describedBy}
      title={round ? undefined : 'Let Anima see through your camera'}
      onClick={onClick}
    >
      <PhosphorIcon name="eye" /> <span className="talk-label">Camera</span>
    </Button>
  );
}

function CallControls({
  talk,
  expanded = false,
}: {
  talk: TalkController;
  expanded?: boolean;
}) {
  const { live, muted } = talk;
  const round = expanded ? ' live-round' : '';
  const sharing = !!live?.view;
  const mute = sharing
    ? muted
      ? 'Resume both'
      : 'Pause both'
    : muted
      ? 'Unmute'
      : 'Mute';
  const seeing = live?.view?.kind;
  const cannotSwitch = !live?.ready || muted || talk.approval;
  const stop = (
    <Button
      className={'studio-tool-button talk-share' + round}
      data-agent-hidden
      data-on
      onClick={talk.stopSharing}
    >
      <PhosphorIcon
        name={!expanded ? 'stop' : seeing === 'camera' ? 'eye' : 'computer'}
        size={16}
      />{' '}
      <span className="talk-label">
        {seeing === 'camera' ? 'Stop camera' : 'Stop sharing'}
      </span>
    </Button>
  );
  const share = live && !live.selecting && (
    <>
      {seeing === 'camera' ? (
        stop
      ) : (
        <CameraButton
          onClick={() => talk.showCamera()}
          disabled={cannotSwitch}
          round={round}
        />
      )}
      {seeing === 'screen' ? (
        stop
      ) : (
        <ShareButton
          onClick={talk.shareScreen}
          disabled={cannotSwitch}
          round={round}
        />
      )}
    </>
  );
  return (
    <>
      <Button
        className={'studio-tool-button talk-mute' + round}
        aria-label={sharing ? mute : mute + ' microphone'}
        data-off={(muted && !sharing) || undefined}
        disabled={talk.approval || live?.selecting}
        data-agent-confirm={
          muted
            ? 'Resumes listening and sending spoken messages to this chat.'
            : undefined
        }
        onClick={talk.toggleMute}
      >
        {live && (
          <PhosphorIcon
            name={
              sharing
                ? muted
                  ? 'play'
                  : 'pause'
                : muted && !expanded
                  ? 'play'
                  : 'mic'
            }
          />
        )}
        <span className="talk-label">{mute}</span>
      </Button>
      {share}
      <Button
        className={'studio-tool-button talk-end' + round}
        aria-keyshortcuts="Escape"
        onClick={talk.close}
      >
        {live && <PhosphorIcon name="hang-up" size={16} />}
        <span className="talk-label">End Talk</span>
      </Button>
    </>
  );
}

function Caption({ text }: { text: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = ref.current;
    if (node && text) node.scrollTop = node.scrollHeight;
  }, [text]);
  return (
    <div ref={ref} className="talk-caption" dir="auto" data-agent-hidden>
      {text}
    </div>
  );
}

function ReplyControls({ talk }: { talk: TalkController }) {
  if (talk.live?.ending)
    return (
      <Button
        className="studio-tool-button live-stay"
        data-agent-hidden
        onClick={talk.stay}
      >
        Stay on call
      </Button>
    );
  if (!talk.skip) return null;
  return (
    <Button className="studio-tool-button" onClick={talk.skipReply}>
      Skip reply
    </Button>
  );
}

function LiveDetails({ talk }: { talk: TalkController }) {
  const live = talk.live;
  if (!live) return null;
  const progress = {
    sending: 'Sending to ' + talk.model + '…',
    queued: 'Queued for ' + talk.model + ' in chat.',
    working: talk.model + ' is working in chat.',
    finishing: 'Checking the reply in chat…',
  };
  return (
    <>
      {live.caption && <Caption text={live.caption} />}
      {live.offer ? (
        <div className="talk-offer">
          <div role="status">
            <strong>
              {live.seconds
                ? 'Sending to ' + talk.model + ' in ' + live.seconds + 's'
                : 'Send to ' + talk.model + '?'}
            </strong>
            <div dir="auto" data-agent-hidden>
              {live.offer.text}
            </div>
          </div>
          {live.seconds === undefined && (
            <Button
              className="studio-tool-button talk-start"
              data-agent-hidden={live.view ? true : undefined}
              data-agent-confirm="Sends this task to the chat model using the current permissions."
              onClick={talk.accept}
            >
              Send now
            </Button>
          )}
          <Button className="studio-tool-button" onClick={talk.decline}>
            Cancel task
          </Button>
        </div>
      ) : live.progress || live.notice ? (
        <div className="talk-progress" role="status">
          {live.progress &&
            (talk.approval ? 'Waiting for approval' : progress[live.progress])}
          {live.additional && <span> {live.additional} more in chat.</span>}
          {live.notice && <span> {live.notice}</span>}
        </div>
      ) : null}
    </>
  );
}

function focusFirstButton(panel: HTMLDivElement | null) {
  panel
    ?.querySelector<HTMLButtonElement>('button:not(:disabled)')
    ?.focus({ preventScroll: true });
}

export function TalkPanel({ talk }: { talk: TalkController }) {
  const [compact, setCompact] = useState(false);
  const [fromTalk, setFromTalk] = useState(false);
  const setup =
    !talk.active &&
    !talk.error &&
    !!talk.startLive &&
    (talk.liveSetup || fromTalk);
  const expanded =
    setup || (talk.active && !!talk.live && !compact && !talk.approval);
  const retryAutomatic = talk.live?.retryAutomatic === true;
  const retry = (view?: LiveViewKind) =>
    talk.startLive?.(retryAutomatic, view, talk.live?.model);
  if (expanded) {
    return (
      <LiveCall
        talk={talk}
        onMinimize={() => setCompact(true)}
        onBack={setup && fromTalk ? () => setFromTalk(false) : undefined}
        setup={setup ? <LiveSetup talk={talk} /> : null}
        controls={<CallControls talk={talk} expanded />}
      >
        <LiveDetails talk={talk} />
        <ReplyControls talk={talk} />
      </LiveCall>
    );
  }
  return (
    <div
      ref={focusFirstButton}
      className="talk-panel"
      role="group"
      aria-label="Talk"
      data-live={(!!talk.live && talk.active) || undefined}
      data-paused={talk.muted || talk.approval || undefined}
    >
      {talk.error ? (
        <>
          <span role="alert">{talk.error}</span>
          {talk.startLive && talk.live && /screen/i.test(talk.error) && (
            <ShareButton onClick={() => retry('screen')} />
          )}
          {talk.startLive && talk.live && /camera/i.test(talk.error) && (
            <CameraButton onClick={() => retry('camera')} />
          )}
          {talk.startLive &&
          talk.live &&
          !/microphone|recording/i.test(talk.error) ? (
            <Button
              className="studio-tool-button"
              data-agent-confirm={liveConfirmation(
                retryAutomatic,
                talk.live.model?.tasks,
              )}
              onClick={() => retry()}
            >
              {talk.live.model?.tasks === false
                ? 'Retry Live'
                : retryAutomatic
                  ? 'Retry Live with automatic sending'
                  : 'Retry Live with review'}
            </Button>
          ) : (
            <a
              href={
                /Whisper|microphone|recording/i.test(talk.error)
                  ? '#/you/microphone'
                  : '#/you/voice'
              }
            >
              Voice settings
            </a>
          )}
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
            <span>
              {talk.live && 'Live · '}
              {talk.label}
            </span>
            {!talk.muted && !talk.approval && <TalkMeter meter={talk.meter} />}
          </span>
          {talk.live?.connectedAt !== undefined && (
            <CallTimer connectedAt={talk.live.connectedAt} />
          )}
          {talk.live && !talk.approval && (
            <Button
              className="studio-tool-button talk-expand"
              aria-label="Expand Live"
              title="Expand Live"
              onClick={() => setCompact(false)}
            >
              <PhosphorIcon name="expand" /> <span>Expand Live</span>
            </Button>
          )}
          <div className="talk-actions">
            <CallControls talk={talk} />
          </div>
          <ReplyControls talk={talk} />
          {talk.live?.view && (
            <div className="talk-sharing" data-agent-hidden>
              <LivePreview talk={talk} />
            </div>
          )}
          <LiveDetails talk={talk} />
        </>
      ) : (
        <TalkSetup talk={talk} onLive={() => setFromTalk(true)} />
      )}
    </div>
  );
}
