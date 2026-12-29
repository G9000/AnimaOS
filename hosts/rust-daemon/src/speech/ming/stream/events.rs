//! Decode the pinned worker's single-line audio events with limits across all passages.
use super::super::audio::MAX_PCM;
use anima_service_adapters::SpeechError;
use axum::body::Bytes;
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Deserialize;
use tokio::sync::mpsc;

const MAX_CHUNK: usize = 64 * 1024;
const MAX_LINE: usize = 96 * 1024;

#[derive(Deserialize)]
#[serde(tag = "type")]
enum Event<'a> {
    #[serde(rename = "speech.audio.delta")]
    Delta { audio: &'a str },
    #[serde(rename = "speech.audio.done")]
    Done,
}

#[derive(PartialEq, Eq)]
enum Phase {
    Audio,
    End,
    Complete,
}

pub(super) struct Budget {
    pcm: usize,
    wire: usize,
}

impl Budget {
    pub(super) fn new() -> Self {
        Self {
            pcm: MAX_PCM,
            wire: MAX_PCM * 2,
        }
    }

    pub(super) async fn read(
        &mut self,
        mut response: reqwest::Response,
        output: Option<&mpsc::Sender<Bytes>>,
    ) -> Result<(), SpeechError> {
        let mut decoder = Decoder::new(self);
        while let Some(chunk) = response.chunk().await.map_err(|_| SpeechError::Failed)? {
            for part in chunk.split_inclusive(|byte| *byte == b'\n') {
                if let Some(samples) = decoder.push(part)? {
                    if let Some(output) = output {
                        output
                            .send(samples)
                            .await
                            .map_err(|_| SpeechError::Cancelled)?;
                    }
                }
            }
        }
        decoder.finish()
    }
}

struct Decoder<'a> {
    budget: &'a mut Budget,
    line: Vec<u8>,
    phase: Phase,
    heard_audio: bool,
}

impl<'a> Decoder<'a> {
    fn new(budget: &'a mut Budget) -> Self {
        Self {
            budget,
            line: Vec::new(),
            phase: Phase::Audio,
            heard_audio: false,
        }
    }

    fn push(&mut self, part: &[u8]) -> Result<Option<Bytes>, SpeechError> {
        use SpeechError::InvalidResponse;
        self.budget.wire = self
            .budget
            .wire
            .checked_sub(part.len())
            .ok_or(InvalidResponse)?;
        if part.len() > MAX_LINE - self.line.len() {
            return Err(InvalidResponse);
        }
        self.line.extend_from_slice(part);
        if !part.ends_with(b"\n") {
            return Ok(None);
        }
        self.line.pop();
        if self.line.ends_with(b"\r") {
            self.line.pop();
        }
        if self.line.is_empty() {
            return Ok(None);
        }
        let data = self.line.strip_prefix(b"data: ").ok_or(InvalidResponse)?;
        let samples = match self.phase {
            Phase::End if data == b"[DONE]" => {
                self.phase = Phase::Complete;
                None
            }
            Phase::Audio => match serde_json::from_slice(data).map_err(|_| InvalidResponse)? {
                Event::Delta { audio } => {
                    let pcm = STANDARD.decode(audio).map_err(|_| InvalidResponse)?;
                    if pcm.is_empty() || !pcm.len().is_multiple_of(2) || pcm.len() > MAX_CHUNK {
                        return Err(InvalidResponse);
                    }
                    self.budget.pcm = self
                        .budget
                        .pcm
                        .checked_sub(pcm.len())
                        .ok_or(InvalidResponse)?;
                    self.heard_audio |= pcm.iter().any(|byte| *byte != 0);
                    Some(Bytes::from(pcm))
                }
                Event::Done if self.heard_audio => {
                    self.phase = Phase::End;
                    None
                }
                Event::Done => return Err(InvalidResponse),
            },
            _ => return Err(InvalidResponse),
        };
        self.line.clear();
        Ok(samples)
    }

    fn finish(self) -> Result<(), SpeechError> {
        if self.phase == Phase::Complete && self.line.is_empty() {
            Ok(())
        } else {
            Err(SpeechError::InvalidResponse)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const DELTA: &str = "data: {\"type\":\"speech.audio.delta\",\"audio\":\"AQI=\"}\n\n";
    const END: &str = "data: {\"type\":\"speech.audio.done\",\"timing\":{}}\n\ndata: [DONE]\n\n";

    fn decode(budget: &mut Budget, wire: &str) -> Result<Vec<u8>, SpeechError> {
        let mut decoder = Decoder::new(budget);
        let mut samples = Vec::new();
        for byte in wire.as_bytes().chunks(1) {
            if let Some(frame) = decoder.push(byte)? {
                samples.extend(frame);
            }
        }
        decoder.finish()?;
        Ok(samples)
    }

    #[test]
    fn accepts_split_samples_in_order_and_limits_the_entire_reply() {
        let mut budget = Budget { pcm: 4, wire: 1024 };
        let phrase = format!("{DELTA}{END}");
        assert_eq!(decode(&mut budget, &phrase).unwrap(), [1, 2]);
        assert_eq!(
            decode(&mut budget, &phrase.replace('\n', "\r\n")).unwrap(),
            [1, 2]
        );
        assert_eq!(
            decode(&mut budget, &phrase),
            Err(SpeechError::InvalidResponse)
        );
        let mut limited_wire = Budget {
            pcm: 4,
            wire: phrase.len() - 1,
        };
        assert_eq!(
            decode(&mut limited_wire, &phrase),
            Err(SpeechError::InvalidResponse)
        );
    }

    #[tokio::test]
    async fn bounded_audio_stops_at_a_disconnected_listener() {
        let (tx, mut rx) = mpsc::channel(1);
        let mut budget = Budget::new();
        let response = axum::http::Response::new(format!("{DELTA}{DELTA}{END}"));
        let read = async move { budget.read(response.into(), Some(&tx)).await };
        let (result, ()) = tokio::join!(read, async move {
            assert_eq!(rx.recv().await.unwrap().as_ref(), &[1, 2]);
            drop(rx);
        });
        assert_eq!(result, Err(SpeechError::Cancelled));
    }

    #[test]
    fn rejects_truncated_silent_oversized_or_invalid_streams() {
        for input in [
            DELTA.to_owned(),
            END.to_owned(),
            format!("{DELTA}data: [DONE]\n"),
            format!("{DELTA}{END}{DELTA}"),
            format!("{DELTA}{END}extra"),
            format!("{DELTA}data: {{\"type\":\"error\"}}\n\n{END}"),
            "a".repeat(MAX_LINE + 1),
        ] {
            assert_eq!(
                decode(&mut Budget::new(), &input),
                Err(SpeechError::InvalidResponse)
            );
        }
        for invalid in [
            "",
            "?",
            "AQ==",
            "AAA=",
            &STANDARD.encode(vec![1; MAX_CHUNK + 2]),
        ] {
            let input = format!("{}{END}", DELTA.replace("AQI=", invalid));
            assert_eq!(
                decode(&mut Budget::new(), &input),
                Err(SpeechError::InvalidResponse)
            );
        }
    }
}
