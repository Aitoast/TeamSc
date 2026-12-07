/**
 * IDE-first guardrail pipeline (contract §12): ready-to-copy MCP and hook configuration
 * for local coding agents. Mirrors backend/cli/install_ide_pipeline.ps1, minus the
 * machine-specific absolute paths that only the installer can know.
 *
 * Never puts a credential in generated text: TEAMSYNC_AUTH_TOKEN stays in the client's
 * own environment.
 */
import { TEAM_ID_PATTERN, USER_ID_PATTERN } from "../api/types";

export const MCP_MODULE = "backend.mcp.teamsync_mcp";
export const HOOK_MATCHER = "Edit|Write|MultiEdit";
const DEFAULT_SERVER = "http://127.0.0.1:8000";

export type IdeClient = "claude" | "codex" | "antigravity" | "cursor";

export const IDE_CLIENTS: { id: IdeClient; label: string; file: string; format: "json" | "toml" }[] = [
  { id: "claude", label: "Claude Code", file: ".mcp.json (프로젝트 루트)", format: "json" },
  { id: "codex", label: "Codex", file: "~/.codex/config.toml", format: "toml" },
  { id: "antigravity", label: "Antigravity", file: "MCP 서버 관리의 raw config", format: "json" },
  { id: "cursor", label: "Cursor", file: ".cursor/mcp.json", format: "json" },
];

export interface IdeTarget {
  server: string;
  teamId: string;
  userId: string | null;
}

/** Only an http(s) origin goes into generated config; anything else falls back. */
export function serverOrigin(raw: string | null | undefined): string {
  try {
    const u = new URL(raw ?? "");
    return u.protocol === "http:" || u.protocol === "https:" ? u.origin : DEFAULT_SERVER;
  } catch {
    return DEFAULT_SERVER;
  }
}

export function ideTarget(origin: string | null | undefined, teamId: string, userId: string | null): IdeTarget {
  return {
    server: serverOrigin(origin),
    teamId: TEAM_ID_PATTERN.test(teamId) ? teamId : "default",
    userId: userId && USER_ID_PATTERN.test(userId) ? userId : null,
  };
}

function mcpEnv(t: IdeTarget): Record<string, string> {
  return {
    TEAMSYNC_SERVER_URL: t.server,
    TEAMSYNC_TEAM_ID: t.teamId,
    ...(t.userId ? { TEAMSYNC_USER_ID: t.userId } : {}),
  };
}

export function mcpJsonConfig(t: IdeTarget): string {
  return JSON.stringify(
    { mcpServers: { teamsync: { command: "python", args: ["-m", MCP_MODULE], env: mcpEnv(t) } } },
    null,
    2,
  );
}

export function codexTomlConfig(t: IdeTarget): string {
  const env = Object.entries(mcpEnv(t)).map(([k, v]) => `${k} = ${JSON.stringify(v)}`);
  return [
    "[mcp_servers.teamsync]",
    'command = "python"',
    `args = ["-m", "${MCP_MODULE}"]`,
    'env_vars = ["TEAMSYNC_AUTH_TOKEN"]',
    "[mcp_servers.teamsync.env]",
    ...env,
  ].join("\n");
}

export function mcpConfigFor(client: IdeClient, t: IdeTarget): string {
  return client === "codex" ? codexTomlConfig(t) : mcpJsonConfig(t);
}

export function preEditHookCommand(t: IdeTarget): string {
  return [
    "python -m backend.cli.teamsync_sync hook-pre-edit --claude-json",
    `--server ${t.server}`,
    `--team ${t.teamId}`,
    ...(t.userId ? [`--user ${t.userId}`] : []),
  ].join(" ");
}

/** Claude Code `.claude/settings.json`: run the arbiter before every edit tool call. */
export function claudeHookJson(t: IdeTarget): string {
  return JSON.stringify(
    {
      hooks: {
        PreToolUse: [
          { matcher: HOOK_MATCHER, hooks: [{ type: "command", command: preEditHookCommand(t), timeout: 15 }] },
        ],
      },
    },
    null,
    2,
  );
}

/** Prints both configs with this machine's absolute python, repo and package paths filled in. */
export function installCommand(t: IdeTarget): string {
  return [
    "powershell -ExecutionPolicy Bypass -File backend/cli/install_ide_pipeline.ps1",
    `-ServerUrl ${t.server}`,
    `-TeamId ${t.teamId}`,
    ...(t.userId ? [`-UserId ${t.userId}`] : []),
  ].join(" ");
}
