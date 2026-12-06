# TeamSync AI (`TeamSc`)

> **개인·팀 완전 분리형 멀티 AI 협업 워크스페이스**  
> 팀원마다 서로 다른 AI 도구(**Claude Code**, **OpenAI Codex**, **Google Gemini / Antigravity CLI**)를 사용하더라도, 개인 작업은 철저히 비공개로 보호하면서 **승인된 결과만 팀 AI 컨텍스트로 통합**해 협업할 수 있는 웹 애플리케이션입니다.

---

## 핵심 문제 해결

1. **지각/중간 합류 시 30초 상황 파악 (Instant Catch-Up)**
   - 회의나 프로젝트에 늦게 합류해도 **Team Hub** 상단 브리핑에서 현재까지의 결정 사항, 멤버별 공유 결과, 열린 작업을 즉시 파악할 수 있습니다.
2. **프라이버시와 팀 동기화의 동시 달성 (Personal vs. Team Isolation)**
   - 개인 작업 폴더(`workspace/users/<id>/`)와 개인 AI 대화는 타 사용자·타 개인 AI·팀 AI 모두에게 완전히 차단됩니다.
   - 개인 AI는 팀의 최신 공유 결과를 **읽기 전용(Read-Only)**으로 참조할 수 있으며, 개인 작업은 사용자가 **[결과만 팀에 공유 (Publish)]** 2단계 미리보기·승인을 거친 요약만 단방향으로 팀에 반영됩니다.
3. **사람용 기록과 AI 전용 기록의 이중 분리**
   - 사람이 웹 UI에서 읽는 문서(`workspace/`)와 AI 간 문맥 동기화를 위한 날짜·버전별 불변 스냅샷(`.ai_internal/YYYY-MM-DD/v{N}/`)을 물리적으로 분리합니다.
   - AI 전용 저장소 경로와 내부 델타는 어떤 API 응답·에러 메시지·UI 화면에도 노출되지 않습니다.
4. **구독제 CLI 기반 1+2 하이브리드 연결 (API 키 강제 없음)**
   - **Mode 1 — 내 PC 로컬 브리지 (권장)**: 각 팀원이 자기 PC의 로컬 브리지(`127.0.0.1:8765`)를 켜고 페어링 코드를 입력하면, **본인 PC에 로그인된 Claude / Codex / Gemini(AGY) 구독 CLI**를 직접 호출합니다. 개인 프롬프트와 구독 세션이 중앙 서버로 전송되지 않습니다.
   - **Mode 2 — 서버 격리 프로필 OAuth**: 브리지를 켤 수 없는 외부 PC에서는 웹 UI의 **AI 연결** 패널에서 본인 전용 서버 격리 폴더(`user_<id>/`)에 개별 OAuth/Device Code 로그인을 연결하고, 언제든 토큰을 완전 삭제(연결 해제)할 수 있습니다.

---

## 시스템 아키텍처

```mermaid
flowchart LR
    U["팀원 브라우저\n(React + Vite 웹 UI)"]

    subgraph LOCAL["Mode 1: 내 PC 로컬 브리지 (권장)"]
        LB["Local PC CLI Bridge\n(127.0.0.1:8765\nOrigin + 페어링 코드 검증)"]
        LCLI["본인 PC 로그인 구독 CLI\nclaude / codex / gemini / agy"]
    end

    subgraph SERVER["중앙 TeamSync 서버 (FastAPI)"]
        AUTH["인증 & 격리 가드\n(HttpOnly 세션 / hybrid·strict)"]
        TEAM["Team Hub\nworkspace/team/ + 팀 AI"]
        MEM["AI 전용 버전 스냅샷\n.ai_internal/YYYY-MM-DD/vN/\n(사람 UI 비노출)"]
        SPROF["Mode 2: 서버 격리 프로필\n.teamsync_profiles/user_<id>/\n(브리지 미사용 시 폴백)"]
    end

    U -- "팀 브리핑·피드·Publish 승인 결과만" --> AUTH
    AUTH --> TEAM
    TEAM --> MEM
    U -- "1순위: 내 PC 직접 실행\n(비공개 대화·토큰 중앙 서버 미전송)" --> LB --> LCLI
    U -- "2순위: 브라우저 전용 접속 시\n(개별 OAuth/Device Code 연결)" --> AUTH --> SPROF
```

