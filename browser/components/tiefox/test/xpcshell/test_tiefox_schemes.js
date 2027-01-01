/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

"use strict";

const { resolveInternalSpec, checkInternalLoad, INTERNAL_SCHEMES } = ChromeUtils.importESModule(
  "moz-src:///browser/components/tiefox/TieFoxSchemes.sys.mjs"
);

const KNOWN = new Set([
  "about",
  "addons",
  "blank",
  "certificate",
  "config",
  "firefoxview",
  "home",
  "logins",
  "networking",
  "newtab",
  "preferences",
  "reader",
  "settings",
  "si",
  "support",
  "tiefox-about",
  "tiefox-error",
  "versions",
  "shields",
  "tie-game",
  "tieblock",
  "easter-video",
  "protections",
  "devtools-toolbox",
  "logging",
  "profiling",
  "memory",
  "processes",
  "performance",
  "serviceworkers",
  "webrtc",
  "url-classifier",
  "third-party",
  "windows-messages",
  "glean",
  "inference",
  "webauthn",
  "crashes",
  "welcome",
  "tiefox-blocked",
]);
const OPTS = { moduleExists: name => KNOWN.has(name) };

add_task(function test_identity_mapping() {
  for (const scheme of INTERNAL_SCHEMES) {
    Assert.equal(
      resolveInternalSpec(scheme + "://settings", OPTS).aboutSpec,
      "about:settings"
    );
    Assert.equal(
      resolveInternalSpec(scheme + "://config", OPTS).aboutSpec,
      "about:config"
    );
  }
  Assert.equal(resolveInternalSpec("tide://about", OPTS).aboutSpec, "about:tiefox-about");
  Assert.equal(resolveInternalSpec("tiefox://si", OPTS).aboutSpec, "about:si");
  for (const scheme of INTERNAL_SCHEMES) {
    Assert.equal(
      resolveInternalSpec(scheme + "://versions", OPTS).aboutSpec,
      "about:versions"
    );
  }
  Assert.equal(
    resolveInternalSpec("tiefox://version", OPTS).aboutSpec,
    "about:versions"
  );
  Assert.equal(resolveInternalSpec("tiefox://", OPTS).aboutSpec, "about:tiefox-about");
  Assert.equal(resolveInternalSpec("tiefox:settings", OPTS).aboutSpec, "about:settings");
});

add_task(function test_aliases_and_suffixes() {
  Assert.equal(
    resolveInternalSpec("tiefox://extensions", OPTS).aboutSpec,
    "about:addons"
  );
  Assert.equal(
    resolveInternalSpec("tiefox://passwords", OPTS).aboutSpec,
    "about:logins"
  );
  Assert.equal(
    resolveInternalSpec("tiefox://settings/privacy", OPTS).aboutSpec,
    "about:settings#privacy"
  );
  Assert.equal(
    resolveInternalSpec("tiefox://preferences#privacy", OPTS).aboutSpec,
    "about:preferences#privacy"
  );
  Assert.equal(
    resolveInternalSpec(
      "tiefox://reader?url=https%3A%2F%2Fexample.com",
      OPTS
    ).aboutSpec,
    "about:reader?url=https%3A%2F%2Fexample.com"
  );
});

add_task(function test_failures_go_to_error_page() {
  for (const spec of [
    "tiefox://no-such-page",
    "tiefox://srcdoc",
    "tiefox://crashparent",
    "tiefox://settings:8080",
    "tiefox://user@settings",
    "tiefox://config/extra",
    "unknownscheme://settings",
  ]) {
    const resolved = resolveInternalSpec(spec, OPTS);
    Assert.ok(!resolved.ok, spec + " must not resolve");
    Assert.ok(
      resolved.aboutSpec.startsWith("about:tiefox-error?"),
      spec + " must land on the internal error page, got " + resolved.aboutSpec
    );
  }
});

