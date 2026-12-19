# Run from PowerShell with the installed Windows desktop runtime.
param([Parameter(Mandatory = $true)][string]$InstallDir)
$ErrorActionPreference = 'Stop'
$exe = Join-Path $InstallDir 'DeepSeek Harness.exe'
$runtime = Join-Path $InstallDir 'resources\app.asar\dsh'
if (!(Test-Path -LiteralPath $exe -PathType Leaf)) { throw "Missing DeepSeek Harness.exe in $InstallDir" }
$oldMode = $env:ELECTRON_RUN_AS_NODE
$oldRuntime = $env:DSH_INSTALL_DIR
$oldHome = $env:DSH_HOME
$oldMemory = $env:BETTER_TASK_CONTROL_MEMORY_FILE
$env:ELECTRON_RUN_AS_NODE = '1'
$env:DSH_INSTALL_DIR = $runtime
$env:DSH_HOME = Join-Path ([IO.Path]::GetTempPath()) ("dsh-offline-" + [guid]::NewGuid().ToString('N'))
$env:BETTER_TASK_CONTROL_MEMORY_FILE = Join-Path $env:DSH_HOME 'memo.json'
Push-Location (Split-Path -Parent $PSScriptRoot)
try {
    $version = & $exe --expose-internals -p "require(process.env.DSH_INSTALL_DIR + '/package.json').version" | Out-String
    if ($LASTEXITCODE -ne 0) { throw 'Unable to read the DSH runtime version.' }
    Write-Output ("DSH " + $version.Trim())
    foreach ($file in Get-ChildItem -LiteralPath . -File -Filter '*.js') {
        & $exe --check $file.FullName | Out-Host
        if ($LASTEXITCODE -ne 0) { throw "Syntax check failed for $($file.Name)" }
    }
    $unitTests = (Get-ChildItem -LiteralPath .\tests -File -Filter '*.test.js').FullName
    & $exe --expose-internals --test @unitTests | Out-Host
    if ($LASTEXITCODE -ne 0) { throw 'Unit tests failed.' }
    foreach ($suite in 'loop.cjs','cleanup.cjs','paused-input.cjs','regressions.cjs','usage-loop.cjs','balance-loop.cjs') {
        & $exe --expose-internals (Join-Path $PSScriptRoot $suite) | Out-Host
        if ($LASTEXITCODE -ne 0) { throw "Failed suite $suite" }
    }
    Write-Output 'All offline tests passed.'
} finally {
    Pop-Location
    $env:ELECTRON_RUN_AS_NODE = $oldMode
    $env:DSH_INSTALL_DIR = $oldRuntime
    $env:DSH_HOME = $oldHome
    $env:BETTER_TASK_CONTROL_MEMORY_FILE = $oldMemory
}
