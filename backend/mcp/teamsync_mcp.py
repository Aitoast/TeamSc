"""Stdlib-only JSON-RPC MCP server for the local editor."""

import json
import os
import re
import sys
from pathlib import Path

from backend.cli.teamsync_sync import SyncError, advisory_body, api_request, head_report, repo_root, wip_body


VERSIONS = ("2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05")
STRING = {"type": "string"}
STRINGS = {"type": "array", "items": STRING}


def tool(name, description, properties, required=(), *, read_only):
    return {"name": f"teamsync_{name}", "description": description,
            "inputSchema": {"type": "object", "properties": properties, "required": list(required),
                            "additionalProperties": False},
            "annotations": {"readOnlyHint": read_only, "destructiveHint": False}}


TOOLS = [
    tool("check_before_edit", "Check the active team's boundary advisories for the intended file edits.",
         {"target_files": STRINGS, "branch": STRING, "intent": STRING}, ("target_files",), read_only=True),
    tool("get_guardrails", "Read the active team's Live Context, including WIP cautions and conflict warnings.",
         {}, read_only=True),
    tool("declare_wip", "Share a WIP lease for intended files. An empty list clears your lease.",
         {"target_files": STRINGS, "branch": STRING, "cautions": STRINGS, "expires_minutes": {"type": "integer"}},
         ("target_files",), read_only=False),
    tool("report_commit_boundary", "Report metadata and sanitized interface changes from a local Git commit.",
         {"commit_sha": STRING, "branch": STRING, "summary": STRING, "interface_changes": STRINGS}, read_only=False),
]


def tool_arguments(name: str, arguments: dict) -> dict:
    schema = next((tool["inputSchema"] for tool in TOOLS if tool["name"] == name), None)
    if schema is None:
        raise SyncError("Unknown TeamSync tool.")
    props = schema["properties"]
    if set(arguments) - props.keys() or set(schema["required"]) - arguments.keys():
        raise SyncError("Invalid TeamSync tool arguments.")
    for key, value in arguments.items():
        kind = props[key]["type"]
        valid = (isinstance(value, str) if kind == "string" else type(value) is int if kind == "integer"
                 else isinstance(value, list) and all(isinstance(item, str) for item in value))
        if not valid:
            raise SyncError("Invalid TeamSync tool arguments.")
    return arguments


def call_tool(name: str, arguments: dict) -> tuple[dict, str]:
    args = tool_arguments(name, arguments)
    server = os.getenv("TEAMSYNC_SERVER_URL") or "http://127.0.0.1:8000"
    credentials = {"team": os.getenv("TEAMSYNC_TEAM_ID") or "default",
                   "user": os.getenv("TEAMSYNC_USER_ID"), "token": os.getenv("TEAMSYNC_AUTH_TOKEN")}
    if name == "teamsync_get_guardrails":
        result = api_request(server, "/api/team/live-context", **credentials)
        return result, result["markdown"]
    root = repo_root(Path(os.getenv("TEAMSYNC_REPO_ROOT") or Path.cwd()).resolve())
    branch = args.get("branch")
    if name == "teamsync_check_before_edit":
        body = advisory_body(root, args["target_files"], branch, args.get("intent", ""))
        result = api_request(server, "/api/team/advisories/check", body=body, **credentials)
        return result, result["prompt_injection_markdown"]
    if name == "teamsync_declare_wip":
        body = wip_body(root, args["target_files"], branch, args.get("cautions", []), args.get("expires_minutes", 120))
        result = api_request(server, "/api/team/wip", body=body, **credentials)
    else:
        sha = args.get("commit_sha", "HEAD")
        if not re.fullmatch(r"HEAD|[a-fA-F0-9]{4,64}", sha):
            raise SyncError("Commit reference must be HEAD or a hexadecimal SHA.")
        body = head_report(root, args.get("summary", ""), args.get("interface_changes", []), sha, branch)
        result = api_request(server, "/api/team/commits", body=body, **credentials)
    return result, json.dumps(result, ensure_ascii=False)


def error_response(identifier, code, message):
    return {"jsonrpc": "2.0", "id": identifier, "error": {"code": code, "message": message}}


def dispatch(request, protocol: str):
    if (not isinstance(request, dict) or request.get("jsonrpc") != "2.0"
            or not isinstance(request.get("method"), str)):
        return error_response(None, -32600, "Invalid request"), protocol
    if "id" not in request:
        return None, protocol
    identifier = request["id"]
    if identifier is not None and not (isinstance(identifier, str) or type(identifier) is int):
        return error_response(None, -32600, "Invalid request"), protocol
    method = request["method"]
    params = request.get("params", {})
    if not isinstance(params, dict):
        return error_response(identifier, -32602, "Invalid params"), protocol
    if method == "initialize":
        offered = params.get("protocolVersion")
        protocol = offered if offered in VERSIONS else VERSIONS[0]
        result = {"protocolVersion": protocol, "capabilities": {"tools": {}},
                  "serverInfo": {"name": "teamsync", "version": "0.4.0"}}
    elif method == "ping":
        result = {}
    elif method == "tools/list":
        result = {"tools": TOOLS}
    elif method == "tools/call":
        name, args = params.get("name"), params.get("arguments", {})
        if not isinstance(name, str) or not isinstance(args, dict):
            return error_response(identifier, -32602, "Invalid params"), protocol
        try:
            structured, message = call_tool(name, args)
            if not isinstance(message, str):
                raise SyncError("Invalid TeamSync response.")
            result = {"content": [{"type": "text", "text": message}]}
            if protocol in VERSIONS[:2]:
                result["structuredContent"] = structured
        except (SyncError, OSError, ValueError, KeyError, RuntimeError):
            result = {"content": [{"type": "text", "text": "Unable to complete the TeamSync tool call."}],
                      "isError": True}
    else:
        return error_response(identifier, -32601, "Method not found"), protocol
    return {"jsonrpc": "2.0", "id": identifier, "result": result}, protocol


def main() -> None:
    sys.stdin.reconfigure(encoding="utf-8")
    sys.stdout.reconfigure(encoding="utf-8")
    protocol = VERSIONS[0]
    for line in sys.stdin:
        try:
            request = json.loads(line)
        except ValueError:
            response = error_response(None, -32700, "Parse error")
        else:
            response, protocol = dispatch(request, protocol)
        if response is not None:
            print(json.dumps(response, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    main()
