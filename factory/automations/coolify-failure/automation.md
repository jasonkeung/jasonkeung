---
displayName: Coolify Deployment & Health Failure Recovery
stage: ship
triggers:
  - provider: webhook
    event: received
    filter:
      webhook_ids:
        - "01a2ab70-4b34-73e1-9390-678d77242b90"
---
A Coolify deployment or container health failure webhook fired for `jasonkeung/jasonkeung`. Skip `design` and go straight to `ship` -> `verify`:

1. Read the webhook payload and inspect the affected application's deployment status and container logs via the Coolify MCP.
2. If production is currently degraded or serving errors, **roll back to the last healthy deployment/image in Coolify first** and confirm live health (`/version.json`, `/healthz`, `/health`, `/inference/health`) recovers.
3. Diagnose the root cause, engineer a minimal fix with proportional tests, open a PR targeting `main`, monitor CI until green, merge, and verify the new deployment succeeds and passes live WebMCP/health checks.
4. Only escalate to the user if blocked on missing credentials or external infrastructure access.
