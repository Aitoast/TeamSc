import { useId, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { errorMessage } from "../api/client";
import type { AdvisoryCheckResponse } from "../api/types";
import { formatRelative, formatTime } from "../lib/format";
import { IDE_CLIENTS, claudeHookJson, ideTarget, installCommand, mcpConfigFor, type IdeClient } from "../lib/ide";
import { redactInternal } from "../lib/privacy";
import { SYNC_PULL_COMMAND, countSkippedFiles, parseList, riskLevelLabel, riskLevelTagClass, shortSha } from "../lib/radar";
import { useApp, userName } from "../state/AppContext";
import { useResource } from "../state/useResource";
import { CheckIcon, CloseIcon, RefreshIcon } from "./Icons";
import { CopyButton } from "./CopyButton";
import { Markdown } from "./Markdown";
import { ModalShell } from "./ModalShell";
import { ErrorState, Skeleton } from "./States";
import { AdvisoryItem } from "./WipSection";

export type LiveTab = "context" | "check" | "ide";

const TABS: { id: LiveTab; label: string }[] = [
  { id: "context", label: "라이브 컨텍스트" },
  { id: "check", label: "작업 전 사전 점검" },
  { id: "ide", label: "VS Code / MCP 연결" },
];

/**
 * '로컬 AI 컨텍스트' (contract §11 + §12): the read-only live briefing, the pre-edit
 * arbiter, and copy-ready MCP / hook setup for local coding agents.
 */
export function LiveContextModal({ onClose, initialTab = "context" }: { onClose: () => void; initialTab?: LiveTab }) {
  const ids = useId();
  const [tab, setTab] = useState<LiveTab>(initialTab);
  const tabsRef = useRef<HTMLDivElement>(null);

  function onTabKey(e: KeyboardEvent<HTMLButtonElement>, i: number) {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    e.preventDefault();
    const next = TABS[(i + (e.key === "ArrowRight" ? 1 : TABS.length - 1)) % TABS.length];
    setTab(next.id);
    tabsRef.current?.querySelector<HTMLElement>(`[data-tab="${next.id}"]`)?.focus();
  }

  return (
    <ModalShell labelledBy={`${ids}-title`} describedBy={`${ids}-desc`} onClose={onClose} className="modal modal-wide">
      <header className="modal-head">
        <div>
          <h2 id={`${ids}-title`}>로컬 AI 컨텍스트</h2>
          <p id={`${ids}-desc`} className="panel-sub">
            팀의 최신 상황과 편집 전 경고를 내 PC의 claude, codex, gemini, Cursor 세션에 넘깁니다. 코드 내용은 오가지 않습니다.
          </p>
        </div>
        <button type="button" className="btn btn-icon" aria-label="닫기" onClick={onClose}>
          <CloseIcon />
        </button>
      </header>

      <div className="tabs" role="tablist" aria-label="로컬 AI 컨텍스트 메뉴" ref={tabsRef}>
        {TABS.map((t, i) => (
          <button
            key={t.id}
            id={`${ids}-tab-${t.id}`}
            data-tab={t.id}
            type="button"
            role="tab"
            className="tab"
            aria-selected={tab === t.id}
            aria-controls={`${ids}-panel`}
            tabIndex={tab === t.id ? 0 : -1}
            onClick={() => setTab(t.id)}
            onKeyDown={(e) => onTabKey(e, i)}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div id={`${ids}-panel`} className="modal-body" role="tabpanel" aria-labelledby={`${ids}-tab-${tab}`}>
        {tab === "context" ? <ContextPanel /> : tab === "check" ? <CheckPanel /> : <IdePanel />}
      </div>
    </ModalShell>
  );
}

function CliLine({ command, label }: { command: string; label: string }) {
  return (
    <div className="cli-line">
      <code className="cli-command">{command}</code>
      <CopyButton text={command} label={label} what="명령" />
    </div>
  );
}

/* (a) TEAM_LIVE_CONTEXT.md */
function ContextPanel() {
  const { api, teamId } = useApp();
  const [raw, setRaw] = useState(false);
  const live = useResource((signal) => api.getTeamLiveContext(signal), [api, teamId]);
  const d = live.data;
  // Everything shown or copied passes the same redaction as the rest of the UI.
  const markdown = d ? redactInternal(d.markdown) : "";

  return (
    <>
      {live.status === "loading" && !d ? (
        <Skeleton lines={8} label="로컬 AI 컨텍스트를 불러오는 중" />
      ) : live.status === "error" && !d ? (
        <ErrorState message={live.error} onRetry={live.reload} />
      ) : d ? (
        <>
          <div className="field-row">
            <ul className="tag-row" aria-label="컨텍스트 정보">
              <li>
                <span className="tag tag-in_progress">{redactInternal(d.team_name) || d.team_id}</span>
              </li>
              {d.version_tag ? (
                <li>
                  <span className="tag">버전 {redactInternal(d.version_tag)}</span>
                </li>
              ) : null}
              <li>
                <span className={`tag ${d.conflict_count > 0 ? "tag-risk-high" : "tag-ok"}`}>
                  충돌 주의 <span className="num">{d.conflict_count}</span>건
                </span>
              </li>
              <li>
                <span className="tag">
                  작업 중인 파일 <span className="num">{d.active_file_count}</span>개
                </span>
              </li>
              {d.updated_at ? (
                <li>
                  <span className="tag tag-off">{formatRelative(d.updated_at)} 갱신</span>
                </li>
              ) : null}
            </ul>
            <button
              type="button"
              className="btn btn-icon"
              aria-label="로컬 AI 컨텍스트 새로고침"
              onClick={live.reload}
              disabled={live.status === "loading"}
            >
              <RefreshIcon />
            </button>
          </div>

          <div className="field">
            <div className="field-row">
              <p className="field-label">TEAM_LIVE_CONTEXT.md</p>
              <div className="panel-actions">
                <button type="button" className="link-btn" onClick={() => setRaw((r) => !r)} aria-pressed={raw}>
                  {raw ? "미리보기" : "원문 보기"}
                </button>
                <CopyButton text={markdown} label="컨텍스트 마크다운 복사" what="컨텍스트" />
              </div>
            </div>
            <div className="live-doc" tabIndex={0} aria-label="로컬 AI 컨텍스트 내용">
              {raw ? <pre className="doc-raw">{markdown}</pre> : <Markdown source={markdown} baseLevel={3} />}
            </div>
          </div>
        </>
      ) : null}

      <div className="cli-hint">
        <p className="muted">
          프로젝트 폴더에서 실행하면 <code>.teamsync/TEAM_LIVE_CONTEXT.md</code>를 주기적으로 갱신해 로컬 AI가 항상 최신 팀
          상황을 읽습니다.
        </p>
        <CliLine command={SYNC_PULL_COMMAND} label="로컬 동기화 명령 복사" />
      </div>
    </>
  );
}

/* (b) Pre-edit arbiter */
function CheckPanel() {
  const { api, users } = useApp();
  const ids = useId();
  const [files, setFiles] = useState("");
  const [branch, setBranch] = useState("");
  const [intent, setIntent] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<AdvisoryCheckResponse | null>(null);
  const fileList = parseList(files, "files");
  const skipped = countSkippedFiles(files);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (fileList.length === 0) {
      setError("점검할 파일을 하나 이상 적어 주세요.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      setResult(await api.checkTeamAdvisories({ target_files: fileList, branch: branch.trim(), intent: intent.trim() }));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const injection = result ? redactInternal(result.prompt_injection_markdown) : "";

  return (
    <>
      <form className="check-form" onSubmit={onSubmit} noValidate aria-label="작업 전 사전 점검">
        <p className="muted">
          편집하려는 파일을 적으면 팀원의 활성 작업, 최근 커밋, 인터페이스 변경과 겹치는지 미리 확인합니다. MCP와 편집 전 훅이
          자동으로 하는 점검과 같습니다.
        </p>
        <div className="field">
          <label htmlFor={`${ids}-files`}>편집할 파일</label>
          <textarea
            id={`${ids}-files`}
            data-autofocus
            name="target_files"
            className="input editor-sm"
            rows={3}
            placeholder={"backend/app/auth.py\nfrontend/src/api/client.ts"}
            value={files}
            onChange={(e) => setFiles(e.target.value)}
            aria-describedby={`${ids}-fh`}
          />
          <p id={`${ids}-fh`} className="field-help">
            <span className="num">{fileList.length}</span>개 인식됨
            {skipped > 0 ? (
              <>
                , 저장소 밖 경로 <span className="num">{skipped}</span>개 제외
              </>
            ) : null}
          </p>
        </div>
        <div className="form-grid">
          <div className="field">
            <label htmlFor={`${ids}-branch`}>브랜치 (선택)</label>
            <input
              id={`${ids}-branch`}
              name="branch"
              className="input input-code"
              autoComplete="off"
              spellCheck={false}
              placeholder="fix/login-ui"
              value={branch}
              onChange={(e) => setBranch(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor={`${ids}-intent`}>하려는 작업 (선택)</label>
            <input
              id={`${ids}-intent`}
              name="intent"
              className="input"
              autoComplete="off"
              placeholder="로그인 에러 표시 개선"
              value={intent}
              onChange={(e) => setIntent(e.target.value)}
            />
          </div>
        </div>
        {error ? (
          <p className="notice notice-error" role="alert">
            {error}
          </p>
        ) : null}
        <div className="modal-foot">
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? "점검 중" : "충돌 점검"}
          </button>
        </div>
      </form>

      {result ? (
        <section className="check-result" aria-label="사전 점검 결과" aria-live="polite">
          <div className="check-verdict" data-risk={result.risk_level}>
            <span className={`tag ${riskLevelTagClass(result.risk_level)}`}>{riskLevelLabel(result.risk_level)}</span>
            <p>
              {result.safe_to_proceed ? (
                <>
                  <CheckIcon size={14} /> 바로 진행해도 됩니다. 아래 주의사항만 확인하세요.
                </>
              ) : (
                "편집 전에 팀원과 범위를 조율하세요."
              )}
            </p>
            <time className="radar-row-meta" dateTime={result.checked_at}>
              {formatTime(result.checked_at)} 점검
            </time>
          </div>

          {result.advisories.length ? (
            <ul className="alert-list" aria-label="주의할 점">
              {result.advisories.map((a) => (
                <AdvisoryItem key={a.id} a={a} />
              ))}
            </ul>
          ) : (
            <p className="radar-clear">
              <CheckIcon size={16} />
              겹치는 팀원 작업이 없습니다.
            </p>
          )}

          {result.relevant_interface_changes.length ? (
            <div className="radar-block">
              <h3 className="side-title">관련 인터페이스 변경</h3>
              <ul className="radar-list">
                {result.relevant_interface_changes.map((i, n) => (
                  <li key={`${i.commit_sha}-${n}`} className="radar-row">
                    <span className="radar-row-main">{redactInternal(i.summary)}</span>
                    <span className="radar-row-meta">
                      {userName(users, i.author_id)}, <code>{redactInternal(i.branch)}</code> <code>{shortSha(i.commit_sha)}</code>
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          <div className="field">
            <div className="field-row">
              <p className="field-label">로컬 AI에 넣을 주의사항</p>
              <CopyButton text={injection} label="주의사항 프롬프트 복사" what="주의사항" />
            </div>
            <pre className="doc-raw live-doc" tabIndex={0} aria-label="로컬 AI에 넣을 주의사항">
              {injection}
            </pre>
          </div>
        </section>
      ) : null}
    </>
  );
}

/* (c) MCP + pre-edit hook setup */
function IdePanel() {
  const { teamId, userId, activeTeamName } = useApp();
  const ids = useId();
  const [client, setClient] = useState<IdeClient>("claude");
  const target = ideTarget(window.location.origin, teamId, userId);
  const chosen = IDE_CLIENTS.find((c) => c.id === client) ?? IDE_CLIENTS[0];
  const config = mcpConfigFor(client, target);
  const hook = claudeHookJson(target);
  const install = installCommand(target);

  return (
    <div className="ide-panel">
      <p className="muted">
        <strong>{activeTeamName}</strong> 팀, <code>{target.userId ?? "로그인 사용자"}</code> 계정, 서버{" "}
        <code>{target.server}</code> 기준으로 채웠습니다. 로컬 AI는 편집 전에 <code>teamsync_check_before_edit</code>로 팀
        경고를 받고, <code>teamsync_declare_wip</code>로 내 작업 영역을 알립니다.
      </p>

      <fieldset className="ide-clients">
        <legend className="field-label">사용하는 도구</legend>
        <div className="segmented">
          {IDE_CLIENTS.map((c) => (
            <label key={c.id} className="segmented-item" data-checked={client === c.id || undefined}>
              <input
                type="radio"
                name={`${ids}-client`}
                value={c.id}
                checked={client === c.id}
                onChange={() => setClient(c.id)}
              />
              {c.label}
            </label>
          ))}
        </div>
      </fieldset>

      <div className="field">
        <div className="field-row">
          <p className="field-label">
            MCP 설정 <span className="muted">{chosen.file}</span>
          </p>
          <CopyButton text={config} label={`${chosen.label} MCP 설정 복사`} what="MCP 설정" />
        </div>
        <pre className="doc-raw code-block" tabIndex={0} aria-label={`${chosen.label} MCP 설정`}>
          {config}
        </pre>
      </div>

      <div className="field">
        <div className="field-row">
          <p className="field-label">
            Claude Code 편집 전 훅 <span className="muted">.claude/settings.json</span>
          </p>
          <CopyButton text={hook} label="편집 전 훅 설정 복사" what="훅 설정" />
        </div>
        <pre className="doc-raw code-block" tabIndex={0} aria-label="Claude Code 편집 전 훅 설정">
          {hook}
        </pre>
      </div>

      <div className="cli-hint">
        <p className="muted">
          TeamSync 저장소 밖의 프로젝트라면 설치 스크립트를 실행하세요. 이 PC의 python, 저장소, 패키지 경로를 채운 설정을
          출력합니다. Git 훅까지 설치하려면 <code>-InstallGitHook</code>을 붙입니다.
        </p>
        <CliLine command={install} label="IDE 파이프라인 설치 명령 복사" />
        <p className="field-help">
          로그인이 필요한 서버라면 <code>TEAMSYNC_AUTH_TOKEN</code>을 설정 파일이 아닌 환경 변수로 지정하세요.
        </p>
      </div>
    </div>
  );
}
