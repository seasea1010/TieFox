#!/usr/bin/env python3
"""Tests for tiefox/release tools. Run: python3 -m unittest discover
-s tiefox/release -p 'test_*.py' (or run this file directly).

Signing tests generate a throwaway RSA key/certificate with openssl
and temporarily pin its fingerprint, so the real pinned signer is
never needed (and its private key never leaves Actions secrets).
"""
import base64
import hashlib
import io
import json
import os
import shutil
import struct
import subprocess
import sys
import tempfile
import unittest
import zipfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import manifest as manifest_tool  # noqa: E402
import verify_artifacts  # noqa: E402


def make_pe(machine=0x8664):
    data = bytearray(512)
    data[0:2] = b"MZ"
    struct.pack_into("<I", data, 0x3C, 0x80)
    data[0x80:0x84] = b"PE\x00\x00"
    struct.pack_into("<H", data, 0x84, machine)
    return bytes(data)


def make_payload_zip(path, omni_entries=None):
    if omni_entries is None:
        omni_entries = [
            "chrome/browser/content/tiefox-extensions/tieblock/manifest.json",
            "chrome/browser/content/tiefox-extensions/ublock/manifest.json",
            "chrome/browser/content/tiefox-extensions/cookie/manifest.json",
            "localization/ja/browser/browser.ftl",
            "localization/ja/branding/brand.ftl",
        ]
    omni_buffer = io.BytesIO()
    with zipfile.ZipFile(omni_buffer, "w") as omni:
        for entry in omni_entries:
            omni.writestr(entry, "{}")
    with zipfile.ZipFile(path, "w") as payload:
        payload.writestr("tiefox/tiefox.exe", make_pe())
        payload.writestr("tiefox/dxcompiler.dll", b"dll")
        payload.writestr("tiefox/browser/omni.ja", omni_buffer.getvalue())


class ClassifyTest(unittest.TestCase):
    def test_known_names(self):
        cases = {
            "TieFox-Setup-153.9.0.exe": ("windows", "x86_64", "installer"),
            "TieFox-Setup-NSIS-153.9.0.exe":
                ("windows", "x86_64", "installer-nsis"),
            "TieFox-Setup-NSIS-153.9.0-arm64.exe":
                ("windows", "arm64", "installer-nsis"),
            "TieFox-Setup-153.9.0-arm64.exe":
                ("windows", "arm64", "installer"),
            "TieFox-153.9.0-win64.zip": ("windows", "x86_64", "zip"),
            "TieFox-153.9.0-win64-aarch64.zip": ("windows", "arm64", "zip"),
            "TieFox-153.9.0.dmg": ("macos", "arm64", "dmg"),
        }
        for name, expected in cases.items():
            self.assertEqual(manifest_tool.classify(name), expected, name)

    def test_dummy_and_unknown_rejected(self):
        self.assertIsNone(manifest_tool.classify("TieFox-Setup-DUMMY-1.exe"))
        self.assertIsNone(manifest_tool.classify("firefox.exe"))
        self.assertIsNone(manifest_tool.classify("TieFox-1.tar.gz"))


class ManifestTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.tmp)
        self.installer = os.path.join(self.tmp, "TieFox-Setup-153.9.0.exe")
        with open(self.installer, "wb") as fh:
            fh.write(make_pe())

    def build(self, **kwargs):
        defaults = dict(version="153.9.0", channel="stable",
                        base_url="https://example.invalid/releases/v1",
                        artifact_paths=[self.installer],
                        released_at="2027-01-02T00:00:00Z")
        defaults.update(kwargs)
        return manifest_tool.build_manifest(**defaults)

    def test_build_and_validate(self):
        manifest = self.build()
        manifest_tool.validate_manifest(manifest)
        artifact = manifest["artifacts"][0]
        self.assertEqual(artifact["sha256"],
                         hashlib.sha256(make_pe()).hexdigest())
        self.assertTrue(artifact["url"].endswith(
            "/TieFox-Setup-153.9.0.exe"))

    def test_canonical_bytes_stable(self):
        manifest = self.build()
        shuffled = json.loads(json.dumps(manifest))
        self.assertEqual(manifest_tool.canonical_bytes(manifest),
                         manifest_tool.canonical_bytes(shuffled))

    def test_rejects_http_and_bad_version(self):
        with self.assertRaises(ValueError):
            self.build(base_url="http://example.invalid/x")
        with self.assertRaises(ValueError):
            self.build(version="latest")
        with self.assertRaises(ValueError):
            self.build(channel="nightly")

    def test_tampered_manifest_rejected(self):
        manifest = self.build()
        manifest["artifacts"][0]["url"] = "https://evil.invalid/x.exe"
        with self.assertRaises(ValueError):
            manifest_tool.validate_manifest(manifest)


