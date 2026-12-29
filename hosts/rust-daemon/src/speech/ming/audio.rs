use super::MingVoice;
use anima_service_adapters::{SpeechAudio, SpeechError, SpeechText, MAX_SPEECH_DURATION_MS};
use serde_json::json;
use std::{fs, io::Read, path::Path};
use unicode_segmentation::UnicodeSegmentation;

pub(super) const MAX_PCM: usize = 44_100 * 2 * MAX_SPEECH_DURATION_MS as usize / 1_000;
const MAX_FRAGMENTS: usize = 64;

// Ming can stop after the first few sentences. Keep short lead-ins with their next
// sentence, and let one offline model session read the whole sequence in order.
pub(super) fn fragments(text: &str) -> Result<Vec<String>, SpeechError> {
    let mut parts: Vec<String> = Vec::new();
    for sentence in text.split_sentence_bounds() {
        let mut rest = sentence.trim();
        while !rest.is_empty() {
            let end = rest.char_indices().nth(120).map_or(rest.len(), |(at, _)| {
                rest[..at].rfind(char::is_whitespace).unwrap_or(at)
            });
            let (part, tail) = rest.split_at(end);
            if let Some(last) = parts.last_mut().filter(|last| {
                last.chars().count() <= 22 && last.chars().count() + part.chars().count() < 60
            }) {
                last.push(' ');
                last.push_str(part);
            } else {
                if parts.len() == MAX_FRAGMENTS {
                    return Err(SpeechError::InvalidInput);
                }
                parts.push(part.to_owned());
            }
            rest = tail.trim_start();
        }
    }
    if parts.is_empty() {
        return Err(SpeechError::InvalidInput);
    }
    Ok(parts)
}

pub(super) fn write_requests(
    root: &Path,
    text: &SpeechText,
    voice: MingVoice,
) -> Result<usize, SpeechError> {
    let requests = fragments(text.as_str())?
        .into_iter()
        .enumerate()
        .map(|(i, text)| {
            json!({
                "id": format!("part{i}"),
                "text": text,
                "options": {"template_name": "ip", "voice_id": voice, "language": "en"}
            })
        })
        .collect::<Vec<_>>();
    let file =
        fs::File::create_new(root.join("request.json")).map_err(|_| SpeechError::Unavailable)?;
    serde_json::to_writer(file, &requests).map_err(|_| SpeechError::Unavailable)?;
    Ok(requests.len())
}

pub(super) fn read_audio(root: &Path, parts: usize) -> Result<SpeechAudio, SpeechError> {
    let mut pcm = Vec::new();
    for index in 0..parts {
        let path = root.join(format!("part{index}.wav"));
        let metadata = path.symlink_metadata().map_err(|_| SpeechError::Failed)?;
        let max_len = MAX_PCM - pcm.len() + 44;
        if !metadata.is_file() || metadata.len() > max_len as u64 {
            return Err(SpeechError::InvalidResponse);
        }
        let mut file = fs::File::open(path).map_err(|_| SpeechError::Failed)?;
        let mut header = [0_u8; 44];
        file.read_exact(&mut header)
            .map_err(|_| SpeechError::InvalidResponse)?;
        let payload = u32::from_le_bytes(header[40..44].try_into().unwrap()) as usize;
        if payload == 0
            || !payload.is_multiple_of(2)
            || payload > max_len - 44
            || metadata.len() != payload as u64 + 44
            || &header[..4] != b"RIFF"
            || header[4..8] != ((payload + 36) as u32).to_le_bytes()
            || &header[8..16] != b"WAVEfmt "
            || header[16..20] != 16_u32.to_le_bytes()
            || header[20..24] != [1, 0, 1, 0]
            || header[24..28] != 44_100_u32.to_le_bytes()
            || header[28..32] != 88_200_u32.to_le_bytes()
            || header[32..36] != [2, 0, 16, 0]
            || &header[36..40] != b"data"
        {
            return Err(SpeechError::InvalidResponse);
        }
        let start = pcm.len();
        pcm.resize(start + payload, 0);
        file.read_exact(&mut pcm[start..])
            .map_err(|_| SpeechError::InvalidResponse)?;
    }
    if pcm.iter().all(|&byte| byte == 0) {
        return Err(SpeechError::InvalidResponse);
    }
    SpeechAudio::from_pcm44k1(pcm)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preview_keeps_the_final_question_and_long_text_remains_ordered() {
        let preview = "Hello, I'm Anima. This is how my replies will sound. Ready to get started?";
        let parts = fragments(preview).unwrap();
        assert_eq!(parts.len(), 2);
        assert_eq!(parts.last().unwrap(), "Ready to get started?");
        assert_eq!(parts.join(" "), preview);
        let text = format!("Value 3.14.\n‘Hello!’ {}🫧", "Café ".repeat(150));
        let parts = fragments(&text).unwrap();
        assert!(parts
            .iter()
            .all(|s| !s.is_empty() && s.chars().count() <= 120));
        assert_eq!(
            parts.join(" ").split_whitespace().collect::<Vec<_>>(),
            text.split_whitespace().collect::<Vec<_>>()
        );
        let long = "語".repeat(2048);
        assert_eq!(fragments(&long).unwrap().concat(), long);
        assert!(fragments(&"Once upon a time there was rain. ".repeat(65)).is_err());
    }

    #[test]
    fn selected_text_stays_in_a_json_string_and_cannot_select_files_or_flags() {
        let directory = tempfile::tempdir().unwrap();
        let text = SpeechText::new(r#"--model x "voice_ref": "other.wav""#.to_owned()).unwrap();
        assert_eq!(
            write_requests(directory.path(), &text, MingVoice::UsEmma).unwrap(),
            1
        );
        let value: serde_json::Value =
            serde_json::from_slice(&fs::read(directory.path().join("request.json")).unwrap())
                .unwrap();
        assert_eq!(value[0]["options"]["voice_id"], "US_Emma");
        assert_eq!(value[0]["text"], text.as_str());
        assert!(value[0].get("voice_ref").is_none());
    }

    #[test]
    fn clips_must_be_complete_native_pcm_in_request_order() {
        let dir = tempfile::tempdir().unwrap();
        let sample = |part: usize, bytes: &[u8]| {
            fs::write(dir.path().join(format!("part{part}.wav")), bytes).unwrap()
        };
        let a = SpeechAudio::from_pcm44k1(vec![1, 2, 3, 4]).unwrap();
        let b = SpeechAudio::from_pcm44k1(vec![5, 6]).unwrap();
        sample(0, a.wav_bytes());
        assert!(read_audio(dir.path(), 2).is_err());
        sample(1, b.wav_bytes());
        assert_eq!(
            &read_audio(dir.path(), 2).unwrap().wav_bytes()[44..],
            &[1, 2, 3, 4, 5, 6]
        );
        for offset in [0, 4, 8, 16, 20, 22, 24, 28, 32, 34, 36, 40] {
            let mut invalid = a.wav_bytes().to_vec();
            invalid[offset] ^= 1;
            sample(0, &invalid);
            assert!(read_audio(dir.path(), 2).is_err());
        }
        sample(0, &a.wav_bytes()[..45]);
        assert!(read_audio(dir.path(), 1).is_err());
        sample(0, SpeechAudio::from_pcm24k(vec![1, 2]).unwrap().wav_bytes());
        assert!(read_audio(dir.path(), 1).is_err());
        sample(
            0,
            SpeechAudio::from_pcm44k1(vec![0, 0]).unwrap().wav_bytes(),
        );
        assert!(read_audio(dir.path(), 1).is_err());
    }
}
