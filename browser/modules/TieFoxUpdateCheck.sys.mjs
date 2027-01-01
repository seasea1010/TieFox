/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// TieFox update check (Phase 5).
//
// TieFox ships without the Mozilla updater (mozconfig
// --disable-updater, no MAR signing key; see
// tiefox/docs/UPDATE-AND-SIGNING.md). Updates are installed by
// re-running the installer. This module is the honest middle ground:
// it checks a *signed* manifest on tiefox.pages.dev, verifies the
// RSA signature against the pinned TieFox code-signing public key
// (same key that signs the Windows binaries), and only then tells
// the user a newer version exists. It never downloads or installs
// anything by itself, and a manifest that fails verification is
// treated as an error, never as "no update".
//
// Consent: no network traffic until the welcome flow completed AND
// the user consented to updates (tiefox.consent.updates). The manual
// check in the About dialog is an explicit user action and runs
// regardless of the background consent, but still verifies the
// signature before reporting anything.
//
// Wiring: BrowserComponents.manifest registers init() on
// browser-window-delayed-startup; init() only arms a timer (default
// 60s after delayed startup, then at most once per
// tiefox.update.checkIntervalSeconds) so startup speed is untouched.

const MANIFEST_URL = "https://tiefox.pages.dev/update-manifest.json";
const SIGNATURE_URL = MANIFEST_URL + ".sig";
const DOWNLOAD_URL = "https://tiefox.pages.dev/download/";

// Pinned signer: tiefox/docs/tiefox-signing-cert.cer
// (CN=seasea1010, O=TieFox, OU=TieFox Code Signing, C=JP, RSA 4096).
// Keep in sync with tiefox/release/manifest.py SIGNER_SHA256 and
// tiefox/docs/UPDATE-AND-SIGNING.md. Rotating the signing key means
// updating all three places in the same change.
const SIGNER_SHA256 =
  "F8726112536460A52617E34BB4AD59E7484F8FCF1F2851DCFCFB6531142790BF";
const SIGNER_PUBLIC_KEY_SPKI_BASE64 =
  "MIICIjANBgkqhkiG9w0BAQEFAAOCAg8AMIICCgKCAgEA0udCeWOrW6kfXci/jrlR" +
  "KT2YgY9nT781MBw2T6XmrcJPvlBS51lPngi9S00kmnZaER0vMkX2ioWknS/IPP9N" +
  "pOuf0RN+afUQgS7TTONfOchbYnIdjgE/WLJ7MdJZ4/rkO9q0VANl+SGCnj4W2kza" +
  "UPFU3wxKEXxSBsf7qLrHuoWwEcNUt2X+9bv7tIv1ZR+HwQ2NXZpnRIdXhfVkWdJB" +
  "CGwZEHNWxnALzvrQGBeuDik9krb6GQpt3LXQ3C57SmD9LE8jGGAg7CDZSOtJjalz" +
  "yXzY/bmGNI7piYInURujcUudYCqDEHce1Hjm19FkKvF1MjIb9vpxW49Ex0Wu/02n" +
  "+SWheRO0jgnWvIoGqmhVIeXR+GQE+unpfF6VfwFnb2HX6AJlwSM4YYvKcSeX5gCD" +
  "Wz6e+6BRmMuIvPgKa8PrKQRrvMLmWOul3I+jI9G8xSTJlH7QyH4kllyqpLKxlAnL" +
  "+fUigQ4KWqb0RqmQEVM6d9DIRCK1BTyeQGkI1Tjp2Dl74QzbCUARMHOw6RBsx3BD" +
  "dqRjH+2/9KacPfMym/Wx1SdU8zMK8c7KxKUFwCf7T3IV0UIUZEkTMUrsMgSThVY3" +
  "jpIscDasAsWJkO5AfoyC+LqD7RBIlTf9PnwIKjPX9lOhsAoRfyrfOupXmvzWVwZT" +
  "HQ2SbLfEQhbN+SqPv2hxtl0CAwEAAQ==";

const PREF_LAST_CHECK = "tiefox.update.lastCheck";
const PREF_AVAILABLE_VERSION = "tiefox.update.availableVersion";
const PREF_AVAILABLE_URL = "tiefox.update.availableUrl";
const PREF_AVAILABLE_SHA256 = "tiefox.update.availableSha256";
const PREF_LAST_ERROR = "tiefox.update.lastError";

