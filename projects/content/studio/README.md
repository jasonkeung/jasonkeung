# Tiny World · Studio

Standalone Remotion + Three.js studio for the Tiny World vertical (`1080×1920`,
30 fps) series. Self-contained — its own `package.json` and lockfile; it does
not touch the repo root dependencies.

## Commands

```bash
npm install
npm run studio     # Remotion Studio (live preview, scrubbing)
npm run render     # out/coffee-street.mp4  (600 frames / 20 s)
npm run still      # out/preview.png        (PNG at frame 0)
npm run typecheck  # tsc --noEmit
```

Render a single frame at an arbitrary time:

```bash
npx remotion still src/index.ts CoffeeStreet out/frame-120.png --frame=120
```

## This machine (headless Linux, no GPU)

`/dev/dri` is absent, so there is no hardware GL. `remotion.config.ts` therefore
pins:

- `Config.setBrowserExecutable('/usr/bin/google-chrome')` — Chrome 151 stable is
  already installed, so Remotion never downloads its own Headless Shell.
- `Config.setChromiumOpenGlRenderer('swangle')` — ANGLE on SwiftShader. Both
  `swangle` and `angle` produced byte-identical output here (ANGLE falls back to
  SwiftShader without a DRI device), but `swangle` states the intent explicitly
  and is the safer default on GPU-less hosts.

## Layout

- `src/index.ts` — `registerRoot`
- `src/Root.tsx` — `CoffeeStreet` composition (1080×1920, 30 fps, 600 frames)
- `src/CoffeeStreetVideo.tsx` — `<ThreeCanvas>` scene (currently a WebGL smoke
  test: lit spinning box on a ground plane)
- `remotion.config.ts` — browser, renderer, output config
- `out/` — render output (gitignored)
