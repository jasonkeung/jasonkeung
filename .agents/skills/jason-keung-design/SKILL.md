---
name: jason-keung-design
description: Apply these guidelines automatically when designing, implementing, or reviewing Jason Keung's web UI. Covers brand identity, shadcn primitives, accessible interaction, motion, responsive layout, and React performance.
user-invocable: false
---

# Jason Keung Design

Use these rules during ordinary UI work. Start from the route, its existing patterns, and the user's task. Make routine design decisions from the brief and local conventions. Apply the guidelines to the surface in scope.

## Visual direction and brand

- Build the hierarchy around what people came to do. Lead with real content, a useful example, or the primary action. Give a public-facing page one memorable focal point drawn from its subject. Keep repeated workflows quiet and easy to scan.
- Draw layout and imagery from the subject. For a substantial new surface, decide which content should dominate, where an eye should land next, and how that order carries to mobile. Use the established brand where the brief leaves visual choices open. Check whether the design would still make sense if the product name were hidden.
- Use the warm paper and near-black ink surfaces from the theme. Use moss, clay, sky, blossom, gold, and berry for small accents or semantic states. Reserve glow and gradients for a featured image or illustration frame. Pair status colors with text or an icon that communicates the same meaning.
- Set brand headings in uppercase Barlow Condensed with tighter tracking at larger sizes. Use Karla for readable body copy and DM Mono for meaningful metadata or technical labels. Keep explanatory copy comfortably narrow. Use capitalization and display type according to hierarchy.
- Balance short multiline headings where it improves the line breaks. Use tabular figures for columns of comparable numbers. Keep units attached to their values when line breaks would be confusing.
- Use the 4 px spacing scale, generous space on editorial pages, and tighter grouping for working interfaces. Align related content. Use borders, cards, dividers, and numbering when they convey grouping, interaction, or sequence. Leave out decorative eyebrows, filler badges, and generic card grids.
- Write specific labels and actions in plain language. Use first person when Jason is speaking on the portfolio and direct address for product instructions. Choose Lucide for interface icons. Use the farm-inspired artwork where it supports the content.
- Treat standard interface icons (stop, close, resolve, mute, send, call, loading spinners) as self-explanatory—omit redundant visible text labels when the icon communicates the action on its own, and provide an accessible name (`aria-label`) and tooltip (`title`) instead.
- Name the action and its object when a generic verb would leave the result unclear. Write error messages around the next action the person can take. Use sample content that belongs to the product, and remove copy that repeats what the interface already shows.

## Components and themes

- Use Vercel UI SDK behavior parts for new design-system controls. Reuse the visual recipes in [`packages/design-system/src/`](../../../packages/design-system/src/) with Tailwind utilities and semantic tokens. Use the [Design Field Guide](../../../projects/site/web/src/design/sections/ComponentGallery.jsx) as examples of layering SDK behavior onto shadcn styling. Use native HTML for landmarks, content, and ordinary links.
- Read the UI SDK skill shipped at `node_modules/@ui-sdk/core/skills/ui-sdk/SKILL.md` and the installed React docs index at `node_modules/@ui-sdk/react/docs/llms.txt`. Import from the `@jasonkeung/design-system/*` entry and style its documented state attributes.
- Keep agent-visible controls labeled and connected through the SDK's component callbacks. Scope WebMCP registration to the gallery, redact fields that could contain personal data, and require a person for consequential actions.
- Follow the route's theme. On branded surfaces, use semantic roles such as `bg-background`, `text-foreground`, and `ring-ring`. Read the [theme tokens](../../../packages/design-system/src/tokens.css) when working on `.jk-design`. Preserve theme context for portaled content and check the supported Light, Dark, and Jaycee themes where applicable.
- Keep the variants of a control consistent in shape, spacing, and behavior. Use an appropriately scoped `color-scheme` so native controls fit the theme, and give browser chrome the matching theme color on routes that manage it.

## Accessibility, forms, and layout

- Use links for navigation and buttons for actions. Organize pages with landmarks, logical headings, and a way to skip repeated navigation. Give icon-only controls an accessible name. Use meaningful image alternatives and hide decorative icons from assistive technology.
- Keep keyboard focus visible and clear of sticky UI. Use shared dialogs, menus, and tabs for their keyboard behavior. Verify dismissal and focus restoration for overlays. Check WCAG AA contrast in each theme and interaction state, including muted text, focus indicators, and control boundaries.
- Place in-page anchors below sticky headers with scroll margins. Keep compound controls visually focused while any part has focus. Provide captions, transcripts, or descriptions for meaningful media as appropriate, and make playback controls keyboard usable.
- Give inputs persistent labels, appropriate types, and meaningful autocomplete values. Allow paste. Associate errors and hints with their fields, explain how to recover, and focus the first invalid field when appropriate. Announce meaningful asynchronous changes without moving focus unnecessarily. Show pending feedback and prevent duplicate submissions. Provide confirmation or undo for significant destructive actions.
- Give form fields stable names and use input modes that suit the expected data. Let a checkbox or radio label activate its control. Keep the submit action reachable so users can learn how to fix invalid entries. Use autofocus sparingly, especially on mobile. Guard against leaving a form with significant unsaved changes when recovery would be difficult.
- Use Grid or Flexbox for responsive layout. Keep browser zoom enabled, allow content to wrap, and aim for 44 px touch targets on primary controls. Use dynamic viewport units and safe-area insets where bottom-pinned controls need them. Test that the on-screen keyboard leaves the active field and its action reachable.
- Design loading, empty, error, and success states where they apply. Use realistic content and check long names, unbroken strings, large values, and single-item lists. Store shareable navigation state in the URL when it should survive refresh or Back. Format dates, numbers, and currencies with `Intl`.
- Give flexible text columns room to shrink with `min-w-0` where needed. Preserve access to important labels or values even when a summary is truncated. Test zero, one, and many results, long translated strings, and slow or failed data requests when those cases affect the surface.
- Keep touch and mouse behavior usable on hybrid devices. Use comfortable control text on mobile to avoid unwanted input zoom, and check scroll containment in overlays. Scope gesture and selection rules to the control that needs them so page scrolling, text selection, and browser navigation still work.

