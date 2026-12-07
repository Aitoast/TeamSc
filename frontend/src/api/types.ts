/**
 * TypeScript mirror of contracts/api_contract.md (v0.4).
 * Field names are kept byte-for-byte identical to the contract (snake_case).
 * Any change here MUST be coordinated with `architect` (agy) and `backend` (codex).
 */

/* ---------- §1 Conventions ---------- */

/** Contract §1: lowercase slug matching ^[a-z0-9_-]{1,32}$ */
export type UserId = string;
export const USER_ID_PATTERN = /^[a-z0-9_-]{1,32}$/;

/** Contract §1 (v0.3): active team slug sent as X-Team-Id; "default" when omitted. */
export type TeamId = string;
export const TEAM_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,31}$/;
export const DEFAULT_TEAM_ID: TeamId = "default";
/** Contract §9: invite codes look like TSI-ABCD-EFGH. */
export const INVITE_CODE_PATTERN = /^TSI-[A-Z0-9]{4}-[A-Z0-9]{4}$/;

/** Contract §1 error envelope. */
export interface ErrorEnvelope {
  detail: string;
}

/** Provider ids from contract §2 / ARCHITECTURE §6. */
export type ProviderId =
  | "mock"
  | "claude_cli"
  | "codex_cli"
  | "gemini_cli"
  | "herdr_bridge"
  | "http_api";

/** Selectable providers for chat / publish (brief §3, contract §4). */
export const CHAT_PROVIDERS: readonly ProviderId[] = [
  "mock",
  "claude_cli",
  "codex_cli",
  "gemini_cli",
  "herdr_bridge",
] as const;

/* ---------- §2 Health ---------- */

export type ProviderMode = "mock" | "cli" | "herdr" | "http" | (string & {});

export interface ProviderStatus {
  id: ProviderId | (string & {});
  label: string;
  mode: ProviderMode;
  available: boolean;
  auth_hint: string;
  detail: string;
}

export interface DemoUser {
  id: UserId;
  name: string;
  role: string;
  default_provider: ProviderId | (string & {});
}

export interface HealthResponse {
  status: "ok" | (string & {});
  server_time: string;
  herdr_env: boolean;
  providers: ProviderStatus[];
  demo_users: DemoUser[];
}

/* ---------- §3 Team Hub ---------- */

export interface OpenTask {
  id: string;
  title: string;
  owner: string;
  status: "todo" | "in_progress" | "blocked" | "done" | (string & {});
}

export interface Publication {
  id: string;
  author_id: UserId;
  author_name: string;
  title: string;
  summary_markdown: string;
  key_outcomes: string[];
  attached_files: string[];
  provider_used: ProviderId | (string & {});
  published_at: string;
}

export interface CatchupResponse {
  updated_at: string;
  has_updates: boolean;
  headline: string;
  summary_markdown: string;
  decisions: string[];
  open_tasks: OpenTask[];
  recent_publications: Publication[];
  active_providers_seen: (ProviderId | (string & {}))[];
}

export interface FeedResponse {
  items: Publication[];
}

export interface FileEntry {
  path: string;
  name: string;
  size: number;
  updated_at: string;
  is_dir: boolean;
}

export interface TeamFilesResponse {
  root: "team";
  files: FileEntry[];
}

export interface FileContentResponse {
  path: string;
  content: string;
  updated_at: string;
}

export interface FileWriteRequest {
  path: string;
  content: string;
}

export interface FileWriteResponse {
  path: string;
  saved: boolean;
  updated_at: string;
}

export interface TeamChatMessage {
  id: string;
  role: "user" | "assistant";
  author_id: string;
  content: string;
  provider_used: ProviderId | (string & {}) | null;
  created_at: string;
}

export interface TeamChatHistoryResponse {
  messages: TeamChatMessage[];
}

export interface TeamChatRequest {
  message: string;
  provider: ProviderId;
  context_files: string[];
  /** true: caller-only Q&A, nothing written to the shared room or the team snapshot. */
  private_only: boolean;
}

export interface TeamChatResponse {
  message: TeamChatMessage;
  catchup_refreshed: boolean;
  /** Echo of the request; absent on servers older than the private Q&A notice. */
  private_only?: boolean;
}

/* ---------- §4 Personal Studio ---------- */

export interface PersonalFilesResponse {
  root: "personal";
  user_id: UserId;
  files: FileEntry[];
}

export interface PersonalChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  provider_used: ProviderId | (string & {}) | null;
  created_at: string;
  team_synced: boolean;
}

export interface PersonalChatHistoryResponse {
  user_id: UserId;
  messages: PersonalChatMessage[];
}

export interface PersonalChatRequest {
  message: string;
  provider: ProviderId;
  include_team_sync: boolean;
  context_files: string[];
}

