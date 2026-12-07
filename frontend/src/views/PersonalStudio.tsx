import { useCallback, useId, useState } from "react";
import { CHAT_PROVIDERS, type ProviderId, type Publication } from "../api/types";
import { ChatPanel } from "../components/ChatPanel";
import { ConflictStrip } from "../components/ConflictRadar";
import { LiveContextModal, type LiveTab } from "../components/LiveContextModal";
import { FileWorkspace } from "../components/FileWorkspace";
import { ChevronIcon, LockIcon, ShareIcon, TeamIcon } from "../components/Icons";
import { PublishModal } from "../components/PublishModal";
import { SyncStatus } from "../components/SyncStatus";
import { isPersonalProviderSelectable } from "../lib/providers";
import { useApp } from "../state/AppContext";
import { useResource } from "../state/useResource";

/** View 2: 개인 작업 화면 (Personal Studio). Strictly private to the active X-User-Id. */
export function PersonalStudio() {
  const { api, userId, currentUser, health, bridge, bumpTeam, notify, needsTeam, activeTeamName } = useApp();
  const [openPath, setOpenPath] = useState<string | null>(null);
  const [publishing, setPublishing] = useState(false);
  const [filesRevision, setFilesRevision] = useState(0);

  // Sync status is per (user, active team); with no team there is nothing to sync against.
  const sync = useResource(
    (signal) => (needsTeam ? Promise.resolve(null) : api.getSyncStatus(signal)),
    [api, userId, needsTeam],
  );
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
    notify(`"${pub.title}" 결과를 ${activeTeamName} 팀 피드에 발행했습니다.`);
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
              <TargetTeam />
              {needsTeam ? null : (
                <SyncStatus status={sync.status} data={sync.data} error={sync.error} onRetry={sync.reload} />
              )}
            </div>
            <div className="privacy-actions">
              <span className="tag tag-private">
                <LockIcon size={12} />
                본인 전용 비공개 공간
              </span>
              <button
                type="button"
                className="btn btn-primary"
                disabled={needsTeam}
                title={needsTeam ? "공유할 팀이 없습니다. 먼저 팀을 만들거나 참여하세요." : undefined}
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
          <ConflictStrip />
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
          teamName={activeTeamName}
          onClose={() => setPublishing(false)}
          onPublished={onPublished}
        />
      ) : null}
    </div>
  );
}

/**
 * Which team the sync status and "결과만 팀에 공유" apply to. Switching here changes the
 * team context only; the private folder and chat above stay the same and stay private.
 */
/** §12: pre-edit check and IDE / MCP setup, reachable from the private desk too. */
function GuardrailLauncher() {
  const [tab, setTab] = useState<LiveTab | null>(null);
  return (
    <>
      <button type="button" className="link-btn" onClick={() => setTab("check")}>
        작업 전 사전 점검
      </button>
      <button type="button" className="link-btn" onClick={() => setTab("ide")}>
        VS Code / MCP 연결
      </button>
      {tab ? <LiveContextModal initialTab={tab} onClose={() => setTab(null)} /> : null}
    </>
  );
}

function TargetTeam() {
  const { teams, teamId, setTeamId, activeTeamName, needsTeam, openTeamManager } = useApp();
  const id = useId();
  if (needsTeam) {
    return (
      <p className="target-team target-team-none">
        <TeamIcon size={14} />
        <span>연결된 팀이 없습니다. 결과를 공유하려면 먼저 팀을 만들거나 참여하세요.</span>
        <button type="button" className="link-btn" onClick={() => openTeamManager("create")}>
          팀 만들기 / 참여
        </button>
      </p>
    );
  }
  return (
    <div className="target-team">
      <TeamIcon size={14} />
      <span>
        현재 연결 팀: <strong>{activeTeamName}</strong>
      </span>
      <span className="target-team-note">동기화 상태와 결과 공유가 이 팀에 적용됩니다.</span>
      <GuardrailLauncher />
      {teams.teams.length > 1 ? (
        <div className="select-wrap select-sm">
          <label htmlFor={id} className="visually-hidden">
            결과를 공유할 팀
          </label>
          <select id={id} name="target-team" className="select" value={teamId} onChange={(e) => setTeamId(e.target.value)}>
            {teams.teams.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name || t.id}
              </option>
            ))}
          </select>
          <ChevronIcon className="select-chevron" />
        </div>
      ) : null}
    </div>
  );
}
