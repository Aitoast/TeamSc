import type { SyncStatusResponse } from "../api/types";
import { formatRelative } from "../lib/format";
import { SyncIcon } from "./Icons";

type Props = {
  status: "loading" | "error" | "ready";
  data: SyncStatusResponse | null;
  error: string | null;
  onRetry: () => void;
};

function lastSynced(iso: string | null): string {
  return iso ? `마지막 동기화 ${formatRelative(iso)}` : "아직 팀과 동기화한 적 없음";
}

/** Team sync indicator for the Personal Studio (contract §4 GET /api/personal/sync-status). */
export function SyncStatus({ status, data, error, onRetry }: Props) {
  if (status === "loading" && !data) {
    return (
      <p className="sync sync-loading" role="status">
        <SyncIcon size={14} />팀 동기화 상태 확인 중
      </p>
    );
  }
  if (status === "error" && !data) {
    return (
      <p className="sync sync-error" role="alert">
        팀 동기화 상태를 확인하지 못했습니다. {error}{" "}
        <button type="button" className="link-btn" onClick={onRetry}>
          다시 시도
        </button>
      </p>
    );
  }
  if (!data) return null;
  if (data.has_new_team_updates && data.unread_publication_count > 0) {
    return (
      <p className="sync sync-new" role="status">
        <SyncIcon size={14} />
        <strong>
          팀에 새 공유 결과 <span className="num">{data.unread_publication_count}</span>건 있음
        </strong>
        <span className="sync-detail">개인 AI 대화 시 자동 동기화, {lastSynced(data.last_synced_at)}</span>
      </p>
    );
  }
  return (
    <p className="sync sync-ok" role="status">
      <SyncIcon size={14} />팀 최신 상태와 동기화됨
      <span className="sync-detail">{lastSynced(data.last_synced_at)}</span>
    </p>
  );
}
