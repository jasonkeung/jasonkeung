# Tiny World — Visual & Pacing Style Guide

A living creative-direction doc for **Tiny World** short-form videos. Every visual, camera, caption, and pacing upgrade should read this file first and update it as we learn what holds attention.

## 1. Frame & Layout (Phone Video, Not a Website)
- **Target canvas:** Full-bleed vertical `9:16` (`1080×1920`, CSS `540×960` @ 2× DPR).
- **Zero web chrome in video mode:** No card-inside-a-page borders, no header/footer metadata, no form controls. The world itself *is* the entire screen.
- **Mobile safe zones:** Keep primary visuals and captions clear of the top status bar (~120 px) and bottom platform UI / right-side action rail (~280 px bottom, ~120 px right in physical pixels).
- **One focal point at a time:** Avoid dashboard clutter. Use camera framing plus subtle dimming/spotlighting so the viewer's eye always knows the single thing to watch on each beat.
- **In media res on Frame 0:** Never open on an empty Day 0 screen. Start with live motion already happening (agents swarming, a key event flashing, or outcomes diverging) paired with a crisp 4–6 word top visual hook (e.g., `1 YACHT. 29 BROKE?`).

## 2. Camera, Angles & Shot Variety
Never hold one static wide shot for 20 seconds. Cut and zoom dynamically to match the story beat:
- **One-character → crowd zoom-out ("Primer trick"):** Explain mechanics through *one* zoomed-in agent first (e.g., one engineer hopping companies, or one customer hitting `SOLD OUT!`), then pull back wide to show the whole cohort doing it at once.
- **Wide / Establishing shot:** Full stage view showing all factions/locations and the crowd moving simultaneously.
- **Medium focal shot:** Focus on a single actor or location (with others dimmed/softened) during a key decision, raise, or setback.
- **Tight close-up:** Zoom in on one character for expressive reactions, props, and visual gags.
- **Data / Chart beat:** Spotlight/expand the live trajectory chart when a crossover or payoff twist lands.
- **Cut rhythm:** Aim for a visual angle, zoom, or beat change every ~2–3 seconds so the frame never feels static.

## 3. Captions
- **One highlighted word at a time:** Display each spoken/active word solo (or a tight 2-word punch), large, bold, centered in the safe zone, with a subtle pop-in scale rather than a multi-line subtitle paragraph.
- **Semantic color-coding:** Match each archetype/faction's color when naming it; use green for wins/gains and red/amber for losses, traps, or wipeouts.
- **Legibility first:** Heavy dark outline/shadow or high-contrast backing so the word pops cleanly over any background color or camera zoom.

## 4. Character Personality, Costumes & Comedy
- **Characters must look the part:** Never use identical capsules with swapped shirt colors. Give each archetype recognizable visual traits and props (e.g., lanyard + glasses for a corporate lifer, sunglasses + briefcase for a job-hopper, messy hair + hoodie for a startup gambler).
- **No character clipping:** Characters must never walk through or overlap each other — assign separate Z-lanes by walking direction or enforce minimum pairwise spacing (~0.75 m+) in the director.
- **Visual state evolution:** Characters should physically change with their fate in the simulation — aging/slumping over time, looking visibly ragged when wiped out, or gaining visual trophies (crown, cash burst) when hitting a jackpot.
- **2–3 deadpan comedy beats per video:** Let visual props and expressions carry the jokes (e.g., a loyal worker getting a tiny `"5-YR MUG"` while a hopper strolls past with a bonus bag; a glowing equity sheet puffing into `$0` smoke).
- When LLM agents are running a sim, surface their 1-sentence `thought` rationale as a short speech/thought bubble at key decision moments.

## 5. Audio, Music Bed, Micro-SFX & Ending Pacing
- **3-stem architecture (Voice + Music + SFX):** Mix three separate stems (Voice lead, section-driven Music bed, event-driven Micro-SFX) so audio levels or voice tracks can be tuned without re-rendering video frames.
- **Section-driven music bed (follows the story, not a flat loop):**
  - Match musical energy to story acts: lively rhythmic motif on the hook/intros → rising tension during escalation → **hard musical dropout (brief silence)** right before a shock event or deadpan joke so the punchline hits hard → warmer/softer bed (`~2 dB` lower) during the explanation/scoreboard → crisp button ending on the final word.
  - Generate procedural/synthesized or CC0 rhythmic cues locked to the beat grid (zero copyright risk, `$0` cost).
- **Word-keyed ducking:** Duck the music bed by **`-3 dB`** directly from `manifest.json` `words[]` speech spans (cleaner than reactive audio compressors) so the music gently blooms in natural sentence gaps and dips cleanly on quiet sentence-final words.
- **Loudness & stem balance:**
  - **Voice:** lead reference (`0 dB` relative, clean/unprocessed beyond gentle gain).
  - **Music bed:** **`-10` to `-12 LU` below voice** after ducking (`~-9.5` to `-10 LU` on hook/action, `~-11.5` to `-12 LU` on explanation/charts).
  - **Event-driven micro-SFX:** **`~-6 dB`** relative to voice — auto-triggered from simulation events (soft pop on routine actions, chime on gains/jackpots, dull buzz on failures/wipeouts, subtle whoosh on camera cuts, ticking ramp on time-lapses).
  - **Master:** **`-14` to `-15 LUFS`** integrated, true-peak ceiling **`<= -1.2 dBTP`**, `48 kHz` stereo.
