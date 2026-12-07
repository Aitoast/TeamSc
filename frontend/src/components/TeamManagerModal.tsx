import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { ApiError, errorMessage } from "../api/client";
import type { TeamInviteResponse, TeamSummary } from "../api/types";
import { formatTime } from "../lib/format";
import { redactInternal } from "../lib/privacy";
import { normalizeInviteCode, useApp, type TeamTab } from "../state/AppContext";
import { useResource } from "../state/useResource";
import { ChevronIcon, CloseIcon, CopyIcon, PlusIcon, TeamIcon } from "./Icons";
import { EmptyState, ErrorState, Skeleton } from "./States";

const TABS: { id: TeamTab; label: string }[] = [
  { id: "teams", label: "내 팀 전환과 멤버" },
  { id: "create", label: "새 팀 만들기" },
  { id: "invite", label: "초대와 코드 참여" },
];

function roleLabel(role: string): string {
  return role === "owner" ? "소유자" : role === "member" ? "멤버" : role;
}

export function inviteUrl(code: string): string {
  return `${window.location.origin}/?join=${encodeURIComponent(code)}`;
}

function useCopy() {
  const { notify } = useApp();
  return async (text: string, what: string) => {
    try {
      await navigator.clipboard.writeText(text);
      notify(`${what}을(를) 복사했습니다.`, "info");
    } catch {
      notify("복사하지 못했습니다. 직접 선택해 복사하세요.", "error");
    }
  };
}

/* ---------- (a) My teams + members ---------- */

function TeamsPanel({ onSwitched }: { onSwitched: () => void }) {
  const { api, teams, teamId, setTeamId, reloadTeams, notify, openTeamManager } = useApp();
  const ids = useId();
  const members = useResource(
    (signal) => (teams.teams.some((t) => t.id === teamId) ? api.getTeamMembers(teamId, signal) : Promise.resolve(null)),
    [api, teamId, teams.teams.length],
  );

  if (teams.status === "loading" && teams.teams.length === 0) return <Skeleton lines={4} label="내 팀 목록을 불러오는 중" />;
  if (teams.status === "error" && teams.teams.length === 0)
    return <ErrorState message={teams.error ?? "팀 목록을 불러오지 못했습니다."} onRetry={reloadTeams} />;
  if (teams.teams.length === 0)
    return (
      <EmptyState
        title="아직 속한 팀이 없습니다"
        action={
          <div className="team-empty-actions">
            <button type="button" className="btn btn-primary btn-sm" onClick={() => openTeamManager("create")}>
              새 팀 만들기
            </button>
            <button type="button" className="btn btn-quiet btn-sm" onClick={() => openTeamManager("invite")}>
              초대 코드로 참여
            </button>
          </div>
        }
      >
        첫 팀을 만들거나 받은 초대 코드로 참여하세요.
      </EmptyState>
    );

  return (
    <div className="team-panel">
      <ul className="team-list" aria-label="내 팀 목록">
        {teams.teams.map((t) => {
          const current = t.id === teamId;
          return (
            <li key={t.id} className="team-row" data-current={current || undefined}>
              <div className="team-row-main">
                <span className="team-row-name">{redactInternal(t.name) || t.id}</span>
                <span className="team-row-meta">
                  {roleLabel(t.role)}, 멤버 <span className="num">{t.member_count}</span>명
                </span>
                {t.description ? <span className="team-row-desc">{redactInternal(t.description)}</span> : null}
              </div>
              {current ? (
                <span className="tag tag-in_progress" aria-current="true">
                  현재 팀
                </span>
              ) : (
                <button
                  type="button"
                  className="btn btn-quiet btn-sm"
                  aria-label={`${t.name} 팀으로 전환`}
                  onClick={() => {
                    setTeamId(t.id);
                    notify(`"${t.name}" 팀으로 전환했습니다.`, "info");
                    onSwitched();
                  }}
                >
                  전환
                </button>
              )}
            </li>
          );
        })}
      </ul>

      <section className="team-members" aria-labelledby={`${ids}-m`}>
        <h3 id={`${ids}-m`} className="conn-title">
          현재 팀 멤버
        </h3>
        {members.status === "loading" && !members.data ? (
          <Skeleton lines={3} label="멤버를 불러오는 중" />
        ) : members.status === "error" && !members.data ? (
          <ErrorState message={members.error} onRetry={members.reload} />
        ) : members.data ? (
          <ul className="member-list" aria-label="현재 팀 멤버 목록">
            {members.data.members.map((m) => (
              <li key={m.id} className="member-row">
                <span className="avatar" aria-hidden="true">
                  {(redactInternal(m.name) || m.id).slice(0, 1)}
                </span>
                <span className="member-name">
                  {m.name && m.name !== m.id ? `${redactInternal(m.name)} (${m.id})` : m.id}
                </span>
                <span className="tag">{roleLabel(m.role)}</span>
                <time className="member-joined" dateTime={m.joined_at}>
                  {formatTime(m.joined_at)} 합류
                </time>
              </li>
            ))}
          </ul>
        ) : null}
      </section>
    </div>
  );
}

