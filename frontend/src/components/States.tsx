import type { ReactNode } from "react";
import { AlertIcon } from "./Icons";

/** Loading: a skeleton in the shape of what is coming. */
export function Skeleton({ lines = 3, label }: { lines?: number; label: string }) {
  return (
    <div className="skeleton" role="status" aria-live="polite">
      <span className="visually-hidden">{label}</span>
      {Array.from({ length: lines }, (_, i) => (
        <span key={i} className="skeleton-line" style={{ inlineSize: `${92 - ((i * 17) % 40)}%` }} />
      ))}
    </div>
  );
}

/** Empty: what belongs here and the one action that fills it. */
export function EmptyState({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      <p className="empty-title">{title}</p>
      {children ? <p className="empty-body">{children}</p> : null}
      {action ? <div className="empty-action">{action}</div> : null}
    </div>
  );
}

/** Error: what broke and what to do. */
export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="error-state" role="alert">
      <AlertIcon size={18} />
      <div>
        <p className="error-title">불러오지 못했습니다</p>
        <p className="error-body">{message}</p>
      </div>
      {onRetry ? (
        <button type="button" className="btn btn-quiet btn-sm" onClick={onRetry}>
          다시 시도
        </button>
      ) : null}
    </div>
  );
}
