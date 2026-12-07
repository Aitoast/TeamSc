# TeamSync AI (`TeamSc`) — v0.3

> **멀티 팀 · 개인 완전 분리형 멀티 AI 협업 워크스페이스**  
> 팀원마다 서로 다른 AI 도구(**Claude Code**, **OpenAI Codex**, **Google Gemini / Antigravity CLI**)를 사용하더라도, 개인 작업은 철저히 비공개로 보호하면서 **승인된 결과와 커밋 핵심 정보만 팀 AI 컨텍스트로 통합**해 충돌 없이 협업할 수 있는 웹 애플리케이션입니다.

---

## 핵심 기능 (v0.3)

1. **지각/중간 합류 시 30초 상황 파악 & 나만 보기 비공개 질문 (Instant Catch-Up)**
   - 회의나 작업에 늦게 합류해도 **Team Hub** 상단 브리핑에서 현재 팀의 결정 사항, 멤버별 공유 결과, 최근 커밋/충돌 경고, 열린 작업을 즉시 파악할 수 있습니다.
   - Team Hub 팀 AI 채팅은 기본 **`나만 보기 (비공개 질문)`** 모드를 지원해, 늦게 합류한 팀원이 조용히 상황을 물어봐도 팀 공용방 기록을 어지럽히지 않고 본인에게만 답변합니다. (팀 전체 공유가 필요할 때만 토글 해제)
2. **멀티 팀 생성·초대 및 팀별 완전 격리**
   - 로그인 후 새 팀을 만들거나 초대 코드/초대 링크(`TSI-XXXX-XXXX`, `/?join=...`)로 팀에 합류할 수 있습니다.
   - 팀별로 `workspace/teams/<team_id>/`와 `.ai_internal/teams/<team_id>/YYYY-MM-DD/v{N}/`가 물리적으로 분리되며, 비소속 팀 접근 시 즉시 `403`으로 차단됩니다.
3. **개인 vs 팀 프라이버시 & 사람 vs AI 저장소 이중 분리**
   - 개인 폴더(`workspace/users/<id>/`)와 개인 AI 대화는 타 사용자·타 개인 AI·팀 AI 모두에게 완전히 차단됩니다.
   - 개인 작업은 사용자가 **[결과만 팀에 공유 (Publish)]** 2단계 미리보기·승인을 거친 요약만 단방향으로 선택한 팀에 반영됩니다.
   - AI 전용 버전 스냅샷(`.ai_internal/.../YYYY-MM-DD/v{N}/`)과 내부 델타는 어떤 API 응답·에러 메시지·UI에도 노출되지 않습니다.
4. **구독제 CLI 1+2 하이브리드 연결 (API 키 강제 없음)**
   - **Mode 1 — 내 PC 로컬 브리지 (권장)**: 팀원 각자 PC에서 로컬 브리지(`127.0.0.1:8765`)를 켜고 페어링 코드를 입력하면, **본인 PC에 로그인된 Claude / Codex / Gemini(AGY) 구독 CLI**를 직접 호출합니다. 비공개 프롬프트와 구독 세션은 중앙 서버로 전송되지 않습니다.
   - **Mode 2 — 서버 격리 프로필 OAuth**: 브리지를 켤 수 없는 외부 PC에서는 웹 UI의 **AI 연결** 패널에서 본인 전용 서버 격리 폴더(`user_<id>/`)에 OAuth/Device Code 로그인을 연결하고 언제든 토큰을 완전 삭제할 수 있습니다.
