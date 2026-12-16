# Tiny World Studio — Multi-Format Style & Production Guides

Our Remotion + Three.js/Canvas + procedural audio stack supports **five distinct short-form formats**. Formats 1–4 share the same `1080×1920 @ 30fps` vertical pipeline (`build-episode.mjs`), mobile safe zones, `−14 LUFS` audio mastering, and pre-final QA discipline — with tailored creative rules below.

---

## Format 1: Tiny World Simulations (Character-Driven)
- **Premise:** Everyday game theory, career/economic tradeoffs, and LLM-agent mini-worlds (e.g., Coffee Street, Startup Equity vs. Big Tech).
- **Style guide:** Follow `projects/content/STYLE_GUIDE.md` (3D ink outlines, selective DOF, costumes/transformations, comedy gags, 60s conversational pacing, 3-stem audio).

---

## Format 2: Visual Explainers & 3D Cutaways (CS / Math / SWE / Medical & Mechanical)
- **Premise:** Easy-to-digest visual breakdowns of technical or physical mechanisms — e.g., CS/SWE concepts (hash collisions, B-trees, Raft consensus, load balancers, Big-O scaling), math/probability paradoxes (Pigeonhole Principle, Bayes, Birthday Paradox), or Zack D. Films–style 3D physical cutaways (e.g., wisdom tooth surgery, root canals, mechanical locks).
- **2D Explainer Craft (3Blue1Brown / Reducible / Kurzgesagt hybrid — pure SVG/Canvas in Remotion):**
  - **60 / 30 / 10 color discipline + one glow per frame:** Deep matte dark canvas (`#0e1118`, 60%), clean secondary surfaces (30%), high-contrast semantic accents (10%). Put glow (`drop-shadow`/`boxShadow`) on **at most ONE hero element per frame** so the eye knows instantly where to look.
  - **Strict semantic color binding:** Lock variable colors across the entire video (e.g., **Blue `#5b9bff`** = containers/holes, **Amber `#ff9f43`** = items/pigeons/inputs, **Red `#ff5c5c`** = forced collision/error, **Mint `#52e58c`** = proven rule). Numbers and words in text share the exact color of the shapes they represent.
  - **Intuition first, rule last + Transform, don't replace:** Open with an arresting paradox hook (never a dry definition). Progressively disclose complexity one piece at a time and smoothly morph or scale-through between isomorphic examples so the viewer feels they are the exact same mechanism.
  - **SVG focus primitives:** Use **`Indicate`** (brief scale/color flash), **`Circumscribe`** (animated `stroke-dashoffset` outline ring drawing around the focal collision), and **`FlashAround`** (staggered radial spark rays on "Aha!" reveals), plus **`tabular-nums` animated spring counters** with soft mechanical ticks.
  - **2D depth without 3D:** Use **3-layer 2D parallax** (`0.3×` faint background grid, `0.6×` midground stage, `1.0×` hero focal vectors) and **whip-pan (`blur(8px)` over 6f)** or **scale-through** transitions.
  - **Rhythm contrast (`Fast-fast-SLOW` / `Hit → Hold → Build`):** Snappy spring hit → brief `15–20 frame` readable hold (with subtle `1.5%` idle breathing) so the proof sinks in → next beat. Fire SFX **2–3 frames before** visual hits.
  - **Vertical `9:16` golden layout:** Context pill/hook in top safe zone → primary 2D visualization in the center 60% → color-bound rule/counter + one-word captions in the lower-middle safe zone.
- **3D Cutaways & Stack Note (When to use 3D / `.glb`):**
  - **CS / Math / SWE:** Prefer **pure 2D SVG/Canvas in Remotion** (5–10× faster renders, crisp typography, Manim-grade precision).
  - **Organic 3D (teeth surgery, anatomy, physical machinery):** Load free CC0 `.glb` models (NIH 3D, Sketchfab CC0, or simple Blender sculpts) into `@react-three/fiber` (`useGLTF`), animate Three.js `clippingPlanes` cross-sections + tool paths, and pair with 1–3 word leader-line callouts (`30–36 px`).
