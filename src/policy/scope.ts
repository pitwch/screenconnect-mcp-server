import { PolicyError } from '../client/errors.js';
import {
  buildAllowlistFilterClause,
  extractGroupCandidates,
  isGroupAllowed,
  type SessionGroupFields,
} from './groups.js';

const GUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type SessionScopeConfig = {
  allowedGroups: string[];
  allowedCustomProperties: Record<string, string[]>;
  allowedSessionIds: string[];
  allowedNamePrefixes: string[];
};

export type SessionScopeSubject = {
  sessionId?: string;
  name?: string | null;
  machineName?: string | null;
  customProperties: string[];
  groupSource: SessionGroupFields;
};

/**
 * Parse SCREENCONNECT_ALLOWED_CUSTOM_PROPERTIES entries of the form `<1..8>=<value>`.
 * Multiple values for the same slot are OR'd; different slots are AND'd.
 * Commas inside a value (e.g. "1=Acme, Inc.,1=Lab") are preserved because splitting
 * occurs only on commas followed by another `<1..8>=` selector.
 */
export function parseAllowedCustomProperties(
  raw: string | undefined,
): Record<string, string[]> {
  const trimmed = raw?.trim();
  if (!trimmed) return {};

  const entries = trimmed.split(/,(?=\s*[1-8]=)/);
  const result: Record<string, string[]> = {};

  for (const rawEntry of entries) {
    const entry = rawEntry.trim();
    if (!entry) continue;
    const match = entry.match(/^([1-8])=(.+)$/);
    if (!match) {
      throw new Error(
        `Invalid SCREENCONNECT_ALLOWED_CUSTOM_PROPERTIES entry "${entry}" (expected "<1..8>=<value>", e.g. "1=Contoso")`,
      );
    }
    const slot = match[1]!;
    const value = match[2]!.trim();
    if (!value) {
      throw new Error(
        `Invalid SCREENCONNECT_ALLOWED_CUSTOM_PROPERTIES entry "${entry}": value must not be empty`,
      );
    }
    const existing = result[slot] ?? [];
    if (!existing.some((v) => v.toLowerCase() === value.toLowerCase())) {
      existing.push(value);
    }
    result[slot] = existing;
  }

  return result;
}

/** Parse SCREENCONNECT_ALLOWED_SESSION_IDS as deduplicated lowercase GUIDs. */
export function parseAllowedSessionIds(raw: string | undefined): string[] {
  if (!raw?.trim()) return [];
  const ids: string[] = [];
  for (const part of raw.split(',')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    if (!GUID_RE.test(trimmed)) {
      throw new Error(
        `Invalid SCREENCONNECT_ALLOWED_SESSION_IDS entry "${trimmed}" (expected a session GUID)`,
      );
    }
    const lower = trimmed.toLowerCase();
    if (!ids.includes(lower)) ids.push(lower);
  }
  return ids;
}

export function hasSessionScope(scope: SessionScopeConfig): boolean {
  return (
    scope.allowedGroups.length > 0 ||
    Object.keys(scope.allowedCustomProperties).length > 0 ||
    scope.allowedSessionIds.length > 0 ||
    scope.allowedNamePrefixes.length > 0
  );
}

