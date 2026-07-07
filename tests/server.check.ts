import { Readable, Writable } from 'stream';
import express from 'express';
import { createApp } from '../src/index';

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
  const app = createApp();

  const status = await request(app, 'GET', '/api/bootstrap/status') as {
    ready: boolean;
    attrCount: number;
    segCount: number;
  };
  assert(status.ready, 'GET /api/bootstrap/status reports ready cache');
  assert(status.attrCount > 0, 'bootstrap status includes attrCount');
  assert(status.segCount > 0, 'bootstrap status includes segCount');

  const created = await request(app, 'POST', '/api/conversations') as { id: string };
  assert(Boolean(created.id), 'POST /api/conversations creates an id');

  const conversation = await request(app, 'GET', `/api/conversations/${created.id}`) as {
    id: string;
    messages: unknown[];
    status: string;
  };
  assert(conversation.id === created.id, 'GET /api/conversations/:id loads the row');
  assert(conversation.messages.length === 0, 'new API conversation has empty messages');
  assert(conversation.status === 'active', 'new API conversation is active');

  const badMessage = await request(app, 'POST', `/api/conversations/${created.id}/messages`, { userMessage: '' });
  assert(badMessage.statusCode === 400, 'POST /messages rejects empty userMessage');

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch(e => { console.error(e); process.exit(1); });

function request(app: express.Express, method: string, url: string, body?: unknown): Promise<any> {
  const payload = body === undefined ? '' : JSON.stringify(body);
  const req = new Readable({ read() {} }) as any;
  req.url = url;
  req.method = method;
  req.headers = payload
    ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload).toString() }
    : {};
  req.push(payload);
  req.push(null);

  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    const res = new Writable({
      write(chunk, _enc, cb) {
        chunks.push(Buffer.from(chunk));
        cb();
      },
    }) as any;
    res.statusCode = 200;
    res.headers = {};
    res.setHeader = (key: string, value: string) => { res.headers[key.toLowerCase()] = value; };
    res.getHeader = (key: string) => res.headers[key.toLowerCase()];
    res.removeHeader = (key: string) => { delete res.headers[key.toLowerCase()]; };
    res.end = (chunk?: Buffer | string) => {
      if (chunk) chunks.push(Buffer.from(chunk));
      const text = Buffer.concat(chunks).toString();
      try {
        resolve({ statusCode: res.statusCode, ...(text ? JSON.parse(text) : {}) });
      } catch (e) {
        reject(e);
      }
      return res;
    };
    (app as any).handle(req, res, reject);
  });
}
