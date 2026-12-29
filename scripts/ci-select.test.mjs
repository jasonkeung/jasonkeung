import assert from 'node:assert/strict';
import { globSync, readFileSync, statSync } from 'node:fs';
import { posix } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { selectJobs } from './ci-select.mjs';

const allLinux = ['lint', 'web', 'media', 'content', 'mcp', 'inference', 'trading',
  'image_web', 'image_api', 'image_worker', 'image_mcp', 'image_inference', 'images'];
const allImages = ['web', 'api', 'worker', 'mcp', 'inference'];
const workspaces = ['lint', 'web', 'image_web', 'images'];

function check(files, expected, services = [], options = {}) {
  const outputs = selectJobs(files, { eventName: 'pull_request', ...options });
  const { image_matrix: matrix, ...flags } = outputs;
  assert.deepEqual(Object.keys(flags).sort(), [...allLinux, 'macos_swift'].sort());
  for (const [job, flag] of Object.entries(flags)) {
    assert.equal(flag, String(expected.includes(job)), job);
  }
  assert.deepEqual(JSON.parse(matrix).map(image => image.service), services);
}

test('docs-only, factory-only, and empty changes skip every optional job', () => {
  check(['docs/deployment.md', 'AGENTS.md', 'README.md', '.agents/skills/tool/SKILL.md',
    'factory/factory.yaml', 'factory/runners/worker.yaml',
    'projects/site/web/README.md', 'docs/diagram.svg'], []);
  check([], []);
});

test('web changes select only web checks and its image', () => {
  check(['projects/site/web/src/App.jsx'], ['lint', 'web', 'image_web', 'images'], ['web']);
});

test('shared UI and the web manifest select the web checks and image', () => {
  for (const file of ['packages/design-system/src/tokens.css', 'projects/site/web/package.json']) {
    check([file], workspaces, ['web']);
  }
});

test('shared Python modules and backend migrations select both Media images', () => {
  for (const file of ['media/__init__.py', 'media/captions.py', 'media/config.py', 'media/indexing.py', 'media/schema.py',
    'migrations/0083_media_people_and_speaker_decisions.sql',
    'migrations/0084_media_living_notes_and_multimodal_search.sql',
    'migrations/0085_media_voiceprints_and_inbox.sql',
    'media/voiceprints.py', 'media/voiceprint_catalog.py', 'media/languages.py', 'media/providers.py', 'media/storage.py', 'migrations/standalone_schema.sql']) {
    check([`projects/media/backend/${file}`],
      ['lint', 'media', 'image_api', 'image_worker', 'images'], ['api', 'worker']);
  }
});

test('other Media changes select only the images they affect', () => {
  check(['projects/media/backend/main.py'], ['lint', 'media', 'image_api', 'images'], ['api']);
  check(['projects/media/worker/backfill_audio.py'], ['lint', 'media', 'image_worker', 'images'], ['worker']);
  for (const file of ['requirements-ci.txt', 'macos/bundle.py']) {
    check([`projects/media/${file}`], ['lint', 'media']);
  }
});

test('only Swift changes in the macOS app require the Swift build', () => {
  for (const file of ['App/Sources/Main.swift', 'Package.swift']) {
    check([`projects/media/macos/${file}`], ['lint', 'media', 'macos_swift']);
  }
});

test('UsageBar changes select the macOS Swift job', () => {
  for (const file of ['Sources/UsageBar/UsageBarApp.swift', 'bundle.py', 'Package.swift']) {
    check([`projects/usage-bar/${file}`], ['macos_swift']);
  }
});

test('Content changes select its tests and lint', () => {
  check(['projects/content/pigeonhole.test.mjs'], ['lint', 'content']);
});

test('Trading changes select its tests and lint', () => {
  check(['projects/trading/engine/src/simulator.rs', 'projects/trading/research/tests/test_research.py'], ['lint', 'trading']);
});

test('MCP changes select its tests, lint, and image', () => {
  for (const file of ['app.py', 'Dockerfile', 'docker-compose.yml', 'uv.lock', 'tests/test_app.py']) {
    check([`projects/mcp/${file}`], ['lint', 'mcp', 'image_mcp', 'images'], ['mcp']);
  }
});

test('Inference changes select its tests, lint, and image', () => {
  for (const file of ['main.py', 'Dockerfile', 'requirements.txt', 'inference/router.py', 'tests/test_inference.py']) {
    check([`projects/inference/${file}`], ['lint', 'inference', 'image_inference', 'images'], ['inference']);
  }
});

test('workflow and selector changes select all Linux jobs without queuing macOS Swift', () => {
  for (const file of ['.github/workflows/ci.yml', 'scripts/ci-select.test.mjs']) {
    check([file], allLinux, allImages);
  }
});

test('root configuration, unknown paths and failed diffs select all Linux jobs', () => {
  for (const file of ['package-lock.json', 'pyproject.toml', '.hadolint.yaml', '.oxlintrc.json',
    'scripts/lint-design-system.mjs', '.github/dependabot.yml', 'unknown.txt']) {
    check([file], allLinux, allImages);
  }
  check([], allLinux, allImages, { forceAll: true });
});

test('main pushes and merge groups run all Linux jobs and inspect paths for Swift', () => {
  for (const eventName of ['push', 'merge_group']) {
    check(['docs/deployment.md'], allLinux, allImages, { eventName });
    check(['projects/media/macos/Package.swift'], [...allLinux, 'macos_swift'], allImages, { eventName });
  }
});

