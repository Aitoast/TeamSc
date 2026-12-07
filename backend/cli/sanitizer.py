"""Extract boundary metadata from a Git patch without forwarding source lines."""

import ast
import re
from pathlib import PurePosixPath, PureWindowsPath


SECRET = re.compile(
    r"(?i)\b(?:sk-[a-z0-9_-]+|gh[pousr]_[a-z0-9_]+|github_pat_[a-z0-9_]+|"
    r"(?:AKIA|ASIA)[A-Z0-9]{12,}|xox[baprs]-[a-z0-9-]+|"
    r"eyJ[a-z0-9_-]+\.[a-z0-9_-]+\.[a-z0-9_-]+|"
    r"bearer\s+\S+|(?:password|secret|api[_ -]?key|token)\s*[:=]\s*\S+)|"
    r"\b[a-f0-9]{32,}\b|"
    r"(?-i:\b(?=[A-Za-z0-9_-]{32,}\b)(?=[A-Za-z0-9_-]*[A-Z])(?=[A-Za-z0-9_-]*[a-z])"
    r"(?=[A-Za-z0-9_-]*[0-9])[A-Za-z0-9_-]+\b)|[\w.+-]+@[\w.-]+\.[a-z]{2,}"
)
PRIVATE = re.compile(r"(?i)\.ai_internal|\.teamsync_(?:auth|profiles)|ai_internal_delta|"
                     r"(?:team|(?:teams|users)[/\\][a-z0-9_-]+)[/\\]\d{4}-\d{2}-\d{2}[/\\]v\d+")
LITERAL = re.compile(r'''("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\\n])*`)''')
IDENTIFIER = re.compile(r"[A-Za-z][A-Za-z0-9_]{0,63}")
ROUTE = re.compile(r"/(?:[A-Za-z0-9_-]+|\{[A-Za-z][A-Za-z0-9_]*\})(?:/(?:[A-Za-z0-9_-]+|\{[A-Za-z][A-Za-z0-9_]*\}))*"
                   r"/?")
VERBS = "GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS"
CAUTION = re.compile(r"^\s*(?:(?:\#|//|/\*|\*|<!--)\s*)?(?:CAUTION|주의)\s*[:：]\s*(.+)$", re.IGNORECASE)


def safe_repo_path(value: str) -> bool:
    parts = value.split("/")
    lowered = [part.casefold() for part in parts]
    return not (
        re.search(r'[\\:<>"|?*\x00-\x1f\x7f]', value) or PRIVATE.search(value) or SECRET.search(value)
        or lowered[0] == "users" or lowered[:2] in (["workspace", "users"], ["workspace", "teams"])
        or any(part in {"", ".", ".."} or part.endswith((".", " "))
               or lower in {".git", ".chat_history.jsonl", ".env"}
               or lower.startswith((".teamsync", ".env."))
               or PureWindowsPath(part).is_reserved() for part, lower in zip(parts, lowered))
    )


def boundary_note(value: str) -> str:
    """Keep one explicit prose line. Strip literals and discard code-like statements."""
    lines = value.splitlines()
    line = lines[0].strip() if lines else ""
    if (not line or PRIVATE.search(line) or "PRIVATE KEY" in line.upper()
            or re.search(r"https?://|\b(?:password|secret|api[_ -]?key|token|credential)\b\s*[:=]", line, re.I)):
        return ""
    line = LITERAL.sub("[redacted]", line)
    line = SECRET.sub("[redacted]", line)
    if (re.search(r"""[=;{}<>"`\\]|\w\(|\)\s*[:.]|\[\s*\d+\s*\]|(?<!\w)'|'(?!\w)""", line)
            or re.match(r"^(?:return|import|from|raise|await|yield|if|for|while|assert|throw|new)\b", line, re.I)):
        return ""
    return "".join(character for character in line if character.isprintable())[:240].strip()


def _name(name: str) -> str:
    return name if IDENTIFIER.fullmatch(name) and not SECRET.search(name) else ""


def _route(path: str) -> str:
    return path if (path == "/" or ROUTE.fullmatch(path)) and not (PRIVATE.search(path) or SECRET.search(path)) else ""


def _type(node: ast.AST | None) -> str:
    if isinstance(node, ast.Name):
        return _name(node.id)
    if isinstance(node, ast.Attribute):
        parent, name = _type(node.value), _name(node.attr)
        return f"{parent}.{name}" if parent and name else ""
    if isinstance(node, ast.Subscript):
        base, item = _type(node.value), _type(node.slice)
        return f"{base}[{item}]" if base and item else base
    if isinstance(node, ast.Tuple):
        items = [_type(item) for item in node.elts]
        return ", ".join(items) if all(items) else ""
    if isinstance(node, ast.BinOp) and isinstance(node.op, ast.BitOr):
        left, right = _type(node.left), _type(node.right)
        return f"{left} | {right}" if left and right else ""
    return ""


