import db from '../src/db';
import { ConversationStatus } from '../src/types';
import { createConversation, getConversation } from '../src/agent/loop';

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

const id = `check_${Date.now()}`;

try {
  createConversation(id);
  const convo = getConversation(id);

  assert(convo.id === id, 'createConversation() writes a conversation row');
  assert(convo.status === ConversationStatus.ACTIVE, 'new conversation starts active');
  assert(convo.messages.length === 0, 'new conversation starts with empty message history');
  assert(convo.tree_draft === null, 'new conversation starts without a tree draft');
} finally {
  db.prepare('DELETE FROM conversations WHERE id = ?').run(id);
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
