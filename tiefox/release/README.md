# TieFox release tools

Public release pipeline (Phase 5). The browser has no MAR updater;
updates are installer re-runs, offered in-browser only after a
signed manifest is deployed. See `tiefox/docs/UPDATE-AND-SIGNING.md`
for the policy and `browser/modules/TieFoxUpdateCheck.sys.mjs` for
the client side.

## Files

- `manifest.py` — create/sign/verify `update-manifest.json`
  (RSASSA-PKCS1-v1_5 + SHA-256, pinned TieFox signing certificate).
- `verify_artifacts.py` — gate for the exact files being shipped:
  SHA256SUMS match, known artifact names, PE architecture, payload
  zip contents (browser exe, `dxcompiler.dll`, `browser/omni.ja`
  with Japanese locale and built-in add-on manifests), no DUMMY.
- `test_release_tools.py` — unit tests (throwaway openssl key;
  the real private key never leaves Actions secrets).

Run the tests:

```sh
python3 -m unittest discover -s tiefox/release -p 'test_*.py'
```

## Releasing (soft → hard)

1. Run **Build Windows** and wait for success. Note the run id.
2. Run **Release** workflow with `stage=soft`, the version (must
   match `browser/config/version.txt`), channel, and that run id.
   It re-verifies the artifacts, creates and signs the update
   manifest, and opens a **draft** GitHub Release. Nothing reaches
   users yet.
3. Inspect the draft (files, checksums, notes). Install it on a
   real machine if at all possible.
4. Run **Release** with `stage=hard` and the same version/channel.
   It downloads the draft assets, re-verifies artifacts and the
   manifest signature, then publishes the release.
5. Deploy `update-manifest.json` and `update-manifest.json.sig`
   (attached to the release and uploaded as the
   `tiefox-update-manifest-<version>` workflow artifact) to
   tiefox.pages.dev root, together with the site update. Only then
   do installed browsers offer the update. Verify afterwards:
   `https://tiefox.pages.dev/update-manifest.json` returns the new
   version and the `.sig` verifies with
   `python3 tiefox/release/manifest.py verify ...`.

Never skip the draft stage, never publish a manifest whose
artifacts are not downloadable at the URLs inside it, and never
reuse a version number for different bytes (the manifest hashes
would no longer match what users download).
