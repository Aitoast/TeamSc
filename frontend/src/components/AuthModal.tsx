import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { errorMessage } from "../api/client";
import { CHAT_PROVIDERS, USER_ID_PATTERN, type ProviderId } from "../api/types";
import { providerShortLabel } from "../lib/providers";
import { useApp } from "../state/AppContext";
import { ChevronIcon, CloseIcon } from "./Icons";

const MIN_PASSWORD = 8;

/** Login / register dialog for contract §6 session auth. */
export function AuthModal() {
  const { authDialog, openAuth, closeAuth, login, register, auth, notify } = useApp();
  const ids = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const firstRef = useRef<HTMLInputElement>(null);
  const isRegister = authDialog === "register";

  const [userIdInput, setUserIdInput] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [role, setRole] = useState("");
  const [defaultProvider, setDefaultProvider] = useState<ProviderId>("claude_cli");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!authDialog) return;
    const previouslyFocused = document.activeElement as HTMLElement | null;
    firstRef.current?.focus();
    return () => previouslyFocused?.focus?.();
  }, [authDialog]);

  useEffect(() => setError(null), [authDialog]);

  if (!authDialog) return null;

  const idValue = userIdInput.trim();
  const idInvalid = idValue !== "" && !USER_ID_PATTERN.test(idValue);

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key === "Escape" && !busy) {
      e.stopPropagation();
      closeAuth();
      return;
    }
    if (e.key !== "Tab" || !dialogRef.current) return;
    const focusable = Array.from(
      dialogRef.current.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), select:not([disabled]), a[href]',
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

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!USER_ID_PATTERN.test(idValue)) {
      setError("아이디는 영문 소문자, 숫자, -, _ 로 32자 이내여야 합니다.");
      return;
    }
    if (isRegister && password.length < MIN_PASSWORD) {
      setError(`비밀번호는 ${MIN_PASSWORD}자 이상이어야 합니다.`);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const user = isRegister
        ? await register({
            user_id: idValue,
            name: name.trim() || idValue,
            role: role.trim(),
            password,
            default_provider: defaultProvider,
          })
        : await login({ user_id: idValue, password });
      setPassword("");
      closeAuth();
      notify(isRegister ? `${user.name} 계정을 만들고 로그인했습니다.` : `${user.name}(으)로 로그인했습니다.`);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const title = isRegister ? "회원가입" : "로그인";

  return (
    <div className="modal-backdrop">
      <div
        className="modal modal-narrow"
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${ids}-title`}
        aria-describedby={`${ids}-desc`}
        ref={dialogRef}
        onKeyDown={onKeyDown}
      >
        <header className="modal-head">
          <div>
            <h2 id={`${ids}-title`}>{title}</h2>
            <p id={`${ids}-desc`} className="panel-sub">
              {isRegister
                ? "내 계정과 개인 작업 공간을 만듭니다. 세션은 이 브라우저의 보안 쿠키로만 유지됩니다."
                : "로그인하면 내 계정의 개인 공간과 AI 연결이 열립니다."}
            </p>
          </div>
          <button type="button" className="btn btn-icon" aria-label="닫기" onClick={closeAuth} disabled={busy}>
            <CloseIcon />
          </button>
        </header>

        <form className="modal-body" onSubmit={onSubmit} noValidate>
          <div className="field">
            <label htmlFor={`${ids}-id`}>아이디</label>
            <input
              id={`${ids}-id`}
              ref={firstRef}
              name="user_id"
              className="input"
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              value={userIdInput}
              onChange={(e) => setUserIdInput(e.target.value)}
              aria-invalid={idInvalid || undefined}
              aria-describedby={`${ids}-idhelp`}
            />
            <p id={`${ids}-idhelp`} className={`field-help${idInvalid ? " field-error" : ""}`}>
              영문 소문자, 숫자, -, _ (32자 이내)
            </p>
          </div>

          {isRegister ? (
            <>
              <div className="field">
                <label htmlFor={`${ids}-name`}>이름</label>
                <input
                  id={`${ids}-name`}
                  name="name"
                  className="input"
                  autoComplete="name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor={`${ids}-role`}>역할 (선택)</label>
                <input
                  id={`${ids}-role`}
                  name="role"
                  className="input"
                  autoComplete="organization-title"
                  placeholder="예: Backend"
                  value={role}
                  onChange={(e) => setRole(e.target.value)}
                />
              </div>
            </>
          ) : null}

          <div className="field">
            <label htmlFor={`${ids}-pw`}>비밀번호</label>
            <input
              id={`${ids}-pw`}
              name="password"
              type="password"
              className="input"
              autoComplete={isRegister ? "new-password" : "current-password"}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
            {isRegister ? <p className="field-help">{MIN_PASSWORD}자 이상</p> : null}
          </div>

          {isRegister ? (
            <div className="field field-inline">
              <label htmlFor={`${ids}-prov`}>기본 개인 AI</label>
              <div className="select-wrap select-sm">
                <select
                  id={`${ids}-prov`}
                  name="default_provider"
                  className="select"
                  value={defaultProvider}
                  onChange={(e) => setDefaultProvider(e.target.value as ProviderId)}
                >
                  {CHAT_PROVIDERS.map((p) => (
                    <option key={p} value={p}>
                      {providerShortLabel(p)}
                    </option>
                  ))}
                </select>
                <ChevronIcon className="select-chevron" />
              </div>
            </div>
          ) : auth.mode === "hybrid" ? (
            <p className="muted">데모 계정 jsh, alice, bob은 비밀번호 demo1234로 로그인할 수 있습니다.</p>
          ) : null}

          {error ? (
            <p className="notice notice-error" role="alert">
              {error}
            </p>
          ) : null}

          <footer className="modal-foot modal-foot-split">
            <button
              type="button"
              className="link-btn"
              onClick={() => openAuth(isRegister ? "login" : "register")}
              disabled={busy}
            >
              {isRegister ? "이미 계정이 있어요" : "새 계정 만들기"}
            </button>
            <div className="modal-foot-actions">
              <button type="button" className="btn btn-ghost" onClick={closeAuth} disabled={busy}>
                취소
              </button>
              <button type="submit" className="btn btn-primary" disabled={busy || !idValue || !password}>
                {busy ? `${title} 중` : title}
              </button>
            </div>
          </footer>
        </form>
      </div>
    </div>
  );
}

/** Strict mode with no session: the workspaces stay closed until the user logs in. */
export function LoginGate() {
  const { openAuth } = useApp();
  return (
    <section className="login-gate" aria-labelledby="login-gate-title">
      <h1 id="login-gate-title">로그인이 필요합니다</h1>
      <p>이 서버는 로그인한 사용자만 팀 공간과 개인 공간을 열 수 있도록 설정되어 있습니다.</p>
      <div className="login-gate-actions">
        <button type="button" className="btn btn-primary" onClick={() => openAuth("login")}>
          로그인
        </button>
        <button type="button" className="btn btn-quiet" onClick={() => openAuth("register")}>
          회원가입
        </button>
      </div>
    </section>
  );
}
