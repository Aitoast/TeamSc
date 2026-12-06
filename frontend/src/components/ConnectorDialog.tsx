import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { errorMessage } from "../api/client";
import { bridgeErrorMessage } from "../api/localBridge";
import type { ConnectorLoginSession, PersonalConnector } from "../api/types";
import { formatTime } from "../lib/format";
import { providerShortLabel } from "../lib/providers";
import { redactInternal } from "../lib/privacy";
import { useApp } from "../state/AppContext";
import { useResource } from "../state/useResource";
import { CopyIcon, ExternalIcon, MonitorIcon, RefreshIcon, ServerIcon } from "./Icons";
import { Skeleton } from "./States";

/** Server-side CLI login sessions are polled at this pace while pending (contract §7). */
export const LOGIN_POLL_MS = 2000;
const TERMINAL = new Set(["connected", "failed", "expired", "cancelled"]);

/** Only plain web links may become clickable; anything else is shown as text. */
export function safeHttpUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw);
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : null;
  } catch {
    return null;
  }
}

/* ---------- (a) Local PC bridge ---------- */

function LocalBridgeSection() {
  const { bridge, recheckBridge, pairBridge, unpairBridge, setBridgeEnabled, notify } = useApp();
  const ids = useId();
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onPair(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await pairBridge(code);
      setCode("");
      notify("내 PC 로컬 브리지와 연결했습니다. 개인 AI가 이 PC에서 실행됩니다.");
    } catch (err) {
      setError(bridgeErrorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const state = bridge.paired ? "paired" : bridge.status === "online" ? "unpaired" : bridge.status;
  const tag =
    state === "paired"
      ? { cls: "tag-ok", text: "연결됨" }
      : state === "unpaired"
        ? { cls: "tag-warn", text: "페어링 필요" }
        : state === "checking"
          ? { cls: "tag-off", text: "확인 중" }
          : { cls: "tag-off", text: "감지 안 됨" };
  const localProviders = bridge.health?.providers ?? [];

  return (
    <section className="conn-section" aria-labelledby={`${ids}-h`}>
      <div className="conn-head">
        <MonitorIcon size={18} />
        <h3 id={`${ids}-h`} className="conn-title">
          내 PC 로컬 브리지 (권장)
        </h3>
        <span className={`tag ${tag.cls}`}>{tag.text}</span>
      </div>
      <p className="conn-lead">
        개인 AI 대화와 공유 초안 정리를 내 PC의 구독 CLI로 실행합니다. 개인 프롬프트는 중앙 서버로 가지 않습니다.
      </p>

      {state === "offline" || state === "checking" ? (
        <div className="conn-row-actions">
          <p className="conn-detail">
            {state === "checking" ? (
              "127.0.0.1:8765 확인 중"
            ) : (
              <>
                내 PC에서 브리지를 실행한 뒤 다시 확인하세요 (<code>127.0.0.1:8765</code>).
              </>
            )}
          </p>
          <button type="button" className="btn btn-quiet btn-sm" onClick={recheckBridge} disabled={state === "checking"}>
            다시 확인
          </button>
        </div>
      ) : null}

      {state === "unpaired" ? (
        <form className="pair-form" onSubmit={onPair}>
          <label htmlFor={`${ids}-code`} className="field-label">
            페어링 코드
          </label>
          <div className="inline-field">
            <input
              id={`${ids}-code`}
              name="bridge-pairing-code"
              className="input input-code"
              autoComplete="off"
              spellCheck={false}
              placeholder="TSB-XXXX-XXXX"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              aria-describedby={`${ids}-codehelp`}
              aria-invalid={error ? true : undefined}
            />
            <button type="submit" className="btn btn-primary btn-sm" disabled={busy || !code.trim()}>
              {busy ? "확인 중" : "연결"}
            </button>
          </div>
          <p id={`${ids}-codehelp`} className={`field-help${error ? " field-error" : ""}`} role={error ? "alert" : undefined}>
            {error ?? "브리지 터미널에 표시된 코드를 입력하세요. 이 브라우저에만 저장됩니다."}
          </p>
        </form>
      ) : null}

      {localProviders.length > 0 && bridge.status === "online" ? (
        <ul className="tag-row" aria-label="내 PC에서 감지된 CLI">
          {localProviders.map((p) => (
            <li key={p.id}>
              <span className={`tag ${p.available ? "tag-ok" : "tag-off"}`} title={redactInternal(p.detail)}>
                {providerShortLabel(p.id)} {p.available ? "사용 가능" : "감지 안 됨"}
              </span>
            </li>
          ))}
        </ul>
      ) : null}

      {state === "paired" ? (
        <div className="conn-row-actions">
          <label className="check">
            <input
              type="checkbox"
              name="bridge-enabled"
              checked={bridge.enabled}
              onChange={(e) => setBridgeEnabled(e.target.checked)}
            />
            <span className="check-text">개인 AI를 내 PC에서 실행</span>
          </label>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => {
              unpairBridge();
              notify("로컬 브리지 페어링을 해제했습니다.", "info");
            }}
          >
            페어링 해제
          </button>
        </div>
      ) : null}
    </section>
  );
}

/* ---------- (b) Server isolated profile ---------- */

function LoginSessionBox({
  session,
  onUpdate,
  onCancel,
  busy,
}: {
  session: ConnectorLoginSession;
  onUpdate: (s: ConnectorLoginSession) => void;
  onCancel: () => void;
  busy: boolean;
}) {
  const { api, notify } = useApp();
  const onUpdateRef = useRef(onUpdate);
  onUpdateRef.current = onUpdate;
  const pending = !TERMINAL.has(session.status);

  // Poll while pending; one timer at a time, stopped on unmount or a terminal status.
  useEffect(() => {
    if (!pending) return;
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => {
      api
        .getConnectorLoginStatus(session.provider, ctrl.signal)
        .then((s) => {
          if (!ctrl.signal.aborted) onUpdateRef.current(s);
        })
        .catch((err: unknown) => {
          if (ctrl.signal.aborted) return;
          onUpdateRef.current({ ...session, status: "failed", instructions: errorMessage(err) });
        });
    }, LOGIN_POLL_MS);
    return () => {
      ctrl.abort();
      window.clearTimeout(timer);
    };
  }, [api, pending, session]);

  const url = safeHttpUrl(session.verification_url);

  async function copyCode() {
    if (!session.user_code) return;
    try {
      await navigator.clipboard.writeText(session.user_code);
      notify("로그인 코드를 복사했습니다.", "info");
    } catch {
      notify("복사하지 못했습니다. 코드를 직접 선택해 복사하세요.", "error");
    }
  }

  return (
    <div className="login-box" data-status={session.status}>
      {session.instructions ? <p className="login-instr">{redactInternal(session.instructions)}</p> : null}
      {url ? (
        <a className="login-link" href={url} target="_blank" rel="noopener noreferrer">
          <ExternalIcon size={14} />
          <span>{redactInternal(url)}</span>
        </a>
      ) : session.verification_url ? (
        <p className="login-instr">{redactInternal(session.verification_url)}</p>
      ) : null}
      {session.user_code ? (
        <div className="login-code">
          <span className="login-code-label">로그인 코드</span>
          <code className="login-code-value" aria-label="로그인 코드">
            {session.user_code}
          </code>
          <button type="button" className="btn btn-icon" aria-label="로그인 코드 복사" onClick={copyCode}>
            <CopyIcon />
          </button>
        </div>
      ) : null}
      <div className="conn-row-actions">
        <p className="conn-detail" role="status">
          {pending
            ? "로그인 완료를 기다리는 중 (자동 확인)"
            : session.status === "connected"
              ? "연결되었습니다."
              : "로그인이 완료되지 않았습니다. 다시 시도하세요."}
        </p>
        <button type="button" className="btn btn-ghost btn-sm" onClick={onCancel} disabled={busy}>
          {pending ? "취소" : "닫기"}
        </button>
      </div>
    </div>
  );
}

