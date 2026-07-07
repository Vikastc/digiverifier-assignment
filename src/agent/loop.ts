import OpenAI from 'openai';
import { randomUUID } from 'crypto';
import db from '../db';
import { ConversationStatus, TreeNode } from '../types';
import { SYSTEM_PROMPT } from './prompts';
import { runTool, toolDefinitions } from './tools';
import { log } from '../logger';

type Message = OpenAI.Chat.Completions.ChatCompletionMessageParam;

type ConversationRow = {
  id: string;
  messages: string;
  tree_draft: string | null;
  status: ConversationStatus;
};

export type AgentTurnResult = {
  reply: string;
  tree_draft: TreeNode | null;
  status: ConversationStatus;
};

const MODEL = process.env.OPENAI_MODEL ?? 'gpt-4.1';
const MAX_TOOL_ROUNDS = 8;

let openai: OpenAI | null = null;

export function createConversation(id: string): void {
  db.prepare(`
    INSERT INTO conversations (id, messages, tree_draft, status, updated_at)
    VALUES (?, '[]', NULL, ?, ?)
  `).run(id, ConversationStatus.ACTIVE, new Date().toISOString());
}

export function getConversation(id: string) {
  const row = getConversationRow(id);
  return {
    id: row.id,
    messages: JSON.parse(row.messages) as Message[],
    tree_draft: row.tree_draft ? JSON.parse(row.tree_draft) as TreeNode : null,
    status: row.status,
  };
}

export async function runAgentTurn(conversationId: string, userMessage: string): Promise<AgentTurnResult> {
  const traceId = randomUUID();
  const t0 = Date.now();
  const row = getConversationRow(conversationId);
  const messages = JSON.parse(row.messages) as Message[];
  let treeDraft = row.tree_draft ? JSON.parse(row.tree_draft) as TreeNode : null;
  let status: ConversationStatus = row.status;

  messages.push({ role: 'user', content: userMessage });
  persistConversation(conversationId, messages, treeDraft, status); // save user turn before network call

  let toolRounds = 0;
  for (let i = 0; i < MAX_TOOL_ROUNDS; i++) {
    const completion = await getOpenAI().chat.completions.create({
      model: MODEL,
      messages: [{ role: 'system', content: SYSTEM_PROMPT }, ...messages],
      tools: [...toolDefinitions] as OpenAI.Chat.Completions.ChatCompletionTool[],
      tool_choice: 'auto',
    });

    const message = completion.choices[0]?.message;
    if (!message) throw new Error('OpenAI returned no message');

    messages.push(message as Message);

    if (!message.tool_calls?.length) {
      const reply = typeof message.content === 'string' ? message.content : '';
      persistConversation(conversationId, messages, treeDraft, status);
      log({ trace_id: traceId, timestamp: new Date().toISOString(), event: 'agent_turn', conversation_id: conversationId, latency_ms: Date.now() - t0, tool_rounds: toolRounds, status });
      return { reply, tree_draft: treeDraft, status };
    }

    toolRounds++;
    for (const call of message.tool_calls) {
      if (call.type !== 'function') continue;

      const result = await runTool(call.function.name, call.function.arguments, traceId);
      messages.push({
        role: 'tool',
        tool_call_id: call.id,
        content: JSON.stringify(result),
      });

      if (call.function.name === 'propose_tree' && isValidatedTreeResult(result)) {
        treeDraft = result.tree;
        status = ConversationStatus.VALIDATED;
      }
    }
  }

  const reply = 'I need to simplify the request before validating. Please restate the targeting rule in one sentence.';
  messages.push({ role: 'assistant', content: reply });
  persistConversation(conversationId, messages, treeDraft, status);
  log({ trace_id: traceId, timestamp: new Date().toISOString(), event: 'agent_turn', conversation_id: conversationId, latency_ms: Date.now() - t0, tool_rounds: toolRounds, status, max_rounds_hit: true });
  return { reply, tree_draft: treeDraft, status };
}

function getConversationRow(id: string): ConversationRow {
  const row = db.prepare(`
    SELECT id, messages, tree_draft, status
    FROM conversations
    WHERE id = ?
  `).get(id) as ConversationRow | undefined;

  if (!row) throw new Error(`Conversation not found: ${id}`);
  return row;
}

function persistConversation(
  id: string,
  messages: Message[],
  treeDraft: TreeNode | null,
  status: ConversationStatus,
): void {
  db.prepare(`
    UPDATE conversations
    SET messages = ?, tree_draft = ?, status = ?, updated_at = ?
    WHERE id = ?
  `).run(
    JSON.stringify(messages),
    treeDraft ? JSON.stringify(treeDraft) : null,
    status,
    new Date().toISOString(),
    id,
  );
}

function isValidatedTreeResult(result: unknown): result is { ok: true; tree: TreeNode } {
  return Boolean(
    result
    && typeof result === 'object'
    && (result as { ok?: unknown }).ok === true
    && (result as { tree?: unknown }).tree,
  );
}

function getOpenAI(): OpenAI {
  if (!process.env.OPENAI_API_KEY) {
    throw new Error('OPENAI_API_KEY must be set before running the agent loop');
  }
  openai ??= new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
  return openai;
}