test('matrix entries carry the service-specific Docker build inputs', () => {
  const { image_matrix: matrix } = selectJobs([], { eventName: 'push' });
  assert.deepEqual(JSON.parse(matrix), [
    { service: 'web', dockerfile: 'projects/site/web/Dockerfile', context: '.' },
    { service: 'api', dockerfile: 'projects/media/backend/Dockerfile', context: 'projects/media/backend' },
    { service: 'worker', dockerfile: 'projects/media/worker/Dockerfile', context: 'projects/media' },
    { service: 'mcp', dockerfile: 'projects/mcp/Dockerfile', context: 'projects/mcp' },
    { service: 'inference', dockerfile: 'projects/inference/Dockerfile', context: 'projects/inference' },
  ]);
});

test('every production Docker COPY source selects its image', () => {
  const root = new URL('../', import.meta.url);
  const cwd = fileURLToPath(root);
  const { image_matrix: matrix } = selectJobs([], { eventName: 'push' });
  for (const { service, dockerfile, context } of JSON.parse(matrix)) {
    const job = 'image_' + service.replaceAll('-', '_');
    const contents = readFileSync(new URL(dockerfile, root), 'utf8').replace(/\\\r?\n/g, ' ');
    const copies = [...contents.matchAll(/^\s*COPY\s+((?:--\S+\s+)*)(.+)$/gim)];
    assert.ok(copies.length, `${dockerfile} has no COPY instructions`);
    for (const [, flags, operands] of copies) {
      if (flags.split(/\s+/).some(flag => flag.startsWith('--from='))) continue;
      const paths = operands.trimStart().startsWith('[') ? JSON.parse(operands) : operands.trim().split(/\s+/);
      assert.ok(Array.isArray(paths) && paths.length >= 2, `Invalid COPY in ${dockerfile}: ${operands}`);
      for (const source of paths.slice(0, -1)) {
        const path = posix.join(context, source);
        const matches = /[*?[]/.test(source) ? globSync(path, { cwd }) : [path];
        assert.ok(matches.length, `${dockerfile} COPY source ${path} matched no files`);
        for (const match of matches) {
          const file = statSync(new URL(match, root)).isDirectory() ? posix.join(match, 'sample.txt') : match;
          assert.equal(selectJobs([file])[job], 'true', `${dockerfile} COPY source ${file} must select ${job}`);
        }
      }
    }
  }
});

test('path order and duplicate paths do not affect outputs or matrix order', () => {
  const files = ['projects/media/worker/runner.py', 'projects/site/web/src/App.jsx'];
  check(files, ['lint', 'media', 'web', 'image_web', 'image_worker', 'images'], ['web', 'worker']);
  assert.deepEqual(selectJobs(files), selectJobs([files[1], files[0], files[0]]));
});

test('reviewer can edit methods alone and cannot change the rules or escape trading', async () => {
  const { checkReviewer } = await import('./trading-reviewer.mjs');
  const path = 'projects/trading/REVIEWER.md';
  const prompt = { path, mode: '100644' };
  const file = { ...prompt, path: 'projects/trading/engine/src/roster.json' };
  const base = readFileSync(path, 'utf8');
  const [prefix, rest] = base.split('<!-- BEGIN REVIEW METHODS -->');
  const edited = prefix + '<!-- BEGIN REVIEW METHODS -->\nRevised research procedure.\n<!-- END REVIEW METHODS -->\n';
  assert.ok(rest);
  checkReviewer([prompt], base, edited);
  checkReviewer([file]);
  for (const invalid of ['edit' + edited, edited + 'edit', edited + rest, prefix, edited.replace('Revised research procedure.', '')]) {
    assert.throws(() => checkReviewer([prompt], base, invalid));
  }
  assert.throws(() => checkReviewer([file, prompt], base, edited));
  for (const mode of ['120000', '100755', '000000']) assert.throws(() => checkReviewer([{ ...file, mode }]));
  for (const bad of ['projects/trading/paper/daemon.py', '.github/workflows/ci.yml', 'projects/trading/engine/src/fees.rs']) {
    assert.throws(() => checkReviewer([{ ...file, path: bad }]));
  }
  check([path], ['lint', 'trading']);
});

test('ticket reviewer is confined to signal logic, synthetic tests or standalone methods', async () => {
  const { checkReviewer } = await import('./trading-reviewer.mjs');
  const file = path => ({ path: 'projects/trading/' + path, mode: '100644' });
  const signals = file('research/src/trading_research/tickets/strategies.py');
  const run = changes => checkReviewer(changes, '', '', true);
  run([signals, file('research/tests/test_ticket_strategy_depth.py')]);
  assert.throws(() => checkReviewer([signals]));
  for (const path of ['engine/src/paper.rs', 'research/src/trading_research/tickets/service.py', 'research/tests/test_tickets.py']) {
    assert.throws(() => run([file(path)]));
  }
});

test('ticket reviewer cannot edit its protected prompt', async () => {
  const { checkReviewer } = await import('./trading-reviewer.mjs');
  const path = 'projects/trading/TICKET_REVIEWER.md';
  const base = readFileSync(path, 'utf8');
  const review = after => checkReviewer([{ path, mode: '100644' }], base, after, true);
  review(base.replace('Review backtests', 'Inspect backtests'));
  assert.throws(() => review('changed' + base));
});
