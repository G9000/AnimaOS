//! CPU inference for the ONNX Community export of Kokoro-82M v1.0.

use crate::speech::check_control;
use anima_core::CancelSignal;
use anima_service_adapters::{SpeechAudio, SpeechError, SpeechText, MAX_SPEECH_PCM_BYTES};
use loqui_g2p::{Dialect, G2p, OovFallback};
use ort::{session::Session, value::Tensor};
use std::{collections::HashMap, time::Instant};

const STYLE_DIM: usize = 256;
const STYLE_ROWS: usize = 510;
// Keep CPU work between cancellation checks well inside the 510-phoneme window.
const BATCH_LIMIT: usize = 192;
const SAMPLES_PER_MS: usize = 24;

/// A reusable, blocking speech session. The caller verifies the model assets.
pub struct Engine {
    session: Session,
    vocab: HashMap<char, i64>,
    phonemizer: Option<G2p>,
}

impl Engine {
    /// Loads a verified ONNX graph and its single-character phoneme vocabulary.
    pub fn new(model: &[u8], tokenizer: &[u8]) -> Result<Self, SpeechError> {
        let vocab = vocabulary(tokenizer)?;
        let env = crate::onnx_environment().map_err(|_| SpeechError::Unavailable)?;
        let session = Session::builder(&env)
            .map_err(|_| SpeechError::Unavailable)?
            .with_intra_threads(4)
            .map_err(|_| SpeechError::Unavailable)?
            .with_intra_op_spinning(false)
            .map_err(|_| SpeechError::Unavailable)?
            .commit_from_memory(model)
            .map_err(|_| SpeechError::Unavailable)?;
        Ok(Self {
            session,
            vocab,
            phonemizer: None,
        })
    }

    /// Reads one reply in the selected voice, returning only complete audio.
    pub fn synthesize(
        &mut self,
        text: &SpeechText,
        voice: &[u8],
        british: bool,
        cancel: &CancelSignal,
        deadline: Instant,
    ) -> Result<SpeechAudio, SpeechError> {
        check_control(cancel, deadline)?;
        let dialect = if british {
            Dialect::British
        } else {
            Dialect::American
        };
        if self
            .phonemizer
            .as_ref()
            .is_none_or(|p| p.dialect() != dialect)
        {
            self.phonemizer =
                Some(G2p::new(dialect, OovFallback::Neural).map_err(|_| SpeechError::Unavailable)?);
        }
        let g2p = self.phonemizer.as_ref().ok_or(SpeechError::Unavailable)?;
        let mut pcm = Vec::new();
        for line in text
            .as_str()
            .lines()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            let mut phones = Vec::new();
            for phrase in phrases(line) {
                check_control(cancel, deadline)?;
                if !phones.is_empty() {
                    phones.push(' ');
                }
                phones.extend(
                    g2p.phonemize(&phrase)
                        .chars()
                        .filter(|c| *c != '$' && self.vocab.contains_key(c)),
                );
            }
            let mut rest = phones.as_slice();
            let mut pause_ms = 220;
            while !rest.is_empty() {
                check_control(cancel, deadline)?;
                let (batch, next) = rest.split_at(batch_end(rest));
                rest = next;
                if !batch.iter().any(|c| c.is_alphabetic()) {
                    continue;
                }
                let ids = batch.iter().map(|c| self.vocab[c]).collect();
                infer(&mut self.session, ids, voice, &mut pcm, pause_ms)?;
                pause_ms = match batch.last() {
                    Some('.' | '!' | '?' | '…') => 150,
                    Some(',' | ';' | ':' | '—') => 70,
                    _ => 25,
                };
            }
        }
        check_control(cancel, deadline)?;
        if pcm.is_empty() {
            return Err(SpeechError::InvalidInput);
        }
        SpeechAudio::from_pcm24k(pcm)
    }
}

fn vocabulary(tokenizer: &[u8]) -> Result<HashMap<char, i64>, SpeechError> {
    let mut data: serde_json::Value =
        serde_json::from_slice(tokenizer).map_err(|_| SpeechError::Unavailable)?;
    let table = data
        .pointer_mut("/model/vocab")
        .ok_or(SpeechError::Unavailable)?
        .take();
    let vocab: HashMap<char, i64> =
        serde_json::from_value(table).map_err(|_| SpeechError::Unavailable)?;
    if vocab.get(&'$') != Some(&0) || !vocab.contains_key(&' ') {
        return Err(SpeechError::Unavailable);
    }
    Ok(vocab)
}

