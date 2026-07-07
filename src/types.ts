// ─── Conversation lifecycle ────────────────────────────────────────────────
export const ConversationStatus = {
  ACTIVE: 'active',
  VALIDATED: 'validated',
  SUBMITTED: 'submitted',
} as const;
export type ConversationStatus = typeof ConversationStatus[keyof typeof ConversationStatus];

// ─── Attribute definitions ─────────────────────────────────────────────────
// Types as returned by the real /v1/attributes endpoint
export type AttributeType = 'number' | 'string' | 'boolean' | 'datetime' | 'array' | 'object';

export interface CachedAttribute {
  id: string;
  type: AttributeType;
  ops: string[];         // stored as JSON text in DB, parsed on read
  enum_values?: string[];
  min_val?: number;
  max_val?: number;
}

// ─── Segment ───────────────────────────────────────────────────────────────
export interface CachedSegment {
  key: string;
  sample_count: number;
}

// ─── Decision tree nodes ───────────────────────────────────────────────────
export interface SegmentNode {
  type: 'segment';
  key: string;
}

export interface AttributeNode {
  type: 'attribute';
  attribute: string;
  operator: string;
  value: string | number | boolean;
}

export interface BooleanNode {
  type: 'AND' | 'OR';
  children: TreeNode[];
}

export type TreeNode = SegmentNode | AttributeNode | BooleanNode;

// ─── Validator API ─────────────────────────────────────────────────────────
export interface ValidationError {
  path: string;
  code: string;
  message: string;
}

export interface ValidationResult {
  ok: boolean;
  errors: ValidationError[];
  warnings: string[];
}

// Error codes from the Validator that signal a stale local cache
// (triggers a targeted refresh + one retry, not a user-facing error)
// ponytail: real API uses PascalCase — spec example showed SCREAMING_SNAKE which is wrong.
export const STALE_CACHE_CODES = new Set(['UnknownSegment', 'UnknownAttribute']);

// ─── Cache metadata ────────────────────────────────────────────────────────
export interface CacheMeta {
  segments_cache_timestamp: string;
  last_bootstrap_at: string;
  ttl_seconds: number;
  last_user_watermark?: string;
}
