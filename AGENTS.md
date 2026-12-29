# Repository Agent Guide

## Pull requests

Unless the user asks otherwise, open a PR for completed changes, monitor CI and reviews, and merge into `main` once required checks and approvals pass. Fix failures and address feedback without bypassing branch protections.

## Deployment & VPS services

For Coolify access, first check the Boat login shell environment for `JASONKEUNG_ADMIN_URL` and `JASONKEUNG_ADMIN_TOKEN` before asking for credentials. If the current shell lacks them, check a login shell with `bash -lc 'test -n "$JASONKEUNG_ADMIN_URL" && test -n "$JASONKEUNG_ADMIN_TOKEN"'`. Use the URL as the Coolify base URL and the token for Bearer authentication. Never print, log, or commit secret values.

All services running on `jason-vps` must be added to and managed through **Coolify** (auto-deploying from `main` with appropriate watch paths and Dockerfile build pack) — never left as standalone manual Docker Compose stacks or ad-hoc systemd units. See [docs/deployment.md](docs/deployment.md).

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

## Engineering Skills

- [jason-keung-design](.agents/skills/jason-keung-design/SKILL.md) applies when designing, implementing, or reviewing shared UI.
- [no-comments](.agents/skills/no-comments/SKILL.md) audits a scoped diff for redundant comments, unsafe suppressions, and constraints the code could enforce.
- [correct](.agents/skills/correct/SKILL.md) addresses recurring mistakes with architecture, types, actionable lint checks, or behavioral tests.
- [test-hygiene](.agents/skills/test-hygiene/SKILL.md) applies when writing, reviewing, pruning, or speeding up tests.
- [blast-radius](.agents/skills/blast-radius/SKILL.md) traces what a change could break across boundaries and tests the claim its safety depends on.
- [typescript-best-practices](.agents/skills/typescript-best-practices/SKILL.md) applies whenever you read or edit `.ts` or `.tsx` files.
- [boat-t3](.agents/skills/boat-t3/SKILL.md) creates, resumes, connects, stops, and troubleshoots Boat sandboxes for T3 Code.