export interface PersonalChatResponse {
  message: PersonalChatMessage;
  /** null when the reply did not use team sync (backend returns None). */
  team_sync_notice: string | null;
}

export interface SyncStatusResponse {
  user_id: UserId;
  has_new_team_updates: boolean;
  unread_publication_count: number;
  /** null until this user's personal AI has synced with the team at least once. */
  last_synced_at: string | null;
  /** null when the team has no published snapshot yet. */
  latest_team_update_at: string | null;
}

/* ---------- §5 Publish Gate ---------- */

export interface PublishPreviewRequest {
  title: string;
  note: string;
  attached_files: string[];
  provider: ProviderId;
}

export interface PublishPreviewResponse {
  draft_id: string;
  suggested_title: string;
  human_summary_markdown: string;
  key_outcomes: string[];
  attached_files: string[];
  privacy_checked: boolean;
}

export interface PublishConfirmRequest {
  draft_id: string;
  title: string;
  human_summary_markdown: string;
  key_outcomes: string[];
  attached_files: string[];
  provider_used: ProviderId | (string & {});
}

export interface PublishConfirmResponse {
  publication: Publication;
  team_feed_updated: boolean;
}

/** Workspace scope used by shared UI components. */
export type Scope = "team" | "personal";

/* ---------- §6 Authentication & sessions ---------- */

/** Contract §1: `hybrid` accepts demo X-User-Id, `strict` requires a verified session. */
export type AuthMode = "hybrid" | "strict" | (string & {});

export interface AuthUser {
  id: UserId;
  name: string;
  role: string;
  default_provider: ProviderId | (string & {});
}

export interface AuthSessionResponse {
  authenticated: boolean;
  auth_mode: AuthMode;
  /** null when no verified session is present. */
  user: AuthUser | null;
}

export interface RegisterRequest {
  user_id: UserId;
  name: string;
  role: string;
  password: string;
  default_provider: ProviderId | (string & {});
}

export interface LoginRequest {
  user_id: UserId;
  password: string;
}

export interface LogoutResponse {
  logged_out: boolean;
}

/* ---------- §7 Server-side isolated CLI connectors ---------- */

export type ConnectorLoginMethod = "oauth_url" | "device_code" | "local_bridge_recommended" | (string & {});
export type ConnectorLoginStatus = "pending" | "connected" | "failed" | "expired" | "cancelled" | (string & {});

export interface ConnectorLoginSession {
  session_id: string;
  provider: ProviderId | (string & {});
  status: ConnectorLoginStatus;
  connected: boolean;
  login_method: ConnectorLoginMethod;
  verification_url: string | null;
  user_code: string | null;
  instructions: string;
  updated_at: string;
}

export interface PersonalConnector {
  provider: ProviderId | (string & {});
  label: string;
  cli_detected: boolean;
  connected: boolean;
  login_supported: boolean;
  login_method: ConnectorLoginMethod;
  status_detail: string;
  active_login: ConnectorLoginSession | null;
}

export interface PersonalConnectorsResponse {
  user_id: UserId;
  profiles_isolated: boolean;
  connectors: PersonalConnector[];
}

export interface ConnectorProviderRequest {
  provider: ProviderId | (string & {});
}

export interface ConnectorDisconnectResponse {
  provider: ProviderId | (string & {});
  disconnected: boolean;
  connected: boolean;
}

/* ---------- §8 Local PC CLI Bridge (http://127.0.0.1:8765) ---------- */

export interface BridgeHealthResponse {
  status: "ok" | (string & {});
  version: string;
  pairing_required: boolean;
  providers: ProviderStatus[];
}

export interface BridgePairVerifyRequest {
  token: string;
}

export interface BridgePairVerifyResponse {
  paired: boolean;
  providers: ProviderStatus[];
}

export interface BridgeTurn {
  role: "user" | "assistant";
  content: string;
}

export interface BridgeChatRequest {
  user_id: UserId;
  message: string;
  provider: ProviderId | (string & {});
  /** Read-only team briefing fetched by the browser from the central server. */
  team_brief: Record<string, unknown>;
  /** Personal file contents keyed by relative path. */
  context_files: Record<string, string>;
  previous_turns: BridgeTurn[];
}

export interface BridgeChatResponse {
  message: PersonalChatMessage;
  team_sync_notice: string | null;
  execution_mode: "local_bridge" | (string & {});
}

export interface BridgeDistillRequest {
  title: string;
  note: string;
  attached_files_content: Record<string, string>;
  provider: ProviderId | (string & {});
}

export interface BridgeDistillResponse {
  suggested_title: string;
  human_summary_markdown: string;
  key_outcomes: string[];
  privacy_checked: boolean;
}