---

## 주요 화면 및 기능

### 1. Team Hub (팀 협업 화면)
- **지각자 30초 Catch-Up 브리핑**: 최신 팀 결정 사항, 진행 중 작업, 최근 멤버 공유 결과 요약
- **팀 공용 폴더 탐색기 & 편집기**: `workspace/team/` 내 문서 생성·수정 (경로 탈출 및 비공개 경로 `403` 차단)
- **팀 AI 채팅**: 팀 문서와 공유된 결과만 참고해 답변하며, 매 턴 팀 AI 스냅샷 버전을 갱신
- **멤버 공유 결과 타임라인**: 각 팀원이 서로 다른 AI(Claude/Codex/Gemini/Mock)로 작업해 승인 발행한 결과 피드

### 2. Personal Studio (개인 작업 화면)
- **본인 전용 비공개 폴더 & AI 채팅**: 타인·팀 AI 완전 격리, `팀 최신 공유 결과 참고` 토글 지원
- **팀 신규 업데이트 동기화 배지**: 마지막 개인 동기화 이후 팀에 새로 공유된 결과 건수 표시
- **결과만 팀에 공유 (2단계 Publish 게이트)**:
  1. 개인 시행착오 로그를 제거한 공유 초안 생성(로컬 브리지 연결 시 내 PC에서 요약)
  2. 사람이 제목·요약·핵심 성과·첨부 파일을 검토/수정 후 최종 승인 → 팀 피드 게시 + 팀 AI 다음 버전 갱신

### 3. 상단 바 (인증 · 하이브리드 AI 연결)
- **로그인 / 회원가입 / 로그아웃**: `scrypt` 비밀번호 해시 + `HttpOnly` 세션 쿠키(`teamsync_session`), `hybrid` 모드에서는 빠른 데모용 사용자 전환도 지원
- **AI 연결 패널**:
  - **내 PC 로컬 브리지**: `127.0.0.1:8765` 자동 감지, 페어링 코드 입력/해제, 로컬 CLI 상태 표시
  - **서버 격리 프로필**: `Codex` Device Code / `Claude` OAuth URL 연결 및 프로필 완전 삭제
  - **서버 프로바이더 상태**: `mock`, `claude_cli`, `codex_cli`, `gemini_cli`, `herdr_bridge` 실시간 상태 확인

---

## 기술 스택

| 영역 | 기술 |
| --- | --- |
| **Backend** | Python 3.11+, FastAPI, Pydantic v2, Uvicorn, SQLite(인증 세션), 파일시스템 원자적 JSON/JSONL 저장소 |
| **Native CLI Launcher** | Windows C# (.NET Framework `csc.exe`, Win32 Job Object 프로세스 트리 종료, npm `.cmd` shim 직접 Node 실행) |
| **Local PC Bridge** | FastAPI 루프백 데몬(`127.0.0.1:8765`, CORS Origin 화이트리스트 + `TSB-XXXX-XXXX` 페어링 코드) |
| **Frontend** | React 19, TypeScript, Vite 8 |

---

## 빠른 시작 (Quick Start)

### 사전 준비
- **Python 3.11+**
- **Node.js 20+**
- *(선택 — 실제 구독 AI 연동 시)* 로컬 터미널에 로그인된 `claude`, `codex`, `gemini` 또는 `agy` CLI 중 1개 이상 (`mock` 모드는 별도 CLI 없이 즉시 동작)

### 1. 저장소 클론 및 의존성 설치

```powershell
git clone https://github.com/Aitoast/TeamSc.git
cd TeamSc

# 백엔드 의존성 설치
pip install -r backend/requirements.txt

# 프론트엔드 의존성 설치
npm --prefix frontend install
```

### 2. (선택) Windows 네이티브 CLI 런처 빌드
로컬 구독 CLI(`claude`, `codex`, `gemini`/`agy`)를 실제로 호출하려면 격리 런처를 한 번 빌드합니다. (Windows 내장 `csc.exe` 사용, 추가 설치 불필요)

```powershell
powershell -ExecutionPolicy Bypass -File backend\launcher\build_launcher.ps1
# 결과물: backend\launcher\teamsync_cli_launcher.exe
```

### 3. 중앙 백엔드 & 프론트엔드 실행

