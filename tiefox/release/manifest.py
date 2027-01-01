#!/usr/bin/env python3
"""Create and verify the TieFox signed update manifest.

TieFox has no MAR updater (mozconfig --disable-updater, see
tiefox/docs/UPDATE-AND-SIGNING.md). Updates are delivered as a new
installer, and the browser only *checks* for a newer version. That
check must not trust the network or the static host, so the manifest
at https://tiefox.pages.dev/update-manifest.json is signed with the
same pinned TieFox code-signing key that signs the Windows binaries
(public certificate: tiefox/docs/tiefox-signing-cert.cer, SHA-256
fingerprint pinned below and in the browser module). The detached
signature lives at update-manifest.json.sig (base64, one line).

Signature scheme: RSASSA-PKCS1-v1_5 with SHA-256 over the exact
manifest file bytes. The manifest is written in a canonical JSON form
(sorted keys, no insignificant whitespace, UTF-8, trailing newline)
so the signed bytes are reproducible from the parsed content, but
verification always runs over the file bytes as served, never over a
re-serialization.

Commands:
  create  --version V --channel C --base-url URL --artifact FILE...
          --out update-manifest.json [--notes-url URL]
          [--released-at ISO8601] [--min-version V]
  sign    --manifest M --key PEM --out M.sig
          (release workflow only; the key comes from the Actions
          secret, is written to a temp file by the workflow, and is
          never printed)
  verify  --manifest M --sig M.sig [--cert tiefox-signing-cert.cer]
          [--expect-version V] [--expect-channel C]

Exit code is non-zero on any mismatch. Nothing here silently passes:
a missing file, a wrong fingerprint, a bad signature, a malformed
manifest or a non-HTTPS artifact URL all fail.
"""
import argparse
import base64
import hashlib
import json
import os
import re
import subprocess
import sys
from datetime import datetime, timezone

SCHEMA = 1
PRODUCT = "TieFox"
# Pinned signer: tiefox/docs/tiefox-signing-cert.cer. Keep in sync with
# tiefox/docs/UPDATE-AND-SIGNING.md, tiefox/tools/sign-windows.ps1 and
# browser/modules/TieFoxUpdateCheck.sys.mjs.
SIGNER_SHA256 = (
    "F8726112536460A52617E34BB4AD59E7484F8FCF1F2851DCFCFB6531142790BF"
)
VERSION_RE = re.compile(r"^\d+(\.\d+){1,3}([a-z]+\d*)?$")
SHA256_RE = re.compile(r"^[0-9a-f]{64}$")
# Artifact file name -> (platform, arch, kind). Names are the ones the
# build workflows actually emit; anything else is rejected so a stray
# file cannot slip into a signed manifest.
ARTIFACT_KINDS = [
    (re.compile(r"^TieFox-Setup-NSIS-.+-arm64\.exe$"),
     ("windows", "arm64", "installer-nsis")),
    (re.compile(r"^TieFox-Setup-NSIS-.+\.exe$"),
     ("windows", "x86_64", "installer-nsis")),
    (re.compile(r"^TieFox-Setup-(?!DUMMY-).+-arm64\.exe$"),
     ("windows", "arm64", "installer")),
    (re.compile(r"^TieFox-Setup-(?!NSIS-)(?!DUMMY-).+\.exe$"),
     ("windows", "x86_64", "installer")),
    (re.compile(r"^TieFox-.+-win64\.zip$"), ("windows", "x86_64", "zip")),
    (re.compile(r"^TieFox-.+-win64-aarch64\.zip$"),
     ("windows", "arm64", "zip")),
    (re.compile(r"^TieFox-.+\.dmg$"), ("macos", "arm64", "dmg")),
]


def fail(message):
    print(f"ERROR: {message}", file=sys.stderr)
    return 1


def canonical_bytes(manifest):
    text = json.dumps(manifest, sort_keys=True, separators=(",", ":"),
                      ensure_ascii=False)
    return (text + "\n").encode("utf-8")


def classify(name):
    for pattern, kind in ARTIFACT_KINDS:
        if pattern.match(name):
            return kind
    return None


