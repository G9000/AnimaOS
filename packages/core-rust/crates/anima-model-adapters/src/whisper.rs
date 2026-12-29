//! In-process, CPU-only Whisper. Installation and the lifetime of the model belong to the host.
use crate::WhisperLanguage;
use anima_core::CancelSignal;
use anima_service_adapters::audio_content::{
    validate_transcript_text, TranscriptionError, WavAudio, MAX_TRANSCRIPT_BYTES,
};
use std::{path::Path, time::Instant};
use whisper_rs::{
    FullParams, SamplingStrategy, WhisperContext, WhisperContextParameters, WhisperVadContext,
    WhisperVadContextParams, WhisperVadParams,
};

const RATE: usize = 16_000;
const SAMPLES_PER_CENTISECOND: f32 = (RATE / 100) as f32;

/// Reuses only the local models. Each recording has its own decoder state.
#[derive(Debug)]
pub struct WhisperEngine {
    model: WhisperContext,
    detector: WhisperVadContext,
}

impl WhisperEngine {
    /// Load the host-verified multilingual weights and Silero voice detector.
    ///
    /// # Errors
    /// Returns `Unavailable` when either model cannot be opened.
    pub fn new(weights: &[u8], detector: &Path) -> Result<Self, TranscriptionError> {
        whisper_rs::install_logging_hooks();
        let mut options = WhisperContextParameters::default();
        options.use_gpu(false);
        let model = WhisperContext::new_from_buffer_with_params(weights, options)
            .map_err(|_| TranscriptionError::Unavailable)?;
        let mut params = WhisperVadContextParams::default();
        params.set_use_gpu(false);
        params.set_n_threads(1);
        let path = detector
            .to_str()
            .filter(|s| !s.contains('\0'))
            .ok_or(TranscriptionError::Unavailable)?;
        let detector =
            WhisperVadContext::new(path, params).map_err(|_| TranscriptionError::Unavailable)?;
        Ok(Self { model, detector })
    }

    /// Transcribe a validated recording in its original language without network or file output.
    ///
    /// # Errors
    /// Reports cancellation, deadline expiry, silence, decoder failure or invalid output.
    pub fn transcribe(
        &mut self,
        audio: &WavAudio,
        language: Option<WhisperLanguage>,
        cancel: &CancelSignal,
        deadline: Instant,
    ) -> Result<String, TranscriptionError> {
        let check = || {
            if cancel.is_cancelled() {
                Err(TranscriptionError::Cancelled)
            } else if Instant::now() >= deadline {
                Err(TranscriptionError::TimedOut)
            } else {
                Ok(())
            }
        };
        check()?;
        let samples = mono_16khz(audio);
        let mut vad = WhisperVadParams::default();
        vad.set_min_speech_duration(120);
        vad.set_speech_pad(200);
        vad.set_min_silence_duration(500);
        let segments = self
            .detector
            .segments_from_samples(vad, &samples)
            .map_err(|_| TranscriptionError::Failed)?;
        let mut speech = Vec::new();
        let mut previous_end = 0;
        for segment in segments {
            let start = previous_end.max((segment.start * SAMPLES_PER_CENTISECOND) as usize);
            let end = samples
                .len()
                .min((segment.end * SAMPLES_PER_CENTISECOND) as usize);
            if start < end {
                speech.extend_from_slice(&samples[start..end]);
                previous_end = end;
            }
        }
        check()?;
        if speech.is_empty() {
            return Err(TranscriptionError::NoSpeech);
        }

        let mut params = FullParams::new(SamplingStrategy::Greedy { best_of: 1 });
        params.set_n_threads(
            std::thread::available_parallelism().map_or(1, |n| n.get().min(4) as i32),
        );
        params.set_language(language.as_ref().map(WhisperLanguage::code));
        params.set_translate(false);
        params.set_no_context(true);
        params.set_print_special(false);
        params.set_print_progress(false);
        params.set_print_realtime(false);
        params.set_print_timestamps(false);
        params.set_suppress_nst(true);
        params.set_temperature_inc(0.);
        let mut state = self
            .model
            .create_state()
            .map_err(|_| TranscriptionError::Failed)?;
        state
            .full(params, &speech)
            .map_err(|_| TranscriptionError::Failed)?;
        check()?;
        let mut bytes = Vec::new();
        for segment in state.as_iter() {
            let part = segment
                .to_bytes()
                .map_err(|_| TranscriptionError::InvalidResponse)?;
            if bytes.len() + part.len() > MAX_TRANSCRIPT_BYTES {
                return Err(TranscriptionError::InvalidResponse);
            }
            bytes.extend_from_slice(part);
        }
        let text = std::str::from_utf8(&bytes).map_err(|_| TranscriptionError::InvalidResponse)?;
        if text.trim().is_empty() {
            return Err(TranscriptionError::NoSpeech);
        }
        validate_transcript_text(text)
    }
}

