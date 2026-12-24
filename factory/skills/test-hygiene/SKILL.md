---
name: test-hygiene
description: Write deterministic, high-signal, non-redundant tests and avoid flaky timing waits, tautological assertions, and CI runner blind spots when adding or modifying tests.
---

# Test Hygiene

Apply these rules whenever adding, editing, or reviewing tests in `jasonkeung/jasonkeung`:

## 1. Never synchronize with wall-clock sleeps
- **JS/React (Vitest + RTL)**: Use `vi.useFakeTimers()` + `vi.advanceTimersByTimeAsync(...)` for timers/intervals. When a test triggers the first cold `React.lazy(...)` import in a file, give `findBy*` enough timeout (e.g. `{ timeout: 5000 }`) so cold module transforms don't race RTL's 1000ms default.
- **Python (pytest)**: Use `threading.Event` / `threading.Barrier` or temp release-file gates (`tmp_path / "release"`) instead of `time.sleep(...)` to hold subprocesses or worker threads in a queued/running state.
- **Servers / ports**: Always bind ephemeral port `0` (`("127.0.0.1", 0)`).

## 2. Test behavior, not trivia or mocks
- Avoid exact `mock_calls == [...]` list equality that breaks on harmless read/status calls; assert the specific side-effect calls or observable outcomes.
- Avoid stub-only registration tests that duplicate real app/HTTP integration tests (e.g. `test_app.py`).
- Never commit zero-production-code tests (hardcoded arithmetic, trivial constructor-default checks, or tests that permanently skip in CI because local-only artifacts are absent).
- Prefer real Postgres tests over `_FakeConn` mock-echo SQL substring assertions when the `media` CI job already provides Postgres 16.

## 3. Verify CI discovery
- Confirm new test files and functions are actually executed by `.github/workflows/ci.yml` and selected by `scripts/ci-select.mjs` (use `pytest`, not `unittest discover`, when writing plain `def test_*()` functions).
- Run proportional local tests and lints before pushing.
