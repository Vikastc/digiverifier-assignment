import fs from 'fs';
import path from 'path';

const LOG_PATH = path.resolve(process.env.LOG_PATH ?? './events.log');

export interface LogEvent {
  trace_id: string;
  timestamp: string;
  event: string;
  latency_ms?: number;
  cache_hit?: boolean;
  [key: string]: unknown;
}

/**
 * Append one JSON-L line to events.log.
 * Synchronous write — log volume is low (one line per agent turn) so this is fine.
 * ponytail: upgrade to async stream if log volume grows beyond ~1k events/sec.
 */
export function log(event: LogEvent): void {
  try {
    fs.appendFileSync(LOG_PATH, JSON.stringify(event) + '\n');
  } catch {
    // Never let logging crash the app.
  }
}
