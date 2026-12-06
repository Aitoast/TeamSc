$ErrorActionPreference = 'Stop'

$launcherDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$sourcePath = Join-Path $launcherDir 'teamsync_cli_launcher.cs'
$outputPath = Join-Path $launcherDir 'teamsync_cli_launcher.exe'

$cscCandidates = @(
    'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe',
    'C:\Windows\Microsoft.NET\Framework\v4.0.30319\csc.exe'
)
$csc = $cscCandidates | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $csc) {
    throw 'Could not locate Windows .NET Framework csc.exe compiler.'
}

& $csc /nologo /optimize+ /target:exe "/out:$outputPath" $sourcePath
if ($LASTEXITCODE -ne 0) {
    exit $LASTEXITCODE
}

Write-Output "Built: $outputPath"