def sha256_file(path):
    digest = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def build_manifest(version, channel, base_url, artifact_paths,
                   notes_url=None, released_at=None, min_version=None):
    if not VERSION_RE.match(version):
        raise ValueError(f"invalid version: {version!r}")
    if channel not in ("stable", "beta"):
        raise ValueError(f"invalid channel: {channel!r}")
    if not base_url.startswith("https://"):
        raise ValueError(f"base-url must be https: {base_url!r}")
    if min_version is not None and not VERSION_RE.match(min_version):
        raise ValueError(f"invalid min-version: {min_version!r}")
    if notes_url is not None and not notes_url.startswith("https://"):
        raise ValueError(f"notes-url must be https: {notes_url!r}")
    if not artifact_paths:
        raise ValueError("at least one artifact is required")
    artifacts = []
    seen = set()
    for path in artifact_paths:
        name = os.path.basename(path)
        if name in seen:
            raise ValueError(f"duplicate artifact: {name}")
        seen.add(name)
        kind = classify(name)
        if kind is None:
            raise ValueError(
                f"unrecognised artifact name (refusing to sign): {name}")
        if not os.path.isfile(path):
            raise ValueError(f"artifact not found: {path}")
        platform, arch, artifact_kind = kind
        artifacts.append({
            "name": name,
            "url": base_url.rstrip("/") + "/" + name,
            "sha256": sha256_file(path),
            "size": os.path.getsize(path),
            "platform": platform,
            "arch": arch,
            "kind": artifact_kind,
        })
    artifacts.sort(key=lambda a: a["name"])
    manifest = {
        "schema": SCHEMA,
        "product": PRODUCT,
        "channel": channel,
        "version": version,
        "releasedAt": released_at or datetime.now(timezone.utc).strftime(
            "%Y-%m-%dT%H:%M:%SZ"),
        "signerSha256": SIGNER_SHA256,
        "artifacts": artifacts,
    }
    if notes_url:
        manifest["notesUrl"] = notes_url
    if min_version:
        manifest["minVersion"] = min_version
    return manifest


def validate_manifest(manifest):
    """Structural validation shared by create/verify. Raises ValueError."""
    if not isinstance(manifest, dict):
        raise ValueError("manifest is not a JSON object")
    if manifest.get("schema") != SCHEMA:
        raise ValueError(f"unsupported schema: {manifest.get('schema')!r}")
    if manifest.get("product") != PRODUCT:
        raise ValueError(f"wrong product: {manifest.get('product')!r}")
    if manifest.get("channel") not in ("stable", "beta"):
        raise ValueError(f"wrong channel: {manifest.get('channel')!r}")
    version = manifest.get("version", "")
    if not isinstance(version, str) or not VERSION_RE.match(version):
        raise ValueError(f"invalid version: {version!r}")
    if manifest.get("signerSha256") != SIGNER_SHA256:
        raise ValueError("signerSha256 does not match the pinned signer")
    released = manifest.get("releasedAt", "")
    try:
        datetime.strptime(released, "%Y-%m-%dT%H:%M:%SZ")
    except (TypeError, ValueError):
        raise ValueError(f"invalid releasedAt: {released!r}")
    for key in ("notesUrl",):
        if key in manifest and not str(manifest[key]).startswith("https://"):
            raise ValueError(f"{key} must be https")
    if "minVersion" in manifest and not VERSION_RE.match(
            str(manifest["minVersion"])):
        raise ValueError("invalid minVersion")
    artifacts = manifest.get("artifacts")
    if not isinstance(artifacts, list) or not artifacts:
        raise ValueError("manifest has no artifacts")
    seen = set()
    for artifact in artifacts:
        if not isinstance(artifact, dict):
            raise ValueError("artifact entry is not an object")
        name = artifact.get("name", "")
        if name in seen:
            raise ValueError(f"duplicate artifact: {name}")
        seen.add(name)
        kind = classify(name)
        if kind is None:
            raise ValueError(f"unrecognised artifact name: {name}")
        platform, arch, artifact_kind = kind
        if (artifact.get("platform"), artifact.get("arch"),
                artifact.get("kind")) != (platform, arch, artifact_kind):
            raise ValueError(f"artifact metadata mismatch for {name}")
        url = artifact.get("url", "")
        if not url.startswith("https://") or not url.endswith("/" + name):
            raise ValueError(f"artifact url mismatch for {name}: {url!r}")
        if not SHA256_RE.match(str(artifact.get("sha256", ""))):
            raise ValueError(f"artifact sha256 invalid for {name}")
        size = artifact.get("size")
        if not isinstance(size, int) or size <= 0:
            raise ValueError(f"artifact size invalid for {name}")
    return manifest


