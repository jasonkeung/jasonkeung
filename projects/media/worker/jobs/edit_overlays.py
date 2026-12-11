from dataclasses import dataclass
from math import ceil
from pathlib import Path
from uuid import UUID

from PIL import Image, ImageDraw, ImageFont, ImageOps

from backend.media.storage import BlobStore

from ..queue import Job, MediaQueue
from .images import open_image
from .source import MediaError, download, ensure_space

MAX_IMAGE_BYTES = 64 * 1024**2
MAX_SEGMENT_PIXELS = 16_000_000


@dataclass(frozen=True)
class Overlay:
    path: Path
    x: int
    y: int
    start_frame: int
    end_frame: int
    pixels: int


def _font(size: int):
    path = Path("/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc")
    if path.exists():
        return ImageFont.truetype(path, size, index=3)
    return ImageFont.load_default(size=size)


def _text_layer(item: dict, width: int, height: int, size: int) -> Image.Image:
    text = item["text"]
    if not text.strip() or len(text) > 240:
        raise MediaError("invalid overlay text")
    measure = ImageDraw.Draw(Image.new("L", (1, 1)))
    while size > 0:
        font = _font(size)
        padding = max(1, size // 5)
        left, top, right, bottom = measure.multiline_textbbox((0, 0), text, font, spacing=padding, align="center")
        w, h = ceil(right - left) + 2 * padding, ceil(bottom - top) + 2 * padding
        if w <= width and h <= height:
            if w * h > MAX_SEGMENT_PIXELS:
                raise MediaError("overlay exceeds pixel limit")
            background = item["background"]
            layer = Image.new("RGBA", (w, h), (0, 0, 0, 0) if background == "none" else background)
            ImageDraw.Draw(layer).multiline_text(
                (padding - left, padding - top), text, fill=item["color"], font=font, spacing=padding, align="center"
            )
            return layer
        size = min(size - 1, int(size * min(width / w, height / h)))
    raise MediaError("overlay text does not fit")


def _image_layer(
    queue: MediaQueue, store: BlobStore, job: Job, scratch: Path, item: dict, width: int, height: int
) -> Image.Image:
    asset = queue.asset_by_id(job.owner_id, UUID(item["asset_id"]))
    if not asset or asset["media_type"] != "image":
        raise MediaError("overlay image missing")
    if not 0 < asset["size_bytes"] <= MAX_IMAGE_BYTES:
        raise MediaError("overlay image exceeds size limit")
    source = download(store, asset, scratch)
    try:
        with open_image(source, asset["filename"], decode=True) as (image, _):
            ImageOps.exif_transpose(image, in_place=True)
            scale = min(width / image.width, height / image.height)
            w, h = max(1, round(image.width * scale)), max(1, round(image.height * scale))
            if w * h > MAX_SEGMENT_PIXELS:
                raise MediaError("overlay exceeds pixel limit")
            if image.mode == "RGBA" or (image.mode == "RGB" and "transparency" not in image.info):
                return image.resize((w, h), Image.Resampling.LANCZOS)
            with image.convert("RGBA") as rgba:
                return rgba.resize((w, h), Image.Resampling.LANCZOS)
    finally:
        source.unlink()


def prepare_overlays(
    queue: MediaQueue, store: BlobStore, job: Job, scratch: Path, items: list[dict], width: int, height: int, fps: int
) -> list[Overlay]:
    if len(items) > 16:
        raise MediaError("too many overlays")
    overlays = []
    for index, item in enumerate(items):
        x, y = round(item["x"] * width), round(item["y"] * height)
        w, h = min(round(item["width"] * width), width - x), height - y
        start = (item["start_ms"] * fps + 500) // 1000
        end = (item["end_ms"] * fps + 500) // 1000
        if x < 0 or y < 0 or w <= 0 or h <= 0 or start < 0 or end <= start:
            raise MediaError("invalid overlay bounds")
        if item["kind"] == "text":
            layer = _text_layer(item, w, h, round(item["font_size"] * height))
        elif item["kind"] == "image":
            layer = _image_layer(queue, store, job, scratch, item, w, h)
        else:
            raise MediaError("unsupported overlay kind")
        with layer:
            pixels = layer.width * layer.height
            ensure_space(scratch, pixels * 4)
            path = scratch / f"overlay_{index}.png"
            layer.save(path)
            overlays.append(Overlay(path, x, y, start, end, pixels))
    return overlays


def video_args(
    stream_index: int, filters: str, overlays: list[Overlay], first_frame: int, frames: int, first_input: int
) -> list[str]:
    active = [item for item in overlays if item.start_frame < first_frame + frames and item.end_frame > first_frame]
    if not active:
        return ["-map", f"0:{stream_index}", "-vf", filters]
    if sum(item.pixels for item in active) > MAX_SEGMENT_PIXELS:
        raise MediaError("combined overlays exceed segment pixel limit")
    command = []
    graph = [f"[0:{stream_index}]{filters}[v0]"]
    for index, item in enumerate(active):
        command.extend(["-threads", "1", "-protocol_whitelist", "file", "-f", "png_pipe", "-i", str(item.path)])
        start = max(0, item.start_frame - first_frame)
        last = min(frames, item.end_frame - first_frame) - 1
        graph.append(
            f"[v{index}][{first_input + index}:v]overlay={item.x}:{item.y}:enable='between(n,{start},{last})'[v{index+1}]"
        )
    return [*command, "-filter_complex_threads", "1", "-filter_complex", ";".join(graph), "-map", f"[v{len(active)}]"]
