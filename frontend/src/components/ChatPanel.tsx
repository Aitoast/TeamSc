import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { ApiError, errorMessage } from "../api/client";
import { CHAT_PROVIDERS, type BridgeTurn, type ProviderId, type Scope } from "../api/types";
import { formatTime } from "../lib/format";
import { appendLocalChat, loadLocalChat, type LocalChatMessage } from "../lib/localChatStore";
import { appendPrivateTeamChat, loadPrivateTeamChat } from "../lib/privateTeamChat";
import { isPersonalProviderSelectable, isProviderSelectable, providerShortLabel } from "../lib/providers";
import { redactInternal } from "../lib/privacy";
import { buildRadarBrief } from "../lib/radar";
import { buildTeamBrief } from "../lib/teamBrief";
import { useApp, userName } from "../state/AppContext";
import { useResource } from "../state/useResource";
import { ChevronIcon, FileIcon, LockIcon, MonitorIcon, SendIcon, SyncIcon, TeamIcon } from "./Icons";
import { Markdown } from "./Markdown";
import { ProviderBadge } from "./ProviderBadge";
import { EmptyState, ErrorState, Skeleton } from "./States";

interface UiMessage {
  id: string;
  role: "user" | "assistant";
  author_id: string | null;
  content: string;
  provider_used: string | null;
  created_at: string;
  team_synced?: boolean;
  pending?: boolean;
  /** Executed on the Local PC Bridge; stored only in this browser. */
  local?: boolean;
  /** Team Hub '나만 보기' turn: the caller's eyes only, kept in this tab's session. */
  privateOnly?: boolean;
}

function byTime(a: UiMessage, b: UiMessage): number {
  return Date.parse(a.created_at) - Date.parse(b.created_at);
}

/** Previous turns handed to the local bridge so it can keep the thread. */
const LOCAL_CONTEXT_TURNS = 12;

interface ChatPanelProps {
  scope: Scope;
  /** File currently open in the workspace; offered as `context_files`. */
  openPath: string | null;
  onSent?: () => void;
  refreshKey?: number;
}

const TEAM_CHIPS = [
  "늦게 합류했는데 지금까지 핵심만 브리핑해줘",
  "현재 열린 작업과 담당자를 정리해줘",
  "오늘 결정된 사항만 알려줘",
];
const PERSONAL_CHIPS = ["팀에 올라온 최신 결과 기준으로 내 작업을 점검해줘", "내 초안을 팀 공유용 요약으로 다듬어줘"];

