param(
  [switch] $SelfTest,
  [switch] $DisposableVm,
  [switch] $BuildPreviousFixture,
  [switch] $VerifySignedBuild,
  [string] $PreviousInstaller,
  [string] $CandidateInstaller
)
$ErrorActionPreference = 'Stop'

function Get-PreviousFixtureVersion([string] $Version) {
  if ($Version -cmatch '^(\d+\.\d+\.\d+)-preview\.([1-9]\d*)$') {
    return "$($Matches[1])-preview.$([long]$Matches[2] - 1)"
  }
  return '0.0.0-0'
}

# A step returns the observed state after the installer exits. This part also
# runs against in-memory results, without touching Windows or starting programs.
function Invoke-SetupSequence([string] $FromVersion, [string] $ToVersion, [scriptblock] $Step) {
  $previousHash = ''
  foreach ($stage in @(
    @{ name = 'install';   code = 0; version = $FromVersion; login = $false }
    @{ name = 'busy';      code = 3; version = $FromVersion; login = $true }
    @{ name = 'upgrade';   code = 0; version = $ToVersion; login = $true }
    @{ name = 'reinstall'; code = 0; version = $ToVersion; login = $true }
    @{ name = 'downgrade'; code = 4; version = $ToVersion; login = $true }
    @{ name = 'uninstall'; code = 0; version = '';   login = $false }
  )) {
    $name = $stage.name
    $state = & $Step $name
    if ($state.code -ne $stage.code) { throw "$name returned $($state.code), expected $($stage.code)" }
    if ($state.version -ne $stage.version) { throw "$name changed or lost the registered version" }
    if ($state.login -ne $stage.login) { throw "$name changed or lost the login preference" }
    if (-not $state.data) { throw "$name changed personal data" }
    if (-not $state.layout) { throw "$name left the wrong files, shortcuts or registration" }
    if ($name -eq 'uninstall') {
      if ($state.hash) { throw 'Uninstall kept the program' }
    } elseif (-not $state.hash) {
      throw "$name left no executable"
    } elseif ($name -eq 'upgrade') {
      if ($previousHash -eq $state.hash) { throw 'Upgrade did not replace the old executable' }
    } elseif ($previousHash -and $previousHash -ne $state.hash) {
      throw "$name unexpectedly replaced the installed executable"
    }
    $previousHash = $state.hash
  }
}

if ($SelfTest) {
  if ((Get-PreviousFixtureVersion '0.1.1-preview.10') -ne '0.1.1-preview.9' -or
      (Get-PreviousFixtureVersion '0.1.1-preview.1') -ne '0.1.1-preview.0' -or
      (Get-PreviousFixtureVersion '0.1.0') -ne '0.0.0-0') { throw 'Incorrect previous fixture version' }
  $records = @{
    install   = @(0, '0.1.0', $false, 'old')
    busy      = @(3, '0.1.0', $true, 'old')
    upgrade   = @(0, '0.2.0', $true, 'new')
    reinstall = @(0, '0.2.0', $true, 'new')
    downgrade = @(4, '0.2.0', $true, 'new')
    uninstall = @(0, '', $false, '')
  }
  $simulate = {
    param($action)
    $code, $version, $login, $hash = $records[$action]
    $observation = @{ code = $code; version = $version; login = $login; hash = $hash; data = $true; layout = $true }
    if ($fault -and $action -eq $fault[0]) { $observation[$fault[1]] = $fault[2] }
    $observation
  }
  $fault = $null
  Invoke-SetupSequence '0.1.0' '0.2.0' $simulate
  foreach ($fault in @(
    @('install', 'layout', $false), @('busy', 'code', 0), @('busy', 'hash', 'new'),
    @('upgrade', 'hash', 'old'), @('upgrade', 'version', '0.1.0'), @('upgrade', 'login', $false),
    @('reinstall', 'data', $false), @('downgrade', 'code', 0), @('downgrade', 'hash', 'old'),
    @('uninstall', 'hash', 'new'), @('uninstall', 'login', $true)
  )) {
    $rejected = $false
    try { Invoke-SetupSequence '0.1.0' '0.2.0' $simulate } catch { $rejected = $true }
    if (-not $rejected) { throw "Simulation accepted fault: $fault" }
  }
  Write-Output 'PASS: simulated lifecycle and 11 rejected failures. No installer was run.'
  return
}

