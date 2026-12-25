const DAY = 86_400_000;
export const moscowDay = (now = Date.now()) => Math.floor((now + 10_800_000) / DAY);
export const dayISO = day => new Date(day * DAY).toISOString().slice(0, 10);
const one = (sql, query, ...args) => [...sql.exec(query, ...args)][0];

export function initialise(sql, day) {
  sql.exec('CREATE TABLE IF NOT EXISTS visitors (hash TEXT PRIMARY KEY, last_day INTEGER NOT NULL)');
  sql.exec('CREATE TABLE IF NOT EXISTS day_buckets (day INTEGER PRIMARY KEY, n INTEGER NOT NULL CHECK(n >= 0))');
  sql.exec('CREATE TABLE IF NOT EXISTS metadata (id INTEGER PRIMARY KEY CHECK(id=1), first_day INTEGER NOT NULL, total INTEGER NOT NULL CHECK(total >= 0))');
  sql.exec('INSERT OR IGNORE INTO metadata(id,first_day,total) VALUES(1,?,0)', day);
}

// The caller wraps all writes and the snapshot in a synchronous transaction.
export function record(sql, day, hash) {
  const prior = one(sql, 'SELECT last_day FROM visitors WHERE hash=?', hash);
  if (!prior) {
    sql.exec('INSERT INTO visitors(hash,last_day) VALUES(?,?)', hash, day);
    sql.exec('UPDATE metadata SET total=total+1 WHERE id=1');
  } else if (prior.last_day < day) {
    sql.exec('UPDATE visitors SET last_day=? WHERE hash=?', day, hash);
    sql.exec('UPDATE day_buckets SET n=n-1 WHERE day=? AND n>0', prior.last_day);
  } else {
    return; // same day, or clock rollback: never move backwards
  }
  sql.exec('INSERT INTO day_buckets(day,n) VALUES(?,1) ON CONFLICT(day) DO UPDATE SET n=n+1', day);
}

export function snapshot(sql, day) {
  sql.exec('DELETE FROM day_buckets WHERE day<?', day - 6);
  const meta = one(sql, 'SELECT first_day,total FROM metadata WHERE id=1');
  const current = one(sql, 'SELECT COALESCE(SUM(n),0) AS today FROM day_buckets WHERE day=?', day);
  const week = one(sql, 'SELECT COALESCE(SUM(n),0) AS week FROM day_buckets WHERE day BETWEEN ? AND ?', day - 6, day);
  return {today: current.today, week: week.week, total: meta.total, since: dayISO(meta.first_day), day: dayISO(day)};
}
