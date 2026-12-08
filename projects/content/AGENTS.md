# Tiny World Notes

- Read `projects/content/STYLE_GUIDE.md` (character sims), `projects/content/FORMATS.md` (multi-format guides: CS/math/3D cutaways & satisfying physics/meme loops), and `projects/content/SCRIPTING_GUIDE.md` (human scriptwriting craft) before any visual, camera, caption, or script changes.
- Always do a quick **Script + Audio checkpoint** (`--mode vo`) after Stage 1 before heavy 3D renders.
- Iterate with `--mode stills` (contact sheet) or `--mode draft` (half-res preview) first, and run a **Pre-Final QA check** (character-overlap audit + visual inspection of sampled frames across every shot) before running full `1080×1920 @ 30fps` `--mode final`.
- Prefix headless Remotion CLI renders with `TMPDIR=/tmp` on Linux to avoid Chromium socket path length limits, and clean up `/tmp/remotion-webpack-bundle-*` after renders.
