import { useId, useState, type FormEvent } from "react";
import { errorMessage } from "../api/client";
import type { Advisory, WipLease, WipListResponse } from "../api/types";
import { formatTime } from "../lib/format";
import { redactInternal } from "../lib/privacy";
import { WIP_DURATIONS, countSkippedFiles, parseList, severityLabel } from "../lib/radar";
import { useApp, userName } from "../state/AppContext";
import type { useResource } from "../state/useResource";
import { AlertIcon, ChevronIcon, CloseIcon, FileIcon } from "./Icons";
import { ModalShell } from "./ModalShell";
import { ErrorState, Skeleton } from "./States";

type WipResource = ReturnType<typeof useResource<WipListResponse>>;

/** One advisory row, shared by the WIP overlap notice and the pre-edit check. */
export function AdvisoryItem({ a }: { a: Advisory }) {
  const { users } = useApp();
  return (
    <li className="alert-item" data-severity={a.severity}>
      <div className="alert-head">
        <span className={`tag ${a.severity === "high" ? "tag-risk-high" : "tag-warn"}`}>
          <AlertIcon size={12} />
          {severityLabel(a.severity)}
        </span>
        <code className="alert-path">{redactInternal(a.path)}</code>
      </div>
      <p className="alert-summary">{redactInternal(a.summary)}</p>
      {a.authors.length || a.branches.length ? (
        <p className="alert-meta">
          {redactInternal(a.authors.map((id) => userName(users, id)).join(", "))}
          {a.branches.length ? (
            <>
              {" "}
              <code>{redactInternal(a.branches.join(", "))}</code>
            </>
          ) : null}
        </p>
      ) : null}
      {a.cautions.length ? (
        <ul className="caution-list" aria-label="주의사항">
          {a.cautions.map((c, i) => (
            <li key={i}>{redactInternal(c)}</li>
          ))}
        </ul>
      ) : null}
      {a.recommendation ? <p className="alert-reco">{redactInternal(a.recommendation)}</p> : null}
    </li>
  );
}

function LeaseRow({ lease, mine }: { lease: WipLease; mine: boolean }) {
  const { users } = useApp();
  const name = redactInternal(lease.user_name) || userName(users, lease.user_id);
  return (
    <li className="wip-row" data-mine={mine || undefined}>
      <div className="wip-who">
        <span className="wip-name">{mine ? `${name} (나)` : name}</span>
        {lease.branch ? <code className="wip-branch">{redactInternal(lease.branch)}</code> : null}
        <span className="radar-row-meta">
          <time dateTime={lease.expires_at}>{formatTime(lease.expires_at)}</time>까지
        </span>
      </div>
      <ul className="wip-files" aria-label={`${name}의 작업 파일`}>
        {lease.target_files.map((f) => (
          <li key={f}>
            <FileIcon size={12} />
            <code>{redactInternal(f)}</code>
          </li>
        ))}
      </ul>
      {lease.cautions.length ? (
        <ul className="caution-list" aria-label={`${name}의 주의사항`}>
          {lease.cautions.map((c, i) => (
            <li key={i}>{redactInternal(c)}</li>
          ))}
        </ul>
      ) : null}
    </li>
  );
}

