// Simple {{$.path}} interpolation for workflow step inputs.
//
// Supported syntax:
//   {{$.initial.foo}}            -> state.initial.foo
//   {{$.step1}}                  -> state.step1 (full value)
//   {{$.step1.outputs.raw.x}}    -> nested property access
//   {{$.step3.approved}}         -> nested property access
//
// The path uses dot-separated keys. Numeric keys are supported (array index
// via dot notation: {{$.items.0.name}}). This is deliberately conservative:
// NO arbitrary JS eval, NO function calls, NO arithmetic.
//
// Rules:
//   - String values: every {{$.X}} is replaced by the resolved value.
//     If the entire string IS a single {{$.X}} expression and the resolved
//     value is not a string, the non-string value is returned as-is (so a
//     JSON object passed between steps stays a JSON object, not "[object Object]").
//   - Objects/arrays: recursively interpolated.
//   - Primitives: returned unchanged.

export type State = Record<string, unknown>;

const INTERP_RE = /\{\{\s*\$\.([^}]+?)\s*\}\}/g;
// Matches a string that is ENTIRELY one {{$.X}} expression with no extras.
const WHOLE_RE = /^\s*\{\{\s*\$\.([^}]+?)\s*\}\}\s*$/;

/**
 * Resolve a dot-separated path against the state.
 * Returns undefined if any segment is missing.
 */
export function resolvePath(state: State, path: string): unknown {
  const parts = path.split('.').map((p) => p.trim()).filter((p) => p.length > 0);
  let cur: unknown = state;
  for (const part of parts) {
    if (cur == null) return undefined;
    if (Array.isArray(cur)) {
      const idx = Number(part);
      if (!Number.isInteger(idx)) return undefined;
      cur = cur[idx];
      continue;
    }
    if (typeof cur === 'object') {
      cur = (cur as Record<string, unknown>)[part];
      continue;
    }
    return undefined;
  }
  return cur;
}

/**
 * Recursively interpolate {{$.X}} references in a value against the state.
 */
export function interpolate(value: unknown, state: State): unknown {
  if (value == null) return value;

  if (typeof value === 'string') {
    // If the entire string is a single {{$.X}} expression, return the raw
    // resolved value (preserves type).
    const whole = value.match(WHOLE_RE);
    if (whole) {
      const resolved = resolvePath(state, whole[1]);
      return resolved;
    }
    // Otherwise replace each occurrence with its stringified value.
    return value.replace(INTERP_RE, (_, path: string) => {
      const resolved = resolvePath(state, path);
      if (resolved == null) return '';
      if (typeof resolved === 'string') return resolved;
      try {
        return JSON.stringify(resolved);
      } catch {
        return String(resolved);
      }
    });
  }

  if (Array.isArray(value)) {
    return value.map((item) => interpolate(item, state));
  }

  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = interpolate(v, state);
    }
    return out;
  }

  return value;
}

/**
 * Evaluate a conditional string (post-interpolation).
 * Supported forms:
 *   "X === Y"   -> strict equality
 *   "X !== Y"   -> strict inequality
 *   "X"         -> truthy check
 *
 * X and Y are JSON literals (true/false/null/numbers/strings) or bare strings
 * that are compared as strings. This is NOT a full expression parser.
 */
export function evaluateCondition(condition: string, state: State): boolean {
  // Interpolate first so {{$.stepN.approved}} becomes a concrete value.
  const interpolated = interpolate(condition, state);
  if (typeof interpolated !== 'string') {
    return Boolean(interpolated);
  }
  const expr = interpolated.trim();
  if (expr === '') return false;

  // Strict equality / inequality
  const eqMatch = expr.match(/^(.+?)\s*(===|!==)\s*(.+)$/);
  if (eqMatch) {
    const [, leftRaw, op, rightRaw] = eqMatch;
    const left = parseLiteral(leftRaw.trim());
    const right = parseLiteral(rightRaw.trim());
    return op === '===' ? left === right : left !== right;
  }

  // Single value -> truthy check. Try JSON parse first, then fall back to
  // "the string 'false' is falsy" heuristic.
  const parsed = parseLiteral(expr);
  if (parsed === 'false' || parsed === '') return false;
  return Boolean(parsed);
}

function parseLiteral(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    // Strip surrounding quotes if present, otherwise return as-is.
    if (
      (raw.startsWith('"') && raw.endsWith('"')) ||
      (raw.startsWith("'") && raw.endsWith("'"))
    ) {
      return raw.slice(1, -1);
    }
    return raw;
  }
}
