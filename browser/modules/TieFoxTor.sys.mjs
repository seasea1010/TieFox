/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// TieFox Tor window (Phase 1, full implementation).
//
// Design: tiefox/docs/tor-window.md
//
// What this does, Brave-Tor-window style, reimplemented for Gecko:
//  - consent gate: disabled by default. Nothing is downloaded and no Tor
//    connection is made until the user explicitly consents and enables
//    Tor (tiefox.tor.consent / tiefox.tor.enabled) -- in the settings
//    section, or in the inline consent prompt shown when the "new
//    window with Tor" menu entry is used before that -- and the Tor
//    binary itself is only fetched after a separate explicit
//    confirmation.
//  - managed Tor client: the official Tor Project "Expert Bundle" for a
//    pinned version, verified against a SHA-256 pinned in this file
//    (taken from the PGP-signed sha256sums-signed-build.txt; see
//    PINNED_TOR below), extracted into the profile, run as a child
//    process with a generated torrc (loopback SOCKS + cookie-auth
//    control port, optional bridges), stopped when the last Tor window
//    closes. An "external" mode can point at a Tor the user already
//    runs on loopback instead.
//  - isolation: a dedicated contextual identity ("TieFox Tor") inside a
//    private window. Every tab in a Tor window is forced into that
//    container; a tab that cannot be verified to carry both the Tor
//    container id and the private-browsing id closes the window rather
//    than browsing unprotected (fail-closed).
//  - routing: an nsIProtocolProxyChannelFilter sends only channels whose
//    originAttributes carry the Tor container id to the loopback SOCKS5
//    endpoint with remote DNS (TRANSPARENT_PROXY_RESOLVES_HOST).
//    Global network.proxy.* prefs are never touched. If Tor is not
//    listening, those channels fail instead of going direct.
//  - leak reduction while any Tor window is open: WebRTC disabled,
//    geolocation disabled, DNS/link prefetch and speculative connects
//    disabled (global prefs, saved and restored afterwards -- the safe
//    direction for normal windows too). .onion stays blocked globally
//    (network.dns.blockDotOnion) and is allowed only for the Tor
//    container in nsDNSService.
//  - control port: bootstrap progress, circuit list, NEWNYM
//    ("new circuit").
//
// Honest limitation (also in the design doc and the settings UI): this
// is "a private window using Tor as a proxy", like Brave's Tor window.
// It does NOT provide Tor Browser's fingerprint uniformity (letter-
// boxing, uniform fonts/UA/timezone, security levels) and must not be
// presented as equivalent anonymity. Extension traffic may not go
// through Tor. Anyone whose safety depends on anonymity should use
// Tor Browser.

const PREF_ENABLED = "tiefox.tor.enabled";
const PREF_CONSENT = "tiefox.tor.consent";
const PREF_MODE = "tiefox.tor.mode"; // "managed" | "external"
const PREF_SOCKS_HOST = "tiefox.tor.socksHost";
const PREF_SOCKS_PORT = "tiefox.tor.socksPort";
const PREF_CONTROL_PORT = "tiefox.tor.controlPort";
const PREF_CONTROL_COOKIE = "tiefox.tor.controlCookiePath";
const PREF_CONTAINER_ID = "tiefox.tor.containerId";
const PREF_BRIDGE_ENABLED = "tiefox.tor.bridge.enabled";
const PREF_BRIDGE_LINES = "tiefox.tor.bridge.lines";
const PREF_ONION_LOCATION = "tiefox.tor.onionLocation";
const PREF_INSTALLED_VERSION = "tiefox.tor.installedVersion";
const PREF_SAVED_RESTRICTIONS = "tiefox.tor.savedRestrictions";
const PREF_SEARCH_ENGINE = "tiefox.tor.searchEngine";
const PREF_SEARCH_ENGINE_CHOSEN = "tiefox.tor.searchEngineChosen";
const PREF_SAVED_PRIVATE_SEARCH = "tiefox.tor.savedPrivateSearchEngine";

const CONTAINER_NAME = "TieFox Tor";
const STATE_TOPIC = "tiefox-tor-state";

// Pinned official Tor Expert Bundle. The SHA-256 values below were
// taken from sha256sums-signed-build.txt of Tor Browser 16.0.4 after
// verifying its PGP signature against the Tor Browser Developers
// signing key (fingerprint EF6E 286D DA85 EA2A 4BA7 DE68 4E2C 6E87
// 9329 8290) on 2026-12-27. Gecko has no OpenPGP verifier, so the app
// verifies the downloaded archive against this pinned hash (and only
// ever fetches it from dist.torproject.org over HTTPS); the .asc
// signature file is saved next to the archive for manual checking.
// Bumping Tor means updating this pin in a TieFox release -- there is
// deliberately no silent auto-update of the Tor binary.
const PINNED_TOR = {
  version: "16.0.4",
  baseUrl: "https://dist.torproject.org/torbrowser/16.0.4/",
  files: {
    "windows-x86_64": {
      file: "tor-expert-bundle-windows-x86_64-16.0.4.tar.gz",
      sha256:
        "a604c095282582fb7a466a47c945715f0ea148cbe8bbfe71a070970c702dbbd9",
    },
    "macos-aarch64": {
      file: "tor-expert-bundle-macos-aarch64-16.0.4.tar.gz",
      sha256:
        "cad68d130daeaa24a10a6dd3c42174f5c20cbc0a91e84a9e0a88422fafebf0c8",
    },
    "macos-x86_64": {
      file: "tor-expert-bundle-macos-x86_64-16.0.4.tar.gz",
      sha256:
        "ef8d2b4e251b4649816caccac4b1006c0b44aa1d61ee7f08f3e10bb7724a6fd0",
    },
  },
};

// The SOCKS/control endpoints are a local Tor client, never a remote
// proxy a pref edit can point at. Anything else is ignored (fail
// closed to the loopback default / dead end below).
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "::1", "localhost"]);

const BRIDGE_TRANSPORTS = {
  obfs4: "lyrebird",
  meek_lite: "lyrebird",
  webtunnel: "lyrebird",
  snowflake: "snowflake-client",
  conjure: "conjure-client",
};

function getBoolPref(name, fallback) {
  try {
    return Services.prefs.getBoolPref(name, fallback);
  } catch {
    return fallback;
  }
}
function getStringPref(name, fallback) {
  try {
    return Services.prefs.getStringPref(name, fallback);
  } catch {
    return fallback;
  }
}
function getIntPref(name, fallback) {
  try {
    return Services.prefs.getIntPref(name, fallback);
  } catch {
    return fallback;
  }
}

function socksHost() {
  const host = getStringPref(PREF_SOCKS_HOST, "127.0.0.1");
  return LOOPBACK_HOSTS.has(host) ? host : "127.0.0.1";
}
function validPort(value, fallback) {
  return value >= 1 && value <= 65535 ? value : fallback;
}
function socksPort() {
  return validPort(getIntPref(PREF_SOCKS_PORT, 9050), 9050);
}
function controlPort() {
  return validPort(getIntPref(PREF_CONTROL_PORT, 9051), 9051);
}
function torMode() {
  return getStringPref(PREF_MODE, "managed") === "external"
    ? "external"
    : "managed";
}
function isConsentedAndEnabled() {
  return getBoolPref(PREF_CONSENT, false) && getBoolPref(PREF_ENABLED, false);
}

// ---------------------------------------------------------------------
// Platform / paths
// ---------------------------------------------------------------------

function platformKey() {
  let os = "";
  let arch = "";
  try {
    os = Services.appinfo.OS;
  } catch {}
  try {
    arch = String(Services.sysinfo.getProperty("arch") || "");
  } catch {}
  if (arch === "arm64") {
    arch = "aarch64";
  }
  if (os === "WINNT") {
    // TieFox ships x64 Windows; the Expert Bundle has no win-arm64.
    return "windows-x86_64";
  }
  if (os === "Darwin") {
    return arch === "aarch64" ? "macos-aarch64" : "macos-x86_64";
  }
  // Linux / Android managed Tor is deliberately deferred (external
  // mode still works there); see tiefox/docs/tor-window.md.
  return null;
}

function torRootDir() {
  return PathUtils.join(PathUtils.profileDir, "tiefox-tor");
}
function torBinDir() {
  const key = platformKey() || "unknown";
  return PathUtils.join(torRootDir(), "bin", `${PINNED_TOR.version}-${key}`);
}
function torDataDir() {
  return PathUtils.join(torRootDir(), "data");
}
function torrcPath() {
  return PathUtils.join(torRootDir(), "torrc");
}
function cookiePath() {
  if (torMode() === "external") {
    const custom = getStringPref(PREF_CONTROL_COOKIE, "");
    if (custom) {
      return custom;
    }
  }
  return PathUtils.join(torDataDir(), "control_auth_cookie");
}

async function findFileRecursive(dir, names, depth = 0) {
  if (depth > 5) {
    return null;
  }
  let children;
  try {
    children = await IOUtils.getChildren(dir);
  } catch {
    return null;
  }
  for (const child of children) {
    const base = PathUtils.filename(child);
    if (names.includes(base)) {
      try {
        const info = await IOUtils.stat(child);
        if (info.type === "regular") {
          return child;
        }
      } catch {}
    }
  }
  for (const child of children) {
    try {
      const info = await IOUtils.stat(child);
      if (info.type === "directory") {
        const found = await findFileRecursive(child, names, depth + 1);
        if (found) {
          return found;
        }
      }
    } catch {}
  }
  return null;
}

async function findTorBinary() {
  return findFileRecursive(torBinDir(), ["tor.exe", "tor"]);
}
async function findTransportBinary(name) {
  return findFileRecursive(torBinDir(), [name + ".exe", name]);
}

// ---------------------------------------------------------------------
// Leak-reduction prefs while a Tor window is open
// ---------------------------------------------------------------------

