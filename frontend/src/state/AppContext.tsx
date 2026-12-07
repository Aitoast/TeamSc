import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ApiError, createApiClient, errorMessage, type ApiClient } from "../api/client";
import { createLocalBridge, type LocalBridge } from "../api/localBridge";
import {
  DEFAULT_TEAM_ID,
  INVITE_CODE_PATTERN,
  TEAM_ID_PATTERN,
  USER_ID_PATTERN,
  type AuthMode,
  type AuthSessionResponse,
  type AuthUser,
  type BridgeHealthResponse,
  type DemoUser,
  type HealthResponse,
  type LoginRequest,
  type ProviderStatus,
  type RegisterRequest,
  type TeamId,
  type TeamSummary,
  type UserId,
} from "../api/types";
import { redactInternal } from "../lib/privacy";
import { useResource, type ResourceState } from "./useResource";

export type View = "team" | "personal";

export interface Toast {
  id: number;
  tone: "success" | "error" | "info";
  text: string;
}

export interface AuthState {
  /** "loading" until the first GET /api/auth/me settles. */
  status: "loading" | "ready";
  mode: AuthMode;
  user: AuthUser | null;
}

export type AuthDialog = "login" | "register" | null;

export type TeamTab = "teams" | "create" | "invite";
export interface TeamDialogState {
  tab: TeamTab;
  /** Invite code prefilled from a `?join=TSI-...` link. */
  joinCode?: string;
}

export interface TeamsState {
  status: "idle" | "loading" | "ready" | "error";
  teams: TeamSummary[];
  error: string | null;
}

export interface BridgeState {
  /** checking: probing 127.0.0.1:8765 · offline: nothing answers · online: the bridge answered. */
  status: "checking" | "offline" | "online";
  health: BridgeHealthResponse | null;
  /** True once a pairing token is stored (or the bridge needs none). */
  paired: boolean;
  /** Bridge providers that report available. Empty unless paired. */
  providers: ProviderStatus[];
  /** User preference: run Personal AI on this PC when possible. */
  enabled: boolean;
}

interface AppContextValue {
  api: ApiClient;
  bridgeClient: LocalBridge;
  view: View;
  setView: (v: View) => void;
  /** Effective user: the verified session user when logged in, otherwise the demo switcher's choice. */
  userId: UserId;
  setUserId: (u: UserId) => void;
  users: DemoUser[];
  currentUser: DemoUser | undefined;
  health: ResourceState<HealthResponse> & { reload: () => void };
  auth: AuthState;
  /** Strict mode with no verified session: the UI shows the login gate. */
  requiresLogin: boolean;
  login: (body: LoginRequest) => Promise<AuthUser>;
  register: (body: RegisterRequest) => Promise<AuthUser>;
  logout: () => Promise<void>;
  authDialog: AuthDialog;
  openAuth: (d: Exclude<AuthDialog, null>) => void;
  closeAuth: () => void;
  bridge: BridgeState;
  recheckBridge: () => void;
  pairBridge: (code: string) => Promise<void>;
  unpairBridge: () => void;
  setBridgeEnabled: (on: boolean) => void;
  /** Re-read the stored pairing token (e.g. after the bridge rejected it). */
  syncBridgePairing: () => void;
  /** True when a Personal AI turn with this provider should run on the Local PC Bridge. */
  bridgeRouteFor: (provider: string) => boolean;
  /** v0.3 active team, sent as X-Team-Id. */
  teamId: TeamId;
  setTeamId: (id: TeamId) => void;
  /** The caller's own teams (GET /api/teams) for the current user. */
  teams: TeamsState;
  activeTeam: TeamSummary | null;
  /** Human label for the active team, falling back to its id. */
  activeTeamName: string;
  reloadTeams: () => void;
  /** Put a just-created or just-joined team into the list and make it active. */
  adoptTeam: (team: TeamSummary) => void;
  /** Signed-in (or strict) user with zero teams: show onboarding instead of the Team Hub. */
  needsTeam: boolean;
  /** False while the active team for this user is still being resolved. */
  teamContextReady: boolean;
  teamDialog: TeamDialogState | null;
  openTeamManager: (tab?: TeamTab, joinCode?: string) => void;
  closeTeamManager: () => void;
  /** Remove `?join=` from the address bar once the invite is used. */
  clearJoinParam: () => void;
  /** Bumped whenever team-shared state changes (team chat, publish) so Team Hub regions refetch. */
  teamRevision: number;
  bumpTeam: () => void;
  toasts: Toast[];
  notify: (text: string, tone?: Toast["tone"]) => void;
  dismissToast: (id: number) => void;
}

