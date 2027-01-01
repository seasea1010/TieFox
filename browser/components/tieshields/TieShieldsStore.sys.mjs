/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * TieShieldsStore is the single source of truth for TieShields state.
 *
 * The TieShields panel, the privacy settings UI and (in a later phase)
 * Tieblock Origin all read and write site state through this module;
 * none of them keeps a private copy. Tieblock talks to the browser
 * through the message schema documented in README.md in this
 * directory; `applyExternalUpdate` is the browser-side entry point
 * for that schema and validates every field before it touches state.
 *
 * Storage: one JSON string pref, so the whole model is inspectable in
 * about:config and survives profile backup like any other pref.
 * Keys are registrable domains (eTLD+1); subdomains inherit the
 * setting of their registrable domain, matching how the content
 * blocking allow list and cookie permissions are scoped.
 *
 * Model (version 1):
 * {
 *   version: 1,
 *   sites: {
 *     "example.com": {
 *       enabled: true|false,          // master per-site switch
 *       preset: "standard"|"aggressive"|"off",
 *       cookies: "default"|"block-third"|"block-all"|"allow-all",
 *       https: "default"|"upgrade"|"strict"|"dont-upgrade",
 *       scripts: true|false,          // block scripts on this site
 *       fingerprinting: true|false,   // block fingerprinting (default on)
 *       forget: true|false,           // clear site data when tab closes
 *       pausedUntil: 0,               // epoch ms, 0 = not paused
 *       updatedAt: 0,                 // epoch ms of last write
 *       source: "panel"|"settings"|"tieblock"
 *     }
 *   }
 * }
 *
 * Global defaults live in ordinary prefs (see firefox.js), not in
 * this JSON, so the existing Gecko mechanisms that read those prefs
 * (ETP, query stripping, GPC, HTTPS-First, referrer policy, the
 * ContentClassifier/adblock-rust engine) stay the enforcement layer.
 */

const PREF_SITE_SETTINGS = "tiefox.tieshields.siteSettings";
const PREF_ENABLED = "tiefox.tieshields.enabled";
export const TIESHIELDS_CHANGED_TOPIC = "tiefox-tieshields-changed";

const PRESETS = new Set(["standard", "aggressive", "off"]);
const COOKIE_MODES = new Set([
  "default",
  "block-third",
  "block-all",
  "allow-all",
]);
const HTTPS_MODES = new Set(["default", "upgrade", "strict", "dont-upgrade"]);
const SOURCES = new Set(["panel", "settings", "tieblock"]);

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  ContentBlockingAllowList:
    "resource://gre/modules/ContentBlockingAllowList.sys.mjs",
});

function sanitizeSiteEntry(raw) {
  if (!raw || typeof raw != "object") {
    return null;
  }
  let entry = {
    enabled: raw.enabled !== false,
    preset: PRESETS.has(raw.preset) ? raw.preset : "standard",
    cookies: COOKIE_MODES.has(raw.cookies) ? raw.cookies : "default",
    https: HTTPS_MODES.has(raw.https) ? raw.https : "default",
    scripts: raw.scripts === true,
    fingerprinting: raw.fingerprinting !== false,
    forget: raw.forget === true,
    pausedUntil:
      Number.isFinite(raw.pausedUntil) && raw.pausedUntil > 0
        ? Math.floor(raw.pausedUntil)
        : 0,
    updatedAt:
      Number.isFinite(raw.updatedAt) && raw.updatedAt > 0
        ? Math.floor(raw.updatedAt)
        : 0,
    source: SOURCES.has(raw.source) ? raw.source : "panel",
  };
  if (entry.preset == "off") {
    entry.enabled = false;
  }
  return entry;
}


