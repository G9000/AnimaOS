import { useId, useState } from 'react';
import { speechTextIsValid } from '@animaos/sdk';
import type { ChatMessage } from '../../lib/types';
import { useSpeechPlayer } from '../../hooks/useSpeechPlayer';
import {
  localVoice,
  useVoiceSettings,
  LOCAL_NAMES,
  VOICE_LABELS,
} from '../../lib/voice-settings';
import { PhosphorIcon } from '../PhosphorIcon';

export interface NativeSpeechProps {
  agentId: string;
  sessionId: string;
  conversationKey: string;
  messages: readonly ChatMessage[];
  disabled: boolean;
}

export function NativeSpeech({
  agentId,
  sessionId,
  conversationKey,
  messages,
  disabled,
}: NativeSpeechProps) {
  const selectId = useId();
  const [selectedId, setSelectedId] = useState('');
  const local = localVoice(useVoiceSettings());
  const replies = messages
    .filter(
      (message) =>
        message.role === 'Assistant' &&
        /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(message.id) &&
        speechTextIsValid(message.content.text) &&
        message.content.metadata?.hidden !== true,
    )
    .slice(-20)
    .reverse();
  const selected = replies.find((message) => message.id === selectedId);
  const scope = JSON.stringify([
    agentId,
    sessionId,
    conversationKey,
    selected?.id ?? null,
    selected?.content.text ?? null,
    disabled,
    local,
  ]);
  const {
    activeOwner,
    pending,
    cleaningUp,
    busy,
    notice,
    showVoiceSettings,
    clearNotice,
    generate,
    play,
    discard,
    stopPlayback,
  } = useSpeechPlayer(scope, disabled);
  const onGenerate = () => {
    if (!selected) return;
    const reply = {
      agentId,
      sessionId,
      messageId: selected.id,
      text: selected.content.text,
    };
    generate(
      local
        ? { ...reply, kind: 'local', ...local }
        : { ...reply, kind: 'openai' },
    );
  };
  return (
    <section
      className="studio-native-speech mt-2 border-t border-line px-4 py-2 text-xs text-ink-2"
      aria-label="Native speech"
    >
      <label htmlFor={selectId}>Assistant reply for speech</label>{' '}
      <select
        id={selectId}
        value={selected?.id ?? ''}
        disabled={disabled || pending}
        onChange={(event) => {
          discard();
          setSelectedId(event.target.value);
          clearNotice();
        }}
        className="rounded border border-line bg-panel p-1 text-ink"
      >
        <option value="">Choose an assistant reply</option>
        {replies.map((reply, index) => (
          <option key={reply.id} value={reply.id}>
            Reply {index + 1}: {reply.content.text.slice(0, 80)}
          </option>
        ))}
      </select>
      {selected && (
        <p className="mt-2 whitespace-pre-wrap break-words">
          Selected reply: {selected.content.text}
        </p>
      )}
      <p className="mt-2">
        {local
          ? `${LOCAL_NAMES[local.engine]} runs on your AnimaOS computer. ${VOICE_LABELS[local.voice]} is an AI-generated voice.`
          : 'Generate sends the selected text to OpenAI. OpenAI API charges may apply. The voice is AI-generated.'}
      </p>
      <button
        type="button"
        className="studio-tool-button mt-2"
        disabled={disabled || !selected || busy}
        onClick={onGenerate}
      >
        <PhosphorIcon name="speaker" />{' '}
        {local
          ? `Generate speech with ${LOCAL_NAMES[local.engine]}`
          : 'Generate speech with OpenAI API'}
      </button>
      {activeOwner &&
        (activeOwner.phase === 'checking' ||
          activeOwner.phase === 'generating') && (
          <button
            type="button"
            className="studio-tool-button ml-2"
            onClick={discard}
          >
            <PhosphorIcon name="stop" /> Stop generating speech
          </button>
        )}
      {activeOwner?.hasBlob && (
        <>
          <button
            type="button"
            className="studio-tool-button ml-2"
            disabled={
              disabled ||
              activeOwner.hasPlayer ||
              !activeOwner.playSettled ||
              !activeOwner.cleanupCertain
            }
            onClick={play}
          >
            <PhosphorIcon name="play" /> Play speech
          </button>
          {activeOwner.hasPlayer && (
            <button
              type="button"
              className="studio-tool-button ml-2"
              onClick={stopPlayback}
            >
              <PhosphorIcon name="stop" /> Stop speech
            </button>
          )}
          <button
            type="button"
            className="studio-tool-button ml-2"
            onClick={discard}
          >
            <PhosphorIcon name="trash" /> Discard speech
          </button>
        </>
      )}
      {pending && (
        <p role="status">
          {cleaningUp
            ? 'Speech cleanup pending. Reload if it does not finish.'
            : 'Finish the other speech first.'}
        </p>
      )}
      {notice && (
        <p role="status">
          {notice}{' '}
          {showVoiceSettings && (
            <a className="underline" href="#/you/voice">
              Voice settings
            </a>
          )}
        </p>
      )}
    </section>
  );
}