5. **IDE-First 로컬 파이프라인 · Git 충돌 방지 레이더 · 표준 MCP 서버 (`teamsync-mcp`)**
   - 로컬 VS Code에서 작업·커밋할 때 **로컬 Diff Sanitizer**(`backend/cli/sanitizer.py`)가 구현 본문과 비밀값은 제거하고 **수정 파일·공개 시그니처 변경·주의사항(Caution)**만 추출해 중앙에 전송합니다.
   - 중앙 서버가 **WIP 선언(`GET/POST /api/team/wip`)**과 커밋 경계 정보를 교차 판단해 **작업 전 사전 점검(`POST /api/team/advisories/check`)**과 충돌 경고(`high`/`medium`)를 제공합니다.
   - 표준 Stdio MCP 서버(`python -m backend.mcp.teamsync_mcp`)와 `PreToolUse` 훅(`hook-pre-edit`), 그리고 로컬 브리지의 `.teamsync/TEAM_LIVE_CONTEXT.md` 주기 동기화를 통해 **Claude Code · Codex · Antigravity(`agy`) · Cursor**가 코딩 시작 전 중앙 최신 주의사항을 자동으로 파악해 충돌을 사전에 방지합니다.
6. **단일 포트 통합 서빙 & Docker 배포 지원**
   - FastAPI가 빌드된 프론트엔드(`frontend/dist/`)와 `/api/*`를 포트 1개(`:8000`)로 통합 서빙하며, 멀티스테이지 [Dockerfile](./Dockerfile)로 바로 컨테이너 배포가 가능합니다.

---

## 시스템 아키텍처

```mermaid
flowchart LR
    U["팀원 브라우저\n(React + Vite SPA)"]
    GIT["팀원 PC Git / IDE\n(post-commit 훅 · teamsync_sync)"]

    subgraph LOCAL["Mode 1: 내 PC 로컬 브리지 (권장)"]
        LB["Local PC CLI Bridge\n(127.0.0.1:8765\nOrigin + 페어링 코드 + 주기 동기화)"]
        LCLI["본인 PC 구독 CLI\nclaude / codex / gemini / agy"]
        LIVE[".teamsync/TEAM_LIVE_CONTEXT.md\n(로컬 코딩 AI 참조용)"]
    end

    subgraph SERVER["중앙 TeamSync 통합 서버 (FastAPI :8000)"]
        AUTH["인증 & 멀티 팀 가드\n(HttpOnly 세션 · X-Team-Id · 초대 코드)"]
        TEAM["Team Hub & 충돌 레이더\nworkspace/teams/<id>/ + Conflict Radar"]
        MEM["AI 전용 버전 스냅샷\n.ai_internal/teams/<id>/YYYY-MM-DD/vN/\n(사람 UI 비노출)"]
        SPROF["Mode 2: 서버 격리 프로필\n.teamsync_profiles/user_<id>/"]
    end

    U -- "팀 브리핑·초대·충돌 레이더·Publish 승인 결과만" --> AUTH
    AUTH --> TEAM
    TEAM --> MEM
    GIT -- "커밋 메타데이터(파일·인터페이스 요약)" --> AUTH
    U -- "1순위: 내 PC 직접 실행\n(비공개 대화·토큰 서버 미전송)" --> LB --> LCLI
    TEAM -. "주기적 라이브 컨텍스트 동기화" .-> LB --> LIVE --> LCLI
    U -- "2순위: 외부 PC 브라우저 전용\n(개별 OAuth/Device Code)" --> AUTH --> SPROF
```

---

## 기술 스택

| 영역 | 기술 |
| --- | --- |
| **Backend** | Python 3.11+, FastAPI, Pydantic v2, Uvicorn, SQLite(인증·팀·초대), 파일시스템 원자적 JSON/JSONL 저장소 |
| **Native CLI Launcher** | Windows C# (.NET Framework `csc.exe`, Win32 Job Object 프로세스 트리 종료, npm `.cmd` shim 직접 Node 실행) |
| **Local PC Bridge & Sync CLI** | FastAPI 루프백 데몬(`127.0.0.1:8765`), Python stdlib Git 동기화 CLI(`backend.cli.teamsync_sync`), `post-commit` 훅 |
| **Frontend** | React 19, TypeScript, Vite 8 |
| **Deployment** | Multi-stage Docker (`node:22-slim` + `python:3.11-slim`), 단일 포트 통합 서빙 |

