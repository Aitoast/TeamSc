import { useApp } from "../state/AppContext";
import { AlertIcon, CheckIcon, CloseIcon } from "./Icons";

export function Toasts() {
  const { toasts, dismissToast } = useApp();
  return (
    <div className="toasts" aria-live="polite" aria-relevant="additions">
      {toasts.map((t) => (
        <div key={t.id} className={`toast toast-${t.tone}`} role={t.tone === "error" ? "alert" : "status"}>
          {t.tone === "error" ? <AlertIcon size={16} /> : <CheckIcon size={16} />}
          <span>{t.text}</span>
          <button type="button" className="btn btn-icon btn-icon-sm" aria-label="알림 닫기" onClick={() => dismissToast(t.id)}>
            <CloseIcon size={14} />
          </button>
        </div>
      ))}
    </div>
  );
}
