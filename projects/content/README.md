# Tiny World · Coffee Street

A small, self-contained simulation: three coffee shops compete for 90–140 daily
customers on a single street for seven days. Each shop sets a price ($3–10) and
prepares a number of cups (0–150). Customers prefer the best value for their
budget, spill over to the next shop when their first choice sells out, and walk
away when nothing is affordable or in stock. The question the UI asks: *can the
busiest coffee shop lose money?*

Everything runs in the browser with no dependencies; the simulation, UI, and
replay tooling are plain ES modules.

## Run locally

```bash
node projects/content/serve.mjs
```

Then open <http://localhost:4173/>. The port defaults to `4173` and can be
changed with a CLI argument or the `PORT` environment variable:

```bash
node projects/content/serve.mjs 5000
PORT=5000 node projects/content/serve.mjs
```

The server is a zero-dependency static file server for `.html`, `.css`, `.mjs`,
`.js`, `.json`, and `.svg`, with directory-traversal protection.

## Export to MP4 video

`render.mjs` renders the animation headlessly in Chrome, drives one frame at a
time, and pipes the frames into ffmpeg — a 1080×1920 H.264 MP4 with no npm
dependencies.

```bash
node projects/content/render.mjs
```

That writes `projects/content/coffee-street.mp4` (1080×1920, 30 fps, H.264
yuv420p with `+faststart`). Requirements: `google-chrome` and `ffmpeg` must be
installed (override with `CHROME_PATH` / `FFMPEG_PATH`).

| Flag | Meaning |
| --- | --- |
| `--out <path>` | Output MP4. Default `projects/content/coffee-street.mp4`; relative paths resolve against the current directory. |
| `--fps <n>` | Integer 1–60, default `30`. |
| `--seed <n>` | Seed for the built-in demo strategies, default `42`. |
| `--trace <path>` | Render a generated/exported trace instead of the built-in demo. |
| `--storyboard <path>` | Load a storyboard JSON. |
| `--audio <path>` | Mux in an `.mp3`/`.wav`/`.m4a` bed (encoded as AAC 192k, trimmed to the video). |
| `--max-seconds <n>` | Stop early — handy for quick smoke tests. |
| `--help` | Print usage. |

```bash
# Quick 2-second smoke test
node projects/content/render.mjs --max-seconds 2 --out /tmp/smoke.mp4

# A generated LLM run with music, 60 fps
node projects/content/render.mjs --trace trace.json --audio bed.mp3 --fps 60
```

Progress is logged every 30 frames; the final line reports resolution, fps,
frame count, and file size. Rendering is deterministic: every frame comes from
`window.__tinyWorld.renderAt(ms)`, so the same seed/trace always produces the
same video.

## Run tests

```bash
node --test projects/content/simulation.test.mjs
```

The suite covers determinism, input validation, per-day accounting invariants
(cups, revenue, cost, cash, sale counts), and sell-out/divert/walk behavior.

## Generate an LLM replay trace

The generator asks three models (one per shop) for a daily decision over seven
days, then writes the resulting world as JSON:

```bash
OPENROUTER_API_KEY=... node projects/content/generate.mjs trace.json \
  <model1> <model2> <model3>
```

- `TINY_WORLD_SEED` optionally sets the seed (default `42`).
- The output file is created exclusively — it will not overwrite an existing
  file.
- The script prints `Simulated day N/7` as it goes.

Import the result in the UI with **Import trace** (the file input accepts
`.json`/`application/json`). Use **Export trace** to save the current run in the
same format.

## Trace JSON schema

The exported/imported document is the full world state:

```jsonc
{
  "version": 1,              // schema version
  "seed": 42,                // integer seed used for the customer crowd
  "agents": ["...", "...", "..."], // one label per shop
  "cash": [9474, 8492, 8138],      // final cash per shop
  "events": [
    {
      "type": "open",        // start of a day
      "day": 1,
      "decisions": [{ "price": 4, "cups": 90 }, ...], // one per shop
      "visitors": 103
    },
    {
      "type": "sale",        // one customer bought a cup
      "day": 1,
      "customer": 0,         // customer index within the day
      "shop": 0,             // shop index (0-based, matches `decisions`)
      "price": 4,
      "diverted": false      // true when the customer's top choice was sold out
    },
    { "type": "walk", "day": 1, "customer": 5 }, // no affordable in-stock shop
    {
      "type": "close",       // end of a day
      "day": 1,
      "results": [           // one entry per shop
        { "sold": 90, "leftover": 0, "revenue": 360, "cost": 410, "cash": 9950 },
        ...
      ]
    }
  ]
}
```

`events` are ordered chronologically. Every day has exactly one `open` and one
`close`; `sale` and `walk` events sit between them. Per shop and day:
`sold + leftover === cups`, `revenue === sold * price`, and
`cost === cups * 2 + 230` (a $2 cup cost plus $230 daily rent). Cash starts at
$10,000 per shop.

## Format 5 production

For an original 60-second vector explainer in landscape or portrait, start with the [Format 5 authoring and QA instructions](FORMATS.md#format-5-kurzgesagt-style-measured-flat-vector-explainers-169--916). The [Kurzgesagt style skill](../../.agents/skills/kurzgesagt-style-explainer/SKILL.md) supplies the measured reference profile.
