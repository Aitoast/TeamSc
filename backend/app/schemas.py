from typing import Literal

from pydantic import BaseModel, Field


Provider = Literal["mock", "claude_cli", "codex_cli", "gemini_cli", "herdr_bridge"]
CliProvider = Literal["claude_cli", "codex_cli", "gemini_cli"]
BridgeProvider = Literal["mock", "claude_cli", "codex_cli", "gemini_cli"]
USER_ID_PATTERN = r"^[a-z0-9_-]{1,32}$"
TEAM_ID_PATTERN = r"^[a-z0-9][a-z0-9_-]{0,31}$"


class TeamCreateRequest(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    description: str = Field(default="", max_length=1000)


class TeamInviteRequest(BaseModel):
    team_id: str = Field(pattern=TEAM_ID_PATTERN)
    expires_hours: int = Field(default=72, gt=0, le=8760)
    max_uses: int = Field(default=10, gt=0, le=2147483647)


class TeamJoinRequest(BaseModel):
    invite_code: str


class CommitReportRequest(BaseModel):
    commit_sha: str = Field(pattern=r"^[a-fA-F0-9]{4,64}$")
    branch: str = Field(min_length=1)
    message: str = Field(min_length=1)
    touched_files: list[str]
    interface_changes: list[str] = Field(default_factory=list)
    summary: str = ""
    provider: Provider = "mock"


class WipRequest(BaseModel):
    branch: str
    target_files: list[str]
    cautions: list[str] = Field(default_factory=list)
    expires_minutes: int = 120


class AdvisoryCheckRequest(BaseModel):
    target_files: list[str]
    branch: str = ""
    intent: str = ""


class LoginRequest(BaseModel):
    user_id: str = Field(pattern=USER_ID_PATTERN)
    password: str = Field(min_length=1, max_length=256)


class RegisterRequest(LoginRequest):
    name: str = Field(min_length=1, max_length=100)
    role: str = Field(default="Member", min_length=1, max_length=100)
    default_provider: Provider = "mock"


class ConnectorRequest(BaseModel):
    provider: CliProvider


class BridgePairRequest(BaseModel):
    token: str = Field(min_length=1, max_length=512)


class BridgeTurn(BaseModel):
    role: Literal["user", "assistant"]
    content: str


class BridgeChatRequest(BaseModel):
    user_id: str = Field(pattern=USER_ID_PATTERN)
    message: str = Field(min_length=1)
    provider: BridgeProvider = "mock"
    team_brief: dict | None = None
    context_files: dict[str, str] = Field(default_factory=dict)
    previous_turns: list[BridgeTurn] = Field(default_factory=list)


class BridgeDistillRequest(BaseModel):
    title: str = Field(min_length=1)
    note: str = ""
    attached_files_content: dict[str, str] = Field(default_factory=dict)
    provider: BridgeProvider = "mock"


class FileWrite(BaseModel):
    path: str
    content: str


class ChatRequest(BaseModel):
    message: str = Field(min_length=1)
    provider: Provider = "mock"
    context_files: list[str] = Field(default_factory=list)


class TeamChatRequest(ChatRequest):
    private_only: bool = False


class PersonalChatRequest(ChatRequest):
    include_team_sync: bool = True


class PreviewRequest(BaseModel):
    title: str = ""
    note: str = ""
    attached_files: list[str] = Field(default_factory=list)
    provider: Provider = "mock"


class ConfirmRequest(BaseModel):
    draft_id: str
    title: str = Field(min_length=1)
    human_summary_markdown: str = Field(min_length=1)
    key_outcomes: list[str]
    attached_files: list[str]
    provider_used: Provider