def _python_signature(line: str, *, schema: bool) -> str:
    decorator = re.match(r"^@[\w.]+\.(" + VERBS + r")\(", line, re.I)
    if decorator:
        match = re.match(r"""\s*(?:path\s*=\s*)?(['"])([^'"]+)\1""", line[decorator.end():])
        route = _route(match[2]) if match else ""
        return f"{decorator[1].upper()} {route}" if route else ""
    declaration = re.match(r"^((?:async\s+)?def|class)\s+([A-Za-z]\w*)\b", line)
    schema_field = schema and re.match(r"^(?: {4}|\t)([A-Za-z]\w*)\s*:\s*([A-Za-z][A-Za-z0-9_]*)\b", line)
    if not declaration:
        if schema_field and _name(schema_field[1]) and _name(schema_field[2]):
            return f"field {schema_field[1]}: {schema_field[2]}"
        return ""
    kind, name = declaration[1], _name(declaration[2])
    if not name:
        return ""
    try:
        node = ast.parse(line + (" pass" if line.endswith(":") else "")).body[0]
    except (SyntaxError, IndexError, ValueError):
        return f"{kind} {name}"
    if isinstance(node, ast.ClassDef):
        bases = ", ".join(filter(None, (_type(base) for base in node.bases)))
        return f"class {name}({bases})" if bases else f"class {name}"
    if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
        return ""
    signature = node.args
    positional = signature.posonlyargs + signature.args
    optional = {arg.arg for arg in positional[len(positional) - len(signature.defaults):]}
    optional.update(arg.arg for arg, default in zip(signature.kwonlyargs, signature.kw_defaults) if default is not None)
    args = []
    for group, prefix in ((positional, ""), ([signature.vararg], "*"),
                          (signature.kwonlyargs, ""), ([signature.kwarg], "**")):
        for arg in group:
            if arg is None or not _name(arg.arg):
                continue
            annotation = _type(arg.annotation)
            args.append(f"{prefix}{arg.arg}" + (f": {annotation}" if annotation else "")
                        + (" = ..." if arg.arg in optional else ""))
    returns = _type(node.returns)
    return f"{kind} {name}({', '.join(args)})" + (f" -> {returns}" if returns else "")


def _ts_type(text: str) -> str:
    match = re.match(r"^\s*([A-Za-z]\w*(?:\.[A-Za-z]\w*)*)(\[\])?(?=\s*(?:[|&,)=;{]|$))", text)
    if (not match or match[1] in {"true", "false", "null", "typeof"}
            or not all(_name(part) for part in match[1].split("."))):
        return ""
    return match[1] + (match[2] or "")


def _ts_parameters(text: str) -> tuple[list[str], str]:
    text = LITERAL.sub("0", text).lstrip()
    if not text.startswith("("):
        return [], ""
    delimiters = {"(": ")", "[": "]", "{": "}", "<": ">"}
    stack, parameters = [")"], []
    start = 1
    for index, char in enumerate(text[1:], start=1):
        if char in "'`\"/":
            return [], ""
        if char in delimiters:
            stack.append(delimiters[char])
        elif len(stack) == 1 and char in {",", ")"}:
            parameter = re.fullmatch(r"\s*(\.\.\.)?([A-Za-z]\w*)\s*(\?)?\s*(?::\s*([^=]+))?(=.*)?",
                                     text[start:index])
            if parameter and _name(parameter[2]):
                annotation = _ts_type(parameter[4] or "")
                parameters.append((parameter[1] or "") + parameter[2] + (parameter[3] or "")
                                  + (f": {annotation}" if annotation else ""))
            start = index + 1
            if char == ")":
                suffix = text[start:].lstrip()
                return parameters, _ts_type(suffix[1:]) if suffix.startswith(":") else ""
        elif char == stack[-1]:
            stack.pop()
    return [], ""


def _signature(path: str, line: str, *, schema: bool = False) -> str:
    file = PurePosixPath(path)
    contract = is_contract(path)
    if file.suffix == ".py" or contract:
        signature = _python_signature(line, schema=schema)
        if signature:
            return signature
    if file.suffix in {".ts", ".tsx", ".js", ".jsx", ".mjs", ".mts"} or contract:
        export = re.match(r"^export\s+(?:declare\s+)?(?:async\s+)?(interface|type|function|const)\s+([A-Za-z]\w*)", line)
        if export and _name(export[2]):
            kind, name = export[1], export[2]
            if kind != "function":
                marker = {"interface": "extends", "type": "=", "const": ":"}[kind]
                suffix = line[export.end():].lstrip()
                annotation = _ts_type(suffix[len(marker):]) if suffix.startswith(marker) else ""
                return f"export {kind} {name}" + (f" {marker} {annotation}" if annotation else "")
            parameters, returns = _ts_parameters(line[export.end():])
            return f"export function {name}({', '.join(parameters)})" + (f": {returns}" if returns else "")
    if contract:
        match = re.match(r"^\s*[#* `-]*(" + VERBS + r")\s+([^\s`*)]+)", line, re.I)
        route = _route(match[2]) if match else ""
        if route:
            return f"{match[1].upper()} {route}"
    return ""


