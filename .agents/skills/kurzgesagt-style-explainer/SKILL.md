---
name: kurzgesagt-style-explainer
description: Make a short flat-vector science explainer (about 60 s) in the measured visual style of Kurzgesagt – In a Nutshell, style only (no characters, logos or footage), with Remotion, an aligned voice-over synced by word timestamps, and a measurement loop that scores the finished render against the style. Use when asked for a Kurzgesagt-style or "flat vector space-y" animated explainer, or when you need to measure a video style in numbers and hit those numbers.
---

# Kurzgesagt-style explainer

This skill turns one topic into a ~60-second animated explainer that matches a *measured* style, then checks the render against the same measurements. The numbers come from 8 one-minute clips of Kurzgesagt videos (analysed at 10 fps, 4,800 frames). Read `STYLE.md` before you design anything.

**Hard rules**
- Copy the style only. Never use the reference channel's characters, mascots (the birds), logo, footage or images. Every shape is your own SVG/React.
- Keep the science accurate. Fact-check every number in the script before you generate the voice.
- Do not download music or sound effects unless the user provides them. Synthesize sound effects yourself if the folder is empty.
- Never print or commit API keys. Read them from the environment or a `.env` the user provides.

## Workflow

### 1. Style target
- Default: use `STYLE.md` and `reference/ref_profile.json` as they are (numbers only, no frames).
- To target another style: pick 5–10 one-minute clips you are allowed to analyse, then
  ```bash
  python3 tools/style_metrics.py clip.mp4 reports/clip.json --fps 10     # one report per clip
  python3 tools/similarity.py build reports/ my_profile.json              # mean/std per metric + palette pool
  ```
  and write your own `STYLE.md` with the same table. Analyse at 10 fps and say so; don't claim more than you measured.

### 2. Brief
Use `prompt.md` (the exact prompt from the experiment, plus a template). One prompt, no back-and-forth: the run decides the story and the visuals on its own.

### 3. Project
- Blank Remotion 4 project, 1920×1080, 30 fps, 45–58 s, output `out/final.mp4`.
- Copy `templates/remotion.config.ts`: on macOS 26 Remotion's downloaded `chrome-headless-shell` crashed ("icudtl.dat not found" → "Target closed"), so the config points Remotion at the installed Google Chrome, and it renders with **concurrency 1** (2 tabs produced single tiled/flickering frames on an 8 GB M1).
- Draw everything as flat SVG in React. Hit the style numbers on purpose:
  - dark backgrounds are deep navy/purple, almost never pure black;
  - the camera drifts in most shots (moving ~57% of frame pairs), slowly;
  - something new appears about every 3 s (~21 events/min), a hard cut about every 7 s (~8/min);
  - **not too flat**: the reference is ~81% flat colour. Every run in the experiment came out 93–99% flat with half the edge detail. Add soft glows, gradients, inner shadows and fine detail.
  - measure camera motion with `tools/style_metrics.py`, not a home-made approximation: one run's own check said the camera barely moved, it added pans, and the real metric came out far too high.

### Production gates

Use `projects/content/SCRIPTING_GUIDE.md` and `docs/resources/tiktok-viral-hooks-dec-2026.md` with the episode commands in `projects/content/FORMATS.md`. Complete the first two gates before implementing scenes.

1. **Gate 1 — Script & hook.** Use `gpt-6.2-astra`, the scripting guide and the December 2026 TikTok hook library. Develop one mystery in 120–145 plain-English words. Reserve the reveal for the climax. Run `lint_script.py path/to/scenes.json` before voice or React work.
2. **Gate 2 — Audio checkpoint.** Record Edge Neural narration. Use a seeded in-key score from `music_composer.py` or pass a licensed track from `projects/content/assets/music/` to `audio.py --music-file <path>`. Listen through the twist dropout and check the report for +12–15 dB aligned speech-to-bed SNR and a mixed peak below −1.5 dBTP. Budget 5.5–7.5 s of pauses for a natural 45–58 s take. Avoid lengthening pauses to reach 60 s.
3. **Gate 3 — Visual & metric QA.** Use `gpt-6.2-sol` or `gpt-6.2-astra` for scenes. Render with `--concurrency=1` under the shared `flock`, with at most four workers across a batch. Inspect the 3×3 contact sheet, require zero glitches from `render_glitches.py` and score with `style_metrics.py` and `similarity.py`. Stop at 91–92 or higher once the picture passes review with zero glitches. Limit polish to one or two passes. For `edge_density`, space repeating grids, ties and ribs at least 28–40 px apart or use low-contrast filled shapes.

### 7. Notes
Write `NOTES.md`: what you made, the shot list with times, the science checks and simplifications, what didn't work, what you'd improve. `LESSONS.md` lists what five real runs learned.

## Files
- `STYLE.md`: the measured style (numbers and palettes only).
- `prompt.md`: the experiment prompt and a reusable template.
- `LESSONS.md`: lessons from the five real runs (low → max).
- `reference/ref_profile.json`: reference statistics for `similarity.py score`.
- `tools/`: `style_metrics.py`, `similarity.py`, `render_glitches.py`, `tts.sh`, `alignment_to_words.py`.
- `templates/remotion.config.ts`: render settings that worked (system Chrome, concurrency 1).

## Local Repo Notes (Model Selection & v2 Audio/Pacing)
- **Scripting & audio:** Pair the measured visual targets here with `projects/content/SCRIPTING_GUIDE.md` (120–145 plain-English words, one clear mystery, ~7 s of intentional pauses, twist music drop), Edge Neural voices (`andrew`/`brian`/`ryan`/`ava`), and `projects/content/kurzgesagt/music_composer.py` (in-key synth scores — avoid sped-up wall-of-text TTS and inharmonic pads).
- **Model selection (5×5 blind benchmark on identical inputs):** Use **`gpt-6.2-astra`** for scripts, hooks, storyboards, architecture, and music (won storytelling/pacing 5/5 and 9/13 visual metrics; avoids choppy fragments/ellipses). **`gpt-6.2-sol`** slightly edged weighted visual similarity (**93.0 vs 91.7**) via stronger `cam_moving` (98.4 vs 89.0), `flatness` (97.9 vs 90.0), and `change_area` (88.8 vs 79.5) plus richer character scenes — making **Astra (script/direction) → Sol or Astra (scenes/hill-climb)** the strongest production split.