@unittest.skipUnless(shutil.which("openssl"), "openssl not available")
class SigningTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.tmp)
        self.key = os.path.join(self.tmp, "key.pem")
        self.cert = os.path.join(self.tmp, "cert.der")
        subprocess.run(
            ["openssl", "req", "-x509", "-newkey", "rsa:2048",
             "-keyout", self.key, "-out", os.path.join(self.tmp, "cert.pem"),
             "-days", "1", "-nodes", "-subj", "/CN=TieFox Test"],
            check=True, capture_output=True)
        subprocess.run(
            ["openssl", "x509", "-in", os.path.join(self.tmp, "cert.pem"),
             "-outform", "DER", "-out", self.cert],
            check=True, capture_output=True)
        with open(self.cert, "rb") as fh:
            self.cert_der = fh.read()
        self.original_pin = manifest_tool.SIGNER_SHA256
        manifest_tool.SIGNER_SHA256 = hashlib.sha256(
            self.cert_der).hexdigest().upper()
        self.addCleanup(setattr, manifest_tool, "SIGNER_SHA256",
                        self.original_pin)
        installer = os.path.join(self.tmp, "TieFox-Setup-153.9.0.exe")
        with open(installer, "wb") as fh:
            fh.write(make_pe())
        manifest = manifest_tool.build_manifest(
            "153.9.0", "stable", "https://example.invalid/r", [installer],
            released_at="2027-01-02T00:00:00Z")
        self.manifest_bytes = manifest_tool.canonical_bytes(manifest)
        self.manifest_path = os.path.join(self.tmp, "update-manifest.json")
        with open(self.manifest_path, "wb") as fh:
            fh.write(self.manifest_bytes)

    def sign(self):
        sig_path = self.manifest_path + ".sig"
        rc = manifest_tool.main(
            ["sign", "--manifest", self.manifest_path, "--key", self.key,
             "--out", sig_path])
        self.assertEqual(rc, 0)
        with open(sig_path, encoding="ascii") as fh:
            return base64.b64decode(fh.read().strip())

    def test_sign_and_verify_roundtrip(self):
        signature = self.sign()
        manifest = manifest_tool.verify_manifest_bytes(
            self.manifest_bytes, signature, self.cert_der)
        self.assertEqual(manifest["version"], "153.9.0")

    def test_tampered_bytes_fail(self):
        signature = self.sign()
        tampered = self.manifest_bytes.replace(b"153.9.0", b"153.9.1")
        with self.assertRaises(ValueError):
            manifest_tool.verify_manifest_bytes(
                tampered, signature, self.cert_der)

    def test_wrong_certificate_fails(self):
        signature = self.sign()
        manifest_tool.SIGNER_SHA256 = self.original_pin
        with self.assertRaises(ValueError):
            manifest_tool.verify_manifest_bytes(
                self.manifest_bytes, signature, self.cert_der)


class VerifyArtifactsTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.tmp)

    def write_dist(self, installer_machine=0x8664, omni_entries=None):
        installer = os.path.join(self.tmp, "TieFox-Setup-153.9.0.exe")
        with open(installer, "wb") as fh:
            fh.write(make_pe(installer_machine))
        payload = os.path.join(self.tmp, "TieFox-153.9.0-win64.zip")
        make_payload_zip(payload, omni_entries)
        lines = []
        for name in sorted(os.listdir(self.tmp)):
            lines.append(f"{verify_artifacts.sha256_file(os.path.join(self.tmp, name))}  {name}")
        with open(os.path.join(self.tmp, "SHA256SUMS.txt"), "w") as fh:
            fh.write("\n".join(lines) + "\n")

    def test_good_dist_passes(self):
        self.write_dist()
        errors = verify_artifacts.verify(
            self.tmp, version="153.9.0", required_kinds=["installer", "zip"])
        self.assertEqual(errors, [])

    def test_wrong_arch_fails(self):
        self.write_dist(installer_machine=0xAA64)
        errors = verify_artifacts.verify(self.tmp, version="153.9.0")
        self.assertTrue(any("PE machine" in e for e in errors), errors)

    def test_missing_ja_fails(self):
        self.write_dist(omni_entries=[
            "chrome/browser/content/tiefox-extensions/tieblock/manifest.json",
            "chrome/browser/content/tiefox-extensions/ublock/manifest.json",
            "chrome/browser/content/tiefox-extensions/cookie/manifest.json",
        ])
        errors = verify_artifacts.verify(self.tmp, version="153.9.0")
        self.assertTrue(any("Japanese locale" in e for e in errors), errors)

    def test_checksum_mismatch_fails(self):
        self.write_dist()
        with open(os.path.join(self.tmp, "TieFox-Setup-153.9.0.exe"),
                  "ab") as fh:
            fh.write(b"tamper")
        errors = verify_artifacts.verify(self.tmp, version="153.9.0")
        self.assertTrue(any("SHA-256" in e for e in errors), errors)

    def test_dummy_fails(self):
        self.write_dist()
        dummy = os.path.join(self.tmp, "TieFox-Setup-DUMMY-153.9.0.exe")
        with open(dummy, "wb") as fh:
            fh.write(make_pe())
        errors = verify_artifacts.verify(self.tmp, version="153.9.0")
        self.assertTrue(any("dummy" in e for e in errors), errors)


if __name__ == "__main__":
    unittest.main(verbosity=2)