# --- RSA verification from the pinned certificate (stdlib only) ---

def _read_der_length(data, pos):
    first = data[pos]
    pos += 1
    if first < 0x80:
        return first, pos
    count = first & 0x7F
    if count == 0 or count > 4:
        raise ValueError("unsupported DER length")
    return int.from_bytes(data[pos:pos + count], "big"), pos + count


def _read_der_tlv(data, pos):
    tag = data[pos]
    pos += 1
    length, pos = _read_der_length(data, pos)
    end = pos + length
    if end > len(data):
        raise ValueError("truncated DER")
    return tag, data[pos:end], end


def rsa_public_key_from_cert(cert_der):
    """Extract (modulus, exponent) from an X.509 certificate DER.

    Certificate ::= SEQUENCE { tbsCertificate, signatureAlgorithm,
    signatureValue }; TBSCertificate starts with an optional [0]
    version, then serial, signature, issuer, validity, subject and
    subjectPublicKeyInfo ::= SEQUENCE { algorithm, BIT STRING } whose
    payload is RSAPublicKey ::= SEQUENCE { modulus, publicExponent }.
    """
    tag, cert_body, _ = _read_der_tlv(cert_der, 0)
    if tag != 0x30:
        raise ValueError("certificate is not a SEQUENCE")
    tag, tbs, _ = _read_der_tlv(cert_body, 0)
    if tag != 0x30:
        raise ValueError("tbsCertificate is not a SEQUENCE")
    pos = 0
    fields = []
    while pos < len(tbs) and len(fields) < 7:
        tag, value, pos = _read_der_tlv(tbs, pos)
        fields.append((tag, value))
    # Skip the explicit [0] version when present.
    if fields and fields[0][0] == 0xA0:
        fields = fields[1:]
    if len(fields) < 6:
        raise ValueError("tbsCertificate too short")
    spki_tag, spki = fields[5]
    if spki_tag != 0x30:
        raise ValueError("subjectPublicKeyInfo is not a SEQUENCE")
    _alg_tag, _alg, pos = _read_der_tlv(spki, 0)
    bit_tag, bit_string, _ = _read_der_tlv(spki, pos)
    if bit_tag != 0x03 or not bit_string or bit_string[0] != 0:
        raise ValueError("subjectPublicKey is not a byte-aligned BIT STRING")
    tag, rsa_body, _ = _read_der_tlv(bit_string[1:], 0)
    if tag != 0x30:
        raise ValueError("RSAPublicKey is not a SEQUENCE")
    mod_tag, modulus, pos = _read_der_tlv(rsa_body, 0)
    exp_tag, exponent, _ = _read_der_tlv(rsa_body, pos)
    if mod_tag != 0x02 or exp_tag != 0x02:
        raise ValueError("RSAPublicKey fields are not INTEGERs")
    return (int.from_bytes(modulus, "big"),
            int.from_bytes(exponent, "big"))


# DigestInfo prefix for SHA-256 (RFC 8017).
_SHA256_DIGEST_INFO_PREFIX = bytes.fromhex(
    "3031300d060960864801650304020105000420")


def rsa_pkcs1_v15_sha256_verify(message, signature, modulus, exponent):
    key_bytes = (modulus.bit_length() + 7) // 8
    if len(signature) != key_bytes:
        return False
    sig_int = int.from_bytes(signature, "big")
    if sig_int >= modulus:
        return False
    encoded = pow(sig_int, exponent, modulus).to_bytes(key_bytes, "big")
    digest_info = _SHA256_DIGEST_INFO_PREFIX + hashlib.sha256(
        message).digest()
    if len(encoded) < len(digest_info) + 11:
        return False
    expected = (b"\x00\x01" + b"\xff" * (
        len(encoded) - len(digest_info) - 3) + b"\x00" + digest_info)
    # Constant-time-ish comparison; both sides are public values, but
    # do not short-circuit on the first differing byte anyway.
    diff = 0
    for a, b in zip(encoded, expected):
        diff |= a ^ b
    return diff == 0


