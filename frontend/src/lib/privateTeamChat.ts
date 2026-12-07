/**
 * Team Hub '나만 보기' Q&A (contract §3 POST /api/team/chat with private_only: true).
 *
 * The server keeps no copy of these turns, so this tab does: sessionStorage, one list per
 * user AND team. Another user or another team reads a different key, and closing the tab
 * forgets them. Contents are redacted before they are stored.
 */
import type { TeamChatMessage, TeamId, UserId } from "../api/types";
import { TEAM_ID_PATTERN, USER_ID_PATTERN } from "../api/types";
import { redactInternal } from "./privacy";

const KEY_PREFIX = "teamsync.privateTeamChat:";
export const PRIVATE_TEAM_CHAT_LIMIT = 100;

export function privateTeamChatKey(userId: UserId, teamId: TeamId): string {
  return `${KEY_PREFIX}${userId}:${teamId}`;
}

function valid(userId: string, teamId: string): boolean {
  return USER_ID_PATTERN.test(userId) && TEAM_ID_PATTERN.test(teamId);
}

function isMessage(v: unknown): v is TeamChatMessage {
  if (!v || typeof v !== "object") return false;
  const m = v as Record<string, unknown>;
  return (
    typeof m.id === "string" &&
    (m.role === "user" || m.role === "assistant") &&
    typeof m.content === "string" &&
    typeof m.created_at === "string"
  );
}

export function loadPrivateTeamChat(userId: UserId, teamId: TeamId): TeamChatMessage[] {
  if (!valid(userId, teamId)) return [];
  try {
    const raw = window.sessionStorage.getItem(privateTeamChatKey(userId, teamId));
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isMessage).map((m) => ({
      id: m.id,
      role: m.role,
      author_id: typeof m.author_id === "string" ? m.author_id : m.role === "user" ? userId : "team-ai",
      content: m.content,
      provider_used: typeof m.provider_used === "string" ? m.provider_used : null,
      created_at: m.created_at,
    }));
  } catch {
    return [];
  }
}

export function appendPrivateTeamChat(userId: UserId, teamId: TeamId, messages: TeamChatMessage[]): void {
  if (!valid(userId, teamId) || messages.length === 0) return;
  try {
    const clean = messages.map((m) => ({ ...m, content: redactInternal(m.content) }));
    const next = [...loadPrivateTeamChat(userId, teamId), ...clean].slice(-PRIVATE_TEAM_CHAT_LIMIT);
    window.sessionStorage.setItem(privateTeamChatKey(userId, teamId), JSON.stringify(next));
  } catch {
    /* storage unavailable: the turn still shows until the panel remounts */
  }
}
