#!/usr/bin/env python3
"""Verify TieFox build artifacts before they are uploaded or released.

The build workflows already check pieces inline (omni.ja contents,
signatures via tiefox/tools/sign-windows.ps1, SHA256SUMS.txt written
after signing). This script is the single gate that re-checks the
exact files that will leave the runner, so the release workflow can
run the same verification on downloaded artifacts:

  * every file named in SHA256SUMS.txt exists and hashes to the
    recorded value, and no distributable file is missing from it
  * installer/zip names carry the expected version (when given) and
    classify as known TieFox artifacts (no DUMMY payloads)
  * Windows executables are PE files for the architecture their name
    claims (x86_64 = 0x8664, arm64 = 0xAA64); the NSIS fallback
    installer's stub is always 32-bit x86 (0x014c) whatever payload
    architecture it carries, so installer-nsis is checked for that
  * the payload zip really contains the browser executable,
    dxcompiler.dll (WebGPU) and browser/omni.ja, and that omni.ja
    contains the Japanese locale and the built-in add-on manifests

Usage:
  python3 tiefox/release/verify_artifacts.py DIST_DIR [--version V]
      [--require installer,zip] [--sums SHA256SUMS.txt]

Exit code is non-zero with one ERROR line per problem found; all
problems are reported, not just the first.
"""
import argparse
import hashlib
import os
import re
import struct
import sys
import zipfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import manifest as manifest_tool  # noqa: E402

PE_MACHINES = {"x86_64": 0x8664, "arm64": 0xAA64}
DISTRIBUTABLE_RE = re.compile(r"^TieFox-.*\.(exe|zip|dmg)$")
OMNI_REQUIRED = [
    "content/tiefox-extensions/tieblock/manifest.json",
    "content/tiefox-extensions/ublock/manifest.json",
    "content/tiefox-extensions/cookie/manifest.json",
]
OMNI_JA_PATTERNS = [
    re.compile(r"(^|/)ja/.*browser\.ftl$"),
    re.compile(r"(^|/)ja/.*brand\.ftl$"),
]


def sha256_file(path):
    digest = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def pe_machine(path):
    """Return the PE COFF machine type, or None if not a PE file."""
    with open(path, "rb") as fh:
        header = fh.read(4096)
    if len(header) < 0x40 or header[:2] != b"MZ":
        return None
    pe_offset = struct.unpack_from("<I", header, 0x3C)[0]
    if pe_offset + 6 > len(header):
        with open(path, "rb") as fh:
            fh.seek(pe_offset)
            header = fh.read(6)
        if len(header) < 6 or header[:4] != b"PE\x00\x00":
            return None
        return struct.unpack_from("<H", header, 4)[0]
    if header[pe_offset:pe_offset + 4] != b"PE\x00\x00":
        return None
    return struct.unpack_from("<H", header, pe_offset + 4)[0]


def parse_sums(path, errors):
    entries = {}
    try:
        with open(path, "r", encoding="ascii") as fh:
            lines = fh.read().splitlines()
    except OSError as e:
        errors.append(f"cannot read checksums file {path}: {e}")
        return entries
    for line in lines:
        line = line.strip()
        if not line:
            continue
        match = re.match(r"^([0-9a-fA-F]{64})[ \t]+\*?(.+)$", line)
        if not match:
            errors.append(f"malformed SHA256SUMS line: {line!r}")
            continue
        name = os.path.basename(match.group(2).strip())
        if name in entries:
            errors.append(f"duplicate SHA256SUMS entry: {name}")
        entries[name] = match.group(1).lower()
    if not entries:
        errors.append(f"no entries in {path}")
    return entries


