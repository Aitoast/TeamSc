/**
 * Typed API client for contracts/api_contract.md v0.4 + §12 (central server, /api/*).
 *
 * - Every central endpoint in the contract has exactly one method here (see ENDPOINTS).
 *   The Local PC Bridge (§8) lives in ./localBridge.ts.
 * - Every request is sent with `credentials: "include"` so the HttpOnly
 *   `teamsync_session` cookie (§6) travels with it.
 * - `X-User-Id` is attached when a valid user is active (contract §1: demo
 *   identity in hybrid mode; a verified session always overrides it server-side).
 * - `X-Team-Id` (v0.3) selects the active team when a valid slug is active; the
 *   server falls back to "default" when it is absent.
 * - Responses are scrubbed of any AI-only storage keys before they reach the UI
 *   (defence in depth for the zero-exposure invariant).
 */
import { redactInternal, scrubInternalKeys, isUnsafeWorkspacePath } from "../lib/privacy";
import {
  TEAM_ID_PATTERN,
  USER_ID_PATTERN,
  type AuthSessionResponse,
  type AdvisoryCheckRequest,
  type AdvisoryCheckResponse,
  type CatchupResponse,
  type ConflictRadarResponse,
  type ConnectorDisconnectResponse,
  type ConnectorLoginSession,
  type ConnectorProviderRequest,
  type FeedResponse,
  type FileContentResponse,
  type FileWriteRequest,
  type FileWriteResponse,
  type HealthResponse,
  type LiveContextResponse,
  type LoginRequest,
  type LogoutResponse,
  type PersonalConnectorsResponse,
  type PersonalChatHistoryResponse,
  type PersonalChatRequest,
  type PersonalChatResponse,
  type PersonalFilesResponse,
  type PublishConfirmRequest,
  type PublishConfirmResponse,
  type PublishPreviewRequest,
  type PublishPreviewResponse,
  type RegisterRequest,
  type Scope,
  type SyncStatusResponse,
  type WipDeclareRequest,
  type WipDeclareResponse,
  type WipListResponse,
  type TeamCommitRequest,
  type TeamCommitResponse,
  type TeamCreateRequest,
  type TeamCreateResponse,
  type TeamId,
  type TeamInviteRequest,
  type TeamInviteResponse,
  type TeamJoinRequest,
  type TeamJoinResponse,
  type TeamMembersResponse,
  type TeamsResponse,
  type TeamChatHistoryResponse,
  type TeamChatRequest,
  type TeamChatResponse,
  type TeamFilesResponse,
  type UserId,
} from "./types";

export type HttpMethod = "GET" | "POST";

/** The full contract surface. Tests assert the client covers every row. */
export const ENDPOINTS = {
  health: { method: "GET", path: "/api/health" },
  teamCatchup: { method: "GET", path: "/api/team/catchup" },
  teamFeed: { method: "GET", path: "/api/team/feed" },
  teamFiles: { method: "GET", path: "/api/team/files" },
  teamFileRead: { method: "GET", path: "/api/team/files/content" },
  teamFileWrite: { method: "POST", path: "/api/team/files/content" },
  teamChatHistory: { method: "GET", path: "/api/team/chat/history" },
  teamChat: { method: "POST", path: "/api/team/chat" },
  personalFiles: { method: "GET", path: "/api/personal/files" },
  personalFileRead: { method: "GET", path: "/api/personal/files/content" },
  personalFileWrite: { method: "POST", path: "/api/personal/files/content" },
  personalChatHistory: { method: "GET", path: "/api/personal/chat/history" },
  personalChat: { method: "POST", path: "/api/personal/chat" },
  personalSyncStatus: { method: "GET", path: "/api/personal/sync-status" },
  publishPreview: { method: "POST", path: "/api/personal/publish/preview" },
  publishConfirm: { method: "POST", path: "/api/personal/publish/confirm" },
  authMe: { method: "GET", path: "/api/auth/me" },
  authRegister: { method: "POST", path: "/api/auth/register" },
  authLogin: { method: "POST", path: "/api/auth/login" },
  authLogout: { method: "POST", path: "/api/auth/logout" },
  personalConnectors: { method: "GET", path: "/api/personal/connectors" },
  connectorLoginStart: { method: "POST", path: "/api/personal/connectors/login/start" },
  connectorLoginStatus: { method: "GET", path: "/api/personal/connectors/login/status" },
  connectorDisconnect: { method: "POST", path: "/api/personal/connectors/disconnect" },
  listTeams: { method: "GET", path: "/api/teams" },
  createTeam: { method: "POST", path: "/api/teams" },
  teamMembers: { method: "GET", path: "/api/teams/members" },
  teamInvite: { method: "POST", path: "/api/teams/invites" },
  teamJoin: { method: "POST", path: "/api/teams/join" },
  teamCommitRecord: { method: "POST", path: "/api/team/commits" },
  teamConflicts: { method: "GET", path: "/api/team/conflicts" },
  teamLiveContext: { method: "GET", path: "/api/team/live-context" },
  teamWipList: { method: "GET", path: "/api/team/wip" },
  teamWipDeclare: { method: "POST", path: "/api/team/wip" },
  teamAdvisoryCheck: { method: "POST", path: "/api/team/advisories/check" },
} as const satisfies Record<string, { method: HttpMethod; path: string }>;

