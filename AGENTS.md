# Repository Agent Guide

## Design System & UI SDK

All shared UI controls live in `@jasonkeung/design-system` (`packages/design-system`), built on shadcn's `ui-sdk` base (`ui-sdk-nova`, `@ui-sdk/react`, and `@ui-sdk/core`). Import controls from `@jasonkeung/design-system/*` rather than importing `@ui-sdk/react/*` primitives directly in app code (see `packages/design-system/README.md`).

For visual brand principles (warm ink-on-paper surfaces, `--surface-strong` primary contrast, Barlow Condensed / Karla / DM Mono typography trio, and Light / Dark / Jaycee themes), follow `.agents/skills/jason-keung-design/SKILL.md` and `packages/design-system/src/tokens.css`.

Before using or extending UI SDK primitives:

1. Follow the `ui-sdk` skill if installed, or read the bundled skill at `node_modules/@ui-sdk/core/skills/ui-sdk/SKILL.md` (installable globally via `npx skills@latest add vercel-labs/ui --skill ui-sdk`).
2. Read the installed, version-matched React docs at `node_modules/@ui-sdk/react/docs/llms.txt` and the per-component page at `node_modules/@ui-sdk/react/docs/components/<name>.md` before using an unfamiliar prop. Do not read `node_modules/@ui-sdk/*/dist`.
3. To build a new custom primitive from behaviors, search `node_modules/@ui-sdk/react/docs/core.md` by heading and read `node_modules/@ui-sdk/react/docs/rendering.md` next to it. For agent bridge / WebMCP integration, read `node_modules/@ui-sdk/react/docs/agents.md`.
4. Online references:
   - Repository: https://github.com/vercel-labs/ui
   - Docs & LLM index: https://ui-sdk.dev/docs and https://ui-sdk.dev/llms.txt
   - shadcn `ui-sdk` base rules: https://github.com/shadcn-ui/ui/blob/main/skills/shadcn/rules/ui-sdk.md (or run `npx shadcn@latest docs <component>` inside `packages/design-system`)

### Key Invariants

- Keep `@layer ui-sdk;` as line 1 of `projects/site/web/src/index.css` (above `@import "tailwindcss";`).
- Add new shadcn components from `packages/design-system` (`npx shadcn@latest add <component>`). The wildcard `"./*": "./src/*.jsx"` export exposes new subpaths automatically.
- Use `render` for composition (no `asChild`, no `nativeButton`), no `TooltipProvider`/`DirectionProvider`, and no manual `z-index` hacks on top-layer popups/dialogs.
