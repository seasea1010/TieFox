/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/*
 * TieFox Chrome-extension support (Phase 3).
 *
 * Two layers live in this module:
 *
 * 1. A pure conversion core (no XPCOM): parse and verify a CRX2/CRX3
 *    package, unpack its ZIP with zip-slip / symlink / bomb guards,
 *    rewrite the manifest for Gecko, inject the compatibility shim
 *    (content/tiefox-chrome-shim.js), and repack as an XPI. This layer
 *    is unit-tested in test/xpcshell/test_tiefox_chrome_ext.js and can
 *    run anywhere with WebCrypto + CompressionStream.
 *
 * 2. A privileged install/update service (TieFoxChromeExt) that
 *    downloads CRX packages from the Chrome Web Store update endpoint,
 *    converts them, and hands the XPI to AddonManager so the normal
 *    permission prompt, install, disable, and uninstall flows apply.
 *    Converted extensions are ordinary add-ons afterwards; their
 *    Chrome origin is recorded in a registry pref so updates can be
 *    fetched from the store again.
 *
 * Signature policy: a CRX3 package must carry at least one proof whose
 * public key hashes to the crx_id in its signed header and whose
 * signature verifies over the package. When the caller knows the
 * expected Chrome ID (Web Store install/update), it must match.
 * Unsigned plain ZIPs are accepted only through the explicit local
 * file path (developer packages), never from the store endpoint.
 */

export const CHROME_ID_RE = /^[a-p]{32}$/;
export const SHIM_FILENAME = "tiefox-chrome-shim.js";
export const CONFIG_FILENAME = "tiefox-chrome-config.js";
export const METADATA_FILENAME = "tiefox-chrome-metadata.json";

const MAX_PACKAGE_BYTES = 256 * 1024 * 1024;
const MAX_ENTRIES = 20000;
const MAX_UNCOMPRESSED_BYTES = 1024 * 1024 * 1024;
const MAX_COMPRESSION_RATIO = 200;

// Permissions Gecko does not know. They are stripped from the Gecko
// manifest (an unknown permission is only a warning, but it would
// also never be granted, which breaks permissions.contains) and
// recorded as "virtual" permissions for the shim to answer for.
export const VIRTUAL_PERMISSIONS = new Set([
  "sidePanel",
  "offscreen",
  "declarativeContent",
  "readingList",
  "tts",
  "ttsEngine",
  "favicon",
  "contentSettings",
  "desktopCapture",
  "tabCapture",
  "pageCapture",
  "fontSettings",
  "power",
  "gcm",
  "instanceID",
  "accessibilityFeatures.read",
  "accessibilityFeatures.modify",
  "system.cpu",
  "system.memory",
  "system.display",
  "system.storage",
  "printerProvider",
  "printingMetrics",
  "webAuthenticationProxy",
  "mimeHandler",
  // ChromeOS-only:
  "audio",
  "certificateProvider",
  "documentScan",
  "enterprise.deviceAttributes",
  "enterprise.hardwarePlatform",
  "enterprise.networkingAttributes",
  "enterprise.platformKeys",
  "fileBrowserHandler",
  "fileSystemProvider",
  "input.ime",
  "loginState",
  "platformKeys",
  "printing",
  "vpnProvider",
]);

// Permissions that exist on both sides under the same name. Anything
// not listed here or in VIRTUAL_PERMISSIONS is kept as-is (Gecko warns
// on unknown permissions but still installs), and noted in the report
// so the conversion result is honest about what may not work.
const KNOWN_GECKO_PERMISSIONS = new Set([
  "activeTab",
  "alarms",
  "bookmarks",
  "browsingData",
  "captivePortal",
  "clipboardRead",
  "clipboardWrite",
  "contextMenus",
  "contextualIdentities",
  "cookies",
  "declarativeNetRequest",
  "declarativeNetRequestFeedback",
  "declarativeNetRequestWithHostAccess",
  "dns",
  "downloads",
  "downloads.open",
  "find",
  "geolocation",
  "history",
  "idle",
  "identity",
  "management",
  "menus",
  "menus.overrideContext",
  "nativeMessaging",
  "notifications",
  "pkcs11",
  "privacy",
  "proxy",
  "scripting",
  "search",
  "sessions",
  "storage",
  "tabGroups",
  "tabs",
  "theme",
  "topSites",
  "unlimitedStorage",
  "userScripts",
  "webNavigation",
  "webRequest",
  "webRequestBlocking",
  "webRequestFilterResponse",
  "webRequestFilterResponse.serviceWorkerScript",
]);

function fail(message) {
  throw new Error(`TieFox Chrome extension: ${message}`);
}

