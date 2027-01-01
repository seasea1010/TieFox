/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

"use strict";

const {
  parseBang,
  parseCustomBangs,
  gesturePattern,
  shouldDelegateDownload,
  shouldAutoDeleteSite,
  normalizeWorkspaces,
  LAYOUT_PRESETS,
} = ChromeUtils.importESModule("resource:///modules/TieFoxPhase4.sys.mjs");
const { classifyProtocolUrl, PROTOCOL_SCHEMES } =
  ChromeUtils.importESModule(
    "moz-src:///browser/components/tiefox/TieFoxProtocols.sys.mjs"
  );

add_task(function test_bangs() {
  Assert.equal(
    parseBang("!w ネクタイ").url,
    "https://ja.wikipedia.org/w/index.php?search=" +
      encodeURIComponent("ネクタイ")
  );
  Assert.equal(parseBang("hello !gh").bang, "gh");
  Assert.equal(parseBang("!unknownbang query"), null);
  Assert.equal(parseBang("just a search"), null);
  Assert.equal(parseBang("!tiefox").url, "tiefox://settings");
  let custom = parseCustomBangs('{"mine":"https://example.com/?q={q}","bad key":"x"}');
  Assert.equal(parseBang("!mine hi", custom).url, "https://example.com/?q=hi");
  Assert.deepEqual(parseCustomBangs("not json"), {});
});

add_task(function test_gestures() {
  Assert.equal(
    gesturePattern([{ x: 100, y: 100 }, { x: 40, y: 102 }]),
    "L"
  );
  Assert.equal(
    gesturePattern([
      { x: 0, y: 0 },
      { x: 0, y: 60 },
      { x: 70, y: 62 },
    ]),
    "DR"
  );
  Assert.equal(gesturePattern([{ x: 0, y: 0 }, { x: 3, y: 3 }]), "");
});

add_task(function test_tidespeed_rules() {
  let rules = { extensions: "zip,iso", minBytes: 1000 };
  Assert.ok(
    shouldDelegateDownload(
      { url: "https://example.com/a.zip", totalBytes: 5000 },
      rules
    )
  );
  Assert.ok(
    !shouldDelegateDownload(
      { url: "https://example.com/a.zip", totalBytes: 10 },
      rules
    )
  );
  Assert.ok(
    !shouldDelegateDownload(
      { url: "https://example.com/a.txt", totalBytes: 5000 },
      rules
    )
  );
  Assert.ok(
    shouldDelegateDownload({ url: "magnet:?xt=urn:btih:abc" }, rules)
  );
  Assert.ok(
    !shouldDelegateDownload({ url: "blob:https://example.com/x" }, rules)
  );
});

add_task(function test_cookie_autodelete() {
  Assert.ok(shouldAutoDeleteSite("example.com", [], ""));
  Assert.ok(!shouldAutoDeleteSite("example.com", ["example.com"], ""));
  Assert.ok(!shouldAutoDeleteSite("sub.example.com", [], "example.com"));
  Assert.ok(!shouldAutoDeleteSite("", [], ""));
});

add_task(function test_workspaces() {
  Assert.equal(normalizeWorkspaces("[]")[0].id, "default");
  Assert.equal(normalizeWorkspaces("broken")[0].id, "default");
  let list = normalizeWorkspaces(
    JSON.stringify([
      { id: "a", name: "A", tabUrls: ["https://example.com/", 42] },
      { id: "a", name: "dup" },
    ])
  );
  Assert.equal(list.length, 1);
  Assert.deepEqual(list[0].tabUrls, ["https://example.com/"]);
  Assert.ok(LAYOUT_PRESETS.vertical["sidebar.verticalTabs"]);
});

add_task(function test_protocols() {
  for (let scheme of PROTOCOL_SCHEMES) {
    Assert.ok(classifyProtocolUrl(scheme + "://example.com/").ok || scheme == "magnet" || scheme == "matrix" || scheme == "ipfs" || scheme == "ipns", scheme);
  }
  let gemini = classifyProtocolUrl("gemini://example.com/page");
  Assert.equal(gemini.port, 1965);
  Assert.equal(gemini.client, "socket-tls");
  let cred = classifyProtocolUrl("ssh://user:secret@example.com/");
  Assert.ok(cred.hadCredentials);
  Assert.ok(!cred.cleanSpec.includes("secret"));
  Assert.ok(!classifyProtocolUrl("magnet:?dn=nope").ok);
  Assert.ok(classifyProtocolUrl("magnet:?xt=urn:btih:abcdef").ok);
  Assert.equal(classifyProtocolUrl("feed:https://example.com/rss").client, "fetch");
  Assert.ok(!classifyProtocolUrl("unknown://example.com/").ok);
});