function ConnectorRow({ connector, onChanged }: { connector: PersonalConnector; onChanged: () => void }) {
  const { api, notify } = useApp();
  const initial =
    connector.active_login && !TERMINAL.has(connector.active_login.status) ? connector.active_login : null;
  const [session, setSession] = useState<ConnectorLoginSession | null>(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const label = redactInternal(connector.label) || providerShortLabel(connector.provider);

  async function start() {
    setBusy(true);
    setError(null);
    try {
      const s = await api.startConnectorLogin({ provider: connector.provider });
      if (s.connected || s.status === "connected") {
        notify(`${providerShortLabel(connector.provider)} 계정을 서버 격리 프로필에 연결했습니다.`);
        onChanged();
      } else {
        setSession(s);
      }
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function disconnect(cancelOnly: boolean) {
    setBusy(true);
    setError(null);
    try {
      await api.disconnectConnector({ provider: connector.provider });
      setSession(null);
      notify(
        cancelOnly
          ? `${providerShortLabel(connector.provider)} 로그인을 취소했습니다.`
          : `${providerShortLabel(connector.provider)} 연결을 해제하고 서버 프로필을 지웠습니다.`,
        "info",
      );
      onChanged();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  function onUpdate(s: ConnectorLoginSession) {
    if (s.connected || s.status === "connected") {
      setSession(null);
      notify(`${providerShortLabel(connector.provider)} 계정을 서버 격리 프로필에 연결했습니다.`);
      onChanged();
      return;
    }
    setSession(s);
  }

  const tag = connector.connected
    ? { cls: "tag-ok", text: "연결됨" }
    : !connector.cli_detected
      ? { cls: "tag-off", text: "CLI 없음" }
      : session
        ? { cls: "tag-warn", text: "로그인 중" }
        : { cls: "tag-off", text: "미연결" };
  const canLogin = !connector.connected && connector.login_supported && connector.cli_detected && !session;
  const bridgeOnly = connector.login_method === "local_bridge_recommended" && !connector.login_supported;

  return (
    <li className="provider-row" data-available={connector.connected}>
      <div className="provider-main">
        <span className="provider-name">{label}</span>
        <span className={`tag ${tag.cls}`}>{tag.text}</span>
      </div>
      <p className="provider-detail">{redactInternal(connector.status_detail)}</p>
      {bridgeOnly ? <p className="provider-hint">로컬 PC 브리지에서 연결하세요.</p> : null}
      {error ? (
        <p className="provider-hint field-error" role="alert">
          {error}
        </p>
      ) : null}
      {session ? (
        <LoginSessionBox session={session} onUpdate={onUpdate} onCancel={() => void disconnect(true)} busy={busy} />
      ) : null}
      {canLogin || connector.connected ? (
        <div className="conn-row-actions conn-row-end">
          {canLogin ? (
            <button type="button" className="btn btn-quiet btn-sm" onClick={start} disabled={busy}>
              {busy ? "시작 중" : "연결하기"}
            </button>
          ) : null}
          {connector.connected ? (
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => void disconnect(false)} disabled={busy}>
              연결 해제
            </button>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

function ServerProfileSection({ refreshKey }: { refreshKey: number }) {
  const { api, userId, requiresLogin, openAuth } = useApp();
  const ids = useId();
  const [tick, setTick] = useState(0);
  const connectors = useResource(
    (signal) =>
      requiresLogin
        ? Promise.resolve({ user_id: userId, profiles_isolated: true, connectors: [] as PersonalConnector[] })
        : api.getPersonalConnectors(signal),
    [api, userId, requiresLogin, refreshKey, tick],
  );

  return (
    <section className="conn-section" aria-labelledby={`${ids}-h`}>
      <div className="conn-head">
        <ServerIcon size={18} />
        <h3 id={`${ids}-h`} className="conn-title">
          서버 격리 프로필 (내 계정 연결)
        </h3>
      </div>
      <p className="conn-lead">
        로컬 브리지를 쓸 수 없을 때, 서버에 나만의 격리된 CLI 프로필을 만들어 내 구독 계정으로 로그인합니다.
      </p>
      {requiresLogin ? (
        <div className="conn-row-actions">
          <p className="conn-detail">로그인한 뒤 내 계정 CLI를 연결할 수 있습니다.</p>
          <button type="button" className="btn btn-quiet btn-sm" onClick={() => openAuth("login")}>
            로그인
          </button>
        </div>
      ) : connectors.status === "loading" && !connectors.data ? (
        <Skeleton lines={3} label="서버 격리 프로필을 불러오는 중" />
      ) : connectors.status === "error" && !connectors.data ? (
        <div className="conn-row-actions">
          <p className="popover-error" role="alert">
            {connectors.error}
          </p>
          <button type="button" className="btn btn-quiet btn-sm" onClick={connectors.reload}>
            다시 시도
          </button>
        </div>
      ) : connectors.data && connectors.data.connectors.length > 0 ? (
        <ul className="provider-list" aria-label="서버 격리 프로필 연결 목록">
          {connectors.data.connectors.map((c) => (
            <ConnectorRow key={`${userId}:${c.provider}`} connector={c} onChanged={() => setTick((t) => t + 1)} />
          ))}
        </ul>
      ) : (
        <p className="conn-detail">이 서버에서 연결할 수 있는 CLI가 없습니다.</p>
      )}
    </section>
  );
}

/* ---------- (c) Server provider summary ---------- */

function ServerProvidersSection() {
  const { health } = useApp();
  const ids = useId();
  const providers = health.data?.providers ?? [];
  return (
    <section className="conn-section" aria-labelledby={`${ids}-h`}>
      <div className="conn-head">
        <h3 id={`${ids}-h`} className="conn-title">
          서버 공급자 요약
        </h3>
      </div>
      {health.status === "error" && !health.data ? (
        <p className="popover-error" role="alert">
          {health.error} 백엔드를 <code>uvicorn</code>으로 실행했는지 확인하세요.
        </p>
      ) : !health.data ? (
        <Skeleton lines={4} label="연결 상태를 불러오는 중" />
      ) : (
        <>
          <ul className="provider-list">
            {providers.map((p) => (
              <li key={p.id} className="provider-row" data-available={p.available}>
                <div className="provider-main">
                  <span className="provider-name">{redactInternal(p.label)}</span>
                  <span className={`tag ${p.available ? "tag-ok" : "tag-off"}`}>
                    {p.available ? "사용 가능" : "감지 안 됨"}
                  </span>
                </div>
                <p className="provider-detail">
                  <span className="provider-mode">{p.mode}</span> {redactInternal(p.detail)}
                </p>
                <p className="provider-hint">{redactInternal(p.auth_hint)}</p>
              </li>
            ))}
          </ul>
          <p className="popover-foot">Herdr 환경: {health.data.herdr_env ? "활성 (HERDR_ENV=1)" : "비활성"}</p>
        </>
      )}
    </section>
  );
}

/** The 'AI 연결' dialog: local bridge first, then the server profile, then the server summary. */
export function ConnectorDialog({ id }: { id: string }) {
  const { health, recheckBridge } = useApp();
  const [refreshKey, setRefreshKey] = useState(0);
  return (
    <div className="popover popover-wide" id={id} role="dialog" aria-label="구독 CLI 연결 상태">
      <div className="popover-head">
        <div>
          <p className="popover-title">AI 연결</p>
          <p className="popover-meta">
            {health.data ? `서버 시각 ${formatTime(health.data.server_time)}, 30초마다 갱신` : "백엔드 상태 확인 중"}
          </p>
        </div>
        <button
          type="button"
          className="btn btn-icon"
          aria-label="연결 상태 새로고침"
          onClick={() => {
            health.reload();
            recheckBridge();
            setRefreshKey((k) => k + 1);
          }}
          disabled={health.status === "loading"}
        >
          <RefreshIcon />
        </button>
      </div>
      <LocalBridgeSection />
      <ServerProfileSection refreshKey={refreshKey} />
      <ServerProvidersSection />
    </div>
  );
}
