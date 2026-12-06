import { useCallback, useState } from "react";
import { CHAT_PROVIDERS, type ProviderId, type Publication } from "../api/types";
import { ChatPanel } from "../components/ChatPanel";
import { FileWorkspace } from "../components/FileWorkspace";
import { LockIcon, ShareIcon } from "../components/Icons";
import { PublishModal } from "../components/PublishModal";
import { SyncStatus } from "../components/SyncStatus";
import { isPersonalProviderSelectable } from "../lib/providers";
import { useApp } from "../state/AppContext";
import { useResource } from "../state/useResource";

/** View 2: 개인 작업 화면 (Personal Studio). Strictly private to the active X-User-Id. */
export function PersonalStudio() {
  const { api, userId, currentUser, health, bridge, bumpTeam, notify } = useApp();
  const [openPath, setOpenPath] = useState<string | null>(null);
  const [publishing, setPublishing] = useState(false);
  const [filesRevision, setFilesRevision] = useState(0);

  const sync = useResource((signal) => api.getSyncStatus(signal), [api, userId]);
  // The publish modal lists the user's own files; fetched on open so it is current.
  const files = useResource((signal) => api.listPersonalFiles(signal), [api, userId, filesRevision]);

  const defaultProvider: ProviderId = (() => {
    const d = currentUser?.default_provider as ProviderId | undefined;
    return d && CHAT_PROVIDERS.includes(d) && isPersonalProviderSelectable(d, health.data?.providers, bridge.providers)
      ? d
      : "mock";
  })();

  const reloadSync = sync.reload;
  const onChatSent = useCallback(() => reloadSync(), [reloadSync]);

  function onPublished(pub: Publication) {
    setPublishing(false);
    bumpTeam();
    sync.reload();
    notify(`"${pub.title}" 결과를 팀 피드에 발행했습니다.`);
  }

  const displayName = currentUser && currentUser.name !== currentUser.id ? `${currentUser.name} (${userId})` : userId;

  return (
    <div className="view view-personal">
      <div className="workbench">
        <div className="workbench-main">
          <section className="privacy-banner" aria-labelledby="privacy-title">
            <div className="privacy-lock" aria-hidden="true">
              <LockIcon size={20} />
            </div>
            <div className="privacy-text">
              <h1 id="privacy-title">{displayName}의 개인 작업 공간</h1>
              <p>이 공간의 파일과 AI 대화는 다른 팀원과 팀 AI에게 절대 공개되지 않습니다.</p>
              <SyncStatus status={sync.status} data={sync.data} error={sync.error} onRetry={sync.reload} />
            </div>
            <div className="privacy-actions">
              <span className="tag tag-private">
                <LockIcon size={12} />
                본인 전용 비공개 공간
              </span>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  setFilesRevision((r) => r + 1);
                  setPublishing(true);
                }}
              >
                <ShareIcon />
                결과만 팀에 공유
              </button>
            </div>
          </section>
          <FileWorkspace
            scope="personal"
            title="내 폴더"
            description="나만 보는 초안과 메모입니다. 공유하기 전까지 팀에 보이지 않습니다."
            onOpenPathChange={setOpenPath}
          />
        </div>
        <div className="workbench-side">
          <ChatPanel scope="personal" openPath={openPath} onSent={onChatSent} />
        </div>
      </div>

      {publishing ? (
        <PublishModal
          files={files.data?.files ?? []}
          defaultProvider={defaultProvider}
          onClose={() => setPublishing(false)}
          onPublished={onPublished}
        />
      ) : null}
    </div>
  );
}
