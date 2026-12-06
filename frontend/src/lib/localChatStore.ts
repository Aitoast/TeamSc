/**
 * Browser-only history for Personal AI turns executed on the Local PC Bridge.
 *
 * These turns never reach the central server, so the server's private history
 * cannot hold them. They are kept in this browser's localStorage, one list per
 * user id, and merged into the Personal Studio chat at render time.
 */
import type { PersonalChatMessage, UserId } from "../api/types";
import { USER_ID_PATTERN } from "../api/types";

export interface LocalChatMessage extends PersonalChatMessage {
  execution_mode: "local_bridge";
}

const KEY_PREFIX = "teamsync.localChat:";
/** Keep storage bounded; the oldest turns fall off first. */
export const LOCAL_CHAT_LIMIT = 200;

export function localChatKey(userId: UserId): string {
  return `${KEY_PREFIX}${userId}`;
}

function isMessage(v: unknown): v is LocalChatMessage {
  if (!v || typeof v !== "object") return false;
  const m = v as Record<string, unknown>;
  return (
    typeof m.id === "string" &&
    (m.role === "user" || m.role === "assistant") &&
    typeof m.content === "string" &&
    typeof m.created_at === "string"
  );
}

export function loadLocalChat(userId: UserId): LocalChatMessage[] {
  if (!USER_ID_PATTERN.test(userId)) return [];
  try {
    const raw = window.localStorage.getItem(localChatKey(userId));
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isMessage).map((m) => ({
      id: m.id,
      role: m.role,
      content: m.content,
      provider_used: typeof m.provider_used === "string" ? m.provider_used : null,
      created_at: m.created_at,
      team_synced: !!m.team_synced,
      execution_mode: "local_bridge" as const,
    }));
  } catch {
    return [];
  }
}

export function appendLocalChat(userId: UserId, messages: LocalChatMessage[]): void {
  if (!USER_ID_PATTERN.test(userId) || messages.length === 0) return;
  try {
    const next = [...loadLocalChat(userId), ...messages].slice(-LOCAL_CHAT_LIMIT);
    window.localStorage.setItem(localChatKey(userId), JSON.stringify(next));
  } catch {
    /* storage full or unavailable: the turn still shows for this session */
  }
}

export function clearLocalChat(userId: UserId): void {
  if (!USER_ID_PATTERN.test(userId)) return;
  try {
    window.localStorage.removeItem(localChatKey(userId));
  } catch {
    /* storage unavailable */
  }
}
