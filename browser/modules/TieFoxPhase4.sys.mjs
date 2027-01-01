/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// TieFox Phase 4: customization + Helium leftovers + everything else.
// Workspaces, tab hibernation timer, temporary containers, cookie
// auto-delete, !bangs, command palette, mouse gestures, Tidespeed
// download delegation, layout/theme presets and the remaining
// Easter-egg triggers. Native Firefox features (vertical tabs, tab
// groups, split view, sidebar, PiP, containers, DoH, proxy,
// translations, reader, screenshots, PDF, PWA on Windows, downloads,
// import, about:keyboard shortcut remapping) stay native; this
// module only adds what ESR 153 does not have and exposes the rest
// through the command palette / settings page.
//
// Everything is local. The only network call this module can make is
// the opt-in Tidespeed delegation to the user's own local Tidespeed
// REST API (default http://127.0.0.1:9999, POST /api/v1/tasks/batch,
// X-Api-Token header), and only when the user enabled it.

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  TieFoxEasterEggs: "resource:///modules/TieFoxEasterEggs.sys.mjs",
  ContextualIdentityService:
    "resource://gre/modules/ContextualIdentityService.sys.mjs",
  Downloads: "resource://gre/modules/Downloads.sys.mjs",
  BrowserWindowTracker: "resource:///modules/BrowserWindowTracker.sys.mjs",
});

export const PHASE4_PREFS = {
  workspaces: "tiefox.workspaces.data",
  activeWorkspace: "tiefox.workspaces.active",
  hibernateMinutes: "tiefox.tabs.hibernateMinutes",
  hibernateExcludePinned: "tiefox.tabs.hibernateExcludePinned",
  tempContainerAuto: "tiefox.containers.temporaryAuto",
  cookieAutoDelete: "tiefox.cookies.autoDelete",
  cookieAutoDeleteDelaySec: "tiefox.cookies.autoDeleteDelaySec",
  cookieKeepList: "tiefox.cookies.keepList",
  bangsEnabled: "tiefox.bangs.enabled",
  bangsCustom: "tiefox.bangs.custom",
  paletteEnabled: "tiefox.palette.enabled",
  gesturesEnabled: "tiefox.gestures.enabled",
  tidespeedEnabled: "tiefox.tidespeed.enabled",
  tidespeedAuto: "tiefox.tidespeed.autoDelegate",
  tidespeedUrl: "tiefox.tidespeed.apiUrl",
  tidespeedToken: "tiefox.tidespeed.apiToken",
  tidespeedExtensions: "tiefox.tidespeed.extensions",
  tidespeedMinBytes: "tiefox.tidespeed.minBytes",
  layout: "tiefox.layout.mode",
  firstRunAt: "tiefox.eastereggs.firstRunAt",
  downloadsTotal: "tiefox.eastereggs.downloadsTotal",
  clicksTotal: "tiefox.eastereggs.clicksTotal",
};

// ------------------------------------------------------------------
// Pure helpers (unit-tested in test_tiefox_phase4.js)
// ------------------------------------------------------------------

// Built-in !bangs. Local table, no network. {q} is the query.
// Custom bangs from tiefox.bangs.custom (JSON object name->url with
// {q}) override these.
export const BUILTIN_BANGS = {
  w: "https://ja.wikipedia.org/w/index.php?search={q}",
  we: "https://en.wikipedia.org/w/index.php?search={q}",
  g: "https://www.google.com/search?q={q}",
  ddg: "https://duckduckgo.com/?q={q}",
  brave: "https://search.brave.com/search?q={q}",
  mojeek: "https://www.mojeek.com/search?q={q}",
  yt: "https://www.youtube.com/results?search_query={q}",
  gh: "https://github.com/search?q={q}",
  mdn: "https://developer.mozilla.org/ja/search?q={q}",
  so: "https://stackoverflow.com/search?q={q}",
  npm: "https://www.npmjs.com/search?q={q}",
  crates: "https://crates.io/search?q={q}",
  pypi: "https://pypi.org/search/?q={q}",
  amazon: "https://www.amazon.co.jp/s?k={q}",
  rakuten: "https://search.rakuten.co.jp/search/mall/{q}/",
  mercari: "https://jp.mercari.com/search?keyword={q}",
  x: "https://x.com/search?q={q}",
  maps: "https://www.google.com/maps/search/{q}",
  translate: "https://translate.google.com/?sl=auto&tl=ja&text={q}",
  dic: "https://dictionary.goo.ne.jp/srch/all/{q}/m0u/",
  pixiv: "https://www.pixiv.net/tags/{q}",
  nico: "https://www.nicovideo.jp/search/{q}",
  steam: "https://store.steampowered.com/search/?term={q}",
  wiki: "https://ja.wikipedia.org/w/index.php?search={q}",
  a: "https://www.amazon.co.jp/s?k={q}",
  r: "https://www.reddit.com/search/?q={q}",
  hn: "https://hn.algolia.com/?q={q}",
  arxiv: "https://arxiv.org/abs/{q}",
  doi: "https://doi.org/{q}",
  wolfram: "https://www.wolframalpha.com/input?i={q}",
  imdb: "https://www.imdb.com/find/?q={q}",
  spotify: "https://open.spotify.com/search/{q}",
  apple: "https://music.apple.com/jp/search?term={q}",
  tiefox: "tiefox://settings",
};

/**
 * Parse "!bang query" / "query !bang". Returns {bang, query, url}
 * or null when the input is not a known bang (unknown bangs fall
 * through to normal search, never to a dead page).
 */
