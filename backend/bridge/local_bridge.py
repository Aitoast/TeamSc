import base64
import hmac
import os
import secrets
from contextlib import asynccontextmanager
from typing import Annotated
from uuid import uuid4

from fastapi import Depends, FastAPI, Header, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware

from backend.app.http import HumanResponse, install_errors, origins_from
from backend.app.providers import HELPERS, CliAdapter, MockAdapter, UnifiedProviderAdapter
from backend.app.schemas import BridgeChatRequest, BridgeDistillRequest, BridgePairRequest
from backend.app.storage import human_text, now


def pairing_token() -> str:
    configured = os.getenv("TEAMSYNC_BRIDGE_TOKEN")
    if configured:
        if len(configured) > 512 or any(not 33 <= ord(character) <= 126 for character in configured):
            raise ValueError("Invalid TEAMSYNC_BRIDGE_TOKEN.")
        return configured
    code = base64.b32encode(secrets.token_bytes(5)).decode("ascii")
    return f"TSB-{code[:4]}-{code[4:]}"


def create_app(adapters: dict[str, UnifiedProviderAdapter] | None = None, *, token: str | None = None,
               show_pairing_code: bool = False) -> FastAPI:
    secret = token if token is not None else pairing_token()
    if adapters is None:
        adapters = {"mock": MockAdapter(), **{provider: CliAdapter(provider, local=True) for provider in HELPERS}}
    origins = origins_from("TEAMSYNC_BRIDGE_ALLOWED_ORIGINS")

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        if show_pairing_code:
            print(f"TeamSync bridge pairing code: {secret}", flush=True)
        yield

    bridge = FastAPI(title="TeamSync Local PC Bridge", version="0.1", lifespan=lifespan,
                     default_response_class=HumanResponse)
    bridge.add_middleware(CORSMiddleware, allow_origins=origins, allow_methods=["GET", "POST"],
                          allow_headers=["Content-Type", "X-Bridge-Token"])
    install_errors(bridge)

    def verify_origin(request: Request):
        origin = request.headers.get("Origin")
        if origin is not None and origin not in origins:
            raise HTTPException(403, "Origin is not allowed.")

    def verify_token(value: str):
        if not hmac.compare_digest(secret.encode("utf-8"), value.encode("utf-8")):
            raise HTTPException(401, "Invalid bridge pairing code.")

    def require_pairing(x_bridge_token: Annotated[str, Header()] = ""):
        verify_token(x_bridge_token)

    def providers() -> list[dict]:
        entries = []
        for adapter in adapters.values():
            status = adapter.health_check()
            binaries = HELPERS.get(adapter.provider_id, ("", ("mock",)))[1]
            entries.append({
                "id": adapter.provider_id,
                "label": status["label"].replace("Subscription CLI", "Local PC"),
                "mode": "local_bridge",
                "available": status["available"],
                "auth_hint": f"내 PC {' / '.join(binaries)} 사용",
                "detail": "로컬 브리지 준비됨" if status["available"] else "로컬 CLI 또는 런처를 찾을 수 없습니다.",
            })
        return entries

    def invoke(provider: str, context: dict, prompt: str, attachments: dict[str, str]):
        adapter = adapters.get(provider)
        if adapter is None:
            raise HTTPException(503, "The selected provider is unavailable.")
        return adapter.invoke(context, prompt, attachments).human_output

    def safe_text(value: str) -> str:
        return human_text(value.replace(secret, "[pairing code]"))

    @bridge.get("/bridge/health", dependencies=[Depends(verify_origin)])
    def health():
        return {"status": "ok", "version": "0.1", "pairing_required": True, "providers": providers()}

    @bridge.post("/bridge/pair/verify", dependencies=[Depends(verify_origin)])
    def pair(request: BridgePairRequest):
        verify_token(request.token)
        return {"paired": True, "providers": providers()}

    protected = [Depends(verify_origin), Depends(require_pairing)]

    @bridge.post("/bridge/chat", dependencies=protected)
    def chat(request: BridgeChatRequest):
        brief = request.team_brief or {}
        context = {"operation": "personal", "scope": f"user:{request.user_id}", "team_brief": brief,
                   "previous_turns": [turn.model_dump() for turn in request.previous_turns[-8:]]}
        output = invoke(request.provider, context, request.message, request.context_files)
        synced = bool(brief)
        return {"message": {"id": f"lmsg_{uuid4().hex}", "role": "assistant",
                            "content": safe_text(output.summary_markdown), "provider_used": request.provider,
                            "created_at": now().isoformat(), "team_synced": synced},
                "team_sync_notice": "내 PC 로컬 브리지에서 팀 최신 공유 결과를 반영해 응답했습니다." if synced else None,
                "execution_mode": "local_bridge"}

    @bridge.post("/bridge/publish/distill", dependencies=protected)
    def distill(request: BridgeDistillRequest):
        title = safe_text(request.title)
        output = invoke(request.provider, {"operation": "publish", "scope": "publish:local", "title": title},
                        request.note, request.attached_files_content)
        return {"suggested_title": title, "human_summary_markdown": safe_text(output.summary_markdown),
                "key_outcomes": [safe_text(outcome) for outcome in output.key_outcomes],
                "privacy_checked": True}

    return bridge


app = create_app(show_pairing_code=True)


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host="127.0.0.1", port=8765, workers=1)
