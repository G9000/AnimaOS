use super::*;
use std::{path::PathBuf, time::Duration};

#[test]
fn reads_unicode_phoneme_ids_and_rejects_invalid_padding() {
    let tokenizer = r#"{"model":{"vocab":{"$":0," ":16,"ɜ":86,"ˈ":156}}}"#;
    let vocab = vocabulary(tokenizer.as_bytes()).unwrap();
    assert_eq!(vocab[&'ɜ'], 86);
    assert_eq!(vocab[&'ˈ'], 156);
    for invalid in [r#"{"model":{"vocab":{"$":6," ":16}}}"#, "{}", ""] {
        assert_eq!(
            vocabulary(invalid.as_bytes()),
            Err(SpeechError::Unavailable)
        );
    }
}

#[test]
fn bounds_phonemization_without_losing_long_spellings_or_interpreting_overrides() {
    let word = "ê".repeat(400);
    let groups = phrases(&format!("[Hello](/abc/) {word} end"));
    assert!(groups.len() > 1);
    let joined = groups.join(" ");
    assert_eq!(joined.replace(' ', ""), format!("Hello](/abc/){word}end"));
    assert!(joined
        .split_whitespace()
        .all(|word| word.chars().count() <= loqui_g2p::MAX_WORD_CHARS));
}

#[test]
fn chooses_a_natural_break_without_omitting_the_tail() {
    let mut phones = vec!['ɜ'; BATCH_LIMIT * 3 + 8];
    phones[90] = '.';
    phones[155] = ',';
    phones[180] = ' ';
    phones[300] = ' ';
    assert_eq!(batch_end(&phones), 91);
    let mut rest = phones.as_slice();
    let mut parts = Vec::new();
    while !rest.is_empty() {
        let end = batch_end(rest);
        assert!((1..=BATCH_LIMIT).contains(&end));
        let (batch, next) = rest.split_at(end);
        parts.push(batch);
        rest = next;
    }
    assert_eq!(parts.concat(), phones);
    assert!(parts.iter().any(|part| part.len() == BATCH_LIMIT));
}

#[test]
fn reads_little_endian_style_rows_by_unpadded_token_count() {
    let mut voice = vec![0; STYLE_ROWS * STYLE_DIM * 4];
    let offset = 12 * STYLE_DIM * 4;
    voice[offset..offset + 4].copy_from_slice(&0.25_f32.to_le_bytes());
    assert_eq!(style_for(&voice, 12).unwrap()[0], 0.25);
    assert_eq!(style_for(&voice, 14).unwrap()[0], 0.0);
    voice[offset..offset + 4].copy_from_slice(&f32::NAN.to_le_bytes());
    assert_eq!(style_for(&voice, 12), Err(SpeechError::Unavailable));
    assert_eq!(style_for(&voice[..4], 0), Err(SpeechError::Unavailable));
    assert_eq!(style_for(&voice, STYLE_ROWS), Err(SpeechError::Unavailable));
}

#[test]
fn encodes_pcm16_with_saturating_peaks_and_only_interior_pauses() {
    let mut bytes = Vec::new();
    append_samples(&mut bytes, &[-1.4, 0.5, 1.2], 100).unwrap();
    assert_eq!(bytes, [0, 128, 0, 64, 255, 127]);
    append_samples(&mut bytes, &[-0.25], 1).unwrap();
    assert_eq!(bytes[6..54], [0; 48]);
    assert_eq!(bytes[54..], (-8192_i16).to_le_bytes());
}

#[test]
fn rejects_invalid_or_excessive_audio_including_gaps_without_returning_a_prefix() {
    let mut bytes = Vec::new();
    for invalid in [&[][..], &[0.0], &[0.5, f32::INFINITY], &[f32::NAN]] {
        assert_eq!(
            append_samples(&mut bytes, invalid, 0),
            Err(SpeechError::InvalidResponse)
        );
        assert!(bytes.is_empty());
    }
    bytes.resize(MAX_SPEECH_PCM_BYTES - 2, 0);
    assert_eq!(
        append_samples(&mut bytes, &[0.5], 1),
        Err(SpeechError::InvalidResponse)
    );
    append_samples(&mut bytes, &[0.5], 0).unwrap();
    assert_eq!(bytes.len(), MAX_SPEECH_PCM_BYTES);
    assert_eq!(
        append_samples(&mut bytes, &[0.5], 0),
        Err(SpeechError::InvalidResponse)
    );
}

#[test]
#[ignore = "requires the verified Kokoro voice pack in ANIMAOS_KOKORO_TEST_DIR"]
fn local_kokoro_speaks_across_batches_and_dialects() {
    let dir = PathBuf::from(std::env::var_os("ANIMAOS_KOKORO_TEST_DIR").unwrap());
    let read = |name: &str| std::fs::read(dir.join(name)).unwrap();
    let mut engine = Engine::new(&read("model_quantized.onnx"), &read("tokenizer.json")).unwrap();
    let text =
        SpeechText::new("Take a short walk with me, and listen to the birds. ".repeat(6)).unwrap();
    let mut previous = None;
    for (name, british) in [("af_heart.bin", false), ("bm_george.bin", true)] {
        let start = Instant::now();
        let audio = engine
            .synthesize(
                &text,
                &read(name),
                british,
                &CancelSignal::new(),
                start + Duration::from_secs(45),
            )
            .unwrap();
        println!(
            "{name}: {} ms of speech in {:?}",
            audio.duration_ms(),
            start.elapsed()
        );
        assert!(audio.duration_ms() > 10_000);
        assert!(audio.wav_bytes()[44..].iter().any(|&b| b != 0));
        if let Some(bytes) = previous {
            assert!(bytes != audio.wav_bytes());
        }
        previous = Some(audio.into_bytes());
    }
    let cancelled = CancelSignal::new();
    cancelled.cancel();
    assert_eq!(
        engine
            .synthesize(&text, &[], false, &cancelled, Instant::now())
            .unwrap_err(),
        SpeechError::Cancelled
    );
    assert_eq!(
        engine
            .synthesize(&text, &[], false, &CancelSignal::new(), Instant::now())
            .unwrap_err(),
        SpeechError::TimedOut
    );
}
