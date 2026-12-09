[CmdletBinding()]
param([string]$Token)

$ErrorActionPreference = 'Stop'
$python = Get-Command python.exe -CommandType Application -ErrorAction SilentlyContinue |
    Where-Object { $_.Source -notlike '*\WindowsApps\python.exe' } |
    Select-Object -First 1
if (-not $python) {
    throw 'Install Python 3.11 or newer and add python to PATH.'
}
& $python.Source -c 'import sys; sys.exit(sys.version_info < (3, 11))'
if ($LASTEXITCODE -ne 0) {
    throw 'Install Python 3.11 or newer and add python to PATH.'
}
$aside = Get-Command aside.exe -CommandType Application -ErrorAction SilentlyContinue |
    Select-Object -First 1
if (-not $aside) {
    throw 'Install the Aside CLI from Aside > Settings > Developer and reopen PowerShell.'
}
& $aside.Source --version
if ($LASTEXITCODE -ne 0) {
    throw 'Check the Aside CLI installation in Aside > Settings > Developer.'
}

if (-not $PSBoundParameters.ContainsKey('Token')) {
    $random = [byte[]]::new(32)
    $generator = [Security.Cryptography.RandomNumberGenerator]::Create()
    try {
        $generator.GetBytes($random)
    } finally {
        $generator.Dispose()
    }
    $Token = [BitConverter]::ToString($random).Replace('-', '').ToLowerInvariant()
}
if ($Token -cnotmatch '\A[A-Za-z0-9._~+/-]{16,}=*\z') {
    throw 'Token must be a Bearer token with at least 16 characters before optional padding.'
}

$directory = Join-Path $env:LOCALAPPDATA 'aside-bridge'
$null = New-Item -ItemType Directory -Force -Path $directory
$bridge = Join-Path $directory 'aside_bridge.py'
$envFile = Join-Path $directory 'bridge.env'
$runner = Join-Path $directory 'run-bridge.ps1'
$taskName = 'AsideBridge'
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$sid = $identity.User.Value
$task = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
if ($task -and $task.State -eq 'Running') {
    Stop-ScheduledTask -InputObject $task
}
$existingBridges = Get-CimInstance Win32_Process -Filter "Name='python.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -like '*aside_bridge.py*' }
if ($existingBridges) {
    foreach ($proc in $existingBridges) {
        Stop-Process -Id $proc.ProcessId -Force -ErrorAction SilentlyContinue
    }
    for ($wait = 0; $wait -lt 10; $wait++) {
        $remaining = Get-CimInstance Win32_Process -Filter "Name='python.exe'" -ErrorAction SilentlyContinue |
            Where-Object { $_.CommandLine -like '*aside_bridge.py*' }
        if (-not $remaining) {
            break
        }
        Start-Sleep -Milliseconds 500
    }
}

$source = if ($PSScriptRoot) { Join-Path $PSScriptRoot 'aside_bridge.py' }
if ($source -and (Test-Path -LiteralPath $source)) {
    if ($source -ne $bridge) {
        Copy-Item -LiteralPath $source -Destination $bridge -Force
    }
} else {
    $sourceUrl = 'https://raw.githubusercontent.com/jasonkeung/jasonkeung/main/projects/mcp/aside-bridge/aside_bridge.py'
    Invoke-WebRequest -UseBasicParsing -Uri $sourceUrl -OutFile $bridge
}

$temporaryEnv = Join-Path $directory ([Guid]::NewGuid().ToString() + '.tmp')
try {
    $null = New-Item -ItemType File -Path $temporaryEnv
    & icacls $temporaryEnv /inheritance:r /grant:r "*${sid}:(F)" | Out-Null
    if ($LASTEXITCODE -ne 0) {
        throw 'Could not restrict bridge.env access to the current user.'
    }
    Set-Content -LiteralPath $temporaryEnv -Value "ASIDE_BRIDGE_TOKEN=$Token" -Encoding ASCII
    if (Test-Path -LiteralPath $envFile) {
        Remove-Item -LiteralPath $envFile -Force
    }
    Move-Item -LiteralPath $temporaryEnv -Destination $envFile
} finally {
    if (Test-Path -LiteralPath $temporaryEnv) {
        Remove-Item -LiteralPath $temporaryEnv -Force
    }
}

@'
param([string]$PythonExe, [string]$AsideExe)

$ErrorActionPreference = 'Stop'
$entry = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'bridge.env') -Raw
$prefix = 'ASIDE_BRIDGE_TOKEN='
if (-not $entry.StartsWith($prefix, [StringComparison]::Ordinal)) {
    throw 'Invalid bridge.env'
}
$env:ASIDE_BRIDGE_TOKEN = $entry.Substring($prefix.Length).TrimEnd([char[]]"`r`n")
$env:ASIDE_BRIDGE_BIN = $AsideExe
& $PythonExe (Join-Path $PSScriptRoot 'aside_bridge.py')
exit $LASTEXITCODE
'@ | Set-Content -LiteralPath $runner -Encoding ASCII

$firewallCommand = 'New-NetFirewallRule -Name AsideBridge-8787 -DisplayName AsideBridge-8787 -Direction Inbound -Action Allow -Protocol TCP -LocalPort 8787'
$principal = [Security.Principal.WindowsPrincipal]::new($identity)
if ($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    if (-not (Get-NetFirewallRule -Name 'AsideBridge-8787' -ErrorAction SilentlyContinue)) {
        $null = New-NetFirewallRule -Name 'AsideBridge-8787' -DisplayName 'AsideBridge-8787' -Direction Inbound -Action Allow -Protocol TCP -LocalPort 8787
    }
} else {
    Write-Host "To allow remote connections, run in elevated PowerShell:`n$firewallCommand"
}

$arguments = '-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "{0}" -PythonExe "{1}" -AsideExe "{2}"' -f $runner, $python.Source, $aside.Source
$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $arguments -WorkingDirectory $directory
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $identity.Name
$taskPrincipal = New-ScheduledTaskPrincipal -UserId $identity.Name -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
$null = Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Principal $taskPrincipal -Settings $settings -Force
Start-ScheduledTask -TaskName $taskName

$healthy = $false
for ($attempt = 0; $attempt -lt 15; $attempt++) {
    try {
        $health = Invoke-RestMethod -Uri 'http://127.0.0.1:8787/health' -Headers @{ Authorization = "Bearer $Token" } -TimeoutSec 3
        if ($health.status -eq 'ok') {
            $healthy = $true
            break
        }
    } catch {
        Start-Sleep -Seconds 1
    }
}
if (-not $healthy) {
    throw 'The AsideBridge task was registered, but the authenticated health check failed. Check its status in Task Scheduler.'
}
Write-Host "Aside CLI version: $($health.aside_version)"
Write-Host "Executor bridge token: $Token"