fn mono_16khz(audio: &WavAudio) -> Vec<f32> {
    let channels = usize::from(audio.info().channels);
    let rate = audio.info().sample_rate as usize;
    let frames: Vec<f32> = audio
        .pcm_bytes()
        .chunks_exact(channels * 2)
        .map(|frame| {
            let sum: f32 = frame
                .chunks_exact(2)
                .map(|s| f32::from(i16::from_le_bytes([s[0], s[1]])))
                .sum();
            sum / (32768. * channels as f32)
        })
        .collect();
    if rate == RATE {
        return frames;
    }
    let count = (frames.len() as u64 * RATE as u64).div_ceil(rate as u64) as usize;
    if rate > RATE {
        // Average the covered interval so 48 kHz uploads retain all three samples per step.
        return (0..count)
            .map(|i| {
                let start = i as u64 * rate as u64;
                let end = (start + rate as u64).min(frames.len() as u64 * RATE as u64);
                let mut sum = 0.;
                let mut cursor = start;
                while cursor < end {
                    let frame = cursor / RATE as u64;
                    let next = end.min((frame + 1) * RATE as u64);
                    sum += frames[frame as usize] * (next - cursor) as f32;
                    cursor = next;
                }
                sum / (end - start) as f32
            })
            .collect();
    }
    (0..count)
        .map(|i| {
            let position = i as f64 * rate as f64 / RATE as f64;
            let start = position as usize;
            let next = (start + 1).min(frames.len() - 1);
            frames[start] + (frames[next] - frames[start]) * position.fract() as f32
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn recording(rate: u32, channels: u16, samples: &[i16]) -> WavAudio {
        let size = (samples.len() * 2) as u32;
        let align = channels * 2;
        let mut bytes = b"RIFF".to_vec();
        bytes.extend((36 + size).to_le_bytes());
        bytes.extend(b"WAVEfmt ");
        bytes.extend(16u32.to_le_bytes());
        bytes.extend(1u16.to_le_bytes());
        bytes.extend(channels.to_le_bytes());
        bytes.extend(rate.to_le_bytes());
        bytes.extend((rate * u32::from(align)).to_le_bytes());
        bytes.extend(align.to_le_bytes());
        bytes.extend(16u16.to_le_bytes());
        bytes.extend(b"data");
        bytes.extend(size.to_le_bytes());
        bytes.extend(samples.iter().flat_map(|s| s.to_le_bytes()));
        WavAudio::parse(bytes).unwrap()
    }

    #[test]
    fn microphone_and_stereo_uploads_produce_normalized_samples() {
        let mono = recording(16_000, 1, &[i16::MIN, 0, 16_384]);
        assert_eq!(mono_16khz(&mono), [-1., 0., 0.5]);
        let stereo = recording(8_000, 2, &[16_384, -16_384, 0, 16_384]);
        assert_eq!(mono_16khz(&stereo), [0., 0.125, 0.25, 0.25]);
        let downsample = recording(48_000, 1, &[16_384, 0, -16_384, 0, 16_384]);
        assert_eq!(mono_16khz(&downsample), [0., 0.25]);
        for rate in [11_025, 22_050, 44_100, 48_000] {
            let sample = recording(rate, 1, &vec![16_384; rate as usize]);
            assert_eq!(mono_16khz(&sample), vec![0.5; RATE]);
        }
    }
}