- **Pacing & 3-stem audio:** ~55–65 s, calm authoritative narration (~3.1–3.4 wps), section-driven procedural music bed ducked `-3 dB` on speech spans (with a brief musical dropout right before the climax twist), tactile foley clicks/chimes, mastered to `−14 LUFS`.

---

## Format 3: Satisfying Geometric Physics & Meme Loops (Viral Retention)
- **Premise:** Pure deterministic 2D Canvas or 3D physics toys governed by a single instantly legible rule that builds **anticipated satisfaction** (e.g., *"Ball speeds up 5% every bounce"*, *"Every bounce spawns a new ball"*, *"Ball grows until it breaks the ring"*, *"Escaping rotating concentric rings"*).
- **Visual & animation craft:**
  - **1-line top rule (readable in < 0.5 s):** Large bold centered text at top safe zone (`44–54 px`, crisp contrast) — no narration needed (or optional 2-second hook line).
  - **Dark high-contrast canvas:** Deep dark background (`#0b0d14`) with glowing neon/pastel rings, crisp geometric trails/ribbons, and a live rule counter (`BOUNCES: 47`, `BALLS: 128`, `SIZE: 84%`).
  - **Tactile collision "juice" (frame-by-frame detail):**
    - Every wall/ring impact triggers: **1–2 frame hit-stop or micro-screen-shake**, **ring impact flash/ripple**, **volume-preserving squash on the ball**, and **radial particle sparks**!
    - Maintain continuous escalating momentum so the viewer *cannot* scroll away before the climax (ring shatter, screen fill, escape, or chaotic explosion).
  - **Climax + seamless loop:** Build a clear visual crescendo in the final 5–10 seconds (shatter burst, rainbow overdrive, or chaotic swarm), hold the payoff for ~1 s, then cut cleanly back to Frame 0.
- **Frame-locked musical & meme audio (critical for retention!):**
  - **Deterministic musical bounce synth:** Every simulated collision timestamp triggers an exact sample-accurate synthesized note (ascending pentatonic/major scale, arpeggio, or MIDI melody — e.g., marimba, piano pluck, synth bell) mixed directly in Node/Python + FFmpeg so audio-visual sync is **sub-millisecond tight**!
  - **Pluggable user-supplied trending meme slots (`projects/content/assets/memes/`):**
    - Support dropping in user-provided **meme PNGs/stickers** (rendered on the ball face, inside the ring, or popping on collision) and **trending SFX/audio clips** (`.wav`/`.mp3` triggered on bounce, ring-break, or climax) via CLI props (`--ball-image`, `--hit-sfx`, `--break-sfx`).
    - Trending picks come from the creator; the engine guarantees crisp masking, circular avatar cropping, velocity rotation, and `-14 LUFS` mastering.
- **Speed advantage:** Pure 2D Canvas / lightweight Three.js physics renders **5–10× faster** than full 3D post-FX scenes (~30–90 seconds for a 30–60 s full `1080×1920` MP4) at `$0` variable cost.

---

## Format 4: Tech News + Live Demo (X-to-TikTok Fast Turnaround)
- **Premise:** Translate breaking X / AI / tech releases (new open-weight models, tools, benchmarks, launches) into plain-English, high-retention 25–35 s TikToks paired with a live playable demo or concrete proof-of-work (e.g., *"I made a free local AI build this game—and anyone with a 24GB MacBook or RTX 4090 can run it for $0/mo"*).
- **Hook & framing:** Anchor every piece on a proven viral hook format from `docs/resources/tiktok-viral-hooks-dec-2026.md` — especially **`I [Did This] and [What Happened]`**, **`[Item] for Under $[Price]`**, **`Nobody Tells You [Hidden Fact]`**, or **`[Thing] Before and After [Change]`**. Lead with the visual demo and concrete stakes/cost, never raw benchmark jargon.
- **Visual & card styling (Volume-inspired editorial cards over live demo):**
  - **Live demo stage:** Run a deterministic HTML5 Canvas/Web demo (`window.__demo.renderAt(ms)`) continuously behind/below the upper cards, shifting it slightly downward while stat cards are on screen and recentering full-screen for the final payoff beat.
  - **Editorial infographic cards:** Alternate high-contrast light-mint cards (`#e8fdf2` → `#d1fae5`, deep emerald ink, oversized hero numbers, 2-up rounded stat boxes, white pill chips — inspired by `@usevolume` carousels) with dark glassmorphic (`rgba(9, 16, 28, 0.88)`) and deep-emerald (`#064e3b`) cards for architecture mini-diagrams and `$0/mo` hardware specs.
  - **Persistent micro-HUD:** Top safe-zone live pill (`● LIVE DEMO · <SUBJECT>`) + live counter pill (`SCORE` / metric) + thin bottom progress bar.
  - **TikTok-native captions:** Bold, uppercase **2–3 word** white pops with a thick black outline (`-webkit-text-stroke` + `paint-order: stroke fill`, drop shadow) and emerald active-word highlight (`#34d399`), positioned in the lower third clear of TikTok's bottom overlay and right-hand icon rail.
