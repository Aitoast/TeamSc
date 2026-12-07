import { useId, useState } from "react";
import { formatRelative } from "../lib/format";
import { redactInternal } from "../lib/privacy";
import { SYNC_PULL_COMMAND } from "../lib/radar";
import { useApp } from "../state/AppContext";
import { useResource } from "../state/useResource";
import { CloseIcon, RefreshIcon } from "./Icons";
import { CopyButton } from "./CopyButton";
import { Markdown } from "./Markdown";
import { ModalShell } from "./ModalShell";
import { ErrorState, Skeleton } from "./States";

/**
 * '로컬 AI 컨텍스트' (contract §11 GET /api/team/live-context): the same read-only briefing
 * the local sync CLI writes to .teamsync/TEAM_LIVE_CONTEXT.md, to preview or copy.
 */
export function LiveContextModal({ onClose }: { onClose: () => void }) {
  const { api, teamId } = useApp();
  const ids = useId();
  const [raw, setRaw] = useState(false);
  const live = useResource((signal) => api.getTeamLiveContext(signal), [api, teamId]);
  const d = live.data;
  // Everything shown or copied passes the same redaction as the rest of the UI.
  const markdown = d ? redactInternal(d.markdown) : "";

  return (
    <ModalShell labelledBy={`${ids}-title`} describedBy={`${ids}-desc`} onClose={onClose} className="modal modal-wide">
      <header className="modal-head">
        <div>
          <h2 id={`${ids}-title`}>로컬 AI 컨텍스트</h2>
          <p id={`${ids}-desc`} className="panel-sub">
            팀 결정, 공유 결과, 충돌 주의 영역, 인터페이스 변경을 묶은 읽기 전용 브리핑입니다. 내 PC의 claude, codex, gemini
            세션에 그대로 넘길 수 있습니다.
          </p>
        </div>
        <div className="panel-actions">
          <button
            type="button"
            className="btn btn-icon"
            aria-label="로컬 AI 컨텍스트 새로고침"
            onClick={live.reload}
            disabled={live.status === "loading"}
          >
            <RefreshIcon />
          </button>
          <button type="button" className="btn btn-icon" aria-label="닫기" onClick={onClose}>
            <CloseIcon />
          </button>
        </div>
      </header>

      <div className="modal-body">
        {live.status === "loading" && !d ? (
          <Skeleton lines={8} label="로컬 AI 컨텍스트를 불러오는 중" />
        ) : live.status === "error" && !d ? (
          <ErrorState message={live.error} onRetry={live.reload} />
        ) : d ? (
          <>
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
          <div className="cli-line">
            <code className="cli-command">{SYNC_PULL_COMMAND}</code>
            <CopyButton text={SYNC_PULL_COMMAND} label="로컬 동기화 명령 복사" what="명령" />
          </div>
        </div>
      </div>
    </ModalShell>
  );
}
