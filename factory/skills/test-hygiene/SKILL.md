---
name: test-hygiene
description: Use when writing, reviewing, pruning, or speeding up tests. Choose coverage by risk, prevent flaky waits, and verify CI runs the intended cases.
---

# Test Hygiene

## Choose what earns a test

- Name the failure a user or caller would notice. Check nearby coverage before copying its pattern. For a regression, reproduce the failure through a public interface and verify the same case passes after the fix.
- Use the cheapest layer that can expose that failure. Exercise pure rules directly, cross real boundaries for integration bugs, and reserve browser journeys for critical flows that depend on the assembled app. For a media worker retry, exercise the claim against test Postgres and check which job changed. A mock that accepts every update cannot catch a stale claim writing over a newer one.
- When a harmless refactor breaks a test, identify the contract before updating expectations. Replace incidental markup, styling, or call order checks with observable outcomes. Before pruning a duplicate, point to the surviving check for each distinct failure or move the missing case there.

## Never synchronize with wall-clock sleeps
- **JS/React (Vitest + RTL)**: Use `vi.useFakeTimers()` + `vi.advanceTimersByTimeAsync(...)` for timers/intervals. When a test triggers the first cold `React.lazy(...)` import in a file, give `findBy*` enough timeout (e.g. `{ timeout: 5000 }`) so cold module transforms don't race RTL's 1000ms default.
- **Python (pytest)**: Use `threading.Event` / `threading.Barrier` or temp release-file gates (`tmp_path / "release"`) instead of `time.sleep(...)` to hold subprocesses or worker threads in a queued/running state.
- **Servers / ports**: Always bind ephemeral port `0` (`("127.0.0.1", 0)`).

## Avoid misleading assertions
- Avoid exact `mock_calls == [...]` list equality that breaks on harmless read/status calls; assert the specific side-effect calls or observable outcomes.
- Avoid stub-only registration tests that duplicate real app/HTTP integration tests (e.g. `test_app.py`).
- Never commit zero-production-code tests (hardcoded arithmetic, trivial constructor-default checks, or tests that permanently skip in CI because local-only artifacts are absent).
- Prefer real Postgres tests over `_FakeConn` mock-echo SQL substring assertions when the `media` CI job already provides Postgres 16.

## Cover gaps that examples miss

- For a rule over many inputs, generate cases with the project's property or fuzz tools. For example, vary image dimensions and orientation metadata and check that generated previews never retain GPS data. Save the smallest failing input or replay seed as a regression.
- For high-impact races, write down the forbidden state and the actions that could reach it. Consider bounded model checking when event orderings are too numerous to enumerate by hand. Record the bounds and assumptions, then replay any counterexample against the implementation.
- For a changed critical journey, try the built app with isolated test data, including a failure or recovery path. Report what you observed, which dependencies were simulated, and what remains unverified. Include a sanitized screenshot or trace when it clarifies the result.

## Keep repeat checks fast and verify CI discovery

- Run the affected cases while iterating, then widen to consumers of changed shared code. When optimizing, compare cold and repeat timings on the same workload. Try supported lint caching before changing tools. Measure CI worker counts against memory use and elapsed time, preserving rule coverage and test discovery.
- Confirm new test files and functions are actually executed by `.github/workflows/ci.yml` and selected by `scripts/ci-select.mjs` (use `pytest`, not `unittest discover`, when writing plain `def test_*()` functions).
- Run proportional local tests and lints before pushing.
