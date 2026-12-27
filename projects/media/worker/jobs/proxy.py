from pathlib import Path

from PIL import ImageOps

from .images import open_image
from .source import (
    MAX_PROXY_BYTES,
    MediaError,
    display_dimensions,
    ensure_space,
    ffmpeg_max_alloc,
    ffmpeg_threads,
    input_args,
    probe,
    run_media,
    video_encoder_args,
    video_stream,
)

JPEG = "image/jpeg"
MP4 = "video/mp4"
M4A = "audio/mp4"


def has_audio_stream(info: dict) -> bool:
    return any(
        stream.get("codec_type") == "audio" for stream in info.get("streams", [])
    )


def square_pixel_scale(max_width: int, max_height: int) -> str:
    width = f"min({max_width},iw)"
    height = f"min({max_height},ih)"
    return (
        f"scale='max(2,trunc(min({width},{height}*dar)/2)*2)'"
        f":'max(2,trunc(min({height},{width}/dar)/2)*2)',setsar=1"
    )


def photo_preview(source: Path, filename: str, destination: Path) -> None:
    with (
        open_image(source, filename, decode=True) as (photo, _),
        ImageOps.exif_transpose(photo) as oriented,
    ):
        oriented.thumbnail((640, 640))
        with oriented.convert("RGB") as preview:
            preview.save(destination, format="JPEG", quality=85)


def video_derivatives(source: Path, paths: dict[str, Path]) -> None:
    info = probe(source)
    stream = video_stream(info)
    display_dimensions(stream)
    max_alloc = ffmpeg_max_alloc()
    threads = ffmpeg_threads()
    base = [
        "ffmpeg",
        "-nostdin",
        "-v",
        "error",
        "-max_alloc",
        max_alloc,
        "-threads",
        threads,
        "-filter_threads",
        "1",
        *input_args(source),
        "-map",
        f"0:{stream['index']}",
        "-map_metadata",
        "-1",
        "-map_metadata:s",
        "-1",
        "-map_chapters",
        "-1",
    ]
    if destination := paths.get("thumbnail"):
        run_media(
            [
                *base,
                "-vf",
                square_pixel_scale(640, 640),
                "-frames:v",
                "1",
                "-threads",
                "1",
                "-q:v",
                "3",
                "-update",
                "1",
                str(destination),
            ],
            60,
        )
    if destination := paths.get("proxy"):
        ensure_space(destination.parent, MAX_PROXY_BYTES)
        run_media(
            [
                *base,
                "-map",
                "0:a:0?",
                "-vf",
                square_pixel_scale(1280, 720),
                *video_encoder_args(1280, 720),
                "-c:a",
                "aac",
                "-ac",
                "2",
                "-movflags",
                "+faststart",
                "-fs",
                str(MAX_PROXY_BYTES),
                str(destination),
            ],
            1800,
        )
        # FFmpeg can exit successfully after truncating at -fs.
        orig_duration = float(info["format"]["duration"])
        proxy_duration = float(probe(destination)["format"]["duration"])
        if (
            destination.stat().st_size >= MAX_PROXY_BYTES
            or proxy_duration + max(0.25, orig_duration * 0.001) < orig_duration
        ):
            raise MediaError("proxy exceeds output limit or is incomplete")
    if destination := paths.get("audio"):
        if has_audio_stream(info):
            run_media(
                [
                    "ffmpeg",
                    "-nostdin",
                    "-v",
                    "error",
                    "-max_alloc",
                    max_alloc,
                    "-threads",
                    threads,
                    *input_args(source),
                    "-vn",
                    "-map",
                    "0:a:0",
                    "-ac",
                    "1",
                    "-ar",
                    "16000",
                    "-c:a",
                    "aac",
                    "-b:a",
                    "32k",
                    "-movflags",
                    "+faststart",
                    str(destination),
                ],
                600,
            )
