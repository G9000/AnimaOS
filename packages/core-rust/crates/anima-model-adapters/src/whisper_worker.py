"""Private stdio worker embedded in the Rust adapter."""
import io
import struct
import sys

import av
import numpy as np
from faster_whisper import WhisperModel


def pcm_samples(audio):
    """Convert the validated WAV to Whisper's 16 kHz mono float input."""
    resampler = av.AudioResampler(format="s16", layout="mono", rate=16000)
    samples = []
    with av.open(io.BytesIO(audio), format="wav") as source:
        for frame in source.decode(audio=0):
            samples.extend(chunk.to_ndarray().ravel() for chunk in resampler.resample(frame))
        samples.extend(chunk.to_ndarray().ravel() for chunk in resampler.resample(None))
    return np.concatenate(samples).astype(np.float32) / 32768.0


model = WhisperModel(sys.argv[1], device="cpu", compute_type="int8", local_files_only=True)
source = sys.stdin.buffer
sink = sys.stdout.buffer
sink.write(struct.pack("<I", 0))
sink.flush()
while header := source.read(4):
    size, = struct.unpack("<I", header)
    hint = source.read(2)
    if len(hint) != 2:
        break
    language = None if hint == b"\0\0" else hint.decode("ascii")
    audio = source.read(size)
    if len(audio) != size:
        break
    segments, _ = model.transcribe(pcm_samples(audio), language=language, vad_filter=True)
    text = " ".join(segment.text.strip() for segment in segments).strip().encode("utf-8")
    sink.write(struct.pack("<I", len(text)) + text)
    sink.flush()
