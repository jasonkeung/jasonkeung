import { execFileSync } from 'node:child_process';
import { TextDecoder } from 'node:util';
import { pathToFileURL } from 'node:url';

const ticketPrompt = 'projects/trading/TICKET_REVIEWER.md';
const ticketPaths = /^projects\/trading\/research\/(?:src\/trading_research\/tickets\/strategies|tests\/test_ticket_strategy_[a-z0-9_]+)\.py$/;
const prompt = 'projects/trading/REVIEWER.md';
const begin = '<!-- BEGIN REVIEW METHODS -->';
const end = '<!-- END REVIEW METHODS -->';
const allowed = /^projects\/trading\/(?:engine\/(?:src\/(?:strategies\.rs|paper\.rs|roster\.json|strategies\/[\w/-]+\.rs)|tests\/[\w/-]+\.rs)|research\/(?:src|tests)\/[\w/-]+\.py)$/;

function protectedText(text) {
  const parts = text.split(begin);
  const tail = text.split(end);
  if (parts.length !== 2 || tail.length !== 2 || !parts[1].includes(end) ||
      !parts[1].split(end)[0].trim() || text.includes('\0')) {
    throw new Error('Expected a single nonempty review methods section');
  }
  return [parts[0], tail[1]];
}

export function checkReviewer(changes, before, after, ticket = false) {
  const method = ticket ? ticketPrompt : prompt;
  if (!changes.length) throw new Error('Empty reviewer diff');
  for (const { path, mode } of changes) {
    const permitted = ticket ? ticketPaths.test(path) : allowed.test(path) && !path.includes('/trading_research/tickets/');
    if (mode !== '100644' || (path !== method && !permitted)) {
      throw new Error('Reviewer changes must be regular files in approved research paths');
    }
  }
  if (!changes.some(change => change.path === method)) return;
  if (changes.length !== 1) throw new Error('Prompt updates require a standalone PR');
  const expected = protectedText(before);
  if (protectedText(after).some((part, i) => part !== expected[i])) {
    throw new Error('Protected reviewer rules changed');
  }
}

function git(...args) {
  const bytes = execFileSync('git', args);
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const { CI_BASE_SHA: base, CI_HEAD_SHA: head } = process.env;
  if (![base, head].every(s => /^[a-f0-9]{40}$/.test(s ?? ''))) throw new Error('Missing commit');
  const diff = git('diff', '--raw', '--no-renames', '-z', base + '...' + head).split('\0');
  const changes = [];
  for (let i = 0; i < diff.length - 1; i += 2) {
    changes.push({ path: diff[i + 1], mode: diff[i].split(' ')[1] });
  }
  const ticket = process.env.GITHUB_HEAD_REF?.startsWith('trading-research/ticket-');
  const method = ticket ? ticketPrompt : prompt;
  const read = sha => changes.some(c => c.path === method) ? git('show', sha + ':' + method) : '';
  checkReviewer(changes, read(base), read(head), ticket);
}
