---
name: jason-keung-design
description: Apply these guidelines automatically when designing, implementing, or reviewing Jason Keung's web UI. Covers brand identity, copy minimalism, layout discipline, shadcn primitives, accessible interaction, motion, responsive layout, and React performance.
user-invocable: false
---

# Jason Keung Design

Use these rules during ordinary UI work. Start from the route, its existing patterns, and the user's task. Make routine design decisions from the brief and local conventions. Apply the guidelines to the surface in scope, and apply shared improvements across all sibling pages.

## Text and copy

- Delete all text the user can act without. Don't over-explain, especially with sublabels.
- Use words customers understand, with one term per concept on every surface. Never leak codebase details or technical jargon into the UI.
- Write plain, literal copy. No slogans, cute headings, or "X, not Y" phrasing. Use first person when Jason is speaking on the portfolio and direct address for product instructions.
- Put helpful secondary explanations in tooltips, not directly on the page as sublabels or walls of text.
- Show each fact once per page.
- HTML inputs only need 1 persistent label. Don't add a sublabel except when displaying an error, and write error messages around the next action the person can take.
- Buttons name the exact action (`Create puzzle`, not `Submit`). Treat standard interface icons (stop, close, resolve, mute, send, call, loading spinners) as self-explanatory—omit redundant visible text labels when the icon communicates the action on its own, and provide an accessible name (`aria-label`) and tooltip (`title`) instead.
- No eyebrow labels or zero-padded numbering (`01`, `02`).
- Never join words with separator characters (`word · word`, `a | b`). Use a layout that fits the content.
- Use realistic sample content that belongs to the product.

## Visual direction, brand, and less UI

- Be as minimal as reasonably possible. Keep pages simple but not bland, with one strong visual anchor drawn from the subject and one dominant element per view. Keep repeated workflows quiet and easy to scan.
- Delete low-value data—unnecessary counts or timestamps, KPI tiles, and share bars—unless the user can act on them.
- Use the warm paper and near-black ink surfaces from the theme. Use color only for meaning (moss, clay, sky, blossom, gold, and berry for deliberate accents or semantic states), and pair status colors with text or an icon that communicates the same meaning.
- Use the fewest borders possible, and never nest them. Never use a colored left border as an accent.
- Use a badge only for an exception the user must notice, never for the default case or plain metadata.
- No glows, gradients, pulsing dots, or decorative icons.
- Choose Lucide for interface icons, and never use `Sparkles` (`IconSparkles`). Pick an icon that matches the meaning. Show logos instead of words whenever possible for brands, dependencies, and integrations. Use farm-inspired artwork where it supports the content.
- Hide a section that doesn't apply. Show an empty state with a CTA only when the user can add the missing data.
- Set brand headings in uppercase Barlow Condensed with tighter tracking at larger sizes, and use Karla for body copy. Use DM Mono only for literal machine text (code, commands, IDs) and the existing button and badge themes; dropdown and menu options use the body font.
- Balance short multiline headings where it improves line breaks. Use tabular figures for columns of comparable numbers. Keep units attached to their values when line breaks would be confusing.
- Draw charts with straight lines and square marks, and always show isolated points.

## Layout and spacing

- Use the 4 px spacing scale and apply the proximity principle everywhere: related items sit close together, with larger gaps between groups for clear visual breaks.
- Put each control next to the thing it changes.
- Keep the main content above the fold on a 14-inch laptop, and check narrow widths.
- Use the shared page container. Inside it, use the available width before wrapping or truncating, and don't add extra max-widths to text.
- Align items exactly, and give sibling controls the same size.
- Prevent layout shift: reserve space for loading, hover, and selected states, and never change font weight on selection.
- Use Grid or Flexbox for responsive layout. Keep browser zoom enabled, allow content to wrap, give flexible text columns `min-w-0`, and aim for 44 px touch targets on primary controls. Use dynamic viewport units and safe-area insets where bottom-pinned controls need them, and verify the on-screen keyboard leaves the active field and its action reachable.

## Behavior, components, and themes

- Reuse the existing component, and apply each change to all sibling pages. Use Vercel UI SDK behavior parts for new design-system controls and reuse visual recipes in [`packages/design-system/src/`](../../../packages/design-system/src/) with Tailwind utilities and semantic tokens. Use the [Design Field Guide](../../../projects/site/web/src/design/sections/ComponentGallery.jsx) for layering SDK behavior onto shadcn styling, and use native HTML for landmarks, content, and ordinary links.
- Read the UI SDK skill shipped at `node_modules/@ui-sdk/core/skills/ui-sdk/SKILL.md` and the installed React docs index at `node_modules/@ui-sdk/react/docs/llms.txt`. Import from the `@jasonkeung/design-system/*` entry and style its documented state attributes.
- Keep agent-visible controls labeled and connected through the SDK's component callbacks. Scope WebMCP registration to the gallery, redact fields that could contain personal data, and require a person for consequential actions.
- Follow the route's theme using semantic roles (`bg-background`, `text-foreground`, `ring-ring`) and [theme tokens](../../../packages/design-system/src/tokens.css) on `.jk-design`. Preserve theme context for portaled content and check Light, Dark, and Jaycee themes where applicable. Use an appropriately scoped `color-scheme` and matching browser chrome theme color.
- Use one filled primary button per view.
- Make the full row clickable, with a cue visible before hover.
- Show a summary first, and cap long lists with "Show more".
- Use one skeleton that matches the final layout. Never chain skeletons or flash an empty state while loading.
- Never nest modals; find or propose a different mechanism (such as inline confirmation, a step change, or a dedicated route).
- Keep tabs and filters in the URL so views are shareable and survive refresh or Back.