---

## 빠른 시작 (Quick Start)

### 사전 준비
- **Python 3.11+**, **Node.js 20+**
- *(선택 — 실제 구독 AI 연동 시)* 로컬 터미널에 로그인된 `claude`, `codex`, `gemini` 또는 `agy` CLI 중 1개 이상 (`mock` 모드는 별도 CLI 없이 즉시 동작)

### 1. 클론 및 의존성 설치

```powershell
git clone https://github.com/Aitoast/TeamSc.git
cd TeamSc

pip install -r backend/requirements.txt
npm --prefix frontend install
```

### 2. (선택) Windows 네이티브 CLI 런처 빌드

```powershell
powershell -ExecutionPolicy Bypass -File backend\launcher\build_launcher.ps1
# 결과물: backend\launcher\teamsync_cli_launcher.exe
```

### 3. 단일 포트 통합 서버 실행 (추천)

```powershell
# 프론트엔드 프로덕션 빌드 (frontend/dist/)
npm --prefix frontend run build

# 통합 서버 실행 (API + 웹 UI 모두 http://127.0.0.1:8000 에서 서빙)
$env:TEAMSYNC_CLI_LAUNCHER = "$PWD\backend\launcher\teamsync_cli_launcher.exe"
powershell -ExecutionPolicy Bypass -File backend\start_unified_server.ps1
```

브라우저에서 **`http://127.0.0.1:8000`** 에 접속합니다.  
*(개발 중 HMR이 필요하면 `uvicorn backend.app.main:app --port 8000`과 `npm --prefix frontend run dev`를 각각 띄워 `http://127.0.0.1:5173`으로 접속하세요. 기본 `hybrid` 모드 데모 계정: `jsh`, `alice`, `bob` / 데모 비밀번호: `demo1234`)*

### 4. Docker로 바로 배포하기

```bash
docker build -t teamsync-ai:0.3 .
docker run -d --name teamsync-ai \
  -p 8000:8000 \
  -v teamsync_data:/data \
  -e TEAMSYNC_AUTH_MODE=strict \
  teamsync-ai:0.3
```

---

## 멀티유저 구독 CLI & Git 충돌 방지 사용법

### 1. 내 PC 로컬 브리지 + 주기적 팀 컨텍스트 동기화 (권장)

```powershell
$env:TEAMSYNC_CLI_LAUNCHER = "$PWD\backend\launcher\teamsync_cli_launcher.exe"
$env:TEAMSYNC_BRIDGE_ALLOWED_ORIGINS = "http://127.0.0.1:8000,http://localhost:8000"
# 주기적으로 팀 최신 결정/충돌 경고를 .teamsync/TEAM_LIVE_CONTEXT.md 에 자동 동기화
$env:TEAMSYNC_BRIDGE_SYNC_SERVER = "http://127.0.0.1:8000"
$env:TEAMSYNC_BRIDGE_SYNC_OUT = "$PWD\.teamsync\TEAM_LIVE_CONTEXT.md"
$env:TEAMSYNC_BRIDGE_SYNC_INTERVAL_SEC = "60"

powershell -ExecutionPolicy Bypass -File backend\bridge\start_local_bridge.ps1
```

1. 터미널에 출력되는 페어링 코드(`TSB-XXXX-XXXX`)를 브라우저 상단 **AI 연결 → 내 PC 로컬 브리지**에 입력합니다.
2. Personal Studio의 AI 대화와 결과 요약(Publish)이 **본인 PC의 구독 CLI로 직접 실행**되며, `.teamsync/TEAM_LIVE_CONTEXT.md`가 주기적으로 갱신되어 로컬 코딩 AI(`claude`, `codex`, `agy`)도 충돌 위험 파일과 인터페이스 변경점을 참조할 수 있습니다.

