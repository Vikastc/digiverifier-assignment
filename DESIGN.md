# Design Document — Decision Tree Agent

## Problem

Build a chat-based AI agent that helps a user express boolean targeting logic (segments, attribute predicates, AND/OR combinators) as a validated JSON decision tree, then submit it.

---

## Key Design Decisions

### 1. SQLite for persistence — not in-memory, not a hosted DB

**Why SQLite:** The acceptance test explicitly requires restart/resume: kill the process, restart it, and the conversation history, tree draft, and segment/attribute cache must all survive. SQLite is the smallest possible persistent store with zero extra infrastructure. A hosted DB (Postgres, Redis) would require infra. An in-memory store fails the restart test.

**WAL mode** is enabled because our access pattern is one writer (bootstrap, agent turns) and many reads (tool calls per turn). WAL never blocks readers.

**Messages stored as a JSON blob** — not a normalized table. The OpenAI SDK message history is a deeply nested structure with FK relationships between tool call IDs and tool result messages. Normalizing it would require implementing a bespoke ORM for a structure that is read once per turn, deserialized, and passed directly to the SDK. At 20–50 messages per conversation, the blob approach is correct.

---

### 2. Raw OpenAI SDK — not the OpenAI Agents SDK

The Agents JS SDK was considered and rejected:

- **Loop control**: The SDK's `run()` manages the tool-dispatch loop internally. The stale-cache retry pattern (detect `UnknownSegment` → refresh → retry validator) needs to be interceptable between tool calls. With the Agents SDK this logic must be buried inside `propose_tree`'s execute function rather than at the clean seam the raw loop provides.
- **Zero benefit for this scope**: The SDK earns its keep with multi-agent orchestration and handoffs. This project has one agent, four tools, one conversation — the SDK adds overhead with no payoff.
- **Unnecessary dependencies**: The Agents SDK requires Zod for tool schemas. The raw SDK takes plain JSON Schema objects.
- **Session management**: `MemorySession` is in-memory. Restart/resume requires SQLite persistence, which we own entirely.

---

### 3. The "0 requests to /v1/users during chat" guarantee is structural, not prompt-based

The LLM is given exactly four tools:

```
list_segments(query?)      → SQLite only
search_attributes(query?)  → SQLite only
get_attribute(id)          → SQLite only
propose_tree(tree)         → local pre-check + POST /v1/validate
```

There is no `fetch_users` tool. The model cannot call `/v1/users` because no tool surfaces it. This is enforced by the system architecture, not by instructions in the system prompt.

---

### 4. Staleness / Reactive Cache Refresh

The validator server can know about segments or attributes that our local cache doesn't (e.g. if new users were added after our last bootstrap). The pattern:

1. `propose_tree` calls `POST /v1/validate` with the current `segments_cache_timestamp`.
2. If the response contains `UnknownSegment` or `UnknownAttribute` errors, those are not surfaced to the user yet.
3. Instead, an incremental sync (`GET /v1/users/changes?since=<watermark>`) is triggered.
4. Validation is retried once with the refreshed timestamp.
5. Only if the second attempt still fails do we return the errors to the agent for the user to see.

This is a targeted repair, not a full re-bootstrap. It costs ~1 extra API call per stale event, not 5 pages × 1,000 users.

---

### 5. No streaming

Claude/GPT can take 2–5 seconds to respond. The UI shows a three-dot animated typing indicator immediately on send, so the user knows the agent is working. SSE/streaming was considered and intentionally skipped:

- The backend tool-calling loop runs multiple LLM calls per turn (up to 8 rounds). Streaming partial responses mid-loop is UX-confusing — the user would see raw tool call JSON interleaved with prose.
- Streaming adds a non-trivial backend state machine and a frontend incremental-update state machine. For a turn-based chat interface the added complexity is not justified.
- The typing indicator eliminates the perception of being frozen without the complexity.

---

### 6. Local pre-check before network

`propose_tree` runs a local structural validation before touching the network:

- AND/OR nodes must have at least one child
- Segment nodes must have a non-empty `key` that exists in the local `segments_catalog`
- Attribute nodes must reference a known attribute ID, use a valid operator for that type, and (if the attribute has `enum_values`) use a valid enum value

Errors caught locally never leave the server. This saves one network round-trip per obvious mistake and gives the agent deterministic, consistent error messages to reason about.

---

## Real API Discoveries (Spec Deviations)

| Spec said | Reality |
|-----------|---------|
| Error codes like `UNKNOWN_SEGMENT` | Actual: `UnknownSegment` (PascalCase) |
| Success response: `{ ok, errors, warnings }` | Actual on `ok:true`: just `{ ok: true }` — fields omitted |
| `enum_values` on list endpoint | Only on detail endpoint `GET /v1/attributes/{id}` |
| Example operator `==` | Real API uses `=` (single equals) |

All four were caught by running smoke tests against the live API before building the agent layer.

---

## SQLite Schema

```sql
attributes          -- 25 rows: id, type, ops (JSON), enum_values (JSON), min_val, max_val
segments_catalog    -- 118 rows: key, sample_count, first_seen_at, last_seen_at
cache_metadata      -- 1 row (singleton): timestamps, TTL, watermark for incremental sync
conversations       -- 1 row per session: messages (JSON blob), tree_draft (JSON), status
```

---

## Bootstrap Strategy

| Scenario | Action | Cost |
|----------|--------|------|
| Cold start (no DB) | Full bootstrap: 1 meta call + 25 attr detail calls + 5 user pages | ~31 requests |
| Warm restart (within TTL) | Skip entirely | 0 requests |
| Warm restart (TTL expired) | Incremental sync via `GET /v1/users/changes?since=<watermark>` | 1–N requests |
| Validator returns stale-cache error | Targeted incremental refresh + retry | ~1–2 requests |
