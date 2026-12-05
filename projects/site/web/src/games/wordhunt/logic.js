import WORDS from './data/words.json';

export const GRID_SIZE = 5;
export const ROUND_SECONDS = 80;
export const MIN_WORD_LENGTH = 3;
// Regenerate boards that don't clear this bar so every round has plenty to find.
const MIN_BOARD_WORDS = 60;
const MAX_GENERATION_ATTEMPTS = 40;

// Rough English letter frequency, tilted a bit further toward vowels/common
// consonants than real-world text so boards stay solvable in a 4x4 grid.
const LETTER_WEIGHTS = {
  a: 9, b: 2, c: 3, d: 4, e: 13, f: 2, g: 2, h: 5, i: 8, j: 1,
  k: 1, l: 5, m: 3, n: 7, o: 8, p: 2, q: 1, r: 7, s: 6, t: 8,
  u: 4, v: 1, w: 2, x: 1, y: 2, z: 1,
};

const LETTER_POOL = Object.entries(LETTER_WEIGHTS).flatMap(([letter, weight]) =>
  Array(weight).fill(letter)
);

function randomLetter() {
  return LETTER_POOL[Math.floor(Math.random() * LETTER_POOL.length)];
}

// ---- Dictionary trie, built once at module load so board generation and
// scoring can both prefix-prune without repeatedly scanning the word list.
class TrieNode {
  constructor() {
    this.children = new Map();
    this.isWord = false;
  }
}

function buildTrie(words) {
  const root = new TrieNode();
  for (const word of words) {
    let node = root;
    for (const letter of word) {
      let child = node.children.get(letter);
      if (!child) {
        child = new TrieNode();
        node.children.set(letter, child);
      }
      node = child;
    }
    node.isWord = true;
  }
  return root;
}

const TRIE_ROOT = buildTrie(WORDS);
const DICTIONARY = new Set(WORDS);

export function isValidWord(word) {
  return word.length >= MIN_WORD_LENGTH && DICTIONARY.has(word.toLowerCase());
}

export function indexToRowCol(index, size = GRID_SIZE) {
  return [Math.floor(index / size), index % size];
}

export function areAdjacent(a, b, size = GRID_SIZE) {
  const [rowA, colA] = indexToRowCol(a, size);
  const [rowB, colB] = indexToRowCol(b, size);
  const dr = Math.abs(rowA - rowB);
  const dc = Math.abs(colA - colB);
  return a !== b && dr <= 1 && dc <= 1;
}

function neighborsOf(index, size = GRID_SIZE) {
  const [row, col] = indexToRowCol(index, size);
  const neighbors = [];
  for (let dr = -1; dr <= 1; dr += 1) {
    for (let dc = -1; dc <= 1; dc += 1) {
      if (dr === 0 && dc === 0) continue;
      const r = row + dr;
      const c = col + dc;
      if (r >= 0 && r < size && c >= 0 && c < size) neighbors.push(r * size + c);
    }
  }
  return neighbors;
}

// Precompute the adjacency list once per grid size (only 4x4 is used today,
// but this keeps the DFS below agnostic of size).
const NEIGHBOR_CACHE = new Map();
function neighborCache(size) {
  if (!NEIGHBOR_CACHE.has(size)) {
    const table = [];
    for (let i = 0; i < size * size; i += 1) table.push(neighborsOf(i, size));
    NEIGHBOR_CACHE.set(size, table);
  }
  return NEIGHBOR_CACHE.get(size);
}

// DFS over the grid, walking the trie alongside so branches with no possible
// word are cut immediately instead of exploring every path to full depth.
export function solveBoard(letters, size = GRID_SIZE) {
  const found = new Map(); // word -> path (indices) of the first way it was found
  const neighbors = neighborCache(size);
  const visited = Array.from({ length: letters.length }, () => false);
  const path = [];

  function dfs(index, node) {
    const letter = letters[index];
    const child = node.children.get(letter);
    if (!child) return;

    visited[index] = true;
    path.push(index);

    if (child.isWord && path.length >= MIN_WORD_LENGTH) {
      const word = path.map((i) => letters[i]).join('');
      if (!found.has(word)) found.set(word, [...path]);
    }

    for (const next of neighbors[index]) {
      if (!visited[next]) dfs(next, child);
    }

    visited[index] = false;
    path.pop();
  }

  for (let i = 0; i < letters.length; i += 1) dfs(i, TRIE_ROOT);

  return found;
}

// Generates letters for a size x size board, regenerating until the board
// has enough findable words to be worth playing.
export function generateBoard(size = GRID_SIZE) {
  let best = null;
  for (let attempt = 0; attempt < MAX_GENERATION_ATTEMPTS; attempt += 1) {
    const letters = Array.from({ length: size * size }, randomLetter);
    const words = solveBoard(letters, size);
    if (!best || words.size > best.words.size) best = { letters, words };
    if (words.size >= MIN_BOARD_WORDS) return best;
  }
  return best;
}

const SCORE_TABLE = { 3: 100, 4: 400, 5: 800, 6: 1400, 7: 1800 };

export function scoreForWord(word) {
  const len = word.length;
  if (len < MIN_WORD_LENGTH) return 0;
  if (SCORE_TABLE[len] != null) return SCORE_TABLE[len];
  return 2200 + (len - 8) * 400;
}

export function pathToWord(letters, path) {
  return path.map((i) => letters[i]).join('');
}

export function createGameId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `game-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
}

// Validates a dragged path is a legal, connected, non-repeating chain of
// adjacent cells (defense-in-depth; the UI already enforces this while
// building the path).
export function isValidPath(path, size = GRID_SIZE) {
  if (path.length < MIN_WORD_LENGTH) return false;
  const seen = new Set();
  for (let i = 0; i < path.length; i += 1) {
    if (seen.has(path[i])) return false;
    seen.add(path[i]);
    if (i > 0 && !areAdjacent(path[i - 1], path[i], size)) return false;
  }
  return true;
}
