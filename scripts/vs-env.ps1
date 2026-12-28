# Configures your CURRENT PowerShell session with MSVC + Windows SDK + Linker paths
# so Rust, Cargo, and Tauri can compile and link x64 Windows binaries cleanly.
#
# Usage (from C:\gauge):
#   .\scripts\vs-env.ps1
#   cargo test -p gauge-core
#   bun run tauri dev

$ErrorActionPreference = "Stop"

function Prepend-EnvList {
    param(
        [Parameter(Mandatory = $true)][string]$VarName,
        [Parameter(Mandatory = $true)][string[]]$Dirs
    )
    $existing = [System.Environment]::GetEnvironmentVariable($VarName, "Process")
    $parts = New-Object 'System.Collections.Generic.List[string]'
    $seen = New-Object 'System.Collections.Generic.HashSet[string]'([System.StringComparer]::OrdinalIgnoreCase)

    foreach ($d in $Dirs) {
        if (-not [string]::IsNullOrWhiteSpace($d) -and (Test-Path -LiteralPath $d)) {
            $norm = $d.TrimEnd('\')
            if ($seen.Add($norm)) { $parts.Add($norm) }
        }
    }
    if (-not [string]::IsNullOrWhiteSpace($existing)) {
        foreach ($d in ($existing -split ';')) {
            if (-not [string]::IsNullOrWhiteSpace($d)) {
                $norm = $d.TrimEnd('\')
                if ($seen.Add($norm)) { $parts.Add($norm) }
            }
        }
    }
    [System.Environment]::SetEnvironmentVariable($VarName, ($parts -join ';'), "Process")
}

function Sort-VersionDirsDesc {
    param([System.IO.DirectoryInfo[]]$Dirs)
    if ($null -eq $Dirs -or $Dirs.Count -eq 0) { return @() }
    return @($Dirs | Sort-Object -Descending -Property @(
        @{
            Expression = {
                $v = $null
                if ([Version]::TryParse($_.Name, [ref]$v)) { $v } else { [Version]"0.0" }
            }
        },
        @{ Expression = { $_.Name } }
    ))
}

# 1. Locate Visual Studio installation roots
$vsRoots = New-Object 'System.Collections.Generic.List[string]'
$vswhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
if (Test-Path -LiteralPath $vswhere) {
    $found = @(& $vswhere -all -prerelease -products * -property installationPath 2>$null)
    foreach ($p in $found) {
        if (-not [string]::IsNullOrWhiteSpace($p) -and -not $vsRoots.Contains($p.Trim())) {
            $vsRoots.Add($p.Trim())
        }
    }
}
foreach ($ver in @("18", "2026", "2022")) {
    foreach ($pf in @("C:\Program Files", "C:\Program Files (x86)")) {
        foreach ($ed in @("Community", "BuildTools", "Professional", "Enterprise", "Insiders")) {
            $cand = Join-Path $pf "Microsoft Visual Studio\$ver\$ed"
            if ((Test-Path -LiteralPath $cand) -and -not $vsRoots.Contains($cand)) {
                $vsRoots.Add($cand)
            }
        }
    }
}

# 2. Pick the newest MSVC toolset that has x64 libraries
$msvcRoot = $null
$msvcBin = $null
foreach ($vsRoot in $vsRoots) {
    $vcBase = Join-Path $vsRoot "VC\Tools\MSVC"
    if (-not (Test-Path -LiteralPath $vcBase)) { continue }
    $vcDirs = Sort-VersionDirsDesc -Dirs @(Get-ChildItem -LiteralPath $vcBase -Directory -ErrorAction SilentlyContinue)
    foreach ($vc in $vcDirs) {
        $libPath = Join-Path $vc.FullName "lib\x64\msvcrt.lib"
        if (Test-Path -LiteralPath $libPath) {
            $msvcRoot = $vc.FullName
            foreach ($binRel in @("bin\Hostx64\x64", "bin\Hostx86\x64")) {
                $candBin = Join-Path $vc.FullName $binRel
                if (Test-Path -LiteralPath (Join-Path $candBin "link.exe")) {
                    $msvcBin = $candBin
                    break
                }
            }
            break
        }
    }
    if ($msvcRoot) { break }
}

if (-not $msvcRoot) {
    throw "Could not find MSVC x64 libraries (msvcrt.lib). Install 'Desktop development with C++' in Visual Studio Installer."
}

# 3. Pick the newest Windows SDK with x64 um + ucrt libs
$sdkBase = "C:\Program Files (x86)\Windows Kits\10"
$sdkVer = $null
$sdkLibBase = Join-Path $sdkBase "Lib"
if (Test-Path -LiteralPath $sdkLibBase) {
    $sdkDirs = Sort-VersionDirsDesc -Dirs @(Get-ChildItem -LiteralPath $sdkLibBase -Directory -ErrorAction SilentlyContinue)
    foreach ($sdk in $sdkDirs) {
        if ((Test-Path -LiteralPath (Join-Path $sdk.FullName "um\x64\kernel32.lib")) -and
            (Test-Path -LiteralPath (Join-Path $sdk.FullName "ucrt\x64\ucrt.lib"))) {
            $sdkVer = $sdk.Name
            break
        }
    }
}

if (-not $sdkVer) {
    throw "Could not find Windows 10/11 SDK x64 libraries (kernel32.lib / ucrt.lib)."
}

$sdkBinDir = Join-Path $sdkBase "bin\$sdkVer\x64"
$sdkLibUm = Join-Path $sdkBase "Lib\$sdkVer\um\x64"
$sdkLibUcrt = Join-Path $sdkBase "Lib\$sdkVer\ucrt\x64"
$sdkIncUcrt = Join-Path $sdkBase "Include\$sdkVer\ucrt"
$sdkIncUm = Join-Path $sdkBase "Include\$sdkVer\um"
$sdkIncShared = Join-Path $sdkBase "Include\$sdkVer\shared"

# 4. Wire PATH, LIB, and INCLUDE for x64 linking and Tauri's resource compiler (rc.exe)
$pathAdds = New-Object 'System.Collections.Generic.List[string]'
$linkerUsed = $null

if ($msvcBin) {
    $pathAdds.Add($msvcBin)
    $linkerUsed = Join-Path $msvcBin "link.exe"
    Remove-Item Env:CARGO_TARGET_X86_64_PC_WINDOWS_MSVC_LINKER -ErrorAction SilentlyContinue
} else {
    $lld = "C:\Program Files\LLVM\bin\lld-link.exe"
    if (Test-Path -LiteralPath $lld) {
        $pathAdds.Add("C:\Program Files\LLVM\bin")
        $env:CARGO_TARGET_X86_64_PC_WINDOWS_MSVC_LINKER = $lld
        $linkerUsed = "$lld (fallback — MSVC link.exe not found)"
    } else {
        throw "Found MSVC libraries at '$msvcRoot', but neither MSVC link.exe nor LLVM lld-link.exe was found."
    }
}

if (Test-Path -LiteralPath $sdkBinDir) {
    $pathAdds.Add($sdkBinDir)
}

Prepend-EnvList -VarName "PATH" -Dirs $pathAdds.ToArray()
Prepend-EnvList -VarName "LIB" -Dirs @(
    (Join-Path $msvcRoot "lib\x64"),
    $sdkLibUm,
    $sdkLibUcrt
)
Prepend-EnvList -VarName "INCLUDE" -Dirs @(
    (Join-Path $msvcRoot "include"),
    $sdkIncUcrt,
    $sdkIncUm,
    $sdkIncShared
)

$rcCmd = Get-Command rc.exe -ErrorAction SilentlyContinue
Write-Host "Gauge x64 build environment ready!" -ForegroundColor Green
Write-Host "  MSVC Tools  : $msvcRoot"
Write-Host "  Windows SDK : $sdkVer"
Write-Host "  Linker      : $linkerUsed"
Write-Host "  RC Tool     : $(if ($rcCmd) { $rcCmd.Source } else { 'not found' })"
