import { useId, useState } from "react";
import type { ConflictRadarResponse, TeamCommitResponse } from "../api/types";
import { formatRelative } from "../lib/format";
import { redactInternal } from "../lib/privacy";
import { riskLabel, riskTagClass, severityLabel, severityRank, shortSha } from "../lib/radar";
import { useApp, userName } from "../state/AppContext";
import { useResource } from "../state/useResource";
import { CommitModal } from "./CommitModal";
import { AlertIcon, CheckIcon, FileIcon, PlusIcon, RefreshIcon, SyncIcon } from "./Icons";
import { LiveContextModal, type LiveTab } from "./LiveContextModal";
import { EmptyState, ErrorState, Skeleton } from "./States";
import { WipSection } from "./WipSection";

const LIST_LIMIT = 6;

function names(users: ReturnType<typeof useApp>["users"], ids: string[]): string {
  return redactInternal(ids.map((id) => userName(users, id)).join(", "));
}

function Branches({ branches }: { branches: string[] }) {
  if (branches.length === 0) return null;
  return (
    <ul className="branch-list" aria-label="브랜치">
      {branches.map((b) => (
        <li key={b}>
          <code>{redactInternal(b)}</code>
        </li>
      ))}
    </ul>
  );
}

function RadarBody({ data }: { data: ConflictRadarResponse }) {
  const { users } = useApp();
  const ids = useId();
  const conflicts = [...data.conflicts].sort((a, b) => severityRank(a.severity) - severityRank(b.severity));
  const areas = [...data.active_areas].sort((a, b) => severityRank(a.overlap_risk) - severityRank(b.overlap_risk));
  const [showAllAreas, setShowAllAreas] = useState(false);
  const visibleAreas = showAllAreas ? areas : areas.slice(0, LIST_LIMIT);

  return (
    <div className="radar-body">
      {/* (a) multi-author conflict alerts */}
      <section aria-labelledby={`${ids}-c`} className="radar-block radar-alerts">
        <h3 id={`${ids}-c`} className="side-title">
          충돌 경보 <span className="num">{conflicts.length}</span>
        </h3>
        {conflicts.length === 0 ? (
          <p className="radar-clear">
            <CheckIcon size={16} />
            여러 사람이 같은 파일을 동시에 고치고 있지 않습니다.
          </p>
        ) : (
          <ul className="alert-list">
            {conflicts.map((c) => (
              <li key={c.id} className="alert-item" data-severity={c.severity}>
                <div className="alert-head">
                  <span className={`tag ${c.severity === "high" ? "tag-risk-high" : "tag-warn"}`}>
                    <AlertIcon size={12} />
                    {severityLabel(c.severity)}
                  </span>
                  <code className="alert-path">{redactInternal(c.path)}</code>
                </div>
                <p className="alert-summary">{redactInternal(c.summary)}</p>
                <p className="alert-meta">
                  {names(users, c.authors)}
                  {c.branches.length ? " 작업 중" : ""}
                </p>
                <Branches branches={c.branches} />
                {c.recommendation ? <p className="alert-reco">{redactInternal(c.recommendation)}</p> : null}
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* (b) interface changes + active touched files */}
      <section aria-labelledby={`${ids}-i`} className="radar-block radar-ifaces">
        <h3 id={`${ids}-i`} className="side-title">
          최근 인터페이스 변경
        </h3>
        {data.interface_changes.length === 0 ? (
          <p className="muted">최근 바뀐 API나 스키마가 없습니다.</p>
        ) : (
          <ul className="radar-list">
            {data.interface_changes.slice(0, LIST_LIMIT).map((i, n) => (
              <li key={`${i.commit_sha}-${n}`} className="radar-row">
                <span className="radar-row-main">{redactInternal(i.summary)}</span>
                <span className="radar-row-meta">
                  {userName(users, i.author_id)}, <code>{redactInternal(i.branch)}</code>{" "}
                  <code>{shortSha(i.commit_sha)}</code>{" "}
                  <time dateTime={i.recorded_at}>{formatRelative(i.recorded_at)}</time>
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby={`${ids}-a`} className="radar-block radar-files">
        <h3 id={`${ids}-a`} className="side-title">
          작업 중인 파일
        </h3>
        {areas.length === 0 ? (
          <p className="muted">기록된 커밋이 수정한 파일이 아직 없습니다.</p>
        ) : (
          <>
            <ul className="radar-list" aria-label="작업 중인 파일 목록">
              {visibleAreas.map((a) => (
                <li key={a.path} className="radar-row radar-file">
                  <span className="radar-row-main">
                    <FileIcon size={14} />
                    <code>{redactInternal(a.path)}</code>
                    <span className={`tag ${riskTagClass(a.overlap_risk)}`}>{riskLabel(a.overlap_risk)}</span>
                  </span>
                  <span className="radar-row-meta">
                    {names(users, a.authors)}, 마지막 <code>{shortSha(a.last_commit_sha)}</code>
                  </span>
                </li>
              ))}
            </ul>
            {areas.length > LIST_LIMIT ? (
              <button type="button" className="link-btn" onClick={() => setShowAllAreas((v) => !v)} aria-expanded={showAllAreas}>
                {showAllAreas ? "접기" : `파일 ${areas.length - LIST_LIMIT}개 더 보기`}
              </button>
            ) : null}
          </>
        )}
      </section>

      {/* (c) recent commits */}
      <section aria-labelledby={`${ids}-r`} className="radar-block radar-commits">
        <h3 id={`${ids}-r`} className="side-title">
          최근 커밋
        </h3>
        <ol className="commit-list">
          {data.recent_commits.slice(0, LIST_LIMIT).map((c) => (
            <li key={c.id} className="commit-row">
              <code className="commit-sha">{shortSha(c.commit_sha)}</code>
              <div className="commit-main">
                <span className="commit-msg">{redactInternal(c.message)}</span>
                <span className="radar-row-meta">
                  {redactInternal(c.author_name) || userName(users, c.author_id)}, <code>{redactInternal(c.branch)}</code>, 파일{" "}
                  <span className="num">{c.touched_files.length}</span>개{" "}
                  <time dateTime={c.recorded_at}>{formatRelative(c.recorded_at)}</time>
                </span>
                {c.summary ? <span className="commit-summary">{redactInternal(c.summary)}</span> : null}
              </div>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}

/** Team Hub: Conflict Radar (contract §11) with commit registration and the live context viewer. */
export function ConflictRadar({ refreshKey, onRecorded }: { refreshKey: number; onRecorded: () => void }) {
  const { api, teamId, notify } = useApp();
  const titleId = useId();
  const radar = useResource((signal) => api.getTeamConflicts(signal), [api, teamId, refreshKey]);
  // §12: active WIP leases load alongside the radar; one failing never hides the other.
  const wip = useResource((signal) => api.getTeamWip(signal), [api, teamId, refreshKey]);
  const [commitOpen, setCommitOpen] = useState(false);
  const [liveTab, setLiveTab] = useState<LiveTab | null>(null);
  const d = radar.data;
  const hasAny = !!d && (d.recent_commits.length > 0 || d.active_areas.length > 0 || d.conflicts.length > 0);

  function recorded(res: TeamCommitResponse) {
    setCommitOpen(false);
    // Show the recomputed radar at once; the hub refetch (catch-up included) follows.
    radar.setData(() => res.conflict_radar);
    const n = res.conflict_radar.conflicts.length;
    notify(
      `커밋 ${res.commit.commit_sha.slice(0, 7)} 정보를 기록했습니다.${n ? ` 충돌 주의 ${n}건을 확인하세요.` : ""}`,
      n ? "info" : "success",
    );
    onRecorded();
  }

  return (
    <section id="conflict-radar" className="panel radar" aria-labelledby={titleId} aria-busy={radar.status === "loading"}>
      <header className="panel-head">
        <div>
          <h2 id={titleId}>충돌 레이더</h2>
          <p className="panel-sub">
            팀원 커밋에서 같은 파일을 함께 고치는 곳과 바뀐 인터페이스를 찾아, 머지 전에 알려 줍니다.
            {d?.updated_at ? ` ${formatRelative(d.updated_at)} 갱신.` : ""}
          </p>
        </div>
        <div className="panel-actions radar-actions">
          <button type="button" className="btn btn-quiet btn-sm" onClick={() => setLiveTab("context")}>
            <SyncIcon />
            로컬 AI 컨텍스트
          </button>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => setCommitOpen(true)}>
            <PlusIcon />
            커밋 핵심 정보 등록
          </button>
          <button
            type="button"
            className="btn btn-icon"
            aria-label="충돌 레이더 새로고침"
            onClick={radar.reload}
            disabled={radar.status === "loading"}
          >
            <RefreshIcon />
          </button>
        </div>
      </header>

      <WipSection wip={wip} onOpenCheck={() => setLiveTab("check")} />

      {radar.status === "loading" && !d ? (
        <Skeleton lines={5} label="충돌 레이더를 불러오는 중" />
      ) : radar.status === "error" && !d ? (
        <ErrorState message={radar.error} onRetry={radar.reload} />
      ) : !hasAny ? (
        <EmptyState
          title="아직 기록된 커밋이 없습니다"
          action={
            <button type="button" className="btn btn-quiet btn-sm" onClick={() => setCommitOpen(true)}>
              첫 커밋 정보 등록
            </button>
          }
        >
          커밋 정보를 등록하거나 Git 훅을 설치하면 겹치는 파일과 인터페이스 변경을 여기서 바로 볼 수 있습니다.
        </EmptyState>
      ) : d ? (
        <RadarBody data={d} />
      ) : null}

      {commitOpen ? <CommitModal onClose={() => setCommitOpen(false)} onRecorded={recorded} /> : null}
      {liveTab ? <LiveContextModal initialTab={liveTab} onClose={() => setLiveTab(null)} /> : null}
    </section>
  );
}

/**
 * Personal Studio: one-line awareness strip for the active team's conflicts and interface
 * changes. Read-only team data; nothing private is sent to fetch it.
 */
export function ConflictStrip() {
  const { api, teamId, needsTeam, setView, activeTeamName } = useApp();
  const [liveOpen, setLiveOpen] = useState(false);
  const radar = useResource(
    (signal) => (needsTeam ? Promise.resolve(null) : api.getTeamConflicts(signal)),
    [api, teamId, needsTeam],
  );
  const d = radar.data;
  if (!d) return null;
  const conflicts = [...d.conflicts].sort((a, b) => severityRank(a.severity) - severityRank(b.severity));
  const changes = d.interface_changes;
  if (conflicts.length === 0 && changes.length === 0) return null;
  const high = conflicts.some((c) => c.severity === "high");
  const top = conflicts[0];

  return (
    <aside className="conflict-strip" data-severity={high ? "high" : "medium"} aria-label="팀 충돌 알림">
      <AlertIcon size={18} />
      <div className="conflict-strip-text">
        <p className="conflict-strip-title">
          {activeTeamName} 팀: 충돌 주의 <span className="num">{conflicts.length}</span>건, 인터페이스 변경{" "}
          <span className="num">{changes.length}</span>건
        </p>
        <p className="conflict-strip-detail">
          {top ? (
            <>
              <code>{redactInternal(top.path)}</code> {redactInternal(top.summary)}
            </>
          ) : (
            <>최근 변경: {redactInternal(changes[0].summary)}</>
          )}
        </p>
      </div>
      <div className="conflict-strip-actions">
        <button
          type="button"
          className="btn btn-quiet btn-sm"
          onClick={() => {
            setView("team");
            // The hub mounts on the next commit; then bring the radar into view.
            window.setTimeout(() => document.getElementById("conflict-radar")?.scrollIntoView({ block: "start" }), 60);
          }}
        >
          충돌 레이더 보기
        </button>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setLiveOpen(true)}>
          로컬 AI 컨텍스트
        </button>
      </div>
      {liveOpen ? <LiveContextModal onClose={() => setLiveOpen(false)} /> : null}
    </aside>
  );
}
