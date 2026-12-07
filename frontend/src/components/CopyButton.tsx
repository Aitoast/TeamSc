import { useApp } from "../state/AppContext";
import { CopyIcon } from "./Icons";

/** Icon button that copies `text`; `label` is its accessible name, `what` names it in the toast. */
export function CopyButton({ text, label, what }: { text: string; label: string; what: string }) {
  const { notify } = useApp();
  return (
    <button
      type="button"
      className="btn btn-icon"
      aria-label={label}
      title={label}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          notify(`${what}을(를) 복사했습니다.`, "info");
        } catch {
          notify("복사하지 못했습니다. 직접 선택해 복사하세요.", "error");
        }
      }}
    >
      <CopyIcon />
    </button>
  );
}
