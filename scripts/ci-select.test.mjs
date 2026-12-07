import assert from 'node:assert/strict';
import { globSync, readFileSync, statSync } from 'node:fs';
import { posix } from 'node:path';
import test from 'node:test';
import { selectJobs } from './ci-select.mjs';

const allLinux = ['lint', 'web', 'personal_agent', 'media', 'tiny_world',
  'image_web', 'image_personal_agent', 'image_api', 'image_worker', 'images'];
const allImages = ['web', 'personal-agent', 'api', 'worker'];
const workspaces = ['lint', 'web', 'personal_agent', 'image_web', 'image_personal_agent', 'images'];

function check(files, expected, services = [], options = {}) {
  const outputs = selectJobs(files, { eventName: 'pull_request', ...options });
  const { image_matrix: matrix, ...flags } = outputs;
  assert.deepEqual(Object.keys(flags).sort(), [...allLinux, 'macos_swift'].sort());
  for (const [job, flag] of Object.entries(flags)) {
    assert.equal(flag, String(expected.includes(job)), job);
  }
  assert.deepEqual(JSON.parse(matrix).map(image => image.service), services);
}

test('docs-only and empty changes skip every optional job', () => {
  check(['docs/deployment.md', 'AGENTS.md', 'README.md', '.agents/skills/tool/SKILL.md',
    'projects/site/web/README.md', 'docs/diagram.svg'], []);
  check([], []);
});

test('web changes select only web checks and its image', () => {
  check(['projects/site/web/src/App.jsx'], ['lint', 'web', 'image_web', 'images'], ['web']);
});

test('Personal Agent changes select only its checks and image', () => {
  check(['projects/personal-agent/server/main.ts'],
    ['lint', 'personal_agent', 'image_personal_agent', 'images'], ['personal-agent']);
});

test('shared UI and either workspace manifest select both Node workspaces', () => {
  for (const file of ['packages/design-system/src/tokens.css', 'projects/site/web/package.json',
    'projects/personal-agent/package.json']) {
    check([file], workspaces, ['web', 'personal-agent']);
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
  for (const file of ['requirements-ci.txt', 'agent/client.py', 'macos/bundle.py']) {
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

test('Tiny World changes select its tests and lint', () => {
  check(['projects/tiny-world/pigeonhole.test.mjs'], ['lint', 'tiny_world']);
});

test('workflow and selector changes select all jobs including Swift', () => {
  for (const file of ['.github/workflows/ci.yml', 'scripts/ci-select.test.mjs']) {
    check([file], [...allLinux, 'macos_swift'], allImages);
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
    { service: 'personal-agent', dockerfile: 'projects/personal-agent/Dockerfile', context: '.' },
    { service: 'api', dockerfile: 'projects/media/backend/Dockerfile', context: 'projects/media/backend' },
    { service: 'worker', dockerfile: 'projects/media/worker/Dockerfile', context: 'projects/media' },
  ]);
});

test('every production Docker COPY source selects its image', () => {
  const root = new URL('../', import.meta.url);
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
        const matches = /[*?[]/.test(source) ? globSync(path, { cwd: root }) : [path];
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
