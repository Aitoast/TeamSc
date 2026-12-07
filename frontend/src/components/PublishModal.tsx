import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { ApiError, errorMessage } from "../api/client";
import {
  CHAT_PROVIDERS,
  type FileEntry,
  type ProviderId,
  type Publication,
  type PublishPreviewResponse,
} from "../api/types";
import { isPersonalProviderSelectable, providerShortLabel } from "../lib/providers";
import { redactInternal, visibleEntries } from "../lib/privacy";
import { useApp } from "../state/AppContext";
import {
  AlertIcon,
  CheckIcon,
  ChevronIcon,
  CloseIcon,
  FileIcon,
  LockIcon,
  MonitorIcon,
  PlusIcon,
  ShareIcon,
  TeamIcon,
} from "./Icons";
import { Markdown } from "./Markdown";

interface PublishModalProps {
  files: FileEntry[];
  defaultProvider: ProviderId;
  /** The active team (X-Team-Id) this result will be published to. */
  teamName?: string;
  onClose: () => void;
  onPublished: (pub: Publication) => void;
}

type Step = "compose" | "review";

export function PublishModal({ files, defaultProvider, teamName, onClose, onPublished }: PublishModalProps) {
  const { api, health, bridge, bridgeClient, bridgeRouteFor, syncBridgePairing } = useApp();
  const ids = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const firstFieldRef = useRef<HTMLInputElement>(null);

  const [step, setStep] = useState<Step>("compose");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Step 1
  const [title, setTitle] = useState("");
  const [note, setNote] = useState("");
  const [selectedFiles, setSelectedFiles] = useState<string[]>([]);
  const [provider, setProvider] = useState<ProviderId>(defaultProvider);

  // Step 2
  const [draft, setDraft] = useState<PublishPreviewResponse | null>(null);
  const [finalTitle, setFinalTitle] = useState("");
  const [summary, setSummary] = useState("");
  const [outcomes, setOutcomes] = useState<string[]>([]);
  const [showPreview, setShowPreview] = useState(true);
  /** True when the draft was distilled on the Local PC Bridge (contract §8). */
  const [distilledLocally, setDistilledLocally] = useState(false);
  const runLocal = bridgeRouteFor(provider);

  const fileOptions = visibleEntries(files).filter((f) => !f.is_dir);

  useEffect(() => {
    const previouslyFocused = document.activeElement as HTMLElement | null;
    firstFieldRef.current?.focus();
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prevOverflow;
      previouslyFocused?.focus?.();
    };
  }, []);

  useEffect(() => {
    if (step === "review") dialogRef.current?.querySelector<HTMLElement>("[data-autofocus]")?.focus();
  }, [step]);

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key === "Escape" && !busy) {
      e.stopPropagation();
      onClose();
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

  async function generate(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const local = runLocal;
    try {
      let res: PublishPreviewResponse;
      if (local) {
        // 1. Distill on this PC: the private file contents go only to the local bridge.
        const contents = Object.fromEntries(
          await Promise.all(selectedFiles.map(async (p) => [p, (await api.readPersonalFile(p)).content] as const)),
        );
        // The bridge requires a non-empty title; the central preview has its own fallback.
        const distilled = await bridgeClient.publishDistill({
          title: title.trim() || note.trim().split(/\r?\n/)[0].slice(0, 80) || "개인 작업 결과 공유",
          note: note.trim(),
          attached_files_content: contents,
          provider,
        });
        // 2. Stage a draft on the central server with the offline 'mock' adapter, so no
        //    server-side AI reads the private work; the reviewed local summary replaces it.
        const staged = await api.publishPreview({
          title: redactInternal(distilled.suggested_title).trim() || title.trim(),
          note: note.trim(),
          attached_files: selectedFiles,
          provider: "mock",
        });
        res = {
          ...staged,
          suggested_title: distilled.suggested_title || staged.suggested_title,
          human_summary_markdown: distilled.human_summary_markdown,
          key_outcomes: distilled.key_outcomes,
          privacy_checked: distilled.privacy_checked && staged.privacy_checked,
        };
      } else {
        res = await api.publishPreview({
          title: title.trim(),
          note: note.trim(),
          attached_files: selectedFiles,
          provider,
        });
      }
      setDistilledLocally(local);
      setDraft(res);
      // Editable fields show raw values, so redact before they ever reach an input.
      setFinalTitle(redactInternal(res.suggested_title) || title.trim());
      setSummary(redactInternal(res.human_summary_markdown));
      setOutcomes(res.key_outcomes.length ? res.key_outcomes.map((o) => redactInternal(o)) : [""]);
      setStep("review");
    } catch (err) {
      if (local && err instanceof ApiError && (err.status === 401 || err.status === 403)) syncBridgePairing();
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function confirm() {
    if (!draft) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.publishConfirm({
        draft_id: draft.draft_id,
        title: finalTitle.trim(),
        human_summary_markdown: summary,
        key_outcomes: outcomes.map((o) => o.trim()).filter(Boolean),
        attached_files: draft.attached_files,
        provider_used: provider,
      });
      onPublished(res.publication);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  const canConfirm = !!draft && draft.privacy_checked && finalTitle.trim() !== "" && summary.trim() !== "" && !busy;

  return (
    <div className="modal-backdrop">
      <div
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${ids}-title`}
        aria-describedby={`${ids}-desc`}
        ref={dialogRef}
        onKeyDown={onKeyDown}
      >
        <header className="modal-head">
          <div>
            <h2 id={`${ids}-title`}>결과만 팀에 공유</h2>
            <p id={`${ids}-desc`} className="panel-sub">
              개인 AI 대화 원문은 보내지 않습니다. 확인한 요약과 고른 파일만 팀에 올라갑니다.
            </p>
            {teamName ? (
              <p className="target-team target-team-modal">
                <TeamIcon size={14} />
                <span>
                  발행 대상 팀: <strong>{teamName}</strong>
                </span>
              </p>
            ) : null}
          </div>
          <button type="button" className="btn btn-icon" aria-label="닫기" onClick={onClose} disabled={busy}>
            <CloseIcon />
          </button>
        </header>

        <ol className="steps" aria-label="공유 단계">
          <li aria-current={step === "compose" ? "step" : undefined} data-done={step === "review" || undefined}>
            <span className="step-num num">1</span>무엇을 공유할지 고르기
          </li>
          <li aria-current={step === "review" ? "step" : undefined}>
            <span className="step-num num">2</span>초안 확인하고 발행
          </li>
        </ol>

        {step === "compose" ? (
          <form className="modal-body" onSubmit={generate}>
            <div className="field">
              <label htmlFor={`${ids}-t`}>제목 (선택)</label>
              <input
                id={`${ids}-t`}
                ref={firstFieldRef}
                name="publish-title"
                className="input"
                autoComplete="off"
                placeholder="예: 인증 미들웨어 설계 완료"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor={`${ids}-n`}>팀에 남길 메모 (선택)</label>
              <textarea
                id={`${ids}-n`}
                name="publish-note"
                className="input"
                rows={3}
                placeholder="무엇을 끝냈고 팀이 알아야 할 점은 무엇인지 적어 주세요."
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />
            </div>
            <fieldset className="field">
              <legend>함께 공유할 내 파일</legend>
              {fileOptions.length === 0 ? (
                <p className="muted">개인 폴더에 파일이 없습니다. 파일 없이 요약만 공유할 수 있습니다.</p>
              ) : (
                <ul className="file-picks">
                  {fileOptions.map((f) => (
                    <li key={f.path}>
                      <label className="check">
                        <input
                          type="checkbox"
                          name="attached_files"
                          value={f.path}
                          checked={selectedFiles.includes(f.path)}
                          onChange={(e) =>
                            setSelectedFiles((cur) =>
                              e.target.checked ? [...cur, f.path] : cur.filter((p) => p !== f.path),
                            )
                          }
                        />
                        <FileIcon size={14} />
                        <span className="check-text">{f.path}</span>
                      </label>
                    </li>
                  ))}
                </ul>
              )}
            </fieldset>
            <div className="field field-inline">
              <label htmlFor={`${ids}-p`}>초안을 정리할 AI</label>
              <div className="select-wrap select-sm">
                <select
                  id={`${ids}-p`}
                  name="provider"
                  className="select"
                  value={provider}
                  onChange={(e) => setProvider(e.target.value as ProviderId)}
                >
                  {CHAT_PROVIDERS.map((p) => {
                    const ok = isPersonalProviderSelectable(p, health.data?.providers, bridge.providers);
                    return (
                      <option key={p} value={p} disabled={!ok}>
                        {providerShortLabel(p)}
                        {ok ? (bridgeRouteFor(p) ? " (내 PC)" : "") : " (감지 안 됨)"}
                      </option>
                    );
                  })}
                </select>
                <ChevronIcon className="select-chevron" />
              </div>
              {runLocal ? (
                <span className="tag tag-local">
                  <MonitorIcon size={12} />내 PC 로컬 실행
                </span>
              ) : null}
            </div>
            {runLocal ? (
              <p className="muted">
                선택한 파일과 메모는 내 PC 로컬 브리지에서 요약됩니다. 중앙 서버에는 확인을 마친 요약만 올라갑니다.
              </p>
            ) : null}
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
                {busy ? "초안 만드는 중" : "공유 초안 생성"}
              </button>
            </footer>
          </form>
        ) : draft ? (
          <div className="modal-body">
            {distilledLocally ? (
              <p className="notice notice-local">
                <MonitorIcon size={16} />
                내 PC 로컬 브리지({providerShortLabel(provider)})에서 정리한 초안입니다. 팀에는 아래에서 확인한 요약만
                발행됩니다.
              </p>
            ) : null}
            {draft.privacy_checked ? (
              <p className="notice notice-ok">
                <CheckIcon size={16} />
                개인정보 점검 통과: 개인 AI 대화 원문과 시행착오 기록은 제외되었습니다.
              </p>
            ) : (
              <p className="notice notice-error" role="alert">
                <AlertIcon size={16} />
                개인정보 점검을 통과하지 못해 발행할 수 없습니다. 이전 단계에서 파일이나 메모를 바꿔 다시 생성하세요.
              </p>
            )}

            <div className="field">
              <label htmlFor={`${ids}-ft`}>제목</label>
              <input
                id={`${ids}-ft`}
                data-autofocus
                name="final-title"
                className="input"
                autoComplete="off"
                value={finalTitle}
                onChange={(e) => setFinalTitle(e.target.value)}
                aria-invalid={finalTitle.trim() === ""}
              />
            </div>

            <div className="field">
              <div className="field-row">
                <label htmlFor={`${ids}-s`}>팀원이 읽을 요약</label>
                <button type="button" className="link-btn" onClick={() => setShowPreview((s) => !s)} aria-pressed={showPreview}>
                  {showPreview ? "미리보기 숨기기" : "미리보기 보기"}
                </button>
              </div>
              <div className={showPreview ? "split" : undefined}>
                <textarea
                  id={`${ids}-s`}
                  name="human_summary_markdown"
                  className="input editor-sm"
                  rows={8}
                  value={summary}
                  onChange={(e) => setSummary(e.target.value)}
                />
                {showPreview ? (
                  <div className="preview" aria-label="요약 미리보기">
                    <Markdown source={summary} baseLevel={3} />
                  </div>
                ) : null}
              </div>
            </div>

            <fieldset className="field">
              <legend>핵심 결과</legend>
              <ul className="outcome-edit">
                {outcomes.map((o, i) => (
                  <li key={i}>
                    <label htmlFor={`${ids}-o${i}`} className="visually-hidden">
                      핵심 결과 {i + 1}
                    </label>
                    <input
                      id={`${ids}-o${i}`}
                      name={`key_outcomes_${i}`}
                      className="input"
                      autoComplete="off"
                      value={o}
                      onChange={(e) => setOutcomes((cur) => cur.map((x, j) => (j === i ? e.target.value : x)))}
                    />
                    <button
                      type="button"
                      className="btn btn-icon"
                      aria-label={`핵심 결과 ${i + 1} 삭제`}
                      onClick={() => setOutcomes((cur) => cur.filter((_, j) => j !== i))}
                    >
                      <CloseIcon />
                    </button>
                  </li>
                ))}
              </ul>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setOutcomes((cur) => [...cur, ""])}>
                <PlusIcon />
                결과 추가
              </button>
            </fieldset>

            <div className="field">
              <p className="field-label">함께 공유되는 파일</p>
              {draft.attached_files.length ? (
                <ul className="attachments">
                  {draft.attached_files.map((f) => (
                    <li key={f}>
                      <FileIcon size={14} />
                      <span>{redactInternal(f)}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="muted">첨부 파일 없이 요약만 공유합니다.</p>
              )}
            </div>

            <p className="publish-scope">
              <LockIcon size={14} />
              발행하면 {teamName ? `${teamName} 팀의` : "팀"} 피드와 팀 브리핑에 바로 반영됩니다. 개인 폴더의 나머지 파일과 대화는 그대로 비공개입니다.
            </p>

            {error ? (
              <p className="notice notice-error" role="alert">
                {error}
              </p>
            ) : null}

            <footer className="modal-foot">
              <button type="button" className="btn btn-ghost" onClick={() => setStep("compose")} disabled={busy}>
                이전
              </button>
              <button type="button" className="btn btn-primary" onClick={confirm} disabled={!canConfirm}>
                <ShareIcon />
                {busy ? "발행 중" : "팀에 결과 발행"}
              </button>
            </footer>
          </div>
        ) : null}
      </div>
    </div>
  );
}