function concatBytes(parts) {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function readU32LE(bytes, offset) {
  return (
    (bytes[offset] |
      (bytes[offset + 1] << 8) |
      (bytes[offset + 2] << 16) |
      (bytes[offset + 3] << 24)) >>>
    0
  );
}

export function chromeIdFromHashBytes(hash) {
  // Chrome IDs are the first 16 bytes of SHA-256(public key), with
  // each hex digit mapped 0-9a-f -> a-p.
  let id = "";
  for (let i = 0; i < 16; i++) {
    id += String.fromCharCode(97 + (hash[i] >> 4));
    id += String.fromCharCode(97 + (hash[i] & 0x0f));
  }
  return id;
}

export async function chromeIdFromPublicKey(publicKeyBytes) {
  const digest = await crypto.subtle.digest("SHA-256", publicKeyBytes);
  return chromeIdFromHashBytes(new Uint8Array(digest));
}

export function parseWebStoreUrl(urlString) {
  let url;
  try {
    url = new URL(urlString);
  } catch {
    return null;
  }
  const isStore =
    (url.hostname === "chromewebstore.google.com" &&
      url.pathname.startsWith("/detail/")) ||
    (url.hostname === "chrome.google.com" &&
      url.pathname.startsWith("/webstore/detail/"));
  if (!isStore) {
    return null;
  }
  const segments = url.pathname.split("/").filter(Boolean);
  const id = segments[segments.length - 1];
  return CHROME_ID_RE.test(id) ? id : null;
}

export function webStoreCrxUrl(chromeId) {
  if (!CHROME_ID_RE.test(chromeId)) {
    fail(`invalid Chrome extension ID: ${chromeId}`);
  }
  const x = encodeURIComponent(`id=${chromeId}&installsource=ondemand&uc`);
  return (
    "https://clients2.google.com/service/update2/crx" +
    `?response=redirect&prodversion=131.0.6778.0&acceptformat=crx2,crx3&x=${x}`
  );
}

// ---------------------------------------------------------------------
// CRX parsing
// ---------------------------------------------------------------------

// Minimal protobuf reader for the CRX3 header (crx3.proto):
//   message CrxFileHeader {
//     repeated AsymmetricKeyProof sha256_with_rsa = 2;
//     repeated AsymmetricKeyProof sha256_with_ecdsa = 3;
//     bytes signed_header_data = 10000;
//   }
//   message AsymmetricKeyProof { bytes public_key = 1; bytes signature = 2; }
//   message SignedData { bytes crx_id = 1; }
function readVarint(bytes, state) {
  let value = 0n;
  let shift = 0n;
  for (;;) {
    if (state.offset >= bytes.length) {
      fail("truncated protobuf in CRX header");
    }
    const byte = bytes[state.offset++];
    value |= BigInt(byte & 0x7f) << shift;
    if (!(byte & 0x80)) {
      break;
    }
    shift += 7n;
    if (shift > 63n) {
      fail("protobuf varint too long in CRX header");
    }
  }
  return value;
}

function readProtoFields(bytes) {
  const fields = [];
  const state = { offset: 0 };
  while (state.offset < bytes.length) {
    const tag = readVarint(bytes, state);
    const fieldNumber = Number(tag >> 3n);
    const wireType = Number(tag & 7n);
    if (wireType === 0) {
      fields.push({ fieldNumber, wireType, value: readVarint(bytes, state) });
    } else if (wireType === 2) {
      const length = Number(readVarint(bytes, state));
      if (state.offset + length > bytes.length) {
        fail("truncated length-delimited protobuf field in CRX header");
      }
      fields.push({
        fieldNumber,
        wireType,
        value: bytes.slice(state.offset, state.offset + length),
      });
      state.offset += length;
    } else if (wireType === 5) {
      fields.push({
        fieldNumber,
        wireType,
        value: bytes.slice(state.offset, state.offset + 4),
      });
      state.offset += 4;
    } else if (wireType === 1) {
      fields.push({
        fieldNumber,
        wireType,
        value: bytes.slice(state.offset, state.offset + 8),
      });
      state.offset += 8;
    } else {
      fail(`unsupported protobuf wire type ${wireType} in CRX header`);
    }
  }
  return fields;
}

export function parseCrx(bytes) {
  if (!(bytes instanceof Uint8Array)) {
    bytes = new Uint8Array(bytes);
  }
  if (bytes.length > MAX_PACKAGE_BYTES) {
    fail(`package is too large (${bytes.length} bytes)`);
  }
  const isZip =
    bytes.length >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    bytes[2] === 0x03 &&
    bytes[3] === 0x04;
  if (isZip) {
    return { format: "zip", zipBytes: bytes, proofs: [], crxId: null };
  }
  const magic = String.fromCharCode(...bytes.slice(0, 4));
  if (magic !== "Cr24") {
    fail("not a CRX package (missing Cr24 magic)");
  }
  if (bytes.length < 12) {
    fail("truncated CRX header");
  }
  const version = readU32LE(bytes, 4);
  if (version === 2) {
    const publicKeyLength = readU32LE(bytes, 8);
    if (bytes.length < 16) {
      fail("truncated CRX2 header");
    }
    const signatureLength = readU32LE(bytes, 12);
    const headerEnd = 16 + publicKeyLength + signatureLength;
    if (headerEnd > bytes.length) {
      fail("CRX2 header extends past end of package");
    }
    return {
      format: "crx2",
      zipBytes: bytes.slice(headerEnd),
      proofs: [
        {
          kind: "rsa",
          publicKey: bytes.slice(16, 16 + publicKeyLength),
          signature: bytes.slice(
            16 + publicKeyLength,
            16 + publicKeyLength + signatureLength
          ),
        },
      ],
      signedHeaderData: null,
      crxId: null,
    };
  }
  if (version === 3) {
    const headerLength = readU32LE(bytes, 8);
    const headerEnd = 12 + headerLength;
    if (headerEnd > bytes.length) {
      fail("CRX3 header extends past end of package");
    }
    const header = readProtoFields(bytes.slice(12, headerEnd));
    const proofs = [];
    let signedHeaderData = null;
    for (const field of header) {
      if (field.fieldNumber === 2 || field.fieldNumber === 3) {
        const proofFields = readProtoFields(field.value);
        const proof = {
          kind: field.fieldNumber === 2 ? "rsa" : "ecdsa",
          publicKey: null,
          signature: null,
        };
        for (const pf of proofFields) {
          if (pf.fieldNumber === 1) {
            proof.publicKey = pf.value;
          } else if (pf.fieldNumber === 2) {
            proof.signature = pf.value;
          }
        }
        if (!proof.publicKey || !proof.signature) {
          fail("CRX3 proof is missing public key or signature");
        }
        proofs.push(proof);
      } else if (field.fieldNumber === 10000) {
        signedHeaderData = field.value;
      }
    }
    if (!signedHeaderData) {
      fail("CRX3 header has no signed_header_data");
    }
    let crxId = null;
    for (const field of readProtoFields(signedHeaderData)) {
      if (field.fieldNumber === 1 && field.value.length === 16) {
        crxId = chromeIdFromHashBytes(field.value);
      }
    }
    if (!crxId) {
      fail("CRX3 signed header has no crx_id");
    }
    return {
      format: "crx3",
      zipBytes: bytes.slice(headerEnd),
      proofs,
      signedHeaderData,
      crxId,
    };
  }
  fail(`unsupported CRX version ${version}`);
}

async function verifyProof(parsed, proof) {
  let signedData;
  if (parsed.format === "crx3") {
    const prefix = new TextEncoder().encode("CRX3 SignedData\0");
    const lengthBytes = new Uint8Array(4);
    new DataView(lengthBytes.buffer).setUint32(
      0,
      parsed.signedHeaderData.length,
      true
    );
    signedData = concatBytes([
      prefix,
      lengthBytes,
      parsed.signedHeaderData,
      parsed.zipBytes,
    ]);
  } else {
    signedData = parsed.zipBytes;
  }
  const attempts =
    proof.kind === "rsa"
      ? [
          {
            importParams: { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
            verifyParams: { name: "RSASSA-PKCS1-v1_5" },
          },
          // CRX2 packages in the wild were signed with SHA-1.
          {
            importParams: { name: "RSASSA-PKCS1-v1_5", hash: "SHA-1" },
            verifyParams: { name: "RSASSA-PKCS1-v1_5" },
          },
        ]
      : [
          {
            importParams: { name: "ECDSA", namedCurve: "P-256" },
            verifyParams: { name: "ECDSA", hash: "SHA-256" },
          },
        ];
  for (const attempt of attempts) {
    try {
      const key = await crypto.subtle.importKey(
        "spki",
        proof.publicKey,
        attempt.importParams,
        false,
        ["verify"]
      );
      if (
        await crypto.subtle.verify(
          attempt.verifyParams,
          key,
          proof.signature,
          signedData
        )
      ) {
        return true;
      }
    } catch {
      // Try the next algorithm combination.
    }
  }
  return false;
}

/**
 * Verify a parsed CRX and return its Chrome ID. Throws on any
 * signature or ID mismatch. Plain ZIPs return null (unsigned).
 */
export async function verifyCrx(parsed, expectedChromeId = null) {
  if (parsed.format === "zip") {
    if (expectedChromeId) {
      fail("expected a signed CRX package but got an unsigned ZIP");
    }
    return null;
  }
  let verifiedId = null;
  for (const proof of parsed.proofs) {
    const idFromKey = await chromeIdFromPublicKey(proof.publicKey);
    if (parsed.crxId && idFromKey !== parsed.crxId) {
      // Store packages carry extra proofs (e.g. the store's own key);
      // only the proof matching crx_id establishes identity.
      continue;
    }
    if (await verifyProof(parsed, proof)) {
      verifiedId = idFromKey;
      break;
    }
  }
  if (!verifiedId) {
    fail("CRX signature verification failed");
  }
  if (expectedChromeId && verifiedId !== expectedChromeId) {
    fail(
      `CRX ID mismatch: package is ${verifiedId}, expected ${expectedChromeId}`
    );
  }
  return verifiedId;
}

// ---------------------------------------------------------------------
// ZIP unpack / repack
// ---------------------------------------------------------------------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

async function inflateRaw(bytes, expectedLength) {
  if (typeof DecompressionStream === "undefined") {
    fail("DecompressionStream is unavailable in this context");
  }
  const stream = new Blob([bytes])
    .stream()
    .pipeThrough(new DecompressionStream("deflate-raw"));
  const out = new Uint8Array(await new Response(stream).arrayBuffer());
  if (expectedLength !== undefined && out.length !== expectedLength) {
    fail(
      `inflated entry has wrong size (${out.length}, expected ${expectedLength})`
    );
  }
  return out;
}

function validateEntryName(name) {
  if (
    !name ||
    name.startsWith("/") ||
    name.startsWith("\\") ||
    /^[a-zA-Z]:/.test(name) ||
    name.split("/").includes("..") ||
    name.includes("\\") ||
    name.includes("\0")
  ) {
    fail(`unsafe path in package: ${JSON.stringify(name)}`);
  }
}

/**
 * Unpack a ZIP archive into a Map of name -> Uint8Array.
 * Rejects zip-slip paths, symlinks, encrypted entries, duplicate
 * names, and decompression bombs.
 */
export async function unzipEntries(zipBytes) {
  const view = new DataView(
    zipBytes.buffer,
    zipBytes.byteOffset,
    zipBytes.byteLength
  );
  // Find the End Of Central Directory record.
  let eocd = -1;
  const searchStart = Math.max(0, zipBytes.length - 22 - 65536);
  for (let i = zipBytes.length - 22; i >= searchStart; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) {
    fail("ZIP end-of-central-directory not found");
  }
  const entryCount = view.getUint16(eocd + 10, true);
  const centralOffset = view.getUint32(eocd + 16, true);
  if (entryCount > MAX_ENTRIES) {
    fail(`package has too many entries (${entryCount})`);
  }
  if (centralOffset >= zipBytes.length) {
    fail("ZIP central directory offset out of range");
  }

  const entries = new Map();
  let totalUncompressed = 0;
  let offset = centralOffset;
  const decoder = new TextDecoder("utf-8", { fatal: false });
  for (let i = 0; i < entryCount; i++) {
    if (view.getUint32(offset, true) !== 0x02014b50) {
      fail("corrupt ZIP central directory");
    }
    const flags = view.getUint16(offset + 8, true);
    const method = view.getUint16(offset + 10, true);
    const expectedCrc = view.getUint32(offset + 16, true);
    const compressedSize = view.getUint32(offset + 20, true);
    const uncompressedSize = view.getUint32(offset + 24, true);
    const nameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const commentLength = view.getUint16(offset + 32, true);
    const externalAttrs = view.getUint32(offset + 38, true);
    const localOffset = view.getUint32(offset + 42, true);
    const name = decoder.decode(
      zipBytes.slice(offset + 46, offset + 46 + nameLength)
    );
    offset += 46 + nameLength + extraLength + commentLength;

    if (flags & 0x1) {
      fail(`encrypted ZIP entry is not supported: ${name}`);
    }
    // Unix symlink entries carry file type 0o120000 in external attrs.
    if (((externalAttrs >> 16) & 0o170000) === 0o120000) {
      fail(`symlink entry in package is not allowed: ${name}`);
    }
    if (name.endsWith("/")) {
      continue;
    }
    validateEntryName(name);
    if (entries.has(name)) {
      fail(`duplicate entry in package: ${name}`);
    }
    totalUncompressed += uncompressedSize;
    if (totalUncompressed > MAX_UNCOMPRESSED_BYTES) {
      fail("package decompresses to more than the size limit");
    }
    if (
      compressedSize > 0 &&
      uncompressedSize / compressedSize > MAX_COMPRESSION_RATIO &&
      uncompressedSize > 10 * 1024 * 1024
    ) {
      fail(`suspicious compression ratio for entry: ${name}`);
    }

    if (view.getUint32(localOffset, true) !== 0x04034b50) {
      fail(`corrupt ZIP local header for entry: ${name}`);
    }
    const localNameLength = view.getUint16(localOffset + 26, true);
    const localExtraLength = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const compressed = zipBytes.slice(
      dataStart,
      dataStart + compressedSize
    );
    let data;
    if (method === 0) {
      data = compressed.slice();
    } else if (method === 8) {
      data = await inflateRaw(compressed, uncompressedSize);
    } else {
      fail(`unsupported ZIP compression method ${method} for entry: ${name}`);
    }
    if (data.length !== uncompressedSize) {
      fail(`entry size mismatch: ${name}`);
    }
    if (crc32(data) !== expectedCrc) {
      fail(`CRC mismatch for entry: ${name}`);
    }
    entries.set(name, data);
  }
  return entries;
}

/**
 * Pack entries (Map name -> Uint8Array) into a ZIP archive using the
 * stored method. Stored XPIs are valid and keep conversion
 * deterministic; Gecko does not care about compression here.
 */
export function buildZip(entries) {
  const encoder = new TextEncoder();
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  // Fixed timestamp (1980-01-01) for deterministic output.
  const dosTime = 0;
  const dosDate = (0 << 9) | (1 << 5) | 1;
  for (const [name, data] of entries) {
    validateEntryName(name);
    const nameBytes = encoder.encode(name);
    const crc = crc32(data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x0800, true); // UTF-8 filename flag
    local.setUint16(8, 0, true); // stored
    local.setUint16(10, dosTime, true);
    local.setUint16(12, dosDate, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, data.length, true);
    local.setUint32(22, data.length, true);
    local.setUint16(26, nameBytes.length, true);
    local.setUint16(28, 0, true);
    localParts.push(new Uint8Array(local.buffer), nameBytes, data);

    const central = new DataView(new ArrayBuffer(46));
    central.setUint32(0, 0x02014b50, true);
    central.setUint16(4, 20, true);
    central.setUint16(6, 20, true);
    central.setUint16(8, 0x0800, true);
    central.setUint16(10, 0, true);
    central.setUint16(12, dosTime, true);
    central.setUint16(14, dosDate, true);
    central.setUint32(16, crc, true);
    central.setUint32(20, data.length, true);
    central.setUint32(24, data.length, true);
    central.setUint16(28, nameBytes.length, true);
    central.setUint32(42, offset, true);
    centralParts.push(new Uint8Array(central.buffer), nameBytes);

    offset += 30 + nameBytes.length + data.length;
  }
  const centralSize = centralParts.reduce((n, p) => n + p.length, 0);
  const eocd = new DataView(new ArrayBuffer(22));
  eocd.setUint32(0, 0x06054b50, true);
  eocd.setUint16(8, entries.size, true);
  eocd.setUint16(10, entries.size, true);
  eocd.setUint32(12, centralSize, true);
  eocd.setUint32(16, offset, true);
  return concatBytes([...localParts, ...centralParts, new Uint8Array(eocd.buffer)]);
}

// ---------------------------------------------------------------------
// Manifest transformation
// ---------------------------------------------------------------------

export function geckoIdForChromeId(chromeId) {
  return `${chromeId}@chrome.tiefox.invalid`;
}

function splitPermissions(list, report) {
  const kept = [];
  const virtual = [];
  for (const permission of list || []) {
    if (typeof permission !== "string") {
      continue;
    }
    if (VIRTUAL_PERMISSIONS.has(permission)) {
      virtual.push(permission);
    } else {
      kept.push(permission);
      if (
        !KNOWN_GECKO_PERMISSIONS.has(permission) &&
        !permission.includes("://") &&
        permission !== "<all_urls>"
      ) {
        report.warnings.push(
          `permission "${permission}" is not recognised by Gecko; kept as-is, it may not be granted`
        );
      }
    }
  }
  return { kept, virtual };
}

/**
 * Rewrite a Chrome manifest for Gecko. Returns the new manifest, the
 * shim config, and a conversion report. Pure: does not mutate input.
 */
export function transformManifest(originalManifest, { chromeId, source }) {
  const manifest = JSON.parse(JSON.stringify(originalManifest));
  const report = {
    warnings: [],
    removedKeys: [],
    virtualPermissions: [],
    unsupported: [],
  };
  const config = {
    chromeId,
    geckoId: geckoIdForChromeId(chromeId),
    source: source || null,
    virtualPermissions: [],
    oauth2: manifest.oauth2 || null,
    externallyConnectable: manifest.externally_connectable || null,
    sidePanelPath: manifest.side_panel?.default_path || null,
    backgroundPage:
      manifest.background?.page ||
      (manifest.background?.service_worker || manifest.background?.scripts
        ? "_generated_background_page.html"
        : null),
  };

  if (![2, 3].includes(manifest.manifest_version)) {
    fail(`unsupported manifest_version ${manifest.manifest_version}`);
  }
  if (!manifest.name || !manifest.version) {
    fail("manifest is missing name or version");
  }

  // Identity: deterministic Gecko ID derived from the Chrome ID so
  // updates, storage, and permissions stay attached to the extension.
  manifest.browser_specific_settings = manifest.browser_specific_settings || {};
  manifest.browser_specific_settings.gecko = {
    ...(manifest.browser_specific_settings.gecko || {}),
    id: config.geckoId,
  };
  // No gecko.update_url: updates are fetched from the Chrome Web
  // Store by TieFox itself (see TieFoxChromeExt.checkForUpdates).
  delete manifest.browser_specific_settings.gecko.update_url;

  for (const key of [
    "key",
    "update_url",
    "minimum_chrome_version",
    "offline_enabled",
    "differential_fingerprint",
  ]) {
    if (key in manifest) {
      delete manifest[key];
      report.removedKeys.push(key);
    }
  }
  if (manifest.storage?.managed_schema) {
    // Gecko managed storage is provisioned differently; the schema
    // file stays in the package but is not wired up.
    report.warnings.push(
      "storage.managed_schema is not wired to Gecko managed storage"
    );
    delete manifest.storage;
    report.removedKeys.push("storage");
  }
  if (manifest.incognito === "split") {
    manifest.incognito = "spanning";
    report.warnings.push(
      'incognito "split" is not supported by Gecko; using "spanning"'
    );
  }

  // Permissions.
  const required = splitPermissions(manifest.permissions, report);
  const optional = splitPermissions(manifest.optional_permissions, report);
  manifest.permissions = required.kept;
  if (manifest.optional_permissions) {
    manifest.optional_permissions = optional.kept;
  }
  report.virtualPermissions = [
    ...new Set([...required.virtual, ...optional.virtual]),
  ];
  config.virtualPermissions = report.virtualPermissions;

  // Background: Chrome MV3 service worker -> Gecko event page running
  // config + shim + the original worker script, in that order. The
  // worker file itself is untouched.
  if (manifest.background?.service_worker) {
    const worker = manifest.background.service_worker;
    const type = manifest.background.type;
    manifest.background = {
      scripts: [CONFIG_FILENAME, SHIM_FILENAME, worker],
      ...(type ? { type } : {}),
      // Keep the service_worker declaration as documentation of the
      // original form. Gecko prefers the document environment when
      // both are present (see Extension.workerBackground), and the
      // shim provides the service-worker globals the code expects.
      service_worker: worker,
      preferred_environment: ["document"],
    };
  } else if (manifest.background?.scripts) {
    manifest.background = {
      ...manifest.background,
      scripts: [CONFIG_FILENAME, SHIM_FILENAME, ...manifest.background.scripts],
    };
  } else if (manifest.background?.page) {
    // The background page HTML gets the shim injected below.
    report.warnings.push(
      "background.page extension: shim injected into the page HTML"
    );
  }

  // Side panel -> sidebar_action.
  if (manifest.side_panel?.default_path) {
    if (!manifest.sidebar_action) {
      manifest.sidebar_action = {
        default_panel: manifest.side_panel.default_path,
        default_title:
          manifest.action?.default_title ||
          manifest.browser_action?.default_title ||
          manifest.name,
        ...(manifest.icons
          ? { default_icon: manifest.icons }
          : manifest.action?.default_icon
            ? { default_icon: manifest.action.default_icon }
            : {}),
        browser_style: false,
        open_at_install: false,
      };
    }
    delete manifest.side_panel;
    report.removedKeys.push("side_panel (converted to sidebar_action)");
  }

  // Commands: _execute_side_panel has no Gecko equivalent; map it to
  // the sidebar toggle command if present, else drop with a warning.
  if (manifest.commands?._execute_side_panel) {
    report.warnings.push(
      "commands._execute_side_panel has no Gecko equivalent; the sidebar can be toggled from the sidebar menu"
    );
    delete manifest.commands._execute_side_panel;
  }
  if (manifest.commands?._execute_action && manifest.manifest_version === 2) {
    // MV2 Chrome used _execute_browser_action; Gecko accepts both
    // names in MV3. Leave as-is.
  }

  // Content scripts get config + shim first so chrome.* gaps are
  // filled in the isolated world before extension code runs.
  if (Array.isArray(manifest.content_scripts)) {
    for (const script of manifest.content_scripts) {
      if (Array.isArray(script.js) && script.js.length) {
        script.js = [CONFIG_FILENAME, SHIM_FILENAME, ...script.js];
      }
    }
  }

  // web_accessible_resources: the shim/config are loaded by the
  // extension itself (background, content scripts, pages), which does
  // not need WAR entries. Nothing to add.

  // declarative_net_request passes through unchanged; TieFox raises
  // the dynamic/session rule limits to Chrome's 30,000 via prefs
  // (browser/app/profile/firefox.js).

  if (manifest.sandbox?.pages?.length) {
    report.warnings.push(
      "sandbox.pages are loaded without the compatibility shim (sandboxed pages have no extension API access in Chrome either)"
    );
  }
  if (manifest.externally_connectable?.matches?.length) {
    report.warnings.push(
      "externally_connectable web-page messaging is not bridged; extension-to-extension messaging (ids) works through Gecko runtime.onMessageExternal"
    );
    report.unsupported.push("externally_connectable.matches");
  }
  for (const permission of report.virtualPermissions) {
    if (
      [
        "desktopCapture",
        "tabCapture",
        "gcm",
        "webAuthenticationProxy",
        "mimeHandler",
      ].includes(permission)
    ) {
      report.unsupported.push(permission);
    }
  }

  // Record provenance inside the package as well as in the registry.
  manifest.browser_specific_settings.tiefox = {
    ...(manifest.browser_specific_settings.tiefox || {}),
    chrome_extension: {
      chrome_id: chromeId,
      source: source || null,
      virtual_permissions: report.virtualPermissions,
    },
  };

  return { manifest, config, report };
}

function injectShimIntoHtml(html) {
  const tags =
    `<script src="/${CONFIG_FILENAME}"></script>` +
    `<script src="/${SHIM_FILENAME}"></script>`;
  if (html.includes(SHIM_FILENAME)) {
    return html;
  }
  const headMatch = html.match(/<head[^>]*>/i);
  if (headMatch) {
    const at = headMatch.index + headMatch[0].length;
    return html.slice(0, at) + tags + html.slice(at);
  }
  const htmlMatch = html.match(/<html[^>]*>/i);
  if (htmlMatch) {
    const at = htmlMatch.index + htmlMatch[0].length;
    return html.slice(0, at) + `<head>${tags}</head>` + html.slice(at);
  }
  return tags + html;
}

/**
 * Convert a CRX (or plain ZIP) package into an installable XPI.
 *
 * @param {Uint8Array} packageBytes
 * @param {object} options
 * @param {string} options.shimSource  Contents of tiefox-chrome-shim.js.
 * @param {string} [options.expectedChromeId]
 * @param {string} [options.source]  e.g. "chrome-web-store", "file".
 * @param {boolean} [options.allowUnsigned]  Allow plain ZIP input.
 * @returns {Promise<{xpiBytes, chromeId, geckoId, name, version,
 *   manifest, report}>}
 */
export async function convertPackage(packageBytes, options = {}) {
  if (!options.shimSource) {
    fail("convertPackage requires shimSource");
  }
  const parsed = parseCrx(packageBytes);
  if (parsed.format === "zip" && !options.allowUnsigned) {
    fail("unsigned ZIP packages are only accepted from local files");
  }
  const chromeId = await verifyCrx(parsed, options.expectedChromeId || null);
  const entries = await unzipEntries(parsed.zipBytes);

  // Some packages nest everything under a single top-level directory.
  let prefix = "";
  if (!entries.has("manifest.json")) {
    const candidates = [...entries.keys()].filter(k =>
      k.endsWith("/manifest.json")
    );
    if (candidates.length === 1) {
      prefix = candidates[0].slice(0, -"manifest.json".length);
    } else {
      fail("package has no manifest.json");
    }
  }
  const files = new Map();
  for (const [name, data] of entries) {
    if (prefix && !name.startsWith(prefix)) {
      continue;
    }
    files.set(name.slice(prefix.length), data);
  }
  // Chrome's own metadata directory must not ship in the XPI.
  for (const name of [...files.keys()]) {
    if (name.startsWith("_metadata/")) {
      files.delete(name);
    }
  }

  let originalManifest;
  try {
    originalManifest = JSON.parse(
      new TextDecoder().decode(files.get("manifest.json"))
    );
  } catch (e) {
    fail(`manifest.json is not valid JSON: ${e.message}`);
  }

  // Unsigned ZIPs have no Chrome ID; derive a stable one from the
  // manifest key if present, else from name+version so reinstalling
  // the same package updates in place.
  let effectiveChromeId = chromeId;
  if (!effectiveChromeId) {
    if (originalManifest.key) {
      const keyBytes = Uint8Array.from(
        atob(originalManifest.key.replace(/\s/g, "")),
        c => c.charCodeAt(0)
      );
      effectiveChromeId = await chromeIdFromPublicKey(keyBytes);
    } else {
      const digest = await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(
          `${originalManifest.name}\n${originalManifest.version}`
        )
      );
      effectiveChromeId = chromeIdFromHashBytes(new Uint8Array(digest));
    }
  }

  const { manifest, config, report } = transformManifest(originalManifest, {
    chromeId: effectiveChromeId,
    source: options.source || parsed.format,
  });
  report.format = parsed.format;
  report.signatureVerified = parsed.format !== "zip";

  const encoder = new TextEncoder();
  files.set(
    CONFIG_FILENAME,
    encoder.encode(
      `globalThis.__TIEFOX_CHROME__ = ${JSON.stringify(config)};\n`
    )
  );
  files.set(SHIM_FILENAME, encoder.encode(options.shimSource));
  files.set(
    METADATA_FILENAME,
    encoder.encode(
      JSON.stringify(
        {
          chromeId: effectiveChromeId,
          geckoId: config.geckoId,
          source: options.source || parsed.format,
          originalManifest,
          report,
        },
        null,
        2
      )
    )
  );
  files.set("manifest.json", encoder.encode(JSON.stringify(manifest, null, 2)));

  // Inject config+shim into extension pages (popup, options, side
  // panel, offscreen documents, devtools pages, background page).
  const sandboxPages = new Set(originalManifest.sandbox?.pages || []);
  const decoder = new TextDecoder();
  for (const [name, data] of files) {
    if (/\.html?$/i.test(name) && !sandboxPages.has(name)) {
      const html = decoder.decode(data);
      const injected = injectShimIntoHtml(html);
      if (injected !== html) {
        files.set(name, encoder.encode(injected));
      }
    }
  }

  return {
    xpiBytes: buildZip(files),
    chromeId: effectiveChromeId,
    geckoId: config.geckoId,
    name: manifest.name,
    version: manifest.version,
    manifest,
    report,
  };
}

// ---------------------------------------------------------------------
// Privileged install / update service
// ---------------------------------------------------------------------

const lazy = {};
function defineLazy() {
  if (lazy.AddonManager) {
    return;
  }
  ChromeUtils.defineESModuleGetters(lazy, {
    AddonManager: "resource://gre/modules/AddonManager.sys.mjs",
  });
}

const REGISTRY_PREF = "tiefox.chromeExtensions.registry";
const UPDATE_ENABLED_PREF = "tiefox.chromeExtensions.updateCheck.enabled";
const LAST_UPDATE_CHECK_PREF = "tiefox.chromeExtensions.updateCheck.last";

function readRegistry() {
  try {
    return JSON.parse(Services.prefs.getStringPref(REGISTRY_PREF, "{}"));
  } catch {
    return {};
  }
}

function writeRegistry(registry) {
  Services.prefs.setStringPref(REGISTRY_PREF, JSON.stringify(registry));
}

let shimSourceCache = null;
async function loadShimSource() {
  if (!shimSourceCache) {
    const response = await fetch(
      "chrome://browser/content/tiefox/tiefox-chrome-shim.js"
    );
    if (!response.ok) {
      fail(`could not load compatibility shim (HTTP ${response.status})`);
    }
    shimSourceCache = await response.text();
  }
  return shimSourceCache;
}

async function writeTempXpi(xpiBytes, chromeId) {
  const path = PathUtils.join(
    PathUtils.tempDir,
    `tiefox-chrome-${chromeId}-${Date.now()}.xpi`
  );
  await IOUtils.write(path, xpiBytes);
  return path;
}

export const TieFoxChromeExt = {
  _initialized: false,

  init() {
    if (this._initialized) {
      return;
    }
    this._initialized = true;
    // Daily update check, first run a few minutes after startup so it
    // never competes with session restore. Store downloads are made
    // without cookies so Google cannot tie them to a signed-in
    // account.
    const schedule = delayMs => {
      setTimeout(async () => {
        try {
          if (
            Services.prefs.getBoolPref(UPDATE_ENABLED_PREF, true) &&
            Date.now() -
              Services.prefs.getIntPref(LAST_UPDATE_CHECK_PREF, 0) >
              24 * 60 * 60 * 1000
          ) {
            await this.checkForUpdates();
          }
        } catch (e) {
          Cu.reportError(e);
        }
        schedule(60 * 60 * 1000);
      }, delayMs);
    };
    schedule(5 * 60 * 1000);
  },

  /**
   * Convert CRX bytes and start the normal add-on install flow
   * (permission prompt included) in the given browser element.
   */
  async installFromCrxBytes(bytes, { browser, source, expectedChromeId }) {
    defineLazy();
    const converted = await convertPackage(bytes, {
      shimSource: await loadShimSource(),
      expectedChromeId,
      source,
      allowUnsigned: source === "file",
    });
    const path = await writeTempXpi(converted.xpiBytes, converted.chromeId);
    const file = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
    file.initWithPath(path);
    const install = await lazy.AddonManager.getInstallForFile(file);
    if (!install) {
      fail(`AddonManager refused the converted package for ${converted.name}`);
    }
    install.addListener({
      onInstallEnded: () => {
        const registry = readRegistry();
        registry[converted.geckoId] = {
          chromeId: converted.chromeId,
          name: converted.name,
          version: converted.version,
          source,
          permissions: converted.manifest.permissions || [],
          installedAt: Date.now(),
        };
        writeRegistry(registry);
        IOUtils.remove(path).catch(() => {});
      },
      onInstallFailed: () => IOUtils.remove(path).catch(() => {}),
      onInstallCancelled: () => IOUtils.remove(path).catch(() => {}),
    });
    if (browser) {
      // The user explicitly clicked TieFox's own install button (or
      // opened a .crx), so this is the local-install prompt path:
      // one permission prompt, no separate site-install block prompt.
      lazy.AddonManager.installAddonFromAOM(
        browser,
        Services.io.newURI(
          source === "chrome-web-store"
            ? `https://chromewebstore.google.com/detail/${converted.chromeId}`
            : "about:addons"
        ),
        install
      );
    } else {
      install.install();
    }
    return converted;
  },

  async installFromWebStoreId(chromeId, { browser } = {}) {
    if (!CHROME_ID_RE.test(chromeId)) {
      fail(`invalid Chrome extension ID: ${chromeId}`);
    }
    const response = await fetch(webStoreCrxUrl(chromeId), {
      credentials: "omit",
      redirect: "follow",
    });
    if (!response.ok) {
      fail(
        `Chrome Web Store download failed for ${chromeId} (HTTP ${response.status})`
      );
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    return this.installFromCrxBytes(bytes, {
      browser,
      source: "chrome-web-store",
      expectedChromeId: chromeId,
    });
  },

  async installFromCrxUrl(url, { browser } = {}) {
    const response = await fetch(url, {
      credentials: "include",
      redirect: "follow",
    });
    if (!response.ok) {
      fail(`CRX download failed (HTTP ${response.status})`);
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    return this.installFromCrxBytes(bytes, {
      browser,
      source: "crx-url",
    });
  },

  /**
   * Check the store for newer versions of converted extensions and
   * install updates. An update that adds permissions is not applied
   * silently: the user is asked first.
   */
  async checkForUpdates() {
    defineLazy();
    Services.prefs.setIntPref(LAST_UPDATE_CHECK_PREF, Date.now());
    const registry = readRegistry();
    const results = [];
    for (const [geckoId, entry] of Object.entries(registry)) {
      if (entry.source !== "chrome-web-store") {
        continue;
      }
      const addon = await lazy.AddonManager.getAddonByID(geckoId);
      if (!addon) {
        // Uninstalled outside our knowledge; forget it.
        delete registry[geckoId];
        writeRegistry(registry);
        continue;
      }
      try {
        const response = await fetch(webStoreCrxUrl(entry.chromeId), {
          credentials: "omit",
          redirect: "follow",
        });
        if (!response.ok) {
          results.push({ geckoId, error: `HTTP ${response.status}` });
          continue;
        }
        const bytes = new Uint8Array(await response.arrayBuffer());
        const converted = await convertPackage(bytes, {
          shimSource: await loadShimSource(),
          expectedChromeId: entry.chromeId,
          source: "chrome-web-store",
        });
        if (
          Services.vc.compare(converted.version, entry.version) <= 0
        ) {
          results.push({ geckoId, upToDate: true });
          continue;
        }
        const oldPermissions = new Set(
          JSON.parse(
            Services.prefs.getStringPref(REGISTRY_PREF, "{}")
          )[geckoId]?.permissions || []
        );
        const newPermissions = (converted.manifest.permissions || []).filter(
          p => oldPermissions.size && !oldPermissions.has(p)
        );
        if (newPermissions.length) {
          const prompt = Services.prompt;
          const confirmed = prompt.confirm(
            null,
            "TieFox",
            `${converted.name} ${converted.version} requests new permissions: ` +
              `${newPermissions.join(", ")}. Update now?`
          );
          if (!confirmed) {
            results.push({ geckoId, updateDeclined: true });
            continue;
          }
        }
        const path = await writeTempXpi(
          converted.xpiBytes,
          converted.chromeId
        );
        const file = Cc["@mozilla.org/file/local;1"].createInstance(
          Ci.nsIFile
        );
        file.initWithPath(path);
        const install = await lazy.AddonManager.getInstallForFile(file);
        if (!install) {
          results.push({ geckoId, error: "AddonManager refused update" });
          continue;
        }
        await new Promise((resolve, reject) => {
          install.addListener({
            onInstallEnded: resolve,
            onInstallFailed: () => reject(new Error("update install failed")),
            onInstallCancelled: () =>
              reject(new Error("update install cancelled")),
          });
          install.install();
        });
        entry.version = converted.version;
        entry.permissions = converted.manifest.permissions || [];
        registry[geckoId] = entry;
        writeRegistry(registry);
        IOUtils.remove(path).catch(() => {});
        results.push({ geckoId, updatedTo: converted.version });
      } catch (e) {
        results.push({ geckoId, error: String(e.message || e) });
      }
    }
    return results;
  },
};