/** Team Hub: who is editing what right now, with their boundary cautions (contract §12). */
export function WipSection({ wip, onOpenCheck }: { wip: WipResource; onOpenCheck: () => void }) {
  const { api, userId, notify } = useApp();
  const ids = useId();
  const [formOpen, setFormOpen] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [overlaps, setOverlaps] = useState<Advisory[]>([]);
  const d = wip.data;
  const leases = d?.leases ?? [];
  const mine = leases.find((l) => l.user_id === userId) ?? null;
  const ordered = mine ? [mine, ...leases.filter((l) => l !== mine)] : leases;

  function applyLeases(active: WipLease[], at: string | null) {
    wip.setData((prev) => ({ team_id: prev?.team_id ?? "default", updated_at: at ?? prev?.updated_at ?? null, leases: active }));
  }

  async function clearMine() {
    if (!mine) return;
    setClearing(true);
    try {
      const res = await api.declareTeamWip({ branch: mine.branch, target_files: [], cautions: [], expires_minutes: 120 });
      applyLeases(res.active_leases, null);
      setOverlaps([]);
      notify("내 작업 영역(WIP) 선언을 해제했습니다.", "success");
    } catch (err) {
      notify(errorMessage(err), "error");
    } finally {
      setClearing(false);
    }
  }

  return (
    <section aria-labelledby={`${ids}-t`} className="radar-block wip">
      <div className="wip-head">
        <h3 id={`${ids}-t`} className="side-title">
          활성 작업 중 (WIP · 주의사항) <span className="num">{leases.length}</span>
        </h3>
        <div className="panel-actions">
          <button type="button" className="btn btn-ghost btn-sm" onClick={onOpenCheck}>
            작업 전 사전 점검
          </button>
          {mine ? (
            <button type="button" className="btn btn-ghost btn-sm" onClick={clearMine} disabled={clearing}>
              {clearing ? "해제 중" : "내 WIP 해제"}
            </button>
          ) : null}
          <button type="button" className="btn btn-quiet btn-sm" onClick={() => setFormOpen(true)}>
            {mine ? "내 WIP 수정" : "내 작업 영역(WIP) 선언"}
          </button>
        </div>
      </div>
      <p className="muted wip-lead">
        지금 고치려는 파일과 경계 주의사항만 나눕니다. 코드 내용은 보내지 않고, 팀원의 로컬 AI가 편집 전에 이 경고를 받습니다.
      </p>

      {overlaps.length ? (
        <div className="wip-overlaps" role="status">
          <p className="alert-meta">내 선언과 겹치는 팀원 작업 {overlaps.length}건</p>
          <ul className="alert-list">
            {overlaps.map((a) => (
              <AdvisoryItem key={a.id} a={a} />
            ))}
          </ul>
        </div>
      ) : null}

      {wip.status === "loading" && !d ? (
        <Skeleton lines={2} label="활성 작업을 불러오는 중" />
      ) : wip.status === "error" && !d ? (
        <ErrorState message={wip.error} onRetry={wip.reload} />
      ) : ordered.length === 0 ? (
        <p className="muted">지금 작업 영역을 선언한 팀원이 없습니다.</p>
      ) : (
        <ul className="wip-list">
          {ordered.map((l) => (
            <LeaseRow key={l.user_id} lease={l} mine={l.user_id === userId} />
          ))}
        </ul>
      )}

      {formOpen ? (
        <WipModal
          current={mine}
          onClose={() => setFormOpen(false)}
          onSaved={(active, found, at) => {
            setFormOpen(false);
            applyLeases(active, at);
            setOverlaps(found);
            notify(
              found.length ? `작업 영역을 선언했습니다. 겹치는 팀원 작업 ${found.length}건을 확인하세요.` : "작업 영역을 선언했습니다.",
              found.length ? "info" : "success",
            );
          }}
        />
      ) : null}
    </section>
  );
}