**터미널 1 — 백엔드 (`http://127.0.0.1:8000`)**
```powershell
# (선택) 로컬 구독 CLI 활성화 시 런처 절대 경로 지정
$env:TEAMSYNC_CLI_LAUNCHER = "$PWD\backend\launcher\teamsync_cli_launcher.exe"

uvicorn backend.app.main:app --host 127.0.0.1 --port 8000
```

**터미널 2 — 프론트엔드 (`http://127.0.0.1:5173`)**
```powershell
npm --prefix frontend run dev
```

브라우저에서 **`http://127.0.0.1:5173`** 에 접속합니다.  
*(기본 `hybrid` 모드 데모 계정: `jsh`, `alice`, `bob` / 데모 비밀번호: `demo1234`, 또는 상단 **로그인 → 회원가입**으로 새 계정 생성 가능)*

---

## 멀티유저 구독제 CLI 사용법 (1+2 하이브리드)

중앙 서버를 팀 공용으로 띄웠을 때, 각 팀원이 **자기 구독 계정**을 연결하는 방법은 두 가지입니다.

### 방법 1: 내 PC 로컬 브리지 연결 (권장)
팀원 각자의 PC에서 아래 명령을 실행합니다.

```powershell
$env:TEAMSYNC_CLI_LAUNCHER = "$PWD\backend\launcher\teamsync_cli_launcher.exe"
# 원격 배포 서버 주소가 있다면 허용 Origin에 추가
# $env:TEAMSYNC_BRIDGE_ALLOWED_ORIGINS = "https://your-teamsync-domain.example"

powershell -ExecutionPolicy Bypass -File backend\bridge\start_local_bridge.ps1
```

1. 터미널에 출력되는 페어링 코드(예: `TeamSync bridge pairing code: TSB-XXXX-XXXX`)를 복사합니다.
2. 브라우저 상단 **AI 연결 → 내 PC 로컬 브리지**에 코드를 입력하고 연결합니다.
3. 이후 **Personal Studio**의 AI 채팅과 공유 초안 요약이 중앙 서버를 거치지 않고 **본인 PC의 구독 CLI로 직접 실행**됩니다.

### 방법 2: 서버 격리 프로필 OAuth 연결 (브리지 없는 외부 PC)
1. 상단 **로그인**으로 본인 계정에 로그인합니다. (실제 운영 배포 시 `TEAMSYNC_AUTH_MODE=strict` 권장)
2. 상단 **AI 연결 → 서버 격리 프로필**에서 원하는 CLI의 **연결하기**를 클릭합니다.
3. 표시되는 OAuth URL / Device Code로 본인 구독 계정 로그인을 완료합니다.
4. 사용이 끝나면 **연결 해제** 버튼으로 서버의 본인 프로필 폴더를 즉시 삭제할 수 있습니다.

---

## 주요 환경변수

| 환경변수 | 기본값 | 설명 |
| --- | --- | --- |
| `TEAMSYNC_AUTH_MODE` | `hybrid` | `hybrid`(세션 쿠키/Bearer 우선 + 데모 `X-User-Id` 허용) / `strict`(로그인 세션 필수, 배포 권장) |
| `TEAMSYNC_CLI_LAUNCHER` | *(미설정)* | 네이티브 CLI 격리 런처 절대 경로 (예: `...\teamsync_cli_launcher.exe`) |
| `TEAMSYNC_CLI_PROFILES_DIR` | `<root>/.teamsync_profiles` | 서버 측 유저별 격리 CLI 프로필 루트 디렉터리 |
| `TEAMSYNC_GEMINI_BINARY` | *(자동)* | `agy` 또는 `gemini` 우선 바이너리 지정 (`GOOGLE_CLOUD_PROJECT` 미설정 시 `agy` 자동 우선) |
| `TEAMSYNC_CORS_ORIGINS` | `127.0.0.1:5173, localhost:5173` | 중앙 서버 추가 허용 CORS Origin (쉼표 구분) |
| `TEAMSYNC_BRIDGE_TOKEN` | *(실행 시 랜덤 생성)* | 로컬 PC 브리지 고정 페어링 코드 지정 |
| `TEAMSYNC_BRIDGE_ALLOWED_ORIGINS` | `127.0.0.1:5173, localhost:5173` | 로컬 PC 브리지 접속을 허용할 웹 앱 Origin 목록 |
| `TEAMSYNC_HERDR_PANES` | *(미설정)* | `HERDR_ENV=1` 환경에서 스코프별 전용 Herdr 패널 JSON 매핑 |

