import os

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException

from .storage import human_text


def origins_from(variable: str) -> list[str]:
    origins = ["http://127.0.0.1:5173", "http://localhost:5173"]
    origins.extend(origin.strip() for origin in os.getenv(variable, "").split(",")
                   if origin.strip().startswith(("http://", "https://")) and "*" not in origin)
    return list(dict.fromkeys(origins))


def echo_safe(value):
    if isinstance(value, str):
        return human_text(value)
    if isinstance(value, list):
        return [echo_safe(item) for item in value]
    if isinstance(value, dict):
        return {key: echo_safe(item) for key, item in value.items() if human_text(key) == key}
    return value


class HumanResponse(JSONResponse):
    media_type = "application/json; charset=utf-8"

    def render(self, content) -> bytes:
        return super().render(echo_safe(content))


def install_errors(server: FastAPI):
    @server.exception_handler(HTTPException)
    async def http_error(_request: Request, error: HTTPException):
        detail = error.detail if isinstance(error.detail, str) else "Request failed."
        return HumanResponse({"detail": detail}, status_code=error.status_code, headers=error.headers)

    @server.exception_handler(RequestValidationError)
    async def invalid_request(_request: Request, _error: RequestValidationError):
        return HumanResponse({"detail": "Request does not match the API contract."}, status_code=422)

    @server.exception_handler(Exception)
    async def unexpected_error(_request: Request, _error: Exception):
        return HumanResponse({"detail": "An internal server error occurred."}, status_code=500)