// Conservative de-AMP / debounce unwrapping. Returns the canonical
// URL string or null. Only well-known redirector shapes whose target
// is carried in a query parameter, plus Google AMP cache URLs.
function unwrapRedirectorURL(uri) {
  let url;
  try {
    url = new URL(uri.spec);
  } catch {
    return null;
  }
  let host = url.hostname.toLowerCase();
  let paramTarget = name => {
    let value = url.searchParams.get(name);
    return value && /^https?:\/\//i.test(value) ? value : null;
  };
  if (
    (host === "l.facebook.com" || host === "lm.facebook.com") &&
    url.pathname.startsWith("/l.php")
  ) {
    return paramTarget("u");
  }
  if (host === "out.reddit.com" || host === "out.redditmail.com") {
    return paramTarget("url");
  }
  if (host === "steamcommunity.com" && url.pathname.startsWith("/linkfilter")) {
    return paramTarget("url");
  }
  if (host === "www.youtube.com" && url.pathname === "/redirect") {
    return paramTarget("q");
  }
  if (host === "www.google.com" && url.pathname.startsWith("/url")) {
    return paramTarget("q") || paramTarget("url");
  }
  let ampMatch =
    /^\/amp\/s\/(.+)$/.exec(url.pathname) ||
    (host.endsWith(".cdn.ampproject.org")
      ? /^\/c\/s\/(.+)$/.exec(url.pathname)
      : null);
  if (ampMatch) {
    // The captured tail becomes the new authority+path; only
    // accept a plain host[/path] shape so a crafted cache URL
    // cannot smuggle userinfo ("@evil") or backslashes into it.
    let tail = ampMatch[1];
    if (/^[a-z0-9.-]+(?::\d+)?(?:\/[^\s\\]*)?$/i.test(tail)) {
      return "https://" + tail + url.search;
    }
    return null;
  }
  // No blind "/amp/" suffix stripping: plenty of real pages live
  // under /amp/ paths, and Brave's de-AMP keys off the canonical
  // link, which a channel observer cannot see. AMP cache URLs
  // above are the unambiguous case.
  return null;
}