## Motion and feedback

- Use motion to explain a change, connect an overlay to its trigger, or acknowledge input. Keep shortcuts and frequent interactions immediate. For ordinary feedback, use existing timing tokens around 120–200 ms. Give larger transitions extra time only when the travel warrants it.
- Use a quick ease-out for an entrance and ease-in-out for movement between visible positions. Anchor popovers to the trigger and keep dialogs centered. Provide clear press feedback and apply hover-only effects only where the device supports hover.
- Use a small scale change for press feedback when it suits the control. Start a scaled entrance close to its final size. A tooltip can wait briefly on first hover and open immediately as the pointer moves across neighboring controls.
- Prefer CSS transitions for reversible state changes. Name the properties being animated and favor transforms and opacity for movement. Let gestures track the pointer directly and interrupt settling motion. Provide keyboard and click or tap alternatives to dragging.
- Have related parts move together by default. Choose one lead element, keep supporting motion smaller, and stagger only where the order communicates something. Keep exits shorter and simpler than entrances. Match forward and backward transitions to the direction of navigation.
- For a draggable surface, track input directly during the gesture and settle after release. Use release velocity to preserve momentum when it matters. Allow the person to reverse the motion before it finishes. Keep changes on the small set of elements that move and avoid per-frame style updates on their ancestors.
- Prefer a short, coordinated transition over separate entrances for each section. If a layout change requires measurement, group DOM reads before writes and check the result on a modest device. Investigate expensive filters, shadows, paints, and layout work when motion drops frames.
- Honor `prefers-reduced-motion` by removing nonessential motion and adapting transitions that communicate state. Keep feedback understandable in the reduced version.
- Keep optional ambient motion quiet. Stop decorative loops in reduced-motion mode and give people a way to pause ongoing autoplay alongside other content. Offer a still alternative where animated media is optional.

## React and browser performance

- Start independent requests together and reuse the app's existing data-fetching and caching patterns. Preserve the user's ability to interact while secondary content loads.
- Start work once its dependencies are available. Await results where the UI actually needs them, and avoid waiting for requests for branches the current view will never render. Put loading boundaries around parts that can arrive independently.
- Import components directly. Lazy-load heavy routes or optional features with the app's Vite and React patterns. Reserve image space with dimensions or aspect ratio, lazy-load offscreen media, and prioritize the image that matters to the first view.
- Keep optional libraries and third-party scripts off the critical path. Consider preloading a heavy view when focus or hover indicates likely navigation. Preload fonts only when they are needed immediately and keep text visible while they load.
- Keep state close to its consumers. Derive display values during render and put user-triggered logic in event handlers. Use effects to synchronize with external systems and clean up subscriptions. Keep high-frequency pointer updates off the React render path.
- Keep component types stable across renders. Use functional updates when the next state depends on the previous state, and use lazy initialization for expensive initial values. Subscribe to the smallest state a component needs. Store transient values in refs when changing them does not need to update the screen.
- Keep typing and other urgent interactions responsive. Profile before adding memoization or virtualization. Use deferred updates for costly secondary views when needed.
- Avoid measuring layout during render. Share global listeners when multiple components need the same events, and use passive listeners for scroll or touch observers that never cancel the event. Keep persisted UI data small and use a versioned format when its schema can change.
- For large collections, consider pagination, `content-visibility`, or virtualization based on the actual rendering cost. Preserve keyboard and assistive-technology access when only part of a list is rendered. Apply server and hydration rules only on surfaces that render on the server.

## Check the changed surface

Check narrow and wide layouts with realistic data. Exercise the relevant keyboard and touch interactions, themes, and reduced-motion mode. Inspect the rendered UI when possible and run the relevant frontend checks for changed behavior.

## Upstream & local references

- [Brand & visual foundations](references/brand-foundations.md)
- [Design tokens (`tokens.css`)](../../../packages/design-system/src/tokens.css)
- [`@jasonkeung/design-system` README](../../../packages/design-system/README.md)
- [Emil Kowalski’s Skills for Designers and Engineers](https://github.com/emilkowalski/skills)
- [Vercel Web Design Guidelines skill](https://github.com/vercel-labs/agent-skills/tree/main/skills/web-design-guidelines) and its [Web Interface Guidelines](https://github.com/vercel-labs/web-interface-guidelines)
- [Vercel React Best Practices](https://github.com/vercel-labs/agent-skills/tree/main/skills/react-best-practices)
- [Anthropic Frontend Design](https://github.com/anthropics/skills/tree/main/skills/frontend-design)
- [Vercel UI SDK for React](https://ui-sdk.dev/docs/react)