const AppContext = createContext<AppContextValue | null>(null);

const FALLBACK_USERS: DemoUser[] = ["jsh", "alice", "bob"].map((id) => ({
  id,
  name: id,
  role: "",
  default_provider: "mock",
}));

const STORAGE_KEY = "teamsync.user";
const TEAM_KEY_PREFIX = "teamsync.team:";
const BRIDGE_PREF_KEY = "teamsync.bridgeEnabled";
const HEALTH_POLL_MS = 30_000;

function readUrl(): { view: View; user: string | null; team: string | null; join: string | null } {
  const params = new URLSearchParams(window.location.search);
  const view = params.get("view") === "personal" ? "personal" : "team";
  return { view, user: params.get("user"), team: params.get("team"), join: params.get("join") };
}

function writeUrl(view: View, user: string, team: string, push: boolean) {
  const params = new URLSearchParams(window.location.search);
  params.set("view", view);
  params.set("user", user);
  if (TEAM_ID_PATTERN.test(team)) params.set("team", team);
  const url = `${window.location.pathname}?${params.toString()}${window.location.hash}`;
  if (push) window.history.pushState(null, "", url);
  else window.history.replaceState(null, "", url);
}

function initialUser(): UserId {
  const fromUrl = readUrl().user;
  if (fromUrl && USER_ID_PATTERN.test(fromUrl)) return fromUrl;
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    if (stored && USER_ID_PATTERN.test(stored)) return stored;
  } catch {
    /* storage unavailable */
  }
  return "jsh";
}

/** Team names and descriptions are human text from the server: clean them once, at the source. */
function cleanTeam(t: TeamSummary): TeamSummary {
  return { ...t, name: redactInternal(t.name), description: redactInternal(t.description) };
}

function storedTeam(user: UserId): TeamId | null {
  try {
    const t = window.localStorage.getItem(`${TEAM_KEY_PREFIX}${user}`);
    return t && TEAM_ID_PATTERN.test(t) ? t : null;
  } catch {
    return null;
  }
}

function storeTeam(user: UserId, team: TeamId) {
  try {
    window.localStorage.setItem(`${TEAM_KEY_PREFIX}${user}`, team);
  } catch {
    /* storage unavailable */
  }
}

function initialTeam(user: UserId): TeamId {
  const fromUrl = readUrl().team;
  if (fromUrl && TEAM_ID_PATTERN.test(fromUrl)) return fromUrl;
  return storedTeam(user) ?? DEFAULT_TEAM_ID;
}

/** Accepts `tsi-abcd-efgh` or a pasted invite URL and returns `TSI-ABCD-EFGH`, or null. */
export function normalizeInviteCode(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let v = raw.trim();
  try {
    const fromUrl = new URL(v).searchParams.get("join");
    if (fromUrl) v = fromUrl.trim();
  } catch {
    /* not a URL */
  }
  v = v.toUpperCase();
  return INVITE_CODE_PATTERN.test(v) ? v : null;
}

function initialBridgePref(): boolean {
  try {
    return window.localStorage.getItem(BRIDGE_PREF_KEY) !== "off";
  } catch {
    return true;
  }
}

function sessionUser(res: AuthSessionResponse): AuthUser | null {
  const u = res.authenticated ? res.user : null;
  return u && USER_ID_PATTERN.test(u.id) ? u : null;
}

