# Tiny World render workflow

From the repository root, install the studio dependencies with
`npm --prefix projects/tiny-world/studio ci`. Make sure `ffmpeg` and `ffprobe` are on
PATH, including FFmpeg's `drawtext` filter for QA sheet labels. Use the existing
episode TTS providers (`edge-tts` for Career) and Chrome for headless WebGL.
The runner uses system Chrome at `/usr/bin/google-chrome` on Linux when installed.

| Step | Command | Review |
| --- | --- | --- |
| 1. Script and audio | `node projects/tiny-world/build-episode.mjs coffee --mode vo` | Read the timed script in the terminal and listen to `out/coffee-vo-preview.mp3`. Approve the script and pacing before spending time on 3D. |
| 2. Stills | `node projects/tiny-world/build-episode.mjs coffee --mode stills` | Check `out/coffee-contact-sheet.png` at phone size for framing, character reads, and caption legibility. |
| 3. Draft | `node projects/tiny-world/build-episode.mjs coffee --mode draft` | Watch `studio/out/coffee-draft.mp4` (540×960, CRF 26) and approve visuals and pacing. |
| 4. Pre-final QA | `node projects/tiny-world/build-episode.mjs coffee --mode qa` | The runner checks every frame for active characters closer than 0.72 m in XZ and exits with each offending frame, shot, and actor pair on failure. Review the labeled `out/coffee-qa-sheet.png` across all shots for clipping, text collisions, and framing before rendering the final. |
| 5. Final | `node projects/tiny-world/build-episode.mjs coffee --mode final` | Export `studio/out/coffee-final.mp4` at 1080×1920, 30 fps, CRF 18. The runner applies two-pass FFmpeg loudness normalization targeting −14 LUFS and −1.2 dBTP, then verifies streams and timing with ffprobe. |

Output paths above are relative to `projects/tiny-world/`. Swap `coffee` for
`career` for the other episode. Coffee defaults to the checked-in LLM trace.
Use `--seed N` for a scripted Coffee simulation or a different Career seed.
Use `--trace path/to/trace.json` to supply a trace directly. Career's narration
generator supports traces reproduced by its seeded simulation. Keep the inputs
consistent across modes. Narration takes are stored under
`studio/out/.episode-vo/`. Copy that cache with its take directories when
moving an approved voiceover to another box. A fresh Career build starts with
`--mode vo` to generate its shot manifest and clips.

## Render boxes

Run the same final command in the same revision on a high-CPU Linux host or
linked GPU machine. Stage the approved trace and audio there first.

```bash
node projects/tiny-world/build-episode.mjs career --mode final --concurrency 16 --gl swangle
node projects/tiny-world/build-episode.mjs career --mode final --concurrency 8 --gl vulkan
```

Concurrency defaults to roughly 75% of the CPU cores available to Node, with
software stills defaulting to at most two render tabs. Tune it to available
memory and GPU throughput. `swangle` uses software WebGL.
Use `angle` or `vulkan` on a compatible GPU host, or `metal` for ANGLE/Metal on
macOS. Linux runs set `TMPDIR=/tmp` for Chromium's socket paths and clean
their own temporary bundle and browser files. Use `--keep-tmp` to retain the
run directory for debugging, including the props JSON and individual stills.

## Optional neural polish pass (OpenRouter `/api/v1/videos`)

Use this only as a selective polish pass after `--mode vo` and 3D blocking are
approved. Everything runs through the existing `OPENROUTER_API_KEY` (loaded from
the environment or `~/.config/tiny-world/.env`), with Remotion staying on top
for captions, charts, HUD overlays, and `−14 LUFS` audio mastering.

### Verified workflow (`3D bones → neural render → Remotion composite`)

1. **Export clean 3D bones (no HUD):** Render the target shot with
   `renderLayer: { kind: 'bones' }` (available on `CoffeeStreet`) at `540×960`
   (`--scale 0.5`) to get HUD-less keyframes (`first_frame` / `last_frame`) or a
   rough blocking clip. Keep `--concurrency 2` under `--gl swangle` on CPU boxes
   to avoid software-WebGL OOMs.
2. **Restyle `first_frame` before animating (I2V):** Passing a raw low-poly 3D
   still directly into `frame_images` forces the video model to start on flat 3D
   pixels and morph into the stylized look mid-clip. Run a cheap image-to-image
   restyle (`~$0.02`) on `bones-first.png` first so Frame 0 already matches the
   target look.
3. **Generate via OpenRouter `POST /api/v1/videos`:** Submit the async job, poll
   `GET /api/v1/videos/{id}`, and download `/content` (cache clips under `out/`
   so reruns do not re-bill).
   - **Image-to-video (`frame_images`):** Accepts inline `data:image/png;base64,...`
     URIs. Verified benchmark: `alibaba/wan-3.0` (`720×1280`, 5s, native audio)
     completed in ~103s for **`$0.30` (`$0.06/s`)**; `bytedance/seedance-2.5-flash`
     and `alibaba/wan-3.0-prime` are alternatives for tighter reference locking.
   - **Video-to-video (`input_references[].video_url`):** Models such as
     `black-forest-labs/flux-video-edit` (`$0.03/s`) and `alibaba/wan-3.0`
     require a **public/presigned HTTPS URL** for video inputs (base64 video
     data URIs are rejected with `400` or fail mid-job).
4. **Composite back into Remotion:** Pass
   `renderLayer: { kind: 'composite', videoSrc, startFrame, videoVolume }` to
   render `<OffthreadVideo>` underneath `OverlayHUD` + voiceover + SFX, then
   apply the standard two-pass `−14 LUFS` loudness normalization. Because
   compositing skips `<ThreeCanvas>`, `1080×1920` renders significantly faster
   than software WebGL (~48s for a 5s clip at `--concurrency 2`).

Reference runner for Coffee Street Shot 0:

```bash
node projects/tiny-world/experiment-openrouter-video.mjs <bones|generate|composite|compare|all>
```
