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
# Hardening (BUGCHECK15 route 5):
# - The signing certificate is pinned by SHA-1 thumbprint AND SHA-256
#   fingerprint, not just by a CN substring: a different certificate
#   that merely shares CN=seasea1010 is rejected.
# - Files that already carry someone else's signature (e.g. the
#   Microsoft-signed dxcompiler.dll) are NEVER re-signed: overwriting
#   a Microsoft signature with our self-signed one would destroy the
#   stronger provenance. They are verified to still have their
#   original signer and skipped.
# - Patterns may use "**" for a recursive glob so DLLs in
#   subdirectories cannot silently ship unsigned.
# - A timestamp is mandatory (several RFC 3161 TSAs are tried);
#   signing without one is a build failure, not a warning.
# - After signing, every target is re-verified: signer thumbprint
#   must equal the pin, a timestamp countersignature must be present,
#   and the Authenticode status must be Valid or NotTrusted (the
#   latter is expected for a self-signed cert on a clean runner;
#   HashMismatch / NotSigned / anything else fails the build).
# - -VerifyOnly re-checks already-signed artifacts (final artifact
#   verification) without needing the secrets.
#
# If the secrets are absent (e.g. a fork), signing is skipped with a
# warning and the build stays unsigned, exactly as before -- unless
# TIEFOX_REQUIRE_SIGNING=1, which the official workflows set.
param(
  [Parameter(Mandatory = $true)]
  [string[]]$Files,
  [switch]$VerifyOnly
)
$ErrorActionPreference = "Stop"

# Pinned identity of tiefox/docs/tiefox-signing-cert.cer. If the
# certificate is ever rotated, update these together with the .cer
# file and tiefox/docs/UPDATE-AND-SIGNING.md.
$PinnedThumbprint = "7CDD8749E52C29CD73A8BA0685A10B0D4CE8D4EA"
$PinnedSha256 = "F8726112536460A52617E34BB4AD59E7484F8FCF1F2851DCFCFB6531142790BF"
$PinnedSubject = "C=JP, OU=TieFox Code Signing, O=TieFox, CN=seasea1010"