- **Voice, tone & pacing (Sped-up / pitched-up viral narrator style):**
  - **Single-pass narration:** Generate the entire script in **one continuous TTS pass** (never stitched beat-by-beat) to eliminate robotic pause gaps.
  - **Keep-Pitch-OFF speed lift:** To match the punchy, frantic TikTok AI narrator cadence (popularized by *"In this town" / "Huss Huss Huss"* edits), speed up a clean neural male voice (e.g., Edge `en-US-AndrewNeural`, ElevenLabs *Adam*, or Fish Audio) by **`1.25×–1.35×` with pitch unlocked** (`asetrate=48000*1.30,aresample=48000` in FFmpeg) and scale word timestamps by `1 / factor` so captions stay locked.
  - **Tight runtime:** Target **25–35 s** (~100–120 words pre-speedup) over a subtle, low-volume ambient synth pulse bed.
- **Slideshow variant:** For ultra-fast breaking news without a live demo, export the same Volume-inspired editorial card system as **5–10 static `9:16` PNG slides** (Hook → Plain-English Why → Key Stat/Diagram → Hardware & Cost → How to Try It).

---

## Format 5: Kurzgesagt-Style Measured Flat-Vector Explainers (16:9 / 9:16)

Use this for a short science, CS, math, engineering or modern-society mystery whose mechanism the viewer can see. Draw original SVG geometry for every shot. Exclude reference birds, other characters, logos and footage. Pick one of eight measured palettes. Anchor large shapes in its swatches and use facets, gradients and fine contours for depth.

### Three production gates

1. **Gate 1 — Script & hook.** Use `gpt-6.2-astra`, the scripting guide and the December 2026 TikTok hook library. Develop one mystery in 120–145 plain-English words. Reserve the reveal for the climax. Run `lint_script.py path/to/scenes.json` before voice or React work.
2. **Gate 2 — Audio checkpoint.** Record Edge Neural narration. Use a seeded in-key score from `music_composer.py` or pass a licensed track from `projects/content/assets/music/` to `audio.py --music-file <path>`. Listen through the twist dropout and check the report for +12–15 dB aligned speech-to-bed SNR and a mixed peak below −1.5 dBTP. Budget 5.5–7.5 s of pauses for a natural 45–58 s take. Avoid lengthening pauses to reach 60 s.
3. **Gate 3 — Visual & metric QA.** Use `gpt-6.2-sol` or `gpt-6.2-astra` for scenes. Render with `--concurrency=1` under the shared `flock`, with at most four workers across a batch. Inspect the 3×3 contact sheet, require zero glitches from `render_glitches.py` and score with `style_metrics.py` and `similarity.py`. Stop at 91–92 or higher once the picture passes review with zero glitches. Limit polish to one or two passes. For `edge_density`, space repeating grids, ties and ribs at least 28–40 px apart or use low-contrast filled shapes.

### Story and sound

Write 120–145 plain-English words around one clear mystery. Open inside a recognizable situation, or show the surprising before-and-after in frame one. Let the viewer predict what happens. Demonstrate the mechanism with one concrete example, escalate it, then return to the opening image with a different meaning. Read it aloud and fact-check numbers. Reserve about seven seconds across the board for intentional pauses. Put a pause before the twist and mark the incoming twist scene with `musicDrop: true`. See the [scripting guide](SCRIPTING_GUIDE.md) and [hook examples](../../docs/resources/tiktok-viral-hooks-dec-2026.md).