export function parseBang(input, custom = {}) {
  if (typeof input != "string") {
    return null;
  }
  let text = input.trim();
  let m = /^!([a-z0-9_-]+)(?:\s+([\s\S]*))?$/i.exec(text);
  let bang, query;
  if (m) {
    bang = m[1].toLowerCase();
    query = (m[2] || "").trim();
  } else {
    m = /^([\s\S]*?)\s+!([a-z0-9_-]+)$/i.exec(text);
    if (!m) {
      return null;
    }
    query = m[1].trim();
    bang = m[2].toLowerCase();
  }
  let template = custom[bang] || BUILTIN_BANGS[bang];
  if (!template || typeof template != "string") {
    return null;
  }
  if (!template.includes("{q}") && query) {
    return null;
  }
  let url = template.replaceAll("{q}", encodeURIComponent(query));
  if (!/^(https?:|tiefox:|about:)/i.test(url)) {
    return null;
  }
  return { bang, query, url };
}

export function parseCustomBangs(raw) {
  try {
    let parsed = JSON.parse(raw || "{}");
    if (!parsed || typeof parsed != "object" || Array.isArray(parsed)) {
      return {};
    }
    let out = {};
    for (let [k, v] of Object.entries(parsed)) {
      if (/^[a-z0-9_-]+$/i.test(k) && typeof v == "string") {
        out[k.toLowerCase()] = v;
      }
    }
    return out;
  } catch {
    return {};
  }
}

/** Reduce a point trail to a gesture pattern like "L", "DR", "UD". */
export function gesturePattern(points, minSegment = 24) {
  if (!Array.isArray(points) || points.length < 2) {
    return "";
  }
  let pattern = "";
  let anchor = points[0];
  for (let p of points.slice(1)) {
    let dx = p.x - anchor.x;
    let dy = p.y - anchor.y;
    if (Math.abs(dx) < minSegment && Math.abs(dy) < minSegment) {
      continue;
    }
    let dir =
      Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? "R" : "L") : dy > 0 ? "D" : "U";
    if (!pattern.endsWith(dir)) {
      pattern += dir;
    }
    anchor = p;
    if (pattern.length >= 4) {
      break;
    }
  }
  return pattern;
}

export const GESTURE_ACTIONS = {
  L: "back",
  R: "forward",
  U: "scrollTop",
  D: "scrollBottom",
  UD: "reload",
  DU: "newTab",
  DR: "closeTab",
  DL: "reopenTab",
  RD: "nextTab",
  LD: "prevTab",
  RU: "pinTab",
  LU: "duplicateTab",
};