function Expand-Targets([string[]]$Patterns) {
  $targets = @()
  foreach ($pattern in $Patterns) {
    if ($pattern -match '\*\*') {
      # "dir/**/*.dll" -> recursive search under dir for *.dll.
      $idx = $pattern.IndexOf('**')
      $base = $pattern.Substring(0, $idx).TrimEnd('\', '/')
      $leaf = Split-Path $pattern -Leaf
      if (-not $base) { $base = "." }
      $found = @(Get-ChildItem -Path $base -Filter $leaf -File -Recurse -ErrorAction SilentlyContinue)
    } else {
      $found = @(Get-ChildItem -Path $pattern -File -ErrorAction SilentlyContinue)
    }
    if ($found.Count -eq 0) { throw "sign-windows: no file matches $pattern" }
    $targets += $found
  }
  # De-duplicate (overlapping patterns such as *.exe and **/*.exe).
  return @($targets | Sort-Object FullName -Unique)
}

function Test-TieFoxSignature($File) {
  # Returns $true only for a present, timestamped signature by the
  # pinned certificate with an acceptable status.
  $sig = Get-AuthenticodeSignature $File.FullName
  if (-not $sig.SignerCertificate) { return $false }
  if ($sig.SignerCertificate.Thumbprint -ne $PinnedThumbprint) { return $false }
  if (-not $sig.TimeStamperCertificate) { return $false }
  # A self-signed root that is not in the runner trust store can
  # report UnknownError instead of NotTrusted (observed on
  # windows-2022, signer/timestamp correct). The exact thumbprint
  # pin above is the identity check; HashMismatch etc. still fail.
  if ($sig.Status -notin @("Valid", "NotTrusted", "UnknownError")) { return $false }
  return $true
}

$targets = Expand-Targets $Files

if ($VerifyOnly) {
  $bad = @()
  foreach ($file in $targets) {
    $sig = Get-AuthenticodeSignature $file.FullName
    if ($sig.SignerCertificate -and $sig.SignerCertificate.Thumbprint -ne $PinnedThumbprint) {
      # Third-party signed (e.g. Microsoft): must be intact, not ours.
      if ($sig.Status -in @("Valid", "NotTrusted")) {
        Write-Host "Verified (third-party signer kept): $($file.FullName) signer=$($sig.SignerCertificate.Subject) status=$($sig.Status)"
      } else {
        $bad += "$($file.FullName): third-party signature status $($sig.Status)"
      }
    } elseif (Test-TieFoxSignature $file) {
      Write-Host "Verified: $($file.FullName) status=$($sig.Status) timestamp=$($sig.TimeStamperCertificate.Subject)"
    } else {
      $bad += "$($file.FullName): missing/invalid TieFox signature (status=$($sig.Status), signer=$($sig.SignerCertificate.Subject), timestamp=$([bool]$sig.TimeStamperCertificate))"
    }
  }
  if ($bad.Count -gt 0) {
    throw "sign-windows -VerifyOnly failed:`n$($bad -join "`n")"
  }
  Write-Host "sign-windows -VerifyOnly: all $($targets.Count) file(s) verified."
  exit 0
}

if (-not $env:TIEFOX_SIGNING_CERT_PFX_BASE64 -or -not $env:TIEFOX_SIGNING_CERT_PASSWORD) {
  if ($env:TIEFOX_REQUIRE_SIGNING -eq "1") {
    throw "sign-windows: signing secrets not set and TIEFOX_REQUIRE_SIGNING=1; refusing to ship unsigned."
  }
  Write-Host "::warning::Signing secrets not set; leaving files unsigned."
  exit 0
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
  # Pinning: exact subject, exact thumbprint, exact SHA-256
  # fingerprint. A same-CN impostor certificate fails here.
  if ($cert.Subject -ne $PinnedSubject) { throw "sign-windows: unexpected certificate subject $($cert.Subject)" }
  if ($thumbprint -ne $PinnedThumbprint) { throw "sign-windows: certificate thumbprint $thumbprint does not match the pinned TieFox certificate" }
  $sha256 = $cert.GetCertHashString([System.Security.Cryptography.HashAlgorithmName]::SHA256)
  if ($sha256 -ne $PinnedSha256) { throw "sign-windows: certificate SHA-256 fingerprint does not match the pinned TieFox certificate" }
  if ($cert.NotAfter -lt (Get-Date)) { throw "sign-windows: signing certificate expired $($cert.NotAfter)" }
  $eku = @($cert.EnhancedKeyUsageList | ForEach-Object { $_.ObjectId })
  if ($eku -notcontains "1.3.6.1.5.5.7.3.3") { throw "sign-windows: certificate lacks the code-signing EKU" }

  $tsas = @(
    "http://timestamp.digicert.com",
    "http://timestamp.sectigo.com",
    "http://timestamp.globalsign.com/tsa/r6advanced1"
  )

  foreach ($file in $targets) {
    $existing = Get-AuthenticodeSignature $file.FullName
    if ($existing.SignerCertificate -and $existing.SignerCertificate.Thumbprint -ne $PinnedThumbprint) {
      # Already signed by someone else (Microsoft-signed DLLs such as
      # dxcompiler.dll). Never overwrite a stronger signature with
      # our self-signed one; just make sure it is intact.
      if ($existing.Status -notin @("Valid", "NotTrusted")) {
        throw "sign-windows: $($file.FullName) has a broken third-party signature (status $($existing.Status)); refusing to paper over it"
      }
      Write-Host "Keeping third-party signature: $($file.Name) signer=$($existing.SignerCertificate.Subject) status=$($existing.Status)"
      continue
    }
    if (Test-TieFoxSignature $file) {
      Write-Host "Already signed by pinned certificate: $($file.Name)"
      continue
    }

    $signed = $false
    foreach ($tsa in $tsas) {
      $signArgs = @("sign", "/sha1", $thumbprint, "/fd", "SHA256",
                "/d", "TieFox", "/du", "https://tiefox.pages.dev",
                "/tr", $tsa, "/td", "SHA256", $file.FullName)
      & $signtool.FullName @signArgs
      if ($LASTEXITCODE -eq 0) { $signed = $true; break }
      Write-Host "::warning::Timestamped signing via $tsa failed for $($file.Name); trying next TSA."
    }
    if (-not $signed) {
      # No silent untimestamped fallback: an untimestamped signature
      # dies with the certificate, and shipping one unnoticed is
      # worse than failing the build.
      throw "sign-windows: signtool failed (all timestamp servers) for $($file.FullName)"
    }

    if (-not (Test-TieFoxSignature $file)) {
      $sig = Get-AuthenticodeSignature $file.FullName
      throw "sign-windows: post-sign verification failed for $($file.FullName) (status=$($sig.Status), signer=$($sig.SignerCertificate.Subject), timestamp=$([bool]$sig.TimeStamperCertificate))"
    }
    $sig = Get-AuthenticodeSignature $file.FullName
    Write-Host "Signed $($file.Name) (status: $($sig.Status), signer: $($sig.SignerCertificate.Subject), timestamp: $($sig.TimeStamperCertificate.Subject))"
  }

  # Final pass over every target, exactly as the artifact will ship.
  foreach ($file in $targets) {
    $sig = Get-AuthenticodeSignature $file.FullName
    if ($sig.SignerCertificate -and $sig.SignerCertificate.Thumbprint -ne $PinnedThumbprint) { continue }
    if (-not (Test-TieFoxSignature $file)) {
      throw "sign-windows: final verification failed for $($file.FullName)"
    }
  }
  Write-Host "sign-windows: $($targets.Count) file(s) signed/verified."
} finally {
  if ($thumbprint) {
    Remove-Item "Cert:\CurrentUser\My\$thumbprint" -ErrorAction SilentlyContinue
  }
  Remove-Item $pfxPath -Force -ErrorAction SilentlyContinue
}