### 2. VS Code / 로컬 AI 파이프라인 연결 (표준 MCP · 사전 점검 훅 · Git 훅)

```powershell
# MCP 설정 JSON(Claude Code / Codex / Antigravity / Cursor) + PreToolUse 훅 스니펫 출력
powershell -ExecutionPolicy Bypass -File backend\cli\install_ide_pipeline.ps1 -Server http://127.0.0.1:8000 -Team default -User jsh

# 작업 시작 전 내 수정 영역(WIP) & 주의사항 선언
python -m backend.cli.teamsync_sync declare-wip --server http://127.0.0.1:8000 --team default --user jsh --files backend/app/auth.py --caution "응답 스키마 호환 유지 필요"

# 파일 편집 전 중앙 Arbiter 사전 충돌·주의사항 점검
python -m backend.cli.teamsync_sync check-before-edit --server http://127.0.0.1:8000 --team default --user jsh --files backend/app/auth.py

# 현재 HEAD 커밋의 핵심 구현 본문은 제외하고 시그니처/경계 정보만 정제해 팀에 전송
python -m backend.cli.teamsync_sync push-commit --server http://127.0.0.1:8000 --team default --user jsh

# 팀 최신 라이브 컨텍스트를 60초마다 로컬 파일로 동기화
python -m backend.cli.teamsync_sync pull-context --server http://127.0.0.1:8000 --team default --out .teamsync/TEAM_LIVE_CONTEXT.md --watch --interval 60

# (선택) 로컬 저장소에 비차단 post-commit 훅 자동 설치
powershell -ExecutionPolicy Bypass -File backend\cli\install_git_hook.ps1 -Server http://127.0.0.1:8000 -Team default -User jsh
```

웹 UI의 **Team Hub → 로컬 AI 컨텍스트 → `VS Code / MCP 연결`** 탭에서도 현재 서버 주소와 팀 ID가 채워진 MCP 설정 JSON과 `PreToolUse` 훅 설정을 원클릭으로 복사할 수 있습니다.

### 3. 서버 격리 프로필 OAuth (외부 PC / 브라우저 전용)
1. 상단 **로그인**으로 본인 계정에 로그인합니다. (운영 배포 시 `TEAMSYNC_AUTH_MODE=strict` 권장)
2. 상단 **AI 연결 → 서버 격리 프로필**에서 본인 계정의 `Codex`(Device Code) 또는 `Claude`(OAuth URL)를 연결하고, 사용 후 **연결 해제**로 서버 프로필을 즉시 삭제할 수 있습니다.

---

## 주요 환경변수

