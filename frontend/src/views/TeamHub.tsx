import { useState } from "react";
import { CatchupBriefing } from "../components/CatchupBriefing";
import { ChatPanel } from "../components/ChatPanel";
import { ConflictRadar } from "../components/ConflictRadar";
import { FeedTimeline } from "../components/FeedTimeline";
import { FileWorkspace } from "../components/FileWorkspace";
import { PlusIcon, TeamIcon } from "../components/Icons";
import { useApp } from "../state/AppContext";

/** View 1: 팀 협업 화면 (Team Hub). */
export function TeamHub() {
  const { teamRevision, bumpTeam, needsTeam } = useApp();
  const [openPath, setOpenPath] = useState<string | null>(null);

  if (needsTeam) return <TeamOnboarding />;

  return (
    <div className="view view-team">
      <div className="workbench">
        <div className="workbench-main">
          <CatchupBriefing refreshKey={teamRevision} />
          <ConflictRadar refreshKey={teamRevision} onRecorded={bumpTeam} />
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

/** Signed-in user with zero teams (strict mode default): start one or join by invite. */
function TeamOnboarding() {
  const { openTeamManager, currentUser, userId } = useApp();
  return (
    <div className="view view-team">
      <section className="onboarding" aria-labelledby="onboarding-title">
        <div className="onboarding-mark" aria-hidden="true">
          <TeamIcon size={22} />
        </div>
        <h1 id="onboarding-title">첫 팀을 만들거나 초대 코드로 참여하세요</h1>
        <p>
          {currentUser?.name ?? userId}님은 아직 속한 팀이 없습니다. 팀을 만들면 팀원을 초대할 수 있고, 받은 초대 코드나
          링크가 있다면 바로 참여할 수 있습니다. 개인 작업 화면은 팀 없이도 쓸 수 있습니다.
        </p>
        <div className="onboarding-actions">
          <button type="button" className="btn btn-primary" onClick={() => openTeamManager("create")}>
            <PlusIcon />새 팀 만들기
          </button>
          <button type="button" className="btn btn-quiet" onClick={() => openTeamManager("invite")}>
            초대 코드로 참여
          </button>
        </div>
      </section>
    </div>
  );
}