export const TieShieldsStore = {
  _cache: null,

  get globalEnabled() {
    return Services.prefs.getBoolPref(PREF_ENABLED, true);
  },

  set globalEnabled(value) {
    Services.prefs.setBoolPref(PREF_ENABLED, !!value);
    this._notify(null);
  },

  _load() {
    if (this._cache) {
      return this._cache;
    }
    let parsed = null;
    try {
      parsed = JSON.parse(
        Services.prefs.getStringPref(PREF_SITE_SETTINGS, "")
      );
    } catch (e) {
      parsed = null;
    }
    let sites = {};
    if (parsed && parsed.version == 1 && parsed.sites) {
      for (let [host, raw] of Object.entries(parsed.sites)) {
        let entry = sanitizeSiteEntry(raw);
        // Host keys are written by us or validated on external update;
        // still refuse anything that is not a plain hostname.
        if (entry && /^[a-z0-9.-]+$/i.test(host)) {
          sites[host.toLowerCase()] = entry;
        }
      }
    }
    this._cache = { version: 1, sites };
    return this._cache;
  },

  _save() {
    Services.prefs.setStringPref(
      PREF_SITE_SETTINGS,
      JSON.stringify(this._cache)
    );
  },

  _notify(site) {
    // Mirror the Tieblock wire snapshot into a pref on every change
    // so the built-in Tieblock (privileged built-in add-on) can read
    // current state without a private channel, and push updates
    // back through the update pref observed in init().
    try {
      Services.prefs.setStringPref(
        "tiefox.tieshields.tieblockState",
        JSON.stringify(this.exportForTieblock())
      );
    } catch {}
    Services.obs.notifyObservers(null, TIESHIELDS_CHANGED_TOPIC, site || "");
  },

  _initialized: false,

  /**
   * Browser-side enforcement for modes Gecko has no per-site switch
   * for, plus the Tieblock bridge:
   *  - https "strict": http document/subresource loads for the site
   *    are upgraded to https at the channel level; if the upgrade
   *    cannot be applied the load is cancelled, never sent plain.
   *  - preset "aggressive": third-party requests from the site lose
   *    their Cookie and Referer headers (in addition to the ETP /
   *    allow-list handling in applyToBrowser).
   *  - Tieblock updates arrive as JSON in
   *    tiefox.tieshields.tieblockUpdate and are validated by
   *    applyExternalUpdate, then cleared.
   */
  init() {
    if (this._initialized) {
      return;
    }
    try {
      Services.prefs.setStringPref(
        "tiefox.tieshields.tieblockState",
        JSON.stringify(this.exportForTieblock())
      );
    } catch {}
    let applyingTieblockUpdate = false;
    Services.prefs.addObserver("tiefox.tieshields.tieblockUpdate", {
      observe: () => {
        if (applyingTieblockUpdate) {
          return;
        }
        let raw = "";
        try {
          raw = Services.prefs.getStringPref(
            "tiefox.tieshields.tieblockUpdate",
            ""
          );
        } catch {}
        if (!raw) {
          return;
        }
        applyingTieblockUpdate = true;
        try {
          Services.prefs.setStringPref(
            "tiefox.tieshields.tieblockUpdate",
            ""
          );
          this.applyExternalUpdate(JSON.parse(raw));
        } catch (e) {
          console.error("TieShields: Tieblock update rejected", e);
        } finally {
          applyingTieblockUpdate = false;
        }
      },
    });
    // The JSON pref is inspectable/editable in about:config and
    // may be changed by Sync; without invalidation the in-memory
    // cache would silently overwrite such changes on next save.
    // Our own _save() also fires this: dropping the cache and
    // re-reading the pref we just wrote is harmless.
    Services.prefs.addObserver(PREF_SITE_SETTINGS, {
      observe: () => {
        this._cache = null;
      },
    });
    this._schedulePauseExpiry();
    Services.obs.addObserver(
      {
        observe: subject => {
          try {
            this._enforceChannel(subject);
          } catch (e) {
            console.error("TieShields: channel enforcement failed", e);
          }
        },
      },
      "http-on-modify-request"
    );
    // Flag only after observers are registered: retryable on failure.
    this._initialized = true;
  },

  _pauseTimer: null,

  // A pause must end: when pausedUntil passes, re-apply site state
  // to open tabs (the allow-list entry added while paused would
  // otherwise stay until the next navigation).
  _schedulePauseExpiry() {
    if (this._pauseTimer) {
      clearTimeout(this._pauseTimer);
      this._pauseTimer = null;
    }
    let next = Infinity;
    for (let entry of this.listSites()) {
      if (entry.pausedUntil > Date.now()) {
        next = Math.min(next, entry.pausedUntil);
      }
    }
    if (!Number.isFinite(next)) {
      return;
    }
    this._pauseTimer = setTimeout(
      () => {
        this._pauseTimer = null;
        try {
          const windows = Services.wm.getEnumerator("navigator:browser");
          while (windows.hasMoreElements()) {
            const win = windows.getNext();
            for (const browser of win.gBrowser?.browsers || []) {
              this.applyToBrowser(browser);
            }
          }
        } catch (e) {
          console.error("TieShields: pause expiry re-apply failed", e);
        }
        this._notify(null);
        this._schedulePauseExpiry();
      },
      Math.max(0, next - Date.now()) + 50
    );
  },

  _enforceChannel(subject) {
    let channel;
    try {
      channel = subject.QueryInterface(Ci.nsIHttpChannel);
    } catch {
      return;
    }
    const uri = channel.URI;
    if (!uri || !/^https?$/.test(uri.scheme)) {
      return;
    }
    const site = this.siteKeyForHost(uri.host);
    if (!site) {
      return;
    }
    // Strict HTTPS is keyed by the destination site; aggressive
    // header stripping is keyed by the top-level site.
    const dest = this.getForSite(site);
    if (
      uri.scheme === "http" &&
      dest.effectiveEnabled &&
      (dest.https === "strict" || dest.https === "upgrade")
    ) {
      try {
        const upgraded = uri.clone();
        upgraded.scheme = "https";
        if (upgraded.port === 80) {
          upgraded.port = -1;
        }
        channel.redirectTo(upgraded);
      } catch {
        try {
          channel.cancel(Cr.NS_BINDING_ABORTED);
        } catch {}
      }
      return;
    }
    // De-AMP / debounce (Brave Shields parity), top-level only:
    // unwrap known redirectors and AMP cache URLs to the canonical
    // page before the request leaves. Conservative list only.
    try {
      let isDocument =
        channel.loadInfo?.externalContentPolicyType ===
        Ci.nsIContentPolicy.TYPE_DOCUMENT;
      if (isDocument && dest.effectiveEnabled) {
        let unwrapped = unwrapRedirectorURL(uri);
        if (unwrapped && unwrapped !== uri.spec) {
          channel.redirectTo(Services.io.newURI(unwrapped));
          return;
        }
      }
    } catch (e) {
      console.error("TieShields: de-AMP/debounce failed", e);
    }
    let topHost = null;
    try {
      topHost =
        channel.loadInfo?.browsingContext?.top?.currentWindowGlobal
          ?.documentURI?.host ||
        channel.loadInfo?.loadingPrincipal?.URI?.host;
    } catch {}
    if (!topHost) {
      return;
    }
    const topSite = this.siteKeyForHost(topHost);
    if (!topSite || topSite === site) {
      return; // first-party
    }
    const top = this.getForSite(topSite);
    if (!top.effectiveEnabled) {
      return;
    }
    // Cookie "block-third" has no per-site permission in Gecko;
    // enforce it here by stripping Cookie on third-party requests.
    if (top.preset === "aggressive" || top.cookies === "block-third") {
      try {
        channel.setRequestHeader("Cookie", "", false);
      } catch {}
    }
    if (top.preset === "aggressive") {
      try {
        channel.setRequestHeader("Referer", "", false);
      } catch {}
    }
  },

  /**
   * Registrable domain (eTLD+1) for a host or URI, or null for
   * about:/file:/IP-literal style hosts we do not key settings by.
   * IP literals key by themselves so a LAN device can still be
   * excepted.
   */
  siteKeyForHost(host) {
    if (!host) {
      return null;
    }
    host = host.toLowerCase().replace(/\.$/, "");
    if (/^\d+\.\d+\.\d+\.\d+$/.test(host) || host.includes(":")) {
      return host;
    }
    try {
      let etld = Cc["@mozilla.org/network/effective-tld-service;1"].getService(
        Ci.nsIEffectiveTLDService
      );
      return etld.getBaseDomainFromHost(host, 0);
    } catch (e) {
      return host;
    }
  },

  siteKeyForURI(uri) {
    if (!uri || !/^https?$/.test(uri.scheme)) {
      return null;
    }
    return this.siteKeyForHost(uri.host);
  },

  /** Effective entry for a site key, with defaults filled in. */
  getForSite(site) {
    let stored = site ? this._load().sites[site] : null;
    let entry = sanitizeSiteEntry(stored) || sanitizeSiteEntry({});
    entry.site = site;
    entry.isDefault = !stored;
    entry.paused = entry.pausedUntil > Date.now();
    entry.effectiveEnabled =
      this.globalEnabled && entry.enabled && !entry.paused;
    return entry;
  },

  getForURI(uri) {
    return this.getForSite(this.siteKeyForURI(uri));
  },

  /**
   * Merge a partial update into a site's entry. Returns the new
   * effective entry, or null when the site key is unusable.
   */
  setForSite(site, update, source = "panel") {
    if (!site || !/^[a-z0-9.:-]+$/i.test(site)) {
      return null;
    }
    site = site.toLowerCase();
    // A pause is temporary by definition: cap at 24h so a stale or
    // externally supplied far-future timestamp cannot become an
    // indefinite shields-off.
    if (update && Number.isFinite(update.pausedUntil)) {
      update = {
        ...update,
        pausedUntil: Math.min(
          update.pausedUntil,
          Date.now() + 24 * 60 * 60 * 1000
        ),
      };
    }
    let data = this._load();
    let raw = {
      ...(data.sites[site] || {}),
      ...(update || {}),
      updatedAt: Date.now(),
      source: SOURCES.has(source) ? source : "panel",
    };
    // Turning the master switch back on must actually turn shields
    // on: a stored preset "off" (from the ads dropdown) otherwise
    // forces enabled=false in sanitizeSiteEntry and the panel
    // toggle looks dead. An explicit preset in the same update
    // still wins.
    if (
      update?.enabled === true &&
      !("preset" in update) &&
      raw.preset == "off"
    ) {
      raw.preset = "standard";
    }
    let merged = sanitizeSiteEntry(raw);
    // A site back at pure defaults leaves no trace in the store.
    let isDefault =
      merged.enabled &&
      merged.preset == "standard" &&
      merged.cookies == "default" &&
      merged.https == "default" &&
      !merged.scripts &&
      merged.fingerprinting &&
      !merged.forget &&
      !merged.pausedUntil;
    if (isDefault) {
      delete data.sites[site];
    } else {
      data.sites[site] = merged;
    }
    this._save();
    this._notify(site);
    this._schedulePauseExpiry();
    return this.getForSite(site);
  },

  clearSite(site) {
    let data = this._load();
    if (site && data.sites[site]) {
      delete data.sites[site];
      this._save();
      this._notify(site);
    }
  },

  listSites() {
    return Object.keys(this._load().sites)
      .sort()
      .map(site => this.getForSite(site));
  },

  /**
   * Apply a site's entry to the real Gecko mechanisms for the
   * document currently loaded in `browser`:
   *  - shields off / paused  -> content blocking allow list
   *    (the same permission the protections panel toggle uses)
   *  - cookie mode           -> "cookie" site permission
   *  - https dont-upgrade    -> "https-only-load-insecure" permission
   * Aggressive preset and per-site strict HTTPS are enforced at
   * the channel level in init()/_enforceChannel, and mirrored to
   * Tieblock through the tieblockState pref.
   */
  applyToBrowser(browser) {
    if (!browser?.currentURI) {
      return null;
    }
    let entry = this.getForURI(browser.currentURI);
    if (!entry.site) {
      return entry;
    }
    try {
      if (lazy.ContentBlockingAllowList.canHandle(browser)) {
        if (entry.effectiveEnabled) {
          lazy.ContentBlockingAllowList.remove(browser);
        } else {
          lazy.ContentBlockingAllowList.add(browser);
        }
      }
    } catch (e) {
      console.error("TieShields: allow list apply failed", e);
    }
    // Script blocking is a per-docshell flag in Gecko (there is no
    // per-site "javascript" permission); the panel reapplies it on
    // every top-level navigation, and toggling reloads the page.
    try {
      if (browser.docShell) {
        browser.docShell.allowJavascript = !(
          entry.effectiveEnabled && entry.scripts
        );
      }
    } catch (e) {
      console.error("TieShields: script blocking apply failed", e);
    }
    // Fingerprinting: fingerprintingProtection has no per-site
    // exception in Gecko, so the per-site off switch exempts the
    // site from resistFingerprinting (the stronger, opt-in layer)
    // and is recorded for Tieblock; it does not fake an FPP
    // exception that Gecko cannot express.
    try {
      let pref = "privacy.resistFingerprinting.exemptedDomains";
      let exempted = Services.prefs
        .getStringPref(pref, "")
        .split(",")
        .map(d => d.trim())
        .filter(Boolean);
      // Shields down means down: the fingerprinting exemption
      // applies whenever the user turned fingerprinting off OR
      // shields are off for the site. (Previously shields-off
      // removed the exemption, so resistFingerprinting kept
      // applying to a site the user had fully excepted.)
      // Only for sites with a stored entry, so turning shields
      // off globally cannot grow the exemption pref with every
      // site ever visited.
      let wantExempt =
        !entry.isDefault &&
        (!entry.effectiveEnabled || !entry.fingerprinting);
      let has = exempted.includes(entry.site);
      if (wantExempt && !has) {
        exempted.push(entry.site);
        Services.prefs.setStringPref(pref, exempted.join(","));
      } else if (!wantExempt && has) {
        Services.prefs.setStringPref(
          pref,
          exempted.filter(d => d != entry.site).join(",")
        );
      }
    } catch (e) {
      console.error("TieShields: fingerprinting apply failed", e);
    }
    let principal = browser.contentPrincipal;
    if (principal?.isContentPrincipal) {
      // Shields down restores the defaults for the permission-
      // backed modes too: a stored block-all cookie mode must not
      // keep breaking a site after the user turned shields off
      // for it (the panel's own "try shields down" advice).
      // Turning shields back on reapplies the stored modes.
      let cookieMode = entry.effectiveEnabled ? entry.cookies : "default";
      let httpsMode = entry.effectiveEnabled ? entry.https : "default";
      try {
        if (cookieMode == "block-all") {
          Services.perms.addFromPrincipal(
            principal,
            "cookie",
            Services.perms.DENY_ACTION
          );
        } else if (cookieMode == "allow-all") {
          Services.perms.addFromPrincipal(
            principal,
            "cookie",
            Services.perms.ALLOW_ACTION
          );
        } else if (cookieMode == "default") {
          Services.perms.removeFromPrincipal(principal, "cookie");
        }
        // "block-third" is the global default behaviour
        // (cookieBehavior=5, partition foreign); there is no
        // per-site permission that tightens only third parties,
        // so it intentionally leaves the permission untouched.
        if (httpsMode == "dont-upgrade") {
          Services.perms.addFromPrincipal(
            principal,
            "https-only-load-insecure",
            Services.perms.ALLOW_ACTION
          );
        } else if (httpsMode == "default" || httpsMode == "upgrade") {
          Services.perms.removeFromPrincipal(
            principal,
            "https-only-load-insecure"
          );
        }
      } catch (e) {
        console.error("TieShields: site permission apply failed", e);
      }
    }
    return entry;
  },

  /** Snapshot in the Tieblock wire format (see README.md). */
  exportForTieblock() {
    return {
      type: "tiefox.tieshields.state",
      version: 1,
      globalEnabled: this.globalEnabled,
      updatesConsent: Services.prefs.getBoolPref(
        "tiefox.consent.updates",
        false
      ),
      sites: this.listSites().map(
        ({
          site,
          enabled,
          preset,
          cookies,
          https,
          scripts,
          fingerprinting,
          forget,
          pausedUntil,
        }) => ({
          site,
          enabled,
          preset,
          cookies,
          https,
          scripts,
          fingerprinting,
          forget,
          pausedUntil,
        })
      ),
    };
  },

  /**
   * Entry point for Tieblock -> browser updates. The caller is
   * responsible for checking sender.id against the Tieblock
   * extension id before calling this (Firefox does not enforce
   * externally_connectable ids); this function validates the
   * payload itself and rejects anything outside the schema.
   */
  applyExternalUpdate(message) {
    if (
      !message ||
      message.type != "tiefox.tieshields.update" ||
      message.version != 1 ||
      typeof message.site != "string"
    ) {
      return { ok: false, error: "bad-schema" };
    }
    let site = this.siteKeyForHost(message.site);
    if (!site || site != message.site.toLowerCase()) {
      return { ok: false, error: "bad-site" };
    }
    let update = {};
    for (let key of [
      "enabled",
      "preset",
      "cookies",
      "https",
      "scripts",
      "fingerprinting",
      "forget",
      "pausedUntil",
    ]) {
      if (key in message) {
        update[key] = message[key];
      }
    }
    let entry = this.setForSite(site, update, "tieblock");
    return entry ? { ok: true, entry } : { ok: false, error: "rejected" };
  },
};
