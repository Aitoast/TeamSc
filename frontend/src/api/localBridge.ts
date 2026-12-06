/**
 * Local PC CLI Bridge client (contracts/api_contract.md §8, Mode 1).
 *
 * The bridge is a small daemon on each teammate's own PC at 127.0.0.1:8765.
 * Private prompts, local file contents and local subscription CLI sessions go
 * to it directly from the browser and never touch the central server.
 *
 * - The pairing code is verified once (`POST /bridge/pair/verify`) and then
 *   persisted in localStorage, keyed by this app's origin, and sent as
 *   `X-Bridge-Token` on every protected call.
 * - No cookies are sent to the bridge (`credentials: "omit"`): the central
 *   session cookie has no business on another origin.
 * - Responses are scrubbed with the same zero-exposure guard as the API client.
 */
import { redactInternal, scrubInternalKeys } from "../lib/privacy";
import { ApiError, type HttpMethod } from "./client";
import type {
  BridgeChatRequest,
  BridgeChatResponse,
  BridgeDistillRequest,
  BridgeDistillResponse,
  BridgeHealthResponse,
  BridgePairVerifyResponse,
} from "./types";

export const BRIDGE_BASE_URL = "http://127.0.0.1:8765";

/** The full §8 surface. Tests assert the client covers every row. */
export const BRIDGE_ENDPOINTS = {
  health: { method: "GET", path: "/bridge/health" },
  pairVerify: { method: "POST", path: "/bridge/pair/verify" },
  chat: { method: "POST", path: "/bridge/chat" },
  publishDistill: { method: "POST", path: "/bridge/publish/distill" },
} as const satisfies Record<string, { method: HttpMethod; path: string }>;

export type BridgeEndpointKey = keyof typeof BRIDGE_ENDPOINTS;

/** Routes that require the X-Bridge-Token header. */
const PROTECTED: ReadonlySet<BridgeEndpointKey> = new Set(["chat", "publishDistill"]);

const TOKEN_KEY_PREFIX = "teamsync.bridgeToken:";
/** Health probes must fail fast so the connector dialog never hangs on a closed port. */
export const BRIDGE_HEALTH_TIMEOUT_MS = 1500;

export class BridgeError extends ApiError {
  constructor(status: number, detail: string) {
    super(status, detail);
    this.name = "BridgeError";
  }
}

export function bridgeTokenKey(origin: string): string {
  return `${TOKEN_KEY_PREFIX}${origin}`;
}

export interface LocalBridgeOptions {
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  /** Defaults to window.localStorage. */
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null;
  /** Defaults to window.location.origin; the token is stored per origin. */
  origin?: string;
}

