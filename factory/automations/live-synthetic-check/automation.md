---
displayName: Live Production Synthetic WebMCP Check
stage: verify
triggers:
  - provider: schedule
    event: cron_fired
    schedule:
      name: live-synthetic-check
      cron: "0 */6 * * *"
---
Run a read-only live production health and WebMCP synthetic check for `jasonkeung/jasonkeung`.

1. Check live health endpoints (`https://jasonkeung.com/version.json`, `https://jasonkeung.com/healthz`, `https://api.jasonkeung.com/health`, `https://api.jasonkeung.com/inference/health`).
2. Run `node scripts/verify-live.mjs --url https://jasonkeung.com/ --url https://jasonkeung.com/design --url https://jasonkeung.com/games/wordle` (and add `--auth --url https://jasonkeung.com/inference --url https://jasonkeung.com/admin` when `TEST_EMAIL` and `TEST_PASSWORD` are available).
3. If everything is healthy, report concisely and finish without opening a PR.
4. If production is degraded or failing, inspect Coolify logs/status via the Coolify MCP, roll back to the last healthy deployment/image if a recent deploy caused it, and route to `ship` with the exact error details to fix forward.
