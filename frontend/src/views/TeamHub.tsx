import { useState } from "react";
import { CatchupBriefing } from "../components/CatchupBriefing";
import { ChatPanel } from "../components/ChatPanel";
import { FeedTimeline } from "../components/FeedTimeline";
import { FileWorkspace } from "../components/FileWorkspace";
import { useApp } from "../state/AppContext";

/** View 1: 팀 협업 화면 (Team Hub). */
export function TeamHub() {
  const { teamRevision, bumpTeam } = useApp();
  const [openPath, setOpenPath] = useState<string | null>(null);

  return (
    <div className="view view-team">
      <div className="workbench">
        <div className="workbench-main">
          <CatchupBriefing refreshKey={teamRevision} />
          <FeedTimeline refreshKey={teamRevision} />
          <FileWorkspace
            scope="team"
            title="팀 프로젝트 폴더"
            description="팀 모두가 읽고 고칠 수 있는 공용 문서입니다."
            refreshKey={teamRevision}
            onOpenPathChange={setOpenPath}
          />
        </div>
        <div className="workbench-side">
          <ChatPanel scope="team" openPath={openPath} onSent={bumpTeam} />
        </div>
      </div>
    </div>
  );
}
