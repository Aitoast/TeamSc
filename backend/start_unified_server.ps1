param(
    [string]$BindAddress = '127.0.0.1',
    [ValidateRange(1, 65535)]
    [int]$Port = 8000
)

$ErrorActionPreference = 'Stop'
$projectRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
Push-Location -LiteralPath $projectRoot
try {
    & python -m uvicorn backend.app.main:app --host $BindAddress --port $Port --no-proxy-headers
    exit $LASTEXITCODE
} finally {
    Pop-Location
}
