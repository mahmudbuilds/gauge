# Starts Gauge in desktop development mode directly via Vite + Cargo,
# bypassing the JS `@tauri-apps/cli` N-API wrapper (which can exit silently under Bun on Windows).
#
# Usage (from C:\gauge):
#   .\scripts\dev.ps1             # Live Vite HMR + Cargo debug app
#   .\scripts\dev.ps1 -Embedded   # Pure Cargo using the prebuilt dist/ bundle (no Vite/Bun needed)

param(
    [switch]$Embedded
)

$ErrorActionPreference = "Stop"
$repoRoot = Split-Path -Parent $PSScriptRoot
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
    exit $LASTEXITCODE
} finally {
    if ($null -ne $viteProc -and -not $viteProc.HasExited) {
        Stop-Process -Id $viteProc.Id -Force -ErrorAction SilentlyContinue
    }
    Pop-Location
}