// [pref, type, restrictedValue]
const RESTRICTIONS = [
  ["media.peerconnection.enabled", "bool", false],
  ["media.peerconnection.ice.proxy_only", "bool", true],
  ["media.peerconnection.ice.no_host", "bool", true],
  ["geo.enabled", "bool", false],
  ["permissions.default.geo", "int", 2],
  ["network.dns.disablePrefetch", "bool", true],
  ["network.prefetch-next", "bool", false],
  ["network.http.speculative-parallel-limit", "int", 0],
  // OCSP checks and DoH lookups are system channels with no Tor
  // container attributes; while a Tor window is open they would go
  // direct and leak destinations. Disable both for the duration
  // (saved/restored with the rest).
  // security.OCSP.enabled is a Uint32 pref (0/1/2), not bool.
  ["security.OCSP.enabled", "int", 0],
  ["network.trr.mode", "int", 5],
  ["media.navigator.enabled", "bool", false],
  // System/background channels with no Tor container attributes
  // would go direct while a Tor window is open; silence them for
  // the duration (saved/restored with the rest).
  ["browser.search.suggest.enabled", "bool", false],
  ["browser.urlbar.suggest.searches", "bool", false],
  ["network.captive-portal-service.enabled", "bool", false],
  ["network.connectivity-service.enabled", "bool", false],
  ["browser.safebrowsing.downloads.remote.enabled", "bool", false],
  ["dom.battery.enabled", "bool", false],
  ["media.gmp-provider.enabled", "bool", false],
  ["media.gmp-manager.updateEnabled", "bool", false],
  ["extensions.update.enabled", "bool", false],
  ["extensions.systemAddon.update.enabled", "bool", false],
  ["browser.safebrowsing.malware.enabled", "bool", false],
  ["browser.safebrowsing.phishing.enabled", "bool", false],
  ["browser.search.update", "bool", false],
  ["browser.region.update.enabled", "bool", false],
  ["app.update.enabled", "bool", false],
  ["app.update.auto", "bool", false],
  ["dom.push.connection.enabled", "bool", false],
];

let restrictionsApplied = false;

function applyRestrictions() {
  if (restrictionsApplied) {
    return;
  }
  const saved = {};
  for (const [name, type, value] of RESTRICTIONS) {
    try {
      saved[name] = type === "bool" ? getBoolPref(name, false) : getIntPref(name, 0);
      if (type === "bool") {
        Services.prefs.setBoolPref(name, value);
      } else {
        Services.prefs.setIntPref(name, value);
      }
    } catch (e) {
      console.error("TieFox Tor: failed to restrict pref", name, e);
    }
  }
  restrictionsApplied = true;
  // Persist the saved values so a crash while a Tor window was open
  // does not leave WebRTC/geolocation disabled forever; init()
  // restores them when no Tor window exists.
  try {
    Services.prefs.setStringPref(PREF_SAVED_RESTRICTIONS, JSON.stringify(saved));
  } catch {}
}

function restoreRestrictions() {
  let saved = null;
  try {
    const raw = getStringPref(PREF_SAVED_RESTRICTIONS, "");
    if (raw) {
      saved = JSON.parse(raw);
    }
  } catch {}
  if (saved) {
    for (const [name, type] of RESTRICTIONS) {
      if (!(name in saved)) {
        continue;
      }
      try {
        if (type === "bool") {
          Services.prefs.setBoolPref(name, !!saved[name]);
        } else {
          Services.prefs.setIntPref(name, saved[name] | 0);
        }
      } catch {}
    }
    try {
      Services.prefs.clearUserPref(PREF_SAVED_RESTRICTIONS);
    } catch {}
  }
  restrictionsApplied = false;
}

// ---------------------------------------------------------------------
// Torウィンドウの検索エンジン (2026-12-27 決定)
//
// 初回起動時に1回だけ選択を聞き、後から設定で変更できる。候補は
// DuckDuckGo / Ahmia / Torch / Haystak / Onion Search Engine で、
// どれも .onion 経由で検索する (検索語が Tor の外へ出ない)。
// .onion アドレスは各運営者の公開情報で確認したもの。Haystak の
// 検索URL形式 (/?q=) は実機未確認。
//
// 適用方法: Torウィンドウはプライベートウィンドウなので、開いている
// 間だけプライベート既定エンジンを選択エンジンへ差し替え、最後の
// Torウィンドウが閉じたら元のプライベート既定へ戻す (保存値は
// クラッシュ復旧用に pref へ残す)。制限事項: Torウィンドウ開放中に
// 開いた通常のプライベートウィンドウの検索も同じエンジンになる。
// 追加したエンジン (例: "Ahmia (Tor)") は通常のエンジン一覧にも
// 残るが、通常ウィンドウでは .onion がブロックされるため使えない
// (fail-closed)。
// ---------------------------------------------------------------------

const TOR_SEARCH_ENGINES = {
  duckduckgo: {
    name: "DuckDuckGo (Tor)",
    label: "DuckDuckGo（通常WebをTor内で検索）",
    url: "https://duckduckgogg42xjoc72x3sjasowoarfbgcmvfimaftt6twagswzczad.onion/?q={searchTerms}",
    alias: "@tor-ddg",
  },
  ahmia: {
    name: "Ahmia (Tor)",
    label: "Ahmia（.onion検索・違法コンテンツを除外）",
    url: "http://juhanurmihxlp77nkq76byazcldy2hlmovfu2epvl5ankdibsot4csyd.onion/search/?q={searchTerms}",
    alias: "@tor-ahmia",
  },
  torch: {
    name: "Torch (Tor)",
    label: "Torch（.onion検索・除外なし）",
    url: "http://torchdeedp3i2jigzjdmfpn5ttjhthh5wbmda2rr3jvqjg5p77c54dqd.onion/search?query={searchTerms}",
    alias: "@tor-torch",
  },
  haystak: {
    name: "Haystak (Tor)",
    label: "Haystak（.onion検索・大きなインデックス）",
    url: "http://haystak5njsmn2hqkewecpaxetahtwhsbsa64jom2k22z5afxhnpxfid.onion/?q={searchTerms}",
    alias: "@tor-haystak",
  },
  onionsearchengine: {
    name: "Onion Search Engine (Tor)",
    label: "Onion Search Engine（.onion検索）",
    url: "http://37djtvjcpiprohcrlyvlhfil45kdlfizsyvilqskgvdrafn5mocz4cid.onion/search.php?search={searchTerms}",
    alias: "@tor-onion",
  },
};

function torSearchEngineId() {
  const id = getStringPref(PREF_SEARCH_ENGINE, "duckduckgo");
  return TOR_SEARCH_ENGINES[id] ? id : "duckduckgo";
}

function loadSearchService() {
  const mod = ChromeUtils.importESModule(
    "moz-src:///toolkit/components/search/SearchService.sys.mjs"
  );
  return mod.SearchService;
}

let torSearchApplied = false;

function torEngineHostMatches(engine, definition) {
  try {
    let host = engine.getSubmission("test").uri.host.toLowerCase();
    return host === new URL(definition.url).hostname.toLowerCase();
  } catch {
    return false;
  }
}

function isTorSearchEngineName(name) {
  return Object.values(TOR_SEARCH_ENGINES).some(
    d => d.name === name || d.name + " (TieFox)" === name
  );
}

async function applyTorSearchEngine() {
  const definition = TOR_SEARCH_ENGINES[torSearchEngineId()];
  const searchService = loadSearchService();
  await searchService.init();
  let engine = searchService.getEngineByName(definition.name);
  if (engine && !torEngineHostMatches(engine, definition)) {
    // Same name, different destination (user/extension/import): in
    // the Tor context the destination identity matters, so never
    // trust it. Add a clearly named TieFox copy instead.
    let copyName = definition.name + " (TieFox)";
    let copy = searchService.getEngineByName(copyName);
    engine =
      copy && torEngineHostMatches(copy, definition)
        ? copy
        : await searchService.addUserEngine({
            name: copyName,
            url: definition.url,
          });
  }
  if (!engine) {
    try {
      engine = await searchService.addUserEngine({
        name: definition.name,
        url: definition.url,
        alias: definition.alias,
      });
    } catch {
      // Alias taken by another engine must not make the Tor window
      // unopenable; the alias is only a shortcut.
      engine = await searchService.addUserEngine({
        name: definition.name,
        url: definition.url,
      });
    }
  }
  if (!getStringPref(PREF_SAVED_PRIVATE_SEARCH, "")) {
    const current = await searchService.getDefaultPrivate();
    Services.prefs.setStringPref(
      PREF_SAVED_PRIVATE_SEARCH,
      current && !isTorSearchEngineName(current.name)
        ? current.name
        : "__tiefox_none__"
    );
  }
  // setDefaultPrivate はこの2つが有効でないと通常既定を書き換える
  // ため、適用前に必ず有効化する (branding 既定でも有効)。
  Services.prefs.setBoolPref("browser.search.separatePrivateDefault", true);
  Services.prefs.setBoolPref(
    "browser.search.separatePrivateDefault.ui.enabled",
    true
  );
  await searchService.setDefaultPrivate(
    engine,
    searchService.CHANGE_REASON.USER
  );
  torSearchApplied = true;
  return engine;
}

async function restoreTorSearchEngine() {
  const saved = getStringPref(PREF_SAVED_PRIVATE_SEARCH, "");
  torSearchApplied = false;
  if (!saved) {
    return;
  }
  const searchService = loadSearchService();
  await searchService.init();
  // Never leave a Tor .onion engine as the private default after the
  // Tor window closes -- including the "__tiefox_none__" case (the
  // private default already was a Tor engine when we applied) and
  // the saved-engine-deleted case. Fall back to a privacy-leaning
  // candidate before the normal default, so closing Tor does not
  // silently Google-ify private search.
  let engine = null;
  if (saved !== "__tiefox_none__" && !isTorSearchEngineName(saved)) {
    engine = searchService.getEngineByName(saved);
  }
  if (!engine) {
    for (let name of ["Mojeek", "DuckDuckGo", "Brave Search"]) {
      engine = searchService.getEngineByName(name);
      if (engine) {
        break;
      }
    }
  }
  if (!engine) {
    engine = await searchService.getDefault();
    if (engine && isTorSearchEngineName(engine.name)) {
      engine = null;
    }
  }
  if (engine) {
    await searchService.setDefaultPrivate(
      engine,
      searchService.CHANGE_REASON.USER
    );
  }
  try {
    Services.prefs.clearUserPref(PREF_SAVED_PRIVATE_SEARCH);
  } catch {}
}

// 初回のみの選択。キャンセルしたら Torウィンドウを開かず、
// 次回また聞く (選ばずに検索が通常エンジンへ行く形にしない)。
function promptTorSearchEngine(win) {
  const ids = Object.keys(TOR_SEARCH_ENGINES);
  const labels = ids.map(id => TOR_SEARCH_ENGINES[id].label);
  const selected = { value: Math.max(0, ids.indexOf(torSearchEngineId())) };
  const ok = Services.prompt.select(
    win,
    "Torウィンドウの検索エンジン",
    "Torウィンドウのアドレスバー検索で使うエンジンを選んでください。" +
      "初回だけ聞きます。後から設定（Torウィンドウ）の「Tor内の検索エンジン」で変更できます。",
    labels,
    selected
  );
  return ok ? ids[selected.value] : null;
}

// ---------------------------------------------------------------------
// Container + proxy filter (fail-closed routing)
// ---------------------------------------------------------------------

let filterRegistered = false;