function defaultStorage(): LocalBridgeOptions["storage"] {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

const BRIDGE_STATUS_MESSAGES: Record<number, string> = {
  400: "로컬 브리지 요청 형식이 올바르지 않습니다.",
  401: "로컬 브리지 페어링이 만료되었습니다. 페어링 코드를 다시 입력하세요.",
  403: "로컬 브리지가 이 요청을 거부했습니다. 페어링 코드를 다시 확인하세요.",
  404: "로컬 브리지가 이 기능을 지원하지 않습니다. 브리지를 업데이트하세요.",
  502: "내 PC의 AI CLI 실행에 실패했습니다.",
  504: "내 PC의 AI 응답 시간이 초과되었습니다.",
};

async function readBridgeDetail(res: Response): Promise<string> {
  try {
    const body: unknown = await res.json();
    if (body && typeof body === "object" && "detail" in body) {
      const d = (body as { detail: unknown }).detail;
      if (typeof d === "string" && d.trim()) return d;
    }
  } catch {
    /* non-JSON error body */
  }
  return BRIDGE_STATUS_MESSAGES[res.status] ?? `로컬 브리지 요청이 실패했습니다 (${res.status}).`;
}

export function createLocalBridge(options: LocalBridgeOptions = {}) {
  const baseUrl = options.baseUrl ?? BRIDGE_BASE_URL;
  const doFetch: typeof fetch = options.fetchImpl ?? ((...args) => fetch(...args));
  const storage = options.storage === undefined ? defaultStorage() : options.storage;
  const origin = options.origin ?? (typeof window !== "undefined" ? window.location.origin : "local");
  const tokenKey = bridgeTokenKey(origin);

  function getToken(): string | null {
    try {
      const t = storage?.getItem(tokenKey);
      return t && t.trim() ? t : null;
    } catch {
      return null;
    }
  }

  function setToken(token: string): void {
    try {
      storage?.setItem(tokenKey, token);
    } catch {
      /* storage unavailable: pairing lasts for this page only */
    }
  }

  function clearToken(): void {
    try {
      storage?.removeItem(tokenKey);
    } catch {
      /* storage unavailable */
    }
  }

  async function request<T>(
    key: BridgeEndpointKey,
    init: { body?: unknown; signal?: AbortSignal; token?: string } = {},
  ): Promise<T> {
    const { method, path } = BRIDGE_ENDPOINTS[key];
    const headers: Record<string, string> = { Accept: "application/json" };
    if (PROTECTED.has(key)) {
      const token = init.token ?? getToken();
      if (!token) throw new BridgeError(401, "내 PC 로컬 브리지와 아직 페어링하지 않았습니다.");
      headers["X-Bridge-Token"] = token;
    }
    if (init.body !== undefined) headers["Content-Type"] = "application/json; charset=utf-8";

    let res: Response;
    try {
      res = await doFetch(`${baseUrl}${path}`, {
        method,
        headers,
        credentials: "omit",
        body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
        signal: init.signal,
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError" && init.signal?.aborted) throw err;
      throw new BridgeError(0, "내 PC 로컬 브리지(127.0.0.1:8765)에 연결할 수 없습니다.");
    }
    if (!res.ok) {
      // A rejected token is stale: forget it so the UI drops back to "pairing needed".
      if (PROTECTED.has(key) && (res.status === 401 || res.status === 403)) clearToken();
      throw new BridgeError(res.status, await readBridgeDetail(res));
    }
    const data: unknown = await res.json();
    return scrubInternalKeys(data) as T;
  }

  return {
    baseUrl,
    tokenKey,
    getToken,
    clearToken,
    isPaired: () => getToken() !== null,

    /** GET /bridge/health with a short timeout (the port is usually closed). */
    health: async (signal?: AbortSignal): Promise<BridgeHealthResponse> => {
      const ctrl = new AbortController();
      const onAbort = () => ctrl.abort();
      signal?.addEventListener("abort", onAbort);
      const timer = setTimeout(() => ctrl.abort(), BRIDGE_HEALTH_TIMEOUT_MS);
      try {
        return await request<BridgeHealthResponse>("health", { signal: ctrl.signal });
      } catch (err) {
        if (signal?.aborted) throw err;
        if (err instanceof BridgeError) throw err;
        throw new BridgeError(0, "내 PC 로컬 브리지(127.0.0.1:8765)에 연결할 수 없습니다.");
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
      }
    },

    /** POST /bridge/pair/verify; persists the token only when the bridge accepts it. */
    pairVerify: async (rawToken: string): Promise<BridgePairVerifyResponse> => {
      const token = rawToken.trim();
      if (!token) throw new BridgeError(400, "페어링 코드를 입력하세요.");
      const res = await request<BridgePairVerifyResponse>("pairVerify", { body: { token } });
      if (!res.paired) throw new BridgeError(403, "페어링 코드가 맞지 않습니다. 브리지 터미널에 표시된 코드를 확인하세요.");
      setToken(token);
      return res;
    },

    unpair: () => clearToken(),

    /** POST /bridge/chat: a private Personal AI turn executed on this PC. */
    chat: (body: BridgeChatRequest) =>
      request<BridgeChatResponse>("chat", {
        body: {
          user_id: body.user_id,
          message: body.message,
          provider: body.provider,
          team_brief: body.team_brief,
          context_files: body.context_files,
          previous_turns: body.previous_turns,
        },
      }),

    /** POST /bridge/publish/distill: summarise private work locally before anything leaves the PC. */
    publishDistill: (body: BridgeDistillRequest) =>
      request<BridgeDistillResponse>("publishDistill", {
        body: {
          title: body.title,
          note: body.note,
          attached_files_content: body.attached_files_content,
          provider: body.provider,
        },
      }),
  };
}

export type LocalBridge = ReturnType<typeof createLocalBridge>;

export function bridgeErrorMessage(err: unknown): string {
  if (err instanceof ApiError) return err.detail;
  if (err instanceof Error) return redactInternal(err.message);
  return "로컬 브리지에서 알 수 없는 오류가 발생했습니다.";
}
