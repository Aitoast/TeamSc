import { useId } from "react";
import type { OpenTask } from "../api/types";
import { formatRelative } from "../lib/format";
import { providerShortLabel } from "../lib/providers";
import { redactInternal } from "../lib/privacy";
import { useApp, userName } from "../state/AppContext";
import { useResource } from "../state/useResource";
import { RefreshIcon } from "./Icons";
import { Markdown } from "./Markdown";
import { EmptyState, ErrorState, Skeleton } from "./States";

const STATUS_LABEL: Record<string, string> = {
  todo: "할 일",
  in_progress: "진행 중",
  blocked: "막힘",
  review: "검토 중",
  done: "완료",
};

export function taskStatusLabel(status: OpenTask["status"]): string {
  return STATUS_LABEL[status] ?? status;
}

/** Signature object: the latecomer briefing sheet ("회의에 늦어도 30초 만에 현황 파악"). */
export function CatchupBriefing({ refreshKey }: { refreshKey: number }) {
  const { api, users } = useApp();
  const titleId = useId();
  const brief = useResource((signal) => api.getTeamCatchup(signal), [api, refreshKey]);
  const data = brief.data;

  return (
    <section className="briefing" aria-labelledby={titleId} aria-busy={brief.status === "loading"}>
      <div className="briefing-head">
        <div className="briefing-title">
          <h1 id={titleId}>{(data && redactInternal(data.headline)) || "지금까지의 진행 상황"}</h1>
          <p className="briefing-lead">회의에 늦어도 30초 만에 현황을 파악하도록 팀 AI가 정리한 브리핑입니다.</p>
        </div>
        <div className="briefing-tools">
          {data ? (
            <p className="briefing-updated">
              {data.has_updates ? "갱신" : "변동 없음"}{" "}
              <time dateTime={data.updated_at}>{formatRelative(data.updated_at)}</time>
            </p>
          ) : null}
          <button
            type="button"
            className="btn btn-quiet btn-sm"
            onClick={brief.reload}
            disabled={brief.status === "loading"}
          >
            <RefreshIcon />
            {brief.status === "loading" && data ? "갱신 중" : "브리핑 새로고침"}
          </button>
        </div>
      </div>

      {brief.status === "loading" && !data ? (
        <Skeleton lines={6} label="팀 브리핑을 불러오는 중" />
      ) : brief.status === "error" && !data ? (
        <ErrorState message={brief.error} onRetry={brief.reload} />
      ) : data ? (
        !data.summary_markdown && data.decisions.length === 0 && data.open_tasks.length === 0 ? (
          <EmptyState title="아직 팀 기록이 없습니다">
            개인 작업 화면에서 결과를 팀에 공유하거나 팀 AI와 대화하면 이곳에 요약이 쌓입니다.
          </EmptyState>
        ) : (
          <div className="briefing-body">
            <div className="briefing-summary">
              <Markdown source={data.summary_markdown} baseLevel={2} />
            </div>

            <div className="briefing-side">
              <h2 className="side-title">결정된 사항</h2>
              {data.decisions.length ? (
                <ol className="decisions">
                  {data.decisions.map((d, i) => (
                    <li key={i}>{redactInternal(d)}</li>
                  ))}
                </ol>
              ) : (
                <p className="muted">아직 확정된 결정이 없습니다.</p>
              )}

              <h2 className="side-title">팀이 쓰는 AI</h2>
              {data.active_providers_seen.length ? (
                <ul className="tag-row" aria-label="팀에서 사용 중인 AI 공급자">
                  {data.active_providers_seen.map((p) => (
                    <li key={p} className="tag tag-provider">
                      {providerShortLabel(p)}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="muted">아직 기록이 없습니다.</p>
              )}
            </div>

            <div className="briefing-tasks">
              <h2 className="side-title">열린 작업</h2>
              {data.open_tasks.length ? (
                <table className="table">
                  <thead>
                    <tr>
                      <th scope="col">번호</th>
                      <th scope="col">작업</th>
                      <th scope="col">담당</th>
                      <th scope="col">상태</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.open_tasks.map((t) => (
                      <tr key={t.id}>
                        <td className="num cell-id">{t.id}</td>
                        <td>{redactInternal(t.title)}</td>
                        <td>{userName(users, t.owner)}</td>
                        <td>
                          <span className={`tag tag-status tag-${t.status}`}>{taskStatusLabel(t.status)}</span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <p className="muted">열린 작업이 없습니다.</p>
              )}
            </div>

            {data.recent_publications.length ? (
              <div className="briefing-recent">
                <h2 className="side-title">최근 공유된 결과</h2>
                <ul className="recent-list">
                  {data.recent_publications.slice(0, 3).map((p) => (
                    <li key={p.id}>
                      <a href={`#pub-${p.id}`} className="recent-link">
                        {redactInternal(p.title)}
                      </a>
                      <span className="recent-meta">
                        {p.author_name}, {formatRelative(p.published_at)}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        )
      ) : null}
    </section>
  );
}
