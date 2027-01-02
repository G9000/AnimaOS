const START_BUFFER_SECONDS = 0.22;
const MAX_SECONDS = 120;

export function createTalkPlayback(
  onPlaying: (playing: boolean) => void,
  onError: (message: string) => void,
  continuous = false,
) {
  // Use a separate output clock so a pause never suspends the microphone.
  const context = new AudioContext({ latencyHint: 'interactive' });
  const sources = new Set<AudioBufferSourceNode>();
  const partial = new Uint8Array(2 * (44_100 / 50));
  let pending = 0;
  let rate = 0;
  let bytes = 0;
  let until = 0;
  let paused = false;
  let playing = false;
  let closed = false;
  let drained: (() => void) | undefined;

  function report() {
    const active = !paused && sources.size > 0;
    if (active === playing) return;
    playing = active;
    onPlaying(active);
  }

  function complete() {
    rate = bytes = pending = until = 0;
    drained?.();
    drained = undefined;
    report();
  }

  function schedule(data: Uint8Array) {
    const pcm = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const buffer = context.createBuffer(1, data.length / 2, rate);
    const floats = buffer.getChannelData(0);
    for (let i = 0; i < floats.length; i++) {
      floats[i] = pcm.getInt16(i * 2, true) / 32768;
    }
    const node = context.createBufferSource();
    node.buffer = buffer;
    node.connect(context.destination);
    node.addEventListener(
      'ended',
      () => {
        if (!sources.delete(node)) return;
        node.disconnect();
        if (drained && !sources.size) complete();
        else report();
      },
      { once: true },
    );
    const now = context.currentTime;
    const at = until > now ? until : now + START_BUFFER_SECONDS;
    try {
      node.start(at);
    } catch (error) {
      node.disconnect();
      throw error;
    }
    sources.add(node);
    until = at + buffer.duration;
    report();
  }

  function enqueue(chunk: Uint8Array, sampleRate: 44100 | 24000 = 44100) {
    if (closed || !chunk.length) return;
    if (
      drained ||
      (rate && sampleRate !== rate) ||
      (continuous
        ? Math.max(0, until - context.currentTime) +
            chunk.length / (sampleRate * 2) >
          8
        : bytes + chunk.length > sampleRate * 2 * MAX_SECONDS)
    )
      throw new Error('Invalid speech stream.');
    rate = sampleRate;
    bytes += chunk.length;
    // HTTP boundaries can split a sample. Batch tiny packets into at least 20 ms.
    if (pending + chunk.length < (rate / 50) * 2) {
      partial.set(chunk, pending);
      pending += chunk.length;
      return;
    }
    let data = chunk;
    if (pending) {
      data = new Uint8Array(pending + chunk.length);
      data.set(partial.subarray(0, pending));
      data.set(chunk, pending);
    }
    pending = data.length % 2;
    if (pending) partial[0] = data[data.length - 1];
    schedule(data.subarray(0, data.length - pending));
  }

  async function finish() {
    if (closed) return;
    if (drained || pending % 2) throw new Error('Incomplete speech stream.');
    if (pending) {
      schedule(partial.subarray(0, pending));
      pending = 0;
    }
    if (!sources.size) return complete();
    await new Promise<void>((resolve) => {
      drained = resolve;
    });
  }

  function setPaused(value: boolean) {
    if (closed || paused === value) return;
    paused = value;
    const work = value ? context.suspend() : context.resume();
    void work.catch(() => {
      if (!closed && value === paused)
        onError('Audio playback was interrupted.');
    });
    report();
  }

  function clear() {
    for (const node of sources) {
      node.disconnect();
      node.stop();
    }
    sources.clear();
    partial.fill(0);
    complete();
    setPaused(false);
  }

  return {
    start: () => context.resume(),
    enqueue,
    finish,
    pause: () => setPaused(true),
    resume: () => setPaused(false),
    clear,
    stop() {
      if (closed) return;
      closed = true;
      clear();
      void context.close().catch(() => {});
    },
  };
}
