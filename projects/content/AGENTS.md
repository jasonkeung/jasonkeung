# Tiny World Notes

- Read `projects/content/STYLE_GUIDE.md` (character sims), `projects/content/FORMATS.md` (multi-format guides: CS/math/3D cutaways & satisfying physics/meme loops), and `projects/content/SCRIPTING_GUIDE.md` (human scriptwriting craft) before any visual, camera, caption, or script changes.
- Always do a quick **Script + Audio checkpoint** (`--mode vo`) after Stage 1 before heavy 3D renders.
- Iterate with `--mode stills` (contact sheet) or `--mode draft` (half-res preview) first, and run a **Pre-Final QA check** (character-overlap audit + visual inspection of sampled frames across every shot) before running full `1080×1920 @ 30fps` `--mode final`.
- Prefix headless Remotion CLI renders with `TMPDIR=/tmp` on Linux to avoid Chromium socket path length limits, and clean up `/tmp/remotion-webpack-bundle-*` after renders.

- For Format 5, use the [measured flat-vector workflow](FORMATS.md#format-5-kurzgesagt-style-measured-flat-vector-explainers-169--916) and [Kurzgesagt style skill](../../.agents/skills/kurzgesagt-style-explainer/SKILL.md). Follow its shared render lock and review the decoded picture after each calibration.
- **Model delegation for Format 5 (from our 5×5 blind benchmark):** Default to **`gpt-6.2-astra`** for scripts, viral hooks, storyboards, architecture, and music (won script craft 5/5 and 9/13 individual visual metrics; avoids Sol's choppy ellipsis/fragment tics). Use **`gpt-6.2-sol`** (mean 93.0 vs Astra 91.7 on weighted visual similarity) or Astra with generous foreground gradient/pan coverage for SVG scene coding and visual metric hill-climbing.

## Format 5 production gates

1. **Gate 1 — Script & hook.** Use `gpt-6.2-astra`, the scripting guide and the December 2026 TikTok hook library. Develop one mystery in 120–145 plain-English words. Reserve the reveal for the climax. Run `lint_script.py path/to/scenes.json` before voice or React work.
2. **Gate 2 — Audio checkpoint.** Record Edge Neural narration. Use a seeded in-key score from `music_composer.py` or pass a licensed track from `projects/content/assets/music/` to `audio.py --music-file <path>`. Listen through the twist dropout and check the report for +12–15 dB aligned speech-to-bed SNR and a mixed peak below −1.5 dBTP. Budget 5.5–7.5 s of pauses for a natural 45–58 s take. Avoid lengthening pauses to reach 60 s.
3. **Gate 3 — Visual & metric QA.** Use `gpt-6.2-sol` or `gpt-6.2-astra` for scenes. Render with `--concurrency=1` under the shared `flock`, with at most four workers across a batch. Inspect the 3×3 contact sheet, require zero glitches from `render_glitches.py` and score with `style_metrics.py` and `similarity.py`. Stop at 91–92 or higher once the picture passes review with zero glitches. Limit polish to one or two passes. For `edge_density`, space repeating grids, ties and ribs at least 28–40 px apart or use low-contrast filled shapes.
