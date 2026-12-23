// store-memory.mjs: keeps today's tokens in memory. Fine for tests and for one computer; a restart forgets them.
// The Postgres store (Task 3) has exactly the same functions, so the rest of the app never knows which one it has.

export function memoryStore({ now = () => new Date() } = {}) {
  const days = new Map();
  const dayOf = (day) => {
    if (!days.has(day)) {
      for (const old of days.keys()) if (old < day) days.delete(old);
      days.set(day, { last: 0, tokens: [] });
    }
    return days.get(day);
  };
  const copy = (token) => ({ ...token });
  return {
    kind: 'memory',
    async init() {},
    async issue(day) {
      const today = dayOf(day);
      today.last += 1;
      const token = { number: today.last, issuedAt: now().toISOString(), calledAt: null };
      today.tokens.push(token);
      return copy(token);
    },
    async find(day, number) {
      const token = dayOf(day).tokens.find((t) => t.number === number);
      return token ? copy(token) : null;
    },
    async countAhead(day, number) {
      return dayOf(day).tokens.filter((t) => !t.calledAt && t.number < number).length;
    },
    async callNext(day) {
      const token = dayOf(day).tokens.find((t) => !t.calledAt);
      if (!token) return null;
      token.calledAt = now().toISOString();
      return copy(token);
    },
    async summary(day) {
      const { tokens } = dayOf(day);
      const waiting = tokens.filter((t) => !t.calledAt);
      const called = tokens.length - waiting.length;
      return {
        issued: tokens.length,
        called,
        waitingCount: waiting.length,
        waiting: waiting.slice(0, 50).map((t) => t.number),
        nowServing: called ? tokens.filter((t) => t.calledAt).at(-1).number : null,
      };
    },
    async ping() {
      return true;
    },
    async close() {},
  };
}
