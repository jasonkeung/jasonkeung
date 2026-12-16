import subprocess

import numpy as np

RATE = 48_000


def resample(wave, source_rate, target_rate):
    channels = wave.shape[1] if wave.ndim == 2 else 1
    data = subprocess.check_output(
        ["ffmpeg", "-v", "error", "-f", "f32le", "-ar", str(source_rate),
         "-ac", str(channels), "-i", "pipe:0", "-ar", str(target_rate), "-f", "f32le", "pipe:1"],
        input=wave.astype("<f4").tobytes(),
    )
    result = np.frombuffer(data, dtype="<f4")
    return result.reshape(-1, channels) if channels > 1 else result


def rms(wave):
    return float(np.sqrt(np.mean(wave ** 2)))


def db(amplitude):
    return float(20 * np.log10(max(1e-12, amplitude)))
