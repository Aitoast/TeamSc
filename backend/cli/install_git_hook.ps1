param([string]$Repository = '.')

$ErrorActionPreference = 'Stop'
$hookPath = & git -C $Repository rev-parse --path-format=absolute --git-path hooks/post-commit
if ($LASTEXITCODE -ne 0 -or -not $hookPath) {
    throw 'Could not locate the post-commit hook for this Git repository.'
}
if (Test-Path -LiteralPath $hookPath) {
    throw 'A post-commit hook already exists. Keep it and integrate TeamSync manually.'
}

$syncScript = (Join-Path $PSScriptRoot 'teamsync_sync.py').Replace('\', '/')
$escapedQuote = "'" + '"' + "'" + '"' + "'"
$syncScript = $syncScript.Replace("'", $escapedQuote)
$scriptBody = @'
#!/bin/sh
# TeamSync AI post-commit hook
[ -n "${TEAMSYNC_SYNC_TOKEN:-${TEAMSYNC_AUTH_TOKEN:-${TEAMSYNC_SYNC_USER:-${TEAMSYNC_USER_ID:-}}}}" ] || exit 0
commit_sha=$(git rev-parse --verify HEAD) || exit 0
branch=$(git symbolic-ref --quiet --short HEAD) || branch=HEAD
"${TEAMSYNC_SYNC_PYTHON:-python}" '__TEAMSYNC_SCRIPT__' push-commit --commit-sha "$commit_sha" --branch "$branch" </dev/null >/dev/null 2>&1 &
exit 0
'@
$scriptBody = $scriptBody.Replace('__TEAMSYNC_SCRIPT__', $syncScript).Replace("`r`n", "`n")
$hookDir = Split-Path -Parent $hookPath
[void][System.IO.Directory]::CreateDirectory($hookDir)
$temporary = Join-Path $hookDir ([System.IO.Path]::GetRandomFileName())
try {
    [System.IO.File]::WriteAllText($temporary, $scriptBody + "`n", [System.Text.UTF8Encoding]::new($false))
    if ($env:OS -ne 'Windows_NT') {
        & chmod u+x -- $temporary
        if ($LASTEXITCODE -ne 0) { throw 'Could not make the hook executable.' }
    }
    [System.IO.File]::Move($temporary, $hookPath)
} finally {
    [System.IO.File]::Delete($temporary)
}
Write-Output "Installed TeamSync post-commit hook at $hookPath"
