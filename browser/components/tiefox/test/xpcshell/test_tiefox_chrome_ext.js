/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

"use strict";

/*
 * Tests for the TieFox Chrome-extension conversion core. Fixtures are
 * signed CRX3 packages generated in-test with WebCrypto, shaped like
 * representative store extensions:
 *   - MV3 declarativeNetRequest blocker (uBlock Origin Lite shape)
 *   - MV3 module service worker + content script (Dark Reader shape)
 *   - sidePanel + offscreen + readingList + identity
 *   - userScripts (Tampermonkey shape)
 */

const {
  parseCrx,
  verifyCrx,
  convertPackage,
  unzipEntries,
  buildZip,
  transformManifest,
  parseWebStoreUrl,
  webStoreCrxUrl,
  chromeIdFromHashBytes,
  geckoIdForChromeId,
} = ChromeUtils.importESModule(
  "moz-src:///browser/components/tiefox/TieFoxChromeExt.sys.mjs"
);

const SHIM_SOURCE = "/* test shim */\nglobalThis.__tiefoxTestShim = true;\n";
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function protoField(number, bytes) {
  const tag = [];
  let value = (number << 3) | 2;
  while (value > 127) {
    tag.push((value & 127) | 128);
    value >>= 7;
  }
  tag.push(value);
  const length = [];
  let len = bytes.length;
  while (len > 127) {
    length.push((len & 127) | 128);
    len >>= 7;
  }
  length.push(len);
  return new Uint8Array([...tag, ...length, ...bytes]);
}

function concat(parts) {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

async function makeCrx3(files) {
  const zip = buildZip(
    new Map(
      Object.entries(files).map(([name, content]) => [
        name,
        encoder.encode(content),
      ])
    )
  );
  const keyPair = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"]
  );
  const spki = new Uint8Array(
    await crypto.subtle.exportKey("spki", keyPair.publicKey)
  );
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", spki)
  );
  const chromeId = chromeIdFromHashBytes(digest);
  const signedHeaderData = protoField(1, digest.slice(0, 16));
  const lengthBytes = new Uint8Array(4);
  new DataView(lengthBytes.buffer).setUint32(
    0,
    signedHeaderData.length,
    true
  );
  const signedData = concat([
    encoder.encode("CRX3 SignedData\0"),
    lengthBytes,
    signedHeaderData,
    zip,
  ]);
  const signature = new Uint8Array(
    await crypto.subtle.sign(
      { name: "RSASSA-PKCS1-v1_5" },
      keyPair.privateKey,
      signedData
    )
  );
  const proof = concat([protoField(1, spki), protoField(2, signature)]);
  const header = concat([protoField(2, proof), protoField(10000, signedHeaderData)]);
  const head = new Uint8Array(12);
  head.set(encoder.encode("Cr24"));
  const view = new DataView(head.buffer);
  view.setUint32(4, 3, true);
  view.setUint32(8, header.length, true);
  return { crx: concat([head, header, zip]), chromeId };
}

async function convertFixture(files) {
  const { crx, chromeId } = await makeCrx3(files);
  const converted = await convertPackage(crx, {
    shimSource: SHIM_SOURCE,
    expectedChromeId: chromeId,
    source: "chrome-web-store",
  });
  const entries = await unzipEntries(converted.xpiBytes);
  const manifest = JSON.parse(decoder.decode(entries.get("manifest.json")));
  return { converted, entries, manifest, chromeId, crx };
}

add_task(async function test_dnr_blocker_shape() {
  const { converted, entries, manifest, chromeId } = await convertFixture({
    "manifest.json": JSON.stringify({
      manifest_version: 3,
      name: "DNR Blocker",
      version: "1.0",
      permissions: ["declarativeNetRequest", "storage", "alarms"],
      host_permissions: ["<all_urls>"],
      background: { service_worker: "js/background.js" },
      declarative_net_request: {
        rule_resources: [
          { id: "ruleset_1", enabled: true, path: "rules.json" },
        ],
      },
      action: { default_popup: "popup.html" },
    }),
    "js/background.js": "chrome.declarativeNetRequest.getDynamicRules();",
    "rules.json": "[]",
    "popup.html": "<html><head><title>p</title></head><body>hi</body></html>",
  });
  Assert.equal(converted.chromeId, chromeId);
  Assert.equal(converted.geckoId, geckoIdForChromeId(chromeId));
  Assert.ok(converted.report.signatureVerified);
  Assert.equal(
    manifest.browser_specific_settings.gecko.id,
    converted.geckoId
  );
  Assert.deepEqual(manifest.background.scripts, [
    "tiefox-chrome-config.js",
    "tiefox-chrome-shim.js",
    "js/background.js",
  ]);
  Assert.deepEqual(manifest.background.preferred_environment, ["document"]);
  Assert.equal(
    manifest.declarative_net_request.rule_resources[0].path,
    "rules.json"
  );
  Assert.ok(entries.has("tiefox-chrome-shim.js"));
  Assert.ok(
    decoder.decode(entries.get("popup.html")).includes("tiefox-chrome-shim.js"),
    "shim is injected into extension pages"
  );
});

add_task(async function test_module_worker_and_content_script_shape() {
  const { manifest } = await convertFixture({
    "manifest.json": JSON.stringify({
      manifest_version: 3,
      name: "Dark Reader Shape",
      version: "4.9.0",
      permissions: ["storage", "tabs", "scripting"],
      host_permissions: ["<all_urls>"],
      background: { service_worker: "background.js", type: "module" },
      content_scripts: [
        { matches: ["<all_urls>"], js: ["inject.js"], run_at: "document_start" },
      ],
    }),
    "background.js": "import './lib.js';",
    "lib.js": "export const x = 1;",
    "inject.js": "document.documentElement.dataset.dark = '1';",
  });
  Assert.equal(manifest.background.type, "module");
  Assert.deepEqual(manifest.content_scripts[0].js, [
    "tiefox-chrome-config.js",
    "tiefox-chrome-shim.js",
    "inject.js",
  ]);
});