export function ChatPanel({ scope, openPath, onSent, refreshKey = 0 }: ChatPanelProps) {
  const { api, bridgeClient, bridge, bridgeRouteFor, syncBridgePairing, userId, teamId, users, currentUser, health, notify } =
    useApp();
  const providers = health.data?.providers;
  const selectable = (p: ProviderId) =>
    isTeam ? isProviderSelectable(p, providers) : isPersonalProviderSelectable(p, providers, bridge.providers);
  const isTeam = scope === "team";
  const ids = useId();

  const history = useResource<UiMessage[]>(
    async (signal) => {
      if (isTeam) {
        const res = await api.getTeamChatHistory(signal);
        const shared: UiMessage[] = res.messages.map((m) => ({ ...m }));
        // Private Q&A never reaches the shared room; this tab holds it per user and team.
        const mine: UiMessage[] = loadPrivateTeamChat(userId, teamId).map((m) => ({ ...m, privateOnly: true }));
        return mine.length ? [...shared, ...mine].sort(byTime) : shared;
      }
      const res = await api.getPersonalChatHistory(signal);
      const server: UiMessage[] = res.messages.map((m) => ({ ...m, author_id: m.role === "user" ? res.user_id : null }));
      // Local-bridge turns live only in this browser; merge them in time order.
      const local: UiMessage[] = loadLocalChat(userId).map((m) => ({
        ...m,
        author_id: m.role === "user" ? userId : null,
        local: true,
      }));
      if (local.length === 0) return server;
      return [...server, ...local].sort(byTime);
    },
    [api, scope, userId, teamId, refreshKey],
  );

  const preferred = (): ProviderId => {
    const d = currentUser?.default_provider as ProviderId | undefined;
    if (!isTeam && d && CHAT_PROVIDERS.includes(d) && selectable(d)) return d;
    return "mock";
  };
  const [provider, setProvider] = useState<ProviderId>(preferred);
  const [providerTouched, setProviderTouched] = useState(false);
  useEffect(() => {
    if (!providerTouched) setProvider(preferred());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentUser?.default_provider, providers, bridge.providers]);

  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [attachOpen, setAttachOpen] = useState(true);
  const [includeTeamSync, setIncludeTeamSync] = useState(true);
  // Team Hub: ask privately by default, so catch-up questions don't flood the shared room.
  const [privateOnly, setPrivateOnly] = useState(true);
  const [notices, setNotices] = useState<Record<string, string>>({});
  const logRef = useRef<HTMLOListElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const messages = history.data ?? [];
  const runLocal = !isTeam && bridgeRouteFor(provider);

  useEffect(() => {
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length, sending]);

  async function send(raw: string) {
    const message = raw.trim();
    if (!message || sending) return;
    const contextFiles = openPath && attachOpen ? [openPath] : [];
    const local = runLocal;
    const askPrivately = isTeam && privateOnly;
    const priorTurns: BridgeTurn[] = (history.data ?? [])
      .filter((m) => !m.pending)
      .slice(-LOCAL_CONTEXT_TURNS)
      .map((m) => ({ role: m.role, content: redactInternal(m.content) }));
    const tempId = `pending_${Date.now()}`;
    const optimistic: UiMessage = {
      id: tempId,
      role: "user",
      author_id: userId,
      content: message,
      provider_used: null,
      created_at: new Date().toISOString(),
      pending: true,
      privateOnly: askPrivately || undefined,
    };
    history.setData((prev) => [...(prev ?? []), optimistic]);
    setText("");
    setSending(true);
    try {
      if (isTeam) {
        const res = await api.sendTeamChat({
          message,
          provider,
          context_files: contextFiles,
          private_only: askPrivately,
        });
        // A server that predates private Q&A omits the echo and posts to the room
        // (catchup_refreshed: true); show what really happened.
        const keptPrivate = res.private_only ?? (askPrivately && !res.catchup_refreshed);
        if (keptPrivate) {
          const stamp = Date.now();
          const userTurn = {
            id: `private_u_${stamp}`,
            role: "user" as const,
            author_id: userId,
            content: message,
            provider_used: null,
            created_at: optimistic.created_at,
          };
          const aiTurn = { ...res.message, id: `private_a_${stamp}_${res.message.id}` };
          appendPrivateTeamChat(userId, teamId, [userTurn, aiTurn]);
          history.setData((prev) => [
            ...(prev ?? []).map((m) => (m.id === tempId ? { ...userTurn, privateOnly: true } : m)),
            { ...aiTurn, privateOnly: true },
          ]);
        } else {
          history.setData((prev) => [
            ...(prev ?? []).map((m) => (m.id === tempId ? { ...m, pending: false, privateOnly: undefined } : m)),
            { ...res.message },
          ]);
          if (askPrivately) notify("이 서버는 나만 보기를 지원하지 않아 질문이 팀 대화에 공유되었습니다.", "info");
        }
        // Only a shared turn changes the team's state; a private one must not refresh it.
        if (!keptPrivate && res.catchup_refreshed) onSent?.();
      } else if (local) {
        // Hybrid mode 1: the prompt goes to this PC's bridge only. The browser fetches the
        // read-only team briefing and the open file itself, so the central server never
        // sees the private prompt or the reply.
        const [teamBrief, files] = await Promise.all([
          includeTeamSync
            ? Promise.all([
                api.getTeamCatchup(),
                // v0.4: overlapping files + interface changes, so the local AI warns too.
                // An older server without the radar still gets the catch-up brief.
                api.getTeamConflicts().catch(() => null),
              ]).then(([catchup, radar]) => ({
                ...buildTeamBrief(catchup),
                ...(radar ? buildRadarBrief(radar) : {}),
              }))
            : Promise.resolve({}),
          contextFiles.length
            ? Promise.all(contextFiles.map((p) => api.readPersonalFile(p))).then((fs) =>
                Object.fromEntries(fs.map((f) => [f.path, f.content])),
              )
            : Promise.resolve({} as Record<string, string>),
        ]);
        const res = await bridgeClient.chat({
          user_id: userId,
          message,
          provider,
          team_brief: teamBrief,
          context_files: files,
          previous_turns: priorTurns,
        });
        const stamp = Date.now();
        const userTurn: LocalChatMessage = {
          id: `local_u_${stamp}`,
          role: "user",
          content: message,
          provider_used: null,
          created_at: optimistic.created_at,
          team_synced: false,
          execution_mode: "local_bridge",
        };
        const aiTurn: LocalChatMessage = {
          id: `local_a_${stamp}_${res.message.id}`,
          role: "assistant",
          content: res.message.content,
          provider_used: res.message.provider_used ?? provider,
          created_at: res.message.created_at || new Date().toISOString(),
          team_synced: !!res.message.team_synced,
          execution_mode: "local_bridge",
        };
        appendLocalChat(userId, [userTurn, aiTurn]);
        history.setData((prev) => [
          ...(prev ?? []).map((m) => (m.id === tempId ? { ...m, id: userTurn.id, pending: false, local: true } : m)),
          { ...aiTurn, author_id: null, local: true },
        ]);
        const notice = res.team_sync_notice;
        if (notice) setNotices((n) => ({ ...n, [aiTurn.id]: notice }));
      } else {
        const res = await api.sendPersonalChat({
          message,
          provider,
          include_team_sync: includeTeamSync,
          context_files: contextFiles,
        });
        history.setData((prev) => [
          ...(prev ?? []).map((m) => (m.id === tempId ? { ...m, pending: false } : m)),
          { ...res.message, author_id: null },
        ]);
        const notice = res.team_sync_notice;
        if (notice) setNotices((n) => ({ ...n, [res.message.id]: notice }));
      }
      if (!isTeam) onSent?.();
    } catch (err) {
      history.setData((prev) => (prev ?? []).filter((m) => m.id !== tempId));
      // The bridge forgets a rejected token; reflect "pairing needed" right away.
      if (local && err instanceof ApiError && (err.status === 401 || err.status === 403)) syncBridgePairing();
      setText(message);
      notify(errorMessage(err), "error");
      inputRef.current?.focus();
    } finally {
      setSending(false);
    }
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    void send(text);
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    // Korean IME: never submit while a syllable is still composing.
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
      e.preventDefault();
      void send(text);
    }
  }

  const chips = isTeam ? TEAM_CHIPS : PERSONAL_CHIPS;
  const titleId = `${ids}-title`;

  return (
    <section className={`panel chat chat-${scope}`} aria-labelledby={titleId}>
      <header className="panel-head">
        <div>
          <h2 id={titleId}>{isTeam ? "팀 AI" : "내 개인 AI"}</h2>
          <p className="panel-sub">
            {isTeam
              ? "팀 문서와 공유된 결과만 읽고 답합니다. 개인 작업은 보지 않습니다."
              : runLocal
                ? "이 대화는 내 PC에서 실행되고 이 브라우저에만 저장됩니다. 중앙 서버로 보내지 않습니다."
                : "이 대화는 나만 봅니다. 팀 AI와 다른 팀원에게 전달되지 않습니다."}
          </p>
        </div>
        {runLocal ? (
          <span className="tag tag-local" title="로컬 PC 브리지(127.0.0.1:8765)에서 실행">
            <MonitorIcon size={12} />내 PC 로컬 실행
          </span>
        ) : null}
      </header>

      <ol className="chat-log" ref={logRef} aria-live="polite" aria-label="대화 기록">
        {history.status === "loading" && !history.data ? (
          <li>
            <Skeleton lines={4} label="대화 기록을 불러오는 중" />
          </li>
        ) : history.status === "error" && !history.data ? (
          <li>
            <ErrorState message={history.error} onRetry={history.reload} />
          </li>
        ) : messages.length === 0 ? (
          <li>
            <EmptyState title={isTeam ? "팀 AI에게 먼저 물어보세요" : "아직 대화가 없습니다"}>
              {isTeam ? "아래 빠른 질문으로 지금까지의 진행 상황을 받아볼 수 있습니다." : "생각을 검증하거나 초안을 다듬어 보세요."}
            </EmptyState>
          </li>
        ) : (
          messages.map((m) => (
            <li
              key={m.id}
              className={`msg msg-${m.role}`}
              data-pending={m.pending || undefined}
              data-private={(isTeam && m.privateOnly) || undefined}
            >
              <div className="msg-meta">
                <span className="msg-author">
                  {m.role === "assistant" ? (isTeam ? "팀 AI" : "개인 AI") : isTeam ? userName(users, m.author_id) : "나"}
                </span>
                {m.role === "assistant" ? <ProviderBadge id={m.provider_used} /> : null}
                {isTeam && m.privateOnly ? (
                  <span className="tag tag-private-only" title="나에게만 보이는 질문과 답입니다. 팀 대화에 올라가지 않습니다.">
                    <LockIcon size={12} />
                    나만 보기
                  </span>
                ) : null}
                {m.local && m.role === "assistant" ? (
                  <span className="tag tag-local" title="내 PC 로컬 브리지에서 실행, 이 브라우저에만 저장됨">
                    <MonitorIcon size={12} />내 PC 로컬 실행
                  </span>
                ) : null}
                {!isTeam && m.role === "assistant" && m.team_synced ? (
                  <span className="tag tag-sync" title="팀 최신 공유 결과를 참고했습니다">
                    <SyncIcon size={12} />팀 동기화
                  </span>
                ) : null}
                <time className="msg-time num" dateTime={m.created_at}>
                  {m.pending ? "전송 중" : formatTime(m.created_at)}
                </time>
              </div>
              {m.role === "assistant" ? (
                <Markdown source={m.content} baseLevel={3} className="msg-body" />
              ) : (
                <p className="msg-body msg-plain">{redactInternal(m.content)}</p>
              )}
              {notices[m.id] ? <p className="msg-notice">{redactInternal(notices[m.id])}</p> : null}
            </li>
          ))
        )}
        {sending ? (
          <li className="msg msg-assistant msg-typing" role="status">
            <span className="typing" aria-hidden="true">
              <span />
              <span />
              <span />
            </span>
            {providerShortLabel(provider)}{" "}
            {runLocal ? "내 PC에서 응답 작성 중" : isTeam && privateOnly ? "나만 보기로 응답 작성 중" : "응답 작성 중"}
          </li>
        ) : null}
      </ol>

      <form className="composer" onSubmit={onSubmit}>
        <div className="chips" role="group" aria-label="빠른 질문">
          {chips.map((c) => (
            <button key={c} type="button" className="chip" onClick={() => void send(c)} disabled={sending}>
              {c}
            </button>
          ))}
        </div>

        <label htmlFor={`${ids}-input`} className="visually-hidden">
          {isTeam ? "팀 AI에게 보낼 메시지" : "개인 AI에게 보낼 메시지"}
        </label>
        <textarea
          id={`${ids}-input`}
          ref={inputRef}
          name="chat-message"
          className="input composer-input"
          rows={3}
          placeholder={
            isTeam
              ? privateOnly
                ? "팀 AI에게 나만 보기로 질문하기 (Enter 전송, Shift+Enter 줄바꿈)"
                : "팀 전체가 보는 대화에 질문하기 (Enter 전송, Shift+Enter 줄바꿈)"
              : "개인 AI에게 말하기 (Enter 전송, Shift+Enter 줄바꿈)"
          }
          aria-describedby={isTeam ? `${ids}-audience` : undefined}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKeyDown}
        />

        <div className="composer-bar">
          <div className="composer-options">
            <div className="select-wrap select-sm">
              <label htmlFor={`${ids}-provider`} className="visually-hidden">
                AI 공급자
              </label>
              <select
                id={`${ids}-provider`}
                name="provider"
                className="select"
                value={provider}
                onChange={(e) => {
                  setProvider(e.target.value as ProviderId);
                  setProviderTouched(true);
                }}
              >
                {CHAT_PROVIDERS.map((p) => {
                  const ok = selectable(p);
                  const onPc = !isTeam && bridgeRouteFor(p);
                  return (
                    <option key={p} value={p} disabled={!ok}>
                      {providerShortLabel(p)}
                      {ok ? (onPc ? " (내 PC)" : "") : " (감지 안 됨)"}
                    </option>
                  );
                })}
              </select>
              <ChevronIcon className="select-chevron" />
            </div>

            {openPath ? (
              <label className="check" title="열려 있는 문서를 참고 파일(context_files)로 보냅니다">
                <input type="checkbox" checked={attachOpen} onChange={(e) => setAttachOpen(e.target.checked)} />
                <FileIcon size={14} />
                <span className="check-text">{openPath} 참고</span>
              </label>
            ) : null}

            {isTeam ? (
              <label className="check check-audience" data-private={privateOnly || undefined}>
                <input
                  type="checkbox"
                  name="private_only"
                  checked={privateOnly}
                  onChange={(e) => setPrivateOnly(e.target.checked)}
                  aria-describedby={`${ids}-audience`}
                />
                {privateOnly ? <LockIcon size={14} /> : <TeamIcon size={14} />}
                <span className="check-text">나만 보기 (비공개 질문)</span>
              </label>
            ) : null}

            {!isTeam ? (
              <label className="check">
                <input
                  type="checkbox"
                  name="include_team_sync"
                  checked={includeTeamSync}
                  onChange={(e) => setIncludeTeamSync(e.target.checked)}
                />
                <span className="check-text">팀 최신 공유 결과 참고</span>
              </label>
            ) : null}
          </div>
          <button
            type="submit"
            className="btn btn-primary btn-sm"
            disabled={sending || !text.trim()}
            title={isTeam ? (privateOnly ? "나만 보기로 보내기" : "팀 전체 공유로 보내기") : undefined}
          >
            <SendIcon />
            보내기
          </button>
        </div>
        {isTeam ? (
          <p id={`${ids}-audience`} className="composer-hint" data-private={privateOnly || undefined} aria-live="polite">
            {privateOnly ? (
              <>
                <strong>나만 보기</strong>: 질문과 답이 이 브라우저 탭에서 나에게만 보이고, 팀 대화와 브리핑은 바뀌지 않습니다.
              </>
            ) : (
              <>
                <strong>팀 전체 공유</strong>: 질문과 답이 팀 대화에 올라가 모든 팀원이 보고, 팀 브리핑이 갱신됩니다.
              </>
            )}
          </p>
        ) : null}
      </form>
    </section>
  );
}
