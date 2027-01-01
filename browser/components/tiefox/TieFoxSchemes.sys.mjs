/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Internal URL schemes for TieFox.
 *
 * tiefox://, tide:// and firefox:// are alternate spellings for the
 * browser's internal pages: tiefox://settings loads the same document
 * as about:settings, tiefox://config the same as about:config, and so
 * on for every registered about: module, plus a small set of friendly
 * aliases (tiefox://extensions -> about:addons) and TieFox's own pages
 * (tiefox://about, tiefox://si, tiefox://versions).
 *
 * The document URI stays in the spelling the user typed (the channel's
 * originalURI), while the result principal is the equivalent about:
 * URI, so process isolation, principal validation and the pages
 * themselves see exactly what they would see for the about: spelling.
 * dom/ipc/ProcessIsolation.cpp mirrors the name resolution below when
 * it picks a process for these schemes; keep the two in sync.
 *
 * Unknown page names do not fall through to a search or to the generic
 * network error page. They load TieFox's own static error page
 * (about:tiefox-error), which has no module imports and renders even
 * if other internal pages are broken.
 */

export const INTERNAL_SCHEMES = ["tiefox", "tide", "firefox"];

// Friendly names that do not exist as about: modules of their own.
// Values are about: module names; a "#fragment" value pins a fragment
// when the user did not supply one.
export const INTERNAL_ALIASES = {
  about: "tiefox-about",
  "system-info": "si",
  sysinfo: "si",
  version: "versions",
  diagnostics: "tiefox-diagnostics",
  error: "tiefox-error",
  "internal-error": "tiefox-error",
  extensions: "addons",
  extension: "addons",
  passwords: "logins",
  "password-manager": "logins",
  history: "firefoxview",
  bookmarks: "firefoxview",
  troubleshooting: "support",
  network: "networking",
  privacy: "preferences#privacy",
  general: "preferences#general",
  "search-settings": "preferences#search",
  sync: "preferences#sync",
  shields: "shields",
  "tie-game": "tie-game",
  tieblock: "tieblock",
  "easter-video": "easter-video",
};

// Pages whose sub-views are addressed by fragment, so that
// tiefox://settings/privacy means about:settings#privacy. For every
// other page a non-empty path is rejected instead of being glued onto
// the about: name, which would make the about: module lookup fail.
const HASH_ROUTED_PAGES = new Set([
  "settings",
  "preferences",
  "addons",
  "firefoxview",
  "networking",
  "logins",
  "protections",
  "support",
]);

// Registered about: modules that must not be reachable through these
// schemes: about:srcdoc is unresolvable by specification, and the
// crash* pages exist to crash the browser on purpose.
const REFUSED_PAGES = new Set([
  "srcdoc",
  "crashparent",
  "crashcontent",
  "crashcontentjava",
  "crashgpu",
  "crashextensions",
]);

const PAGE_NAME_RE = /^[a-z0-9][a-z0-9-]*$/;

function aboutModuleExists(name) {
  try {
    Cc["@mozilla.org/network/protocol/about;1?what=" + name].getService(
      Ci.nsIAboutModule
    );
    return true;
  } catch (e) {
    return false;
  }
}

function errorResult(reason, input, page) {
  // The input lands in the error page URL (history, session
  // restore): never carry credentials typed into it.
  let safeInput = String(input || "")
    .replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/?#@]*@/i, "$1")
    // Query strings can carry tokens; the error page only needs
    // the scheme + page name to explain itself.
    .split(/[?#]/)[0]
    .slice(0, 200);
  let params = new URLSearchParams({ reason, input: safeInput });
  if (page) {
    params.set("page", page);
  }
  return {
    ok: false,
    reason,
    page: page || "",
    aboutSpec: "about:tiefox-error?" + params.toString(),
  };
}

/**
 * Resolve an internal-scheme URI spec to the about: spec that provides
 * the same page.
 *
 * @param {string} spec
 *   e.g. "tiefox://settings#privacy" or "tide://about".
 * @param {object} [options]
 * @param {function(string): boolean} [options.moduleExists]
 *   Existence check for about: modules; injectable for tests. When
 *   omitted, the real component registry is consulted.
 * @returns {{ok: boolean, reason?: string, page?: string,
 *            name?: string, target?: string, aboutSpec: string}}
 *   On failure aboutSpec points at the internal error page describing
 *   the problem, so callers can always load something visible.
 */
export function resolveInternalSpec(spec, options = {}) {
  let moduleExists = options.moduleExists || aboutModuleExists;
  let match = /^([a-z][a-z0-9+.-]*):(\/\/)?([^/?#]*)(\/[^?#]*)?(\?[^#]*)?(#.*)?$/i.exec(
    spec || ""
  );
  if (!match) {
    return errorResult("invalid-internal-url", spec);
  }
  let [, scheme, slashes, authority, path, query, ref] = match;
  scheme = scheme.toLowerCase();
  if (!INTERNAL_SCHEMES.includes(scheme)) {
    return errorResult("unknown-scheme", spec);
  }

  // tiefox:///settings (empty authority) and tiefox:settings are
  // accepted spellings of tiefox://settings.
  let name = authority || "";
  path = path || "";
  if (!name && path.length > 1) {
    let segments = path.slice(1).split("/");
    name = segments.shift();
    path = segments.length ? "/" + segments.join("/") : "";
  }
  if (name.includes("@") || name.includes(":") || name.includes("%")) {
    return errorResult("invalid-internal-url", spec);
  }
  name = name.toLowerCase();

  // Bare tiefox:// (and tide://, firefox://) opens the index of
  // internal URLs, the most discoverable landing page.
  if (!name) {
    name = "about";
  }
  if (!PAGE_NAME_RE.test(name)) {
    return errorResult("invalid-internal-url", spec, name);
  }
  if (REFUSED_PAGES.has(name)) {
    return errorResult("refused-page", spec, name);
  }

  let target = INTERNAL_ALIASES[name] || name;
  let targetRef = "";
  let hashIndex = target.indexOf("#");
  if (hashIndex >= 0) {
    targetRef = target.slice(hashIndex);
    target = target.slice(0, hashIndex);
  }

  if (path && path !== "/") {
    if (!HASH_ROUTED_PAGES.has(target) || ref) {
      return errorResult("invalid-internal-url", spec, name);
    }
    let fragment = path.slice(1).replace(/\/+$/, "");
    if (!/^[a-z0-9][a-z0-9/_-]*$/i.test(fragment)) {
      return errorResult("invalid-internal-url", spec, name);
    }
    targetRef = "#" + fragment;
  }

  if (!moduleExists(target)) {
    return errorResult("unknown-page", spec, name);
  }

  return {
    ok: true,
    name,
    target,
    aboutSpec: "about:" + target + (query || "") + (ref || targetRef),
  };
}

// Pages an external application handing TieFox a tiefox:// URL
// (OS protocol handler / command line) may open. Allowlist, not
// denylist: a newly registered about: module must not become
// externally openable by default. The user typing the same URL in
// the address bar is unaffected.
const EXTERNAL_ALLOWED_PAGES = new Set(["home", "newtab", "blank"]);

function aboutModuleFlags(name) {
  try {
    return Cc["@mozilla.org/network/protocol/about;1?what=" + name]
      .getService(Ci.nsIAboutModule)
      .getURIFlags(Services.io.newURI("about:" + name));
  } catch (e) {
    return 0;
  }
}

/**
 * Privilege gate for internal-scheme loads, mirroring about:.
 * URI_DANGEROUS_TO_LOAD already stops ordinary web links, but the
 * handler must not rely on that alone: a resolved page that is not
 * URI_SAFE_FOR_UNTRUSTED_CONTENT may only load with a system
 * triggering principal, never in a subframe, and sensitive pages
 * never from an external application. Returns an error spec to
 * load instead, or null when the load may proceed.
 */
export function checkInternalLoad(resolved, loadInfo) {
  if (!resolved.ok) {
    return null; // error page itself is always loadable
  }
  let target = resolved.target;
  // External-application gate first: some sensitive pages
  // (about:logins, about:protections, about:shields) carry
  // URI_SAFE_FOR_UNTRUSTED_CONTENT, so checking the safe flag first
  // let OS protocol-handler loads straight through.
  if (
    loadInfo?.loadTriggeredFromExternal &&
    !EXTERNAL_ALLOWED_PAGES.has(target)
  ) {
    return errorResult(
      "refused-page",
      "tiefox://" + resolved.name,
      resolved.name
    ).aboutSpec;
  }
  let flags = aboutModuleFlags(target);
  let safeForUntrusted = !!(
    flags & Ci.nsIAboutModule.URI_SAFE_FOR_UNTRUSTED_CONTENT
  );
  if (safeForUntrusted) {
    return null;
  }
  let refuse = reason =>
    errorResult(reason, "tiefox://" + resolved.name, resolved.name)
      .aboutSpec;
  let triggering = loadInfo?.triggeringPrincipal;
  if (!triggering?.isSystemPrincipal) {
    return refuse("refused-page");
  }
  if (
    loadInfo?.externalContentPolicyType ===
    Ci.nsIContentPolicy.TYPE_SUBDOCUMENT
  ) {
    return refuse("refused-page");
  }
  return null;
}

function channelForAboutSpec(aboutSpec, originalURI, loadInfo) {
  let aboutURI = Services.io.newURI(aboutSpec);
  // The principal must be the one the about: spelling would get;
  // the displayed/document URI remains the spelling that was typed.
  loadInfo.resultPrincipalURI = aboutURI;
  let channel = Services.io.newChannelFromURIWithLoadInfo(aboutURI, loadInfo);
  channel.originalURI = originalURI;
  return channel;
}

class InternalProtocolHandler {
  scheme = "";
  defaultPort = -1;
  protocolFlags =
    Ci.nsIProtocolHandler.URI_DANGEROUS_TO_LOAD |
    Ci.nsIProtocolHandler.URI_IS_LOCAL_RESOURCE |
    Ci.nsIProtocolHandler.URI_IS_POTENTIALLY_TRUSTWORTHY |
    Ci.nsIProtocolHandler.URI_SCHEME_NOT_SELF_LINKABLE;

  allowPort() {
    return false;
  }

  newChannel(uri, loadInfo) {
    let resolved = resolveInternalSpec(uri.spec);
    let refused = checkInternalLoad(resolved, loadInfo);
    return channelForAboutSpec(refused || resolved.aboutSpec, uri, loadInfo);
  }

  QueryInterface = ChromeUtils.generateQI(["nsIProtocolHandler"]);
}

export class TieFoxProtocolHandler extends InternalProtocolHandler {
  scheme = "tiefox";
}

export class TideProtocolHandler extends InternalProtocolHandler {
  scheme = "tide";
}

export class FirefoxProtocolHandler extends InternalProtocolHandler {
  scheme = "firefox";
}

// Registered so that this spelling is a known scheme that fails with
// the internal error page instead of being sent to a search engine.
// Address-bar input in the one accepted capitalization is rewritten
// before URI parsing (see URIFixup.sys.mjs); URI schemes are
// case-insensitive once parsed, so anything that reaches this handler
// was not typed that way and must not open internal pages.
export class LumoProtocolHandler extends InternalProtocolHandler {
  scheme = "lumo";

  newChannel(uri, loadInfo) {
    let resolved = errorResult("unknown-scheme", uri.spec);
    return channelForAboutSpec(resolved.aboutSpec, uri, loadInfo);
  }
}

const OWN_PAGES = {
  si: "chrome://browser/content/tiefox/si.html",
  versions: "chrome://browser/content/tiefox/versions.html",
  "tiefox-diagnostics": "chrome://browser/content/tiefox/diagnostics.html",
  "tiefox-about": "chrome://browser/content/tiefox/about.html",
  "tiefox-error": "chrome://browser/content/tiefox/error.html",
  shields: "chrome://browser/content/preferences/preferences.xhtml#privacy",
  "tie-game": "chrome://browser/content/tiefox/tie-game.html",
  tieblock: "chrome://browser/content/tiefox/tieblock.html",
  "easter-video": "chrome://browser/content/tiefox/easter-video.html",
};

class TieFoxAboutModule {
  page = "";

  getURIFlags() {
    let flags =
      Ci.nsIAboutModule.ALLOW_SCRIPT | Ci.nsIAboutModule.IS_SECURE_CHROME_UI;
    if (
      this.page == "tiefox-error" ||
      this.page == "tie-game" ||
      this.page == "easter-video"
    ) {
      // Hidden pages stay hidden: not listed on about:about.
      flags |= Ci.nsIAboutModule.HIDE_FROM_ABOUTABOUT;
    }
    // Deliberately no URI_SAFE_FOR_UNTRUSTED_CONTENT and no
    // URI_MUST_LOAD_IN_CHILD: these pages run with the system
    // principal in the parent process, like about:config. The error
    // page in particular must not depend on a content process or on
    // the generic network-error page machinery.
    return flags;
  }

  getChromeURI(uri) {
    // Only a query/fragment suffix may ride along; a path suffix
    // (about:si/foo) would glue onto the chrome file name, and a
    // fragment must replace the pinned one (about:shields#x), not
    // stack behind it (preferences.xhtml#privacy#x).
    let suffix = uri.pathQueryRef.slice(this.page.length);
    let base = OWN_PAGES[this.page];
    let query = "";
    let fragment = "";
    let hashIndex = suffix.indexOf("#");
    if (hashIndex >= 0) {
      fragment = suffix.slice(hashIndex);
      suffix = suffix.slice(0, hashIndex);
    }
    let queryIndex = suffix.indexOf("?");
    if (queryIndex >= 0) {
      query = suffix.slice(queryIndex);
    }
    if (fragment) {
      base = base.split("#")[0];
    }
    return Services.io.newURI(base + query + fragment);
  }

  newChannel(uri, loadInfo) {
    let channel = Services.io.newChannelFromURIWithLoadInfo(
      this.getChromeURI(uri),
      loadInfo
    );
    channel.originalURI = uri;
    return channel;
  }

  QueryInterface = ChromeUtils.generateQI(["nsIAboutModule"]);
}

export class AboutSiModule extends TieFoxAboutModule {
  page = "si";
}

export class AboutTieFoxAboutModule extends TieFoxAboutModule {
  page = "tiefox-about";
}

export class AboutTieFoxErrorModule extends TieFoxAboutModule {
  page = "tiefox-error";
}

export class AboutVersionsModule extends TieFoxAboutModule {
  page = "versions";
}

export class AboutTieFoxDiagnosticsModule extends TieFoxAboutModule {
  page = "tiefox-diagnostics";
}

export class AboutShieldsModule extends TieFoxAboutModule {
  page = "shields";
}

export class AboutTieGameModule extends TieFoxAboutModule {
  page = "tie-game";
}

export class AboutTieblockModule extends TieFoxAboutModule {
  page = "tieblock";
}

export class AboutEasterVideoModule extends TieFoxAboutModule {
  page = "easter-video";
}
