const maxJpegBytes = 256 * 1024;
const maxEncoded = Math.floor(maxJpegBytes / 3) * 4;
export type LiveViewKind = 'screen' | 'camera';
export type LiveView = Awaited<ReturnType<typeof openView>>;

export function canShareScreen() {
  return typeof navigator.mediaDevices?.getDisplayMedia === 'function';
}

export async function chooseLiveScreen(signal: AbortSignal, ended: () => void) {
  const stream = await navigator.mediaDevices.getDisplayMedia({
    audio: false,
    video: { displaySurface: 'window', frameRate: { ideal: 2, max: 4 } },
  });
  return openView('screen', stream, signal, ended);
}

export async function openLiveCamera(
  signal: AbortSignal,
  ended: () => void,
  deviceId?: string,
) {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: {
      width: { ideal: 1920 },
      height: { ideal: 1080 },
      frameRate: { ideal: 30 },
      ...(deviceId
        ? { deviceId: { ideal: deviceId } }
        : { facingMode: { ideal: 'environment' } }),
    },
  });
  return openView('camera', stream, signal, ended);
}

export function createCameraList() {
  let cameras: readonly MediaDeviceInfo[] = [];
  return {
    read: () => cameras,
    watch(changed: () => void) {
      const media = navigator.mediaDevices;
      let current = true;
      const refresh = () =>
        void media.enumerateDevices().then(
          (devices) => {
            if (!current) return;
            cameras = devices.filter(({ kind }) => kind === 'videoinput');
            changed();
          },
          () => {},
        );
      refresh();
      media.addEventListener?.('devicechange', refresh);
      return () => {
        current = false;
        media.removeEventListener?.('devicechange', refresh);
      };
    },
  };
}

async function openView(
  kind: LiveViewKind,
  stream: MediaStream,
  signal: AbortSignal,
  ended: () => void,
) {
  const [track] = stream.getVideoTracks();
  const video = document.createElement('video');
  const canvas = document.createElement('canvas');
  let closed = false;
  function stop() {
    if (closed) return;
    closed = true;
    signal.removeEventListener('abort', stop);
    track?.removeEventListener('ended', ended);
    stream.getTracks().forEach((t) => t.stop());
    video.srcObject = null;
    canvas.width = canvas.height = 0;
  }
  try {
    if (
      signal.aborted ||
      track?.readyState !== 'live' ||
      stream.getTracks().length !== 1
    )
      throw new Error('View unavailable');
    signal.addEventListener('abort', stop, { once: true });
    video.muted = true;
    video.playsInline = true;
    video.setAttribute('aria-hidden', 'true');
    video.srcObject = stream;
    let unavailable!: () => void;
    const failed = new Promise<never>((_, reject) => {
      unavailable = () => reject(new Error('View unavailable'));
    });
    const timer = setTimeout(unavailable, 10_000);
    track.addEventListener('ended', unavailable);
    signal.addEventListener('abort', unavailable);
    try {
      await Promise.race([video.play(), failed]);
    } finally {
      clearTimeout(timer);
      track.removeEventListener('ended', unavailable);
      signal.removeEventListener('abort', unavailable);
    }
    if (closed || track.readyState !== 'live') throw new Error('View ended');
    track.addEventListener('ended', ended, { once: true });
    const { displaySurface, deviceId } = track.getSettings();
    return {
      kind,
      video,
      deviceId,
      surface:
        kind === 'camera'
          ? track.label
          : displaySurface === 'window'
            ? 'Window'
            : displaySurface === 'browser'
              ? 'Tab'
              : 'Screen',
      stop,
      pause(paused: boolean) {
        if (!closed) track.enabled = !paused;
      },
      frame(): string | undefined {
        if (
          closed ||
          !track.enabled ||
          track.muted ||
          track.readyState !== 'live' ||
          video.readyState < 2 ||
          !video.videoWidth ||
          !video.videoHeight
        )
          return;
        const scale = Math.min(
          1,
          896 / video.videoWidth,
          672 / video.videoHeight,
        );
        canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
        canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
        try {
          const ctx = canvas.getContext('2d', { alpha: false });
          if (!ctx) return;
          ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
          for (const quality of [0.86, 0.6, 0.35]) {
            const url = canvas.toDataURL('image/jpeg', quality);
            const prefix = 'data:image/jpeg;base64,';
            if (
              url.startsWith(prefix) &&
              url.length - prefix.length <= maxEncoded
            )
              return url.slice(prefix.length);
          }
          return undefined;
        } finally {
          canvas.width = 0;
        }
      },
    };
  } catch (error) {
    stop();
    throw error;
  }
}
