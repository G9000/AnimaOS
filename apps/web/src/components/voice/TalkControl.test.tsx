import { act, render, renderHook, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createAgent } from '@ui-sdk/react/agent';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useTalk, type TalkController } from '../../hooks/useTalk';
import * as capture from '../../lib/talk-audio';
import { sessionFixture } from '../../test/sessions';
import { idleTalk, type TalkStatus } from '../../lib/talk-session';
import { saveVoiceSettings } from '../../lib/voice-settings';
import * as liveScreen from '../../lib/live-screen';
import { daemon } from '../../lib/daemon-api';
import * as liveAllowed from '../../lib/live-allowed';
import { saveLiveModel } from '../../lib/voice-preference';
import { CallTitle } from './CallTime';
import { TalkButton, TalkPanel } from './TalkControl';

beforeEach(() => {
  vi.spyOn(liveAllowed, 'useLiveAllowed').mockReturnValue(true);
  vi.spyOn(daemon.speech, 'liveModels').mockRejectedValue(new Error('Off'));
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

const dialog = () => screen.queryByRole('dialog', { name: 'Anima Live' });
const timer = () => screen.getByRole('timer', { name: 'Call duration' });

function controller(): TalkController {
  return {
    ...idleTalk,
    agentId: 'agent-main',
    stay: vi.fn(),
    open: true,
    browser: false,
    model: 'chosen-model',
    localChat: false,
    meter: () => () => {},
    show: vi.fn(),
    regularTalk: true,
    liveAllowed: true,
    liveSetup: false,
    showLive: vi.fn(),
    shareScreen: vi.fn(),
    showCamera: vi.fn(),
    stopSharing: vi.fn(),
    start: vi.fn(),
    startLive: vi.fn(),
    accept: vi.fn(),
    decline: vi.fn(),
    close: vi.fn(),
    toggleMute: vi.fn(),
    skipReply: vi.fn(),
  };
}

it('opens Live in a dark call view, keeps chat reachable, and surfaces approvals outside the dialog', async () => {
  vi.spyOn(liveScreen, 'canShareScreen').mockReturnValue(true);
  const talk = {
    ...controller(),
    active: true,
    label: 'Listening',
    live: { caption: '', ready: true },
  };
  const panel = render(<TalkPanel talk={talk} />);
  expect(dialog()).toHaveClass('ph-dark');
  expect(dialog()?.querySelector('.halo-orb')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Share screen' })).toBeEnabled();
  await userEvent.click(screen.getByRole('button', { name: 'Show chat' }));
  expect(dialog()).toBeNull();
  expect(screen.getByRole('button', { name: 'Expand Live' })).toHaveFocus();
  expect(talk.close).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole('button', { name: 'Expand Live' }));
  expect(dialog()).toBeVisible();
  panel.rerender(
    <TalkPanel
      talk={{ ...talk, approval: true, label: 'Approve in chat · Mic off' }}
    />,
  );
  expect(dialog()).toBeNull();
  expect(screen.getByText(/Approve in chat/)).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Expand Live' })).toBeNull();
  expect(
    screen.getByRole('button', { name: 'Mute microphone' }),
  ).toBeDisabled();
  panel.rerender(
    <TalkPanel
      talk={{
        ...talk,
        speaking: true,
        skip: true,
        label: 'Saying goodbye…',
        live: { ready: true, caption: 'إلى اللقاء', ending: true },
      }}
    />,
  );
  expect(dialog()).toBeVisible();
  expect(screen.getByText('إلى اللقاء')).toHaveAttribute('dir', 'auto');
  expect(screen.queryByRole('button', { name: 'Skip reply' })).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Stay on call' }));
  expect(talk.stay).toHaveBeenCalledOnce();
  await userEvent.click(screen.getByRole('button', { name: 'End Talk' }));
  expect(talk.close).toHaveBeenCalledOnce();
});

it('marks who has the floor and fills the call with a shared window that pauses in place', () => {
  const talk = {
    ...controller(),
    active: true,
    label: 'Listening',
    live: { caption: 'Three tasks are open.', ready: true },
  };
  const panel = render(<TalkPanel talk={talk} />);
  const tone = (next: Partial<TalkController>) => {
    panel.rerender(<TalkPanel talk={{ ...talk, ...next }} />);
    return screen
      .getByRole('group', { name: 'Talk' })
      .getAttribute('data-tone');
  };
  expect(tone({})).toBe('idle');
  expect(tone({ live: { ...talk.live, hearing: true }, speaking: true })).toBe(
    'you',
  );
  expect(tone({ speaking: true })).toBe('anima');
  expect(tone({ live: { ...talk.live, ending: true } })).toBe('anima');
  expect(tone({ live: { caption: '' } })).toBe('wait');
  const video = document.createElement('video');
  const view = { kind: 'screen' as const, surface: 'Window', video };
  expect(tone({ live: { ...talk.live, view } })).toBe('idle');
  expect(dialog()).toContainElement(video);
  expect(screen.getByText('Window shared')).toBeVisible();
  expect(video).toBeVisible();
  expect(dialog()?.querySelector('.halo-orb')).toBeInTheDocument();
  expect(tone({ muted: true, live: { ...talk.live, view } })).toBe('off');
  expect(screen.getByText('Sharing paused')).toBeVisible();
  expect(video).not.toBeVisible();
  expect(dialog()?.querySelector('.halo-orb')).toBeInTheDocument();
});

it('lets only the owner turn on the camera, then switch or stop it', async () => {
  const cameras = ['front', 'back'].map((id) => ({
    kind: 'videoinput',
    deviceId: id,
    label: id + ' camera',
  }));
  vi.stubGlobal('navigator', {
    ...navigator,
    userAgent: navigator.userAgent,
    mediaDevices: { enumerateDevices: async () => cameras },
  });
  try {
    const agent = createAgent();
    const talk = {
      ...controller(),
      active: true,
      label: 'Listening',
      live: { caption: '', ready: true },
    };
    const panel = render(<TalkPanel talk={talk} />);
    expect(agent.snapshot().some((item) => /camera/i.test(item.label))).toBe(
      false,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Camera' }));
    expect(talk.showCamera).toHaveBeenCalledExactlyOnceWith();
    const view = {
      kind: 'camera' as const,
      surface: 'front camera',
      deviceId: 'front',
      video: document.createElement('video'),
    };
    panel.rerender(
      <TalkPanel talk={{ ...talk, live: { ...talk.live, view } }} />,
    );
    expect(screen.getByText('Camera on')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Share screen' })).toBeVisible();
    await userEvent.click(
      await screen.findByRole('button', { name: 'Switch camera' }),
    );
    expect(talk.showCamera).toHaveBeenLastCalledWith('back');
    await userEvent.click(screen.getByRole('button', { name: 'Stop camera' }));
    expect(talk.stopSharing).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllGlobals();
  }
});

it('returns from Live setup without requesting devices or losing the selected sending mode', async () => {
  const talk = controller();
  render(<TalkPanel talk={talk} />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Live' }));
  expect(dialog()).toHaveClass('ph-dark');
  expect(screen.queryByRole('timer')).toBeNull();
  expect(screen.queryByRole('button', { name: 'End Talk' })).toBeNull();
  const automatic = screen.getByRole('checkbox', {
    name: 'Send tasks automatically',
  });
  expect(automatic).toHaveAccessibleDescription(/4 seconds.*chosen-model/);
  await user.click(automatic);
  await user.click(screen.getByRole('button', { name: 'Back' }));
  expect(dialog()).toBeNull();
  expect(screen.getByRole('button', { name: 'Start talking' })).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Live' }));
  expect(screen.getByRole('checkbox')).not.toBeChecked();
  expect(
    screen.getByRole('button', { name: 'Start Live' }),
  ).toHaveAccessibleDescription(/review each task/);
  await user.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(talk.startLive).not.toHaveBeenCalled();
  expect(talk.shareScreen).not.toHaveBeenCalled();
  expect(talk.close).toHaveBeenCalledOnce();
});

it('shows only connected time and keeps it through chat and mute', async () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(100_000);
  const talk = { ...controller(), active: true, live: { caption: '' } };
  const panel = render(<TalkPanel talk={talk} />);
  expect(screen.queryByRole('timer')).toBeNull();
  const live = { ...talk.live, ready: true, connectedAt: 39_000 };
  panel.rerender(<TalkPanel talk={{ ...talk, live }} />);
  expect(timer()).toHaveTextContent('01:01');
  clock.mockReturnValue(101_000);
  await userEvent.click(screen.getByRole('button', { name: 'Show chat' }));
  expect(timer()).toHaveTextContent('01:02');
  clock.mockReturnValue(3_701_000);
  panel.rerender(<TalkPanel talk={{ ...talk, live, muted: true }} />);
  await userEvent.click(screen.getByRole('button', { name: 'Expand Live' }));
  expect(timer()).toHaveTextContent('1:01:02');
  expect(talk.startLive).not.toHaveBeenCalled();
});

it('keeps regular Talk in the chat and returns to the same video when minimizing Live', async () => {
  const talk = { ...controller(), active: true, label: 'Listening' };
  const panel = render(<TalkPanel talk={talk} />);
  expect(screen.queryByRole('dialog')).toBeNull();
  const video = document.createElement('video');
  panel.rerender(
    <TalkPanel
      talk={{
        ...talk,
        live: {
          caption: '',
          ready: true,
          view: { kind: 'screen', surface: 'Tab', video },
        },
      }}
    />,
  );
  expect(screen.getByRole('dialog')).toContainElement(video);
  await userEvent.click(screen.getByRole('button', { name: 'Show chat' }));
  expect(screen.getByRole('group', { name: 'Talk' })).toContainElement(video);
  await userEvent.click(screen.getByRole('button', { name: 'Expand Live' }));
  expect(screen.getByRole('dialog')).toContainElement(video);
  expect(talk.shareScreen).not.toHaveBeenCalled();
  expect(talk.stopSharing).not.toHaveBeenCalled();
  panel.unmount();
  expect(video.isConnected).toBe(false);
});

it('keeps ordinary Talk available without Live and rejects a stale start after opting out', async () => {
  const available = vi
    .spyOn(capture, 'isTalkAudioSupported')
    .mockReturnValue(true);
  const audio = vi.spyOn(capture, 'createTalkAudio');
  const session = sessionFixture('voice-opt-in');
  const chat = { receipts: [], epoch: 1, send: vi.fn() };
  const { result } = renderHook(() =>
    useTalk(chat, session, session.id, false, [], []),
  );
  try {
    expect(result.current?.startLive).toBeUndefined();
    const panel = render(<TalkPanel talk={result.current!} />);
    expect(screen.getByRole('button', { name: 'Start talking' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Live' })).toBeNull();
    expect(
      screen.getByRole('link', { name: /Enable MiniCPM Live/ }),
    ).toHaveAttribute('href', '#/you/live-voice');
    act(() => saveVoiceSettings({ miniCpmLive: true }));
    const startLive = result.current?.startLive;
    expect(startLive).toBeTypeOf('function');
    panel.rerender(<TalkPanel talk={result.current!} />);
    await userEvent.click(screen.getByRole('button', { name: 'Live' }));
    expect(screen.getByRole('button', { name: 'Start Live' })).toBeVisible();
    act(() => saveVoiceSettings({ miniCpmLive: false }));
    expect(result.current?.startLive).toBeUndefined();
    panel.rerender(<TalkPanel talk={result.current!} />);
    expect(screen.queryByRole('button', { name: 'Start Live' })).toBeNull();
    act(() => startLive?.(true));
    expect(audio).not.toHaveBeenCalled();
    expect(chat.send).not.toHaveBeenCalled();
  } finally {
    available.mockRestore();
    audio.mockRestore();
  }
});

it('leaves no trace of Live in chat unless this computer turned it on', () => {
  vi.mocked(liveAllowed.useLiveAllowed).mockReturnValue(false);
  vi.spyOn(capture, 'isTalkAudioSupported').mockReturnValue(true);
  const session = sessionFixture('voice-hidden');
  const chat = { receipts: [], epoch: 1, send: vi.fn() };
  saveVoiceSettings({ miniCpmLive: true });
  const { result } = renderHook(() =>
    useTalk(chat, session, session.id, false, [], []),
  );
  expect(result.current).toMatchObject({ liveAllowed: false });
  expect(result.current?.startLive).toBeUndefined();
  act(() => result.current?.show());
  render(<TalkPanel talk={result.current!} />);
  expect(screen.getByText('Hands-free Talk')).toBeVisible();
  expect(screen.queryByText(/Live/)).toBeNull();
});

it('keeps the Live setup open when the owner looks at another tab', () => {
  vi.spyOn(capture, 'isTalkAudioSupported').mockReturnValue(true);
  const session = sessionFixture('voice-tabs');
  const chat = { receipts: [], epoch: 1, send: vi.fn() };
  saveVoiceSettings({ miniCpmLive: true });
  const { result } = renderHook(() =>
    useTalk(chat, session, session.id, false, [], []),
  );
  act(() => result.current?.showLive());
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  act(() => void document.dispatchEvent(new Event('visibilitychange')));
  expect(result.current).toMatchObject({ open: true, liveSetup: true });
});

it('shows a Live call and what it needs in the browser tab title', () => {
  document.title = 'animaOS';
  const clock = vi.spyOn(Date, 'now').mockReturnValue(125_000);
  const live = { caption: '', ready: true, connectedAt: 1_000 };
  const talk = { ...idleTalk, active: true, live };
  const title = render(<CallTitle talk={talk} />);
  const show = (status: TalkStatus) =>
    title.rerender(<CallTitle talk={status} />);
  expect(document.title).toBe('● Live 02:04 · Anima');
  clock.mockReturnValue(3_726_000);
  show({
    ...talk,
    live: { ...live, offer: { key: 'task', text: 'Find it.' } },
  });
  expect(document.title).toBe('● Task waiting 1:02:05 · Anima');
  show({ ...talk, approval: true });
  expect(document.title).toContain('Approval needed');
  show({ ...idleTalk, error: 'Idle.', live: { caption: '' } });
  expect(document.title).toBe('Live ended · Anima');
  show(idleTalk);
  expect(document.title).toBe('animaOS');
  show({ ...idleTalk, active: true });
  expect(document.title).toBe('animaOS');
});

it('offers Live with saved browser dictation but respects a disabled microphone', () => {
  vi.spyOn(capture, 'isTalkAudioSupported').mockReturnValue(true);
  const audio = vi.spyOn(capture, 'createTalkAudio');
  const session = sessionFixture('voice-browser');
  const chat = { receipts: [], epoch: 1, send: vi.fn() };
  saveVoiceSettings({ dictationEngine: 'browser' });
  const { result } = renderHook(() =>
    useTalk(chat, session, session.id, false, [], []),
  );
  expect(result.current).toBeUndefined();
  act(() => saveVoiceSettings({ miniCpmLive: true }));
  const oldStart = result.current?.startLive;
  const panel = render(
    <TalkButton talk={result.current!} compact={false} disabled={false} />,
  );
  expect(screen.getByRole('button', { name: 'Live' })).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Talk' })).toBeNull();
  act(() => result.current?.showLive());
  panel.rerender(<TalkPanel talk={result.current!} />);
  expect(screen.getByRole('button', { name: 'Share screen' })).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Back' })).toBeNull();
  act(() => saveVoiceSettings({ dictationEngine: 'off' }));
  expect(result.current).toBeUndefined();
  act(() => oldStart?.(true, 'screen'));
  expect(audio).not.toHaveBeenCalled();
});

it('exposes Live from the composer and only a person can start screen capture', async () => {
  vi.spyOn(liveScreen, 'canShareScreen').mockReturnValue(true);
  const agent = createAgent({ allow: () => true });
  const talk = controller();
  const panel = render(
    <TalkButton
      talk={{ ...talk, open: false }}
      compact={false}
      disabled={false}
    />,
  );
  await userEvent.click(screen.getByRole('button', { name: 'Live' }));
  expect(talk.showLive).toHaveBeenCalledOnce();
  panel.rerender(<TalkPanel talk={{ ...talk, liveSetup: true }} />);
  expect(screen.getByRole('button', { name: 'Start Live' })).toBeVisible();
  const share = screen.getByRole('button', { name: 'Share screen' });
  expect(share).toBeVisible();
  expect(screen.getByText(/one frame per second/i)).toBeVisible();
  expect(agent.snapshot().some((item) => item.label === 'Share screen')).toBe(
    false,
  );
  await act(async () => {
    expect(
      (await agent.act({ steps: [{ ref: 'Share screen', action: 'press' }] }))
        .ok,
    ).toBe(false);
  });
  expect(talk.startLive).not.toHaveBeenCalled();
  await userEvent.click(share);
  expect(talk.startLive).toHaveBeenCalledExactlyOnceWith(
    true,
    'screen',
    undefined,
  );
});

it('shows why display capture is unavailable and leaves voice enabled', () => {
  vi.spyOn(liveScreen, 'canShareScreen').mockReturnValue(false);
  render(<TalkPanel talk={{ ...controller(), liveSetup: true }} />);
  expect(screen.getByRole('button', { name: 'Share screen' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Start Live' })).toBeEnabled();
  expect(screen.getByText(/desktop browser/i)).toBeVisible();
});

it('starts opted-in Live with automatic handoff by default but still requires microphone confirmation', async () => {
  const agent = createAgent({ allow: (step) => !step.confirm });
  const talk = controller();
  render(<TalkPanel talk={talk} />);
  await userEvent.click(screen.getByRole('button', { name: 'Live' }));
  const auto = screen.getByRole('checkbox');
  expect(auto).toBeChecked();
  expect(screen.getByText(/Harder requests/)).toHaveTextContent('chosen-model');
  expect(
    agent
      .snapshot()
      .some((item) => item.label.includes('Send tasks automatically')),
  ).toBe(false);
  await act(async () => {
    const result = await agent.act({
      steps: [{ ref: 'Start Live', action: 'press' }],
    });
    expect(result.ok).toBe(false);
  });
  expect(talk.startLive).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole('button', { name: 'Start Live' }));
  expect(talk.startLive).toHaveBeenCalledExactlyOnceWith(
    true,
    undefined,
    undefined,
  );
});

it('remembers manual review and lets the owner restore automatic sending with the keyboard', async () => {
  const user = userEvent.setup();
  const talk = controller();
  for (const automatic of [true, false, true]) {
    const view = render(<TalkPanel talk={talk} />);
    await user.click(screen.getByRole('button', { name: 'Live' }));
    const checkbox = screen.getByRole('checkbox', {
      name: /Send tasks automatically/,
      checked: automatic,
    });
    checkbox.focus();
    await user.keyboard(' ');
    await user.click(screen.getByRole('button', { name: 'Start Live' }));
    expect(talk.startLive).toHaveBeenLastCalledWith(
      !automatic,
      undefined,
      undefined,
    );
    view.unmount();
  }
});

it.each([true, false])(
  'keeps the previous sending mode on explicit retry (automatic = %s)',
  async (automatic) => {
    const talk = controller();
    render(
      <TalkPanel
        talk={{
          ...talk,
          error: 'Live disconnected.',
          live: { caption: '', retryAutomatic: automatic },
        }}
      />,
    );
    const name = automatic
      ? 'Retry Live with automatic sending'
      : 'Retry Live with review';
    const retry = screen.getByRole('button', { name });
    expect(retry).toHaveAttribute(
      'data-agent-confirm',
      expect.stringContaining(
        automatic ? 'automatically' : 'requires confirmation',
      ),
    );
    expect(talk.startLive).not.toHaveBeenCalled();
    await userEvent.click(retry);
    expect(talk.startLive).toHaveBeenCalledExactlyOnceWith(
      automatic,
      undefined,
      undefined,
    );
  },
);

it('shows the countdown and cancellation without asking for a Send now click', async () => {
  const talk = controller();
  render(
    <TalkPanel
      talk={{
        ...talk,
        active: true,
        live: {
          caption: '',
          seconds: 4,
          offer: { key: 'task', text: 'Check the plan.' },
        },
      }}
    />,
  );
  expect(screen.getByText('Sending to chosen-model in 4s')).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Send now' })).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Cancel task' }));
  expect(talk.decline).toHaveBeenCalledOnce();
  expect(talk.accept).not.toHaveBeenCalled();
});

it('names the destination and closes consent on a provider switch even for the same model', async () => {
  saveVoiceSettings({ miniCpmLive: true });
  const available = vi
    .spyOn(capture, 'isTalkAudioSupported')
    .mockReturnValue(true);
  const chat = { receipts: [], epoch: 1, model: 'my-model', send: () => true };
  const session = sessionFixture('voice-test');
  const { result, rerender } = renderHook(
    (provider: string) =>
      useTalk({ ...chat, provider }, session, session.id, false, [], []),
    { initialProps: 'ollama' },
  );
  try {
    act(() => result.current?.show());
    expect(result.current?.open).toBe(true);
    render(<TalkPanel talk={result.current!} />);
    await userEvent.click(screen.getByRole('button', { name: 'Live' }));
    expect(screen.getByText(/Harder requests/)).toHaveTextContent(
      'my-model via Ollama',
    );
    expect(screen.getByText(/same GPU/)).toBeVisible();
    rerender('openai');
    expect(result.current?.open).toBe(false);
    expect(result.current?.model).toBe('my-model via OpenAI');
    expect(result.current?.localChat).toBe(false);
  } finally {
    available.mockRestore();
  }
});

it('shows the owner the proposed task and requires confirmation for a UI agent to send it', async () => {
  const agent = createAgent({ allow: (step) => !step.confirm });
  const talk = controller();
  const text = 'Check my local notes.';
  render(
    <TalkPanel
      talk={{
        ...talk,
        active: true,
        label: 'Listening',
        live: { caption: 'One moment.', offer: { key: 'task', text } },
      }}
    />,
  );
  expect(screen.getByText(text)).toBeVisible();
  expect(screen.getByText('Send to chosen-model?')).toBeVisible();
  await act(async () => {
    expect(
      (await agent.act({ steps: [{ ref: 'Send now', action: 'press' }] })).ok,
    ).toBe(false);
  });
  expect(talk.accept).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole('button', { name: 'Cancel task' }));
  expect(talk.decline).toHaveBeenCalledOnce();
});

const voiceModels = {
  enabled: true,
  active: 'full',
  models: [
    { id: 'full', name: 'Full', detail: 'The smartest.', tasks: true },
    { id: 'light', name: 'Light', detail: 'The lightest.', tasks: false },
    { id: 'gone', name: 'Gone', detail: 'Missing.', tasks: true },
  ].map((model) => ({
    ...model,
    memoryGib: 10,
    installed: model.id !== 'gone',
  })),
};

it('lets the owner pick a local voice model, remembers it and explains one that only talks', async () => {
  const user = userEvent.setup();
  vi.spyOn(daemon.speech, 'liveModels').mockResolvedValue(voiceModels);
  const agent = createAgent({ allow: () => true });
  const talk = { ...controller(), liveSetup: true };
  const panel = render(<TalkPanel talk={talk} />);
  const picker = await screen.findByRole('combobox', { name: 'Voice model' });
  expect(picker).toHaveTextContent('Full');
  await act(async () => {
    await agent.act({
      steps: [{ ref: 'Voice model', action: 'setValue', args: ['light'] }],
    });
  });
  expect(picker).toHaveTextContent('Full');
  await user.click(picker);
  expect(screen.getByRole('option', { name: 'Gone' })).toHaveAttribute(
    'aria-disabled',
    'true',
  );
  await user.click(screen.getByRole('option', { name: 'Light' }));
  expect(picker).toHaveTextContent('Light');
  expect(screen.queryByRole('checkbox')).toBeNull();
  expect(screen.getByText(/can’t send tasks/)).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Start Live' }));
  expect(talk.startLive).toHaveBeenCalledExactlyOnceWith(
    true,
    undefined,
    voiceModels.models[1],
  );
  panel.unmount();
  const again = render(<TalkPanel talk={talk} />);
  expect(
    await screen.findByRole('combobox', { name: 'Voice model' }),
  ).toHaveTextContent('Light');
  again.unmount();
  saveLiveModel('gone');
  render(<TalkPanel talk={talk} />);
  expect(
    await screen.findByRole('combobox', { name: 'Voice model' }),
  ).toHaveTextContent('Full');
});

it('retries with the same voice model and never mentions tasks it cannot send', async () => {
  const [, light] = voiceModels.models;
  const talk = {
    ...controller(),
    error: 'Live disconnected.',
    live: { caption: '', retryAutomatic: true, model: light },
  };
  const panel = render(<TalkPanel talk={talk} />);
  await userEvent.click(screen.getByRole('button', { name: 'Retry Live' }));
  expect(talk.startLive).toHaveBeenCalledExactlyOnceWith(
    true,
    undefined,
    light,
  );
  panel.rerender(
    <TalkPanel
      talk={{
        ...talk,
        active: true,
        error: undefined,
        live: { caption: '', ready: true, model: light },
      }}
    />,
  );
  expect(screen.getByText(/red button/)).toBeVisible();
  expect(screen.queryByText(/Say goodbye/)).toBeNull();
});
