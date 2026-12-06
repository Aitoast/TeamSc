$ErrorActionPreference = 'Stop'
$projectRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\..')).Path
Push-Location -LiteralPath $projectRoot
try {
    & python -m backend.bridge.local_bridge
    exit $LASTEXITCODE
} finally {
    Pop-Location
}