| 환경변수 | 기본값 | 설명 |
| --- | --- | --- |
| `TEAMSYNC_AUTH_MODE` | `hybrid` | `hybrid`(세션 쿠키/Bearer 우선 + 데모 `X-User-Id` 허용) / `strict`(로그인 세션 필수, 새 가입자 0팀 시작) |
| `TEAMSYNC_DATA_ROOT` | *(프로젝트 루트)* | `workspace/`, `.ai_internal/`, `.teamsync_auth/`, `.teamsync_profiles/` 저장 루트 (Docker 볼륨용) |
| `TEAMSYNC_FRONTEND_DIST` | `<root>/frontend/dist` | FastAPI 통합 정적 서빙 SPA 디렉터리 |
| `TEAMSYNC_COOKIE_SECURE` | `auto` | `auto` \| `true` \| `false` (`TEAMSYNC_TRUST_PROXY=1` 시 `X-Forwarded-Proto: https` 반영) |
| `TEAMSYNC_CLI_LAUNCHER` | *(미설정)* | 네이티브 CLI 격리 런처 절대 경로 (`teamsync_cli_launcher.exe`) |
| `TEAMSYNC_CLI_PROFILES_DIR` | `<data>/.teamsync_profiles` | 서버 측 유저별 격리 CLI 프로필 루트 |
| `TEAMSYNC_GEMINI_BINARY` | *(자동)* | `agy` 또는 `gemini` 우선 바이너리 지정 (`GOOGLE_CLOUD_PROJECT` 미설정 시 `agy` 자동 우선) |
| `TEAMSYNC_GITHUB_WEBHOOK_SECRET` | *(미설정)* | `POST /api/team/commits/webhook` HMAC-SHA256 서명 검증 시크릿 |
| `TEAMSYNC_CORS_ORIGINS` | `127.0.0.1:5173, localhost:5173` | 중앙 서버 추가 허용 CORS Origin (쉼표 구분) |
| `TEAMSYNC_BRIDGE_TOKEN` | *(실행 시 랜덤 생성)* | 로컬 PC 브리지 고정 페어링 코드 |
| `TEAMSYNC_BRIDGE_ALLOWED_ORIGINS` | `127.0.0.1:5173, localhost:5173` | 로컬 PC 브리지 접속 허용 Origin (통합 서버/배포 URL 추가) |
| `TEAMSYNC_BRIDGE_SYNC_SERVER` | *(미설정)* | 로컬 브리지 주기 컨텍스트 동기화 대상 서버 URL |
| `TEAMSYNC_BRIDGE_SYNC_OUT` | *(미설정)* | 로컬 브리지가 갱신할 라이브 컨텍스트 파일 경로 (예: `.teamsync/TEAM_LIVE_CONTEXT.md`) |
| `TEAMSYNC_BRIDGE_SYNC_INTERVAL_SEC` | `60` | 로컬 브리지 주기 동기화 간격(초) |

---

## 디렉터리 구조

```text
TeamSc/
├── README.md
├── Dockerfile                     # 멀티스테이지 단일 포트 통합 배포 이미지
├── .dockerignore
├── .gitignore
├── backend/
│   ├── requirements.txt
│   ├── start_unified_server.ps1   # 단일 포트(:8000) 통합 서버 실행 스크립트
│   ├── app/
│   │   ├── main.py                # FastAPI 엔트리포인트 & 전체 API 라우터
│   │   ├── auth.py                # scrypt 사용자 인증 & HttpOnly 세션 관리
│   │   ├── teams.py               # 멀티 팀 생성·멤버십·해시 초대 코드 관리
│   │   ├── conflicts.py           # Git 커밋 수집, 충돌 레이더 & 라이브 컨텍스트 엔진
│   │   ├── spa.py                 # 빌드된 frontend/dist/ 안전 정적 서빙 & SPA 폴백
│   │   ├── storage.py             # 팀별·개인별 경로 격리, 링크 차단, 원자적 파일 교체
│   │   ├── ai_memory.py           # .ai_internal/.../YYYY-MM-DD/v{N}/ 불변 스냅샷 엔진
│   │   ├── publish.py             # 개인 -> 선택 팀 단방향 승인 발행 게이트
│   │   ├── providers.py           # Mock / Claude / Codex / Gemini(AGY) / Herdr 어댑터
│   │   ├── connectors.py          # 서버 측 유저별 격리 CLI OAuth/Device 로그인 관리
│   │   ├── schemas.py             # Pydantic v2 요청/응답 스키마
│   │   └── http.py                # 비공개 경로 마스킹 응답 래퍼 & CORS 유틸
│   ├── bridge/
│   │   ├── local_bridge.py        # 팀원 PC 루프백 CLI 브리지 + 주기적 라이브 컨텍스트 동기화
│   │   └── start_local_bridge.ps1
│   ├── cli/
│   │   ├── sanitizer.py           # 구현 본문·비밀값 제외, 공개 시그니처·주의사항만 추출하는 로컬 정제기
│   │   ├── teamsync_sync.py       # push-commit / pull-context / declare-wip / check-before-edit / hook-pre-edit CLI
│   │   ├── install_git_hook.ps1   # 비차단 .git/hooks/post-commit 설치 스크립트
│   │   └── install_ide_pipeline.ps1 # VS Code / Claude / Codex / AGY / Cursor MCP & 훅 설정 생성기
│   ├── mcp/
│   │   └── teamsync_mcp.py        # 표준 Stdio MCP 서버 (check_before_edit, get_guardrails, declare_wip, report_commit_boundary)
│   └── launcher/
│       ├── teamsync_cli_launcher.cs # Win32 Job Object + npm shim 직접 실행 네이티브 런처
│       └── build_launcher.ps1
└── frontend/
    ├── package.json
    ├── vite.config.ts
    └── src/
        ├── api/                   # 중앙 API 클라이언트(X-Team-Id/세션) & 로컬 브리지 클라이언트
        ├── state/                 # 앱 상태, 인증, 멀티 팀 전환, ?join= 초대 처리, 브리지 페어링
        ├── views/                 # TeamHub (브리핑·충돌 레이더·팀 AI) & PersonalStudio (개인 작업)
        ├── components/            # TeamManager, ConflictRadar, Commit/LiveContext/Publish/Auth/Connector 모달
        └── lib/                   # 비공개 경로 방어(privacy.ts), 레이더 유틸, 로컬 대화 저장소
```

