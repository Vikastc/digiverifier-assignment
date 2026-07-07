import { getAttribute, listSegments, proposeTree, searchAttributes } from '../src/agent/tools';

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

async function main() {
  const segments = listSegments('email');
  assert(segments.some(s => s.key === 'email_verified'), 'listSegments() reads cached segments');

  const attrs = searchAttributes('country');
  assert(attrs.some(a => a.id === 'country'), 'searchAttributes() reads cached attributes');

  const country = getAttribute('country');
  assert(country?.ops.includes('=') === true, 'getAttribute() parses operators');
  assert(country?.enum_values?.includes('IN') === true, 'getAttribute() parses enum_values');

  const badSegment = await proposeTree({ type: 'segment', key: '__missing_segment__' });
  assert(badSegment.ok === false, 'proposeTree() rejects unknown segment locally');
  assert(badSegment.errors[0]?.code === 'UnknownSegment', 'proposeTree() returns local segment error');

  const badOperator = await proposeTree({ type: 'attribute', attribute: 'country', operator: '==', value: 'IN' });
  assert(badOperator.ok === false, 'proposeTree() rejects invalid operator locally');
  assert(badOperator.errors[0]?.code === 'InvalidOperator', 'proposeTree() returns local operator error');

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch(e => { console.error(e); process.exit(1); });
