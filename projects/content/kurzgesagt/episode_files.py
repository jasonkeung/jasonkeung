import json
import os
import re
import tempfile
from pathlib import Path

PROJECT = Path(__file__).resolve().parents[1] / "studio"
CACHE = Path.home() / ".cache/tiny-world"
FPS = 30
SLUG = re.compile(r"[a-z][a-z0-9]*(?:-[a-z0-9]+)*")


class EpisodeFiles:
    def __init__(self, slug):
        if not SLUG.fullmatch(slug):
            raise ValueError(f"Invalid episode slug: {slug}")
        self.source = PROJECT / "src/kurzgesagt/episodes" / slug
        self.media = PROJECT / "public/episodes" / slug
        self.report = PROJECT / "out" / f"{slug}_audio_qa.txt"
        self.slug = slug

    def scenes(self):
        scenes = json.loads((self.source / "scenes.json").read_text())
        if not isinstance(scenes, list) or len(scenes) != 9:
            raise ValueError(f"{self.slug} requires a nine-scene storyboard.")
        return scenes

    def prepare(self):
        for directory in (self.source, self.media, self.report.parent):
            directory.mkdir(parents=True, exist_ok=True)


def atomic_write(path, write):
    descriptor, temp = tempfile.mkstemp(prefix=f".{path.name}-", dir=path.parent)
    os.close(descriptor)
    temp = Path(temp)
    try:
        write(temp)
        temp.chmod(0o644)
        temp.replace(path)
    finally:
        temp.unlink(missing_ok=True)
