import { AuthModal, LoginGate } from "./components/AuthModal";
import { Skeleton } from "./components/States";
import { TeamManagerModal } from "./components/TeamManagerModal";
import { Toasts } from "./components/Toasts";
import { TopBar } from "./components/TopBar";
import { useApp } from "./state/AppContext";
import { PersonalStudio } from "./views/PersonalStudio";
import { TeamHub } from "./views/TeamHub";

export function App() {
  const { view, userId, teamId, auth, requiresLogin, teamContextReady } = useApp();
  return (
    <div className="app" data-mode={view}>
      <a className="skip-link" href="#main">
        본문으로 건너뛰기
      </a>
      <TopBar />
      {/* Keyed by user and team: switching X-User-Id, logging in or changing X-Team-Id remounts
          every region, so no state from one user's or one team's space can linger in another. */}
      <main
        id="main"
        className="container main"
        key={`${view}:${userId}:${teamId}:${auth.user ? "session" : "demo"}`}
      >
        {auth.status === "loading" ? (
          <Skeleton lines={6} label="로그인 상태를 확인하는 중" />
        ) : !teamContextReady ? (
          <Skeleton lines={6} label="내 팀을 확인하는 중" />
        ) : requiresLogin ? (
          <LoginGate />
        ) : view === "team" ? (
          <TeamHub />
        ) : (
          <PersonalStudio />
        )}
      </main>
      <AuthModal />
      <TeamManagerModal />
      <Toasts />
    </div>
  );
}