- **No outro dead air:** Never fade out or say "thanks for watching." Cut immediately after the final punch word or a 1-rule cliffhanger.
- **Loopable ending:** When possible, phrase the final beat so it flows seamlessly back into the opening hook on rewatch.

## 6. Production Craft Playbook (Stack, Look, Motion & Script)
Distilled craft principles for making **Tiny World** shorts feel like crisp animated cinema instead of flat 3D demos:

### Stack Boundaries (When to Use What)
- **Three.js + `@react-three/fiber`:** 3D world, camera, lighting, procedural Canvas2D textures, optional free CC0 `.glb` props (e.g. Kenney kits), and animated characters (either low-poly 3D or 2D Canvas-drawn cartoon cards lit by scene light + casting ground shadows).
- **`@react-three/postprocessing` (inside Three.js):** Screen-space **black ink outlines**, **selective Depth of Field (lens blur)**, HDR-only bloom, and neutral tone mapping.
- **Remotion + React/HTML/SVG:** Frame-accurate timeline orchestration, 2D screen-space HUD (one-word captions, thought bubbles, live trajectory charts), audio mixing, and final MP4 export (`1080×1920`, or 2K `1440×2560` via `--scale 1.3333`).
- **Blender:** Skip by default. Only reach for Blender if a hero prop or character truly needs custom sculpted geometry that procedural Three.js + Canvas2D textures can't express — and even then, export `.glb` and render inside Three.js.

### Visual Polish (Killing the "Flat / Pastel" Look)
- **Black ink outlines on 3D geometry:** `~3 px` near-black (`#0b0a0c`) screen-space outlines on silhouettes, depth jumps, and normal creases (skip flat wall/floor joins and the horizon). Run ink in its **own pass BEFORE blur** so DOF never wipes out lines; put self-outlined 2D cards on a `NOINK` layer.
- **Selective Depth of Field (Blur):** Apply soft background blur (`~10–16 px` circle of confusion at 1080p) **only on close-ups and medium shots** (~1/3 of screen time), focused on the subject's eyes. Keep wide/establishing shots sharp.
- **Lighting & Color Contrast:** Pair warm key light with **cool / violet-blue shadows** (never muddy grey/brown). Shift lighting across story acts (e.g., bright morning setup → golden hour or dusk tension on the climax). Keep painted shop signs unlit/emissive so side lighting never turns text grey.
- **Procedural Canvas2D Textures:** Paint subtle brick, wood, stone, and roof seams onto Canvas2D textures rather than relying on flat solid-color boxes.
- **No film grain:** Keep grain off — it bloats MP4 size ~4× and turns to compression mush on TikTok/Shorts.

### Mobile-First Charts & Data Legibility
- **Arm's-length phone test:** Every chart label, number, and callout must be instantly readable on a 6-inch phone screen while scrolling — target **`32–38 px`** for primary series labels and **`24–28 px`** for delta pills/badges on `1080×1920`. Avoid `< 22 px` micro-text anywhere on screen.
- **Zero chart junk:** Drop Y-axis tick numbers (`$10.6k`, `$9.6k`) and dense horizontal grids. Keep only:
  1. One crisp dashed **baseline** (e.g. `$10K START`, `24 px`, anchored cleanly away from the curves).
  2. **Thick, high-contrast curves** (`8–10 px` stroke) with tight Y-domain scaling so divergence fills the card height instead of hugging a flat middle strip.
  3. **Simplified direct end-labels:** Just **Name + Net Delta** (e.g. `GPT  -$139`, `Peach  +$70`) — omit redundant raw balances like `$9,861` when the delta already tells the story.
- **Thought bubbles & pills:** Keep headers `>= 22–24 px`, thought-bubble quotes `>= 34 px` (max 2 short lines), and high-contrast dark espresso glass backing.
- **Digestible archetype stat cards:** When introducing an archetype/strategy, show a compact 2–3 row glass card with their exact starting rules (e.g. `BASE $150K`, `STOCK $60K/YR`, `RAISE +5%/YR` — or `HOP +20% + $40K BONUS`) using large `26–32 px` tabular numbers so viewers immediately grasp the tradeoffs without reading a spreadsheet.

