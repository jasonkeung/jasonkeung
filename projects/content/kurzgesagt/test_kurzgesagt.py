import contextlib
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np
import soundfile as sf

import audio
import episode_files
import voice
from lint_script import lint_script
from music_composer import SCORES, compose_music, score_for


def board():
    lines = [
        "You shut the train window, but the glass still hums against your fingers.",
        "Outside, the wheels roll over a tiny gap where two pieces of rail meet.",
        "Each wheel takes a little knock and gives the metal around it a push.",
        "Imagine pushing someone on a swing just as they pass you on the way back.",
        "One small push barely moves them, so you wait for another trip around.",
        "Get the timing right and each push adds to the motion already there.",
        "The glass in your window also has a rhythm that comes naturally to it.",
        "When the wheels match that rhythm, little knocks build into a hum you can feel.",
        "As the train slows down, the knocks fall out of step and the window settles.",
    ]
    return [dict(voice=line, title=str(i), camera="hold", pauseAfter=.7, musicDrop=i == 7)
            for i, line in enumerate(lines)]


class ScriptTests(unittest.TestCase):
    def test_clean_and_custom_word_limits(self):
        self.assertEqual(lint_script(board()), [])
        self.assertIn("words", lint_script(board(), 0, 100)[0])

    def test_rejects_bad_boards(self):
        bad = [
            ("voice", "That engine? Been humming. For three hours straight.", "micro-sentences"),
            ("voice", "Let’s break it down", "transition"),
            ("voice", "One... two… three...", "ellipses"),
            ("voice", "Is it? Could it? Would it?", "question chain"),
            ("pauseAfter", 1.26, "1.25"),
            ("musicDrop", True, "climax"),
        ]
        for key, value, message in bad:
            with self.subTest(value=value):
                scenes = board()
                scenes[0][key] = value
                self.assertIn(message, " ".join(lint_script(scenes)))
        scenes = board()
        for scene in scenes:
            scene.update(pauseAfter=.4, musicDrop=False)
        for scene in scenes[:5]:
            scene["voice"] += " Really?"
        errors = " ".join(lint_script(scenes))
        for expected in ("Total pauseAfter", "climax", "question marks"):
            self.assertIn(expected, errors)
        self.assertTrue(lint_script(scenes[:8]))

    def test_voice_stops_before_recording(self):
        with patch.object(voice, "EpisodeFiles") as files, patch.object(voice, "record") as record:
            files.return_value.scenes.return_value = []
            with patch.object(sys, "argv", ["voice.py", "--slug", "test"]), self.assertRaises(SystemExit):
                voice.main()
            record.assert_not_called()
            with patch.object(sys, "argv", ["voice.py", "--slug", "test", "--skip-lint"]):
                voice.main()
            record.assert_called_once()


class ScoreTests(unittest.TestCase):
    def test_all_arrangements(self):
        rate = 48000
        for mood, base in SCORES.items():
            degrees = (0,2,4,5,7,9,11) if mood in ("playful","crystalline") else (0,2,3,5,7,8,10)
            key = {(base.tonic + step) % 12 for step in degrees}
            scores = [score_for(mood, seed) for seed in range(3)]
            self.assertEqual(len({s.chords for s in scores}), 3)
            self.assertEqual(len({s.call for s in scores}), 3)
            for seed, score in enumerate(scores):
                with self.subTest(mood=mood, variant=seed):
                    self.assertEqual(score, score_for(mood, seed+3))
                    self.assertTrue(all(p % 12 in key for row in (*score.chords, score.bass) for p in row))
                    track = compose_music(rate, rate*58, mood, seed)
                    self.assertTrue(np.isfinite(track).all())
                    peak = np.max(np.abs(track))
                    self.assertLessEqual(peak, .86)
                    self.assertTrue(1.4 < peak / np.sqrt(np.mean(track**2)) < 14)
                    # Count the three loudest local peaks within 12 dB of each window maximum.
                    frames = track.mean(axis=1).reshape(-1, rate//2)
                    spectrum = np.abs(np.fft.rfft(frames*np.hanning(rate//2), n=rate, axis=1))
                    spectral_peaks = spectrum[:, 1:-1]
                    local = (spectral_peaks > spectrum[:, :-2]) & (spectral_peaks >= spectrum[:, 2:])
                    spectral_peaks = np.where(local, spectral_peaks, 0)
                    spectral_peaks[:, :19] = 0
                    indices = np.argpartition(spectral_peaks, -3, axis=1)[:, -3:]
                    levels = np.take_along_axis(spectral_peaks, indices, axis=1)
                    hz = indices[levels >= levels.max(axis=1, keepdims=True)*10**(-12/20)] + 1
                    midi = np.rint(69 + 12*np.log2(hz/440)).astype(int)
                    fraction = np.isin(midi % 12, list(key)).mean()
                    self.assertGreaterEqual(fraction, .95)


class ExternalMusicTests(unittest.TestCase):
    def test_music_file_mix(self):
        rate = 24000
        with tempfile.TemporaryDirectory() as temp, patch.object(episode_files, "PROJECT", Path(temp)):
            files = episode_files.EpisodeFiles("test")
            files.prepare()
            scenes = board()
            words = []
            bounds = []
            for i, scene in enumerate(scenes):
                scene["voice"] = f"beat{i}"
                word = dict(word=scene["voice"], start=i+.2, end=i+.75)
                words.append(word)
                bounds.append(dict(startSeconds=word["start"], endSeconds=word["end"]))
            for filename, data in [("scenes", scenes), ("words", words),
                                   ("audio", dict(durationInFrames=270, wordCount=9, sceneBounds=bounds))]:
                (files.source / f"{filename}.json").write_text(json.dumps(data))
            tone = .18*np.sin(2*np.pi*220*np.arange(rate)/rate)
            sf.write(files.media / "voice.wav", np.tile(tone, 9)[:, None].repeat(2, axis=1), rate)
            path = Path(temp) / "short mono.wav"
            sf.write(path, tone, rate)
            with patch.object(sys, "argv", ["audio.py", "--slug", "test", "--music-file", str(path)]):
                with contextlib.redirect_stdout(io.StringIO()):
                    audio.main()
            music, sr = sf.read(files.media / "music.wav")
            self.assertEqual(music.shape, (sr*9, 2))
            def level(start, end):
                return np.sqrt(np.mean(music[int(start*sr):int(end*sr)]**2))
            self.assertLess(level(7.3, 7.6), level(6.3, 6.6)*.2)
            self.assertLess(level(3.3, 3.6), level(3.02, 3.08)*.7)
            self.assertIn("13.50 dB", files.report.read_text())


if __name__ == "__main__":
    unittest.main()