export type EndpointKey = keyof typeof ENDPOINTS;

export class ApiError extends Error {
  readonly status: number;
  readonly detail: string;
  constructor(status: number, detail: string) {
    const safe = redactInternal(detail);
    super(safe);
    this.name = "ApiError";
    this.status = status;
    this.detail = safe;
  }
}

export interface ApiClientOptions {
  /** Prefix for all paths. Empty string uses the Vite proxy (contract §1). */
  baseUrl?: string;
  /**
   * Returns the active user, read at request time so switching is instant.
   * Return null to send no X-User-Id (strict mode before login).
   */
  getUserId: () => UserId | null;
  /**
   * Returns the active team, read at request time (v0.3). Optional: without it, or when
   * it returns null, no X-Team-Id is sent and the server uses "default".
   */
  getTeamId?: () => TeamId | null;
  fetchImpl?: typeof fetch;
}

const STATUS_MESSAGES: Record<number, string> = {
  400: "요청 형식이 올바르지 않습니다.",
  401: "로그인이 필요하거나 사용자 정보가 올바르지 않습니다.",
  403: "이 경로에는 접근할 수 없습니다.",
  404: "요청한 항목을 찾을 수 없습니다.",
  409: "다른 변경과 충돌했습니다. 새로고침 후 다시 시도하세요.",
  410: "만료되었거나 더 이상 사용할 수 없습니다.",
  422: "입력값을 확인해 주세요.",
  500: "서버에서 오류가 발생했습니다.",
  502: "AI 공급자 연결에 실패했습니다.",
  503: "서버가 아직 준비되지 않았습니다.",
  504: "AI 응답 시간이 초과되었습니다.",
};

async function readDetail(res: Response): Promise<string> {
  try {
    const body: unknown = await res.json();
    if (body && typeof body === "object" && "detail" in body) {
      const d = (body as { detail: unknown }).detail;
      if (typeof d === "string" && d.trim()) return d;
      // FastAPI validation errors return an array; keep it human-safe.
      if (Array.isArray(d)) return STATUS_MESSAGES[422];
    }
  } catch {
    /* non-JSON error body */
  }
  return STATUS_MESSAGES[res.status] ?? `요청이 실패했습니다 (${res.status}).`;
}