---

## 주요 API 요약

- **상태**: `GET /api/health`
- **인증**: `GET /api/auth/me`, `POST /api/auth/register`, `POST /api/auth/login`, `POST /api/auth/logout`
- **멀티 팀 & 초대**: `GET /api/teams`, `POST /api/teams`, `GET /api/teams/members`, `POST /api/teams/invites`, `POST /api/teams/join`
- **팀 협업 (`X-Team-Id`)**: `GET /api/team/catchup`, `GET /api/team/feed`, `GET /api/team/files`, `GET/POST /api/team/files/content`, `GET /api/team/chat/history`, `POST /api/team/chat`
- **커밋 동기화 · 충돌 레이더 · IDE 사전 점검 (`X-Team-Id`)**: `POST /api/team/commits`, `GET /api/team/conflicts`, `GET /api/team/live-context`, `GET/POST /api/team/wip`, `POST /api/team/advisories/check`, `POST /api/team/commits/webhook`
- **표준 Stdio MCP 서버 (`python -m backend.mcp.teamsync_mcp`)**: `teamsync_check_before_edit`, `teamsync_get_guardrails`, `teamsync_declare_wip`, `teamsync_report_commit_boundary`
- **개인 작업 & 결과 발행**: `GET /api/personal/files`, `GET/POST /api/personal/files/content`, `GET /api/personal/chat/history`, `POST /api/personal/chat`, `GET /api/personal/sync-status`, `POST /api/personal/publish/preview`, `POST /api/personal/publish/confirm`
- **서버 격리 CLI 커넥터**: `GET /api/personal/connectors`, `POST /api/personal/connectors/login/start`, `GET /api/personal/connectors/login/status`, `POST /api/personal/connectors/disconnect`
- **로컬 PC 브리지 (`127.0.0.1:8765`)**: `GET /bridge/health`, `POST /bridge/pair/verify`, `POST /bridge/chat`, `POST /bridge/publish/distill`, `GET /bridge/sync/status`, `POST /bridge/sync/pull`

---

## 보안 및 격리 원칙

- 타 사용자 개인 폴더(`workspace/users/<other>/`), 비소속 팀(`X-Team-Id`), 경로 탈출(`..`), 심볼릭/하드링크, 내부 저장소(`.ai_internal/`) 접근 시 즉시 `403` 차단
- `.ai_internal/`, `.teamsync_auth/`, `.teamsync_profiles/`, `.teamsync/`, `workspace/` 등 런타임 데이터와 인증 정보는 `.gitignore`로 Git 추적을 원천 차단
- 프론트엔드·백엔드 이중 방어(`HumanResponse` + `privacy.ts`)로 내부 경로 및 민감 토큰의 UI 노출 방지
