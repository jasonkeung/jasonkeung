# UsageBar

A super lightweight native macOS menu bar app (Swift / SwiftUI, macOS 14+) that displays your remaining subscription usage limits for **ChatGPT (Codex)** and **Antigravity (AGY)** at a glance.

## How it works

No credentials, cookies, or tokens are scraped or stored by UsageBar. It queries the official local CLIs you are already signed into:

- **ChatGPT (`GPT`)** — Queries the local Codex CLI via `codex app-server --stdio` JSON-RPC (`account/read` and `account/rateLimits/read`), then immediately closes the subprocess.
- **Antigravity (`AGY`)** — Queries the official non-interactive usage report via `antigravity -p /usage --output-format json` (with `AGY_CLI_DISABLE_AUTO_UPDATE=true`), which consumes zero model tokens and returns structured 5-hour and weekly quotas for Gemini and Claude/GPT model groups.

By default, UsageBar displays the tightest remaining quota percentage for each subscription right in the menu bar (`GPT 89% · AGY 91%`) alongside a crisp dual fuel-gauge icon, and refreshes automatically every 5 minutes and on wake from sleep.

## Build & Run

Requirements: macOS 14+, Swift 5.9+ (Xcode Command Line Tools), and signed-in `codex` and/or `agy` / `antigravity` CLI.

```sh
cd projects/usage-bar

# Run unit tests
python3 bundle.py --test

# Verify live local CLI fetch (ChatGPT + Antigravity)
python3 bundle.py --probe

# Build a standalone UsageBar.app bundle (no Dock icon)
python3 bundle.py

# Launch it
open .build/UsageBar.app
```

To copy straight into `/Applications/UsageBar.app`:

```sh
python3 bundle.py --install
open /Applications/UsageBar.app
```

## Optional CLI overrides

UsageBar automatically locates `codex` (in `~/.local/bin`, `/opt/homebrew/bin`, `/usr/local/bin`, nvm, or `PATH`) and `agy`/`antigravity` (including T3 Code's managed `~/.t3/tools/antigravity-acp` binary). You can override either path via environment variables:

- `CODEX_CLI_PATH=/path/to/codex`
- `ANTIGRAVITY_CLI_PATH=/path/to/agy`
