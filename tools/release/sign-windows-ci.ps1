param([Parameter(Mandatory)][ValidateSet('sign-app', 'sign-setup')][string] $Phase)
$ErrorActionPreference = 'Stop'
if (-not $IsWindows -or $env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') {
  throw 'PFX import is restricted to a disposable GitHub-hosted Windows signing job.'
}

$thumbprint = $env:ANIMA_WINDOWS_CERT_SHA1
if ($thumbprint -notmatch '^[0-9a-fA-F]{40}$' -or -not $env:ANIMA_WINDOWS_PFX_BASE64 -or -not $env:ANIMA_WINDOWS_PFX_PASSWORD) {
  throw 'The Windows signing environment needs a certificate thumbprint and protected PFX credentials.'
}
$certificate = "Cert:\CurrentUser\My\$thumbprint"
if (Test-Path -LiteralPath $certificate) { throw 'Refusing to replace an existing certificate.' }

$path = Join-Path $env:RUNNER_TEMP ([Guid]::NewGuid().ToString('N') + '.pfx')
try {
  [IO.File]::WriteAllBytes($path, [Convert]::FromBase64String($env:ANIMA_WINDOWS_PFX_BASE64))
  $password = ConvertTo-SecureString -String $env:ANIMA_WINDOWS_PFX_PASSWORD -AsPlainText -Force
  Remove-Item Env:ANIMA_WINDOWS_PFX_BASE64, Env:ANIMA_WINDOWS_PFX_PASSWORD
  $leaf = (Get-PfxData -FilePath $path -Password $password).EndEntityCertificates
  if ($leaf.Count -ne 1 -or $leaf[0].Thumbprint -ne $thumbprint) {
    throw 'The PFX does not contain the expected signing identity.'
  }
  Import-PfxCertificate -FilePath $path -Password $password -CertStoreLocation Cert:\CurrentUser\My | Out-Null
  Remove-Item -LiteralPath $path
  bun tools/release/sign-windows.mjs $Phase
  if ($LASTEXITCODE -ne 0) { throw "Windows signing failed at $Phase." }
} finally {
  if (Test-Path -LiteralPath $path) { Remove-Item -LiteralPath $path }
  if (Test-Path -LiteralPath $certificate) { Remove-Item -LiteralPath $certificate -DeleteKey }
  if ($password) { $password.Dispose() }
}