let initialized = false;
let checkInFlight = null;
let initialTimer = null;

function base64ToBytes(base64) {
  let binary = atob(base64.replace(/\s+/g, ""));
  let bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function verifySignature(manifestBytes, signatureBytes) {
  if (!crypto?.subtle) {
    throw new Error("WebCrypto is unavailable; cannot verify update");
  }
  let key = await crypto.subtle.importKey(
    "spki",
    base64ToBytes(SIGNER_PUBLIC_KEY_SPKI_BASE64),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"]
  );
  let ok = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5",
    key,
    signatureBytes,
    manifestBytes
  );
  if (!ok) {
    throw new Error("update manifest signature verification failed");
  }
}

function validateManifest(manifest) {
  if (!manifest || typeof manifest !== "object") {
    throw new Error("update manifest is not an object");
  }
  if (manifest.schema !== 1 || manifest.product !== "TieFox") {
    throw new Error("update manifest schema/product mismatch");
  }
  if (!["stable", "beta"].includes(manifest.channel)) {
    throw new Error("update manifest channel mismatch");
  }
  if (manifest.signerSha256 !== SIGNER_SHA256) {
    throw new Error("update manifest signer mismatch");
  }
  if (!/^\d+(\.\d+){1,3}([a-z]+\d*)?$/.test(manifest.version || "")) {
    throw new Error("update manifest version invalid");
  }
  if (!Array.isArray(manifest.artifacts) || !manifest.artifacts.length) {
    throw new Error("update manifest has no artifacts");
  }
  for (let artifact of manifest.artifacts) {
    if (
      !artifact?.name ||
      // Bare filename only: no path traversal if a caller ever
      // uses it as a download filename.
      !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(artifact.name) ||
      !String(artifact.url || "").startsWith("https://") ||
      !String(artifact.url).endsWith("/" + artifact.name) ||
      !/^[0-9a-f]{64}$/.test(artifact.sha256 || "") ||
      !(artifact.size > 0)
    ) {
      throw new Error("update manifest artifact entry invalid");
    }
  }
  if (
    manifest.notesUrl &&
    !String(manifest.notesUrl).startsWith("https://")
  ) {
    throw new Error("update manifest notesUrl invalid");
  }
  return manifest;
}

function currentPlatformArch() {
  let platform = "unknown";
  if (Services.appinfo.OS === "WINNT") {
    platform = "windows";
  } else if (Services.appinfo.OS === "Darwin") {
    platform = "macos";
  } else if (Services.appinfo.OS === "Linux") {
    platform = "linux";
  }
  let arch = Services.sysinfo.get("arch");
  if (arch === "x86-64") {
    arch = "x86_64";
  } else if (arch === "aarch64") {
    arch = "arm64";
  }
  return { platform, arch };
}

function pickArtifact(manifest) {
  let { platform, arch } = currentPlatformArch();
  let candidates = manifest.artifacts.filter(
    a => a.platform === platform && a.arch === arch
  );
  // Prefer the canonical installer over the NSIS fallback and zip.
  for (let kind of ["installer", "dmg", "installer-nsis", "zip"]) {
    let found = candidates.find(a => a.kind === kind);
    if (found) {
      return found;
    }
  }
  return null;
}

async function fetchBytes(url, maxBytes = 1024 * 1024) {
  // Timeout + size cap: a hung/oversized response must not wedge
  // checkInFlight (and the About dialog) forever.
  let response = await fetch(url, {
    cache: "no-store",
    credentials: "omit",
    redirect: "error",
    signal: AbortSignal.timeout(30000),
  });
  if (response.status === 404) {
    return null;
  }
  if (!response.ok) {
    throw new Error(`update check HTTP ${response.status} for ${url}`);
  }
  let reader = response.body.getReader();
  let chunks = [];
  let total = 0;
  for (;;) {
    let { done, value } = await reader.read();
    if (done) {
      break;
    }
    total += value.length;
    if (total > maxBytes) {
      await reader.cancel();
      throw new Error(`update check response too large for ${url}`);
    }
    chunks.push(value);
  }
  let bytes = new Uint8Array(total);
  let off = 0;
  for (let chunk of chunks) {
    bytes.set(chunk, off);
    off += chunk.length;
  }
  return bytes;
}