## Accessibility and forms

- Use links for navigation and buttons for actions. Organize pages with landmarks, logical headings, and a way to skip repeated navigation. Give icon-only controls an accessible name. Use meaningful image alternatives and hide decorative visuals from assistive technology.
- Keep keyboard focus visible and clear of sticky UI. Use shared dialogs, menus, and tabs for their keyboard behavior. Verify dismissal and focus restoration for overlays. Check WCAG AA contrast in each theme and interaction state, including muted text, focus indicators, and control boundaries.
- Place in-page anchors below sticky headers with scroll margins. Keep compound controls visually focused while any part has focus. Provide captions, transcripts, or descriptions for meaningful media and make playback controls keyboard usable.
- Give inputs appropriate types, stable names, input modes, and autocomplete values. Allow paste. Associate errors with their fields, focus the first invalid field when appropriate, announce meaningful asynchronous changes without moving focus unnecessarily, show pending feedback, prevent duplicate submissions, and provide confirmation or undo for significant destructive actions.
- Let a checkbox or radio label activate its control. Keep the submit action reachable so users can fix invalid entries. Use autofocus sparingly, especially on mobile. Guard against leaving a form with significant unsaved changes when recovery would be difficult.
- Design loading, empty, error, and success states where they apply. Format dates, numbers, and currencies with `Intl`. Check zero, one, and many results, long unbroken strings, and slow or failed requests.
- Keep touch and mouse behavior usable on hybrid devices. Use comfortable control text on mobile to avoid unwanted input zoom, check scroll containment in overlays, and scope gesture/selection rules so page scrolling, text selection, and browser navigation still work.

## Motion and feedback

- Use motion to explain a change, connect an overlay to its trigger, or acknowledge input. Keep shortcuts and frequent interactions immediate. For ordinary feedback, use existing timing tokens around 120–200 ms, giving larger transitions extra time only when travel warrants it.
- Use a quick ease-out for an entrance and ease-in-out for movement between visible positions. Anchor popovers to the trigger and keep dialogs centered. Provide clear press feedback (a small scale change when it suits the control) and apply hover-only effects only where the device supports hover.
- Start a scaled entrance close to its final size. A tooltip can wait briefly on first hover and open immediately as the pointer moves across neighboring controls.
- Prefer CSS transitions for reversible state changes, naming the animated properties and favoring transforms and opacity. Let gestures track the pointer directly, interrupt settling motion, and provide keyboard and click/tap alternatives to dragging.
- Have related parts move together by default, keeping exits shorter and simpler than entrances and matching forward/backward transitions to navigation direction. For draggable surfaces, track input directly, settle with release velocity when it matters, allow reversal before settling, and avoid per-frame ancestor style updates.
- Group DOM reads before writes when layout measurement is required, and check performance on a modest device.
- Honor `prefers-reduced-motion` by removing nonessential motion and adapting transitions that communicate state. Keep optional ambient motion quiet, stop decorative loops in reduced-motion mode, and let people pause ongoing autoplay.

## React and browser performance

- Start independent requests together and reuse existing data-fetching and caching patterns. Put loading boundaries around parts that can arrive independently so secondary content does not block interaction.
- Start work once its dependencies are available, await results where the UI actually needs them, and avoid waiting on branches the current view will never render.
- Import components directly and lazy-load heavy routes or optional features. Reserve image space with dimensions or aspect ratio, lazy-load offscreen media, and prioritize the image that matters to the first view.
- Keep optional libraries and third-party scripts off the critical path. Preload heavy views on focus/hover when navigation is likely, and preload fonts only when needed immediately while keeping text visible during load.
- Keep state close to its consumers. Derive display values during render and put user-triggered logic in event handlers. Use effects to synchronize with external systems and clean up subscriptions. Keep high-frequency pointer updates off the React render path.
- Keep component types stable across renders, use functional state updates and lazy initialization where appropriate, subscribe to the smallest state needed, and store non-rendering transient values in refs.
- Profile before adding memoization or virtualization; use deferred updates for costly secondary views when needed. Avoid measuring layout during render, share global listeners, use passive scroll/touch listeners, and keep persisted UI data small and versioned.
- For large collections, consider pagination, `content-visibility`, or virtualization based on actual cost while preserving keyboard and assistive-technology access.

## Check the changed surface

Check 14-inch laptop (above the fold) and narrow layouts with realistic data. Exercise keyboard and touch interactions, Light/Dark/Jaycee themes, reduced-motion mode, and zero layout shift across loading/hover/selected states. Inspect the rendered UI when possible and run the relevant frontend checks for changed behavior.

## Upstream & local references

- [Brand & visual foundations](references/brand-foundations.md)
- [Design tokens (`tokens.css`)](../../../packages/design-system/src/tokens.css)
- [`@jasonkeung/design-system` README](../../../packages/design-system/README.md)
- [Emil Kowalski’s Skills for Designers and Engineers](https://github.com/emilkowalski/skills)
- [Vercel Web Design Guidelines skill](https://github.com/vercel-labs/agent-skills/tree/main/skills/web-design-guidelines) and its [Web Interface Guidelines](https://github.com/vercel-labs/web-interface-guidelines)
- [Vercel React Best Practices](https://github.com/vercel-labs/agent-skills/tree/main/skills/react-best-practices)
- [Anthropic Frontend Design](https://github.com/anthropics/skills/tree/main/skills/frontend-design)
- [Vercel UI SDK for React](https://ui-sdk.dev/docs/react)