def is_contract(path: str) -> bool:
    file = PurePosixPath(path.casefold())
    return "contracts" in file.parts[:-1] or file.name.startswith(("openapi.", "api_contract."))


def boundary_interface(change: str) -> str:
    match = re.fullmatch(r"([+-]) (.+) \(([^()]+)\)", change)
    if match and safe_repo_path(match[3]):
        sign, signature, path = match.groups()
        if signature.startswith(("class ", "def ", "async def ")):
            signature += ":"
        field = re.fullmatch(r"field ([A-Za-z]\w*): ([A-Za-z]\w*)", signature)
        if field and _name(field[1]) and _name(field[2]):
            return f"{sign} field {field[1]}: {field[2]} ({path})"
        declaration = _signature(path, signature)
        route = re.fullmatch(r"(" + VERBS + r") (\S+)", signature)
        if route and _route(route[2]):
            declaration = f"{route[1]} {route[2]}"
        return f"{sign} {declaration} ({path})" if declaration else ""
    contract = re.fullmatch(r"Contract updated \(([^()]+)\)", change)
    if contract and safe_repo_path(contract[1]) and is_contract(contract[1]):
        return change
    route = re.match(r"^(" + VERBS + r")\s+(\S+)(?:\s+(.*))?$", change, re.I)
    if route and _route(route[2]):
        detail = boundary_note(route[3] or "")
        return f"{route[1].upper()} {route[2]}" + (f" {detail}" if detail else "")
    return boundary_note(change)


def _schema_class(line: str) -> bool:
    return bool(re.match(r"^class [A-Za-z]\w*(?:Request|Response|Schema)\b", line)
                or re.match(r"^class [A-Za-z]\w*\([^)]*\b(?:BaseModel|TypedDict)\b", line))


def _patch_path(value: str) -> str:
    value = value.split("\t", 1)[0]
    if value.startswith('"'):
        try:
            value = ast.literal_eval(value)
            try:
                value = value.encode("latin-1").decode("utf-8")
            except (UnicodeError, AttributeError):
                pass
        except (SyntaxError, ValueError):
            return ""
    value = value.removeprefix("a/") if value.startswith("a/") else value.removeprefix("b/")
    return value if safe_repo_path(value) else ""


def sanitize_diff(patch: str) -> dict[str, list[str]]:
    """Return Git paths, reconstructed public signatures, and explicit caution notes."""
    paths, interfaces, cautions = {}, {}, {}
    old = new = ""
    in_hunk = False
    schema = {"+": False, "-": False}
    for line in patch.splitlines():
        if line.startswith("diff --git "):
            in_hunk = False
            header = line.removeprefix("diff --git ")
            match = re.fullmatch(r'("(?:[^"\\]|\\.)*") ("(?:[^"\\]|\\.)*")', header)
            split = header.rsplit(" b/", 1)
            sides = match.groups() if match else (split[0], f"b/{split[1]}") if len(split) == 2 else ()
            old = _patch_path(sides[0]) if len(sides) == 2 else ""
            new = _patch_path(sides[1]) if len(sides) == 2 else ""
            paths.update((path, None) for path in (old, new) if path)
        elif line.startswith("@@"):
            in_hunk = True
            anchor = line.split("@@", 2)[-1].lstrip()
            schema = dict.fromkeys(schema, _schema_class(anchor))
        elif not in_hunk and line.startswith(("--- ", "+++ ")):
            path = _patch_path(line[4:])
            if line.startswith("--- "):
                old = path
            else:
                new = path
            if path:
                paths[path] = None
        elif in_hunk and line.startswith(("+", "-", " ")):
            sign, source = line[0], line[1:].rstrip()
            if source and not source[0].isspace() and not source.startswith(("#", "@")):
                for side in schema if sign == " " else (sign,):
                    schema[side] = _schema_class(source)
            if sign == " ":
                continue
            path = new if sign == "+" else old
            if not path:
                continue
            signature = _signature(path, source, schema=schema[sign])
            if signature:
                interfaces[f"{sign} {signature} ({path})"] = None
            caution = CAUTION.match(source)
            if caution and sign == "+":
                note = boundary_note(caution[1].removesuffix("-->").removesuffix("*/").strip())
                if note:
                    cautions[note] = None
    interfaces = {entry: None for entry in interfaces
                  if (("-" if entry[0] == "+" else "+") + entry[1:]) not in interfaces}
    for path in paths:
        if is_contract(path) and not any(change.endswith(f"({path})") for change in interfaces):
            interfaces[f"Contract updated ({path})"] = None
    return {"touched_files": list(paths), "interface_changes": list(interfaces), "cautions": list(cautions)}