add_task(function test_handlers_registered() {
  for (const scheme of [...INTERNAL_SCHEMES, "lumo"]) {
    const handler = Services.io.getProtocolHandler(scheme);
    Assert.equal(handler.scheme, scheme);
    const flags = Services.io.getProtocolFlags(scheme);
    Assert.ok(
      flags & Ci.nsIProtocolHandler.URI_DANGEROUS_TO_LOAD,
      scheme + " must not be loadable by web content"
    );
  }
  for (const page of ["si", "tiefox-about", "tiefox-error", "versions"]) {
    const module = Cc[
      "@mozilla.org/network/protocol/about;1?what=" + page
    ].getService(Ci.nsIAboutModule);
    const flags = module.getURIFlags(Services.io.newURI("about:" + page));
    Assert.ok(
      !(flags & Ci.nsIAboutModule.URI_SAFE_FOR_UNTRUSTED_CONTENT),
      "about:" + page + " must stay privileged"
    );
  }
});

add_task(function test_tiefox_own_pages() {
  Assert.equal(
    resolveInternalSpec("tiefox://shields", OPTS).aboutSpec,
    "about:shields"
  );
  Assert.equal(
    resolveInternalSpec("tiefox://tie-game", OPTS).aboutSpec,
    "about:tie-game"
  );
  Assert.equal(
    resolveInternalSpec("tiefox://tieblock", OPTS).aboutSpec,
    "about:tieblock"
  );
  Assert.equal(
    resolveInternalSpec("tiefox://easter-video", OPTS).aboutSpec,
    "about:easter-video"
  );
});

add_task(function test_external_gate_beats_safe_flag() {
  // about:logins / about:protections carry
  // URI_SAFE_FOR_UNTRUSTED_CONTENT; external loads must still be
  // refused before that flag is consulted.
  for (const page of [
    "logins",
    "protections",
    "shields",
    "tieblock",
    // Developer/diagnostic pages (BUGCHECK15-15).
    "devtools-toolbox",
    "logging",
    "profiling",
    "memory",
    "processes",
    "performance",
    "serviceworkers",
    "webrtc",
    "url-classifier",
    "third-party",
    "windows-messages",
    "glean",
    "inference",
    "webauthn",
    "crashes",
  ]) {
    const resolved = resolveInternalSpec("tiefox://" + page, OPTS);
    Assert.ok(resolved.ok, page);
    const refused = checkInternalLoad(resolved, {
      loadTriggeredFromExternal: true,
      triggeringPrincipal: { isSystemPrincipal: true },
      externalContentPolicyType: Ci.nsIContentPolicy.TYPE_DOCUMENT,
    });
    Assert.ok(
      refused && refused.startsWith("about:tiefox-error?"),
      page + " must be refused for external loads, got " + refused
    );
  }
});

add_task(function test_external_allowlist() {
  // External loads are allowlisted: only harmless landing pages
  // pass; everything else (including pages nobody remembered to
  // denylist, like firefoxview/welcome) is refused.
  for (const page of ["home", "newtab", "blank"]) {
    const resolved = resolveInternalSpec("tiefox://" + page, OPTS);
    Assert.equal(
      checkInternalLoad(resolved, {
        loadTriggeredFromExternal: true,
        triggeringPrincipal: { isSystemPrincipal: true },
        externalContentPolicyType: Ci.nsIContentPolicy.TYPE_DOCUMENT,
      }),
      null,
      page + " may open externally"
    );
  }
  for (const page of ["firefoxview", "welcome", "history", "tiefox-blocked", "reader"]) {
    const resolved = resolveInternalSpec("tiefox://" + page, OPTS);
    Assert.ok(resolved.ok, page);
    const refused = checkInternalLoad(resolved, {
      loadTriggeredFromExternal: true,
      triggeringPrincipal: { isSystemPrincipal: true },
      externalContentPolicyType: Ci.nsIContentPolicy.TYPE_DOCUMENT,
    });
    Assert.ok(
      refused && refused.startsWith("about:tiefox-error?"),
      page + " must be refused for external loads"
    );
  }
  // Credentials typed into an internal URL never reach the error
  // page URL (history/session restore).
  const bad = resolveInternalSpec("tiefox://user:secret@config", OPTS);
  Assert.ok(!bad.aboutSpec.includes("secret"), bad.aboutSpec);
});