add_task(async function test_sidepanel_offscreen_identity_shape() {
  const { converted, manifest } = await convertFixture({
    "manifest.json": JSON.stringify({
      manifest_version: 3,
      name: "Side Panel Shape",
      version: "1.0",
      permissions: [
        "sidePanel",
        "offscreen",
        "readingList",
        "declarativeContent",
        "tts",
        "identity",
        "storage",
      ],
      oauth2: {
        client_id: "123.apps.googleusercontent.com",
        scopes: ["openid"],
      },
      background: { service_worker: "sw.js" },
      side_panel: { default_path: "panel.html" },
      action: { default_title: "Panel" },
    }),
    "sw.js": "chrome.sidePanel.open({});",
    "panel.html": "<html><body>panel</body></html>",
  });
  Assert.equal(manifest.sidebar_action.default_panel, "panel.html");
  Assert.equal(manifest.sidebar_action.open_at_install, false);
  Assert.ok(!("side_panel" in manifest));
  for (const permission of [
    "sidePanel",
    "offscreen",
    "readingList",
    "declarativeContent",
    "tts",
  ]) {
    Assert.ok(
      !manifest.permissions.includes(permission),
      `${permission} is virtual, not a Gecko manifest permission`
    );
    Assert.ok(converted.report.virtualPermissions.includes(permission));
  }
  Assert.ok(manifest.permissions.includes("identity"));
  Assert.equal(
    manifest.oauth2.client_id,
    "123.apps.googleusercontent.com",
    "oauth2 declaration is preserved for identity.getAuthToken"
  );
});

add_task(async function test_signature_tampering_rejected() {
  const { crx, chromeId } = await makeCrx3({
    "manifest.json": JSON.stringify({
      manifest_version: 3,
      name: "Tamper Target",
      version: "1.0",
    }),
  });
  const tampered = crx.slice();
  tampered[tampered.length - 30] ^= 0xff;
  await Assert.rejects(
    convertPackage(tampered, {
      shimSource: SHIM_SOURCE,
      expectedChromeId: chromeId,
      source: "chrome-web-store",
    }),
    /signature|CRC|size/,
    "tampered package must not convert"
  );
  await Assert.rejects(
    convertPackage(crx, {
      shimSource: SHIM_SOURCE,
      expectedChromeId: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      source: "chrome-web-store",
    }),
    /ID mismatch/,
    "wrong expected ID must not convert"
  );
});

add_task(async function test_unsigned_zip_policy() {
  const zip = buildZip(
    new Map([
      [
        "manifest.json",
        encoder.encode(
          JSON.stringify({
            manifest_version: 3,
            name: "Local Dev Extension",
            version: "0.1",
          })
        ),
      ],
    ])
  );
  await Assert.rejects(
    convertPackage(zip, { shimSource: SHIM_SOURCE, source: "chrome-web-store" }),
    /unsigned ZIP/,
    "store path must reject unsigned ZIPs"
  );
  const converted = await convertPackage(zip, {
    shimSource: SHIM_SOURCE,
    source: "file",
    allowUnsigned: true,
  });
  Assert.ok(!converted.report.signatureVerified);
  Assert.ok(/^[a-p]{32}$/.test(converted.chromeId));
});

add_task(async function test_zip_slip_rejected() {
  Assert.throws(
    () => buildZip(new Map([["../evil.js", encoder.encode("x")]])),
    /unsafe path/
  );
});

add_task(async function test_web_store_url_parsing() {
  Assert.equal(
    parseWebStoreUrl(
      "https://chromewebstore.google.com/detail/ublock-origin-lite/ddkjiahejlhfcafbddmgiahcphecmpfh"
    ),
    "ddkjiahejlhfcafbddmgiahcphecmpfh"
  );
  Assert.equal(
    parseWebStoreUrl(
      "https://chrome.google.com/webstore/detail/dark-reader/eimadpbcbfnmbkopoojfekhnkhdbieeh"
    ),
    "eimadpbcbfnmbkopoojfekhnkhdbieeh"
  );
  Assert.equal(
    parseWebStoreUrl(
      "https://evil.example/detail/x/ddkjiahejlhfcafbddmgiahcphecmpfh"
    ),
    null,
    "non-store origins never yield an install ID"
  );
  Assert.ok(
    webStoreCrxUrl("ddkjiahejlhfcafbddmgiahcphecmpfh").startsWith(
      "https://clients2.google.com/service/update2/crx?"
    )
  );
});

add_task(async function test_transform_manifest_removes_chrome_keys() {
  const { manifest, report } = transformManifest(
    {
      manifest_version: 3,
      name: "Keys",
      version: "1.0",
      key: "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8A",
      update_url: "https://example.com/updates.xml",
      minimum_chrome_version: "120",
      incognito: "split",
      permissions: ["storage", "gcm"],
    },
    { chromeId: "abcdefghijklmnopabcdefghijklmnop", source: "file" }
  );
  Assert.ok(!("key" in manifest));
  Assert.ok(!("update_url" in manifest));
  Assert.ok(!("minimum_chrome_version" in manifest));
  Assert.equal(manifest.incognito, "spanning");
  Assert.ok(report.unsupported.includes("gcm"));
});
