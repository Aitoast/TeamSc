import { useId } from "react";
import type { Publication } from "../api/types";
import { formatDateTime, formatRelative } from "../lib/format";
import { redactInternal } from "../lib/privacy";
import { useApp } from "../state/AppContext";
import { useResource } from "../state/useResource";
import { CheckIcon, FileIcon, RefreshIcon } from "./Icons";
import { Markdown } from "./Markdown";
import { ProviderBadge } from "./ProviderBadge";
import { EmptyState, ErrorState, Skeleton } from "./States";

export function PublicationItem({ pub }: { pub: Publication }) {
  return (
    <article className="pub" id={`pub-${pub.id}`} aria-labelledby={`pub-${pub.id}-title`}>
      <div className="pub-rail" aria-hidden="true">
        <span className="avatar">{(pub.author_name || pub.author_id).slice(0, 1)}</span>
      </div>
      <div className="pub-main">
        <div className="pub-meta">
          <span className="pub-author">{pub.author_name || pub.author_id}</span>
          <ProviderBadge id={pub.provider_used} />
          <time dateTime={pub.published_at} title={formatDateTime(pub.published_at)} className="pub-time">
            {formatRelative(pub.published_at)}
          </time>
        </div>
        <h3 id={`pub-${pub.id}-title`} className="pub-title">
          {redactInternal(pub.title)}
        </h3>
        <Markdown source={pub.summary_markdown} baseLevel={3} className="pub-summary" />
        {pub.key_outcomes.length ? (
          <ul className="outcomes" aria-label="핵심 결과">
            {pub.key_outcomes.map((o, i) => (
              <li key={i}>
                <CheckIcon size={14} />
                {redactInternal(o)}
              </li>
            ))}
          </ul>
        ) : null}
        {pub.attached_files.length ? (
          <ul className="attachments" aria-label="첨부된 공유 파일">
            {pub.attached_files.map((f) => (
              <li key={f}>
                <FileIcon size={14} />
                <span>{redactInternal(f)}</span>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </article>
  );
}

export function FeedTimeline({ refreshKey }: { refreshKey: number }) {
  const { api } = useApp();
  const titleId = useId();
  const feed = useResource((signal) => api.getTeamFeed(signal), [api, refreshKey]);
  const items = feed.data?.items ?? [];

  return (
    <section className="panel feed" aria-labelledby={titleId}>
      <header className="panel-head">
        <div>
          <h2 id={titleId}>팀원이 공유한 결과</h2>
          <p className="panel-sub">각자의 개인 작업에서 승인을 거쳐 올라온 결과만 보입니다.</p>
        </div>
        <div className="panel-actions">
          <button type="button" className="btn btn-icon" aria-label="공유 결과 새로고침" onClick={feed.reload}>
            <RefreshIcon />
          </button>
        </div>
      </header>
      {feed.status === "loading" && !feed.data ? (
        <Skeleton lines={6} label="공유 결과를 불러오는 중" />
      ) : feed.status === "error" && !feed.data ? (
        <ErrorState message={feed.error} onRetry={feed.reload} />
      ) : items.length === 0 ? (
        <EmptyState title="아직 공유된 결과가 없습니다">
          개인 작업 화면의 결과만 팀에 공유 버튼으로 첫 결과를 올려 보세요.
        </EmptyState>
      ) : (
        <ol className="timeline">
          {items.map((p) => (
            <li key={p.id}>
              <PublicationItem pub={p} />
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
