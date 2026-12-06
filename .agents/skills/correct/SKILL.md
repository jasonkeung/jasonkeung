---
name: correct
description: "Find the mistakes agents keep repeating in this repo and make each one impossible. Try architecture first, then types, then a lint whose error names the fix, then a test, and write docs last. Prove each check fails on a real past mistake. Use when recurring corrections call for repository-level enforcement."
---

# Correct

The operator keeps correcting agents in this repo for the same mistakes. Change the repo so the next agent can't make them.

Assume every contributor is an agent that sees only the files it opened, copies the nearest example, and takes the shortest path that compiles. Design the repo so a change that looks right from one file is right for the whole repo.

## Find the mistake classes

First, read recent commits, reverts, review comments, agent instruction files, and comments that explain workarounds. Group the mistakes into classes. A class counts once it has happened twice.

## Fix each class at the highest level that works

1. **Eliminate it with architecture.** Give each piece of state one owner and each task one supported way. Hide internals so the wrong import fails. Replace hand-synced lists with one source of truth. Delete old ways and dead code an agent would copy.
2. **Enforce it with types.** Make the bad state impossible to write.
3. **Add a lint or CI check if the bad code still compiles.** The error must name the file, type, or function to use instead. If the pattern is already common, fail only when a change adds more.
4. **Test the behavior.** Fix or delete any test that still passes when the behavior it checks breaks, or that fails when only the internals change.
5. **Write docs or agent rules last, only for judgment calls.** Nothing fails when an agent skips them.

## Fix and prove

Fix the most frequent classes in separate, reviewable changes. Recover a real past mistake from history and prove each new check fails with that mistake present. Verify that the corrected code passes using the same command locally and in CI. Exceptions go on the offending line with a reason, an expiry date, and a human's approval.

## Repository verification

- Run `npm run lint` for JavaScript and design-system checks, `npm run lint:design-system` for design rules alone, and `npm run typecheck` for the personal agent.
- Run `ruff check projects/media` for Python, `actionlint` for GitHub Actions, and `hadolint` for Dockerfiles. See [the CI workflow](../../../.github/workflows/ci.yml) for options and [the CI selector](../../../scripts/ci-select.mjs) for job routing.
- Use Vitest for workspace behavior, pytest for media behavior, and `node --test scripts/ci-select.test.mjs` for routing regressions.

## Keep the rule table

Last, keep a table in the agent instruction file that pairs each rule with what enforces it. When the operator corrects you, fix the mistake and add the rule. If the rule was already there and nothing enforces it, that's a repeat, so fix it at the highest level in the same change. Drop a rule once its mistake can't happen.

**Reply:** each class with its evidence, the level you picked, and why a higher level didn't work.
