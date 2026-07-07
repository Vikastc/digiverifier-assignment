import dotenv from "dotenv";
import express, { Request, Response } from "express";
import fs from "fs";
import path from "path";
import { randomUUID } from "crypto";
import db from "./db";
import { bootstrap } from "./cache/bootstrap";
import {
  createConversation,
  getConversation,
  runAgentTurn,
} from "./agent/loop";
import { proposeTree } from "./agent/tools";
import { ConversationStatus, TreeNode } from "./types";

dotenv.config();

const PORT = Number(process.env.PORT ?? 3001);

export function createApp() {
  const app = express();
  app.use(express.json({ limit: "1mb" }));

  app.get("/api/bootstrap/status", (_req, res) => {
    res.json({
      ready: cacheCount("attributes") > 0 && cacheCount("segments_catalog") > 0,
      attrCount: cacheCount("attributes"),
      segCount: cacheCount("segments_catalog"),
    });
  });

  app.post("/api/conversations", (_req, res) => {
    const id = randomUUID();
    createConversation(id);
    res.status(201).json({ id });
  });

  app.get("/api/conversations/:id", (req, res) => {
    const conversation = getConversation(req.params.id);
    res.json(conversation);
  });

  app.post("/api/conversations/:id/messages", async (req, res) => {
    const userMessage =
      typeof req.body?.userMessage === "string"
        ? req.body.userMessage.trim()
        : "";
    if (!userMessage) {
      res.status(400).json({ error: "userMessage is required" });
      return;
    }

    const result = await runAgentTurn(req.params.id, userMessage);
    res.json(result);
  });

  app.post("/api/conversations/:id/submit", async (req, res) => {
    const conversation = getConversation(req.params.id);
    if (!conversation.tree_draft) {
      res.status(400).json({
        ok: false,
        error: "No validated tree draft exists for this conversation.",
      });
      return;
    }

    const validation = await proposeTree(conversation.tree_draft);
    if (!validation.ok) {
      res.status(400).json({ ok: false, validation });
      return;
    }

    writeJsonArtifact("final_tree.json", conversation.tree_draft);
    // ponytail: strip the `tree` field proposeTree appends — validation_report should be a clean validator response.
    const { tree: _t, ...report } = validation;
    writeJsonArtifact("validation_report.json", report);
    db.prepare(
      `
      UPDATE conversations
      SET status = ?, updated_at = ?
      WHERE id = ?
    `,
    ).run(
      ConversationStatus.SUBMITTED,
      new Date().toISOString(),
      req.params.id,
    );

    res.json({ ok: true, final_tree: conversation.tree_draft, validation });
  });

  app.use((err: unknown, _req: Request, res: Response, _next: unknown) => {
    const message =
      err instanceof Error ? err.message : "Internal server error";
    const status = message.startsWith("Conversation not found") ? 404 : 500;
    res.status(status).json({ error: message });
  });

  return app;
}

function cacheCount(table: "attributes" | "segments_catalog"): number {
  return (
    db.prepare(`SELECT COUNT(*) as n FROM ${table}`).get() as { n: number }
  ).n;
}

function writeJsonArtifact(name: string, value: unknown): void {
  fs.writeFileSync(path.resolve(name), `${JSON.stringify(value, null, 2)}\n`);
}

if (require.main === module) {
  bootstrap()
    .then(() => {
      createApp().listen(PORT, () => {
        console.log(`[server] Listening on http://localhost:${PORT}`);
      });
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
