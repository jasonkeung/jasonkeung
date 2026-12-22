# Jason Keung — Brand & Visual Foundations

Distilled from the original creative brief and mood references (Stardew Valley dusk/farmhouse palette + pixel-art wanderer mood). The UI stays neutral and composed rather than going full pixel-art, with small colorful "windows" into that warm game-world feeling.

## Content & Voice
- **Voice:** Plain, literal, and concise. Short sentences. No slogans, cute headings, corporate throat-clearing, or "X, not Y" phrasing.
- **Casing & labels:** Brand display headlines are uppercase (**Barlow Condensed**). No eyebrow labels, zero-padded numbering (`01`, `02`), or separator characters (`·`, `|`) joining words.
- **Directness:** Use first person (`"I"`) on portfolio copy and direct address (`"you"`) for product actions and instructions. Use customer language with one consistent term per concept; never leak codebase details or technical jargon.
- **No emoji in UI chrome:** Personality comes through color, typography, and illustration windows—not emoji or novelty type.

## Visual Foundations
- **90% warm-neutral canvas:** `--ink-950` (`#02020A`) and `--paper-50` (`#F9F4EC`) carry ~90% of any screen. Use color only for meaning: farm-inspired accents (`moss`, `clay`, `sky`, `blossom`, `gold`, `berry`) appear in deliberate small touches for active states, exception badges, focus rings, or semantic status.
- **Typography trio:**
  - **Barlow Condensed:** Uppercase display headlines with negative tracking tightening as size grows (`-0.01em` small → `-0.03em` XL).
  - **Karla:** Body copy, dropdown/menu options, and UI text with relaxed line-height (`1.5–1.7`). Inside the shared page container, use available width without adding extra max-widths to text.
  - **DM Mono:** Strictly for literal machine text (code, commands, IDs) and the existing button and badge themes—never for general metadata, timestamps, or dropdown/menu options.
- **Flat neutral surfaces:** No glows, gradients, pulsing dots, or decorative icons anywhere on the UI.
- **Borders & cards:** Use the fewest borders possible and never nest them. Hairline `1px` neutral borders (`--border-subtle` / `--border-default`); strong `1.5px` border colored with `--focus-ring` for focus/active states. Never use colored left-border accent stripes.
- **Radii & shadows:** Composed radii (`8px` default UI, `14–20px` feature cards/frames—never toy-like bubbles on structural chrome) and warm ink-tinted low shadows (`rgba(2, 2, 10, ...)`).
- **Hover, press & motion:**
  - Hover only on `@media (hover: hover)`: darken accent one step (`--accent-primary-hover`), underline links; no opacity-fade hovers on solid buttons, and never change font weight on hover or selection.
  - Press state: subtle scale-down (`0.98`) on buttons where appropriate.
  - Quick understated transitions (`120–200ms`, `--ease-standard`); reserve `--ease-bounce` for rare playful moments, never core navigation. Always honor `prefers-reduced-motion`.
- **Icons & charts:** **Lucide** single-weight stroke icons across all product UI (never `Sparkles` / `IconSparkles`); show real brand logos for integrations and dependencies whenever possible. Draw charts with straight lines and square marks, always showing isolated points.
