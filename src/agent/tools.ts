import db from '../db';
import { refreshCache, getCacheMeta } from '../cache/bootstrap';
import { callValidator, isCacheStaleError } from '../validator/client';
import { CachedAttribute, CachedSegment, TreeNode, ValidationError, ValidationResult } from '../types';
import { log } from '../logger';

type ToolResult = unknown;

export const toolDefinitions = [
  {
    type: 'function',
    function: {
      name: 'list_segments',
      description: 'Search known segment keys from the local SQLite cache. Does not call the remote API.',
      parameters: {
        type: 'object',
        properties: { query: { type: 'string' } },
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_attributes',
      description: 'Search cached attribute definitions by id. Does not call the remote API.',
      parameters: {
        type: 'object',
        properties: { query: { type: 'string' } },
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_attribute',
      description: 'Read one cached attribute definition, including operators and enum values when present.',
      parameters: {
        type: 'object',
        properties: { id: { type: 'string' } },
        required: ['id'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'propose_tree',
      description: 'Pre-check and validate a complete decision tree. This is the only chat-time network call.',
      parameters: {
        type: 'object',
        properties: {
          tree: {
            type: 'object',
            description: 'Decision tree using AND/OR, segment, and attribute nodes.',
            additionalProperties: true,
          },
        },
        required: ['tree'],
        additionalProperties: false,
      },
    },
  },
] as const;

export function listSegments(query = ''): CachedSegment[] {
  const q = `%${query.trim()}%`;
  return db.prepare(`
    SELECT key, sample_count
    FROM segments_catalog
    WHERE key LIKE ?
    ORDER BY sample_count DESC, key ASC
    LIMIT 25
  `).all(q) as CachedSegment[];
}

export function searchAttributes(query = ''): CachedAttribute[] {
  const q = `%${query.trim()}%`;
  const rows = db.prepare(`
    SELECT id, type, ops, enum_values, min_val, max_val
    FROM attributes
    WHERE id LIKE ?
    ORDER BY id ASC
    LIMIT 25
  `).all(q) as DbAttribute[];
  return rows.map(parseAttribute);
}

export function getAttribute(id: string): CachedAttribute | null {
  const row = db.prepare(`
    SELECT id, type, ops, enum_values, min_val, max_val
    FROM attributes
    WHERE id = ?
  `).get(id) as DbAttribute | undefined;
  return row ? parseAttribute(row) : null;
}

export async function proposeTree(tree: TreeNode, traceId?: string): Promise<ValidationResult & { tree?: TreeNode }> {
  const t0 = Date.now();
  const localErrors = localPreCheck(tree);
  if (localErrors.length) return { ok: false, errors: localErrors, warnings: [] };

  let meta = getCacheMeta();
  if (!meta) {
    return {
      ok: false,
      errors: [{ path: '$', code: 'CacheNotReady', message: 'Cache is empty. Run bootstrap before validating trees.' }],
      warnings: [],
    };
  }

  let cacheHit = true;
  let result = await callValidator(tree, meta.segments_cache_timestamp);
  if (!result.ok && isCacheStaleError(result.errors)) {
    cacheHit = false;
    await refreshCache();
    meta = getCacheMeta();
    result = await callValidator(tree, meta?.segments_cache_timestamp ?? '');
  }

  if (traceId) {
    log({ trace_id: traceId, timestamp: new Date().toISOString(), event: 'propose_tree', latency_ms: Date.now() - t0, cache_hit: cacheHit, ok: result.ok });
  }

  return { ...result, tree: result.ok ? tree : undefined };
}

export async function runTool(name: string, rawArguments: string, traceId?: string): Promise<ToolResult> {
  const args = JSON.parse(rawArguments || '{}') as Record<string, unknown>;
  switch (name) {
    case 'list_segments':
      return { segments: listSegments(String(args.query ?? '')) };
    case 'search_attributes':
      return { attributes: searchAttributes(String(args.query ?? '')) };
    case 'get_attribute': {
      const id = String(args.id ?? '');
      return { attribute: id ? getAttribute(id) : null };
    }
    case 'propose_tree':
      return proposeTree(args.tree as TreeNode, traceId);
    default:
      return { ok: false, errors: [{ path: '$', code: 'UnknownTool', message: `Unknown tool: ${name}` }] };
  }
}

type DbAttribute = {
  id: string;
  type: CachedAttribute['type'];
  ops: string;
  enum_values: string | null;
  min_val: number | null;
  max_val: number | null;
};

function parseAttribute(row: DbAttribute): CachedAttribute {
  return {
    id: row.id,
    type: row.type,
    ops: JSON.parse(row.ops),
    enum_values: row.enum_values ? JSON.parse(row.enum_values) : undefined,
    min_val: row.min_val ?? undefined,
    max_val: row.max_val ?? undefined,
  };
}

function localPreCheck(tree: TreeNode): ValidationError[] {
  return checkNode(tree, '$');
}

function checkNode(node: unknown, path: string): ValidationError[] {
  if (!node || typeof node !== 'object') {
    return [{ path, code: 'InvalidNode', message: 'Tree node must be an object.' }];
  }

  const n = node as Record<string, unknown>;
  if (n.type === 'AND' || n.type === 'OR') {
    if (!Array.isArray(n.children) || n.children.length === 0) {
      return [{ path: `${path}.children`, code: 'InvalidChildren', message: `${n.type} nodes need at least one child.` }];
    }
    return n.children.flatMap((child, i) => checkNode(child, `${path}.children[${i}]`));
  }

  if (n.type === 'segment') {
    if (typeof n.key !== 'string' || !n.key.trim()) {
      return [{ path: `${path}.key`, code: 'InvalidSegment', message: 'Segment node needs a non-empty key.' }];
    }
    const exists = db.prepare('SELECT 1 FROM segments_catalog WHERE key = ?').get(n.key);
    if (exists) return [];
    const suggestions = listSegments(n.key.split('_')[0] ?? '').map(s => s.key).slice(0, 5);
    return [{
      path: `${path}.key`,
      code: 'UnknownSegment',
      message: `Segment '${n.key}' is not in the local cache.${suggestions.length ? ` Did you mean: ${suggestions.join(', ')}?` : ''}`,
    }];
  }

  if (n.type === 'attribute') {
    if (typeof n.attribute !== 'string' || !n.attribute.trim()) {
      return [{ path: `${path}.attribute`, code: 'InvalidAttribute', message: 'Attribute node needs a non-empty attribute id.' }];
    }
    const attr = getAttribute(n.attribute);
    if (!attr) {
      const suggestions = searchAttributes(n.attribute).map(a => a.id).slice(0, 5);
      return [{
        path: `${path}.attribute`,
        code: 'UnknownAttribute',
        message: `Attribute '${n.attribute}' is not in the local cache.${suggestions.length ? ` Did you mean: ${suggestions.join(', ')}?` : ''}`,
      }];
    }
    if (typeof n.operator !== 'string' || !attr.ops.includes(n.operator)) {
      return [{
        path: `${path}.operator`,
        code: 'InvalidOperator',
        message: `Operator '${String(n.operator)}' is not allowed for ${attr.id}. Use one of: ${attr.ops.join(', ')}.`,
      }];
    }
    if (attr.enum_values && !enumValueMatches(attr.enum_values, n.value)) {
      return [{
        path: `${path}.value`,
        code: 'InvalidEnumValue',
        message: `Value '${String(n.value)}' is not allowed for ${attr.id}. Use one of: ${attr.enum_values.join(', ')}.`,
      }];
    }
    return [];
  }

  return [{ path: `${path}.type`, code: 'InvalidNodeType', message: `Unknown node type '${String(n.type)}'.` }];
}

function enumValueMatches(allowed: string[], value: unknown): boolean {
  return Array.isArray(value)
    ? value.every(v => typeof v === 'string' && allowed.includes(v))
    : typeof value === 'string' && allowed.includes(value);
}
