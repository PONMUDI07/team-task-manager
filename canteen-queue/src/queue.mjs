// queue.mjs: the rules of the queue. No web server and no database in here, so the tests can check each rule on
// its own, in milliseconds.

// formatToken(number): the text on the screen and on the slip. 7 -> 'T007', 1234 -> 'T1234'.
export function formatToken(number) {
  if (!Number.isInteger(number) || number < 1) throw new RangeError('A token number is a whole number of 1 or more.');
  return `T${String(number).padStart(3, '0')}`;
}

// estimateWait(ahead, averageSeconds): whole minutes, rounded up. 3 ahead x 90 s = 4.5 min -> 5.
export function estimateWait(ahead, averageSeconds) {
  if (!Number.isInteger(ahead) || ahead < 0) throw new RangeError('ahead must be a whole number of 0 or more.');
  if (!Number.isInteger(averageSeconds) || averageSeconds < 1) {
    throw new RangeError('averageSeconds must be a whole number of 1 or more.');
  }
  return Math.ceil((ahead * averageSeconds) / 60);
}

// parseToken(text): the other way round, for addresses like /api/tokens/T042. 'T042' or 't42' -> 42; anything else -> null.
export function parseToken(text) {
  const match = /^T(\d{1,6})$/i.exec(String(text).trim());
  if (!match) return null;
  const number = Number(match[1]);
  return number >= 1 ? number : null;
}

// istDay(date): the canteen's day as 'YYYY-MM-DD' in India time. Numbering starts again at T001 at midnight in India,
// which is 18:30 UTC the evening before. Servers and GitHub's runners usually run on UTC, so this matters.
const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;
export function istDay(date = new Date()) {
  return new Date(date.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}