export const TieFoxUpdateCheck = {
  // Called once per browser window on delayed startup; only the
  // first call arms the timer.
  init() {
    if (initialized) {
      return;
    }
    initialized = true;
    let delaySeconds = Services.prefs.getIntPref(
      "tiefox.update.initialDelaySeconds",
      60
    );
    initialTimer = Cc["@mozilla.org/timer;1"].createInstance(Ci.nsITimer);
    initialTimer.initWithCallback(
      () => {
        initialTimer = null;
        this.maybeCheckInBackground().catch(e =>
          console.error("TieFox update check failed", e)
        );
      },
      Math.min(86400, Math.max(0, delaySeconds)) * 1000,
      Ci.nsITimer.TYPE_ONE_SHOT
    );
  },

  backgroundAllowed() {
    return (
      Services.prefs.getBoolPref("tiefox.welcome.completed", false) &&
      Services.prefs.getBoolPref("tiefox.consent.updates", false) &&
      Services.prefs.getBoolPref("tiefox.update.checkEnabled", true)
    );
  },

  async maybeCheckInBackground() {
    if (!this.backgroundAllowed()) {
      return { status: "not-consented" };
    }
    let interval = Math.max(
      3600,
      Services.prefs.getIntPref("tiefox.update.checkIntervalSeconds", 86400)
    );
    let last = Services.prefs.getIntPref(PREF_LAST_CHECK, 0);
    if (Date.now() / 1000 - last < interval) {
      return { status: "not-due" };
    }
    let result = await this.checkNow();
    if (result.status === "update-available") {
      Services.obs.notifyObservers(
        null,
        "tiefox-update-available",
        result.version
      );
    }
    return result;
  },

  // Explicit check (About dialog button, or background when due).
  // Returns one of:
  //   { status: "no-manifest" }       nothing published yet (404)
  //   { status: "up-to-date", version }
  //   { status: "update-available", version, artifact }
  // Throws on network/signature/validation errors so callers can
  // show the failure instead of claiming "up to date".
  async checkNow() {
    if (checkInFlight) {
      return checkInFlight;
    }
    checkInFlight = (async () => {
      try {
        let manifestBytes = await fetchBytes(MANIFEST_URL);
        if (!manifestBytes) {
          Services.prefs.setIntPref(
            PREF_LAST_CHECK,
            Math.floor(Date.now() / 1000)
          );
          Services.prefs.clearUserPref(PREF_LAST_ERROR);
          return { status: "no-manifest" };
        }
        let signatureBytesRaw = await fetchBytes(SIGNATURE_URL, 65536);
        if (!signatureBytesRaw) {
          throw new Error("update manifest signature is missing");
        }
        let signatureBytes = base64ToBytes(
          new TextDecoder().decode(signatureBytesRaw)
        );
        await verifySignature(manifestBytes, signatureBytes);
        let manifest = validateManifest(
          JSON.parse(new TextDecoder().decode(manifestBytes))
        );
        Services.prefs.setIntPref(
          PREF_LAST_CHECK,
          Math.floor(Date.now() / 1000)
        );
        Services.prefs.clearUserPref(PREF_LAST_ERROR);
        let current = Services.appinfo.version;
        if (Services.vc.compare(manifest.version, current) <= 0) {
          Services.prefs.clearUserPref(PREF_AVAILABLE_VERSION);
          Services.prefs.clearUserPref(PREF_AVAILABLE_URL);
          Services.prefs.clearUserPref(PREF_AVAILABLE_SHA256);
          return { status: "up-to-date", version: current };
        }
        let artifact = pickArtifact(manifest);
        Services.prefs.setStringPref(PREF_AVAILABLE_VERSION, manifest.version);
        Services.prefs.setStringPref(
          PREF_AVAILABLE_URL,
          artifact?.url || DOWNLOAD_URL
        );
        Services.prefs.setStringPref(
          PREF_AVAILABLE_SHA256,
          artifact?.sha256 || ""
        );
        return {
          status: "update-available",
          version: manifest.version,
          currentVersion: current,
          artifact,
          notesUrl: manifest.notesUrl || DOWNLOAD_URL,
        };
      } catch (e) {
        Services.prefs.setStringPref(
          PREF_LAST_ERROR,
          String(e?.message || e)
        );
        throw e;
      } finally {
        checkInFlight = null;
      }
    })();
    return checkInFlight;
  },

  downloadUrl() {
    return Services.prefs.getStringPref(PREF_AVAILABLE_URL, DOWNLOAD_URL);
  },
};