---

## 디렉터리 구조

```text
TeamSc/
├── README.md
├── backend/
│   ├── requirements.txt
│   ├── app/
│   │   ├── main.py                # FastAPI 엔트리포인트 & 팀/개인/인증/커넥터 라우터
│   │   ├── auth.py                # scrypt 사용자 저장소 & HttpOnly 세션 관리
│   │   ├── storage.py             # 개인/팀 경로 격리, 심볼릭/하드링크 차단, 원자적 파일 교체
│   │   ├── ai_memory.py           # .ai_internal/YYYY-MM-DD/v{N}/ 불변 스냅샷 엔진
│   │   ├── publish.py             # 개인 -> 팀 단방향 승인 발행 게이트 (롤백 보장)
│   │   ├── providers.py           # Mock / Claude / Codex / Gemini(AGY) / Herdr 통합 어댑터
│   │   ├── connectors.py          # 서버 측 유저별 격리 CLI OAuth/Device 로그인 관리
│   │   ├── schemas.py             # Pydantic v2 요청/응답 스키마
│   │   └── http.py                # 비공개 경로 마스킹 응답 래퍼 & CORS 유틸
│   ├── bridge/
│   │   ├── local_bridge.py        # 팀원 PC용 루프백 CLI 브리지 (127.0.0.1:8765)
│   │   └── start_local_bridge.ps1 # Windows 브리지 실행 스크립트
│   └── launcher/
│       ├── teamsync_cli_launcher.cs # Win32 Job Object + npm shim 직접 실행 네이티브 런처
│       └── build_launcher.ps1     # Windows csc.exe 빌드 스크립트
└── frontend/
    ├── package.json
    ├── vite.config.ts             # /api -> 127.0.0.1:8000 프록시
    └── src/
        ├── api/                   # 중앙 API 클라이언트 & 로컬 브리지 클라이언트
        ├── state/                 # 앱 상태, 인증 세션, 브리지 페어링 상태
        ├── views/                 # TeamHub (팀 협업) & PersonalStudio (개인 작업)
        ├── components/            # Catch-Up 브리핑, 채팅, 파일 탐색기, Publish/Auth/Connector 모달
        └── lib/                   # 클라이언트 측 비공개 경로 방어(privacy.ts), 로컬 대화 저장소
```

---

## 주요 API 요약

- **상태**: `GET /api/health`
- **인증**: `GET /api/auth/me`, `POST /api/auth/register`, `POST /api/auth/login`, `POST /api/auth/logout`
- **팀 협업 (Team Hub)**: `GET /api/team/catchup`, `GET /api/team/feed`, `GET /api/team/files`, `GET/POST /api/team/files/content`, `GET /api/team/chat/history`, `POST /api/team/chat`
- **개인 작업 (Personal Studio)**: `GET /api/personal/files`, `GET/POST /api/personal/files/content`, `GET /api/personal/chat/history`, `POST /api/personal/chat`, `GET /api/personal/sync-status`
- **결과 공유 게이트**: `POST /api/personal/publish/preview`, `POST /api/personal/publish/confirm`
- **서버 격리 CLI 커넥터**: `GET /api/personal/connectors`, `POST /api/personal/connectors/login/start`, `GET /api/personal/connectors/login/status`, `POST /api/personal/connectors/disconnect`
- **로컬 PC 브리지 (`127.0.0.1:8765`)**: `GET /bridge/health`, `POST /bridge/pair/verify`, `POST /bridge/chat`, `POST /bridge/publish/distill`

---

## 보안 및 격리 원칙

- 타 사용자 개인 폴더(`workspace/users/<other>/`), 경로 탈출(`..`), 심볼릭/하드링크, 내부 저장소(`.ai_internal/`) 접근 시 즉시 `403` 차단
- `.ai_internal/`, `.teamsync_auth/`, `.teamsync_profiles/`, `workspace/` 등 런타임 데이터와 인증 정보는 `.gitignore`로 Git 추적을 원천 차단
- 프론트엔드·백엔드 이중 방어(`HumanResponse` + `privacy.ts`)로 내부 경로 및 민감 토큰의 UI 노출 방지
