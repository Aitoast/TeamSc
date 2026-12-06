import { useEffect, useId, useRef, useState } from "react";
import { useApp } from "../state/AppContext";
import { errorMessage } from "../api/client";
import { ConnectorDialog } from "./ConnectorDialog";
import { ChevronIcon, LockIcon, LogoutIcon, MonitorIcon, PlugIcon, TeamIcon, UserIcon } from "./Icons";

function ModeSwitch() {
  const { view, setView } = useApp();
  return (
    <nav className="mode-switch" aria-label="작업 화면 전환" data-active={view}>
      <button
        type="button"
        className="mode-option mode-option-team"
        aria-current={view === "team" ? "page" : undefined}
        onClick={() => setView("team")}
      >
        <TeamIcon />
        <span>팀 협업 화면</span>
        <span className="mode-sub">Team Hub</span>
      </button>
      <button
        type="button"
        className="mode-option mode-option-personal"
        aria-current={view === "personal" ? "page" : undefined}
        onClick={() => setView("personal")}
      >
        <LockIcon />
        <span>개인 작업 화면</span>
        <span className="mode-sub">Personal Studio</span>
      </button>
    </nav>
  );
}

function UserSwitcher() {
  const { users, userId, setUserId, currentUser } = useApp();
  const id = useId();
  return (
    <div className="user-switcher">
      <label htmlFor={id} className="user-switcher-label">
        현재 사용자
      </label>
      <div className="select-wrap">
        <select
          id={id}
          name="active-user"
          className="select"
          value={userId}
          onChange={(e) => setUserId(e.target.value)}
          title="X-User-Id 헤더로 전송됩니다"
        >
          {!currentUser ? <option value={userId}>{userId}</option> : null}
          {users.map((u) => (
            <option key={u.id} value={u.id}>
              {u.name === u.id ? u.id : `${u.name} (${u.id})`}
              {u.role ? ` — ${u.role}` : ""}
            </option>
          ))}
        </select>
        <ChevronIcon className="select-chevron" />
      </div>
    </div>
  );
}

function ConnectorStatus() {
  const { health, bridge } = useApp();
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const panelId = useId();

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const providers = health.data?.providers ?? [];
  const available = providers.filter((p) => p.available).length;
  const offline = health.status === "error" && !health.data;

  return (
    <div className="connector" ref={wrapRef}>
      <button
        type="button"
        className="btn btn-quiet connector-trigger"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((o) => !o)}
        data-state={offline ? "offline" : "ok"}
      >
        <PlugIcon />
        <span>AI 연결</span>
        {bridge.paired ? (
          <span className="connector-local" title="내 PC 로컬 브리지 연결됨">
            <MonitorIcon size={14} />
            <span className="visually-hidden">내 PC 연결됨</span>
          </span>
        ) : null}
        <span className="connector-count num">{offline ? "서버 꺼짐" : health.data ? `${available}/${providers.length}` : "확인 중"}</span>
      </button>
      {open ? <ConnectorDialog id={panelId} /> : null}
    </div>
  );
}

function AccountControls() {
  const { auth, currentUser, userId, logout, openAuth, notify } = useApp();
  const [busy, setBusy] = useState(false);

  if (auth.user) {
    const u = auth.user;
    return (
      <div className="account" aria-label="로그인한 사용자">
        <span className="account-badge" title={u.role ? `${u.role}, 세션 로그인` : "세션 로그인"}>
          <span className="account-avatar" aria-hidden="true">
            {(u.name || u.id).slice(0, 1)}
          </span>
          <span className="account-name">{u.name && u.name !== u.id ? `${u.name} (${u.id})` : u.id}</span>
        </span>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            try {
              await logout();
              notify("로그아웃했습니다.", "info");
            } catch (err) {
              notify(errorMessage(err), "error");
            } finally {
              setBusy(false);
            }
          }}
        >
          <LogoutIcon />
          로그아웃
        </button>
      </div>
    );
  }

  if (auth.mode === "strict") {
    return (
      <button type="button" className="btn btn-primary btn-sm" onClick={() => openAuth("login")}>
        <UserIcon />
        로그인
      </button>
    );
  }

  // Hybrid demo mode: the X-User-Id switcher stays available next to an optional login.
  return (
    <>
      <UserSwitcher />
      <button
        type="button"
        className="btn btn-quiet btn-sm"
        onClick={() => openAuth("login")}
        title={currentUser ? `${userId} 데모 사용자로 보는 중` : undefined}
      >
        <UserIcon />
        로그인
      </button>
    </>
  );
}

export function TopBar() {
  const { view, setView, userId } = useApp();
  return (
    <header className="topbar" data-mode={view}>
      <div className="topbar-inner">
        <a
          className="wordmark"
          href={`?view=team&user=${encodeURIComponent(userId)}`}
          aria-label="TeamSync AI 팀 협업 화면으로"
          onClick={(e) => {
            e.preventDefault();
            setView("team");
          }}
        >
          <span className="wordmark-mark" aria-hidden="true">
            T
          </span>
          <span className="wordmark-text">TeamSync AI</span>
        </a>
        <ModeSwitch />
        <div className="topbar-tools">
          <ConnectorStatus />
          <AccountControls />
        </div>
      </div>
    </header>
  );
}
