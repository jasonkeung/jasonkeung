import argparse
import json
import math
import re
import shutil
import subprocess
from difflib import SequenceMatcher
from pathlib import Path
from tempfile import TemporaryDirectory

from episode_files import CACHE, FPS, EpisodeFiles, atomic_write
from lint_script import DEFAULT_PAUSE, lint_script

KOKORO_VOICES = ("bm_george", "bm_daniel", "bm_lewis")
EDGE_VOICES = {
    "andrew": "en-US-AndrewMultilingualNeural",
    "brian": "en-US-BrianMultilingualNeural",
    "ryan": "en-GB-RyanNeural",
    "ava": "en-US-AvaMultilingualNeural",
}
RATE = 24_000
INTRO_SECONDS = .45
OUTRO_SECONDS = 1.1


def align(script, heard, sample_count, start_sample):
    def normalize(word):
        return re.sub(r"[^\w]", "", word.lower())

    if not heard:
        raise ValueError("Whisper returned no words.")
    tokens = script.split()
    timings = []
    previous_end = 0.
    seconds = sample_count / RATE
    matcher = SequenceMatcher(
        None, list(map(normalize, tokens)), [normalize(word.word) for word in heard], autojunk=False,
    )
    for tag, i, j, a, b in matcher.get_opcodes():
        if tag != "equal":
            print(f"Alignment {tag}: {tokens[i:j]} ⇄ {[word.word for word in heard[a:b]]}")
        if tag == "insert":
            continue
        if tag == "delete":
            left = heard[a - 1].end if a else 0
            right = heard[a].start if a < len(heard) else seconds
        else:
            left, right = heard[a].start, heard[b - 1].end
        span = max(0, right - left)
        for offset, token in enumerate(tokens[i:j]):
            if tag == "equal":
                start, end = heard[a + offset].start, heard[a + offset].end
            else:
                start = left + span * offset / (j - i)
                end = left + span * (offset + 1) / (j - i)
            start = min(seconds, max(previous_end, start))
            end = min(seconds, max(start, end))
            previous_end = end
            timings.append({"word": token, "start": (start_sample + round(start * RATE)) / RATE,
                            "end": (start_sample + round(end * RATE)) / RATE})
    return timings


def load_kokoro():
    import onnxruntime as ort
    from kokoro_onnx import Kokoro

    options = ort.SessionOptions()
    options.intra_op_num_threads = 1
    options.inter_op_num_threads = 1
    return Kokoro.from_session(
        ort.InferenceSession(str(CACHE / "kokoro/kokoro-v1.0.onnx"), options, providers=["CPUExecutionProvider"]),
        str(CACHE / "kokoro/voices-v1.0.bin"),
    )


def synthesize_edge(np, voice, script, directory):
    executable = shutil.which("edge-tts")
    if not executable:
        local = Path.home() / ".local/bin/edge-tts"
        if not local.is_file():
            raise FileNotFoundError("Install edge-tts or add it to PATH to use Edge Neural voices.")
        executable = str(local)
    text = directory / "scene.txt"
    media = directory / "scene.mp3"
    text.write_text(script, encoding="utf-8")
    subprocess.run(
        [executable, "--voice", EDGE_VOICES[voice], "--rate=-3%", "--file", str(text),
         "--write-media", str(media)],
        check=True, timeout=90,
    )
    samples = subprocess.check_output(
        ["ffmpeg", "-v", "error", "-i", str(media), "-ac", "1", "-ar", str(RATE), "-f", "f32le", "pipe:1"],
    )
    return np.frombuffer(samples, dtype="<f4")