export function createApiClient(options: ApiClientOptions) {
  const baseUrl = options.baseUrl ?? "";
  const doFetch: typeof fetch = options.fetchImpl ?? ((...args) => fetch(...args));

  async function request<T>(
    key: EndpointKey,
    init: { query?: Record<string, string>; body?: unknown; signal?: AbortSignal } = {},
  ): Promise<T> {
    const { method, path } = ENDPOINTS[key];
    const qs = init.query ? `?${new URLSearchParams(init.query).toString()}` : "";
    const headers: Record<string, string> = { Accept: "application/json" };
    const userId = options.getUserId();
    if (userId && USER_ID_PATTERN.test(userId)) headers["X-User-Id"] = userId;
    const teamId = options.getTeamId?.() ?? null;
    if (teamId && TEAM_ID_PATTERN.test(teamId)) headers["X-Team-Id"] = teamId;
    if (init.body !== undefined) headers["Content-Type"] = "application/json; charset=utf-8";

    let res: Response;
    try {
      res = await doFetch(`${baseUrl}${path}${qs}`, {
        method,
        headers,
        // §6: the HttpOnly session cookie must travel with every call.
        credentials: "include",
        body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
        signal: init.signal,
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") throw err;
      throw new ApiError(0, "백엔드 서버(127.0.0.1:8000)에 연결할 수 없습니다.");
    }
    if (!res.ok) throw new ApiError(res.status, await readDetail(res));
    const data: unknown = await res.json();
    return scrubInternalKeys(data) as T;
  }

  function guardPath(path: string): void {
    if (isUnsafeWorkspacePath(path)) {
      throw new ApiError(403, "허용되지 않은 경로입니다. 작업 폴더 안의 상대 경로만 사용할 수 있습니다.");
    }
  }

  const signalOnly = (signal?: AbortSignal) => ({ signal });

  return {
    /* §2 */
    getHealth: (signal?: AbortSignal) => request<HealthResponse>("health", signalOnly(signal)),

    /* §3 Team Hub */
    getTeamCatchup: (signal?: AbortSignal) => request<CatchupResponse>("teamCatchup", signalOnly(signal)),
    getTeamFeed: (signal?: AbortSignal) => request<FeedResponse>("teamFeed", signalOnly(signal)),
    listTeamFiles: (signal?: AbortSignal) => request<TeamFilesResponse>("teamFiles", signalOnly(signal)),
    readTeamFile: async (path: string, signal?: AbortSignal) => {
      guardPath(path);
      return request<FileContentResponse>("teamFileRead", { query: { path }, signal });
    },
    writeTeamFile: async (body: FileWriteRequest) => {
      guardPath(body.path);
      return request<FileWriteResponse>("teamFileWrite", { body: { path: body.path, content: body.content } });
    },
    getTeamChatHistory: (signal?: AbortSignal) =>
      request<TeamChatHistoryResponse>("teamChatHistory", signalOnly(signal)),
    sendTeamChat: (body: TeamChatRequest) =>
      request<TeamChatResponse>("teamChat", {
        body: {
          message: body.message,
          provider: body.provider,
          context_files: body.context_files,
          private_only: body.private_only,
        },
      }),

    /* §4 Personal Studio */
    listPersonalFiles: (signal?: AbortSignal) =>
      request<PersonalFilesResponse>("personalFiles", signalOnly(signal)),
    readPersonalFile: async (path: string, signal?: AbortSignal) => {
      guardPath(path);
      return request<FileContentResponse>("personalFileRead", { query: { path }, signal });
    },
    writePersonalFile: async (body: FileWriteRequest) => {
      guardPath(body.path);
      return request<FileWriteResponse>("personalFileWrite", { body: { path: body.path, content: body.content } });
    },
    getPersonalChatHistory: (signal?: AbortSignal) =>
      request<PersonalChatHistoryResponse>("personalChatHistory", signalOnly(signal)),
    sendPersonalChat: (body: PersonalChatRequest) =>
      request<PersonalChatResponse>("personalChat", {
        body: {
          message: body.message,
          provider: body.provider,
          include_team_sync: body.include_team_sync,
          context_files: body.context_files,
        },
      }),
    getSyncStatus: (signal?: AbortSignal) => request<SyncStatusResponse>("personalSyncStatus", signalOnly(signal)),

    /* §5 Publish gate */
    publishPreview: (body: PublishPreviewRequest) =>
      request<PublishPreviewResponse>("publishPreview", {
        body: { title: body.title, note: body.note, attached_files: body.attached_files, provider: body.provider },
      }),
    publishConfirm: (body: PublishConfirmRequest) =>
      request<PublishConfirmResponse>("publishConfirm", {
        body: {
          draft_id: body.draft_id,
          title: body.title,
          human_summary_markdown: body.human_summary_markdown,
          key_outcomes: body.key_outcomes,
          attached_files: body.attached_files,
          provider_used: body.provider_used,
        },
      }),

    /* §6 Authentication & sessions */
    getAuthMe: (signal?: AbortSignal) => request<AuthSessionResponse>("authMe", signalOnly(signal)),
    register: (body: RegisterRequest) =>
      request<AuthSessionResponse>("authRegister", {
        body: {
          user_id: body.user_id,
          name: body.name,
          role: body.role,
          password: body.password,
          default_provider: body.default_provider,
        },
      }),
    login: (body: LoginRequest) =>
      request<AuthSessionResponse>("authLogin", { body: { user_id: body.user_id, password: body.password } }),
    logout: () => request<LogoutResponse>("authLogout"),

    /* §7 Server-side isolated CLI connectors (caller's own profile only) */
    getPersonalConnectors: (signal?: AbortSignal) =>
      request<PersonalConnectorsResponse>("personalConnectors", signalOnly(signal)),
    startConnectorLogin: (body: ConnectorProviderRequest) =>
      request<ConnectorLoginSession>("connectorLoginStart", { body: { provider: body.provider } }),
    getConnectorLoginStatus: (provider: string, signal?: AbortSignal) =>
      request<ConnectorLoginSession>("connectorLoginStatus", { query: { provider }, signal }),
    disconnectConnector: (body: ConnectorProviderRequest) =>
      request<ConnectorDisconnectResponse>("connectorDisconnect", { body: { provider: body.provider } }),

    /* §9 Multi-team management & invites (caller's own teams only) */
    listTeams: (signal?: AbortSignal) => request<TeamsResponse>("listTeams", signalOnly(signal)),
    createTeam: (body: TeamCreateRequest) =>
      request<TeamCreateResponse>("createTeam", { body: { name: body.name, description: body.description } }),
    /** Omit teamId to let the server fall back to X-Team-Id or "default". */
    getTeamMembers: (teamId?: TeamId | null, signal?: AbortSignal) =>
      request<TeamMembersResponse>("teamMembers", {
        query: teamId && TEAM_ID_PATTERN.test(teamId) ? { team_id: teamId } : undefined,
        signal,
      }),
    createTeamInvite: (body: TeamInviteRequest) =>
      request<TeamInviteResponse>("teamInvite", {
        body: { team_id: body.team_id, expires_hours: body.expires_hours, max_uses: body.max_uses },
      }),
    joinTeam: (body: TeamJoinRequest) =>
      request<TeamJoinResponse>("teamJoin", { body: { invite_code: body.invite_code } }),

    /* §11 Commit sync, Conflict Radar, live context (scoped by X-Team-Id) */
    recordTeamCommit: (body: TeamCommitRequest) =>
      request<TeamCommitResponse>("teamCommitRecord", {
        body: {
          commit_sha: body.commit_sha,
          branch: body.branch,
          message: body.message,
          touched_files: body.touched_files,
          interface_changes: body.interface_changes,
          summary: body.summary,
          provider: body.provider,
        },
      }),
    getTeamConflicts: (signal?: AbortSignal) => request<ConflictRadarResponse>("teamConflicts", signalOnly(signal)),
    getTeamLiveContext: (signal?: AbortSignal) => request<LiveContextResponse>("teamLiveContext", signalOnly(signal)),

    /* §12 WIP leases and the pre-edit arbiter (scoped by X-Team-Id) */
    getTeamWip: (signal?: AbortSignal) => request<WipListResponse>("teamWipList", signalOnly(signal)),
    declareTeamWip: (body: WipDeclareRequest) =>
      request<WipDeclareResponse>("teamWipDeclare", {
        body: {
          branch: body.branch,
          target_files: body.target_files,
          cautions: body.cautions,
          expires_minutes: body.expires_minutes,
        },
      }),
    checkTeamAdvisories: (body: AdvisoryCheckRequest) =>
      request<AdvisoryCheckResponse>("teamAdvisoryCheck", {
        body: { target_files: body.target_files, branch: body.branch, intent: body.intent },
      }),

    /* Scope helpers used by shared components (map 1:1 onto the methods above). */
    listFiles: (scope: Scope, signal?: AbortSignal): Promise<TeamFilesResponse | PersonalFilesResponse> =>
      scope === "team"
        ? request<TeamFilesResponse>("teamFiles", signalOnly(signal))
        : request<PersonalFilesResponse>("personalFiles", signalOnly(signal)),
  };
}

export type ApiClient = ReturnType<typeof createApiClient>;

export function readFile(api: ApiClient, scope: Scope, path: string, signal?: AbortSignal) {
  return scope === "team" ? api.readTeamFile(path, signal) : api.readPersonalFile(path, signal);
}

export function writeFile(api: ApiClient, scope: Scope, body: FileWriteRequest) {
  return scope === "team" ? api.writeTeamFile(body) : api.writePersonalFile(body);
}

export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) return err.detail;
  if (err instanceof Error) return redactInternal(err.message);
  return "알 수 없는 오류가 발생했습니다.";
}