if (-not $DisposableVm -or ($env:GITHUB_ACTIONS -and $env:RUNNER_ENVIRONMENT -ne 'github-hosted')) {
  throw 'Uses the real per-user installation. Run with -DisposableVm only in a clean throwaway Windows VM.'
}
if (-not $IsWindows -or -not [Environment]::Is64BitProcess -or $PSVersionTable.PSVersion.Major -lt 7) {
  throw 'Use PowerShell 7 x64 in a disposable Windows VM.'
}
if ($BuildPreviousFixture -and ($PreviousInstaller -or $CandidateInstaller)) {
  throw 'Use either -BuildPreviousFixture or two supplied installers.'
}
if ($VerifySignedBuild -and (-not $BuildPreviousFixture -or -not $env:ANIMA_WINDOWS_VERSION)) {
  throw 'Signed acceptance needs -BuildPreviousFixture and ANIMA_WINDOWS_VERSION.'
}
if (-not $BuildPreviousFixture -and (-not $PreviousInstaller -or -not $CandidateInstaller)) {
  throw 'Supply -PreviousInstaller and -CandidateInstaller, or -BuildPreviousFixture for CI.'
}

$registration = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Anima'
$product = 'HKCU:\Software\AnimaOS\Anima'
$run = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$desktop = Join-Path ([Environment]::GetFolderPath('DesktopDirectory')) 'Anima.lnk'
$programs = [Environment]::GetFolderPath('Programs')
$menu = @((Join-Path $programs 'Anima.lnk'), (Join-Path $programs 'Anima\Anima.lnk'))
$profileRoot = Join-Path $env:USERPROFILE '.animaos-swarm'
foreach ($path in @($registration, $product, $desktop, $profileRoot, (Join-Path $env:LOCALAPPDATA 'Anima')) + $menu) {
  if (Test-Path -LiteralPath $path) { throw "A clean VM is required. Found $path" }
}
if ($env:ANIMA_HOME -or (Get-Process -Name anima -ErrorAction SilentlyContinue) -or
    (Get-ItemProperty -LiteralPath $run -Name AnimaOS -ErrorAction SilentlyContinue)) {
  throw 'Refusing to run alongside an existing Anima profile, process or login entry.'
}

