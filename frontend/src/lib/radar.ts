/**
 * Conflict Radar helpers (contract §11): labels, list parsing for the commit form, the
 * local sync commands, and the read-only radar digest handed to the Local PC Bridge.
 */
import type { ConflictRadarResponse } from "../api/types";
import { containsInternalRef, redactInternal } from "./privacy";

/** Periodically writes .teamsync/TEAM_LIVE_CONTEXT.md for local claude/codex/gemini sessions. */
export const SYNC_PULL_COMMAND = "python -m backend.cli.teamsync_sync pull-context --watch";
/** Records the local HEAD commit (SHA, branch, message, touched files) for the active team. */
export const SYNC_PUSH_COMMAND = "python -m backend.cli.teamsync_sync push-commit";

/** Same rule as the server: 7 to 64 hex characters. */
export const COMMIT_SHA_PATTERN = /^[0-9a-fA-F]{7,64}$/;
const MAX_LIST = 200;

export function riskLabel(risk: string): string {
  return risk === "high" ? "충돌 위험 높음" : risk === "medium" ? "충돌 주의" : risk === "none" ? "겹침 없음" : risk;
}

export function riskTagClass(risk: string): string {
  return risk === "high" ? "tag-risk-high" : risk === "medium" ? "tag-warn" : "tag-off";
}

export function severityLabel(severity: string): string {
  return severity === "high" ? "높음" : severity === "medium" ? "주의" : severity;
}

/** Severity order for display: high first. */
export function severityRank(severity: string): number {
  return severity === "high" ? 0 : severity === "medium" ? 1 : 2;
}

/**
 * Split a textarea into clean entries. Files accept commas or new lines; interface notes
 * only new lines (they often contain commas). AI-only storage paths are dropped: commit
 * metadata is shared with the whole team.
 */
export function parseList(raw: string, separators: "files" | "lines"): string[] {
  const parts = raw.split(separators === "files" ? /[\n,]+/ : /\n+/);
  const out: string[] = [];
  for (const p of parts) {
    const v = separators === "files" ? normalizeRepoPath(p) : p.trim();
    if (!v || containsInternalRef(v) || out.includes(v)) continue;
    out.push(v);
    if (out.length >= MAX_LIST) break;
  }
  return out;
}

/**
 * Repo-relative path the server accepts: forward slashes, no leading "./", no absolute
 * or drive paths, no ".." segments. Anything else becomes "" (skipped, and counted).
 */
export function normalizeRepoPath(raw: string): string {
  let v = raw.trim().replace(/\\/g, "/");
  while (v.startsWith("./")) v = v.slice(2);
  if (!v) return "";
  if (v.startsWith("/") || /[\x00-\x1f\x7f:]/.test(v)) return "";
  if (v.split("/").some((seg) => seg === "" || seg === "." || seg === "..")) return "";
  return v;
}

/** Entries in the files box that were not accepted (outside the repo, AI-only, malformed). */
export function countSkippedFiles(raw: string): number {
  return raw
    .split(/[\n,]+/)
    .filter((p) => p.trim() !== "")
    .filter((p) => {
      const v = normalizeRepoPath(p);
      return !v || containsInternalRef(v);
    }).length;
}

export function shortSha(sha: string): string {
  return sha.slice(0, 7);
}

/**
 * Read-only radar digest for the Local PC Bridge `team_brief` (contract §8 + §11): what
 * the local CLI AI needs to warn about overlapping files and changed interfaces.
 */
export function buildRadarBrief(r: ConflictRadarResponse): Record<string, unknown> {
  return redactDeep({
    radar_updated_at: r.updated_at,
    conflicts: r.conflicts.map((c) => ({
      severity: c.severity,
      path: redactInternal(c.path),
      authors: c.authors,
      branches: c.branches,
      summary: redactInternal(c.summary),
      recommendation: redactInternal(c.recommendation),
    })),
    interface_changes: r.interface_changes.map((i) => ({
      summary: redactInternal(i.summary),
      author_id: i.author_id,
      branch: i.branch,
      commit_sha: i.commit_sha,
      recorded_at: i.recorded_at,
    })),
    active_areas: r.active_areas
      .filter((a) => a.overlap_risk !== "none")
      .map((a) => ({ path: redactInternal(a.path), authors: a.authors, branches: a.branches, overlap_risk: a.overlap_risk })),
  });
}

/** Every string in the digest (branches and ids included) passes the redaction guard. */
function redactDeep<T>(v: T): T {
  if (typeof v === "string") return redactInternal(v) as T;
  if (Array.isArray(v)) return v.map((x) => redactDeep(x)) as T;
  if (v && typeof v === "object") {
    return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, redactDeep(x)])) as T;
  }
  return v;
}

/* ---------- §12 guardrail labels ---------- */

export function advisoryKindLabel(kind: string): string {
  return kind === "wip_overlap"
    ? "작업 중 겹침"
    : kind === "commit_overlap"
      ? "최근 커밋 겹침"
      : kind === "interface_change"
        ? "인터페이스 변경"
        : kind;
}

export function riskLevelLabel(risk: string): string {
  return risk === "high" ? "위험 높음" : risk === "medium" ? "주의 필요" : risk === "none" ? "겹침 없음" : risk;
}

export function riskLevelTagClass(risk: string): string {
  return risk === "high" ? "tag-risk-high" : risk === "medium" ? "tag-warn" : "tag-ok";
}

/** Lease lengths offered in the WIP form; the server clamps to 5..1440 minutes. */
export const WIP_DURATIONS: { minutes: number; label: string }[] = [
  { minutes: 30, label: "30분" },
  { minutes: 60, label: "1시간" },
  { minutes: 120, label: "2시간" },
  { minutes: 240, label: "4시간" },
  { minutes: 480, label: "8시간" },
  { minutes: 1440, label: "하루" },
];