function loadContextualIdentityService() {
  const candidates = [
    "moz-src:///toolkit/components/contextualidentity/ContextualIdentityService.sys.mjs",
    "resource://gre/modules/ContextualIdentityService.sys.mjs",
  ];
  for (const url of candidates) {
    try {
      const mod = ChromeUtils.importESModule(url);
      if (mod?.ContextualIdentityService) {
        return mod.ContextualIdentityService;
      }
    } catch {}
  }
  return null;
}

function ensureContainer() {
  const existing = getIntPref(PREF_CONTAINER_ID, 0);
  const service = loadContextualIdentityService();
  if (!service) {
    return existing;
  }
  try {
    // Private identity: never offered in container menus, where an
    // ordinary history-recording tab could be opened in it.
    const privateFound = service.getPrivateIdentity?.(CONTAINER_NAME);
    if (privateFound?.userContextId) {
      Services.prefs.setIntPref(PREF_CONTAINER_ID, privateFound.userContextId);
      return privateFound.userContextId;
    }
    const identities = service.getPublicIdentities?.() || [];
    // Only adopt by recorded id. A public container the user made
    // themselves under the same name carries their history/cookies;
    // silently privatizing and reusing it would correlate that
    // identity with Tor browsing.
    const found =
      existing > 0
        ? identities.find(identity => identity.userContextId === existing)
        : null;
    if (found) {
      service.makePrivate?.(found.userContextId);
      Services.prefs.setIntPref(PREF_CONTAINER_ID, found.userContextId);
      return found.userContextId;
    }
    const created = service.create(CONTAINER_NAME, "fingerprint", "purple", false);
    if (created?.userContextId) {
      Services.prefs.setIntPref(PREF_CONTAINER_ID, created.userContextId);
      return created.userContextId;
    }
  } catch (e) {
    console.error("TieFox Tor: failed to ensure container", e);
  }
  return 0;
}

function registerProxyFilter() {
  if (filterRegistered) {
    return true;
  }
  try {
    const proxyService = Cc[
      "@mozilla.org/network/protocol-proxy-service;1"
    ].getService(Ci.nsIProtocolProxyService);
    // nsIProtocolProxyChannelFilter.applyFilter(channel, proxy,
    // callback): there is no service argument (the old 4-arg form
    // shifted everything and left callback undefined), and the
    // SOCKS5 type string for newProxyInfo* is "socks", not "socks5"
    // ("socks5" is rejected with NS_ERROR_INVALID_ARG).
    const makeSocksProxy = (host, port, username, password) =>
      proxyService.newProxyInfoWithAuth(
        "socks",
        host,
        port,
        username,
        password,
        "",
        "",
        Ci.nsIProxyInfo.TRANSPARENT_PROXY_RESOLVES_HOST,
        0,
        null
      );
    const filter = {
      QueryInterface: ChromeUtils.generateQI(["nsIProtocolProxyChannelFilter"]),
      applyFilter(channel, defaultProxyInfo, callback) {
        // Identify Tor channels first. If identification itself fails
        // we cannot prove this is a Tor channel, so keep the default
        // decision for ordinary browsing.
        let isTorChannel = false;
        let originAttributes = null;
        try {
          const containerId = getIntPref(PREF_CONTAINER_ID, 0);
          originAttributes = channel?.loadInfo?.originAttributes;
          isTorChannel =
            containerId > 0 && originAttributes?.userContextId === containerId;
        } catch (e) {
          console.error("TieFox Tor: channel identification failed", e);
        }
        if (!isTorChannel) {
          callback.onProxyFilterResult(defaultProxyInfo);
          return;
        }
        // From here the channel is Tor's: never fail open. SOCKS5 +
        // remote DNS to a validated loopback endpoint; on any error a
        // dead-end SOCKS port, and if even that cannot be built,
        // throw so the channel fails instead of going direct.
        // Tor container outside a private window (picked from the
        // container list in a normal window) would leave history;
        // fail closed instead of browsing there.
        if (originAttributes?.privateBrowsingId !== 1) {
          callback.onProxyFilterResult(makeSocksProxy("127.0.0.1", 9, "", ""));
          return;
        }
        try {
          // Per-site circuit isolation: Tor isolates streams by
          // SOCKS credentials (IsolateSOCKSAuth), so key them by
          // destination host.
          let host = "";
          try {
            host = channel.URI?.host || "";
          } catch {}
          // SOCKS auth fields are length-prefixed bytes (max
          // 255); a long host name must not overflow them. A
          // stable hash keeps per-site circuit isolation.
          let socksUser = "";
          if (host) {
            let h1 = 0x811c9dc5;
            let h2 = 0x01000193;
            for (let i = 0; i < host.length; i++) {
              h1 = Math.imul(h1 ^ host.charCodeAt(i), 0x01000193) >>> 0;
              h2 = Math.imul(h2 + host.charCodeAt(i), 0x85ebca6b) >>> 0;
            }
            socksUser =
              "tiefox-" + h1.toString(16) + "-" + h2.toString(16);
          }
          const proxyInfo = makeSocksProxy(
            socksHost(),
            socksPort(),
            socksUser,
            host ? "tiefox" : ""
          );
          callback.onProxyFilterResult(proxyInfo);
        } catch (e) {
          console.error("TieFox Tor: proxy filter error", e);
          callback.onProxyFilterResult(makeSocksProxy("127.0.0.1", 9, "", ""));
        }
      },
    };
    proxyService.registerChannelFilter(filter, 0);
    filterRegistered = true;
    return true;
  } catch (e) {
    console.error("TieFox Tor: failed to register proxy filter", e);
    return false;
  }
}

// ---------------------------------------------------------------------
// Bridge line validation (pure; also used by the settings UI)
// ---------------------------------------------------------------------

// Accepts only lines that are safe to write after "Bridge " in torrc:
// a known pluggable transport, or a vanilla IP:port + fingerprint.
// Anything else (extra torrc directives, quotes, control characters)
// is rejected so bridge input cannot inject torrc options.
function validateBridgeLines(text) {
  const valid = [];
  const invalid = [];
  const lines = String(text || "").split("\n");
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) {
      continue;
    }
    if (
      line.length > 1024 ||
      /[\r\x00-\x1f\x7f"'`\\]/.test(line) ||
      valid.length >= 32
    ) {
      invalid.push(line);
      continue;
    }
    const transport = line.split(/\s+/)[0];
    // Endpoint must be a real IP:port (port 1-65535, octets
    // 0-255), not just digit-shaped.
    let endpoint = line.split(/\s+/)[transport in BRIDGE_TRANSPORTS ? 1 : 0] || "";
    let endpointOk = false;
    let v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3}):(\d{1,5})$/.exec(endpoint);
    let v6 = /^\[[0-9A-Fa-f:]+\]:(\d{1,5})$/.exec(endpoint);
    if (v4) {
      endpointOk =
        v4.slice(1, 5).every(o => Number(o) <= 255) &&
        Number(v4[5]) >= 1 &&
        Number(v4[5]) <= 65535;
    } else if (v6) {
      endpointOk = Number(v6[1]) >= 1 && Number(v6[1]) <= 65535;
    }
    if (!endpointOk) {
      invalid.push(line);
      continue;
    }
    if (transport in BRIDGE_TRANSPORTS) {
      // e.g. obfs4 1.2.3.4:443 FINGERPRINT cert=... iat-mode=0
      //      snowflake 192.0.2.3:80 FINGERPRINT url=... fronts=...
      if (/^\S+\s+\S+:\d+\s+[0-9A-Fa-f]{40}(\s+\S+)*$/.test(line)) {
        valid.push(line);
      } else {
        invalid.push(line);
      }
    } else if (
      /^(\d{1,3}\.){3}\d{1,3}:\d+\s+[0-9A-Fa-f]{40}(\s+\S+)*$/.test(line) ||
      /^\[[0-9A-Fa-f:]+\]:\d+\s+[0-9A-Fa-f]{40}(\s+\S+)*$/.test(line)
    ) {
      valid.push(line);
    } else {
      invalid.push(line);
    }
  }
  return { valid, invalid };
}

// ---------------------------------------------------------------------
// Download + verify + extract the pinned Expert Bundle
// ---------------------------------------------------------------------

async function sha256Hex(bytes) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)]
    .map(b => b.toString(16).padStart(2, "0"))
    .join("");
}

// Minimal ustar reader. Only regular files and directories are
// extracted; links/devices are skipped, and any path that would
// escape the destination (absolute, drive-letter, "..") aborts the
// whole extraction. The archive is hash-pinned before this runs, so
// this is defense in depth, not the primary check.
function parseTarEntries(bytes) {
  const entries = [];
  const decoder = new TextDecoder();
  let offset = 0;
  let longName = null;
  let paxPath = null;
  const readString = (start, length) => {
    const slice = bytes.subarray(start, start + length);
    const end = slice.indexOf(0);
    return decoder.decode(end === -1 ? slice : slice.subarray(0, end));
  };
  while (offset + 512 <= bytes.length) {
    const header = bytes.subarray(offset, offset + 512);
    if (header.every(b => b === 0)) {
      break;
    }
    const name = readString(offset, 100);
    let size;
    if (header[124] & 0x80) {
      // Base-256 (binary) size field.
      size = 0;
      for (let i = 125; i < 136; i++) {
        size = size * 256 + header[i];
      }
    } else {
      const sizeText = readString(offset + 124, 12).trim();
      size = parseInt(sizeText, 8) || 0;
    }
    if (!Number.isSafeInteger(size) || size < 0 || offset + 512 + size > bytes.length) {
      throw new Error("Tor archive is truncated or corrupt");
    }
    const type = String.fromCharCode(header[156] || 48);
    const prefix = readString(offset + 345, 155);
    const dataStart = offset + 512;
    const data = bytes.subarray(dataStart, dataStart + size);
    if (type === "L") {
      longName = decoder.decode(data).replace(/\0.*$/s, "");
    } else if (type === "x") {
      const pax = decoder.decode(data);
      const match = pax.match(/\d+ path=([^\n]+)\n/);
      if (match) {
        paxPath = match[1];
      }
    } else {
      const path = paxPath || longName || (prefix ? `${prefix}/${name}` : name);
      entries.push({ path, type, data: new Uint8Array(data) });
      longName = null;
      paxPath = null;
    }
    offset = dataStart + Math.ceil(size / 512) * 512;
  }
  return entries;
}

