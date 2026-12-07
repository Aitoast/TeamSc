param(
    [string]$Repository = '.',
    [string]$ServerUrl = 'http://127.0.0.1:8000',
    [ValidatePattern('^[a-z0-9][a-z0-9_-]{0,31}$')]
    [string]$TeamId = 'default',
    [ValidatePattern('^[a-z0-9_-]{1,32}$')]
    [string]$UserId,
    [string]$Python = 'python',
    [switch]$InstallGitHook
)

$ErrorActionPreference = 'Stop'
$server = $null
if (-not [uri]::TryCreate($ServerUrl, [System.UriKind]::Absolute, [ref]$server) -or
    $server.Scheme -notin @('http', 'https') -or -not $server.Host -or
    $server.UserInfo -or $server.Query -or $server.Fragment) {
    throw 'Use an HTTP(S) server URL without embedded credentials, query parameters, or fragments.'
}
$repoRoot = & git -C $Repository rev-parse --show-toplevel
if ($LASTEXITCODE -ne 0 -or -not $repoRoot) {
    throw 'Could not locate the Git repository.'
}
$pythonPath = (Get-Command -Name $Python -CommandType Application | Select-Object -First 1).Source
$packageRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../..')).Path
$repoRoot = $repoRoot.Replace('\', '/')
$pythonPath = $pythonPath.Replace('\', '/')
$packageRoot = $packageRoot.Replace('\', '/')
$configuration = [ordered]@{
    TEAMSYNC_SERVER_URL = $ServerUrl
    TEAMSYNC_TEAM_ID = $TeamId
    TEAMSYNC_REPO_ROOT = $repoRoot
    PYTHONPATH = $packageRoot
}
if ($UserId) {
    $configuration['TEAMSYNC_USER_ID'] = $UserId
}

$mcp = [ordered]@{
    mcpServers = [ordered]@{
        teamsync = [ordered]@{
            command = $pythonPath
            args = @('-m', 'backend.mcp.teamsync_mcp')
            env = $configuration
        }
    }
}
Write-Output '# Claude Code .mcp.json, Cursor .cursor/mcp.json, and Antigravity MCP raw config'
$mcp | ConvertTo-Json -Depth 10

Write-Output ''
Write-Output '# Codex config.toml'
Write-Output '[mcp_servers.teamsync]'
Write-Output ('command = ' + (ConvertTo-Json -InputObject $pythonPath -Compress))
Write-Output 'args = ["-m", "backend.mcp.teamsync_mcp"]'
Write-Output 'env_vars = ["TEAMSYNC_AUTH_TOKEN", "TEAMSYNC_USER_ID"]'
Write-Output '[mcp_servers.teamsync.env]'
foreach ($entry in $configuration.GetEnumerator()) {
    Write-Output ($entry.Key + ' = ' + (ConvertTo-Json -InputObject $entry.Value -Compress))
}

function Quote-ShellArgument([string]$Value) {
    $escapedQuote = "'" + '"' + "'" + '"' + "'"
    return "'" + $Value.Replace("'", $escapedQuote) + "'"
}
$syncScript = (Join-Path $PSScriptRoot 'teamsync_sync.py').Replace('\', '/')
$commandArgs = @($pythonPath, $syncScript, 'hook-pre-edit', '--claude-json', '--repo', $repoRoot,
                 '--server', $ServerUrl, '--team', $TeamId)
if ($UserId) {
    $commandArgs += @('--user', $UserId)
}
$hookCommand = ($commandArgs | ForEach-Object { Quote-ShellArgument $_ }) -join ' '
$hooks = @{
    hooks = @{
        PreToolUse = @(@{
            matcher = 'Edit|Write|MultiEdit'
            hooks = @(@{type = 'command'; command = $hookCommand; timeout = 15})
        })
    }
}
Write-Output ''
Write-Output '# Claude Code .claude/settings.json PreToolUse hook'
$hooks | ConvertTo-Json -Depth 10
Write-Output '# Set TEAMSYNC_AUTH_TOKEN in the client environment for authenticated access.'

if ($InstallGitHook) {
    & (Join-Path $PSScriptRoot 'install_git_hook.ps1') -Repository $repoRoot
}
