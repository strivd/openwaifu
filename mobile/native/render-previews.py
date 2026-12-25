"""Regenerate the bundled introductions and their 30 Hz mouth levels offline."""

import json
from pathlib import Path

import numpy as np
import soundfile as sf
from neutts import NeuTTSMini

mobile = Path(__file__).resolve().parents[1]
presets = mobile / "native/speech"
voices = mobile / "src/voices"
lines = json.loads((voices / "introductions.json").read_text(encoding="utf-8"))
tts = NeuTTSMini(neural_engine="off", telemetry=False, seed=42)
for name in ("Hiyori", "Ren"):
    transcript = (presets / f"{name}.txt").read_text(encoding="utf-8").strip()
    tts.add_voice(name, presets / f"{name}.mtv", transcript)

levels = {}
for name, line in lines.items():
    # Preserve the pronunciation in the original Strivd introduction.
    audio = tts.infer(line.replace("Strivd", "Strived"), speaker="Hiyori" if name == "Hiyori" else "Ren")
    if not len(audio) or not np.isfinite(audio).all() or audio.std() < .001:
        raise ValueError(f"Invalid introduction for {name}")
    audio = audio * min(.085 / audio.std(), .95 / max(abs(audio)))
    audio = np.pad(audio, (2400, 3600))
    sf.write(voices / f"{name}-preview.wav", audio, 24000)
    levels[name] = "".join(
        str(min(9, round(70 * np.sqrt(np.mean(audio[i:i + 800] ** 2)))))
        for i in range(0, len(audio), 800)
    )

(voices / "levels.json").write_text(json.dumps(levels, indent=2) + "\n", encoding="utf-8")
