# Jason Keung — Brand & Visual Foundations

Distilled from the original creative brief and mood references (Stardew Valley dusk/farmhouse palette + pixel-art wanderer mood). The UI stays neutral and composed rather than going full pixel-art, with small colorful "windows" into that warm game-world feeling.

## Content & Voice
- **Voice:** First-person, confident, low-key playful. Short sentences. No corporate throat-clearing.
- **Casing:** Display headlines are uppercase (**Barlow Condensed**). Body copy (**Karla**) and mono metadata (**DM Mono**) follow hierarchy (mono labels can be uppercase with slight positive tracking).
- **Directness:** Use first person (`"I"`) on portfolio copy and direct address (`"you"`) for product actions and instructions.
- **No emoji in UI chrome:** Personality comes through color, typography, and illustration windows—not emoji or novelty type.

## Visual Foundations
- **90% warm-neutral canvas:** `--ink-950` (`#02020A`) and `--paper-50` (`#F9F4EC`) carry ~90% of any screen. Farm-inspired accents (`moss`, `clay`, `sky`, `blossom`, `gold`, `berry`) appear in deliberate small touches: active states, badges, focus rings, semantic status, or a featured frame's soft accent glow.
- **Typography trio:**
  - **Barlow Condensed:** Uppercase headlines with negative tracking tightening as size grows (`-0.01em` small → `-0.03em` XL).
  - **Karla:** Readable body copy with relaxed line-height (`1.5–1.7`), calm foil to Barlow Condensed.
  - **DM Mono:** Metadata, timestamps, IDs, and technical labels (`--tracking-label: 0.06em`).
- **Flat neutral backgrounds:** No gradients behind body text or full-bleed canvases; reserve `--glow-accent` for featured imagery or illustration frames.
- **Borders & cards:** Hairline `1px` neutral borders (`--border-subtle` / `--border-default`); strong `1.5px` border colored with `--focus-ring` for focus/active states. Cards use crisp surface + hairline border + `--shadow-sm` + `--radius-lg` (no colored left-border accent stripes).
- **Radii & shadows:** Composed radii (`8px` default UI, `14–20px` feature cards/frames—never toy-like bubbles on structural chrome) and warm ink-tinted low shadows (`rgba(2, 2, 10, ...)`).
- **Hover, press & motion:**
  - Hover only on `@media (hover: hover)`: darken accent one step (`--accent-primary-hover`), underline links; no opacity-fade hovers on solid buttons.
  - Press state: subtle scale-down (`0.98`) on buttons where appropriate.
  - Quick understated transitions (`120–200ms`, `--ease-standard`); reserve `--ease-bounce` for rare playful moments, never core navigation. Always honor `prefers-reduced-motion`.
- **Icons:** **Lucide** single-weight stroke icons across all product UI.