// The neural fallback silently truncates long spellings. Split those explicitly
// and keep Markdown links from being interpreted as Misaki pronunciation overrides.
fn phrases(line: &str) -> Vec<String> {
    let mut groups = Vec::new();
    let mut group = String::new();
    for word in line.split(|c: char| c.is_whitespace() || c == '[') {
        let letters: Vec<_> = word.chars().collect();
        for part in letters.chunks(loqui_g2p::MAX_WORD_CHARS) {
            if group.len() >= BATCH_LIMIT {
                groups.push(std::mem::take(&mut group));
            }
            if !group.is_empty() {
                group.push(' ');
            }
            group.extend(part);
        }
    }
    if !group.is_empty() {
        groups.push(group);
    }
    groups
}

fn batch_end(phones: &[char]) -> usize {
    if phones.len() <= BATCH_LIMIT {
        return phones.len();
    }
    let window = &phones[..BATCH_LIMIT];
    for marks in [".!?…", ",;:—", " "] {
        if let Some(i) = window.iter().rposition(|c| marks.contains(*c)) {
            if i >= BATCH_LIMIT / 4 || marks == " " {
                return i + 1;
            }
        }
    }
    BATCH_LIMIT
}

fn style_for(voice: &[u8], count: usize) -> Result<Vec<f32>, SpeechError> {
    let (floats, []) = voice.as_chunks::<4>() else {
        return Err(SpeechError::Unavailable);
    };
    if floats.len() != STYLE_ROWS * STYLE_DIM || count >= STYLE_ROWS {
        return Err(SpeechError::Unavailable);
    }
    let offset = count * STYLE_DIM;
    let row: Vec<_> = floats[offset..offset + STYLE_DIM]
        .iter()
        .map(|b| f32::from_le_bytes(*b))
        .collect();
    if row.iter().any(|v| !v.is_finite()) {
        return Err(SpeechError::Unavailable);
    }
    Ok(row)
}

fn infer(
    session: &mut Session,
    mut ids: Vec<i64>,
    voice: &[u8],
    pcm: &mut Vec<u8>,
    pause_ms: usize,
) -> Result<(), SpeechError> {
    let style = style_for(voice, ids.len())?;
    ids.insert(0, 0);
    ids.push(0);
    let failed = |_| SpeechError::Failed;
    let outputs = session
        .run(ort::inputs! {
            "input_ids" => Tensor::from_array(([1, ids.len()], ids)).map_err(failed)?,
            "style" => Tensor::from_array(([1, STYLE_DIM], style)).map_err(failed)?,
            "speed" => Tensor::from_array(([1], vec![1.0_f32])).map_err(failed)?,
        })
        .map_err(failed)?;
    let audio = outputs
        .values()
        .next()
        .ok_or(SpeechError::InvalidResponse)?;
    let (shape, samples) = audio
        .try_extract_tensor::<f32>()
        .map_err(|_| SpeechError::InvalidResponse)?;
    if !matches!(&shape[..], [_] | [1, _] | [1, 1, _]) {
        return Err(SpeechError::InvalidResponse);
    }
    append_samples(pcm, samples, pause_ms)
}

fn append_samples(pcm: &mut Vec<u8>, samples: &[f32], pause_ms: usize) -> Result<(), SpeechError> {
    let gap = if pcm.is_empty() {
        0
    } else {
        pause_ms * SAMPLES_PER_MS
    };
    let remaining = (MAX_SPEECH_PCM_BYTES - pcm.len()) / 2;
    if gap + samples.len() > remaining
        || samples.iter().any(|s| !s.is_finite())
        || !samples.iter().any(|s| s.abs() > 0.001)
    {
        return Err(SpeechError::InvalidResponse);
    }
    pcm.reserve((gap + samples.len()) * 2);
    pcm.resize(pcm.len() + gap * 2, 0);
    for sample in samples {
        let value = (sample * 32_768.0).round() as i16;
        pcm.extend_from_slice(&value.to_le_bytes());
    }
    Ok(())
}

#[cfg(test)]
mod tests;
