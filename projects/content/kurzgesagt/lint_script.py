"""Gate 1 checks for a Format 5 storyboard."""
import argparse
import json
import math
import re
from pathlib import Path

TRANSITIONS = ("let's break it down", "in conclusion", "zoom out", "start simple",
               "here's why", "the scoreboard tells the story")
WORDS = re.compile(r"\b\w+(?:['’-]\w+)*\b")
DEFAULT_PAUSE = .45


def lint_script(scenes, min_words=110, max_words=155):
    if not isinstance(scenes, list) or len(scenes) != 9:
        return ["Gate 1 requires exactly nine scenes."]
    errors = []
    words = questions = ellipses = 0
    pauses, drops = [], []
    for index, scene in enumerate(scenes, 1):
        if not isinstance(scene, dict):
            errors.append(f"Scene {index}: expected an object.")
            continue
        voice = scene.get("voice")
        if not isinstance(voice, str) or not WORDS.search(voice):
            errors.append(f"Scene {index}: missing narration.")
            voice = ""
        normalized = " ".join(voice.lower().replace("’", "'").split())
        for phrase in TRANSITIONS:
            if re.search(r"\b" + re.escape(phrase) + r"\b", normalized):
                errors.append(f"Scene {index}: cut the transition “{phrase}”.")
        count = len(WORDS.findall(voice))
        words += count
        ellipses += len(re.findall(r"\.{3,}|…", voice))
        questions += voice.count("?")
        if voice.count("?") >= 3:
            errors.append(f"Scene {index}: question chain.")
        sentences = [s for s in re.split(r"[.!?…]+", voice) if WORDS.search(s)]
        if len(sentences) >= 3 and count < 4 * len(sentences):
            errors.append(f"Scene {index}: combine choppy micro-sentences.")
        pause = scene.get("pauseAfter", DEFAULT_PAUSE if index < len(scenes) else 0)
        if type(pause) not in (float, int) or not 0 <= pause <= 1.25:
            errors.append(f"Scene {index}: pauseAfter must be between 0 and 1.25 seconds.")
        else:
            pauses.append(pause)
        if scene.get("musicDrop") is True:
            drops.append(index)
    if not min_words <= words <= max_words:
        errors.append(f"{words} words, expected {min_words}–{max_words}.")
    if questions >= 5:
        errors.append(f"{questions} question marks across the script.")
    if ellipses > 2:
        errors.append(f"{ellipses} ellipses, maximum two.")
    if not 4.5 <= math.fsum(pauses) <= 9:
        errors.append("Total pauseAfter must be 4.5–9 seconds.")
    if len(drops) != 1 or drops[0] == 1:
        errors.append("Mark exactly one climax after Scene 1 with musicDrop: true.")
    return errors


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("board", type=Path)
    parser.add_argument("--min-words", type=int, default=110)
    parser.add_argument("--max-words", type=int, default=155)
    args = parser.parse_args()
    try:
        problems = lint_script(json.loads(args.board.read_text()), args.min_words, args.max_words)
    except (OSError, ValueError) as error:
        parser.exit(1, f"{error}\n")
    if problems:
        parser.exit(1, "\n".join(problems) + "\n")
    print("Gate 1 passed.")


if __name__ == "__main__":
    main()