### Camera & Motion Craft
- **No dead holds (≥ 4 frames):** Even during holds, add a subtle creeping push-in (`0.15–0.35%/frame`, bumping to `~0.6%/frame` on punch words).
- **One shot, one camera intent:** Pick **one** clean camera move per shot (dolly push-in, lateral follow, or wide pull-back) with heavy ease-out deceleration into rest — never push + pan + roll simultaneously. Reserve `4–5°` dutch tilts and `7-frame` decaying flip-kicks strictly for the 1–2 climax/shock beats so they land with real impact.
- **Anticipation, squash & stretch, and overshoot:** Avoid robotic linear/sine motion:
  - Give major 3D actions a **2–3 frame anticipation wind-up** (tiny crouch before jumping or celebrating).
  - Apply **volume-preserving squash & stretch** (`scaleY = s`, `scaleX = scaleZ = 1/√s`) on hops, landings, and prop drops (e.g. a box landing with a thud-squash).
  - Enter HUD cards/pills with `spring()` **overshoot (~106%)** over 18–22 frames and exit **2× faster** (8–10 frames, ease-in).
- **Staggered micro-motion & follow-through:** Stagger UI rows, pills, and chart series by **3–5 frames** instead of popping in as one rigid block. On 3D characters, add **2–4 frames of follow-through lag** on secondary parts (head bob, crown, props), **periodic eye blinks (every 1.5–3 s)**, and subtle idle breathing so characters feel alive even when standing still.
- **Three motion layers (Primary / Secondary / Ambient):** Pair the **Primary** hero action with **Secondary** micro-reactions (dust/smoke puffs on wipeouts, sparkles/bills on jackpots, shadow scaling with jumps) and quiet **Ambient** background life (drifting clouds, occasional tower window flickers) that never steals focus.
- **Mid-shot visual pattern interrupts (every 2–3 s):** Inside any shot longer than ~3 seconds, trigger at least one word-synced visual micro-beat (e.g., highlighting each stat-card item as the narrator speaks it, or a character raising a prop / tilting glasses on cue) and snap expression swaps crisply in 1–2 frames.
- **Foreground framing:** Place recognizable foreground props (lamp post edge, awning corner) in ~1/3 of shots for instant parallax depth — never closer than ~2 m to the lens where they turn into unreadable cut-off blobs.
- **Lead the audio:** Land visual reactions **0–3 frames before** the spoken word so sync feels snappy.

### Scriptwriting, Runtime & Audio-First Pacing
- **Target runtime: ~55–65 seconds (1 minute):** Aim for ~60 s for stronger monetization and viewer investment. Never rush through a dense 30 s bullet list — give each archetype and story turn room to breathe so viewers actually care who wins.
- **Clear, human pacing (~3.1–3.4 words/sec):** Keep narration crisp and conversational (no sluggish dead air, but no chipmunk speed-ups like `1.22×`). Leave tiny natural beats (~0.2–0.3 s) right after visual gags or twists so jokes can land.
- **Zero jargon or stat-class lectures:** Use 3 immediately recognizable human archetypes instead of 4+ cryptic labels (e.g., avoid opaque names like `"Serial"` or dry statistical framing like *"mean vs. median"*). Tell the math through human outcomes (*"One guy bought a yacht — the other 29 got worthless paper."*).
- **Audio-first workflow:** Write script → generate voiceover (`edge-tts` at `+4%` to `+8%`, no heavy tempo warp) → extract word timestamps (`manifest.json`) → lock camera moves, visual gags, captions, and SFX cues directly to the spoken words.
- **Tiny World 60-second beat structure:**
  1. **Paradox hook (Sentence 1, 10–16 words):** State the surprising outcome as fact, zero setup.
  2. **Meet the characters (12–18 s):** Introduce each archetype one at a time with a clear visual prop/costume and a 1-line explanation of what they actually do.
  3. **Escalation + visual gags (20–25 s):** Show the years/rounds unfolding with 2–3 funny character moments and visible state changes (aging, hopping, going broke, hitting the jackpot). Never narrate what's already obvious on screen.
  4. **Human twist / payoff (10–15 s):** Reveal the final scoreboard on one ultra-clean mobile chart, then cut cleanly on the final punchline (or a 1-rule cliffhanger).
- **Audio mix & QA:** Target `-14 LUFS`, keep SFX/music bed ~`-6 dB` under voice. Use `$0` `edge-tts` for drafts and upgrade to expressive TTS (e.g. OpenAI `gpt-4o-mini-tts` or ElevenLabs) for publishable finals. Before any final render, run a **Pre-Final QA check** (programmatic character-overlap scan + visual inspection of sampled frames across every shot for clipping, text collisions, or awkward framing).

## 7. Style Iteration Loop
Use this loop to continuously sharpen the channel's look and retention:
1. **Capture:** Render a short test clip or keyframe contact sheet (`TMPDIR=/tmp npx remotion still ...`).
2. **Critique:** Review on a phone-sized viewport — note what feels "website-y", flat, slow, or hard to read.
3. **Codify:** Add or refine concrete rules, patterns, or examples in this `STYLE_GUIDE.md`.
4. **Build:** Delegate the next upgrade per `AGENTS.md` (Codex `gpt-6.2-sol` high for 3D/visuals, DeepSeek Flash Latest for bulk plumbing) with `STYLE_GUIDE.md` as required reading.
5. **Re-render & Compare:** Render again and keep what clearly improves watchability.
