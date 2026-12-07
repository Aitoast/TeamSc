import { useId, useState, type FormEvent } from "react";
import { errorMessage } from "../api/client";
import { CHAT_PROVIDERS, type ProviderId, type TeamCommitResponse } from "../api/types";
import { isProviderSelectable, providerShortLabel } from "../lib/providers";
import { COMMIT_SHA_PATTERN, SYNC_PUSH_COMMAND, countSkippedFiles, parseList } from "../lib/radar";
import { useApp } from "../state/AppContext";
import { ChevronIcon, CloseIcon } from "./Icons";
import { CopyButton } from "./CopyButton";
import { ModalShell } from "./ModalShell";

/** '커밋 핵심 정보 등록' (contract §11 POST /api/team/commits): metadata only, never diffs or logs. */
export function CommitModal({ onClose, onRecorded }: { onClose: () => void; onRecorded: (res: TeamCommitResponse) => void }) {
  const { api, health, activeTeamName } = useApp();
  const ids = useId();
  const [sha, setSha] = useState("");
  const [branch, setBranch] = useState("");
  const [message, setMessage] = useState("");
  const [files, setFiles] = useState("");
  const [interfaces, setInterfaces] = useState("");
  const [summary, setSummary] = useState("");
  const [provider, setProvider] = useState<ProviderId>("mock");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [touched, setTouched] = useState(false);

  const shaOk = COMMIT_SHA_PATTERN.test(sha.trim());
  const fileList = parseList(files, "files");
  const skippedFiles = countSkippedFiles(files);
  const interfaceList = parseList(interfaces, "lines");
  const valid = shaOk && branch.trim() !== "" && message.trim() !== "";

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setTouched(true);
    if (!valid) {
      setError("커밋 SHA(16진수 7~64자), 브랜치, 커밋 메시지는 꼭 필요합니다.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await api.recordTeamCommit({
        commit_sha: sha.trim(),
        branch: branch.trim(),
        message: message.trim(),
        touched_files: fileList,
        interface_changes: interfaceList,
        summary: summary.trim(),
        provider,
      });
      onRecorded(res);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <ModalShell labelledBy={`${ids}-title`} describedBy={`${ids}-desc`} onClose={onClose} busy={busy}>
      <header className="modal-head">
        <div>
          <h2 id={`${ids}-title`}>커밋 핵심 정보 등록</h2>
          <p id={`${ids}-desc`} className="panel-sub">
            {activeTeamName} 팀의 충돌 레이더와 브리핑에 반영됩니다. 코드 내용이나 개인 로그는 보내지 않고, 아래 요약 정보만
            기록합니다.
          </p>
        </div>
        <button type="button" className="btn btn-icon" aria-label="닫기" onClick={onClose} disabled={busy}>
          <CloseIcon />
        </button>
      </header>

      <form className="modal-body" onSubmit={onSubmit} noValidate>
        <div className="form-grid">
          <div className="field">
            <label htmlFor={`${ids}-sha`}>커밋 SHA</label>
            <input
              id={`${ids}-sha`}
              data-autofocus
              name="commit_sha"
              className="input input-code"
              autoComplete="off"
              spellCheck={false}
              placeholder="1b34f93"
              value={sha}
              onChange={(e) => setSha(e.target.value)}
              aria-invalid={touched && !shaOk ? true : undefined}
            />
          </div>
          <div className="field">
            <label htmlFor={`${ids}-branch`}>브랜치</label>
            <input
              id={`${ids}-branch`}
              name="branch"
              className="input input-code"
              autoComplete="off"
              spellCheck={false}
              placeholder="feat/auth-refactor"
              value={branch}
              onChange={(e) => setBranch(e.target.value)}
              aria-invalid={touched && !branch.trim() ? true : undefined}
            />
          </div>
        </div>
        <div className="field">
          <label htmlFor={`${ids}-msg`}>커밋 메시지</label>
          <input
            id={`${ids}-msg`}
            name="message"
            className="input"
            autoComplete="off"
            placeholder="feat: add session cookie rotation"
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            aria-invalid={touched && !message.trim() ? true : undefined}
          />
        </div>
        <div className="field">
          <label htmlFor={`${ids}-files`}>수정한 파일</label>
          <textarea
            id={`${ids}-files`}
            name="touched_files"
            className="input editor-sm"
            rows={3}
            placeholder={"backend/app/auth.py\nbackend/app/schemas.py"}
            value={files}
            onChange={(e) => setFiles(e.target.value)}
            aria-describedby={`${ids}-fileshelp`}
          />
          <p id={`${ids}-fileshelp`} className="field-help">
            저장소 기준 상대 경로를 쉼표나 줄바꿈으로 구분합니다. <span className="num">{fileList.length}</span>개 인식됨
            {skippedFiles > 0 ? (
              <>
                , 저장소 밖 경로 <span className="num">{skippedFiles}</span>개 제외
              </>
            ) : null}
          </p>
        </div>
        <div className="field">
          <label htmlFor={`${ids}-if`}>인터페이스 변경 (선택)</label>
          <textarea
            id={`${ids}-if`}
            name="interface_changes"
            className="input editor-sm"
            rows={2}
            placeholder="POST /api/auth/login returns auth_mode"
            value={interfaces}
            onChange={(e) => setInterfaces(e.target.value)}
            aria-describedby={`${ids}-ifhelp`}
          />
          <p id={`${ids}-ifhelp`} className="field-help">
            API, 스키마, 함수 시그니처처럼 다른 팀원 코드에 영향을 주는 변경을 한 줄에 하나씩 적습니다.
          </p>
        </div>
        <div className="field">
          <label htmlFor={`${ids}-sum`}>요약 (선택)</label>
          <textarea
            id={`${ids}-sum`}
            name="summary"
            className="input"
            rows={2}
            placeholder="세션 쿠키 갱신 로직과 인증 스키마를 업데이트했습니다."
            value={summary}
            onChange={(e) => setSummary(e.target.value)}
          />
        </div>
        <div className="field field-inline">
          <label htmlFor={`${ids}-prov`}>정리할 AI</label>
          <div className="select-wrap select-sm">
            <select
              id={`${ids}-prov`}
              name="provider"
              className="select"
              value={provider}
              onChange={(e) => setProvider(e.target.value as ProviderId)}
            >
              {CHAT_PROVIDERS.map((p) => {
                const ok = isProviderSelectable(p, health.data?.providers);
                return (
                  <option key={p} value={p} disabled={!ok}>
                    {providerShortLabel(p)}
                    {ok ? "" : " (감지 안 됨)"}
                  </option>
                );
              })}
            </select>
            <ChevronIcon className="select-chevron" />
          </div>
        </div>

        <div className="cli-hint">
          <p className="muted">Git 훅이나 터미널에서 바로 기록하려면:</p>
          <div className="cli-line">
            <code className="cli-command">{SYNC_PUSH_COMMAND}</code>
            <CopyButton text={SYNC_PUSH_COMMAND} label="커밋 기록 명령 복사" what="명령" />
          </div>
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
            {busy ? "기록 중" : "커밋 기록"}
          </button>
        </footer>
      </form>
    </ModalShell>
  );
}