def trim_edges(np, samples):
    if not samples.size or not np.isfinite(samples).all() or not np.any(samples):
        raise ValueError("The synthesizer returned invalid or silent narration.")
    window = RATE // 100
    padded = np.pad(samples, (0, -len(samples) % window))
    levels = np.max(np.abs(padded.reshape(-1, window)), axis=1)
    active = np.flatnonzero(levels >= levels.max() * .004)
    start = max(0, (active[0] - 1) * window)
    end = min(len(samples), (active[-1] + 2) * window)
    trimmed = samples[start:end].copy()
    length = min(round(.004 * RATE), len(trimmed) // 2)
    if length:
        fade = np.linspace(0, 1, length)
        trimmed[:length] *= fade
        trimmed[-length:] *= fade[::-1]
    return trimmed


def main():
    parser = argparse.ArgumentParser(description="Generate narration and scene-aligned word timings.")
    parser.add_argument("--slug", required=True)
    parser.add_argument("--voice", choices=(*KOKORO_VOICES, *EDGE_VOICES), default="andrew")
    parser.add_argument("--skip-lint", action="store_true")
    args = parser.parse_args()
    files = EpisodeFiles(args.slug)
    if not args.skip_lint:
        errors = lint_script(files.scenes())
        if errors:
            parser.exit(1, "\n".join(errors) + "\n")
    try:
        record(files, args.voice)
    except EdgeUnavailable as error:
        print(f"Edge voice unavailable ({error}). Recording all scenes with bm_george.")
        record(files, "bm_george")


class EdgeUnavailable(RuntimeError):
    pass


def record(files, voice):
    import numpy as np
    import soundfile as sf
    from faster_whisper import WhisperModel
    from signal_tools import resample

    scenes = files.scenes()
    kokoro = load_kokoro() if voice in KOKORO_VOICES else None
    whisper = WhisperModel("base.en", device="cpu", compute_type="int8", cpu_threads=1,
                           download_root=str(CACHE / "whisper"), local_files_only=True)
    cursor = round(INTRO_SECONDS * RATE)
    chunks = [np.zeros(cursor, dtype=np.float32)]
    timings = []
    bounds = []
    with TemporaryDirectory(prefix="kurzgesagt-voice-") as temp:
        for index, scene in enumerate(scenes):
            script = scene["voice"].strip()
            pause = scene.get("pauseAfter", DEFAULT_PAUSE if index + 1 < len(scenes) else 0)
            if not script:
                raise ValueError(f"Narration for {files.slug}, scene {index + 1} is empty.")
            if type(pause) not in (int, float) or not math.isfinite(pause) or pause < 0:
                raise ValueError(f"pauseAfter for {files.slug}, scene {index + 1} must be finite and nonnegative.")

            if kokoro is None:
                try:
                    samples = synthesize_edge(np, voice, script, Path(temp))
                except (FileNotFoundError, subprocess.SubprocessError) as error:
                    raise EdgeUnavailable(str(error)) from error
            else:
                samples, source_rate = kokoro.create(script, voice=voice, speed=.96, lang="en-gb")
                if source_rate != RATE:
                    samples = resample(samples, source_rate, RATE)
            samples = trim_edges(np, samples)
            segments, _ = whisper.transcribe(resample(samples, RATE, 16_000), language="en",
                                             word_timestamps=True, beam_size=5)
            heard = [word for segment in segments for word in segment.words]
            timings.extend(align(script, heard, len(samples), cursor))

            end = cursor + len(samples)
            bounds.append({"startSeconds": cursor / RATE, "endSeconds": end / RATE,
                           "musicDrop": scene.get("musicDrop") is True})
            pause_samples = round(pause * RATE)
            chunks.extend((samples, np.zeros(pause_samples, dtype=np.float32)))
            cursor = end + pause_samples

    chunks.append(np.zeros(round(OUTRO_SECONDS * RATE), dtype=np.float32))
    samples = np.concatenate(chunks)
    frames = (len(samples) * FPS + RATE - 1) // RATE
    meta = {"durationSeconds": frames / FPS, "durationInFrames": frames, "wordCount": len(timings),
            "speechEndSeconds": timings[-1]["end"], "voice": voice}
    meta["sceneBounds"] = bounds
    peak = np.max(np.abs(resample(samples, RATE, 4 * RATE)))
    samples *= min(1., .68 / peak)

    files.prepare()
    files.report.unlink(missing_ok=True)
    (files.source / "audio.json").unlink(missing_ok=True)
    atomic_write(files.media / "voice.wav", lambda temp: sf.write(
        temp, np.repeat(samples[:, None], 2, axis=1), RATE, format="WAV", subtype="PCM_24",
    ))
    atomic_write(files.source / "words.json", lambda temp: temp.write_text(json.dumps(timings, indent=2) + "\n"))
    atomic_write(files.source / "audio.json", lambda temp: temp.write_text(json.dumps(meta, indent=2) + "\n"))
    print(f"{files.slug}: {len(timings)} words, {meta['durationSeconds']:.2f} s, voice {voice}")
    if not 45 <= meta["durationSeconds"] <= 62:
        print("WARNING: durationSeconds is outside [45.0, 62.0]. Revise narration before calibrating.")


if __name__ == "__main__":
    main()
