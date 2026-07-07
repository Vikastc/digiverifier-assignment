/**
 * Self-check for bootstrap.ts
 * Run: npx ts-node tests/bootstrap.check.ts
 *
 * Does NOT hit the network — verifies isCacheValid() and getCacheMeta()
 * against a seeded DB state.
 */
import db from '../src/db';
import { isCacheValid, getCacheMeta } from '../src/cache/bootstrap';

let passed = 0;
let failed = 0;

function assert(condition: boolean, label: string) {
  if (condition) {
    console.log(`  ✓ ${label}`);
    passed++;
  } else {
    console.error(`  ✗ ${label}`);
    failed++;
  }
}

// Clean slate — save real data first so we can restore it after
const saved = db.prepare('SELECT * FROM cache_metadata WHERE id = 1').get();

db.prepare('DELETE FROM cache_metadata').run();

// 1. No metadata row → cache is invalid
assert(!isCacheValid(), 'isCacheValid() returns false when table is empty');
assert(getCacheMeta() === undefined, 'getCacheMeta() returns undefined when table is empty');

// 2. Fresh row (bootstrapped 1 minute ago, TTL 3600s) → valid
const freshTime = new Date(Date.now() - 60_000).toISOString(); // 1 min ago
db.prepare(`
  INSERT INTO cache_metadata (id, segments_cache_timestamp, last_bootstrap_at, ttl_seconds, last_user_watermark)
  VALUES (1, ?, ?, 3600, NULL)
`).run(freshTime, freshTime);

assert(isCacheValid(), 'isCacheValid() returns true when age < TTL');
assert(getCacheMeta()?.ttl_seconds === 3600, 'getCacheMeta() reads ttl_seconds correctly');

// 3. Stale row (bootstrapped 2 hours ago, TTL 3600s) → invalid
db.prepare(`
  UPDATE cache_metadata SET last_bootstrap_at = ? WHERE id = 1
`).run(new Date(Date.now() - 7_200_000).toISOString()); // 2 hrs ago

assert(!isCacheValid(), 'isCacheValid() returns false when age > TTL');

// Restore real data if it existed before the test
db.prepare('DELETE FROM cache_metadata').run();
if (saved) {
  const s = saved as any;
  db.prepare(`
    INSERT INTO cache_metadata (id, segments_cache_timestamp, last_bootstrap_at, ttl_seconds, last_user_watermark)
    VALUES (1, ?, ?, ?, ?)
  `).run(s.segments_cache_timestamp, s.last_bootstrap_at, s.ttl_seconds, s.last_user_watermark);
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