async function extractTarGz(bytes, destDir) {
  let tarBytes = null;
  if (
    typeof DecompressionStream === "function" &&
    typeof Blob === "function" &&
    typeof Response === "function"
  ) {
    try {
      const stream = new Blob([bytes])
        .stream()
        .pipeThrough(new DecompressionStream("gzip"));
      tarBytes = new Uint8Array(await new Response(stream).arrayBuffer());
    } catch (e) {
      console.error("TieFox Tor: gzip decompression failed, trying tar", e);
    }
  }
  if (!tarBytes) {
    // Fallback: system tar (Windows 10+ ships tar.exe, macOS /usr/bin/tar).
    // The archive hash was already verified before extraction.
    const { Subprocess } = ChromeUtils.importESModule(
      "resource://gre/modules/Subprocess.sys.mjs"
    );
    const archivePath = PathUtils.join(torRootDir(), "download.tar.gz");
    await IOUtils.makeDirectory(torRootDir(), { createAncestors: true });
    await IOUtils.write(archivePath, new Uint8Array(bytes));
    await IOUtils.makeDirectory(destDir, { createAncestors: true });
    const tarCommand = await Subprocess.pathSearch("tar");
    const proc = await Subprocess.call({
      command: tarCommand,
      arguments: ["-xzf", archivePath, "-C", destDir],
      stderr: "stdout",
    });
    const { exitCode } = await proc.wait();
    await IOUtils.remove(archivePath, { ignoreAbsent: true });
    if (exitCode !== 0) {
      throw new Error(`tar extraction failed (exit ${exitCode})`);
    }
    return;
  }
  const entries = parseTarEntries(tarBytes);
  if (!entries.length) {
    throw new Error("Tor archive contained no files");
  }
  for (const entry of entries) {
    const clean = entry.path.replace(/^\.\//, "");
    if (
      !clean ||
      clean.startsWith("/") ||
      clean.startsWith("\\") ||
      /^[A-Za-z]:/.test(clean) ||
      // Backslash is a separator on Windows: "..\\evil" must
      // not escape the destination there.
      clean.split(/[\\/]/).includes("..")
    ) {
      throw new Error(`Refusing unsafe path in Tor archive: ${entry.path}`);
    }
    if (entry.type !== "0" && entry.type !== "\0" && entry.type !== "5") {
      continue; // skip links/devices/etc.
    }
    const parts = clean.split(/[\\/]/).filter(p => p && p !== ".");
    if (!parts.length) {
      continue;
    }
    const dest = PathUtils.join(destDir, ...parts);
    if (entry.type === "5") {
      await IOUtils.makeDirectory(dest, { createAncestors: true });
    } else {
      await IOUtils.makeDirectory(PathUtils.parent(dest), {
        createAncestors: true,
      });
      await IOUtils.write(dest, entry.data);
    }
  }
}

let downloadInFlight = null;

// Download the pinned bundle. Callers must have explicit user consent
// first; this function also refuses to run without the consent prefs.
async function downloadTor({ force = false } = {}) {
  if (!isConsentedAndEnabled()) {
    return { ok: false, reason: "consent-required" };
  }
  if (downloadInFlight) {
    return downloadInFlight;
  }
  downloadInFlight = (async () => {
    const key = platformKey();
    const pinned = key && PINNED_TOR.files[key];
    if (!pinned) {
      return {
        ok: false,
        reason: "platform-unsupported",
        message:
          "このOSではTorの自動取得に対応していません（Windows / Macのみ）。外部Torモードを使ってください。",
      };
    }
    if (!force && (await findTorBinary())) {
      return { ok: true, alreadyInstalled: true, version: PINNED_TOR.version };
    }
    const url = PINNED_TOR.baseUrl + pinned.file;
    let response;
    try {
      response = await fetch(url, {
        cache: "no-store",
        credentials: "omit",
        redirect: "follow",
      });
    } catch (e) {
      return { ok: false, reason: "download-failed", message: String(e) };
    }
    // Only the official Tor Project distribution host may serve this.
    let finalHost = "";
    try {
      finalHost = new URL(response.url).hostname;
    } catch {}
    if (
      !response.ok ||
      !["dist.torproject.org", "archive.torproject.org"].includes(finalHost)
    ) {
      return {
        ok: false,
        reason: "download-failed",
        message: `Torの取得に失敗しました (HTTP ${response.status}, ${finalHost || "unknown host"})`,
      };
    }
    const bytes = await response.arrayBuffer();
    const actual = await sha256Hex(bytes);
    if (actual !== pinned.sha256) {
      // Never extract or run an unverified binary.
      return {
        ok: false,
        reason: "hash-mismatch",
        message:
          "ダウンロードしたTorのSHA-256が固定値と一致しなかったため、展開も実行もしていません。",
      };
    }
    const destDir = torBinDir();
    const stagingDir = destDir + ".staging";
    try {
      await IOUtils.remove(stagingDir, { recursive: true, ignoreAbsent: true });
      await IOUtils.makeDirectory(stagingDir, { createAncestors: true });
      await extractTarGz(bytes, stagingDir);
      // Save the PGP signature next to the install for manual checks.
      try {
        const sig = await fetch(url + ".asc", {
          cache: "no-store",
          credentials: "omit",
        });
        if (sig.ok) {
          await IOUtils.write(
            PathUtils.join(stagingDir, pinned.file + ".asc"),
            new Uint8Array(await sig.arrayBuffer())
          );
        }
      } catch {}
      const stagedBinary = await findFileRecursive(stagingDir, [
        "tor.exe",
        "tor",
      ]);
      if (!stagedBinary) {
        throw new Error("Tor binary not found in the downloaded bundle");
      }
      await stopTorInternal();
      await IOUtils.remove(destDir, { recursive: true, ignoreAbsent: true });
      await IOUtils.makeDirectory(PathUtils.parent(destDir), {
        createAncestors: true,
      });
      await IOUtils.move(stagingDir, destDir);
    } catch (e) {
      await IOUtils.remove(stagingDir, {
        recursive: true,
        ignoreAbsent: true,
      }).catch(() => {});
      return { ok: false, reason: "extract-failed", message: String(e) };
    }
    // Executable bits (tar modes are not applied by the JS extractor).
    for (const name of ["tor", "lyrebird", "snowflake-client", "conjure-client"]) {
      const path = await findFileRecursive(destDir, [name]);
      if (path) {
        try {
          await IOUtils.setPermissions(path, 0o755);
        } catch {}
      }
    }
    Services.prefs.setStringPref(PREF_INSTALLED_VERSION, PINNED_TOR.version);
    notifyState();
    return { ok: true, version: PINNED_TOR.version };
  })();
  try {
    return await downloadInFlight;
  } finally {
    downloadInFlight = null;
  }
}

async function removeTorBinary() {
  await stopTorInternal();
  await IOUtils.remove(torBinDir(), { recursive: true, ignoreAbsent: true });
  try {
    Services.prefs.clearUserPref(PREF_INSTALLED_VERSION);
  } catch {}
  notifyState();
  return { ok: true };
}

// ---------------------------------------------------------------------
// Tor control port client (cookie auth, loopback only)
// ---------------------------------------------------------------------

class ControlConnection {
  constructor() {
    this.transport = null;
    this.input = null;
    this.output = null;
    this.buffer = "";
    this.pending = null; // {resolve, reject, lines, timer}
    this.chain = Promise.resolve();
    this.closed = false;
  }

  async connect() {
    const socketService = Cc[
      "@mozilla.org/network/socket-transport-service;1"
    ].getService(Ci.nsISocketTransportService);
    this.transport = socketService.createTransport(
      [],
      "127.0.0.1",
      controlPort(),
      null,
      null
    );
    this.output = this.transport.openOutputStream(0, 0, 0);
    const rawInput = this.transport.openInputStream(0, 0, 0);
    this.input = rawInput.QueryInterface(Ci.nsIAsyncInputStream);
    const scriptable = Cc[
      "@mozilla.org/scriptableinputstream;1"
    ].createInstance(Ci.nsIScriptableInputStream);
    scriptable.init(rawInput);
    this.scriptable = scriptable;
    const self = this;
    const callback = {
      QueryInterface: ChromeUtils.generateQI(["nsIInputStreamCallback"]),
      onInputStreamReady(stream) {
        try {
          const available = stream.available();
          if (available > 0) {
            self.buffer += self.scriptable.read(available);
            if (self.buffer.length > 1024 * 1024) {
              self.fail(new Error("Tor control reply too large"));
              self.close();
              return;
            }
            self.pump();
          }
        } catch (e) {
          self.fail(e);
          return;
        }
        if (!self.closed) {
          try {
            self.input.asyncWait(callback, 0, 0, Services.tm.mainThread);
          } catch {}
        }
      },
    };
    this.input.asyncWait(callback, 0, 0, Services.tm.mainThread);
    // Cookie authentication: the cookie file is only readable by this
    // user, and the control port only listens on loopback.
    let cookieHex = "";
    try {
      const cookieBytes = await IOUtils.read(cookiePath());
      cookieHex = [...cookieBytes]
        .map(b => b.toString(16).padStart(2, "0"))
        .join("");
    } catch {
      throw new Error("Tor control cookie not readable yet");
    }
    const reply = await this.command(`AUTHENTICATE ${cookieHex}`);
    if (!reply.ok) {
      throw new Error("Tor control authentication failed");
    }
  }

  pump() {
    if (!this.pending) {
      return;
    }
    let index;
    while ((index = this.buffer.indexOf("\n")) !== -1) {
      const line = this.buffer.slice(0, index).replace(/\r$/, "");
      this.buffer = this.buffer.slice(index + 1);
      const pending = this.pending;
      if (pending.multiline) {
        if (line === ".") {
          pending.multiline = false;
        } else {
          pending.lines.push(line);
        }
        continue;
      }
      const match = line.match(/^(\d{3})([ +-])(.*)$/);
      if (!match) {
        pending.lines.push(line);
        continue;
      }
      const [, code, sep, rest] = match;
      if (sep === "+") {
        pending.lines.push(rest);
        pending.multiline = true;
      } else if (sep === "-") {
        pending.lines.push(rest);
      } else {
        pending.lines.push(rest);
        this.pending = null;
        clearTimeout(pending.timer);
        pending.resolve({
          ok: code.startsWith("2"),
          code,
          lines: pending.lines,
          text: pending.lines.join("\n"),
        });
        return;
      }
    }
  }

  fail(error) {
    this.closed = true;
    if (this.pending) {
      clearTimeout(this.pending.timer);
      this.pending.reject(error);
      this.pending = null;
    }
  }

  command(text, timeoutMs = 30000) {
    const run = () =>
      new Promise((resolve, reject) => {
        if (this.closed) {
          reject(new Error("Tor control connection is closed"));
          return;
        }
        const timer = setTimeout(() => {
          if (this.pending?.timer === timer) {
            this.pending = null;
          }
          // A late reply must never be consumed as the next
          // command's answer: the connection is desynced, drop it.
          this.close();
          reject(new Error(`Tor control command timed out: ${text}`));
        }, timeoutMs);
        this.pending = { resolve, reject, lines: [], timer, multiline: false };
        try {
          const data = text + "\r\n";
          let written = 0;
          while (written < data.length) {
            written += this.output.write(data.slice(written), data.length - written);
          }
        } catch (e) {
          clearTimeout(timer);
          this.pending = null;
          this.close();
          reject(e);
        }
      });
    const result = this.chain.then(run, run);
    this.chain = result.catch(() => {});
    return result;
  }

  close() {
    this.closed = true;
    try {
      this.input?.close();
    } catch {}
    try {
      this.output?.close();
    } catch {}
    try {
      this.transport?.close(Cr.NS_OK);
    } catch {}
  }
}

let control = null;

async function getControl() {
  if (control && !control.closed) {
    return control;
  }
  const conn = new ControlConnection();
  await conn.connect();
  control = conn;
  return control;
}

function dropControl() {
  try {
    control?.close();
  } catch {}
  control = null;
}

// Parse GETINFO circuit-status output (pure; unit-testable).
function parseCircuitStatus(text) {
  const circuits = [];
  for (const rawLine of String(text || "").split("\n")) {
    const line = rawLine.trim();
    if (!line || line === "OK" || line.startsWith("circuit-status=")) {
      continue;
    }
    const match = line.match(/^(\d+)\s+(\S+)(?:\s+(\S+))?(?:\s+(.*))?$/);
    if (!match) {
      continue;
    }
    const [, id, status, pathPart, rest] = match;
    const hops = [];
    if (pathPart && pathPart.includes("$")) {
      for (const hop of pathPart.split(",")) {
        const hopMatch = hop.match(/^\$([0-9A-Fa-f]+)(?:~(.+))?$/);
        if (hopMatch) {
          hops.push({
            fingerprint: hopMatch[1],
            name: hopMatch[2] || hopMatch[1].slice(0, 8),
          });
        }
      }
    }
    const purpose = (rest || "").match(/PURPOSE=(\S+)/)?.[1] || "";
    circuits.push({ id, status, hops, purpose });
  }
  return circuits;
}

// ---------------------------------------------------------------------
// Managed Tor process
// ---------------------------------------------------------------------

let torProcess = null;
let torState = "stopped"; // stopped | starting | running | stopping | error
let torBootstrap = 0;
let torLastError = "";
let torLogTail = [];
let startInFlight = null;

function notifyState() {
  try {
    Services.obs.notifyObservers(null, STATE_TOPIC, torState);
  } catch {}
  for (const win of torWindows()) {
    updateBadge(win);
  }
}

function torWindows() {
  const result = [];
  try {
    const windows = Services.wm.getEnumerator("navigator:browser");
    while (windows.hasMoreElements()) {
      const win = windows.getNext();
      if (win.__tiefoxTorWindow && !win.closed) {
        result.push(win);
      }
    }
  } catch {}
  return result;
}

function torrcQuote(path) {
  // Forward slashes work on Windows too and avoid backslash escaping.
  return `"${String(path).replace(/\\/g, "/").replace(/"/g, "")}"`;
}

async function buildTorrc() {
  const lines = [
    "# Generated by TieFox. Do not edit; use about:tiefox-settings.",
    `SocksPort 127.0.0.1:${socksPort()}`,
    `ControlPort 127.0.0.1:${controlPort()}`,
    "CookieAuthentication 1",
    `DataDirectory ${torrcQuote(torDataDir())}`,
    "ClientOnly 1",
    "SafeLogging 1",
    // Die with the browser even on crash: no orphan Tor process.
    `__OwningControllerProcess ${Services.appinfo.processID}`,
    "Log notice stdout",
  ];
  const geoip = await findFileRecursive(torBinDir(), ["geoip"]);
  const geoip6 = await findFileRecursive(torBinDir(), ["geoip6"]);
  if (geoip) {
    lines.push(`GeoIPFile ${torrcQuote(geoip)}`);
  }
  if (geoip6) {
    lines.push(`GeoIPv6File ${torrcQuote(geoip6)}`);
  }
  if (getBoolPref(PREF_BRIDGE_ENABLED, false)) {
    const { valid, invalid } = validateBridgeLines(
      getStringPref(PREF_BRIDGE_LINES, "")
    );
    if (invalid.length) {
      throw new Error(
        `ブリッジ行として読めない行があります: ${invalid.join(" / ")}`
      );
    }
    if (!valid.length) {
      throw new Error("ブリッジが有効ですが、ブリッジ行が空です。");
    }
    const transportsUsed = new Set(
      valid
        .map(line => BRIDGE_TRANSPORTS[line.split(/\s+/)[0]])
        .filter(Boolean)
    );
    for (const transportName of transportsUsed) {
      const binary = await findTransportBinary(transportName);
      if (!binary) {
        throw new Error(
          `ブリッジ用プログラム ${transportName} がTor一式の中に見つかりません。`
        );
      }
      const pluginNames = Object.keys(BRIDGE_TRANSPORTS).filter(
        name => BRIDGE_TRANSPORTS[name] === transportName
      );
      for (const pluginName of pluginNames) {
        lines.push(
          `ClientTransportPlugin ${pluginName} exec ${torrcQuote(binary)}`
        );
      }
    }
    lines.push("UseBridges 1");
    for (const line of valid) {
      lines.push(`Bridge ${line}`);
    }
  }
  return lines.join("\n") + "\n";
}

async function waitForBootstrap(timeoutMs = 180000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    if (!torProcess) {
      throw new Error(
        torLastError || "Torプロセスが起動中に終了しました。"
      );
    }
    try {
      const conn = await getControl();
      const reply = await conn.command("GETINFO status/bootstrap-phase");
      const progress = reply.text.match(/PROGRESS=(\d+)/);
      if (progress) {
        torBootstrap = parseInt(progress[1], 10);
        notifyState();
        if (torBootstrap >= 100) {
          return;
        }
      }
    } catch (e) {
      lastError = e;
      dropControl();
    }
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  throw new Error(
    `Torの接続確立がタイムアウトしました (bootstrap ${torBootstrap}%)` +
      (lastError ? `: ${lastError.message || lastError}` : "")
  );
}

async function startTorInternal() {
  if (torMode() === "external") {
    // Nothing to manage; the SOCKS endpoint is the user's own Tor.
    // Probe it so the user gets a clear error instead of dead pages.
    const reachable = await tcpProbe(socksHost(), socksPort(), 3000);
    if (!reachable) {
      torState = "error";
      torLastError = `外部Tor (${socksHost()}:${socksPort()}) に接続できません。Torが起動しているか確認してください。`;
      notifyState();
      return { ok: false, reason: "external-unreachable", message: torLastError };
    }
    torState = "running";
    torBootstrap = 100;
    torLastError = "";
    notifyState();
    return { ok: true, external: true };
  }
  if (torProcess && torState === "running") {
    return { ok: true, alreadyRunning: true };
  }
  if (startInFlight) {
    return startInFlight;
  }
  startInFlight = (async () => {
    const binary = await findTorBinary();
    if (!binary) {
      torState = "stopped";
      return { ok: false, reason: "binary-missing" };
    }
    torState = "starting";
    torBootstrap = 0;
    torLastError = "";
    torLogTail = [];
    notifyState();
    try {
      await IOUtils.makeDirectory(torDataDir(), { createAncestors: true });
      await IOUtils.makeDirectory(torRootDir(), { createAncestors: true });
      const torrc = await buildTorrc();
      await IOUtils.writeUTF8(torrcPath(), torrc);
      // A stale cookie from a previous run must not be reused.
      await IOUtils.remove(cookiePath(), { ignoreAbsent: true });
      dropControl();
      const { Subprocess } = ChromeUtils.importESModule(
        "resource://gre/modules/Subprocess.sys.mjs"
      );
      const proc = await Subprocess.call({
        command: binary,
        arguments: ["-f", torrcPath()],
        stderr: "stdout",
      });
      torProcess = proc;
      // Drain output into a small tail buffer for error reporting.
      (async () => {
        try {
          let chunk;
          // readString() resolves to "" at EOF.
          while ((chunk = await proc.stdout.readString())) {
            for (const line of chunk.split("\n")) {
              if (line.trim()) {
                torLogTail.push(line.trim());
                if (torLogTail.length > 50) {
                  torLogTail.shift();
                }
              }
            }
          }
        } catch {}
      })();
      proc.wait().then(({ exitCode }) => {
        if (torProcess === proc) {
          torProcess = null;
          dropControl();
          if (torState !== "stopping") {
            torState = "error";
            torLastError =
              `Torプロセスが終了しました (exit ${exitCode})。` +
              (torLogTail.length ? ` 最後のログ: ${torLogTail.at(-1)}` : "");
          } else {
            torState = "stopped";
          }
          torBootstrap = 0;
          notifyState();
        }
      });
      await waitForBootstrap();
      torState = "running";
      notifyState();
      return { ok: true };
    } catch (e) {
      torLastError = String(e?.message || e);
      torState = "error";
      notifyState();
      await stopTorInternal();
      torState = "error";
      notifyState();
      return { ok: false, reason: "start-failed", message: torLastError };
    }
  })();
  try {
    return await startInFlight;
  } finally {
    startInFlight = null;
  }
}

async function stopTorInternal() {
  if (torMode() === "external") {
    dropControl();
    if (torState === "running") {
      torState = "stopped";
      torBootstrap = 0;
      notifyState();
    }
    return { ok: true, external: true };
  }
  const proc = torProcess;
  if (!proc) {
    torState = torState === "error" ? "error" : "stopped";
    return { ok: true, alreadyStopped: true };
  }
  torState = "stopping";
  notifyState();
  try {
    const conn = await getControl();
    await conn.command("SIGNAL SHUTDOWN", 5000);
  } catch {}
  dropControl();
  const exited = await Promise.race([
    proc.wait().then(() => true),
    new Promise(resolve => setTimeout(() => resolve(false), 5000)),
  ]);
  if (!exited) {
    try {
      proc.kill();
    } catch {}
    await proc.wait().catch(() => {});
  }
  if (torProcess === proc) {
    torProcess = null;
  }
  torState = "stopped";
  torBootstrap = 0;
  notifyState();
  return { ok: true };
}

function tcpProbe(host, port, timeoutMs) {
  return new Promise(resolve => {
    let done = false;
    const finish = value => {
      if (!done) {
        done = true;
        resolve(value);
      }
    };
    try {
      const socketService = Cc[
        "@mozilla.org/network/socket-transport-service;1"
      ].getService(Ci.nsISocketTransportService);
      const transport = socketService.createTransport(
        [],
        host === "localhost" ? "127.0.0.1" : host,
        port,
        null,
        null
      );
      transport.setEventSink(
        {
          QueryInterface: ChromeUtils.generateQI(["nsITransportEventSink"]),
          onTransportStatus(_transport, status) {
            if (status === Ci.nsISocketTransport.STATUS_CONNECTED_TO) {
              try {
                transport.close(Cr.NS_OK);
              } catch {}
              finish(true);
            }
          },
        },
        Services.tm.mainThread
      );
      const input = transport.openInputStream(0, 0, 0);
      input.QueryInterface(Ci.nsIAsyncInputStream).asyncWait(
        {
          QueryInterface: ChromeUtils.generateQI(["nsIInputStreamCallback"]),
          onInputStreamReady(stream) {
            try {
              // Available data or a clean close both mean something
              // accepted the connection; an error means refused.
              stream.available();
              finish(true);
            } catch {
              finish(false);
            }
            try {
              transport.close(Cr.NS_OK);
            } catch {}
          },
        },
        0,
        0,
        Services.tm.mainThread
      );
      setTimeout(() => {
        try {
          transport.close(Cr.NS_OK);
        } catch {}
        finish(false);
      }, timeoutMs);
    } catch {
      finish(false);
    }
  });
}

// ---------------------------------------------------------------------
// Tor window UI: badge/indicator, tab guard
// ---------------------------------------------------------------------

function badgeLabel() {
  switch (torState) {
    case "running":
      return "Tor 接続中";
    case "starting":
      return `Tor 起動中 ${torBootstrap}%`;
    case "error":
      return "Tor エラー";
    default:
      return "Tor 停止中";
  }
}

function updateBadge(win) {
  try {
    const badge = win.document.getElementById("tiefox-tor-badge");
    if (badge) {
      badge.setAttribute("label", badgeLabel());
      badge.setAttribute(
        "tooltiptext",
        "Torウィンドウ（Tor Browserと同等の匿名性ではありません）。クリックで回路表示／新規回路"
      );
    }
  } catch {}
}

function attachWindowUI(win, containerId) {
  const doc = win.document;
  // Purple Tor badge in the nav bar (Brave shows a Tor indicator too).
  try {
    if (!doc.getElementById("tiefox-tor-badge")) {
      const badge = doc.createXULElement("toolbarbutton");
      badge.id = "tiefox-tor-badge";
      badge.setAttribute("class", "toolbarbutton-1 chromeclass-toolbar-additional");
      badge.setAttribute(
        "style",
        "background:#7d4698;color:#fff;border-radius:6px;padding:2px 10px;margin:0 4px;font-weight:700;"
      );
      badge.addEventListener("command", () => {
        showCircuitDialog(win);
      });
      const navBar = doc.getElementById("nav-bar");
      const urlbar = doc.getElementById("urlbar-container");
      if (navBar && urlbar) {
        navBar.insertBefore(badge, urlbar);
      } else if (navBar) {
        navBar.appendChild(badge);
      }
    }
    updateBadge(win);
  } catch (e) {
    console.error("TieFox Tor: failed to attach badge", e);
  }

  // Force every new tab in this window into the Tor container. Without
  // this, Ctrl+T would open a plain private tab whose traffic goes
  // direct -- the exact leak this feature must not have.
  try {
    const gBrowser = win.gBrowser;
    if (gBrowser && !gBrowser.__tiefoxTorWrapped) {
      gBrowser.__tiefoxTorWrapped = true;
      for (const method of ["addTab", "addWebTab", "addTrustedTab"]) {
        const original = gBrowser[method]?.bind(gBrowser);
        if (!original) {
          continue;
        }
        gBrowser[method] = (url, options = {}) => {
          if (
            options.userContextId === undefined ||
            options.userContextId === null
          ) {
            options = { ...options, userContextId: containerId };
          }
          return original(url, options);
        };
      }
      // Backstop: any tab that still lands outside the Tor container
      // (e.g. dragged in, or opened by a path that bypasses addTab)
      // is closed and, for web URLs, reopened inside the container.
      win.addEventListener("TabOpen", event => {
        try {
          const tab = event.target;
          // Prefer the tab attribute: at TabOpen the content
          // principal may not carry the container yet, and trusting
          // it closed legitimate Tor tabs (guard race).
          const attrId = Number(tab?.getAttribute?.("usercontextid") || 0);
          const appliedId =
            attrId ||
            tab?.linkedBrowser?.contentPrincipal?.originAttributes
              ?.userContextId ||
            0;
          if (appliedId === containerId) {
            return;
          }
          const uri = tab?.linkedBrowser?.currentURI?.spec || "";
          console.error(
            "TieFox Tor: closing non-container tab in Tor window (fail-closed)",
            uri
          );
          win.gBrowser.removeTab(tab);
          if (/^https?:\/\//.test(uri)) {
            win.gBrowser.addTab(uri, {
              userContextId: containerId,
              triggeringPrincipal:
                Services.scriptSecurityManager.getSystemPrincipal(),
            });
          }
        } catch (e) {
          console.error("TieFox Tor: TabOpen guard failed", e);
        }
      });
    }
  } catch (e) {
    console.error("TieFox Tor: failed to wrap tab creation", e);
  }
}

async function showCircuitDialog(win) {
  let text;
  try {
    const circuits = await TieFoxTor.getCircuits();
    if (!circuits.length) {
      text = "回路情報がまだありません。";
    } else {
      text = circuits
        .map(circuit => {
          const path = circuit.hops.map(hop => hop.name).join(" → ");
          return `#${circuit.id} ${circuit.status}${circuit.purpose ? ` (${circuit.purpose})` : ""}${path ? `\n  ${path}` : ""}`;
        })
        .join("\n");
    }
  } catch (e) {
    text = `回路情報を取得できませんでした: ${e?.message || e}`;
  }
  const makeNew = Services.prompt.confirm(
    win,
    "Tor回路",
    `${text}\n\n「OK」で新規回路（新しい接続先）に切り替えます。既存の接続はすぐには切れません。`
  );
  if (makeNew) {
    const result = await TieFoxTor.newCircuit();
    Services.prompt.alert(
      win,
      "Tor回路",
      result.ok
        ? "新規回路を要求しました。次に開く接続から新しい回路が使われます。"
        : `新規回路に失敗しました: ${result.message || result.reason}`
    );
  }
}

// ---------------------------------------------------------------------
// Onion-Location (opt-in, Tor container only)
// ---------------------------------------------------------------------

const onionLocationPrompted = new Set();
let onionObserverRegistered = false;

function registerOnionLocationObserver() {
  if (onionObserverRegistered) {
    return;
  }
  onionObserverRegistered = true;
  const observer = {
    QueryInterface: ChromeUtils.generateQI(["nsIObserver"]),
    observe(subject) {
      try {
        if (!isConsentedAndEnabled() || !getBoolPref(PREF_ONION_LOCATION, false)) {
          return;
        }
        const channel = subject.QueryInterface(Ci.nsIHttpChannel);
        // Top-level documents only: a subresource/iframe response
        // header must not prompt or navigate the tab.
        if (
          channel.loadInfo?.externalContentPolicyType !==
            Ci.nsIContentPolicy.TYPE_DOCUMENT ||
          !channel.loadInfo?.browsingContext?.isTop
        ) {
          return;
        }
        const containerId = getIntPref(PREF_CONTAINER_ID, 0);
        const oa = channel.loadInfo?.originAttributes;
        if (
          !containerId ||
          oa?.userContextId !== containerId ||
          oa?.privateBrowsingId !== 1
        ) {
          return; // Only inside the Tor window, never in normal browsing.
        }
        let onionUrl;
        try {
          onionUrl = channel.getResponseHeader("Onion-Location");
        } catch {
          return;
        }
        const uri = Services.io.newURI(onionUrl);
        if (
          !/^https?$/.test(uri.scheme) ||
          !uri.host.endsWith(".onion") ||
          uri.userPass ||
          channel.URI.host.endsWith(".onion") ||
          onionLocationPrompted.has(uri.host)
        ) {
          return;
        }
        if (onionLocationPrompted.size >= 256) {
          onionLocationPrompted.clear();
        }
        onionLocationPrompted.add(uri.host);
        const browser = channel.loadInfo?.browsingContext?.embedderElement;
        const win = browser?.ownerGlobal;
        if (!browser || !win) {
          return;
        }
        const sourceSpec = channel.URI.spec;
        const go = Services.prompt.confirm(
          win,
          "Onion版のサイトがあります",
          `このサイトにはTor用のアドレスがあります:\n${uri.spec}\n\nOnion版を開きますか？`
        );
        if (go && browser.currentURI?.spec === sourceSpec) {
          browser.loadURI(uri, {
            triggeringPrincipal:
              Services.scriptSecurityManager.getSystemPrincipal(),
          });
        }
      } catch (e) {
        console.error("TieFox Tor: Onion-Location handling failed", e);
      }
    },
  };
  Services.obs.addObserver(observer, "http-on-examine-response");
}


// ---------------------------------------------------------------------
// Tor tab detach / new-window adoption (BUGCHECK15 route 14)
//
// Dragging a Tor tab out to a new window, or opening a link in a new
// window, creates a private window carrying the Tor container that
// was never marked __tiefoxTorWindow: it had no badge, no tab guard,
// and -- worst -- closing the original Tor window stopped the Tor
// client and restored the leak-reduction prefs while the detached
// tab was still browsing. Such windows are now adopted as Tor
// windows (flag + guard + restrictions + Tor kept/restarted), and a
// Tor-container tab found in a NON-private window (e.g. session
// restore) is closed instead of browsing there; the proxy filter
// already dead-ends its traffic, this removes the tab itself.
// ---------------------------------------------------------------------

function windowHasTorTab(win, containerId) {
  try {
    return (win.gBrowser?.tabs || []).some(
      tab =>
        Number(tab?.getAttribute?.("usercontextid") || 0) === containerId ||
        tab?.linkedBrowser?.contentPrincipal?.originAttributes
          ?.userContextId === containerId
    );
  } catch {
    return false;
  }
}

function isPrivateWindow(win) {
  try {
    const { PrivateBrowsingUtils } = ChromeUtils.importESModule(
      "resource://gre/modules/PrivateBrowsingUtils.sys.mjs"
    );
    return PrivateBrowsingUtils.isWindowPrivate(win);
  } catch {
    return win.document?.documentElement?.hasAttribute(
      "privatebrowsingmode"
    );
  }
}

function markTorWindow(win) {
  if (win.__tiefoxTorWindow) {
    return;
  }
  win.__tiefoxTorWindow = true;
  win.addEventListener(
    "unload",
    () => {
      // A detached Tor tab may live in an unmarked window; adopt it
      // instead of stopping Tor under it.
      adoptDetachedTorWindows(win);
      const anyLeft = torWindows().some(w => w !== win);
      if (!anyLeft) {
        restoreRestrictions();
        restoreTorSearchEngine().catch(() => {});
        // Brave stops its Tor client with the Tor window; do the same.
        stopTorInternal().catch(() => {});
      }
    },
    { once: true }
  );
}

function adoptDetachedTorWindows(exceptWin = null) {
  const containerId = getIntPref(PREF_CONTAINER_ID, 0);
  if (!containerId) {
    return;
  }
  try {
    const windows = Services.wm.getEnumerator("navigator:browser");
    while (windows.hasMoreElements()) {
      const win = windows.getNext();
      if (win !== exceptWin && !win.closed && !win.__tiefoxTorWindow) {
        maybeAdoptTorWindow(win);
      }
    }
  } catch (e) {
    console.error("TieFox Tor: detach adoption scan failed", e);
  }
}

function isTorTab(tab, containerId) {
  return (
    Number(tab?.getAttribute?.("usercontextid") || 0) === containerId ||
    tab?.linkedBrowser?.contentPrincipal?.originAttributes
      ?.userContextId === containerId
  );
}

// Close the Tor tabs; close the window itself only when nothing
// else lives in it. Adoption failure used to close the whole
// window, taking unrelated private tabs with it.
function closeTorTabsOrWindow(win, containerId) {
  const tabs = [...(win.gBrowser?.tabs || [])];
  const torTabs = tabs.filter(tab => isTorTab(tab, containerId));
  if (torTabs.length && torTabs.length < tabs.length) {
    for (const tab of torTabs) {
      win.gBrowser.removeTab(tab);
    }
  } else {
    win.close();
  }
}

function maybeAdoptTorWindow(win) {
  const containerId = getIntPref(PREF_CONTAINER_ID, 0);
  if (!containerId || !win || win.closed || win.__tiefoxTorWindow) {
    return false;
  }
  if (!windowHasTorTab(win, containerId)) {
    return false;
  }
  // Mixed window: a Tor tab dragged into an existing private
  // window that already holds ordinary tabs. Adopting it would
  // rebrand the window as Tor while those tabs keep browsing
  // direct. Refuse: close the Tor tab(s), leave the rest alone.
  // Blank/new-tab placeholders (a fresh detached window's initial
  // tab) do not count as ordinary tabs and are removed below.
  const BLANK_URIS = new Set([
    "about:blank",
    "about:newtab",
    "about:home",
    "about:privatebrowsing",
  ]);
  const otherTabs = [...(win.gBrowser?.tabs || [])].filter(
    tab => !isTorTab(tab, containerId)
  );
  const ordinaryTabs = otherTabs.filter(
    tab => !BLANK_URIS.has(tab?.linkedBrowser?.currentURI?.spec || "")
  );
  if (ordinaryTabs.length) {
    try {
      for (const tab of [...win.gBrowser.tabs]) {
        if (isTorTab(tab, containerId)) {
          win.gBrowser.removeTab(tab);
        }
      }
      Services.prompt.alert(
        win,
        "Torタブ",
        "Torタブは通常のタブがあるウィンドウへは移動できないため、" +
          "安全のため閉じました。Torウィンドウから開き直してください。"
      );
    } catch (e) {
      console.error("TieFox Tor: closing mixed-window Tor tab failed", e);
    }
    return false;
  }
  if (!isPrivateWindow(win)) {
    // Tor container outside a private window: history would be kept
    // and the proxy filter dead-ends the traffic. Close those tabs
    // visibly instead of leaving a broken, misleading tab behind.
    try {
      for (const tab of [...win.gBrowser.tabs]) {
        if (isTorTab(tab, containerId)) {
          win.gBrowser.removeTab(tab);
        }
      }
      Services.prompt.alert(
        win,
        "Torタブ",
        "Tor専用コンテナのタブはプライベートウィンドウ以外では" +
          "開けないため、安全のため閉じました。" +
          "Torウィンドウから開き直してください。"
      );
    } catch (e) {
      console.error("TieFox Tor: closing non-private Tor tab failed", e);
    }
    return false;
  }
  if (!isConsentedAndEnabled() || !registerProxyFilter()) {
    // No consent or no fail-closed filter: never leave a browsable
    // Tor-container window behind.
    try {
      closeTorTabsOrWindow(win, containerId);
      Services.prompt.alert(
        null,
        "Torタブ",
        "Torが有効でないため、Torタブのウィンドウを安全のため閉じました。"
      );
    } catch {}
    return false;
  }
  // Drop blank placeholder tabs so no direct-browsing tab remains
  // in the adopted Tor window.
  try {
    for (const tab of otherTabs) {
      win.gBrowser.removeTab(tab);
    }
  } catch {}
  markTorWindow(win);
  applyRestrictions();
  attachWindowUI(win, containerId);
  // The original window may already have stopped the client (detach
  // race); restart it. Until it is up, the proxy filter sends Tor
  // channels to the loopback SOCKS port, where they fail closed
  // rather than going direct.
  if (torState !== "running" && torState !== "starting") {
    startTorInternal()
      .then(result => {
        if (!result.ok) {
          try {
            closeTorTabsOrWindow(win, containerId);
          } catch {}
          Services.prompt.alert(
            null,
            "Torタブ",
            "Torを再起動できなかったため、Torタブのウィンドウを" +
              "安全のため閉じました。"
          );
        }
      })
      .catch(e =>
        console.error("TieFox Tor: adoption restart failed", e)
      );
  }
  applyTorSearchEngine().catch(e =>
    console.error("TieFox Tor: adoption search engine failed", e)
  );
  updateBadge(win);
  return true;
}

// ---------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------

let initialized = false;

export const TieFoxTor = {
  init() {
    if (initialized) {
      return;
    }
    // Always register the fail-closed filter: if a Tor container tab
    // exists for any reason (session restore, detach), its traffic
    // must never go direct. Registration failure throws so TieFoxInit
    // records and surfaces it with a retry, instead of the old
    // fail-open silence where restored Tor tabs connected directly.
    if (!registerProxyFilter()) {
      throw new Error("Tor proxy filter registration failed");
    }
    registerOnionLocationObserver();
    // Crash recovery: restrictions were applied but no Tor window can
    // exist yet at startup, so restore the saved pref values.
    if (getStringPref(PREF_SAVED_RESTRICTIONS, "")) {
      restoreRestrictions();
    }
    if (getStringPref(PREF_SAVED_PRIVATE_SEARCH, "")) {
      // Crash while a Tor window was open: put the private default
      // search engine back.
      restoreTorSearchEngine().catch(e =>
        console.error("TieFox Tor: search engine restore failed", e)
      );
    }
    Services.obs.addObserver(
      {
        QueryInterface: ChromeUtils.generateQI(["nsIObserver"]),
        observe() {
          // Best-effort: do not leave a Tor child process behind.
          try {
            torProcess?.kill();
          } catch {}
          dropControl();
        },
      },
      "quit-application"
    );
    // Only now claim initialization: a failure above leaves init()
    // callable again for the TieFoxInit retry prompt.
    initialized = true;
  },

  // Per-window wiring: menu/shortcut command + Tor badge state.
  initWindow(win) {
    if (!win || win.closed) {
      return;
    }
    if (!win.__tiefoxTorWired) {
      win.__tiefoxTorWired = true;
      try {
        const command = win.document.getElementById("Tools:TieFoxTor");
        command?.addEventListener("command", () => {
          TieFoxTor.openTorWindow(win).catch(e =>
            console.error("TieFox Tor: open failed", e)
          );
        });
      } catch (e) {
        console.error("TieFox Tor: command wiring failed", e);
      }
      // Detached / new-window Tor tabs: the tab may be swapped in
      // during onLoad (after this DOMContentLoaded wiring) or opened
      // later, so check again on load and on every TabOpen.
      win.addEventListener(
        "load",
        () => {
          try {
            maybeAdoptTorWindow(win);
          } catch (e) {
            console.error("TieFox Tor: adoption check failed", e);
          }
        },
        { once: true }
      );
      win.addEventListener("TabOpen", () => {
        try {
          maybeAdoptTorWindow(win);
        } catch (e) {
          console.error("TieFox Tor: adoption check failed", e);
        }
      });
    }
    if (win.__tiefoxTorWindow) {
      const containerId = getIntPref(PREF_CONTAINER_ID, 0);
      if (containerId) {
        attachWindowUI(win, containerId);
      }
    } else {
      maybeAdoptTorWindow(win);
    }
  },

  getState() {
    return {
      enabled: getBoolPref(PREF_ENABLED, false),
      consent: getBoolPref(PREF_CONSENT, false),
      mode: torMode(),
      socksHost: socksHost(),
      socksPort: socksPort(),
      controlPort: controlPort(),
      containerId: getIntPref(PREF_CONTAINER_ID, 0),
      filterRegistered,
      torState,
      bootstrap: torBootstrap,
      lastError: torLastError,
      bridgeEnabled: getBoolPref(PREF_BRIDGE_ENABLED, false),
      bridgeLines: getStringPref(PREF_BRIDGE_LINES, ""),
      onionLocation: getBoolPref(PREF_ONION_LOCATION, false),
      searchEngine: torSearchEngineId(),
      searchEngineChosen: getBoolPref(PREF_SEARCH_ENGINE_CHOSEN, false),
      installedVersion: getStringPref(PREF_INSTALLED_VERSION, ""),
      pinnedVersion: PINNED_TOR.version,
      platform: platformKey(),
    };
  },

  async getDetailedState() {
    const state = this.getState();
    state.binaryPresent =
      torMode() === "external" ? null : !!(await findTorBinary());
    state.logTail = [...torLogTail];
    return state;
  },

  ensureContainer,
  registerProxyFilter,
  validateBridgeLines,

  setConsentAndEnabled(consent, enabled) {
    Services.prefs.setBoolPref(PREF_CONSENT, !!consent);
    Services.prefs.setBoolPref(PREF_ENABLED, !!enabled);
    if (!consent || !enabled) {
      // Turning Tor off closes Tor windows and stops the client.
      this.closeTorWindows();
      stopTorInternal().catch(() => {});
    }
    notifyState();
    return this.getState();
  },

  async downloadTor(options) {
    return downloadTor(options);
  },

  async removeTorBinary() {
    return removeTorBinary();
  },

  async startTor() {
    if (!isConsentedAndEnabled()) {
      return { ok: false, reason: "consent-required" };
    }
    ensureContainer();
    registerProxyFilter();
    return startTorInternal();
  },

  async stopTor() {
    return stopTorInternal();
  },

  async newCircuit() {
    if (!isConsentedAndEnabled()) {
      return { ok: false, reason: "consent-required" };
    }
    try {
      const conn = await getControl();
      const reply = await conn.command("SIGNAL NEWNYM");
      return reply.ok
        ? { ok: true }
        : { ok: false, reason: "control-error", message: reply.text };
    } catch (e) {
      dropControl();
      return {
        ok: false,
        reason: "control-unavailable",
        message: String(e?.message || e),
      };
    }
  },

  async getCircuits() {
    if (!isConsentedAndEnabled()) {
      throw new Error("Tor consent required");
    }
    const conn = await getControl();
    const reply = await conn.command("GETINFO circuit-status");
    if (!reply.ok) {
      throw new Error(reply.text || "circuit-status failed");
    }
    return parseCircuitStatus(reply.text);
  },

  // Save bridge settings; restart managed Tor if it is running so the
  // new torrc takes effect. Invalid lines are not saved.
  async applyBridgeSettings(enabled, text) {
    const { valid, invalid } = validateBridgeLines(text);
    if (invalid.length) {
      return { ok: false, reason: "invalid-bridge-lines", invalid };
    }
    if (enabled && !valid.length) {
      return { ok: false, reason: "no-bridge-lines", invalid: [] };
    }
    Services.prefs.setBoolPref(PREF_BRIDGE_ENABLED, !!enabled);
    Services.prefs.setStringPref(PREF_BRIDGE_LINES, valid.join("\n"));
    if (torMode() === "managed" && torProcess) {
      await stopTorInternal();
      const started = await startTorInternal();
      if (!started.ok) {
        return { ok: false, reason: started.reason, message: started.message };
      }
    }
    notifyState();
    return { ok: true, count: valid.length };
  },

  // Change the Tor-window search engine (settings UI). Marks the
  // first-run choice as made; applies immediately if a Tor window
  // is open.
  async setSearchEngine(id) {
    if (!TOR_SEARCH_ENGINES[id]) {
      return { ok: false, reason: "unknown-engine" };
    }
    const prevId = getStringPref(PREF_SEARCH_ENGINE, "duckduckgo");
    const prevChosen = getBoolPref(PREF_SEARCH_ENGINE_CHOSEN, false);
    Services.prefs.setStringPref(PREF_SEARCH_ENGINE, id);
    Services.prefs.setBoolPref(PREF_SEARCH_ENGINE_CHOSEN, true);
    if (torWindows().length) {
      try {
        await applyTorSearchEngine();
      } catch (e) {
        // Roll the prefs back so the settings UI, the recorded
        // choice, and the engine actually in use stay in agreement.
        Services.prefs.setStringPref(PREF_SEARCH_ENGINE, prevId);
        Services.prefs.setBoolPref(PREF_SEARCH_ENGINE_CHOSEN, prevChosen);
        console.error("TieFox Tor: failed to apply search engine", e);
        return {
          ok: false,
          reason: "search-engine-unavailable",
          message: String(e?.message || e),
        };
      }
    }
    notifyState();
    return { ok: true, searchEngine: id };
  },

  // Open a Tor window. The first-run search-engine choice is only
  // recorded once a window actually opened: if container creation,
  // the Tor download, startup, or search-engine application fails,
  // the choice is rolled back so the prompt is shown again next
  // time (same as cancelling it).
  async openTorWindow(win) {
    const prevChosen = getBoolPref(PREF_SEARCH_ENGINE_CHOSEN, false);
    const prevEngine = getStringPref(PREF_SEARCH_ENGINE, "duckduckgo");
    const result = await this._openTorWindow(win);
    if (!result?.ok && !prevChosen) {
      Services.prefs.setBoolPref(PREF_SEARCH_ENGINE_CHOSEN, false);
      Services.prefs.setStringPref(PREF_SEARCH_ENGINE, prevEngine);
    }
    return result;
  },

  // Never opens an unprotected window. Without consent/enablement it
  // asks for explicit consent inline and, on agreement, enables Tor
  // and continues straight into opening the Tor private window: the
  // "new window with Tor" menu entry must open that window, not dump
  // the user on about:tiefox-settings#tor (device report 2027-01-02).
  // Declining opens nothing. If Tor cannot be started, or the
  // container/private attributes cannot be verified on the new tab,
  // nothing browsable is left behind.
  async _openTorWindow(win) {
    if (!isConsentedAndEnabled()) {
      const go = Services.prompt.confirm(
        win,
        "Torを使う新しいプライベートウィンドウ",
        "Tor経由で通信するプライベートウィンドウを開きますか？\n\n" +
          "・同意するとTorが有効になり、このままTorウィンドウを開きます" +
          "（初回はTor本体のダウンロード確認が別に出ます）。\n" +
          "・Torを使うこと自体は回線事業者などから見える場合があります。\n" +
          "・このTorウィンドウはTor Browserと同等の匿名性ではありません。\n" +
          "・後から設定（about:tiefox-settings#tor）で無効にできます。"
      );
      if (!go) {
        return { ok: false, reason: "consent-declined" };
      }
      this.setConsentAndEnabled(true, true);
    }
    if (!getBoolPref(PREF_SEARCH_ENGINE_CHOSEN, false)) {
      const chosen = promptTorSearchEngine(win);
      if (!chosen) {
        return { ok: false, reason: "search-engine-not-chosen" };
      }
      Services.prefs.setStringPref(PREF_SEARCH_ENGINE, chosen);
      Services.prefs.setBoolPref(PREF_SEARCH_ENGINE_CHOSEN, true);
    }
    const containerId = ensureContainer();
    if (!containerId) {
      Services.prompt.alert(
        win,
        "Torウィンドウ",
        "Tor専用コンテナを作れなかったため、Torウィンドウを開きませんでした。"
      );
      return { ok: false, reason: "container-unavailable" };
    }
    if (!registerProxyFilter()) {
      Services.prompt.alert(
        win,
        "Torウィンドウ",
        "プロキシ振り分けを登録できなかったため、Torウィンドウを開きませんでした。"
      );
      return { ok: false, reason: "proxy-filter-unavailable" };
    }
    applyRestrictions();
    let started = await startTorInternal();
    if (!started.ok && started.reason === "binary-missing") {
      const pinned = PINNED_TOR.files[platformKey()];
      const go = Services.prompt.confirm(
        win,
        "Torをダウンロードしますか？",
        `Tor Project公式のTor Expert Bundle ${PINNED_TOR.version}（約21MB）を` +
          `dist.torproject.orgからダウンロードします。\n` +
          `ファイル: ${pinned?.file || ""}\n` +
          `SHA-256固定値で検証し、一致しない場合は実行しません。\n\n` +
          `注意: Torを使うこと自体は回線事業者などから見える場合があります。` +
          `また、このTorウィンドウはTor Browserと同等の匿名性ではありません。`
      );
      if (!go) {
        if (!torWindows().length) {
          restoreRestrictions();
        }
        return { ok: false, reason: "download-declined" };
      }
      const downloaded = await downloadTor();
      if (!downloaded.ok) {
        if (!torWindows().length) {
          restoreRestrictions();
        }
        Services.prompt.alert(
          win,
          "Torウィンドウ",
          downloaded.message || "Torのダウンロードに失敗しました。"
        );
        return { ok: false, reason: downloaded.reason };
      }
      started = await startTorInternal();
    }
    if (!started.ok) {
      if (!torWindows().length) {
        restoreRestrictions();
      }
      Services.prompt.alert(
        win,
        "Torウィンドウ",
        started.message ||
          "Torを起動できなかったため、Torウィンドウを開きませんでした。"
      );
      return { ok: false, reason: started.reason || "start-failed" };
    }
    try {
      await applyTorSearchEngine();
    } catch (e) {
      console.error("TieFox Tor: failed to apply search engine", e);
      if (!torWindows().length) {
        restoreRestrictions();
        restoreTorSearchEngine().catch(() => {});
      }
      Services.prompt.alert(
        win,
        "Torウィンドウ",
        "Tor内の検索エンジンを設定できなかったため、Torウィンドウを開きませんでした。"
      );
      return { ok: false, reason: "search-engine-unavailable" };
    }
    let torWin;
    try {
      // Start on about:blank so the initial (non-container) tab can
      // never load a homepage/session page direct before setup()
      // replaces it with the Tor-container tab.
      torWin = win.OpenBrowserWindow({ private: true, url: "about:blank" });
    } catch (e) {
      console.error("TieFox Tor: failed to open window", e);
      if (!torWindows().length) {
        restoreRestrictions();
        restoreTorSearchEngine().catch(() => {});
      }
      return { ok: false, reason: "open-failed" };
    }
    if (!torWin) {
      if (!torWindows().length) {
        restoreRestrictions();
        restoreTorSearchEngine().catch(() => {});
      }
      return { ok: false, reason: "window-unavailable" };
    }
    markTorWindow(torWin);
    const setup = () => {
      try {
        attachWindowUI(torWin, containerId);
        const tab = torWin.gBrowser.addTab("about:blank", {
          userContextId: containerId,
          triggeringPrincipal:
            Services.scriptSecurityManager.getSystemPrincipal(),
        });
        const oa =
          tab?.linkedBrowser?.contentPrincipal?.originAttributes;
        const appliedId =
          oa?.userContextId ??
          Number(tab?.getAttribute?.("usercontextid") || 0);
        const isPrivate = oa ? oa.privateBrowsingId === 1 : true;
        if (appliedId !== containerId || !isPrivate) {
          // Container/private attributes did not stick: close the
          // whole window rather than browse without Tor routing.
          console.error(
            "TieFox Tor: container/private attributes not applied; closing window (fail-closed)",
            { appliedId, containerId, isPrivate }
          );
          torWin.close();
          Services.prompt.alert(
            win,
            "Torウィンドウ",
            "Tor専用コンテナを適用できなかったため、安全のためウィンドウを閉じました。"
          );
          return;
        }
        // Close the initial non-container tab(s) the private window
        // opened with, so nothing in this window can go direct.
        for (const other of [...torWin.gBrowser.tabs]) {
          if (other !== tab) {
            torWin.gBrowser.removeTab(other);
          }
        }
        torWin.gBrowser.selectedTab = tab;
        updateBadge(torWin);
      } catch (e) {
        console.error("TieFox Tor: failed to set up Tor window", e);
        try {
          torWin.close();
        } catch {}
      }
    };
    if (torWin.gBrowser) {
      setup();
    } else {
      torWin.addEventListener("load", setup, { once: true });
    }
    return { ok: true };
  },

  closeTorWindows() {
    const windows = torWindows();
    for (const win of windows) {
      try {
        win.close();
      } catch {}
    }
    if (windows.length) {
      restoreRestrictions();
      restoreTorSearchEngine().catch(() => {});
      stopTorInternal().catch(() => {});
    }
    return windows.length;
  },
};

// Pure helpers exposed for tests.
export const TieFoxTorInternals = {
  TOR_SEARCH_ENGINES,
  validateBridgeLines,
  parseCircuitStatus,
  parseTarEntries,
  PINNED_TOR,
};
