import argparse
import hashlib
import json
import subprocess
from pathlib import Path

from episode_files import FPS, EpisodeFiles, atomic_write
from music_composer import SCORES as MOODS, compose_music, compose_sfx


def collect_drop_windows(cues):
    windows = []
    for index, cue in enumerate(cues):
        if not cue["musicDrop"]:
            continue
        previous_end = cues[index - 1]["endSeconds"] if index else 0.0
        start = max(previous_end, cue["startSeconds"] - 1.2, 0.0)
        end = cue["endSeconds"]
        if end > start:
            windows.append((start, end))
    return windows


def external_music(path, count, rate, drop_windows):
    import numpy as np

    if not path.is_file():
        raise ValueError(f"Music file does not exist: {path}")
    samples = subprocess.check_output([
        "ffmpeg", "-v", "error", "-stream_loop", "-1", "-i", str(path.resolve()),
        "-map", "0:a:0", "-ac", "2", "-ar", str(rate), "-t", str(count / rate),
        "-f", "f32le", "pipe:1",
    ])
    music = np.frombuffer(samples, dtype="<f4").reshape(-1, 2)[:count].copy()
    if len(music) != count or not np.isfinite(music).all() or not music.any():
        raise ValueError("External music must decode to audible, finite stereo samples.")
    t = np.arange(count) / rate
    envelope = np.minimum(np.clip(t / .15, 0, 1), np.clip((count / rate - t) / .55, 0, 1))
    for start, end in drop_windows:
        dip = np.clip((t - start + .2) / .2, 0, 1) * np.clip((end + .55 - t) / .55, 0, 1)
        envelope *= 1 - .85 * dip
    return music * envelope[:, None].astype("f")


def synthesize(count, rate, mood, cues, seed, music_file=None):
    drop_windows = collect_drop_windows(cues)
    music = (external_music(music_file, count, rate, drop_windows) if music_file else
             compose_music(rate, count, mood, seed, drop_windows=drop_windows))
    effects = compose_sfx(rate, count, mood, seed ^ 0x9E3779B97F4A7C15, cues)
    return music, effects


def main():
    parser = argparse.ArgumentParser(description="Generate and verify an episode's music and effects.")
    parser.add_argument("--slug", required=True)
    parser.add_argument("--mood", choices=MOODS, default="cosmic")
    parser.add_argument("--music-file", type=Path, help="Local licensed music to loop or trim to length.")
    args = parser.parse_args()
    files = EpisodeFiles(args.slug)

    import numpy as np
    import soundfile as sf
    import signal_tools as audio

    words = json.loads((files.source / "words.json").read_text())
    meta = json.loads((files.source / "audio.json").read_text())
    if not words or meta["wordCount"] != len(words):
        raise ValueError("The voice metadata and word timings disagree. Regenerate voice.")
    scenes = files.scenes()
    cuts = json.loads(subprocess.check_output(
        ["node", "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", str(Path(__file__).with_name("episode_cuts.mjs"))],
        input=json.dumps({"scenes": scenes, "words": words, "durationInFrames": meta["durationInFrames"],
                          "sceneBounds": meta.get("sceneBounds")}),
        text=True,
    ))
    bounds = meta.get("sceneBounds")
    if bounds is not None and len(bounds) != len(scenes):
        raise ValueError("The scene bounds and storyboard disagree. Regenerate voice.")
    for index, (scene, cut) in enumerate(zip(scenes, cuts)):
        bound = bounds[index] if bounds is not None else cut
        if bounds is not None:
            cut["startSeconds"] = bound["startSeconds"]
            cut["endSeconds"] = bound["endSeconds"]
        cut["musicDrop"] = scene.get("musicDrop", bound.get("musicDrop")) is True
    rate = audio.RATE
    count = round(meta["durationInFrames"] * rate / FPS)
    voice, sample_rate = sf.read(files.media / "voice.wav", dtype="float32", always_2d=True)
    voice = audio.resample(voice, sample_rate, rate)
    if voice.shape[1] != 2 or len(voice) > count:
        raise ValueError("The voice WAV must be stereo and fit within the episode duration.")
    voice = np.pad(voice, ((0, count - len(voice)), (0, 0)))
    seed = int.from_bytes(hashlib.sha256(args.slug.encode()).digest()[:8])
    music, effects = synthesize(count, rate, args.mood, cuts, seed, args.music_file)

    speech = np.zeros(count, dtype=bool)
    duck = np.ones(count, dtype=np.float32)
    for word in words:
        start = min(count, max(0, round(word["start"] * rate)))
        end = min(count, max(start, round(word["end"] * rate)))
        speech[start:end] = True
        left, right = max(0, start - round(.09 * rate)), min(count, end + round(.18 * rate))
        envelope = np.concatenate((np.linspace(1., .63, start - left), np.full(end - start, .63),
                                   np.linspace(.63, 1., right - end)))
        np.minimum(duck[left:right], envelope, out=duck[left:right])

    voice_rms = audio.rms(voice[speech]) if speech.any() else 0
    if not voice_rms > 0:
        raise ValueError("No audible voice in the aligned speech windows.")
    music *= duck[:, None]
    music *= voice_rms / max(1e-12, audio.rms(music[speech])) * 10 ** (-13.5 / 20)
    effect_peak = float(np.max(np.abs(effects)))
    effects *= min(voice_rms / max(1e-12, audio.rms(effects[speech])) * 10 ** ((-32 if args.music_file else -25) / 20),
                   .12 * np.max(np.abs(voice)) / max(1e-12, effect_peak))
    bed = music + effects
    snr = audio.db(voice_rms / max(1e-12, audio.rms(bed[speech])))
    gain = 10 ** ((snr - 13.5) / 20)
    music *= gain
    effects *= gain
    bed *= gain

    def peak(track):
        return float(np.max(np.abs(audio.resample(track, rate, rate * 4))))

    limit = 10 ** (-1.6 / 20)
    if peak(voice + bed) > limit:
        gain = 10 ** (-1.5 / 20)
        music *= gain
        effects *= gain
    snr = audio.db(voice_rms / max(1e-12, audio.rms((music + effects)[speech])))
    dbtp = audio.db(peak(voice + music + effects))
    if not (12 <= round(snr, 2) <= 15 and dbtp < -1.5):
        raise ValueError(f"Mix QA failed: {snr:.2f} dB SNR, {dbtp:.2f} dBTP.")
    report = (f"Mood: {args.mood}\nVoice / music + effects (aligned speech): {snr:.2f} dB\n"
              f"4× oversampled mixed true peak before encoding: {dbtp:.2f} dBTP\n")
    files.prepare()
    files.report.unlink(missing_ok=True)
    for stem, track in (("music", music), ("effects", effects)):
        atomic_write(files.media / f"{stem}.wav", lambda temp: sf.write(
            temp, track, rate, format="WAV", subtype="PCM_24",
        ))
    atomic_write(files.report, lambda temp: temp.write_text(report))
    print(report, end="")


if __name__ == "__main__":
    main()
