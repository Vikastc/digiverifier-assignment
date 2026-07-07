# Decision Tree Agent

A chat-based AI agent that helps you build boolean targeting trees for marketing campaigns, feature flags, and A/B tests — validated by a remote Validator API before submission.

## Quick Start

```bash
# 1. Install dependencies
make setup

# 2. Add your credentials
cp .env.example .env
# Edit .env: fill in BEARER_TOKEN and OPENAI_API_KEY

# 3. Run (backend + frontend together)
make run
```

Open **http://localhost:3000** in your browser.

## Environment Variables

| Variable | Required | Description |
|----------|----------|-------------|
| `BEARER_TOKEN` | ✅ | Token for the remote Decision Tree API |
| `OPENAI_API_KEY` | ✅ | OpenAI key for the agent |
| `OPENAI_MODEL` | optional | Model to use (default: `gpt-5.4-mini`) |
| `API_BASE_URL` | optional | Remote API base URL |
| `PORT` | optional | Backend port (default: `3001`) |
| `DB_PATH` | optional | SQLite path (default: `./data/db.sqlite`) |
| `CACHE_TTL_SEC` | optional | Cache lifetime in seconds (default: `3600`) |

## Running Tests

```bash
make test
```

Runs three offline self-checks (no network required after first bootstrap):
- `bootstrap.check.ts` — cache TTL, restart/resume, incremental sync
- `tools.check.ts` — list_segments, get_attribute, localPreCheck
- `loop.check.ts` — conversation create/read, message persistence

## How It Works

1. On startup the backend **bootstraps** once: fetches all 25 attribute definitions and paginates 5,000 users to discover 118 unique segment keys. Results are stored in SQLite and survive process restarts.
2. The frontend chat sends your messages to the backend, which runs an **OpenAI tool-calling loop**.
3. The agent uses four tools — all SQLite-only except `propose_tree` — so zero `/v1/users` calls happen during chat.
4. When `propose_tree` is called the agent sends the tree to `POST /v1/validate`. If the validator returns an `UnknownSegment` / `UnknownAttribute` error, the cache is refreshed and validation is retried once automatically.
5. Once the validator returns `ok: true`, the **Submit** button unlocks. Clicking it writes `final_tree.json` and `validation_report.json` to the project root.

## Output Artifacts

| File | Description |
|------|-------------|
| `final_tree.json` | The validated decision tree |
| `validation_report.json` | Clean validator response (`ok`, `errors`, `warnings`) |

## Project Structure

```
src/
  types.ts          — shared TypeScript types
  db.ts             — SQLite singleton (WAL mode, 4 tables)
  cache/
    bootstrap.ts    — cold bootstrap, TTL check, incremental sync
  validator/
    client.ts       — POST /v1/validate wrapper
  agent/
    prompts.ts      — system prompt
    tools.ts        — 4 LLM tools + localPreCheck
    loop.ts         — OpenAI tool-calling loop, conversation persistence
  index.ts          — Express server (port 3001)
web/
  src/
    App.tsx         — React UI (chat panel + tree preview)
    index.css       — Vanilla CSS design system
tests/
  bootstrap.check.ts
  tools.check.ts
  loop.check.ts
```
