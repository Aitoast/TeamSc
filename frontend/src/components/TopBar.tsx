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

/** v0.3 active team: quick switch + the '팀 관리 / 초대' entry point. */
function TeamSwitcher() {
  const { teams, teamId, setTeamId, activeTeamName, openTeamManager, needsTeam } = useApp();
  const id = useId();
  if (needsTeam) {
    return (
      <button type="button" className="btn btn-quiet btn-sm team-trigger" onClick={() => openTeamManager("create")}>
        <TeamIcon />
        <span>팀 만들기 / 참여</span>
      </button>
    );
  }
  const list = teams.teams;
  return (
    <div className="team-switcher">
      <label htmlFor={id} className="visually-hidden">
        현재 팀
      </label>
      <div className="select-wrap select-sm team-select">
        <select
          id={id}
          name="active-team"
          className="select"
          value={teamId}
          onChange={(e) => setTeamId(e.target.value)}
          title="X-Team-Id 헤더로 전송됩니다"
          disabled={list.length <= 1}
        >
          {!list.some((t) => t.id === teamId) ? <option value={teamId}>{activeTeamName}</option> : null}
          {list.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name || t.id}
            </option>
          ))}
        </select>
        <ChevronIcon className="select-chevron" />
      </div>
      <button
        type="button"
        className="btn btn-quiet btn-sm team-trigger"
        onClick={() => openTeamManager("teams")}
        aria-label="팀 관리 / 초대"
        title="팀 관리 / 초대"
      >
        <TeamIcon />
        <span className="team-trigger-text">팀 관리 / 초대</span>
      </button>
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
        <span className="connector-label">AI 연결</span>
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

/**
 * The bar is two rows whose height depends on width and on what the user can see
 * (team tools, login state). Publish its real height as --topbar-h so sticky offsets,
 * scroll padding and the chat column never sit under it. Static (mobile) bar: no offset.
 */
function useTopbarHeight() {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const el = ref.current;
    const root = document.documentElement;
    if (!el || typeof ResizeObserver === "undefined") return;
    const apply = () => {
      if (window.getComputedStyle(el).position === "sticky") {
        root.style.setProperty("--topbar-h", `${Math.ceil(el.getBoundingClientRect().height)}px`);
      } else {
        root.style.removeProperty("--topbar-h");
      }
    };
    apply();
    const ro = new ResizeObserver(apply);
    ro.observe(el);
    window.addEventListener("resize", apply);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", apply);
      root.style.removeProperty("--topbar-h");
    };
  }, []);
  return ref;
}

export function TopBar() {
  const { view, setView, userId, requiresLogin, auth } = useApp();
  const ref = useTopbarHeight();
  return (
    <header className="topbar" data-mode={view} ref={ref}>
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
        <div className="topbar-account">
          <AccountControls />
        </div>
      </div>
      {/* Context strip: which team the work belongs to, and which AI runs it. */}
      <div className="topbar-context">
        <div className="topbar-context-inner">
          <div className="topbar-team">{auth.status === "ready" && !requiresLogin ? <TeamSwitcher /> : null}</div>
          <div className="topbar-connect">
            <ConnectorStatus />
          </div>
        </div>
      </div>
    </header>
  );
}
