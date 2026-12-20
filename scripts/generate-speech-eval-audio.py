#!/usr/bin/env python3
"""
Generate real 16kHz mono PCM WAV audio fixtures for actual Apple speech
recognition evaluation (including natural pauses, slow/fast rates, and optional
simulated background noise).

Usage:
  python3 scripts/generate-speech-eval-audio.py --out /tmp/tyto-speech-eval

Each generated WAV + manifest.json can be streamed directly into iOS
SFSpeechRecognizer via expo-speech-recognition's `audioSource: { uri }`
(see src/voice/eval/harness.ts -> runActualAudioFileEval).

No private recordings or mailbox data are ever used.
"""
import argparse
import json
import math
import os
import random
import struct
import subprocess
import tempfile
import wave

FIXTURES = [
    ("req-01", "Change that to Friday.", 180, 0.0, 0.0),
    ("req-02", "Actually, change it to four.", 180, 0.0, 0.0),
    ("req-03", "Read the last one.", 180, 0.0, 0.0),
    ("req-04", "No, the other one.", 180, 0.0, 0.0),
    ("req-05", "Tell him I'll be there at three.", 180, 0.0, 0.0),
    ("req-06", "Wait, let me think.", 165, 0.0, 0.0),
    ("req-07", "I said fifteen, not fifty.", 175, 0.0, 0.0),
    ("req-08", "Can you just read me the important stuff?", 185, 0.0, 0.0),
    ("req-09-pause4s", "Reply saying. [[slnc 4000]] I'll be there tomorrow.", 175, 0.0, 0.0),
    ("req-10-pause5s", "I'm going to, um. [[slnc 5000]] Actually, never mind.", 175, 0.0, 0.0),
    ("slow-01", "Change that to Friday morning please.", 130, 0.0, 0.0),
    ("fast-01", "Actually change it to four fifteen and read it back.", 225, 0.0, 0.0),
    ("noise-01", "Change that to Friday.", 180, 0.0, 0.03),
    ("literal-chew", "Tell him to chew his food slowly.", 175, 0.0, 0.0),
]


def mix_noise(wav_path: str, noise_amp: float) -> None:
    if noise_amp <= 0:
        return
    with wave.open(wav_path, "rb") as r:
        params = r.getparams()
        frames = r.readframes(r.getnframes())
    samples = list(struct.unpack(f"<{len(frames)//2}h", frames))
    rng = random.Random(42)
    scale = int(32767 * noise_amp)
    mixed = [
        max(-32768, min(32767, s + rng.randint(-scale, scale)))
        for s in samples
    ]
    with wave.open(wav_path, "wb") as w:
        w.setparams(params)
        w.writeframes(struct.pack(f"<{len(mixed)}h", *mixed))


def synth_wav(text: str, rate: int, out_wav: str, noise_amp: float) -> None:
    with tempfile.NamedTemporaryFile(suffix=".aiff", delete=False) as tmp:
        aiff = tmp.name
    try:
        subprocess.run(["say", "-r", str(rate), "-o", aiff, text], check=True)
        subprocess.run(
            ["afconvert", "-f", "WAVE", "-d", "LEI16@16000", "-c", "1", aiff, out_wav],
            check=True,
        )
        mix_noise(out_wav, noise_amp)
    finally:
        if os.path.exists(aiff):
            os.remove(aiff)


def main() -> int:
    p = argparse.ArgumentParser()
    p.add_argument("--out", required=True, help="Output directory for WAV fixtures")
    args = p.parse_args()
    os.makedirs(args.out, exist_ok=True)
    manifest = []
    for cid, text, rate, _pad, noise in FIXTURES:
        out_wav = os.path.join(args.out, f"{cid}.wav")
        synth_wav(text, rate, out_wav, noise)
        expected = text.replace("[[slnc 4000]]", "").replace("[[slnc 5000]]", "").replace("  ", " ").strip()
        manifest.append({"id": cid, "uri": f"file://{os.path.abspath(out_wav)}", "expected": expected})
    manifest_path = os.path.join(args.out, "manifest.json")
    with open(manifest_path, "w") as f:
        json.dump(manifest, f, indent=2)
    print(f"Generated {len(manifest)} real WAV fixtures in {args.out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