/** Should this download be delegated to Tidespeed automatically? */
export function shouldDelegateDownload(
  { url, filename, totalBytes },
  { extensions, minBytes }
) {
  if (!url || !/^(https?|magnet):/i.test(url)) {
    return false;
  }
  if (url.toLowerCase().startsWith("magnet:")) {
    return true;
  }
  let name = (filename || url.split(/[?#]/)[0]).toLowerCase();
  let exts = (extensions || "")
    .split(/[,\s]+/)
    .map(e => e.replace(/^\./, "").toLowerCase())
    .filter(Boolean);
  if (exts.length && !exts.some(e => name.endsWith("." + e))) {
    return false;
  }
  if (minBytes > 0) {
    // Unknown size (-1/NaN at add time) must not delegate: the
    // browser download would be cancelled for a possibly tiny file.
    if (!Number.isFinite(totalBytes) || totalBytes < minBytes) {
      return false;
    }
  }
  return true;
}

/** eTLD+1-ish site key without Services (for tests); runtime passes
 * Services.eTLD.getBaseDomainFromHost result through the same shape. */
export function siteKeyFromHost(host, baseDomain = null) {
  if (!host) {
    return "";
  }
  return (baseDomain || host).toLowerCase();
}

export function shouldAutoDeleteSite(site, openSites, keepList) {
  if (!site) {
    return false;
  }
  let keep = (keepList || "")
    .split(/[,\s]+/)
    .map(s => s.trim().toLowerCase())
    .filter(Boolean);
  if (keep.some(k => site == k || site.endsWith("." + k))) {
    return false;
  }
  return !openSites.includes(site);
}

export function normalizeWorkspaces(raw) {
  let list = [];
  try {
    let parsed = JSON.parse(raw || "[]");
    if (Array.isArray(parsed)) {
      list = parsed;
    }
  } catch {}
  let seen = new Set();
  let out = [];
  for (let w of list) {
    if (!w || typeof w.id != "string" || !w.id || seen.has(w.id)) {
      continue;
    }
    seen.add(w.id);
    out.push({
      id: w.id,
      name: typeof w.name == "string" && w.name ? w.name : w.id,
      icon: typeof w.icon == "string" ? w.icon : "",
      containerId:
        Number.isInteger(w.containerId) &&
        w.containerId >= 0 &&
        w.containerId <= 100000
          ? w.containerId
          : 0,
      // Workspace data lives in a pref (importable/syncable in
      // principle): only web + safe internal URLs may be reopened
      // as trusted tabs, never about:config/chrome:/file:/data:.
      tabUrls: Array.isArray(w.tabUrls)
        ? w.tabUrls
            .filter(
              u =>
                typeof u == "string" &&
                u.length <= 8192 &&
                /^(https?:|about:(home|newtab|blank)([?#]|$))/i.test(u)
            )
            .slice(0, 200)
        : [],
    });
  }
  if (!out.length) {
    out.push({
      id: "default",
      name: "メイン",
      icon: "",
      containerId: 0,
      tabUrls: [],
    });
  }
  return out;
}

// Layout presets map to real Firefox prefs (Helium 4 layouts +
// frameless). Verified pref names: sidebar.verticalTabs (136+),
// sidebar.revamp, browser.uidensity (0 normal/1 compact/2 touch),
// browser.tabs.inTitlebar, browser.compactmode.show.
export const LAYOUT_PRESETS = {
  classic: {
    "sidebar.verticalTabs": false,
    "browser.uidensity": 0,
    "browser.tabs.inTitlebar": 1,
  },
  compact: {
    "sidebar.verticalTabs": false,
    "browser.uidensity": 1,
    "browser.compactmode.show": true,
    "browser.tabs.inTitlebar": 1,
  },
  vertical: {
    "sidebar.verticalTabs": true,
    "sidebar.revamp": true,
    "browser.uidensity": 0,
  },
  verticalCompact: {
    "sidebar.verticalTabs": true,
    "sidebar.revamp": true,
    "browser.uidensity": 1,
    "browser.compactmode.show": true,
  },
  frameless: {
    "sidebar.verticalTabs": true,
    "sidebar.revamp": true,
    "browser.uidensity": 1,
    "browser.compactmode.show": true,
    "browser.tabs.inTitlebar": 0,
  },
};

// Theme presets (flat, no gradients). Applied only on explicit
// user action from settings; never silently. Most presets are
// userChrome.css snippets, but "material" is the built-in Material
// Design theme (TieFoxMaterialTheme.sys.mjs): it is NOT a snippet,
// its value here is only a marker and the settings UI routes it to
// tiefox.theme.preset instead of writing userChrome.css, because a
// snippet cannot reach internal pages, panels or icons.
export const THEME_PRESETS = {
  none: "",
  material: "",
  tieRed:
    ":root{--tiefox-accent:#c0392b} #navigator-toolbox{border-bottom:2px solid var(--tiefox-accent)!important} .tab-background[selected]{outline:1px solid var(--tiefox-accent)!important}",
  navy:
    ":root{--tiefox-accent:#1f3a5f} #navigator-toolbox{background:#16283f!important;color:#e8eef5!important} .tab-background[selected]{background:#24466e!important}",
  paper:
    "#navigator-toolbox{background:#f6f1e7!important;color:#2b2620!important} .tab-background[selected]{background:#fffaf0!important}",
  mono:
    "#navigator-toolbox{background:#111!important;color:#eee!important} .tab-background[selected]{background:#2a2a2a!important}",
  compactTabs:
    ".tabbrowser-tab{min-height:28px!important} #urlbar{min-height:28px!important}",
  roundTabs:
    ".tab-background{border-radius:10px!important;margin:2px!important} #urlbar{border-radius:10px!important}",
};

// ------------------------------------------------------------------
// Runtime
// ------------------------------------------------------------------

function prefBool(name, fallback) {
  try {
    return Services.prefs.getBoolPref(name, fallback);
  } catch {
    return fallback;
  }
}
function prefInt(name, fallback) {
  try {
    return Services.prefs.getIntPref(name, fallback);
  } catch {
    return fallback;
  }
}
function prefString(name, fallback = "") {
  try {
    return Services.prefs.getStringPref(name, fallback);
  } catch {
    return fallback;
  }
}

function unlock(id, win) {
  try {
    lazy.TieFoxEasterEggs.unlock(id, win);
  } catch {}
}

let initialized = false;
let hibernateTimer = null;
let eggTimer = null;
let downloadsHooked = false;
const tempContainers = new Map(); // userContextId -> Set<tab>
const tabSites = new WeakMap(); // tab -> site
const pendingDeletes = new Map(); // site -> timer id (windowless: use nsITimer via setTimeout on chrome global? use Timer module)
const lastActive = new WeakMap(); // tab -> timestamp

function siteForTab(tab) {
  try {
    let uri = tab.linkedBrowser?.currentURI;
    if (!uri || !/^https?$/.test(uri.scheme)) {
      return "";
    }
    let base = "";
    try {
      base = Services.eTLD.getBaseDomainFromHost(uri.host);
    } catch {}
    return siteKeyFromHost(uri.host, base);
  } catch {
    return "";
  }
}

function openSites(exceptTab) {
  let sites = [];
  for (let win of lazy.BrowserWindowTracker.orderedWindows || []) {
    for (let tab of win.gBrowser?.tabs || []) {
      if (tab === exceptTab || tab.closing) {
        continue;
      }
      let site = tabSites.get(tab) || siteForTab(tab);
      if (site) {
        sites.push(site);
      }
    }
  }
  return sites;
}

function scheduleCookieDelete(site, win) {
  if (!prefBool(PHASE4_PREFS.cookieAutoDelete, false)) {
    return;
  }
  if (
    !shouldAutoDeleteSite(
      site,
      openSites(null),
      prefString(PHASE4_PREFS.cookieKeepList)
    )
  ) {
    return;
  }
  let delay =
    Math.min(
      86400,
      Math.max(0, prefInt(PHASE4_PREFS.cookieAutoDeleteDelaySec, 10))
    ) * 1000;
  if (pendingDeletes.has(site)) {
    return;
  }
  let timer = Cc["@mozilla.org/timer;1"].createInstance(Ci.nsITimer);
  pendingDeletes.set(site, timer);
  timer.initWithCallback(
    () => {
      pendingDeletes.delete(site);
      // Re-check: the feature may have been turned off, or the
      // site reopened, during the delay.
      if (!prefBool(PHASE4_PREFS.cookieAutoDelete, false)) {
        return;
      }
      if (
        !shouldAutoDeleteSite(
          site,
          openSites(null),
          prefString(PHASE4_PREFS.cookieKeepList)
        )
      ) {
        return;
      }
      try {
        let clearData = Cc["@mozilla.org/clear-data-service;1"].getService(
          Ci.nsIClearDataService
        );
        let flags =
          Ci.nsIClearDataService.CLEAR_COOKIES |
          Ci.nsIClearDataService.CLEAR_DOM_QUOTA |
          Ci.nsIClearDataService.CLEAR_NETWORK_CACHE |
          Ci.nsIClearDataService.CLEAR_AUTH_CACHE |
          Ci.nsIClearDataService.CLEAR_STORAGE_ACCESS;
        clearData.deleteDataFromSite(site, {}, false, flags, {
          onDataDeleted() {},
        });
      } catch (e) {
        console.error("TieFox cookie auto-delete failed", site, e);
      }
    },
    delay,
    Ci.nsITimer.TYPE_ONE_SHOT
  );
}

async function hookDownloads() {
  if (downloadsHooked) {
    return;
  }
  downloadsHooked = true;
  try {
    let list = await lazy.Downloads.getList(lazy.Downloads.ALL);
    list.addView({
      onDownloadAdded(download) {
        try {
          if (
            prefBool(PHASE4_PREFS.tidespeedEnabled, false) &&
            prefBool(PHASE4_PREFS.tidespeedAuto, false) &&
            !download.source?.isPrivate &&
            shouldDelegateDownload(
              {
                url: download.source?.url,
                filename: download.target?.path,
                totalBytes: download.totalBytes,
              },
              {
                extensions: prefString(
                  PHASE4_PREFS.tidespeedExtensions,
                  "zip,7z,rar,iso,mp4,mkv,exe,msi,dmg,pdf"
                ),
                minBytes: prefInt(PHASE4_PREFS.tidespeedMinBytes, 0),
              }
            )
          ) {
            TieFoxPhase4.delegateToTidespeed(download.source.url)
              .then(() => {
                if (!download.succeeded && !download.canceled) {
                  download.cancel();
                }
              })
              .catch(e =>
                console.error(
                  "TieFox Tidespeed delegation failed; keeping browser download",
                  e
                )
              );
          }
        } catch (e) {
          console.error("TieFox download hook failed", e);
        }
      },
      onDownloadChanged(download) {
        try {
          if (download.succeeded && !download._tiefoxCounted) {
            download._tiefoxCounted = true;
            let total = prefInt(PHASE4_PREFS.downloadsTotal, 0) + 1;
            Services.prefs.setIntPref(PHASE4_PREFS.downloadsTotal, total);
            let win = lazy.BrowserWindowTracker.getTopWindow();
            unlock("download-tail-wag", win);
            if (total >= 100) {
              unlock("downloads-100", win);
            }
          }
        } catch {}
      },
    });
  } catch (e) {
    downloadsHooked = false;
    console.error("TieFox downloads hook failed", e);
  }
}

function checkTimeEggs(win) {
  let now = new Date();
  if (now.getHours() == 0 && now.getMinutes() < 2) {
    unlock("midnight-yawn", win);
  }
  if (now.getHours() == 6 && now.getMinutes() < 2) {
    unlock("morning-stretch", win);
  }
  if (now.getMonth() == 11) {
    unlock("seasonal-hat", win);
  }
  if (now.getMonth() == 3 && now.getDate() == 1) {
    unlock("april-fools-tie", win);
  }
  let first = prefInt(PHASE4_PREFS.firstRunAt, 0);
  if (!first) {
    Services.prefs.setIntPref(
      PHASE4_PREFS.firstRunAt,
      Math.floor(Date.now() / 1000)
    );
  } else if (Date.now() / 1000 - first >= 365 * 24 * 3600) {
    unlock("first-anniversary", win);
  }
  // All-achievements / rainbow tie: every other implemented egg.
  try {
    let eggs = lazy.TieFoxEasterEggs;
    let implemented = eggs.catalog.filter(
      e =>
        e.status == "implemented" &&
        e.id != "all-achievements" &&
        e.id != "rainbow-tie"
    );
    if (
      implemented.length &&
      implemented.every(e => eggs.isUnlocked(e.id))
    ) {
      unlock("all-achievements", win);
      unlock("rainbow-tie", win);
    }
  } catch {}
}

export const TieFoxPhase4 = {
  init() {
    if (initialized) {
      return;
    }
    initialized = true;
    hookDownloads();
    // Hibernate sweep + time eggs, once a minute. Cheap: tab list
    // walk only, no network.
    let tick = () => {
      try {
        this.hibernateSweep();
        checkTimeEggs(lazy.BrowserWindowTracker.getTopWindow());
      } catch (e) {
        console.error("TieFox Phase4 tick failed", e);
      }
    };
    hibernateTimer = Cc["@mozilla.org/timer;1"].createInstance(Ci.nsITimer);
    hibernateTimer.initWithCallback(tick, 60000, Ci.nsITimer.TYPE_REPEATING_SLACK);
    tick();
  },

  // ---------------- Workspaces ----------------
  getWorkspaces() {
    return normalizeWorkspaces(prefString(PHASE4_PREFS.workspaces, "[]"));
  },
  saveWorkspaces(list) {
    Services.prefs.setStringPref(
      PHASE4_PREFS.workspaces,
      JSON.stringify(normalizeWorkspaces(JSON.stringify(list)))
    );
  },
  activeWorkspaceId() {
    let id = prefString(PHASE4_PREFS.activeWorkspace, "default");
    return this.getWorkspaces().some(w => w.id == id) ? id : "default";
  },
  createWorkspace(name, containerId = 0) {
    let list = this.getWorkspaces();
    let id =
      "ws-" + Date.now().toString(36) + "-" + Math.floor(Math.random() * 1e6);
    list.push({
      id,
      name: (name || "ワークスペース").slice(0, 60),
      icon: "",
      containerId: containerId | 0,
      tabUrls: [],
    });
    this.saveWorkspaces(list);
    return id;
  },
  renameWorkspace(id, name) {
    let list = this.getWorkspaces();
    let ws = list.find(w => w.id == id);
    if (!ws || !name?.trim()) {
      return false;
    }
    ws.name = name.trim().slice(0, 60);
    this.saveWorkspaces(list);
    return true;
  },
  deleteWorkspace(id) {
    if (id == "default") {
      return false;
    }
    this.saveWorkspaces(this.getWorkspaces().filter(w => w.id != id));
    // activeWorkspaceId() already falls back to "default" once the
    // id is gone, so compare the raw pref or it stays stale forever.
    if (prefString(PHASE4_PREFS.activeWorkspace, "default") == id) {
      Services.prefs.setStringPref(PHASE4_PREFS.activeWorkspace, "default");
    }
    return true;
  },
  /**
   * Switch workspace in a window: snapshot current tab URLs into the
   * old workspace, hide tabs not in the new one, show/open its tabs.
   * Pinned tabs stay visible in every workspace.
   */
  switchWorkspace(win, id) {
    let gBrowser = win.gBrowser;
    let list = this.getWorkspaces();
    let target = list.find(w => w.id == id);
    if (!target) {
      throw new Error("ワークスペースが見つかりません: " + id);
    }
    let currentId = this.activeWorkspaceId();
    let current = list.find(w => w.id == currentId);
    if (
      current &&
      currentId != id &&
      !(win.gBrowser?.selectedBrowser?.browsingContext?.originAttributes?.privateBrowsingId > 0)
    ) {
      // Never persist private-window tab URLs into the pref.
      current.tabUrls = gBrowser.tabs
        .filter(t => !t.pinned && !t.hidden)
        .map(t => t.linkedBrowser?.currentURI?.spec)
        .filter(u => u && u != "about:blank")
        .slice(0, 200);
    }
    Services.prefs.setStringPref(PHASE4_PREFS.activeWorkspace, id);
    this.saveWorkspaces(list);
    // Hide everything non-pinned, then reveal/open target URLs.
    for (let tab of [...gBrowser.tabs]) {
      if (!tab.pinned && tab !== gBrowser.selectedTab) {
        try {
          gBrowser.hideTab(tab);
        } catch {}
      }
    }
    let shown = [];
    for (let url of [...new Set(target.tabUrls)]) {
      let existing = gBrowser.tabs.find(
        t => t.hidden && t.linkedBrowser?.currentURI?.spec == url
      );
      if (existing) {
        gBrowser.showTab(existing);
        shown.push(existing);
      } else {
        shown.push(
          gBrowser.addTrustedTab(url, {
            inBackground: true,
            userContextId: target.containerId || undefined,
          })
        );
      }
    }
    let selected = gBrowser.selectedTab;
    if (selected.hidden || (shown.length && !shown.includes(selected))) {
      gBrowser.selectedTab =
        shown[0] ||
        gBrowser.addTrustedTab("about:newtab", {
          userContextId: target.containerId || undefined,
        });
    }
    if (selected !== gBrowser.selectedTab && !selected.pinned) {
      try {
        gBrowser.hideTab(selected);
      } catch {}
    }
    return target;
  },

  // ---------------- Tab hibernation ----------------
  hibernateSweep(now = Date.now()) {
    let minutes = prefInt(PHASE4_PREFS.hibernateMinutes, 0);
    if (minutes <= 0) {
      return 0;
    }
    let excludePinned = prefBool(PHASE4_PREFS.hibernateExcludePinned, true);
    let count = 0;
    for (let win of lazy.BrowserWindowTracker.orderedWindows || []) {
      for (let tab of win.gBrowser?.tabs || []) {
        if (tab.selected || tab.closing || tab.hasAttribute("discarded")) {
          continue;
        }
        if (excludePinned && tab.pinned) {
          continue;
        }
        if (tab.soundPlaying || tab.hasAttribute("sharing")) {
          continue;
        }
        let last = lastActive.get(tab) || tab.lastAccessed || now;
        if (now - last >= minutes * 60000) {
          try {
            if (win.gBrowser.discardBrowser(tab, true)) {
              count++;
            }
          } catch {}
        }
      }
    }
    return count;
  },
  hibernateTab(win, tab) {
    return win.gBrowser.discardBrowser(tab || win.gBrowser.selectedTab, true);
  },

  // ---------------- Temporary containers ----------------
  openTemporaryContainerTab(win, url = "about:newtab") {
    let identity = lazy.ContextualIdentityService.create(
      "一時コンテナ",
      "circle",
      "purple",
      false
    );
    let tab = win.gBrowser.addTrustedTab(url, {
      userContextId: identity.userContextId,
    });
    if (!tempContainers.has(identity.userContextId)) {
      tempContainers.set(identity.userContextId, new Set());
    }
    tempContainers.get(identity.userContextId).add(tab);
    tab.setAttribute("tiefox-temp-container", identity.userContextId);
    return tab;
  },
  cleanupTempContainer(userContextId) {
    tempContainers.delete(userContextId);
    try {
      let clearData = Cc["@mozilla.org/clear-data-service;1"].getService(
        Ci.nsIClearDataService
      );
      clearData.deleteDataFromOriginAttributesPattern(
        { userContextId },
        {
          onDataDeleted() {
            try {
              lazy.ContextualIdentityService.remove(userContextId);
            } catch (e) {
              console.error("TieFox temp container remove failed", e);
            }
          },
        }
      );
    } catch (e) {
      console.error("TieFox temp container cleanup failed", e);
      try {
        lazy.ContextualIdentityService.remove(userContextId);
      } catch {}
    }
  },

  // ---------------- Tidespeed ----------------
  async delegateToTidespeed(url) {
    if (!/^(https?|magnet):/i.test(url || "")) {
      throw new Error("Tidespeedへ渡せるURLではありません");
    }
    let base = prefString(
      PHASE4_PREFS.tidespeedUrl,
      "http://127.0.0.1:9999"
    ).replace(/\/$/, "");
    // The API token rides on this request: only loopback http or
    // any https, never credentials-in-URL or other schemes. A
    // synced/imported pref must not exfiltrate the token.
    let baseUrl;
    try {
      baseUrl = new URL(base);
    } catch {
      throw new Error("Tidespeed API URLが不正です");
    }
    let loopback = ["127.0.0.1", "localhost", "[::1]", "::1"].includes(
      baseUrl.hostname
    );
    if (
      baseUrl.username ||
      baseUrl.password ||
      (baseUrl.protocol != "https:" &&
        !(baseUrl.protocol == "http:" && loopback))
    ) {
      throw new Error(
        "Tidespeed API URLはhttps、またはループバックのhttpだけ使えます"
      );
    }
    let headers = { "Content-Type": "application/json" };
    let token = prefString(PHASE4_PREFS.tidespeedToken);
    if (token) {
      headers["X-Api-Token"] = token;
    }
    let res = await fetch(base + "/api/v1/tasks/batch", {
      method: "POST",
      headers,
      body: JSON.stringify({ reqs: [{ req: { url } }] }),
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) {
      throw new Error("Tidespeed APIエラー: HTTP " + res.status);
    }
    let data = await res.json().catch(() => null);
    if (data && data.code !== 0) {
      throw new Error("Tidespeed APIエラー: " + (data.msg || data.code));
    }
    return data;
  },

  // ---------------- Layout / theme ----------------
  applyLayout(mode) {
    let preset = LAYOUT_PRESETS[mode];
    if (!preset) {
      throw new Error("不明なレイアウト: " + mode);
    }
    for (let [name, value] of Object.entries(preset)) {
      if (typeof value == "boolean") {
        Services.prefs.setBoolPref(name, value);
      } else {
        Services.prefs.setIntPref(name, value);
      }
    }
    Services.prefs.setStringPref(PHASE4_PREFS.layout, mode);
    return mode;
  },

  // ---------------- Commands (palette + gestures) ----------------
  commands(win) {
    let gBrowser = win.gBrowser;
    let open = url => win.openTrustedLinkIn(url, "tab");
    let cmds = [
      ["新しいタブ", () => gBrowser.addTrustedTab("about:newtab")],
      ["タブを閉じる", () => gBrowser.removeTab(gBrowser.selectedTab)],
      ["閉じたタブを開く", () => win.SessionStore?.undoCloseTab?.(win, 0)],
      ["次のタブ", () => gBrowser.tabContainer.advanceSelectedTab(1, true)],
      ["前のタブ", () => gBrowser.tabContainer.advanceSelectedTab(-1, true)],
      ["タブを固定/解除", () => {
        let t = gBrowser.selectedTab;
        t.pinned ? gBrowser.unpinTab(t) : gBrowser.pinTab(t);
      }],
      ["タブを複製", () => gBrowser.duplicateTab(gBrowser.selectedTab)],
      ["タブを休止", () => this.hibernateTab(win)],
      ["一時コンテナで開く", () =>
        this.openTemporaryContainerTab(
          win,
          gBrowser.selectedBrowser.currentURI.spec
        )],
      ["縦タブ切替", () => {
        let cur = prefBool("sidebar.verticalTabs", false);
        Services.prefs.setBoolPref("sidebar.verticalTabs", !cur);
        Services.prefs.setBoolPref("sidebar.revamp", true);
      }],
      ["サイドバー切替", () => win.document.getElementById("sidebar-button")?.click()],
      ["分割表示", () => open("about:opentabs")],
      ["タブグループ一覧", () => open("about:opentabs")],
      ["リーダーモード", () => {
        let uri = gBrowser.selectedBrowser.currentURI.spec;
        open("about:reader?url=" + encodeURIComponent(uri));
        unlock("reader-glasses", win);
      }],
      ["ページ翻訳", () => open("about:translations")],
      ["スクリーンショット", () => {
        let button = win.document.getElementById("screenshot-button");
        if (button) {
          button.click();
        } else {
          open("about:preferences#general");
        }
      }],
      ["PDFとして保存（印刷）", () => win.PrintUtils?.startPrintWindow?.(gBrowser.selectedBrowser.browsingContext)],
      ["PWAとしてインストール", () => open("about:preferences#general")],
      ["ダウンロード", () => open("about:downloads")],
      ["現在のURLをTidespeedへ", async () => {
        await this.delegateToTidespeed(
          gBrowser.selectedBrowser.currentURI.spec
        );
        Services.prompt.alert(win, "TieFox", "Tidespeedへ渡しました");
      }],
      ["TieFox設定", () => open("about:tiefox-settings")],
      ["設定（DoH/プロキシ/インポート）", () => open("about:preferences")],
      ["ショートカット変更", () => open("about:keyboard")],
      ["テーマ/外観", () => open("about:addons")],
      ["インポート", () => open("about:preferences#general-migrate")],
      ["Tie Game", () => open("tiefox://tie-game")],
      ["実績一覧", () => open("about:tiefox")],
      ["システム情報", () => open("tiefox://si")],
    ];
    for (let ws of this.getWorkspaces()) {
      cmds.push([
        "ワークスペース: " + ws.name,
        () => this.switchWorkspace(win, ws.id),
      ]);
    }
    return cmds.map(([label, run]) => ({ label, run }));
  },

  runGesture(win, pattern) {
    let action = GESTURE_ACTIONS[pattern];
    if (!action) {
      return false;
    }
    let gBrowser = win.gBrowser;
    let browser = gBrowser.selectedBrowser;
    switch (action) {
      case "back":
        browser.goBack();
        break;
      case "forward":
        browser.goForward();
        break;
      case "reload":
        browser.reload();
        break;
      case "scrollTop":
      case "scrollBottom":
        win.document.activeElement?.dispatchEvent?.(
          new win.KeyboardEvent("keydown", {
            key: action == "scrollTop" ? "Home" : "End",
            bubbles: true,
          })
        );
        break;
      case "newTab":
        gBrowser.addTrustedTab("about:newtab");
        break;
      case "closeTab":
        gBrowser.removeTab(gBrowser.selectedTab);
        break;
      case "reopenTab":
        win.SessionStore?.undoCloseTab?.(win, 0);
        break;
      case "nextTab":
        gBrowser.tabContainer.advanceSelectedTab(1, true);
        break;
      case "prevTab":
        gBrowser.tabContainer.advanceSelectedTab(-1, true);
        break;
      case "pinTab": {
        let t = gBrowser.selectedTab;
        t.pinned ? gBrowser.unpinTab(t) : gBrowser.pinTab(t);
        break;
      }
      case "duplicateTab":
        gBrowser.duplicateTab(gBrowser.selectedTab);
        break;
      default:
        return false;
    }
    return true;
  },

  // ---------------- Per-window wiring ----------------
  initWindow(win) {
    if (!win || win.closed || win.__tiefoxPhase4Installed) {
      return;
    }
    win.__tiefoxPhase4Installed = true;
    let doc = win.document;
    let closeStreak = 0;
    let closeStreakAt = 0;
    let idleTimer = null;
    let armIdle = () => {
      if (idleTimer) {
        win.clearTimeout(idleTimer);
      }
      idleTimer = win.setTimeout(() => unlock("idle-sleep", win), 5 * 60000);
    };
    armIdle();

    win.addEventListener("TabOpen", event => {
      lastActive.set(event.target, Date.now());
      if (win.gBrowser.tabs.length >= 100) {
        unlock("tabs-100", win);
      }
    });
    win.addEventListener("TabSelect", event => {
      lastActive.set(event.target, Date.now());
      tabSites.set(event.target, siteForTab(event.target));
    });
    win.addEventListener("TabClose", event => {
      let tab = event.target;
      let now = Date.now();
      closeStreak = now - closeStreakAt < 10000 ? closeStreak + 1 : 1;
      closeStreakAt = now;
      if (closeStreak >= 10) {
        unlock("tabs-close-10", win);
        closeStreak = 0;
      }
      let site = tabSites.get(tab) || siteForTab(tab);
      if (site) {
        // Defer until the tab is actually gone from gBrowser.tabs.
        win.setTimeout(() => scheduleCookieDelete(site, win), 0);
      }
      let tempId = Number(tab.getAttribute?.("tiefox-temp-container"));
      if (tempId && tempContainers.has(tempId)) {
        let set = tempContainers.get(tempId);
        set.delete(tab);
        if (!set.size) {
          this.cleanupTempContainer(tempId);
        }
      }
    });
    win.addEventListener("fullscreenchange", () => {
      if (doc.fullscreenElement || win.fullScreen) {
        unlock("fullscreen-peek", win);
      }
    });
    // Zoom egg + reader/config/devtools eggs via tab location.
    win.addEventListener("TabAttrModified", () => {
      try {
        let zoom = win.ZoomManager?.getZoomForBrowser?.(
          win.gBrowser.selectedBrowser
        );
        if (zoom >= 2) {
          unlock("zoom-200", win);
        }
      } catch {}
    });
    let progressListener = {
      onLocationChange(browser, webProgress, request, location) {
        if (!webProgress?.isTopLevel) {
          return;
        }
        let spec = location?.spec || "";
        if (spec.startsWith("about:reader")) {
          unlock("reader-glasses", win);
        } else if (spec.startsWith("about:config")) {
          unlock("config-warning", win);
        }
        let tab = win.gBrowser.getTabForBrowser(browser);
        if (tab) {
          tabSites.set(tab, siteForTab(tab));
          lastActive.set(tab, Date.now());
        }
        // Blocked-1000: native counts for this browser.
        try {
          let log = JSON.parse(browser.getContentBlockingLog() || "{}");
          let total = Object.values(log).reduce(
            (n, actions) => n + (actions?.length || 0),
            0
          );
          if (total >= 1000) {
            unlock("blocked-1000", win);
          }
        } catch {}
      },
      QueryInterface: ChromeUtils.generateQI([
        "nsIWebProgressListener",
        "nsISupportsWeakReference",
      ]),
    };
    try {
      win.gBrowser.addTabsProgressListener(progressListener);
    } catch (e) {
      console.error("TieFox Phase4 progress listener failed", e);
    }
    win.addEventListener("devtools-opened", () =>
      unlock("devtools-helmet", win)
    );

    // Click counter egg (chrome clicks only, throttled writes).
    let clickBuffer = 0;
    win.addEventListener(
      "click",
      () => {
        armIdle();
        if (++clickBuffer >= 100) {
          let total = prefInt(PHASE4_PREFS.clicksTotal, 0) + clickBuffer;
          clickBuffer = 0;
          Services.prefs.setIntPref(PHASE4_PREFS.clicksTotal, total);
          if (total >= 10000) {
            unlock("clicks-10000", win);
          }
        }
      },
      true
    );
    win.addEventListener("keydown", () => armIdle(), true);

    // !bangs + command palette shortcut + temp-container shortcut.
    win.addEventListener(
      "keydown",
      event => {
        try {
          if (
            prefBool(PHASE4_PREFS.paletteEnabled, true) &&
            (event.ctrlKey || event.metaKey) &&
            event.altKey &&
            event.key.toLowerCase() == "p"
          ) {
            event.preventDefault();
            this.showCommandPalette(win);
            return;
          }
          if (
            (event.ctrlKey || event.metaKey) &&
            event.altKey &&
            event.key.toLowerCase() == "t"
          ) {
            event.preventDefault();
            this.openTemporaryContainerTab(win);
            return;
          }
          if (
            event.key == "Enter" &&
            !event.isComposing &&
            event.keyCode !== 229 &&
            !event.ctrlKey &&
            !event.metaKey &&
            !event.altKey &&
            prefBool(PHASE4_PREFS.bangsEnabled, true)
          ) {
            let urlbar = doc.getElementById("urlbar");
            let input = urlbar?.inputField || doc.getElementById("urlbar-input");
            if (input && doc.activeElement == input) {
              let parsed = parseBang(
                input.value,
                parseCustomBangs(prefString(PHASE4_PREFS.bangsCustom, "{}"))
              );
              if (parsed) {
                event.preventDefault();
                event.stopPropagation();
                input.value = "";
                win.openTrustedLinkIn(parsed.url, "current");
              }
            }
          }
        } catch (e) {
          console.error("TieFox Phase4 key handler failed", e);
        }
      },
      true
    );

    // Mouse gestures: right-button drag on content area.
    let gesture = null;
    win.addEventListener(
      "mousedown",
      event => {
        if (
          event.button == 2 &&
          prefBool(PHASE4_PREFS.gesturesEnabled, false) &&
          event.target?.localName == "browser"
        ) {
          gesture = [{ x: event.screenX, y: event.screenY }];
        }
      },
      true
    );
    win.addEventListener(
      "mousemove",
      event => {
        if (gesture && gesture.length < 512) {
          gesture.push({ x: event.screenX, y: event.screenY });
        }
      },
      true
    );
    win.addEventListener(
      "mouseup",
      event => {
        if (gesture && event.button == 2) {
          let pattern = gesturePattern(gesture);
          gesture = null;
          if (pattern && this.runGesture(win, pattern)) {
            win.__tiefoxGestureConsumed = Date.now();
          }
        }
      },
      true
    );
    // A right-button release outside the window never reaches the
    // mouseup handler; without this the stale trail fires on the
    // next right-click.
    win.addEventListener("blur", () => {
      gesture = null;
    });
    win.addEventListener(
      "contextmenu",
      event => {
        if (
          win.__tiefoxGestureConsumed &&
          Date.now() - win.__tiefoxGestureConsumed < 500
        ) {
          event.preventDefault();
          event.stopPropagation();
        }
      },
      true
    );
  },

  showCommandPalette(win) {
    let doc = win.document;
    doc.getElementById("tiefox-palette")?.remove();
    let box = doc.createElementNS(
      "http://www.w3.org/1999/xhtml",
      "div"
    );
    box.id = "tiefox-palette";
    box.setAttribute(
      "style",
      "position:fixed;inset:0;z-index:2147483647;background:rgba(0,0,0,.35);display:flex;align-items:flex-start;justify-content:center;padding-top:12vh"
    );
    let panel = doc.createElementNS("http://www.w3.org/1999/xhtml", "div");
    panel.setAttribute(
      "style",
      "width:min(560px,92vw);background:var(--arrowpanel-background,#fff);color:var(--arrowpanel-color,#111);border:1px solid var(--arrowpanel-border-color,#ccc);border-radius:10px;padding:10px;box-shadow:0 12px 40px rgba(0,0,0,.35)"
    );
    let input = doc.createElementNS("http://www.w3.org/1999/xhtml", "input");
    input.placeholder = "コマンドを検索（Escで閉じる）";
    input.setAttribute(
      "style",
      "width:100%;box-sizing:border-box;padding:8px;font-size:15px"
    );
    let list = doc.createElementNS("http://www.w3.org/1999/xhtml", "div");
    list.setAttribute("style", "max-height:50vh;overflow:auto;margin-top:8px");
    panel.append(input, list);
    box.append(panel);
    doc.documentElement.append(box);
    let commands = this.commands(win);
    let render = () => {
      list.textContent = "";
      let q = input.value.trim().toLowerCase();
      for (let cmd of commands.filter(
        c => !q || c.label.toLowerCase().includes(q)
      )) {
        let item = doc.createElementNS(
          "http://www.w3.org/1999/xhtml",
          "button"
        );
        item.textContent = cmd.label;
        item.setAttribute(
          "style",
          "display:block;width:100%;text-align:left;padding:8px;border:0;background:transparent;color:inherit;cursor:pointer"
        );
        item.addEventListener("click", async () => {
          box.remove();
          try {
            await cmd.run();
          } catch (e) {
            Services.prompt.alert(win, "TieFox", "失敗しました: " + e.message);
          }
        });
        list.append(item);
      }
    };
    input.addEventListener("input", render);
    input.addEventListener("keydown", event => {
      if (event.key == "Escape") {
        box.remove();
      } else if (
        event.key == "Enter" &&
        !event.isComposing &&
        event.keyCode !== 229
      ) {
        list.querySelector("button")?.click();
      }
    });
    box.addEventListener("click", event => {
      if (event.target == box) {
        box.remove();
      }
    });
    render();
    input.focus();
  },
};