/* ---------- (b) Create ---------- */

function CreatePanel({ onCreated }: { onCreated: (team: TeamSummary) => void }) {
  const { api, adoptTeam, notify } = useApp();
  const ids = useId();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) {
      setError("팀 이름을 입력하세요.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await api.createTeam({ name: name.trim(), description: description.trim() });
      adoptTeam(res.team);
      notify(`"${res.team.name}" 팀을 만들고 현재 팀으로 전환했습니다.`);
      onCreated(res.team);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="modal-body" onSubmit={onSubmit} noValidate>
      <div className="field">
        <label htmlFor={`${ids}-name`}>팀 이름</label>
        <input
          id={`${ids}-name`}
          name="team-name"
          className="input"
          autoComplete="off"
          maxLength={100}
          placeholder="예: 알파 프로젝트"
          value={name}
          onChange={(e) => setName(e.target.value)}
          aria-invalid={error && !name.trim() ? true : undefined}
        />
      </div>
      <div className="field">
        <label htmlFor={`${ids}-desc`}>설명 (선택)</label>
        <textarea
          id={`${ids}-desc`}
          name="team-description"
          className="input"
          rows={3}
          maxLength={1000}
          placeholder="이 팀이 함께 만드는 것"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
        />
      </div>
      <p className="muted">새 팀은 다른 팀과 파일, 브리핑, 팀 AI 기록이 완전히 분리됩니다. 만든 사람이 소유자가 됩니다.</p>
      {error ? (
        <p className="notice notice-error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="modal-foot">
        <button type="submit" className="btn btn-primary" disabled={busy || !name.trim()}>
          <PlusIcon />
          {busy ? "만드는 중" : "팀 만들기"}
        </button>
      </div>
    </form>
  );
}

/* ---------- (c) Invite + join ---------- */

function InvitePanel({ initialCode, onJoined }: { initialCode: string; onJoined: () => void }) {
  const { api, teamId, activeTeam, activeTeamName, adoptTeam, clearJoinParam, notify } = useApp();
  const ids = useId();
  const copy = useCopy();
  const [expiresHours, setExpiresHours] = useState(72);
  const [maxUses, setMaxUses] = useState(10);
  const [invite, setInvite] = useState<TeamInviteResponse | null>(null);
  const [inviteBusy, setInviteBusy] = useState(false);
  const [inviteError, setInviteError] = useState<string | null>(null);

  const [code, setCode] = useState(initialCode);
  const [joinBusy, setJoinBusy] = useState(false);
  const [joinError, setJoinError] = useState<string | null>(null);
  const normalized = normalizeInviteCode(code);

  async function createInvite() {
    setInviteBusy(true);
    setInviteError(null);
    try {
      setInvite(await api.createTeamInvite({ team_id: teamId, expires_hours: expiresHours, max_uses: maxUses }));
    } catch (err) {
      setInviteError(errorMessage(err));
    } finally {
      setInviteBusy(false);
    }
  }

  async function onJoin(e: FormEvent) {
    e.preventDefault();
    if (!normalized) {
      setJoinError("초대 코드는 TSI-XXXX-XXXX 형식입니다.");
      return;
    }
    setJoinBusy(true);
    setJoinError(null);
    try {
      const res = await api.joinTeam({ invite_code: normalized });
      adoptTeam(res.team);
      clearJoinParam();
      notify(`"${res.team.name}" 팀에 참여하고 현재 팀으로 전환했습니다.`);
      onJoined();
    } catch (err) {
      setJoinError(
        err instanceof ApiError && err.status === 404
          ? "초대 코드를 찾을 수 없습니다. 코드를 다시 확인하세요."
          : err instanceof ApiError && err.status === 410
            ? "만료되었거나 사용 횟수를 모두 쓴 초대 코드입니다. 새 코드를 요청하세요."
            : errorMessage(err),
      );
    } finally {
      setJoinBusy(false);
    }
  }

  const link = invite ? inviteUrl(invite.invite_code) : "";

  return (
    <div className="modal-body">
      <section className="team-invite" aria-labelledby={`${ids}-inv`}>
        <h3 id={`${ids}-inv`} className="conn-title">
          팀원 초대: {activeTeamName}
        </h3>
        {activeTeam ? (
          <>
            <div className="invite-options">
              <div className="field field-inline">
                <label htmlFor={`${ids}-exp`}>유효 기간</label>
                <div className="select-wrap select-sm">
                  <select
                    id={`${ids}-exp`}
                    name="expires_hours"
                    className="select"
                    value={expiresHours}
                    onChange={(e) => setExpiresHours(Number(e.target.value))}
                  >
                    <option value={24}>1일</option>
                    <option value={72}>3일</option>
                    <option value={168}>7일</option>
                  </select>
                  <ChevronIcon className="select-chevron" />
                </div>
              </div>
              <div className="field field-inline">
                <label htmlFor={`${ids}-uses`}>사용 횟수</label>
                <div className="select-wrap select-sm">
                  <select
                    id={`${ids}-uses`}
                    name="max_uses"
                    className="select"
                    value={maxUses}
                    onChange={(e) => setMaxUses(Number(e.target.value))}
                  >
                    <option value={1}>1회</option>
                    <option value={5}>5회</option>
                    <option value={10}>10회</option>
                    <option value={50}>50회</option>
                  </select>
                  <ChevronIcon className="select-chevron" />
                </div>
              </div>
              <button type="button" className="btn btn-primary btn-sm" onClick={createInvite} disabled={inviteBusy}>
                {inviteBusy ? "만드는 중" : invite ? "새 초대 코드 만들기" : "초대 코드 만들기"}
              </button>
            </div>
            {inviteError ? (
              <p className="notice notice-error" role="alert">
                {inviteError}
              </p>
            ) : null}
            {invite ? (
              <div className="invite-result" role="status">
                <div className="invite-line">
                  <span className="invite-label">초대 코드</span>
                  <code className="login-code-value" aria-label="초대 코드">
                    {invite.invite_code}
                  </code>
                  <button
                    type="button"
                    className="btn btn-icon"
                    aria-label="초대 코드 복사"
                    onClick={() => void copy(invite.invite_code, "초대 코드")}
                  >
                    <CopyIcon />
                  </button>
                </div>
                <div className="invite-line">
                  <span className="invite-label">초대 링크</span>
                  <code className="invite-url" aria-label="초대 링크">
                    {link}
                  </code>
                  <button
                    type="button"
                    className="btn btn-icon"
                    aria-label="초대 링크 복사"
                    onClick={() => void copy(link, "초대 링크")}
                  >
                    <CopyIcon />
                  </button>
                </div>
                <p className="muted">
                  {redactInternal(invite.team_name)} 팀, {formatTime(invite.expires_at)}까지, 최대{" "}
                  <span className="num">{invite.max_uses}</span>명 사용 가능. 코드는 이 화면을 닫으면 다시 볼 수 없습니다.
                </p>
              </div>
            ) : null}
          </>
        ) : (
          <p className="muted">초대하려면 먼저 팀을 만들거나 팀에 참여하세요.</p>
        )}
      </section>

      <form className="team-join" onSubmit={onJoin} aria-labelledby={`${ids}-join`} noValidate>
        <h3 id={`${ids}-join`} className="conn-title">
          초대 코드로 참여
        </h3>
        <div className="field">
          <label htmlFor={`${ids}-code`} className="visually-hidden">
            받은 초대 코드
          </label>
          <div className="inline-field">
            <input
              id={`${ids}-code`}
              name="invite_code"
              className="input input-code"
              autoComplete="off"
              spellCheck={false}
              placeholder="TSI-XXXX-XXXX 또는 초대 링크"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              aria-invalid={joinError ? true : undefined}
              aria-describedby={`${ids}-codehelp`}
            />
            <button type="submit" className="btn btn-primary btn-sm" disabled={joinBusy || !code.trim()}>
              {joinBusy ? "참여 중" : "참여하기"}
            </button>
          </div>
          <p
            id={`${ids}-codehelp`}
            className={`field-help${joinError ? " field-error" : ""}`}
            role={joinError ? "alert" : undefined}
          >
            {joinError ?? "참여하면 그 팀이 현재 팀이 됩니다. 개인 공간은 팀과 상관없이 그대로 비공개입니다."}
          </p>
        </div>
      </form>
    </div>
  );
}

/** Team switcher, creation and invites (contract §9). */
export function TeamManagerModal() {
  const { teamDialog, openTeamManager, closeTeamManager } = useApp();
  const ids = useId();
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!teamDialog) return;
    const previouslyFocused = document.activeElement as HTMLElement | null;
    dialogRef.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus();
    return () => previouslyFocused?.focus?.();
    // Focus once per open, not on every tab change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [!!teamDialog]);

  if (!teamDialog) return null;
  const tab = teamDialog.tab;

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key === "Escape") {
      e.stopPropagation();
      closeTeamManager();
      return;
    }
    if (e.key !== "Tab" || !dialogRef.current) return;
    const focusable = Array.from(
      dialogRef.current.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), a[href]',
      ),
    );
    if (focusable.length === 0) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  }

  function onTabKey(e: KeyboardEvent<HTMLButtonElement>, i: number) {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    e.preventDefault();
    const next = TABS[(i + (e.key === "ArrowRight" ? 1 : TABS.length - 1)) % TABS.length];
    openTeamManager(next.id);
    dialogRef.current?.querySelector<HTMLElement>(`#${CSS.escape(`${ids}-tab-${next.id}`)}`)?.focus();
  }

  return (
    <div className="modal-backdrop">
      <div
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${ids}-title`}
        ref={dialogRef}
        onKeyDown={onKeyDown}
      >
        <header className="modal-head">
          <div className="team-modal-title">
            <TeamIcon size={20} />
            <h2 id={`${ids}-title`}>팀 관리</h2>
          </div>
          <button type="button" className="btn btn-icon" aria-label="닫기" onClick={closeTeamManager}>
            <CloseIcon />
          </button>
        </header>

        <div className="tabs" role="tablist" aria-label="팀 관리 메뉴">
          {TABS.map((t, i) => (
            <button
              key={t.id}
              id={`${ids}-tab-${t.id}`}
              type="button"
              role="tab"
              className="tab"
              aria-selected={tab === t.id}
              aria-controls={`${ids}-panel`}
              tabIndex={tab === t.id ? 0 : -1}
              onClick={() => openTeamManager(t.id)}
              onKeyDown={(e) => onTabKey(e, i)}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div id={`${ids}-panel`} role="tabpanel" aria-labelledby={`${ids}-tab-${tab}`}>
          {tab === "teams" ? (
            <TeamsPanel onSwitched={closeTeamManager} />
          ) : tab === "create" ? (
            <CreatePanel onCreated={() => openTeamManager("invite")} />
          ) : (
            <InvitePanel initialCode={teamDialog.joinCode ?? ""} onJoined={closeTeamManager} />
          )}
        </div>
      </div>
    </div>
  );
}
