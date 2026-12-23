// store-postgres.mjs: keeps tokens in Postgres, so they survive restarts and new deployments.
// Docker Compose (Task 3) points DATABASE_URL at the db container; a host (Task 4) points it at a managed database.
// Every value goes in as a $1/$2 parameter, never pasted into the SQL text.

export const SCHEMA = `CREATE TABLE IF NOT EXISTS tokens (
  day DATE NOT NULL,
  number INTEGER NOT NULL CHECK (number > 0),
  issued_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  called_at TIMESTAMPTZ,
  PRIMARY KEY (day, number)
)`;

const UNIQUE_VIOLATION = '23505';
const toToken = (row) => ({
  number: Number(row.number),
  issuedAt: new Date(row.issued_at).toISOString(),
  calledAt: row.called_at ? new Date(row.called_at).toISOString() : null,
});

// options.Pool lets the tests pass a pretend database instead of the real pg package.
export async function postgresStore(url, options = {}) {
  const Pool = options.Pool || (await import('pg')).default.Pool;
  const pool = new Pool({ connectionString: url, max: 5, connectionTimeoutMillis: 5000, idleTimeoutMillis: 30000 });
  // A connection that breaks while idle must not crash the app: the next query simply opens a new one.
  pool.on('error', (err) => {
    console.error(JSON.stringify({ time: new Date().toISOString(), level: 'error', msg: 'idle database connection failed', error: err.message }));
  });
  return {
    kind: 'postgres',
    async init() {
      await pool.query(SCHEMA);
    },
    // Two people can press "Take a token" in the same instant: both read the same highest number, one insert wins and
    // the other breaks the primary key (error 23505). The loser simply tries again and gets the next number.
    async issue(day) {
      for (let attempt = 1; ; attempt += 1) {
        try {
          const r = await pool.query(
            `INSERT INTO tokens (day, number)
             SELECT $1::date, COALESCE(MAX(number), 0) + 1 FROM tokens WHERE day = $1::date
             RETURNING number, issued_at, called_at`, [day]);
          return toToken(r.rows[0]);
        } catch (err) {
          if (err.code !== UNIQUE_VIOLATION || attempt >= 5) throw err;
        }
      }
    },
    async find(day, number) {
      const r = await pool.query('SELECT number, issued_at, called_at FROM tokens WHERE day = $1::date AND number = $2', [day, number]);
      return r.rows[0] ? toToken(r.rows[0]) : null;
    },
    async countAhead(day, number) {
      const r = await pool.query(
        'SELECT count(*) AS ahead FROM tokens WHERE day = $1::date AND called_at IS NULL AND number < $2', [day, number]);
      return Number(r.rows[0].ahead);
    },
    // FOR UPDATE SKIP LOCKED: when two counters press "Call next" together, each one gets a different token.
    async callNext(day) {
      const r = await pool.query(
        `UPDATE tokens SET called_at = now()
         WHERE day = $1::date AND number = (
           SELECT number FROM tokens WHERE day = $1::date AND called_at IS NULL
           ORDER BY number LIMIT 1 FOR UPDATE SKIP LOCKED)
         RETURNING number, issued_at, called_at`, [day]);
      return r.rows[0] ? toToken(r.rows[0]) : null;
    },
    async summary(day) {
      const totals = await pool.query(
        `SELECT count(*) AS issued, count(called_at) AS called,
                max(number) FILTER (WHERE called_at IS NOT NULL) AS now_serving
         FROM tokens WHERE day = $1::date`, [day]);
      const waiting = await pool.query(
        'SELECT number FROM tokens WHERE day = $1::date AND called_at IS NULL ORDER BY number LIMIT 50', [day]);
      const t = totals.rows[0];
      const issued = Number(t.issued);
      const called = Number(t.called);
      return {
        issued,
        called,
        waitingCount: issued - called,
        waiting: waiting.rows.map((row) => Number(row.number)),
        nowServing: t.now_serving ? Number(t.now_serving) : null,
      };
    },
    async ping() {
      await pool.query('SELECT 1');
      return true;
    },
    async close() {
      await pool.end();
    },
  };
}
