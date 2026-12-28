# TieFox Windows code signing (self-signed certificate, CN=seasea1010).
#
# Signs the given files with the TieFox-dedicated self-signed
# certificate stored in the GitHub Actions secrets
# TIEFOX_SIGNING_CERT_PFX_BASE64 / TIEFOX_SIGNING_CERT_PASSWORD.
# See tiefox/docs/UPDATE-AND-SIGNING.md. A self-signed signature does
# NOT remove SmartScreen warnings; it only makes the publisher name
# consistent and lets anyone verify the file was signed with the
# certificate whose public half is committed at
# tiefox/docs/tiefox-signing-cert.cer.
#
# If the secrets are absent (e.g. a fork), signing is skipped with a
# warning and the build stays unsigned, exactly as before.
param(
  [Parameter(Mandatory = $true)]
  [string[]]$Files
)
$ErrorActionPreference = "Stop"

if (-not $env:TIEFOX_SIGNING_CERT_PFX_BASE64 -or -not $env:TIEFOX_SIGNING_CERT_PASSWORD) {
  if ($env:TIEFOX_REQUIRE_SIGNING -eq "1") {
    throw "sign-windows: signing secrets not set and TIEFOX_REQUIRE_SIGNING=1; refusing to ship unsigned."
  }
  Write-Host "::warning::Signing secrets not set; leaving files unsigned."
  exit 0
}

$targets = @()
foreach ($pattern in $Files) {
  $found = @(Get-ChildItem -Path $pattern -File -ErrorAction SilentlyContinue)
  if ($found.Count -eq 0) { throw "sign-windows: no file matches $pattern" }
  $targets += $found
}

$signtool = Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\bin\*\x64\signtool.exe" -ErrorAction SilentlyContinue |
  Sort-Object FullName -Descending | Select-Object -First 1
if (-not $signtool) { throw "sign-windows: signtool.exe not found in Windows SDK" }
Write-Host "Using $($signtool.FullName)"

$pfxPath = Join-Path $env:RUNNER_TEMP ("tiefox-signing-" + [guid]::NewGuid().ToString("N") + ".pfx")
$thumbprint = $null
try {
  [IO.File]::WriteAllBytes($pfxPath, [Convert]::FromBase64String($env:TIEFOX_SIGNING_CERT_PFX_BASE64))
  $pw = ConvertTo-SecureString $env:TIEFOX_SIGNING_CERT_PASSWORD -AsPlainText -Force
  $cert = Import-PfxCertificate -FilePath $pfxPath -CertStoreLocation Cert:\CurrentUser\My -Password $pw
  $thumbprint = $cert.Thumbprint
  Write-Host "Signing certificate: $($cert.Subject) (thumbprint $thumbprint, expires $($cert.NotAfter.ToString('yyyy-MM-dd')))"
  if ($cert.Subject -notmatch "CN=seasea1010") { throw "sign-windows: unexpected certificate subject $($cert.Subject)" }

  foreach ($file in $targets) {
    $signed = $false
    foreach ($withTimestamp in @($true, $false)) {
      $signArgs = @("sign", "/sha1", $thumbprint, "/fd", "SHA256",
                "/d", "TieFox", "/du", "https://tiefox.pages.dev")
      if ($withTimestamp) {
        # RFC 3161 timestamp so the signature stays valid after the
        # certificate expires. If the TSA is unreachable, fall back
        # to signing without a timestamp rather than failing a
        # multi-hour build.
        $signArgs += @("/tr", "http://timestamp.digicert.com", "/td", "SHA256")
      }
      $signArgs += $file.FullName
      & $signtool.FullName @signArgs
      if ($LASTEXITCODE -eq 0) { $signed = $true; break }
      if ($withTimestamp) {
        Write-Host "::warning::Timestamped signing failed for $($file.Name); retrying without timestamp."
      }
    }
    if (-not $signed) { throw "sign-windows: signtool failed for $($file.FullName)" }

    $sig = Get-AuthenticodeSignature $file.FullName
    if (-not $sig.SignerCertificate -or $sig.SignerCertificate.Subject -notmatch "CN=seasea1010") {
      throw "sign-windows: signature not present on $($file.FullName) after signing"
    }
    # Status is expected to be UnknownError/NotTrusted for a
    # self-signed certificate on a clean runner; that is fine.
    Write-Host "Signed $($file.Name) (status: $($sig.Status), signer: $($sig.SignerCertificate.Subject))"
  }
} finally {
  if ($thumbprint) {
    Remove-Item "Cert:\CurrentUser\My\$thumbprint" -ErrorAction SilentlyContinue
  }
  Remove-Item $pfxPath -Force -ErrorAction SilentlyContinue
}