export function AppProvider({
  children,
  apiOverride,
  bridgeOverride,
}: {
  children: ReactNode;
  apiOverride?: ApiClient;
  bridgeOverride?: LocalBridge;
}) {
  const [view, setViewState] = useState<View>(() => readUrl().view);
  const [demoUserId, setDemoUserId] = useState<UserId>(initialUser);
  const [teamId, setTeamIdState] = useState<TeamId>(() => initialTeam(initialUser()));
  const [auth, setAuth] = useState<AuthState>({ status: "loading", mode: "hybrid", user: null });
  const [authDialog, setAuthDialog] = useState<AuthDialog>(null);
  const [teamRevision, setTeamRevision] = useState(0);
  const [toasts, setToasts] = useState<Toast[]>([]);

  const userId: UserId = auth.user?.id ?? demoUserId;
  const userRef = useRef(userId);
  userRef.current = userId;
  const viewRef = useRef(view);
  viewRef.current = view;
  const teamRef = useRef(teamId);
  teamRef.current = teamId;
  // In strict mode the demo header would be rejected (401), so send none until login.
  // Before /api/auth/me answers the mode is unknown, so the header waits for it too.
  const sendIdRef = useRef<boolean>(false);
  sendIdRef.current = !!auth.user || (auth.status === "ready" && auth.mode !== "strict");

  const api = useMemo(
    () =>
      apiOverride ??
      createApiClient({
        getUserId: () => (sendIdRef.current ? userRef.current : null),
        getTeamId: () => teamRef.current,
      }),
    [apiOverride],
  );
  const bridgeClient = useMemo(() => bridgeOverride ?? createLocalBridge(), [bridgeOverride]);

  const health = useResource((signal) => api.getHealth(signal), [api]);

  /* ---------- §6 session ---------- */

  useEffect(() => {
    const ctrl = new AbortController();
    api
      .getAuthMe(ctrl.signal)
      .then((res) => {
        if (ctrl.signal.aborted) return;
        setAuth({ status: "ready", mode: res.auth_mode || "hybrid", user: sessionUser(res) });
      })
      .catch(() => {
        if (ctrl.signal.aborted) return;
        // Older backend or offline: behave as hybrid demo mode with the user switcher.
        setAuth({ status: "ready", mode: "hybrid", user: null });
      });
    return () => ctrl.abort();
  }, [api]);

  const applySession = useCallback((res: AuthSessionResponse): AuthUser => {
    const user = sessionUser(res);
    if (!user) throw new Error("로그인에 실패했습니다. 아이디와 비밀번호를 확인하세요.");
    setAuth((a) => ({ status: "ready", mode: res.auth_mode || a.mode, user }));
    userRef.current = user.id;
    const team = storedTeam(user.id) ?? teamRef.current;
    teamRef.current = team;
    setTeamIdState(team);
    writeUrl(viewRef.current, user.id, team, false);
    return user;
  }, []);

  const login = useCallback(
    async (body: LoginRequest) => applySession(await api.login(body)),
    [api, applySession],
  );
  const register = useCallback(
    async (body: RegisterRequest) => applySession(await api.register(body)),
    [api, applySession],
  );
  const logout = useCallback(async () => {
    try {
      await api.logout();
    } catch (err) {
      // Unreachable server: the cookie may still be valid, so do not pretend we logged out.
      if (err instanceof ApiError && err.status === 0) throw err;
    }
    setAuth((a) => ({ ...a, user: null }));
    userRef.current = demoUserId;
    const team = storedTeam(demoUserId) ?? DEFAULT_TEAM_ID;
    teamRef.current = team;
    setTeamIdState(team);
    writeUrl(viewRef.current, demoUserId, team, false);
  }, [api, demoUserId]);

  const openAuth = useCallback((d: Exclude<AuthDialog, null>) => setAuthDialog(d), []);
  const closeAuth = useCallback(() => setAuthDialog(null), []);

  /* ---------- §8 local PC bridge ---------- */

  const [bridgeStatus, setBridgeStatus] = useState<BridgeState["status"]>("checking");
  const [bridgeHealth, setBridgeHealth] = useState<BridgeHealthResponse | null>(null);
  const [hasToken, setHasToken] = useState(() => bridgeClient.isPaired());
  const [bridgeEnabled, setBridgeEnabledState] = useState(initialBridgePref);
  const [bridgeTick, setBridgeTick] = useState(0);

  useEffect(() => {
    const ctrl = new AbortController();
    setBridgeStatus((s) => (s === "online" ? s : "checking"));
    bridgeClient
      .health(ctrl.signal)
      .then((h) => {
        if (ctrl.signal.aborted) return;
        setBridgeHealth(h);
        setBridgeStatus("online");
        setHasToken(bridgeClient.isPaired());
      })
      .catch(() => {
        if (ctrl.signal.aborted) return;
        setBridgeHealth(null);
        setBridgeStatus("offline");
      });
    return () => ctrl.abort();
  }, [bridgeClient, bridgeTick]);

  const recheckBridge = useCallback(() => setBridgeTick((t) => t + 1), []);
  const syncBridgePairing = useCallback(() => setHasToken(bridgeClient.isPaired()), [bridgeClient]);

  const pairBridge = useCallback(
    async (code: string) => {
      const res = await bridgeClient.pairVerify(code);
      setHasToken(true);
      setBridgeHealth((h) => (h ? { ...h, providers: res.providers?.length ? res.providers : h.providers } : h));
      setBridgeStatus("online");
    },
    [bridgeClient],
  );
  const unpairBridge = useCallback(() => {
    bridgeClient.unpair();
    setHasToken(false);
  }, [bridgeClient]);
  const setBridgeEnabled = useCallback((on: boolean) => {
    setBridgeEnabledState(on);
    try {
      window.localStorage.setItem(BRIDGE_PREF_KEY, on ? "on" : "off");
    } catch {
      /* storage unavailable */
    }
  }, []);

  const bridgePaired = bridgeStatus === "online" && !!bridgeHealth && (hasToken || !bridgeHealth.pairing_required);
  const bridgeProviders = useMemo(
    () => (bridgePaired ? (bridgeHealth?.providers ?? []).filter((p) => p.available) : []),
    [bridgePaired, bridgeHealth],
  );
  const bridge: BridgeState = {
    status: bridgeStatus,
    health: bridgeHealth,
    paired: bridgePaired,
    providers: bridgeProviders,
    enabled: bridgeEnabled,
  };
  const bridgeRouteFor = useCallback(
    (provider: string) => bridgePaired && bridgeEnabled && bridgeProviders.some((p) => p.id === provider),
    [bridgePaired, bridgeEnabled, bridgeProviders],
  );

  // "Live" connector status: poll server and bridge quietly while the tab is visible.
  const reloadHealth = health.reload;
  useEffect(() => {
    const id = window.setInterval(() => {
      if (document.visibilityState !== "visible") return;
      reloadHealth();
      recheckBridge();
    }, HEALTH_POLL_MS);
    return () => window.clearInterval(id);
  }, [reloadHealth, recheckBridge]);

  /* ---------- §9 teams ---------- */

  const requiresLogin = auth.status === "ready" && auth.mode === "strict" && !auth.user;
  const [teamsTick, setTeamsTick] = useState(0);
  const [teamsRaw, setTeamsRaw] = useState<TeamsState & { owner: UserId | null }>({
    owner: null,
    status: "idle",
    teams: [],
    error: null,
  });

  useEffect(() => {
    if (auth.status !== "ready" || requiresLogin) {
      setTeamsRaw({ owner: null, status: "idle", teams: [], error: null });
      return;
    }
    const owner = userId;
    const ctrl = new AbortController();
    // A different user never sees the previous user's team list, not even while loading.
    setTeamsRaw((s) =>
      s.owner === owner ? { ...s, status: "loading", error: null } : { owner, status: "loading", teams: [], error: null },
    );
    api
      .listTeams(ctrl.signal)
      .then((res) => {
        if (!ctrl.signal.aborted)
          setTeamsRaw({
            owner,
            status: "ready",
            teams: res.teams.filter((t) => TEAM_ID_PATTERN.test(t.id)).map(cleanTeam),
            error: null,
          });
      })
      .catch((err: unknown) => {
        if (ctrl.signal.aborted) return;
        setTeamsRaw({ owner, status: "error", teams: [], error: errorMessage(err) });
      });
    return () => ctrl.abort();
  }, [api, auth.status, requiresLogin, userId, teamsTick]);

  const teamsForUser = teamsRaw.owner === userId ? teamsRaw.teams : [];
  const teams: TeamsState = {
    status: teamsRaw.owner === userId || teamsRaw.status === "idle" ? teamsRaw.status : "loading",
    teams: teamsForUser,
    error: teamsRaw.owner === userId ? teamsRaw.error : null,
  };

  const setTeamId = useCallback((id: TeamId) => {
    if (!TEAM_ID_PATTERN.test(id)) return;
    teamRef.current = id;
    setTeamIdState(id);
    storeTeam(userRef.current, id);
    writeUrl(viewRef.current, userRef.current, id, true);
  }, []);
  const reloadTeams = useCallback(() => setTeamsTick((t) => t + 1), []);
  const adoptTeam = useCallback(
    (raw: TeamSummary) => {
      if (!TEAM_ID_PATTERN.test(raw.id)) return;
      const team = cleanTeam(raw);
      const owner = userRef.current;
      setTeamsRaw((s) =>
        s.owner === owner
          ? { ...s, teams: s.teams.some((t) => t.id === team.id) ? s.teams : [...s.teams, team] }
          : { owner, status: "ready", teams: [team], error: null },
      );
      setTeamId(team.id);
      reloadTeams();
    },
    [setTeamId, reloadTeams],
  );

  // Keep the active team inside the caller's own teams: last used, then default, then the first.
  useEffect(() => {
    if (teamsRaw.owner !== userId || teamsRaw.status !== "ready" || teamsRaw.teams.length === 0) return;
    if (teamsRaw.teams.some((t) => t.id === teamId)) return;
    const ids = teamsRaw.teams.map((t) => t.id);
    const remembered = storedTeam(userId);
    const next =
      remembered && ids.includes(remembered) ? remembered : ids.includes(DEFAULT_TEAM_ID) ? DEFAULT_TEAM_ID : ids[0];
    teamRef.current = next;
    setTeamIdState(next);
    writeUrl(viewRef.current, userId, next, false);
  }, [teamsRaw, userId, teamId]);

  const activeTeam = teamsForUser.find((t) => t.id === teamId) ?? null;
  const needsTeam =
    teamsRaw.owner === userId &&
    teamsRaw.status === "ready" &&
    teamsRaw.teams.length === 0 &&
    (!!auth.user || auth.mode === "strict");
  const teamContextReady =
    auth.status !== "ready" ||
    requiresLogin ||
    (teamsRaw.owner === userId &&
      (teamsRaw.status === "error" ||
        (teamsRaw.teams.length === 0 ? teamsRaw.status === "ready" : teamsRaw.teams.some((t) => t.id === teamId))));

  /* Team manager dialog + `?join=TSI-...` invite links */

  const [teamDialog, setTeamDialog] = useState<TeamDialogState | null>(null);
  const [pendingJoin, setPendingJoin] = useState<string | null>(() => normalizeInviteCode(readUrl().join));
  const askedLoginForJoin = useRef(false);
  const openTeamManager = useCallback(
    (tab: TeamTab = "teams", joinCode?: string) => setTeamDialog({ tab, joinCode }),
    [],
  );
  const closeTeamManager = useCallback(() => setTeamDialog(null), []);
  const clearJoinParam = useCallback(() => {
    const params = new URLSearchParams(window.location.search);
    if (!params.has("join")) return;
    params.delete("join");
    const qs = params.toString();
    window.history.replaceState(null, "", `${window.location.pathname}${qs ? `?${qs}` : ""}${window.location.hash}`);
  }, []);

  useEffect(() => {
    if (!pendingJoin || auth.status !== "ready") return;
    if (requiresLogin) {
      // Strict mode: sign in first; the invite opens right after.
      if (!askedLoginForJoin.current) {
        askedLoginForJoin.current = true;
        setAuthDialog("login");
      }
      return;
    }
    setTeamDialog({ tab: "invite", joinCode: pendingJoin });
    setPendingJoin(null);
  }, [pendingJoin, auth.status, requiresLogin]);

  /* ---------- URL + demo user ---------- */

  useEffect(() => {
    writeUrl(view, userId, teamId, false);
    const onPop = () => {
      const s = readUrl();
      setViewState(s.view);
      if (s.user && USER_ID_PATTERN.test(s.user)) setDemoUserId(s.user);
      if (s.team && TEAM_ID_PATTERN.test(s.team)) setTeamIdState(s.team);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
    // Sync once on mount; later changes push their own history entries.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const setView = useCallback((v: View) => {
    setViewState(v);
    writeUrl(v, userRef.current, teamRef.current, true);
  }, []);

  const setUserId = useCallback(
    (u: UserId) => {
      if (!USER_ID_PATTERN.test(u)) return;
      // A verified session always wins server-side, so the demo switcher is inert while logged in.
      if (auth.user) return;
      userRef.current = u;
      setDemoUserId(u);
      try {
        window.localStorage.setItem(STORAGE_KEY, u);
      } catch {
        /* storage unavailable */
      }
      // Each user keeps their own last team; membership is re-checked once their teams load.
      const team = storedTeam(u) ?? teamRef.current;
      teamRef.current = team;
      setTeamIdState(team);
      writeUrl(viewRef.current, u, team, true);
    },
    [auth.user],
  );

  const baseUsers = health.data?.demo_users?.length ? health.data.demo_users : FALLBACK_USERS;
  const users = useMemo(
    () => (auth.user && !baseUsers.some((u) => u.id === auth.user?.id) ? [...baseUsers, auth.user] : baseUsers),
    [baseUsers, auth.user],
  );
  const currentUser = auth.user ?? users.find((u) => u.id === userId);

  const nextToast = useRef(1);
  const dismissToast = useCallback((id: number) => setToasts((ts) => ts.filter((t) => t.id !== id)), []);
  const notify = useCallback(
    (text: string, tone: Toast["tone"] = "success") => {
      const id = nextToast.current++;
      setToasts((ts) => [...ts.slice(-2), { id, tone, text }]);
      window.setTimeout(() => dismissToast(id), tone === "error" ? 7000 : 4200);
    },
    [dismissToast],
  );

  const bumpTeam = useCallback(() => setTeamRevision((r) => r + 1), []);

  const value: AppContextValue = {
    api,
    bridgeClient,
    view,
    setView,
    userId,
    setUserId,
    users,
    currentUser,
    health,
    auth,
    requiresLogin,
    login,
    register,
    logout,
    authDialog,
    openAuth,
    closeAuth,
    bridge,
    recheckBridge,
    pairBridge,
    unpairBridge,
    setBridgeEnabled,
    syncBridgePairing,
    bridgeRouteFor,
    teamId,
    setTeamId,
    teams,
    activeTeam,
    activeTeamName: activeTeam?.name || teamId,
    reloadTeams,
    adoptTeam,
    needsTeam,
    teamContextReady,
    teamDialog,
    openTeamManager,
    closeTeamManager,
    clearJoinParam,
    teamRevision,
    bumpTeam,
    toasts,
    notify,
    dismissToast,
  };

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error("useApp must be used inside <AppProvider>");
  return ctx;
}

export function userName(users: DemoUser[], id: string | null | undefined): string {
  if (!id) return "";
  if (id === "team-ai") return "팀 AI";
  return users.find((u) => u.id === id)?.name ?? id;
}

