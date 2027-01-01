# Append the browser payload zip to the published single-file setup
# exe as an overlay, instead of embedding it in the assembly.
#
# Why: WinUI single-file publish requires
# IncludeAllContentForSelfExtract, so the whole bundle is extracted
# to %TEMP% on the first launch of each version. An embedded
# payload meant extracting the entire browser-sized zip (inside
# TieFoxSetup.dll) before the window could appear. As an overlay
# after the bundle it is never extracted and is only read when an
# install actually runs (see Payload in TieFoxSetup/Program.cs).
#
# Layout appended after the bundle:
#   [payload.zip bytes][magic "TFXPAY01" 8 bytes][int64 LE length]
# Signing afterwards is fine: Authenticode appends its certificate
# table after the overlay, and the reader locates the footer via
# the PE certificate-table offset (with a bounded scan fallback).
param(
    [Parameter(Mandatory = $true)][string]$SetupExe,
    [Parameter(Mandatory = $true)][string]$PayloadZip
)
$ErrorActionPreference = 'Stop'

if (-not (Test-Path $SetupExe)) { throw "setup exe not found: $SetupExe" }
if (-not (Test-Path $PayloadZip)) { throw "payload zip not found: $PayloadZip" }
$payloadLength = (Get-Item $PayloadZip).Length
if ($payloadLength -le 0) { throw "payload zip is empty: $PayloadZip" }

$magic = [Text.Encoding]::ASCII.GetBytes('TFXPAY01')

# The payload must really be a zip (local file or empty archive).
$head = [byte[]]::new(4)
$in = [IO.File]::OpenRead($PayloadZip)
try { if ($in.Read($head, 0, 4) -ne 4) { throw "payload zip too small: $PayloadZip" } }
finally { $in.Dispose() }
if ($head[0] -ne 0x50 -or $head[1] -ne 0x4B -or
    -not (($head[2] -eq 3 -and $head[3] -eq 4) -or ($head[2] -eq 5 -and $head[3] -eq 6))) {
    throw "payload is not a zip file: $PayloadZip"
}

# Refuse to append twice: a second overlay would leave the first
# payload as dead weight and confuse the footer location.
$setupLength = (Get-Item $SetupExe).Length
if ($setupLength -ge 16) {
    $tail = [byte[]]::new(16)
    $fs = [IO.File]::OpenRead($SetupExe)
    try {
        $fs.Position = $setupLength - 16
        if ($fs.Read($tail, 0, 16) -eq 16) {
            $same = $true
            for ($i = 0; $i -lt 8; $i++) { if ($tail[$i] -ne $magic[$i]) { $same = $false } }
            if ($same) { throw "payload overlay already appended: $SetupExe" }
        }
    }
    finally { $fs.Dispose() }
}

$out = [IO.File]::Open($SetupExe, [IO.FileMode]::Append, [IO.FileAccess]::Write, [IO.FileShare]::None)
try {
    $in = [IO.File]::OpenRead($PayloadZip)
    try { $in.CopyTo($out) } finally { $in.Dispose() }
    $footer = [byte[]]::new(16)
    [Array]::Copy($magic, 0, $footer, 0, 8)
    [Array]::Copy([BitConverter]::GetBytes([int64]$payloadLength), 0, $footer, 8, 8)
    $out.Write($footer, 0, $footer.Length)
}
finally { $out.Dispose() }

# Verify the footer we just wrote reads back exactly, so a broken
# overlay fails the build here instead of on the user's PC. The
# setup's own --selftest (run by the workflows after this) is the
# end-to-end check that the reader finds the payload.
$expectedLength = $setupLength + $payloadLength + 16
$actualLength = (Get-Item $SetupExe).Length
if ($actualLength -ne $expectedLength) {
    throw "setup size mismatch after append: expected $expectedLength, got $actualLength"
}
$tail = [byte[]]::new(16)
$fs = [IO.File]::OpenRead($SetupExe)
try {
    $fs.Position = $actualLength - 16
    if ($fs.Read($tail, 0, 16) -ne 16) { throw "cannot read back overlay footer: $SetupExe" }
}
finally { $fs.Dispose() }
for ($i = 0; $i -lt 8; $i++) {
    if ($tail[$i] -ne $magic[$i]) { throw "overlay footer magic mismatch: $SetupExe" }
}
$recorded = [BitConverter]::ToInt64($tail, 8)
if ($recorded -ne $payloadLength) {
    throw "overlay footer length mismatch: recorded $recorded, payload $payloadLength"
}
Write-Host "appended payload overlay: $payloadLength bytes -> $SetupExe ($actualLength bytes total)"