/* ---------- §9 Multi-team management & invites (v0.3) ---------- */

export type TeamRole = "owner" | "member" | (string & {});

export interface TeamSummary {
  id: TeamId;
  name: string;
  description: string;
  role: TeamRole;
  member_count: number;
  created_at: string;
}

export interface TeamsResponse {
  teams: TeamSummary[];
}

export interface TeamCreateRequest {
  name: string;
  description: string;
}

export interface TeamCreateResponse {
  team: TeamSummary;
}

export interface TeamMember {
  id: UserId;
  name: string;
  role: TeamRole;
  joined_at: string;
}

export interface TeamMembersResponse {
  team_id: TeamId;
  team_name: string;
  members: TeamMember[];
}

export interface TeamInviteRequest {
  team_id: TeamId;
  expires_hours: number;
  max_uses: number;
}

export interface TeamInviteResponse {
  invite_code: string;
  team_id: TeamId;
  team_name: string;
  expires_at: string;
  max_uses: number;
}

export interface TeamJoinRequest {
  invite_code: string;
}

export interface TeamJoinResponse {
  joined: boolean;
  team: TeamSummary;
}

/* ---------- §11 Git commit sync, Conflict Radar & live context (v0.4) ---------- */

export type OverlapRisk = "none" | "medium" | "high" | (string & {});
export type ConflictSeverity = "medium" | "high" | (string & {});

export interface TeamCommitRequest {
  commit_sha: string;
  branch: string;
  message: string;
  touched_files: string[];
  interface_changes: string[];
  summary: string;
  provider: ProviderId | (string & {});
}

export interface TeamCommit {
  id: string;
  commit_sha: string;
  author_id: UserId;
  author_name: string;
  branch: string;
  message: string;
  touched_files: string[];
  interface_changes: string[];
  summary: string;
  recorded_at: string;
}

export interface ActiveArea {
  path: string;
  authors: UserId[];
  branches: string[];
  last_commit_sha: string;
  last_summary: string;
  overlap_risk: OverlapRisk;
  updated_at: string;
}

export interface ConflictAlert {
  id: string;
  severity: ConflictSeverity;
  path: string;
  authors: UserId[];
  branches: string[];
  summary: string;
  recommendation: string;
  detected_at: string;
}

export interface InterfaceChange {
  summary: string;
  author_id: UserId;
  branch: string;
  commit_sha: string;
  recorded_at: string;
}

export interface ConflictRadarResponse {
  team_id: TeamId;
  /** null before the team has recorded any commit. */
  updated_at: string | null;
  recent_commits: TeamCommit[];
  active_areas: ActiveArea[];
  conflicts: ConflictAlert[];
  interface_changes: InterfaceChange[];
}

export interface TeamCommitResponse {
  commit: TeamCommit;
  conflict_radar: ConflictRadarResponse;
  catchup_refreshed: boolean;
}

export interface LiveContextResponse {
  team_id: TeamId;
  team_name: string;
  /** null before the team has any AI snapshot. */
  version_tag: string | null;
  updated_at: string | null;
  conflict_count: number;
  active_file_count: number;
  markdown: string;
}

/* ---------- §12 IDE-first pre-work guardrails, WIP leases & MCP ---------- */

export type AdvisoryKind = "wip_overlap" | "commit_overlap" | "interface_change" | (string & {});
export type RiskLevel = "none" | "medium" | "high" | (string & {});

export interface WipLease {
  user_id: UserId;
  user_name: string;
  branch: string;
  target_files: string[];
  cautions: string[];
  updated_at: string;
  expires_at: string;
}

export interface WipListResponse {
  team_id: TeamId;
  /** null before anyone on the team has declared WIP. */
  updated_at: string | null;
  leases: WipLease[];
}

export interface WipDeclareRequest {
  branch: string;
  /** Empty clears the caller's lease. */
  target_files: string[];
  cautions: string[];
  /** The server clamps this to 5..1440. */
  expires_minutes: number;
}

export interface Advisory {
  id: string;
  severity: ConflictSeverity;
  kind: AdvisoryKind;
  path: string;
  authors: UserId[];
  branches: string[];
  summary: string;
  cautions: string[];
  recommendation: string;
}

export interface WipDeclareResponse {
  /** null when the request cleared the lease. */
  lease: WipLease | null;
  active_leases: WipLease[];
  overlaps: Advisory[];
}

export interface AdvisoryCheckRequest {
  target_files: string[];
  branch: string;
  intent: string;
}

export interface AdvisoryCheckResponse {
  team_id: TeamId;
  checked_at: string;
  risk_level: RiskLevel;
  safe_to_proceed: boolean;
  advisories: Advisory[];
  relevant_interface_changes: InterfaceChange[];
  prompt_injection_markdown: string;
}