Record each scene with a warm Edge Neural voice (`andrew`, `brian`, `ryan`, or `ava`). The offline Kokoro fallback records the whole episode at 0.96×. Shorten an overlong script. Avoid sped-up wall-of-text delivery and inharmonic pads. Use the v2 melodic synth score (ported here as `kurzgesagt/music_composer.py`) with in-key bass, melody and key-matched effects. Audition the take, twist drop and final mix before rendering. The audio QA report measures voice-to-bed RMS during aligned words and the 4× oversampled mixed true peak.

### Author and render

1. Under `studio/src/kurzgesagt/episodes/<slug>/`, create `scenes.json` with nine ordered objects containing `title`, `voice`, `camera` (`"hold"` or `"pan"`), `pauseAfter` in seconds and optional `musicDrop`. Use a lowercase hyphenated slug.
2. Run the following from `projects/content` with Node 24, FFmpeg and the Tiny World Python environment. Edge needs network access and the edge-tts CLI. The local Whisper base.en and fallback Kokoro models live under `~/.cache/tiny-world`. Voice writes `words.json` and `audio.json` beside the board. Audio writes stereo stems under `studio/public/episodes/<slug>/` and a QA report under `studio/out/`.

   ```bash
   slug=your-episode
   py="$HOME/.cache/tiny-world/venv/bin/python"
   export TMPDIR=/tmp OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1 MKL_NUM_THREADS=1
   flock /tmp/kurzgesagt-heavy.lock nice -n 10 "$py" kurzgesagt/voice.py --slug "$slug" --voice andrew
   flock /tmp/kurzgesagt-heavy.lock nice -n 10 "$py" kurzgesagt/audio.py --slug "$slug" --mood cosmic
   ```

3. Import the `EpisodeModule` type and `EpisodeShell` from the studio's `src/kurzgesagt` barrel. Supply nine scene components, the corresponding spec (slug, title, palette_preset, scenes), aligned words and audio metadata. Read the recorded bounds from `audio.sceneBounds`. Cuts lead incoming words by three frames. Use the scene-local `cue("phrase", fallbackFrame)` for reveals. An optional HUD occupies a separate strip. Register a Remotion Composition with a component returning `<EpisodeShell episode={episode} muteVoice={false}/>`, 30 fps and `durationInFrames={episode.audio.durationInFrames}` for a voiced episode. Set 1920×1080 or 1080×1920 and arrange the subject and labels for that canvas.
4. From `studio/`, render the registered composition (substitute its ID and use a distinct filename for each pass).

   ```bash
   TMPDIR=/tmp flock /tmp/kurzgesagt-heavy.lock nice -n 10 npx --no-install remotion render src/index.ts EpisodeId out/pass-01.mp4 --concurrency=1
   ../kurzgesagt/qa.sh out/pass-01.mp4
   ```

### Measure each candidate

At 320 px wide and 10 fps, aim for flatness ≈ 0.81, edge_density ≈ 0.066, cam_moving ≈ 0.57, cam_speed ≈ 1.1 px per moving frame pair, events_per_min ≈ 21 and cuts_per_min ≈ 8.1. Require a palette part ≥ 90/100 and zero glitch frames. The original measurements used landscape reference clips. Inspect portrait framing and label sizes separately. [Measured style](../../.agents/skills/kurzgesagt-style-explainer/STYLE.md)

The locked QA wrapper runs `render_glitches.py` on every frame, `style_metrics.py` at 10 fps, then `similarity.py score` against the bundled profile. It saves their results and a 3×3 contact sheet beside the video in a pass-specific `.qa/` directory. Inspect the sheet, cut neighbors and loop seam. Rank weak parts by `weight × (100 − part)` (flatness and palette 2, saturation and moving fraction 1.5, camera speed 0.5, others 1). Adjust the biggest contributor, e.g. add contour detail for low edge density. Hold audio, seeds and encoding fixed, re-render and repeat QA. Retain the best visually reviewed full pass.

### Model Selection Notes (Sol vs. Astra)