$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
$fixture = Join-Path $root ("target/installer-regression/" + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $fixture | Out-Null
$destination = Join-Path $fixture 'Installed Anima'
$exe = Join-Path $destination 'anima.exe'
$uninstaller = Join-Path $destination 'uninstall.exe'
$loginCommand = '"' + $exe + '" supervise --background'
# A loopback ping with the process name the production NSIS guard checks. It
# never runs a supervisor, opens a browser or loads provider credentials.
$busyExe = Join-Path $fixture 'anima.exe'
Copy-Item -LiteralPath "$env:SystemRoot\System32\PING.EXE" -Destination $busyExe

if ($BuildPreviousFixture) {
  # Only the earlier package is a fixture. Never put it in the upload folder.
  $config = Get-Content -LiteralPath (Join-Path $root 'target/native-packager/packager-win32-x64.json') -Raw | ConvertFrom-Json -AsHashtable
  $candidates = @(Get-ChildItem -LiteralPath $config.outDir -Filter '*-setup.exe' -File)
  if ($candidates.Count -ne 1) { throw 'Expected one built Windows installer' }
  $CandidateInstaller = $candidates[0].FullName
  if ($VerifySignedBuild) {
    $version = $env:ANIMA_WINDOWS_VERSION
    $staged = Join-Path $root "target/windows-updates/$version"
    $expected = [IO.Path]::GetFullPath((Join-Path $staged "assets/anima_${version}_x64-setup.exe"))
    if ($config.version -cne $version -or $CandidateInstaller -ne $expected -or
        $candidates[0].VersionInfo.ProductVersion -cne $version) {
      throw 'The installer does not match the approved Windows update.'
    }
    $expectedHash = (Get-FileHash -LiteralPath (Join-Path $staged 'app/anima.exe') -Algorithm SHA256).Hash
  }
  $config.version = Get-PreviousFixtureVersion $config.version
  $config.binariesDir = $fixture
  $config.outDir = Join-Path $fixture 'previous-package'
  $configPath = Join-Path $fixture 'previous.json'
  $config | ConvertTo-Json -Depth 12 | Set-Content -LiteralPath $configPath -Encoding utf8
  $tool = Join-Path $root 'target/tools/bin/cargo-packager.exe'
  if ((& $tool --version).Trim() -ne 'cargo-packager 0.11.8') { throw 'Expected cargo-packager 0.11.8' }
  & $tool --config $configPath
  if ($LASTEXITCODE -ne 0) { throw 'Building the previous setup fixture failed' }
  $packages = @(Get-ChildItem -LiteralPath $config.outDir -Filter '*-setup.exe' -File)
  if ($packages.Count -ne 1) { throw 'Expected exactly one previous setup fixture' }
  $PreviousInstaller = $packages[0].FullName
}
$old = Get-Item -LiteralPath $PreviousInstaller
$new = Get-Item -LiteralPath $CandidateInstaller
foreach ($installer in @($old, $new)) {
  if ($installer.Name -notlike '*-setup.exe' -or $installer.VersionInfo.ProductName -ne 'Anima') {
    throw "Expected an Anima setup executable at $($installer.FullName)"
  }
}
$oldVersion = $old.VersionInfo.ProductVersion
$newVersion = $new.VersionInfo.ProductVersion
if (-not $oldVersion -or -not $newVersion -or [semver]$oldVersion -ge [semver]$newVersion) {
  throw 'Supply installers in increasing version order.'
}

New-Item -ItemType Directory -Path $profileRoot | Out-Null
$data = Join-Path $profileRoot 'preserve-me.txt'
[IO.File]::WriteAllText($data, 'Disposable setup smoke fixture')
$dataHash = (Get-FileHash -LiteralPath $data -Algorithm SHA256).Hash
$shell = New-Object -ComObject WScript.Shell
Invoke-SetupSequence $oldVersion $newVersion {
  param($action)
  $removing = $action -eq 'uninstall'
  $program = if ($action -in @('install', 'downgrade')) { $old.FullName } elseif ($removing) { $uninstaller } else { $new.FullName }
  $arguments = if ($removing) { '/S' } else { "/S /D=$destination" }
  $busy = $null
  try {
    if ($action -eq 'busy') {
      if (-not (Test-Path -LiteralPath $run)) { New-Item -Path $run | Out-Null }
      New-ItemProperty -LiteralPath $run -Name AnimaOS -Value $loginCommand -PropertyType String | Out-Null
      $busy = Start-Process -FilePath $busyExe -ArgumentList '-t 127.0.0.1' -WindowStyle Hidden -PassThru
      if ($busy.WaitForExit(500)) { throw 'The busy-process fixture could not start' }
    }
    $process = Start-Process -FilePath $program -ArgumentList $arguments -WindowStyle Hidden -PassThru
    if (-not $process.WaitForExit(120000)) {
      $process.Kill()
      throw "Setup timed out at $action"
    }
    if ($removing) {
      # NSIS relaunches its uninstaller from a temporary copy to remove itself.
      $deadline = [DateTime]::UtcNow.AddSeconds(30)
      while ((Test-Path -LiteralPath $destination) -or (Test-Path -LiteralPath $registration) -or (Test-Path -LiteralPath $product)) {
        if ([DateTime]::UtcNow -ge $deadline) { throw 'Uninstall left files or registration behind' }
        Start-Sleep -Milliseconds 100
      }
    }
    if ($busy -and $busy.HasExited) { throw 'The installer stopped the busy process' }
  } finally {
    if ($busy -and -not $busy.HasExited) { $busy.Kill(); $busy.WaitForExit() }
  }
  $login = Get-ItemPropertyValue -LiteralPath $run -Name AnimaOS -ErrorAction SilentlyContinue
  if ($null -ne $login -and $login -ne $loginCommand) { throw "Unexpected login command at $action" }
  $entry = Get-ItemProperty -LiteralPath $registration -ErrorAction SilentlyContinue
  $links = @($menu | Where-Object { Test-Path -LiteralPath $_ })
  $hash = if (Test-Path -LiteralPath $exe) { (Get-FileHash -LiteralPath $exe -Algorithm SHA256).Hash }
  if ($removing) {
    $layout = -not $entry -and -not $links.Count -and -not (Test-Path -LiteralPath $desktop)
  } else {
    $layout = $links.Count -eq 1 -and (Test-Path -LiteralPath $desktop) -and
      $shell.CreateShortcut($desktop).TargetPath -eq $exe -and $shell.CreateShortcut($links[0]).TargetPath -eq $exe -and
      (Test-Path -LiteralPath $uninstaller) -and $entry.InstallLocation -eq ('"' + $destination + '"') -and
      $entry.UninstallString -eq ('"' + $uninstaller + '"')
    if ($VerifySignedBuild -and $action -in @('upgrade','reinstall','downgrade') -and $hash -ne $expectedHash) {
      throw "The signed application changed at $action"
    }
    if ($process.ExitCode -eq 0 -and ($action -eq 'upgrade' -or ($action -eq 'install' -and -not $BuildPreviousFixture))) {
      $info = & $exe build-info | ConvertFrom-Json
      if ($LASTEXITCODE -ne 0 -or -not $info.nativeInstall -or -not $info.bundledUi -or $info.version -ne $entry.DisplayVersion) {
        throw "Unexpected native build-info at $action"
      }
      if ($VerifySignedBuild) {
        & $exe verify-installer $new.FullName | Out-Host
        if ($LASTEXITCODE -ne 0) { throw 'Installed application rejected its signed setup package' }
      }
    }
  }
  @{
    code = $process.ExitCode
    version = [string]$entry.DisplayVersion
    login = $null -ne $login
    layout = $layout
    hash = $hash
    data = (Get-FileHash -LiteralPath $data -Algorithm SHA256).Hash -eq $dataHash
  }
}
Write-Output "PASS: setup $oldVersion, busy refusal, upgrade to $newVersion, reinstall, downgrade refusal, uninstall and data preservation."
