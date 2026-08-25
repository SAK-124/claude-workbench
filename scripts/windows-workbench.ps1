[CmdletBinding()]
param(
  [ValidateSet('Doctor', 'Build', 'Run', 'Package')]
  [string]$Action = 'Doctor',
  [switch]$SkipInstall
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$script:Failures = [System.Collections.Generic.List[string]]::new()
$RepoRoot = Split-Path -Parent $PSScriptRoot
$TauriTarget = Join-Path $RepoRoot 'src-tauri\target\debug'
$RunningOnWindows = $env:OS -eq 'Windows_NT'

function Write-Step([string]$Message) {
  Write-Host "`n==> $Message" -ForegroundColor Cyan
}

function Add-Failure([string]$Message) {
  $script:Failures.Add($Message)
  Write-Host "[missing] $Message" -ForegroundColor Red
}

function Find-CommandPath([string[]]$Names) {
  foreach ($Name in $Names) {
    $Command = Get-Command $Name -ErrorAction SilentlyContinue
    if ($Command) { return $Command.Source }
  }
  return $null
}

function Import-VsDevEnvironment {
  # The launcher supplies the verified MSVC environment explicitly on this machine.
  # Avoid PowerShell parsing issues with Program Files (x86) paths.
  if ($env:CLAUDE_WORKBENCH_MSVC_READY -eq '1') { return }
  $VsWhereCandidates = @(@(
    'C:\Program Files (x86)\Microsoft Visual Studio\Installer\vswhere.exe',
    'C:\Program Files\Microsoft Visual Studio\Installer\vswhere.exe'
  ) | Where-Object { Test-Path -LiteralPath $_ })
  if (-not $VsWhereCandidates) {
    Add-Failure 'Visual Studio Build Tools 2022 with Desktop development with C++'
    return
  }
  $VsWhere = $VsWhereCandidates[0]
  $Installation = (& $VsWhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath | Select-Object -First 1).Trim()
  if (-not $Installation) {
    Add-Failure 'MSVC x64 build tools component'
    return
  }
  $VcVars = Join-Path $Installation 'VC\Auxiliary\Build\vcvars64.bat'
  if (-not (Test-Path $VcVars)) {
    Add-Failure "vcvars64.bat under $Installation"
    return
  }
  Write-Host "[ok] Visual Studio: $Installation" -ForegroundColor Green
  # Pass the quoted batch path directly. Building one command string around
  # `call` is parsed incorrectly by PowerShell/cmd on paths containing `(x86)`.
  # vcvars64 emits a short banner; non-environment lines are ignored below.
  $EnvironmentLines = & cmd.exe /d /c "`"$VcVars`" && set"
  foreach ($Line in $EnvironmentLines) {
    $Separator = $Line.IndexOf('=')
    if ($Separator -gt 0) {
      [Environment]::SetEnvironmentVariable($Line.Substring(0, $Separator), $Line.Substring($Separator + 1), 'Process')
    }
  }
}

function Resolve-Pnpm {
  $Pnpm = Find-CommandPath @('pnpm.cmd', 'pnpm')
  if ($Pnpm) { return @{ Command = $Pnpm; Prefix = @() } }
  $Corepack = Find-CommandPath @('corepack.cmd', 'corepack')
  if ($Corepack) { return @{ Command = $Corepack; Prefix = @('pnpm') } }
  Add-Failure 'pnpm 10.33.2 or Corepack'
  return $null
}

function Invoke-Pnpm([string[]]$Arguments) {
  $Resolved = Resolve-Pnpm
  if (-not $Resolved) { throw 'pnpm is unavailable' }
  $AllArguments = @($Resolved.Prefix) + $Arguments
  & $Resolved.Command @AllArguments
  if ($LASTEXITCODE -ne 0) {
    throw "pnpm command failed with exit code ${LASTEXITCODE}: $($AllArguments -join ' ')"
  }
}

function Test-WebView2 {
  $ClientGuid = '{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}'
  $Keys = @(
    "HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\$ClientGuid",
    "HKLM:\SOFTWARE\Microsoft\EdgeUpdate\Clients\$ClientGuid",
    "HKCU:\SOFTWARE\Microsoft\EdgeUpdate\Clients\$ClientGuid"
  )
  foreach ($Key in $Keys) {
    if (Test-Path $Key) {
      $Version = (Get-ItemProperty $Key -ErrorAction SilentlyContinue).pv
      Write-Host "[ok] Microsoft Edge WebView2 Runtime $Version" -ForegroundColor Green
      return
    }
  }
  Add-Failure 'Microsoft Edge WebView2 Runtime'
}

function Test-RepositoryIdentity {
  $ConfigPath = Join-Path $RepoRoot 'src-tauri\tauri.conf.json'
  $WorkbenchPath = Join-Path $RepoRoot 'renderer\src\workbench\WorkbenchApp.tsx'
  if (-not (Test-Path $ConfigPath) -or -not (Test-Path $WorkbenchPath)) {
    Add-Failure 'current Claude Workbench source checkout'
    return
  }
  $Config = Get-Content $ConfigPath -Raw | ConvertFrom-Json
  if ($Config.productName -ne 'Claude Workbench' -or $Config.app.windows[0].title -ne 'Claude Workbench') {
    Add-Failure 'Claude Workbench product configuration; this checkout appears stale'
    return
  }
  Write-Host '[ok] Current Claude Workbench renderer and product configuration' -ForegroundColor Green
}

function Invoke-Doctor {
  Write-Step 'Checking Windows x64 build and runtime prerequisites'
  if (-not $RunningOnWindows) { Add-Failure 'Windows 10 22H2 or Windows 11 x64'; return }
  if (-not [Environment]::Is64BitOperatingSystem -or $env:PROCESSOR_ARCHITECTURE -notin @('AMD64', 'x86_64')) {
    Add-Failure '64-bit Intel/AMD Windows environment'
  } else {
    Write-Host "[ok] Windows x64 on $env:PROCESSOR_IDENTIFIER" -ForegroundColor Green
  }
  Import-VsDevEnvironment
  foreach ($Tool in @(
    @{ Label = 'Node.js'; Names = @('node.exe', 'node') },
    @{ Label = 'Git'; Names = @('git.exe', 'git') },
    @{ Label = 'Rust Cargo'; Names = @('cargo.exe', 'cargo') },
    @{ Label = 'MSVC linker'; Names = @('link.exe') }
  )) {
    $Path = Find-CommandPath $Tool.Names
    if ($Path) { Write-Host "[ok] $($Tool.Label): $Path" -ForegroundColor Green }
    else { Add-Failure $Tool.Label }
  }
  $Pnpm = Resolve-Pnpm
  if ($Pnpm) {
    $VersionArguments = @($Pnpm.Prefix) + @('--version')
    $Version = & $Pnpm.Command @VersionArguments
    if ($LASTEXITCODE -eq 0) { Write-Host "[ok] pnpm $Version" -ForegroundColor Green }
    else { Add-Failure 'working pnpm command' }
  }
  $Rustup = Find-CommandPath @('rustup.exe', 'rustup')
  if ($Rustup) {
    $Targets = & $Rustup target list --installed
    if ($Targets -contains 'x86_64-pc-windows-msvc') { Write-Host '[ok] Rust x86_64-pc-windows-msvc target' -ForegroundColor Green }
    else { Add-Failure 'Rust target x86_64-pc-windows-msvc' }
  }
  $Claude = Find-CommandPath @('claude.exe', 'claude.cmd', 'claude')
  if ($Claude) {
    $ClaudeVersion = & $Claude --version 2>$null
    Write-Host "[ok] Claude Code: $Claude ($ClaudeVersion)" -ForegroundColor Green
  } else {
    Write-Host '[optional] Claude Code was not found on PATH. The desktop can still build and launch; install Claude or select its executable inside Workbench before starting an agent session.' -ForegroundColor Yellow
  }
  Test-WebView2
  Test-RepositoryIdentity
  if ($script:Failures.Count -gt 0) {
    throw "Windows Workbench doctor found $($script:Failures.Count) blocking issue(s)."
  }
}

function Prepare-Workspace {
  Set-Location $RepoRoot
  if (-not $SkipInstall) {
    Write-Step 'Installing the frozen dependency graph'
    Invoke-Pnpm @('install', '--frozen-lockfile', '--prefer-offline')
  }
  Write-Step 'Preparing the lightweight system-Claude desktop bundle'
  Invoke-Pnpm @('run', 'prepare:tauri-bundle:ci:lightweight')
  Write-Step 'Running Workbench type and security gates'
  Invoke-Pnpm @('exec', 'tsc', '--noEmit', '--pretty', 'false')
  Invoke-Pnpm @('run', 'test:workbench')
  Invoke-Pnpm @('run', 'test:workbench-security')
  Invoke-Pnpm @('run', 'test:host-api')
  Invoke-Pnpm @('run', 'test:host-direct-calls')
  Invoke-Pnpm @('run', 'test:host-claude-coverage')
  Invoke-Pnpm @('run', 'test:sidecar')
  Invoke-Pnpm @('run', 'test:tauri-rust')
  Invoke-Pnpm @('run', 'test:tauri-capabilities')
  Invoke-Pnpm @('run', 'test:tauri-version-sync')
  Invoke-Pnpm @('run', 'test:tauri-windows-installer')
  Invoke-Pnpm @('run', 'test:windows-workbench')
  Invoke-Pnpm @('run', 'compile')
  Invoke-Pnpm @('run', 'test:workbench-bundle-surface')
  Invoke-Pnpm @('run', 'test:workbench-production-leak')
}

function Build-Desktop([switch]$BundleInstaller) {
  Prepare-Workspace
  $BuildMessage = if ($BundleInstaller) { 'Building the unsigned per-user NSIS installer' } else { 'Building a server-free desktop executable' }
  Write-Step $BuildMessage
  $Arguments = @('node', 'scripts/tauri-build-mode.mjs', '--mode', 'lightweight', '--debug')
  if ($BundleInstaller) { $Arguments += @('--bundles', 'nsis') }
  else { $Arguments += '--no-bundle' }
  Invoke-Pnpm $Arguments
}

function Find-DesktopExecutable {
  $Candidate = Join-Path $TauriTarget 'ClaudeWorkbench.exe'
  if (Test-Path $Candidate) { return $Candidate }
  return $null
}

Push-Location $RepoRoot
try {
  Invoke-Doctor
  switch ($Action) {
    'Doctor' { Write-Host "`nWindows Workbench doctor passed." -ForegroundColor Green }
    'Build' {
      Build-Desktop
      $Executable = Find-DesktopExecutable
      if (-not $Executable) { throw "Build completed but no desktop executable was found under $TauriTarget" }
      Write-Host "`nBuilt: $Executable" -ForegroundColor Green
    }
    'Run' {
      Build-Desktop
      $Executable = Find-DesktopExecutable
      if (-not $Executable) { throw "Build completed but no desktop executable was found under $TauriTarget" }
      Write-Step "Launching $Executable with bundled renderer assets"
      & $Executable
      if ($LASTEXITCODE -notin @(0, $null)) { throw "Claude Workbench exited with code $LASTEXITCODE" }
    }
    'Package' {
      Build-Desktop -BundleInstaller
      $InstallerRoot = Join-Path $RepoRoot 'src-tauri\target\debug\bundle\nsis'
      $Installers = @(Get-ChildItem $InstallerRoot -Filter '*.exe' -File -ErrorAction SilentlyContinue)
      if (-not $Installers) { throw "No NSIS installer was produced under $InstallerRoot" }
      Write-Host "`nInstaller: $($Installers[0].FullName)" -ForegroundColor Green
    }
  }
} finally {
  Pop-Location
}