function WipModal({
  current,
  onClose,
  onSaved,
}: {
  current: WipLease | null;
  onClose: () => void;
  onSaved: (active: WipLease[], overlaps: Advisory[], at: string | null) => void;
}) {
  const { api, activeTeamName } = useApp();
  const ids = useId();
  const [branch, setBranch] = useState(current?.branch ?? "");
  const [files, setFiles] = useState(current?.target_files.join("\n") ?? "");
  const [cautions, setCautions] = useState(current?.cautions.join("\n") ?? "");
  const [minutes, setMinutes] = useState(120);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileList = parseList(files, "files");
  const skipped = countSkippedFiles(files);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (fileList.length === 0) {
      setError("작업할 파일을 하나 이상 적어 주세요. 선언을 없애려면 '내 WIP 해제'를 쓰세요.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await api.declareTeamWip({
        branch: branch.trim(),
        target_files: fileList,
        cautions: parseList(cautions, "lines"),
        expires_minutes: minutes,
      });
      onSaved(res.active_leases, res.overlaps, res.lease?.updated_at ?? null);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <ModalShell labelledBy={`${ids}-title`} describedBy={`${ids}-desc`} onClose={onClose} busy={busy}>
      <header className="modal-head">
        <div>
          <h2 id={`${ids}-title`}>내 작업 영역(WIP) 선언</h2>
          <p id={`${ids}-desc`} className="panel-sub">
            {activeTeamName} 팀원에게 지금 고치는 파일과 지켜야 할 경계를 알립니다. 시간이 지나면 자동으로 해제됩니다.
          </p>
        </div>
        <button type="button" className="btn btn-icon" aria-label="닫기" onClick={onClose} disabled={busy}>
          <CloseIcon />
        </button>
      </header>
      <form className="modal-body" onSubmit={onSubmit} noValidate>
        <div className="form-grid">
          <div className="field">
            <label htmlFor={`${ids}-branch`}>브랜치</label>
            <input
              id={`${ids}-branch`}
              data-autofocus
              name="branch"
              className="input input-code"
              autoComplete="off"
              spellCheck={false}
              placeholder="feat/auth-v2"
              value={branch}
              onChange={(e) => setBranch(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor={`${ids}-dur`}>유지 시간</label>
            <div className="select-wrap">
              <select
                id={`${ids}-dur`}
                name="expires_minutes"
                className="select"
                value={minutes}
                onChange={(e) => setMinutes(Number(e.target.value))}
              >
                {WIP_DURATIONS.map((d) => (
                  <option key={d.minutes} value={d.minutes}>
                    {d.label}
                  </option>
                ))}
              </select>
              <ChevronIcon className="select-chevron" />
            </div>
          </div>
        </div>
        <div className="field">
          <label htmlFor={`${ids}-files`}>작업할 파일</label>
          <textarea
            id={`${ids}-files`}
            name="target_files"
            className="input editor-sm"
            rows={3}
            placeholder={"backend/app/auth.py\nbackend/app/schemas.py"}
            value={files}
            onChange={(e) => setFiles(e.target.value)}
            aria-describedby={`${ids}-fh`}
          />
          <p id={`${ids}-fh`} className="field-help">
            저장소 기준 상대 경로를 쉼표나 줄바꿈으로 구분합니다. <span className="num">{fileList.length}</span>개 인식됨
            {skipped > 0 ? (
              <>
                , 저장소 밖 경로 <span className="num">{skipped}</span>개 제외
              </>
            ) : null}
          </p>
        </div>
        <div className="field">
          <label htmlFor={`${ids}-cautions`}>주의사항 (선택)</label>
          <textarea
            id={`${ids}-cautions`}
            name="cautions"
            className="input"
            rows={3}
            placeholder="LoginRequest에 선택 필드를 추가 중이므로 기존 응답 키를 유지해야 합니다."
            value={cautions}
            onChange={(e) => setCautions(e.target.value)}
            aria-describedby={`${ids}-ch`}
          />
          <p id={`${ids}-ch`} className="field-help">
            팀원이 지켜야 할 경계를 한 줄에 하나씩 적습니다. 코드나 비밀 값은 적지 마세요.
          </p>
        </div>
        {error ? (
          <p className="notice notice-error" role="alert">
            {error}
          </p>
        ) : null}
        <footer className="modal-foot">
          <button type="button" className="btn btn-ghost" onClick={onClose} disabled={busy}>
            취소
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? "선언 중" : "작업 영역 선언"}
          </button>
        </footer>
      </form>
    </ModalShell>
  );
}

