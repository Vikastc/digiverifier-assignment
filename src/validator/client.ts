import dotenv from 'dotenv';
import { TreeNode, ValidationError, ValidationResult, STALE_CACHE_CODES } from '../types';

dotenv.config();

const API_BASE = process.env.API_BASE_URL ?? '';
const TOKEN    = process.env.BEARER_TOKEN ?? '';

if (!API_BASE || !TOKEN) {
  throw new Error('API_BASE_URL and BEARER_TOKEN must be set in environment');
}

/**
 * POST /v1/validate
 * The ONLY network call in the agent hot path.
 * segmentsCacheTimestamp is the value stored in cache_metadata; the server
 * uses it to detect whether our segment catalog is stale.
 */
export async function callValidator(
  tree: TreeNode,
  segmentsCacheTimestamp: string,
): Promise<ValidationResult> {
  const body = JSON.stringify({
    tree,
    segments_cache_timestamp: segmentsCacheTimestamp,
  });

  const res = await fetch(`${API_BASE}/v1/validate`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${TOKEN}`,
    },
    body,
  });

  if (!res.ok) {
    // 4xx/5xx from the validator — surface as a structured error, not a throw.
    // The agent loop can then decide whether to retry or surface to the user.
    const text = await res.text().catch(() => res.statusText);
    return {
      ok: false,
      errors: [{ path: '', code: 'VALIDATOR_HTTP_ERROR', message: `HTTP ${res.status}: ${text}` }],
      warnings: [],
    };
  }

  const json = await res.json() as Partial<ValidationResult>;
  // ponytail: API omits errors/warnings keys when ok=true; normalise so callers never see undefined.
  return {
    ok:       json.ok ?? false,
    errors:   json.errors   ?? [],
    warnings: json.warnings ?? [],
  };
}

/**
 * Returns true if any error code signals that our local cache is behind the
 * server's view of the world (unknown segment or attribute).
 * Used by propose_tree to decide whether to refresh and retry.
 */
export function isCacheStaleError(errors: ValidationError[] | undefined): boolean {
  return (errors ?? []).some(e => STALE_CACHE_CODES.has(e.code));
}