function quoteLiteral(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

/**
 * Build an upstream GetSessionsByFilter AND-clause covering every configured scope selector.
 * Always pair with client-side isSessionInScope() as defense in depth.
 */
export function buildScopeFilterClause(scope: SessionScopeConfig): string | undefined {
  const clauses: string[] = [];

  const groupClause = buildAllowlistFilterClause(scope.allowedGroups);
  if (groupClause) clauses.push(groupClause);

  for (const [slot, values] of Object.entries(scope.allowedCustomProperties)) {
    if (values.length === 0) continue;
    const parts = values.map((v) => `CustomProperty${slot} = ${quoteLiteral(v)}`);
    clauses.push(parts.length === 1 ? parts[0]! : `(${parts.join(' OR ')})`);
  }

  if (scope.allowedSessionIds.length > 0) {
    const parts = scope.allowedSessionIds.map((id) => `SessionID = ${quoteLiteral(id)}`);
    clauses.push(parts.length === 1 ? parts[0]! : `(${parts.join(' OR ')})`);
  }

  if (scope.allowedNamePrefixes.length > 0) {
    const parts = scope.allowedNamePrefixes.map((prefix) => {
      const lit = quoteLiteral(`${prefix}*`);
      return `(Name LIKE ${lit} OR GuestMachineName LIKE ${lit})`;
    });
    clauses.push(parts.length === 1 ? parts[0]! : `(${parts.join(' OR ')})`);
  }

  if (clauses.length === 0) return undefined;
  return clauses.length === 1 ? clauses[0]! : clauses.map((c) => `(${c})`).join(' AND ');
}

function checkScopeViolations(
  scope: SessionScopeConfig,
  subject: SessionScopeSubject,
): string[] {
  const violations: string[] = [];

  if (scope.allowedGroups.length > 0) {
    const candidates = extractGroupCandidates(subject.groupSource);
    if (!isGroupAllowed(scope.allowedGroups, candidates)) {
      violations.push('SCREENCONNECT_ALLOWED_GROUPS');
    }
  }

  if (scope.allowedSessionIds.length > 0) {
    const sid = subject.sessionId?.trim().toLowerCase();
    if (!sid || !scope.allowedSessionIds.includes(sid)) {
      violations.push('SCREENCONNECT_ALLOWED_SESSION_IDS');
    }
  }

  if (scope.allowedNamePrefixes.length > 0) {
    const candidates = [subject.name, subject.machineName]
      .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
      .map((v) => v.trim().toLowerCase());
    const matched = candidates.some((c) =>
      scope.allowedNamePrefixes.some((p) => c.startsWith(p.toLowerCase())),
    );
    if (!matched) {
      violations.push('SCREENCONNECT_ALLOWED_NAME_PREFIXES');
    }
  }

  const propEntries = Object.entries(scope.allowedCustomProperties);
  if (propEntries.length > 0) {
    for (const [slot, allowedValues] of propEntries) {
      const idx = Number(slot) - 1;
      const actual = (subject.customProperties[idx] ?? '').trim().toLowerCase();
      const ok =
        actual.length > 0 &&
        allowedValues.some((allowed) => allowed.trim().toLowerCase() === actual);
      if (!ok) {
        violations.push(`SCREENCONNECT_ALLOWED_CUSTOM_PROPERTIES(slot ${slot})`);
      }
    }
  }

  return violations;
}

export function isSessionInScope(
  scope: SessionScopeConfig,
  subject: SessionScopeSubject,
): boolean {
  if (!hasSessionScope(scope)) return true;
  return checkScopeViolations(scope, subject).length === 0;
}

export function assertSessionInScope(
  scope: SessionScopeConfig,
  subject: SessionScopeSubject,
  sessionId?: string,
): void {
  if (!hasSessionScope(scope)) return;
  const violations = checkScopeViolations(scope, subject);
  if (violations.length === 0) return;

  const onlyGroup =
    violations.length === 1 && violations[0] === 'SCREENCONNECT_ALLOWED_GROUPS';
  throw new PolicyError(
    onlyGroup ? 'group_denied' : 'scope_denied',
    `Session${sessionId ? ` ${sessionId}` : ''} is outside configured scope (${violations.join(', ')})`,
  );
}

/**
 * Prevent update_custom_properties from changing a constrained slot outside the allowlist.
 */
export function assertCustomPropertiesPreserveScope(
  scope: SessionScopeConfig,
  merged: string[],
  sessionId?: string,
): void {
  for (const [slot, allowedValues] of Object.entries(scope.allowedCustomProperties)) {
    const idx = Number(slot) - 1;
    const nextVal = (merged[idx] ?? '').trim().toLowerCase();
    const ok =
      nextVal.length > 0 &&
      allowedValues.some((allowed) => allowed.trim().toLowerCase() === nextVal);
    if (!ok) {
      throw new PolicyError(
        'scope_escape',
        `Refusing to set CustomProperty${slot} to "${merged[idx] ?? ''}" on session${sessionId ? ` ${sessionId}` : ''}: violates SCREENCONNECT_ALLOWED_CUSTOM_PROPERTIES`,
      );
    }
  }
}

/**
 * Validate create_session arguments against configured tenant/session scope.
 */
export function assertCreateSessionInScope(
  scope: SessionScopeConfig,
  args: { name: string; customPropertyValues: string[] },
): void {
  if (scope.allowedSessionIds.length > 0) {
    throw new PolicyError(
      'scope_denied',
      'create_session is blocked while SCREENCONNECT_ALLOWED_SESSION_IDS is configured because newly created sessions receive a new GUID outside the allowlist',
    );
  }

  if (scope.allowedNamePrefixes.length > 0) {
    const lowerName = args.name.trim().toLowerCase();
    const ok = scope.allowedNamePrefixes.some((p) => lowerName.startsWith(p.toLowerCase()));
    if (!ok) {
      throw new PolicyError(
        'scope_denied',
        `Session name "${args.name}" does not match SCREENCONNECT_ALLOWED_NAME_PREFIXES`,
      );
    }
  }

  for (const [slot, allowedValues] of Object.entries(scope.allowedCustomProperties)) {
    const idx = Number(slot) - 1;
    const val = (args.customPropertyValues[idx] ?? '').trim().toLowerCase();
    const ok =
      val.length > 0 &&
      allowedValues.some((allowed) => allowed.trim().toLowerCase() === val);
    if (!ok) {
      throw new PolicyError(
        'scope_denied',
        `create_session must set customPropertyValues slot ${slot} to an allowed value from SCREENCONNECT_ALLOWED_CUSTOM_PROPERTIES`,
      );
    }
  }
}
