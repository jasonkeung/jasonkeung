# `@jasonkeung/design-system`

Shared theme tokens and React UI primitives built on [Vercel UI SDK](https://github.com/vercel-labs/ui) (`@ui-sdk/react`, `@ui-sdk/core`) with [shadcn/ui](https://ui.shadcn.com)'s `ui-sdk-nova` base.

## Usage

Import components from explicit subpaths:

```jsx
import { Button } from '@jasonkeung/design-system/button';
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from '@jasonkeung/design-system/dialog';
import { toast, Toaster } from '@jasonkeung/design-system/toast';
```

Theme tokens live in `src/tokens.css` and are imported once in `projects/site/web/src/index.css` directly after `@layer ui-sdk;` and `@import "tailwindcss";`.

Run `npm run lint:design-system` from the repository root. CI runs the same check for direct UI SDK React imports in projects, legacy JSX composition props and providers, broad `transition-all` utilities in shared primitives, and the UI SDK layer declaration in both web stylesheets.

## Adding Components

`components.json` is configured for `shadcn@4.24.0` (`style: "ui-sdk-nova"`, `tsx: false`, `rsc: false`, `iconLibrary: "lucide"`). Run `add` from this directory:

```sh
cd packages/design-system
npx shadcn@latest add <component>
```

New `src/*.jsx` files are automatically exported via `"./*": "./src/*.jsx"` in `package.json`. Keep internal imports relative (e.g. `./utils.js`, `./button.jsx`) so workspace consumers resolve them without extra alias configuration.

## Design Principles & Agent Skills

- **Jason Keung Design Skill:** [`.agents/skills/jason-keung-design/SKILL.md`](../../.agents/skills/jason-keung-design/SKILL.md) (brand identity, UI SDK/shadcn usage, accessibility, motion, responsive layout, React performance, plus [brand foundations](../../.agents/skills/jason-keung-design/references/brand-foundations.md))
- **UI SDK Repository**: https://github.com/vercel-labs/ui
- **Docs**: https://ui-sdk.dev/docs
- **LLM indexes**:
  - https://ui-sdk.dev/llms.txt
  - https://ui-sdk.dev/docs/react/llms.txt
  - https://ui-sdk.dev/docs/core/llms.txt
  - https://ui-sdk.dev/docs/agents/llms.txt
  - https://ui-sdk.dev/docs/guides/llms.txt
- **shadcn `ui-sdk` base guide**: https://github.com/shadcn-ui/ui/blob/main/skills/shadcn/rules/ui-sdk.md (or run `npx shadcn@latest docs <component>`)
- **Installed version-matched docs** (in `node_modules`):
  - `node_modules/@ui-sdk/react/docs/llms.txt` — React overview and component index
  - `node_modules/@ui-sdk/react/docs/components/<name>.md` — per-component API, parts, and state attributes
  - `node_modules/@ui-sdk/react/docs/core.md` and `rendering.md` — building new primitives from behaviors
  - `node_modules/@ui-sdk/react/docs/agents.md` — agent bridge and WebMCP
  - `node_modules/@ui-sdk/core/skills/ui-sdk/SKILL.md` — bundled agent skill
- **Install the UI SDK skill**:
  ```sh
  npx skills@latest add vercel-labs/ui --skill ui-sdk
  ```
