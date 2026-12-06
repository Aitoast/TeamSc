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
import { ApiError, createApiClient, type ApiClient } from "../api/client";
import { createLocalBridge, type LocalBridge } from "../api/localBridge";
import {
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
  type UserId,
} from "../api/types";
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
const BRIDGE_PREF_KEY = "teamsync.bridgeEnabled";
const HEALTH_POLL_MS = 30_000;

function readUrl(): { view: View; user: string | null } {
  const params = new URLSearchParams(window.location.search);
  const view = params.get("view") === "personal" ? "personal" : "team";
  return { view, user: params.get("user") };
}

function writeUrl(view: View, user: string, push: boolean) {
  const params = new URLSearchParams(window.location.search);
  params.set("view", view);
  params.set("user", user);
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
  const [auth, setAuth] = useState<AuthState>({ status: "loading", mode: "hybrid", user: null });
  const [authDialog, setAuthDialog] = useState<AuthDialog>(null);
  const [teamRevision, setTeamRevision] = useState(0);
  const [toasts, setToasts] = useState<Toast[]>([]);

  const userId: UserId = auth.user?.id ?? demoUserId;
  const userRef = useRef(userId);
  userRef.current = userId;
  // In strict mode the demo header would be rejected (401), so send none until login.
  // Before /api/auth/me answers the mode is unknown, so the header waits for it too.
  const sendIdRef = useRef<boolean>(false);
  sendIdRef.current = !!auth.user || (auth.status === "ready" && auth.mode !== "strict");

  const api = useMemo(
    () => apiOverride ?? createApiClient({ getUserId: () => (sendIdRef.current ? userRef.current : null) }),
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
    const params = new URLSearchParams(window.location.search);
    writeUrl(params.get("view") === "personal" ? "personal" : "team", user.id, false);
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
    const params = new URLSearchParams(window.location.search);
    writeUrl(params.get("view") === "personal" ? "personal" : "team", demoUserId, false);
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

  /* ---------- URL + demo user ---------- */

  useEffect(() => {
    writeUrl(view, userId, false);
    const onPop = () => {
      const s = readUrl();
      setViewState(s.view);
      if (s.user && USER_ID_PATTERN.test(s.user)) setDemoUserId(s.user);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
    // Sync once on mount; later changes push their own history entries.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const setView = useCallback((v: View) => {
    setViewState(v);
    writeUrl(v, userRef.current, true);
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
      const params = new URLSearchParams(window.location.search);
      writeUrl(params.get("view") === "personal" ? "personal" : "team", u, true);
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
    requiresLogin: auth.status === "ready" && auth.mode === "strict" && !auth.user,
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

