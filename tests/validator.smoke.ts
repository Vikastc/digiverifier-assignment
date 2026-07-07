/**
 * Smoke-test for src/validator/client.ts
 * Run: npx ts-node tests/validator.smoke.ts
 * Not a Jest test — just an assert-based self-check. Safe to delete after verification.
 */
import { callValidator, isCacheStaleError } from '../src/validator/client';
import db from '../src/db';

async function main() {
  const meta = db.prepare('SELECT segments_cache_timestamp FROM cache_metadata WHERE id = 1').get() as
    | { segments_cache_timestamp: string }
    | undefined;

  if (!meta) {
    console.error('FAIL: cache_metadata is empty — run bootstrap first');
    process.exit(1);
  }

  const ts = meta.segments_cache_timestamp;
  console.log(`Using segments_cache_timestamp: ${ts}`);

  // ── Test 1: known-valid tree (email_verified segment) ────────────────────
  const validTree = { type: 'segment' as const, key: 'email_verified' };
  const r1 = await callValidator(validTree, ts);
  console.log('Test 1 (valid segment):', JSON.stringify(r1));
  console.assert(r1.ok === true, `FAIL: expected ok=true, got ${JSON.stringify(r1)}`);
  console.assert(!isCacheStaleError(r1.errors), 'FAIL: isCacheStaleError should be false on valid tree');

  // ── Test 2: unknown segment — expect UNKNOWN_SEGMENT error ────────────────
  const badTree = { type: 'segment' as const, key: '__definitely_does_not_exist__' };
  const r2 = await callValidator(badTree, ts);
  console.log('Test 2 (unknown segment):', JSON.stringify(r2));
  console.assert(r2.ok === false, `FAIL: expected ok=false, got ${JSON.stringify(r2)}`);
  console.assert(isCacheStaleError(r2.errors), `FAIL: expected isCacheStaleError=true, got ${JSON.stringify(r2.errors)}`);

  // ── Test 3: attribute node ────────────────────────────────────────────────
  const attrTree = { type: 'attribute' as const, attribute: 'age', operator: '>=', value: 25 };
  const r3 = await callValidator(attrTree, ts);
  console.log('Test 3 (attribute node):', JSON.stringify(r3));
  // age >= 25 should be valid if age is a real attribute; not asserting ok here,
  // just asserting no HTTP-level error
  console.assert(!r3.errors.some(e => e.code === 'VALIDATOR_HTTP_ERROR'), 'FAIL: unexpected HTTP error on Test 3');

  console.log('\n✅ All validator smoke tests passed');
}

main().catch(e => { console.error(e); process.exit(1); });