def check_zip(path, name, errors):
    try:
        archive = zipfile.ZipFile(path)
    except (OSError, zipfile.BadZipFile) as e:
        errors.append(f"{name}: not a readable zip: {e}")
        return
    with archive:
        names = [n.replace("\\", "/") for n in archive.namelist()]
        if not any(re.search(r"(^|/)(tiefox|firefox)\.exe$", n)
                   for n in names):
            errors.append(f"{name}: payload zip has no tiefox.exe")
        if not any(n.endswith("/dxcompiler.dll") or n == "dxcompiler.dll"
                   for n in names):
            errors.append(f"{name}: dxcompiler.dll missing (WebGPU broken)")
        omni_names = [n for n in names
                      if n.endswith("browser/omni.ja") or n == "omni.ja"]
        if not omni_names:
            errors.append(f"{name}: browser/omni.ja missing from payload")
            return
        # omni.ja is itself a zip; check its table of contents without
        # extracting the whole archive to disk.
        import io
        try:
            omni_bytes = archive.read(omni_names[0])
            omni = zipfile.ZipFile(io.BytesIO(omni_bytes))
        except (KeyError, OSError, zipfile.BadZipFile,
                RuntimeError) as e:
            errors.append(f"{name}: omni.ja unreadable: {e}")
            return
        with omni:
            entries = [n.replace("\\", "/") for n in omni.namelist()]
        for required in OMNI_REQUIRED:
            if not any(n.endswith(required) for n in entries):
                errors.append(
                    f"{name}: built-in add-on missing from omni.ja: "
                    f"{required}")
        for pattern in OMNI_JA_PATTERNS:
            if not any(pattern.search(n) for n in entries):
                errors.append(
                    f"{name}: Japanese locale missing from omni.ja "
                    f"(pattern {pattern.pattern})")


def verify(dist_dir, version=None, required_kinds=(), sums_name="SHA256SUMS.txt"):
    errors = []
    if not os.path.isdir(dist_dir):
        return [f"dist directory not found: {dist_dir}"]
    files = sorted(os.listdir(dist_dir))
    distributables = [f for f in files
                      if DISTRIBUTABLE_RE.match(f)
                      and os.path.isfile(os.path.join(dist_dir, f))]
    if not distributables:
        errors.append(f"no TieFox distributables in {dist_dir}")
    sums = parse_sums(os.path.join(dist_dir, sums_name), errors)
    kinds_present = set()
    for name in distributables:
        path = os.path.join(dist_dir, name)
        if "DUMMY" in name:
            errors.append(f"{name}: dummy payload must never ship")
            continue
        kind = manifest_tool.classify(name)
        if kind is None:
            errors.append(f"{name}: unrecognised artifact name")
            continue
        platform, arch, artifact_kind = kind
        kinds_present.add(artifact_kind)
        if version and version not in name:
            errors.append(f"{name}: does not carry version {version}")
        if os.path.getsize(path) == 0:
            errors.append(f"{name}: empty file")
        recorded = sums.get(name)
        if recorded is None:
            errors.append(f"{name}: missing from {sums_name}")
        elif sha256_file(path) != recorded:
            errors.append(f"{name}: SHA-256 does not match {sums_name}")
        if name.endswith(".exe"):
            machine = pe_machine(path)
            # NSIS stubs are 32-bit x86 even when the payload inside
            # is x86_64 or arm64 (Build #46: TieFox-Setup-NSIS-*.exe
            # is 0x014c by design, not a wrong-arch build).
            if artifact_kind == "installer-nsis":
                expected = 0x014C
                arch = "x86 (NSIS stub)"
            else:
                expected = PE_MACHINES.get(arch)
            if machine is None:
                errors.append(f"{name}: not a PE executable")
            elif expected is not None and machine != expected:
                errors.append(
                    f"{name}: PE machine {machine:#06x} != {arch} "
                    f"({expected:#06x})")
        if artifact_kind == "zip":
            check_zip(path, name, errors)
    for name in sums:
        if name not in distributables:
            errors.append(f"{sums_name} lists {name} but it is not in "
                          f"{dist_dir}")
    for required in required_kinds:
        if required not in kinds_present:
            errors.append(f"required artifact kind missing: {required} "
                          f"(present: {sorted(kinds_present)})")
    return errors


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("dist_dir")
    parser.add_argument("--version")
    parser.add_argument("--require", default="",
                        help="comma-separated artifact kinds that must "
                             "be present, e.g. installer,zip")
    parser.add_argument("--sums", default="SHA256SUMS.txt")
    args = parser.parse_args(argv)
    required = [k.strip() for k in args.require.split(",") if k.strip()]
    errors = verify(args.dist_dir, version=args.version,
                    required_kinds=required, sums_name=args.sums)
    if errors:
        for error in errors:
            print(f"ERROR: {error}", file=sys.stderr)
        print(f"artifact verification FAILED ({len(errors)} problems)",
              file=sys.stderr)
        return 1
    print(f"artifact verification OK: {args.dist_dir}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
