import answers from './data/answers.json';
import extraGuesses from './data/guesses.json';

export const WORD_LENGTH = 5;
export const MAX_GUESSES = 6;

export const ANSWERS = answers;

const VALID_WORDS = new Set([...answers, ...extraGuesses]);

export function isValidWord(word) {
  return VALID_WORDS.has(word.toLowerCase());
}

// Unlimited play: pick a random answer, avoiding an immediate repeat of the
// word just finished.
export function pickAnswer(excludeWord) {
  if (ANSWERS.length <= 1) return ANSWERS[0];
  let word;
  do {
    word = ANSWERS[Math.floor(Math.random() * ANSWERS.length)];
  } while (word === excludeWord);
  return word;
}

export function createGameId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `game-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
}

// Two-pass evaluation so duplicate letters resolve correctly: greens are
// claimed first, then yellows are assigned only while matching letters
// remain in the answer.
export function evaluateGuess(guess, answer) {
  const guessLetters = guess.toLowerCase().split('');
  const answerLetters = answer.toLowerCase().split('');
  const result = Array.from({ length: WORD_LENGTH }, () => 'absent');
  const remaining = {};

  answerLetters.forEach((letter) => {
    remaining[letter] = (remaining[letter] || 0) + 1;
  });

  guessLetters.forEach((letter, i) => {
    if (letter === answerLetters[i]) {
      result[i] = 'correct';
      remaining[letter] -= 1;
    }
  });

  guessLetters.forEach((letter, i) => {
    if (result[i] === 'correct') return;
    if (remaining[letter] > 0) {
      result[i] = 'present';
      remaining[letter] -= 1;
    }
  });

  return result;
}

// Best-status-per-letter across all guesses so far, for coloring the keyboard.
const STATUS_RANK = { absent: 0, present: 1, correct: 2 };

export function getLetterStatuses(guesses, evaluations) {
  const statuses = {};
  guesses.forEach((guess, gi) => {
    guess.split('').forEach((letter, li) => {
      const status = evaluations[gi][li];
      if (!statuses[letter] || STATUS_RANK[status] > STATUS_RANK[statuses[letter]]) {
        statuses[letter] = status;
      }
    });
  });
  return statuses;
}

export function buildShareText({ gameNumber, evaluations, won }) {
  const icons = { correct: '🟩', present: '🟨', absent: '⬜' };
  const grid = evaluations
    .map((row) => row.map((status) => icons[status]).join(''))
    .join('\n');
  const score = won ? `${evaluations.length}/${MAX_GUESSES}` : `X/${MAX_GUESSES}`;
  return `Wordle #${gameNumber} ${score}\n\n${grid}`;
}
