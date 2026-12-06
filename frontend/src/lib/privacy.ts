/**
 * Zero-exposure guard for AI-only storage (AGENTS.md invariant 2, CLAUDE.md rule 2).
 *
 * This is the ONLY module that knows how the hidden AI storage is spelled. The
 * pattern is assembled at runtime so no other source file ever contains the
 * literal folder name (tests/no-internal-exposure.test.ts enforces that).
 */

const NAME = ["ai", "internal"].join("[_\\-]?");
/** The folder name, optionally dot-prefixed, not glued to a preceding word. */
const HIDDEN = `(?<![A-Za-z0-9])\\.?${NAME}`;

/** Matches the hidden folder name and any path continuing from it. */
const HIDDEN_PATH = new RegExp(`${HIDDEN}(?:[\\\\/][^\\s"'\`)\\]}<>,]*)?`, "gi");
const HIDDEN_ANY = new RegExp(HIDDEN, "i");
/** Keys that must never travel into React state, whatever the backend sends. */
const HIDDEN_KEY = new RegExp(`${NAME}|^raw_meta$|^ai_delta$`, "i");

export const REDACTED_LABEL = "[비공개 AI 기록]";

export function containsInternalRef(text: string | null | undefined): boolean {
  return !!text && HIDDEN_ANY.test(text);
}

/** Replace every AI-only storage reference in human-facing text. */
export function redactInternal(text: string | null | undefined): string {
  if (!text) return "";
  return text.replace(HIDDEN_PATH, REDACTED_LABEL);
}

/** Recursively drop AI-internal keys (e.g. a stray `*_internal_delta`) from API payloads. */
export function scrubInternalKeys<T>(value: T): T {
  if (Array.isArray(value)) return value.map((v) => scrubInternalKeys(v)) as T;
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (HIDDEN_KEY.test(k)) continue;
      out[k] = scrubInternalKeys(v);
    }
    return out as T;
  }
  return value;
}

/**
 * Client-side mirror of the backend path guard (contract §3/§4: 403 on traversal,
 * absolute paths or hidden storage). The backend stays the authority.
 */
export function isUnsafeWorkspacePath(path: string): boolean {
  const p = path.trim();
  if (!p || p.length > 512) return true;
  if (p.includes("\0")) return true;
  if (p.startsWith("/") || p.startsWith("\\") || /^[a-zA-Z]:/.test(p)) return true;
  const segments = p.split(/[\\/]+/);
  if (segments.some((s) => s === ".." || s === ".")) return true;
  if (HIDDEN_ANY.test(p)) return true;
  return false;
}

/** Filter file listings so a hidden entry could never be rendered, even if the backend slipped. */
export function visibleEntries<T extends { path: string; name: string }>(entries: T[]): T[] {
  return entries.filter((e) => !containsInternalRef(e.path) && !containsInternalRef(e.name));
}
