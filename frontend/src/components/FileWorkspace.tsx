import { useEffect, useId, useMemo, useState, type FormEvent } from "react";
import { errorMessage, readFile, writeFile } from "../api/client";
import type { FileEntry, Scope } from "../api/types";
import { formatBytes, formatDateTime } from "../lib/format";
import { containsInternalRef, isUnsafeWorkspacePath, redactInternal, visibleEntries } from "../lib/privacy";
import { useApp } from "../state/AppContext";
import { useResource } from "../state/useResource";
import { FileIcon, FolderIcon, PlusIcon, RefreshIcon } from "./Icons";
import { Markdown } from "./Markdown";
import { EmptyState, ErrorState, Skeleton } from "./States";

interface FileWorkspaceProps {
  scope: Scope;
  title: string;
  description: string;
  /** Re-fetch trigger for shared state (team revision). */
  refreshKey?: number;
  onOpenPathChange?: (path: string | null) => void;
}

function depthOf(path: string) {
  return path.split("/").length - 1;
}

const NEW_FILE_TEMPLATE = (path: string) => `# ${path.split("/").pop()?.replace(/\.md$/i, "") ?? "새 문서"}\n\n`;

export function FileWorkspace({ scope, title, description, refreshKey = 0, onOpenPathChange }: FileWorkspaceProps) {
  const { api, notify, userId } = useApp();
  const files = useResource((signal) => api.listFiles(scope, signal), [api, scope, refreshKey, userId]);
  const [selected, setSelected] = useState<string | null>(null);
  const [mode, setMode] = useState<"view" | "edit">("view");
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [creating, setCreating] = useState(false);
  const [newPath, setNewPath] = useState("");
  const [newPathError, setNewPathError] = useState<string | null>(null);
  const newPathId = useId();
  const editorId = useId();

  const doc = useResource(
    async (signal) => (selected ? readFile(api, scope, selected, signal) : null),
    [api, scope, selected, userId],
  );

  const entries = useMemo(
    () => visibleEntries(files.data?.files ?? []).slice().sort((a, b) => a.path.localeCompare(b.path)),
    [files.data],
  );

  const original = doc.data?.content ?? "";
  const locked = containsInternalRef(original);
  const dirty = mode === "edit" && draft !== original;

  useEffect(() => {
    if (doc.status === "ready") setDraft(doc.data?.content ?? "");
  }, [doc.status, doc.data]);

  useEffect(() => {
    onOpenPathChange?.(selected);
  }, [selected, onOpenPathChange]);

  function open(entry: FileEntry) {
    if (entry.is_dir || entry.path === selected) return;
    if (dirty && !window.confirm("저장하지 않은 변경 사항이 있습니다. 다른 파일을 열까요?")) return;
    setSelected(entry.path);
    setMode("view");
  }

  async function save() {
    if (!selected || locked) return;
    setSaving(true);
    try {
      const res = await writeFile(api, scope, { path: selected, content: draft });
      doc.setData(() => ({ path: res.path, content: draft, updated_at: res.updated_at }));
      files.reload();
      setMode("view");
      notify(`${res.path} 저장됨`);
    } catch (err) {
      notify(errorMessage(err), "error");
    } finally {
      setSaving(false);
    }
  }

  async function create(e: FormEvent) {
    e.preventDefault();
    let path = newPath.trim().replace(/\\/g, "/");
    if (path && !/\.[a-z0-9]+$/i.test(path)) path = `${path}.md`;
    if (isUnsafeWorkspacePath(path)) {
      setNewPathError("작업 폴더 안의 상대 경로만 쓸 수 있습니다 (예: notes/meeting.md).");
      return;
    }
    if (entries.some((f) => f.path === path)) {
      setNewPathError("같은 이름의 파일이 이미 있습니다.");
      return;
    }
    setSaving(true);
    try {
      const content = NEW_FILE_TEMPLATE(path);
      const res = await writeFile(api, scope, { path, content });
      setCreating(false);
      setNewPath("");
      setNewPathError(null);
      files.reload();
      setSelected(res.path);
      setMode("edit");
      notify(`${res.path} 생성됨`);
    } catch (err) {
      setNewPathError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  const isMarkdown = !!selected && /\.(md|markdown|txt)$/i.test(selected);

  return (
    <section className="panel files" aria-labelledby={`${editorId}-title`}>
      <header className="panel-head">
        <div>
          <h2 id={`${editorId}-title`}>{title}</h2>
          <p className="panel-sub">{description}</p>
        </div>
        <div className="panel-actions">
          <button type="button" className="btn btn-icon" aria-label="파일 목록 새로고침" onClick={files.reload}>
            <RefreshIcon />
          </button>
          <button
            type="button"
            className="btn btn-quiet btn-sm"
            aria-expanded={creating}
            onClick={() => {
              setCreating((c) => !c);
              setNewPathError(null);
            }}
          >
            <PlusIcon />
            새 문서
          </button>
        </div>
      </header>

      {creating ? (
        <form className="new-file" onSubmit={create} noValidate>
          <label htmlFor={newPathId}>새 문서 경로</label>
          <div className="inline-field">
            <input
              id={newPathId}
              name="new-file-path"
              className="input"
              autoComplete="off"
              spellCheck={false}
              placeholder={scope === "team" ? "notes/meeting.md" : "ideas/draft.md"}
              value={newPath}
              onChange={(e) => {
                setNewPath(e.target.value);
                setNewPathError(null);
              }}
              aria-invalid={!!newPathError}
              aria-describedby={`${newPathId}-help`}
              autoFocus
            />
            <button type="submit" className="btn btn-quiet btn-sm" disabled={saving || !newPath.trim()}>
              만들기
            </button>
          </div>
          <p id={`${newPathId}-help`} className={newPathError ? "field-help field-error" : "field-help"}>
            {newPathError ?? "확장자를 생략하면 .md 문서로 만듭니다."}
          </p>
        </form>
      ) : null}

      <div className="files-body">
        <div className="file-list" aria-label={`${title} 파일 목록`}>
          {files.status === "loading" && !files.data ? (
            <Skeleton lines={5} label="파일 목록을 불러오는 중" />
          ) : files.status === "error" && !files.data ? (
            <ErrorState message={files.error} onRetry={files.reload} />
          ) : entries.length === 0 ? (
            <EmptyState
              title="아직 파일이 없습니다"
              action={
                <button type="button" className="btn btn-quiet btn-sm" onClick={() => setCreating(true)}>
                  <PlusIcon />첫 문서 만들기
                </button>
              }
            >
              {scope === "team" ? "회의록, 결정 사항, 스펙을 팀과 함께 기록하세요." : "아이디어와 초안을 자유롭게 적으세요. 나만 볼 수 있습니다."}
            </EmptyState>
          ) : (
            <ul className="tree">
              {entries.map((f) => (
                <li key={f.path} style={{ paddingInlineStart: `${depthOf(f.path) * 14}px` }}>
                  {f.is_dir ? (
                    <span className="tree-dir">
                      <FolderIcon />
                      {f.name}
                    </span>
                  ) : (
                    <button
                      type="button"
                      className="tree-file"
                      aria-current={f.path === selected ? "true" : undefined}
                      onClick={() => open(f)}
                      title={f.path}
                    >
                      <FileIcon />
                      <span className="tree-name">{f.name}</span>
                      <span className="tree-size num">{formatBytes(f.size)}</span>
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="doc">
          {!selected ? (
            <EmptyState title="왼쪽에서 문서를 고르세요">열람하고, 바로 편집해 저장할 수 있습니다.</EmptyState>
          ) : doc.status === "loading" && !doc.data ? (
            <Skeleton lines={7} label="문서를 불러오는 중" />
          ) : doc.status === "error" ? (
            <ErrorState message={doc.error} onRetry={doc.reload} />
          ) : doc.data ? (
            <>
              <div className="doc-head">
                <div className="doc-title">
                  <p className="doc-path">{doc.data.path}</p>
                  <p className="doc-meta">마지막 수정 {formatDateTime(doc.data.updated_at)}</p>
                </div>
                <div className="doc-actions">
                  {mode === "view" ? (
                    <button
                      type="button"
                      className="btn btn-quiet btn-sm"
                      onClick={() => setMode("edit")}
                      disabled={locked}
                      title={locked ? "비공개 AI 기록 참조가 있어 웹에서 편집할 수 없습니다" : undefined}
                    >
                      편집
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => {
                          setDraft(original);
                          setMode("view");
                        }}
                        disabled={saving}
                      >
                        취소
                      </button>
                      <button type="button" className="btn btn-primary btn-sm" onClick={save} disabled={saving || !dirty}>
                        {saving ? "저장 중" : "저장"}
                      </button>
                    </>
                  )}
                </div>
              </div>
              {locked ? (
                <p className="notice notice-warn">
                  이 문서에는 비공개 AI 기록 참조가 있어 해당 부분을 가리고 읽기 전용으로 표시합니다.
                </p>
              ) : null}
              {mode === "edit" ? (
                <>
                  <label htmlFor={editorId} className="visually-hidden">
                    {doc.data.path} 편집
                  </label>
                  <textarea
                    id={editorId}
                    name="document-content"
                    className="editor"
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    spellCheck={false}
                    onKeyDown={(e) => {
                      if ((e.ctrlKey || e.metaKey) && e.key === "s") {
                        e.preventDefault();
                        if (dirty) void save();
                      }
                    }}
                  />
                  <p className="field-help">Ctrl+S로 저장</p>
                </>
              ) : isMarkdown ? (
                <Markdown source={doc.data.content} baseLevel={2} className="doc-view" />
              ) : (
                <pre className="doc-raw">{redactInternal(doc.data.content)}</pre>
              )}
            </>
          ) : null}
        </div>
      </div>
    </section>
  );
}