Measured on a **5×5 blind controlled benchmark** (10 independent runs on identical inputs: *"How Noise-Canceling Headphones Turn Sound Into Silence"*, `palette_preset: 1`, Edge Neural `andrew`, `crystalline` score, fixed 1-baseline + 1-polish budget, `reasoningEffort: "high"`):

- **`gpt-6.2-sol` (5 runs):** baselines `90.2, 86.7, 88.7, 91.8, 89.1` (mean **89.3**) → finals `96.2, 89.1, 93.7, 93.7, 92.4` (**mean 93.0 ± 2.6**, 0 glitches, 5/5 polishes improved, avg **+3.7 pts**).
- **`gpt-6.2-astra` (5 runs):** baselines `91.2, 92.2, 87.6, 86.0, 85.1` (mean **88.4**) → finals `94.7, 92.2, 91.3, 93.3, 87.1` (**mean 91.7 ± 2.9**, 0 glitches, 4/5 polishes improved, 1 cleanly reverted).
- **Clear craft split (use the right model for the right job):**
  - **Use `gpt-6.2-astra` for scripts, viral hooks, storyboards, creative direction, architecture, and music.** Astra won script quality **5-for-5** (natural conversational flow, witty concrete hooks, properly delayed climax twists) and actually beat Sol on **9 of 13 individual visual metrics** (`cuts_per_min` 100.0 vs 97.7, `activity` 91.2 vs 83.8, `events_per_min` 73.4 vs 70.7, `sat_mean` 99.1 vs 97.8, `luma_mean` 96.3 vs 94.3, `luma_std` 86.2 vs 85.5, `edge_density` 96.8 vs 96.5, `palette` 93.7 vs 93.0, `near_black` 98.5 vs 98.4). Sol repeatedly fell into choppy staccato fragments, excessive `...` ellipses, and rhetorical `?` tics, and spoiled the twist in Line 1 on 2/5 runs.
  - **Use `gpt-6.2-sol` (or Astra with explicit motion/gradient guidance) for SVG scene implementation and metric hill-climbing.** Sol edged Astra by **+1.3 pts** on weighted visual similarity because it outperformed on the three heavy-weight motion/fill metrics (`cam_moving` 98.4 vs 89.0, `flatness` 97.9 vs 90.0, `change_area` 88.8 vs 79.5) and leaned further into expressive illustrated characters/scenes.
  - **Recommended production default:** **Astra for script/hooks/architecture/audio + Sol (or Astra) for scene coding & hill-climbing** — or Astra end-to-end when prioritizing crisp diagrams + strong storytelling in a single pass (explicitly keeping broad gradient planes and foreground motion generous during pans).

---

## Optional Escalation Ladder: Blender Bones & Neural Video Polish

Keep the factory **`$0` and deterministic by default**. Escalate to heavier 3D or generative video only on hero/hook beats once script, pacing, and blocking are proven:

1. **Tier 1 — Default (`$0`, deterministic):** Pure 2D SVG/Canvas or Three.js in Remotion. Stay here for CS/math explainers, physics/meme loops, live tech demos, charts, and stylized sims where code already looks crisp.
2. **Tier 2 — Complex Shapes & Rigs (Blender `bpy`):** Use headless Blender when Three.js primitives aren't enough—either export `.glb` assets back into Three.js (`$0`), or render flat-shaded 3D blocking ("bones") with exact camera paths and timing.
3. **Tier 3 — Selective Neural Polish (OpenRouter `/api/v1/videos`):** Upgrade specific hero shots or organic 3D cutaways (e.g., Format 2 anatomy/mechanical scenes or Format 1 hooks) using `OPENROUTER_API_KEY`—no extra vendor keys needed—then composite the resulting MP4 back under Remotion (`<OffthreadVideo>` + `OverlayHUD` + `−14 LUFS` audio) so captions, numbers, and charts stay razor-sharp. See `projects/content/RENDER_WORKFLOW.md` for the exact 4-step recipe and verified costs.
- **Upstream Hook & Format Briefing:** When picking hooks and deciding which new Remotion templates to build (e.g., `Before & After` or `Ranking` slideshows), ground openings on live outlier data (such as `docs/resources/tiktok-viral-hooks-dec-2026.md` or Volume's MCP library) and translate talking-head patterns into our faceless visual grammar rather than copying talking-head layouts literally.
