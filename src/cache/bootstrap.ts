import db from '../db';
import dotenv from 'dotenv';
import { randomUUID } from 'crypto';
import { log } from '../logger';

dotenv.config();

const API_BASE = process.env.API_BASE_URL ?? 'https://dt-agent-support.divyanshgolyan.workers.dev';
const TTL = parseInt(process.env.CACHE_TTL_SEC ?? '3600', 10);

function headers() {
  const token = process.env.BEARER_TOKEN;
  if (!token || token === 'your_bearer_token_here') {
    throw new Error('BEARER_TOKEN is not set in .env');
  }
  return { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
}

// ─── Public: is the cached data still within TTL? ─────────────────────────
export function isCacheValid(): boolean {
  const meta = db
    .prepare('SELECT last_bootstrap_at, ttl_seconds FROM cache_metadata WHERE id = 1')
    .get() as { last_bootstrap_at: string; ttl_seconds: number } | undefined;

  if (!meta) return false;
  const ageSeconds = (Date.now() - new Date(meta.last_bootstrap_at).getTime()) / 1000;
  return ageSeconds < meta.ttl_seconds;
}

// ─── Public: read the singleton cache metadata row ─────────────────────────
export function getCacheMeta() {
  return db
    .prepare('SELECT * FROM cache_metadata WHERE id = 1')
    .get() as {
      segments_cache_timestamp: string;
      last_bootstrap_at: string;
      ttl_seconds: number;
      last_user_watermark: string | null;
    } | undefined;
}

// ─── Internal: fetch and upsert all attributes (with enum_values) ──────────
// ponytail: list endpoint omits enum_values — must fetch detail per attribute.
// 25 attributes = 25 requests, well within rate limits. Not worth optimising.
async function syncAttributes(): Promise<void> {
  const listRes = await fetch(`${API_BASE}/v1/attributes`, { headers: headers() });
  if (!listRes.ok) throw new Error(`GET /v1/attributes failed: ${listRes.status}`);
  const list = await listRes.json() as any[];

  // Fetch detail for each attribute to get enum_values, min, max
  const attrs = await Promise.all(
    list.map(async (a: any) => {
      const r = await fetch(`${API_BASE}/v1/attributes/${a.id}`, { headers: headers() });
      return r.ok ? (await r.json() as any) : a; // fallback to list data on error
    }),
  );

  const upsert = db.prepare(`
    INSERT INTO attributes (id, type, ops, enum_values, min_val, max_val)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      type        = excluded.type,
      ops         = excluded.ops,
      enum_values = excluded.enum_values,
      min_val     = excluded.min_val,
      max_val     = excluded.max_val
  `);

  db.transaction(() => {
    for (const a of attrs) {
      upsert.run(
        a.id,
        a.type,
        JSON.stringify(a.ops),
        a.enum_values ? JSON.stringify(a.enum_values) : null,
        a.min ?? null,
        a.max ?? null,
      );
    }
  })();

  console.log(`[bootstrap] Cached ${attrs.length} attributes (with enum_values)`);
}

// ─── Internal: paginate all users and collect unique segment keys ──────────
// ponytail: sequential pages, not parallel. The dataset fits in one bootstrap
// run comfortably within rate limits. Upgrade path: parallel offset requests
// (the API explicitly supports it) if bootstrap time becomes a bottleneck.
async function syncSegmentsFromUsers(since?: string): Promise<string> {
  // Get max page size from meta endpoint
  const metaRes = await fetch(`${API_BASE}/v1/users/meta`, { headers: headers() });
  if (!metaRes.ok) throw new Error(`GET /v1/users/meta failed: ${metaRes.status}`);
  const { max_page_size, total_users } = await metaRes.json() as { max_page_size: number; total_users: number };

  const pageSize = max_page_size;
  const endpoint = since
    ? `${API_BASE}/v1/users/changes?since=${encodeURIComponent(since)}&limit=${pageSize}`
    : `${API_BASE}/v1/users?limit=${pageSize}`;

  console.log(
    since
      ? `[bootstrap] Incremental sync since ${since}...`
      : `[bootstrap] Full crawl: ~${total_users} users, page size ${pageSize}`,
  );

  const upsertSegment = db.prepare(`
    INSERT INTO segments_catalog (key, sample_count, first_seen_at, last_seen_at)
    VALUES (?, 1, ?, ?)
    ON CONFLICT(key) DO UPDATE SET
      sample_count = sample_count + 1,
      last_seen_at = excluded.last_seen_at
  `);

  const now = new Date().toISOString();
  let offset = 0;
  let latestWatermark = since ?? '';
  let pageCount = 0;

  while (true) {
    // endpoint already contains '?limit=N' so offset always uses '&'
    const url = `${endpoint}&offset=${offset}`;
    const res = await fetch(url, { headers: headers() });

    // 304 Not Modified (ETag): no changes, we're done
    if (res.status === 304) break;
    if (!res.ok) throw new Error(`Users fetch failed at offset ${offset}: ${res.status}`);

    const page = await res.json() as { items: any[]; has_more: boolean };
    const users: any[] = page.items ?? [];
    pageCount++;

    db.transaction(() => {
      for (const user of users) {
        // Track the latest updated_at for the incremental sync watermark
        if (user.updated_at && user.updated_at > latestWatermark) {
          latestWatermark = user.updated_at;
        }
        for (const seg of user.segments ?? []) {
          upsertSegment.run(seg, now, now);
        }
      }
    })();

    if (!page.has_more) break;
    offset += users.length;
  }

  const segCount = (db.prepare('SELECT COUNT(*) as n FROM segments_catalog').get() as any).n;
  console.log(`[bootstrap] ${pageCount} pages processed. ${segCount} unique segments in catalog.`);

  return latestWatermark;
}

// ─── Public: cold bootstrap (full crawl) ──────────────────────────────────
export async function bootstrap(): Promise<void> {
  const traceId = randomUUID();
  const t0 = Date.now();

  if (isCacheValid()) {
    console.log('[bootstrap] Cache is fresh (within TTL). Skipping bootstrap.');
    log({ trace_id: traceId, timestamp: new Date().toISOString(), event: 'bootstrap', cache_hit: true, skipped: true, latency_ms: Date.now() - t0 });
    return;
  }

  console.log('[bootstrap] Cold start — running full bootstrap...');
  const startedAt = new Date().toISOString();

  await syncAttributes();
  const watermark = await syncSegmentsFromUsers();

  db.prepare(`
    INSERT INTO cache_metadata (id, segments_cache_timestamp, last_bootstrap_at, ttl_seconds, last_user_watermark)
    VALUES (1, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      segments_cache_timestamp = excluded.segments_cache_timestamp,
      last_bootstrap_at        = excluded.last_bootstrap_at,
      ttl_seconds              = excluded.ttl_seconds,
      last_user_watermark      = excluded.last_user_watermark
  `).run(startedAt, startedAt, TTL, watermark || null);

  const attrCount = (db.prepare('SELECT COUNT(*) as n FROM attributes').get() as any).n;
  const segCount = (db.prepare('SELECT COUNT(*) as n FROM segments_catalog').get() as any).n;
  console.log(`[bootstrap] Done. ${attrCount} attributes, ${segCount} segments. TTL: ${TTL}s`);
  log({ trace_id: traceId, timestamp: new Date().toISOString(), event: 'bootstrap', cache_hit: false, skipped: false, latency_ms: Date.now() - t0, attr_count: attrCount, seg_count: segCount });
}

// ─── Public: incremental sync (called on validator stale-cache rejection) ──
export async function refreshCache(): Promise<void> {
  const meta = getCacheMeta();

  // Always re-sync attributes (small, fast, no pagination needed)
  await syncAttributes();

  // For segments, use the watermark if we have one, else fall back to full crawl
  const watermark = await syncSegmentsFromUsers(meta?.last_user_watermark ?? undefined);

  // Update the sync timestamp and watermark; keep last_bootstrap_at unchanged
  // so TTL is still based on the original cold bootstrap time (refresh is reactive, not a reset).
  db.prepare(`
    UPDATE cache_metadata
    SET segments_cache_timestamp = ?, last_user_watermark = ?
    WHERE id = 1
  `).run(new Date().toISOString(), watermark || null);

  console.log('[bootstrap] Cache refreshed.');
}