def verify_manifest_bytes(manifest_bytes, signature, cert_der):
    fingerprint = hashlib.sha256(cert_der).hexdigest().upper()
    if fingerprint != SIGNER_SHA256:
        raise ValueError(
            f"certificate fingerprint {fingerprint} != pinned signer")
    manifest = validate_manifest(json.loads(manifest_bytes.decode("utf-8")))
    modulus, exponent = rsa_public_key_from_cert(cert_der)
    if not rsa_pkcs1_v15_sha256_verify(manifest_bytes, signature,
                                       modulus, exponent):
        raise ValueError("signature verification failed")
    return manifest


def cmd_create(args):
    try:
        manifest = build_manifest(
            args.version, args.channel, args.base_url, args.artifact,
            notes_url=args.notes_url, released_at=args.released_at,
            min_version=args.min_version)
        validate_manifest(manifest)
    except ValueError as e:
        return fail(str(e))
    with open(args.out, "wb") as fh:
        fh.write(canonical_bytes(manifest))
    print(f"wrote {args.out}: TieFox {manifest['version']} "
          f"({manifest['channel']}), {len(manifest['artifacts'])} artifacts")
    for artifact in manifest["artifacts"]:
        print(f"  {artifact['sha256']}  {artifact['name']} "
              f"({artifact['size']} bytes)")
    return 0


def cmd_sign(args):
    # openssl does the signing; the private key stays in the file the
    # workflow prepared from the secret and is never echoed.
    result = subprocess.run(
        ["openssl", "dgst", "-sha256", "-sign", args.key,
         "-out", args.out + ".bin", args.manifest],
        capture_output=True, text=True)
    if result.returncode != 0:
        return fail(f"openssl signing failed: {result.stderr.strip()}")
    with open(args.out + ".bin", "rb") as fh:
        signature = fh.read()
    os.remove(args.out + ".bin")
    with open(args.out, "w", encoding="ascii") as fh:
        fh.write(base64.b64encode(signature).decode("ascii") + "\n")
    print(f"wrote {args.out} ({len(signature)} byte signature)")
    return 0


def cmd_verify(args):
    try:
        with open(args.manifest, "rb") as fh:
            manifest_bytes = fh.read()
        with open(args.sig, "r", encoding="ascii") as fh:
            signature = base64.b64decode(fh.read().strip(), validate=True)
        with open(args.cert, "rb") as fh:
            cert_der = fh.read()
        manifest = verify_manifest_bytes(manifest_bytes, signature, cert_der)
    except (OSError, ValueError) as e:
        return fail(str(e))
    if args.expect_version and manifest["version"] != args.expect_version:
        return fail(f"version {manifest['version']} != "
                    f"expected {args.expect_version}")
    if args.expect_channel and manifest["channel"] != args.expect_channel:
        return fail(f"channel {manifest['channel']} != "
                    f"expected {args.expect_channel}")
    print(f"manifest OK: TieFox {manifest['version']} "
          f"({manifest['channel']}), released {manifest['releasedAt']}, "
          f"{len(manifest['artifacts'])} artifacts, "
          f"signer {SIGNER_SHA256[:16]}...")
    return 0


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)

    create = sub.add_parser("create")
    create.add_argument("--version", required=True)
    create.add_argument("--channel", default="stable")
    create.add_argument("--base-url", required=True,
                        help="https URL the artifacts are served from, "
                             "e.g. the GitHub Release download URL")
    create.add_argument("--artifact", action="append", required=True)
    create.add_argument("--notes-url")
    create.add_argument("--released-at")
    create.add_argument("--min-version")
    create.add_argument("--out", default="update-manifest.json")
    create.set_defaults(func=cmd_create)

    sign = sub.add_parser("sign")
    sign.add_argument("--manifest", required=True)
    sign.add_argument("--key", required=True, help="PEM private key file")
    sign.add_argument("--out", default="update-manifest.json.sig")
    sign.set_defaults(func=cmd_sign)

    verify = sub.add_parser("verify")
    verify.add_argument("--manifest", required=True)
    verify.add_argument("--sig", required=True)
    verify.add_argument("--cert", default="tiefox/docs/tiefox-signing-cert.cer")
    verify.add_argument("--expect-version")
    verify.add_argument("--expect-channel")
    verify.set_defaults(func=cmd_verify)

    args = parser.parse_args(argv)
    return args.func(args)


if __name__ == "__main__":
    sys.exit(main())
