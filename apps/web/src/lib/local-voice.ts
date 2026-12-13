import { DaemonHttpError } from '@animaos/sdk';

export const MIC_START_TIMEOUT_MS = 30_000;
// Allow the daemon's 46-second request deadline to return its own error first.
export const LOCAL_RESPONSE_TIMEOUT_MS = 50_000;
export const MIC_START_TIMEOUT_MESSAGE =
  'Recording did not start. Check microphone access and try again.';

/** Never put backend diagnostics, paths or arbitrary response text in the composer. */
export function localVoiceFailure(
  error: unknown,
  context: 'composer' | 'preview' | 'attachment' = 'composer',
) {
  const status = error instanceof DaemonHttpError ? error.status : undefined;
  const body: unknown = error instanceof DaemonHttpError ? error.body : null;
  if (
    status === 422 &&
    body &&
    typeof body === 'object' &&
    'code' in body &&
    body.code === 'no_speech'
  ) {
    return {
      message:
        context === 'attachment'
          ? 'No speech detected in this recording. Try a different WAV file.'
          : 'No speech detected. Check your microphone and speak a little closer.',
      retry: false,
      silent: true,
    };
  }
  switch (status) {
    case 401:
    case 403:
      return {
        message: 'Open the owner console to use local dictation.',
        retry: false,
      };
    case 404:
    case 409:
      return {
        message:
          'This dictation is no longer active. Record again in the current chat.',
        retry: false,
      };
    case 413:
    case 415:
    case 422:
      return {
        message: 'This recording could not be read. Try a shorter recording.',
        retry: false,
      };
    case 429:
      return {
        message: 'Local Whisper is busy. Try again in a moment.',
        retry: true,
      };
    case 408:
    case 504:
      return { message: 'Local Whisper timed out.', retry: true };
    default: {
      const message =
        context === 'preview'
          ? 'Local Whisper is unavailable. Check that the daemon has local transcription enabled, Python with faster-whisper, and the model files.'
          : status === 503
            ? 'Local Whisper is unavailable. Check the local model in Profile.'
            : 'Local Whisper could not finish. Check the local model in Profile.';
      return { message, retry: true };
    }
  }
}
