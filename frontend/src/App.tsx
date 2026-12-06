import { AuthModal, LoginGate } from "./components/AuthModal";
import { Skeleton } from "./components/States";
import { Toasts } from "./components/Toasts";
import { TopBar } from "./components/TopBar";
import { useApp } from "./state/AppContext";
import { PersonalStudio } from "./views/PersonalStudio";
import { TeamHub } from "./views/TeamHub";

export function App() {
  const { view, userId, auth, requiresLogin } = useApp();
  return (
    <div className="app" data-mode={view}>
      <a className="skip-link" href="#main">
        본문으로 건너뛰기
      </a>
      <TopBar />
      {/* Keyed by user: switching X-User-Id or logging in remounts every region, so no state
          from one user's private workspace can linger on screen for another. */}
      <main id="main" className="container main" key={`${view}:${userId}:${auth.user ? "session" : "demo"}`}>
        {auth.status === "loading" ? (
          <Skeleton lines={6} label="로그인 상태를 확인하는 중" />
        ) : requiresLogin ? (
          <LoginGate />
        ) : view === "team" ? (
          <TeamHub />
        ) : (
          <PersonalStudio />
        )}
      </main>
      <AuthModal />
      <Toasts />
    </div>
  );
}
