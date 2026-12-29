# Starts Gauge in desktop development mode directly via Vite + Cargo,
# bypassing the JS `@tauri-apps/cli` N-API wrapper (which can exit silently under Bun on Windows).
#
# Usage (from C:\gauge):
#   .\scripts\dev.ps1             # Live Vite HMR + Cargo debug app (standard user)
#   .\scripts\dev.ps1 -Admin      # Launches elevated as Administrator (live ETW + live WFP blocking!)
#   .\scripts\dev.ps1 -Embedded   # Pure Cargo using the prebuilt dist/ bundle (no Vite/Bun needed)

param(
    [switch]$Embedded,
    [switch]$Admin
)

$ErrorActionPreference = "Stop"
$repoRoot = Split-Path -Parent $PSScriptRoot

# If -Admin was requested and this shell is not elevated yet, relaunch elevated cleanly.
if ($Admin) {
    $isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
        [Security.Principal.WindowsBuiltInRole]::Administrator
    )
    if (-not $isAdmin) {
        $argList = @("-NoExit", "-ExecutionPolicy", "Bypass", "-File", "`"$PSCommandPath`"")
        if ($Embedded) { $argList += "-Embedded" }
        Write-Host "Requesting Windows Administrator elevation for live ETW + WFP enforcement..." -ForegroundColor Cyan
        Start-Process -FilePath "powershell.exe" -Verb RunAs -ArgumentList $argList
        exit 0
    }
}

# Closing the window keeps Gauge in the tray, and Windows won't let Cargo replace a running .exe.
if (Get-Process -Name "gauge" -ErrorAction SilentlyContinue) {
    Write-Warning "Gauge is still running next to the clock. Right-click its icon, choose Quit Gauge, then run this again."
    exit 1
}

Push-Location $repoRoot

$viteProc = $null
try {
    # 1. Load MSVC linker + Windows SDK paths if not already in this terminal
    if (-not (Get-Command link.exe -ErrorAction SilentlyContinue)) {
        & (Join-Path $PSScriptRoot "vs-env.ps1")
    }

    if ($Embedded) {
        Write-Host "Launching Gauge (embedded dist/ bundle via Cargo)..." -ForegroundColor Cyan
        cargo run -p gauge --features custom-protocol
        exit $LASTEXITCODE
    }

    # 2. Start Vite dev server on http://localhost:1420 for live UI hot-reload
    #    Resolve `bun.exe` explicitly so Windows doesn't pick an extensionless npm shim.
    $bunExe = (Get-Command bun.exe -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty Source)
    if (-not $bunExe -and (Test-Path -LiteralPath "$env:USERPROFILE\.bun\bin\bun.exe")) {
        $bunExe = "$env:USERPROFILE\.bun\bin\bun.exe"
    }
    if (-not $bunExe) {
        Write-Warning "bun.exe not found on PATH; falling back to prebuilt dist/ bundle..."
        cargo run -p gauge --features custom-protocol
        exit $LASTEXITCODE
    }

    Write-Host "Starting Vite dev server on http://localhost:1420 ..." -ForegroundColor Cyan
    $viteProc = Start-Process -FilePath $bunExe -ArgumentList "run", "dev" -WorkingDirectory $repoRoot -PassThru -NoNewWindow

    $ready = $false
    for ($i = 0; $i -lt 32; $i++) {
        if ($viteProc.HasExited) {
            Write-Warning "Vite exited early (code $($viteProc.ExitCode)). Falling back to prebuilt dist/ bundle..."
            cargo run -p gauge --features custom-protocol
            exit $LASTEXITCODE
        }
        try {
            $tcp = New-Object System.Net.Sockets.TcpClient
            $tcp.Connect("127.0.0.1", 1420)
            $tcp.Close()
            $ready = $true
            break
        } catch {
            Start-Sleep -Milliseconds 250
        }
    }

    if ($ready) {
        Write-Host "Vite is ready! Compiling & launching Gauge desktop window..." -ForegroundColor Green
    } else {
        Write-Warning "Vite hasn't opened port 1420 yet; launching Cargo anyway..."
    }

    # 3. Compile & launch the Tauri Rust app directly (loads http://localhost:1420 in debug mode)
    cargo run -p gauge
    $exitCode = $LASTEXITCODE

    # 4. If the user clicked "Run as Administrator" inside Gauge, the non-elevated instance exits
    #    while the newly elevated `gauge.exe` is still launching and needs Vite on localhost:1420!
    Start-Sleep -Milliseconds 1200
    $elevatedGauge = Get-Process -Name "gauge" -ErrorAction SilentlyContinue
    if ($elevatedGauge) {
        Write-Host "Elevated Gauge window is running — keeping Vite alive until Gauge closes (Ctrl+C to stop)..." -ForegroundColor Green
        while (Get-Process -Name "gauge" -ErrorAction SilentlyContinue) {
            Start-Sleep -Milliseconds 500
        }
    }

    exit $exitCode
} finally {
    if ($null -ne $viteProc -and -not $viteProc.HasExited) {
        Stop-Process -Id $viteProc.Id -Force -ErrorAction SilentlyContinue
    }
    Pop-Location
}
