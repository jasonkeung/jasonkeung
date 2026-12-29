import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const linuxJobs = ['lint', 'web', 'media', 'content', 'mcp', 'inference', 'trading'];
const images = {
  image_web: { service: 'web', dockerfile: 'projects/site/web/Dockerfile', context: '.' },
  image_api: { service: 'api', dockerfile: 'projects/media/backend/Dockerfile', context: 'projects/media/backend' },
  image_worker: { service: 'worker', dockerfile: 'projects/media/worker/Dockerfile', context: 'projects/media' },
  image_mcp: { service: 'mcp', dockerfile: 'projects/mcp/Dockerfile', context: 'projects/mcp' },
  image_inference: { service: 'inference', dockerfile: 'projects/inference/Dockerfile', context: 'projects/inference' },
};

const allLinux = [...linuxJobs, ...Object.keys(images)];
const rootConfig = new Set([
  '.npmrc', '.oxlintrc.json', '.hadolint.yaml', 'pyproject.toml',
  'package.json', 'package-lock.json', 'scripts/lint-design-system.mjs',
]);

export function selectJobs(changedFiles, { eventName, forceAll = false } = {}) {
  const selected = new Set();
  const add = jobs => jobs.forEach(job => selected.add(job));
  if (forceAll || eventName === 'push' || eventName === 'merge_group') add(allLinux);

  for (const file of changedFiles) {
    if (file === 'projects/trading/REVIEWER.md') {
      add(['lint', 'trading']);
      continue;
    }
    if (file.startsWith('.github/workflows/') || file.startsWith('scripts/ci-select')) {
      add(allLinux);
    } else if (file.startsWith('.github/') || rootConfig.has(file)) {
      add(allLinux);
    } else if (file.startsWith('docs/') || file.startsWith('.agents/') || file.startsWith('factory/') || file.endsWith('.md')) {
      continue;
    } else if (file.startsWith('packages/design-system/') || file.startsWith('projects/site/web/')) {
      add(['lint', 'web', 'image_web']);
    } else if (file.startsWith('projects/media/backend/migrations/')) {
      add(['lint', 'media', 'image_api', 'image_worker']);
    } else if (file.startsWith('projects/media/backend/')) {
      add(['lint', 'media', 'image_api']);
      if (/^projects\/media\/backend\/media\/(__init__|captions|config|faceprints|geo|indexing|languages|providers|schema|storage|voiceprints|voiceprint_catalog)\.py$/.test(file)) {
        selected.add('image_worker');
      }
    } else if (file.startsWith('projects/media/worker/')) {
      add(['lint', 'media', 'image_worker']);
    } else if (file.startsWith('projects/media/macos/')) {
      add(['lint', 'media']);
      if (file.endsWith('.swift')) selected.add('macos_swift');
    } else if (file.startsWith('projects/usage-bar/')) {
      selected.add('macos_swift');
    } else if (file === 'projects/media/requirements-ci.txt') {
      add(['lint', 'media']);
    } else if (file.startsWith('projects/mcp/')) {
      add(['lint', 'mcp', 'image_mcp']);
    } else if (file.startsWith('projects/inference/')) {
      add(['lint', 'inference', 'image_inference']);
    } else if (file.startsWith('projects/content/')) {
      add(['lint', 'content']);
    } else if (file.startsWith('projects/trading/')) {
      add(['lint', 'trading']);
    } else {
      add(allLinux);
    }
  }

  const imageMatrix = Object.entries(images)
    .filter(([job]) => selected.has(job))
    .map(([, image]) => image);
  const flags = Object.fromEntries([...allLinux, 'macos_swift'].map(job => [job, String(selected.has(job))]));
  return { ...flags, images: String(imageMatrix.length > 0), image_matrix: JSON.stringify(imageMatrix) };
}

function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8' });
}

function run() {
  const { GITHUB_EVENT_NAME: eventName, GITHUB_OUTPUT: output, CI_BASE_SHA: base, CI_HEAD_SHA: head } = process.env;
  let changedFiles = [];
  let forceAll = eventName !== 'pull_request';
  try {
    if (![base, head].every(sha => /^[0-9a-f]{40}$/i.test(sha ?? ''))) {
      throw new Error('Missing or invalid base/head commit SHA');
    }
    const start = eventName === 'push' ? base : git('merge-base', base, head).trim();
    // List both sides of renames so moves also select the jobs for deleted paths.
    changedFiles = git('diff', '--name-only', '--no-renames', '-z', start, head).split('\0').filter(Boolean);
  } catch (error) {
    console.warn(`Could not determine changed paths. Running all Linux jobs. ${error.message}`);
    forceAll = true;
  }
  const lines = Object.entries(selectJobs(changedFiles, { eventName, forceAll }))
    .map(([key, value]) => `${key}=${value}\n`).join('');
  appendFileSync(output, lines);
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) run();
