/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * TieShieldsPhase2: parent-process half of Phase 2.
 *
 *  - Farbling session seed: generated at startup, memory only, never
 *    written to disk/prefs/logs. Per-site/per-surface derivation is
 *    in TieShieldsFilters; the actual API wrapping is in the content
 *    child. Firefox's own Fingerprinting Protection stays on as the
 *    native layer underneath (canvas randomization, font visibility,
 *    hardwareConcurrency bucketing); farbling adds the Brave-style
 *    per-site/per-session variation FPP does not do, and the two do
 *    not fight because farbling only perturbs readback values FPP
 *    has already produced.
 *  - JSWindowActor pair ("TieShields") that hands each frame its
 *    config (site entry from TieShieldsStore, the single source of
 *    truth; cosmetic selectors; scriptlet code; farbling methods)
 *    and receives element-picker results and cosmetic/scriptlet
 *    counts back.
 *  - Filter subscriptions: user-added list URLs, fetched only after
 *    update consent, cached in the profile, refreshed every 5 hours
 *    (Brave's component interval). Parsed with TieShieldsFilters;
 *    only cosmetic/scriptlet rules are enforced natively, network
 *    rules stay with Tieblock/native engine (no double blocking).
 *  - CNAME uncloaking for the channel observer in TieShieldsStore:
 *    suspend, resolve canonical name, cancel if cloaked tracker.
 *    Skipped entirely when a proxy is in use (Tor included) so the
 *    lookup itself cannot leak outside the proxy.
 */

import { TieShieldsStore } from "moz-src:///browser/components/tieshields/TieShieldsStore.sys.mjs";
import { TieShieldsStats } from "moz-src:///browser/components/tieshields/TieShieldsStats.sys.mjs";
import {
  parseFilterList,
  cosmeticForHost,
  scriptletsForHost,
  scriptletCodeFor,
  isCloakedTracker,
} from "moz-src:///browser/components/tieshields/TieShieldsFilters.sys.mjs";

const PREF = {
  farbling: "tiefox.tieshields.farbling.enabled",
  cosmetic: "tiefox.tieshields.cosmetic.enabled",
  scriptlets: "tiefox.tieshields.scriptlets.enabled",
  cname: "tiefox.tieshields.cname.enabled",
  social: "tiefox.tieshields.social.enabled",
  adblockOnly: "tiefox.tieshields.adblockOnly",
  customFilters: "tiefox.tieshields.customFilters",
  subscriptions: "tiefox.tieshields.filterSubscriptions",
  customScriptlets: "tiefox.tieshields.customScriptlets",
  developerMode: "tiefox.tieshields.developerMode",
  updatesConsent: "tiefox.consent.updates",
};

// Social embed cosmetic selectors applied when the social toggle is
// on. Deliberately small and structural (embed iframes/widgets), not
// a copy of any upstream list.
const SOCIAL_SELECTORS = [
  'iframe[src*="facebook.com/plugins"]',
  'iframe[src*="platform.twitter.com"]',
  'iframe[src*="platform.linkedin.com"]',
  ".fb-like", ".fb-share-button", ".twitter-share-button",
  ".IN-widget", "[data-testid='tweet']",
];

let sessionSeed = null;
let actorRegistered = false;
let subscriptionRules = { cosmetic: [], scriptlets: [], network: 0 };
let subscriptionTimer = null;
const cnameCache = new Map(); // host -> { cloaked, expires }
const CNAME_CACHE_TTL_MS = 10 * 60 * 1000;

function getSessionSeed() {
  if (!sessionSeed) {
    let bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    sessionSeed = [...bytes]
      .map(b => b.toString(16).padStart(2, "0"))
      .join("");
  }
  return sessionSeed;
}

function prefBool(name, fallback) {
  try {
    return Services.prefs.getBoolPref(name, fallback);
  } catch {
    return fallback;
  }
}

function customRules() {
  let text = "";
  try {
    text = Services.prefs.getStringPref(PREF.customFilters, "");
  } catch {}
  return text ? parseFilterList(text) : { cosmetic: [], scriptlets: [] };
}

function allRules() {
  let custom = customRules();
  return {
    cosmetic: subscriptionRules.cosmetic.concat(custom.cosmetic),
    scriptlets: subscriptionRules.scriptlets.concat(custom.scriptlets),
  };
}

/**
 * Config for one frame. `frameURI`/`topURI` come from the parent's
 * own browsingContext, never from the child, so a compromised or
 * confused content process cannot ask for another site's config or
 * seed partition. The seed itself is only sent when farbling is
 * actually enabled for this site; the child derives per-surface
 * streams from it and never persists it.
 */
function configForFrame(frameURI, topURI, originAttributes) {
  let topSite = TieShieldsStore.siteKeyForURI(topURI);
  let entry = TieShieldsStore.getForSite(topSite);
  let adblockOnly = prefBool(PREF.adblockOnly, false);
  let enabled = entry.effectiveEnabled;
  let frameHost = frameURI?.host?.toLowerCase() || "";

  let cosmetic = { plain: [], procedural: [] };
  let scriptletCode = [];
  let unknownScriptlets = [];
  if (enabled && entry.preset !== "off") {
    let rules = allRules();
    if (prefBool(PREF.cosmetic, true) && entry.cosmetic !== false) {
      cosmetic = cosmeticForHost(rules.cosmetic, frameHost, {
        // Brave Standard: generic rules apply; Aggressive too. The
        // preset distinction is first-party network blocking, which
        // is Tieblock/native territory.
        includeGeneric: true,
      });
      // Element-picker rules for this site (single source of truth:
      // the store entry, shared with the panel and Tieblock export).
      for (let selector of entry.blockedElements || []) {
        cosmetic.plain.push(selector);
      }
      if (prefBool(PREF.social, false)) {
        cosmetic.plain.push(...SOCIAL_SELECTORS);
      }
    }
    if (prefBool(PREF.scriptlets, true) && entry.scriptlets !== false) {
      let developerMode = prefBool(PREF.developerMode, false);
      let userScriptlets = {};
      if (developerMode) {
        try {
          userScriptlets = JSON.parse(
            Services.prefs.getStringPref(PREF.customScriptlets, "{}")
          );
        } catch {}
      }
      for (let rule of scriptletsForHost(rules.scriptlets, frameHost)) {
        if (rule.name.startsWith("user-")) {
          // Custom scriptlets: local user code only, developer mode
          // required, name must end in .js like Brave's.
          let code = developerMode && userScriptlets[rule.name];
          if (code) {
            scriptletCode.push(String(code));
          } else {
            unknownScriptlets.push(rule.name);
          }
          continue;
        }
        let code = scriptletCodeFor(rule);
        if (code) {
          scriptletCode.push(code);
        } else {
          unknownScriptlets.push(rule.name);
        }
      }
    }
  }

  let farblingEnabled =
    enabled &&
    !adblockOnly &&
    entry.fingerprinting !== false &&
    prefBool(PREF.farbling, true);

  let partition = "";
  try {
    let oa = originAttributes || {};
    partition = `pb${oa.privateBrowsingId || 0}/uc${oa.userContextId || 0}`;
  } catch {}

  return {
    enabled,
    site: topSite,
    frameHost,
    preset: entry.preset,
    cosmetic,
    scriptletCode,
    unknownScriptlets,
    farbling: farblingEnabled
      ? {
          seed: getSessionSeed(),
          site: topSite || frameHost,
          partition,
          methods: entry.fpMethods,
        }
      : null,
    deAmpCanonical: enabled && prefBool("tiefox.tieshields.deamp.enabled", true),
  };
}

async function refreshSubscriptions() {
  if (!prefBool(PREF.updatesConsent, false)) {
    return; // no consent, no network: lists stay as cached/empty
  }
  let urls = [];
  try {
    urls = Services.prefs
      .getStringPref(PREF.subscriptions, "")
      .split(/[\s,]+/)
      .filter(u => /^https:\/\//i.test(u));
  } catch {}
  if (!urls.length) {
    subscriptionRules = { cosmetic: [], scriptlets: [], network: 0 };
    return;
  }
  let cosmetic = [];
  let scriptlets = [];
  let network = 0;
  for (let url of urls.slice(0, 32)) {
    try {
      let response = await fetch(url, {
        credentials: "omit",
        referrerPolicy: "no-referrer",
      });
      if (!response.ok) {
        console.error(
          `TieShields: filter subscription ${url} HTTP ${response.status}`
        );
        continue;
      }
      let text = await response.text();
      if (text.length > 16 * 1024 * 1024) {
        console.error(`TieShields: filter subscription ${url} too large`);
        continue;
      }
      let parsed = parseFilterList(text);
      cosmetic.push(...parsed.cosmetic);
      scriptlets.push(...parsed.scriptlets);
      network += parsed.network;
    } catch (e) {
      console.error(`TieShields: filter subscription ${url} failed`, e);
    }
  }
  subscriptionRules = { cosmetic, scriptlets, network };
}

export class TieShieldsParent extends JSWindowActorParent {
  receiveMessage(message) {
    let browsingContext = this.browsingContext;
    let frameURI = browsingContext?.currentWindowGlobal?.documentURI;
    let topContext = browsingContext?.top;
    let topURI = topContext?.currentWindowGlobal?.documentURI;
    switch (message.name) {
      case "TieShields:GetConfig": {
        if (!frameURI || !/^https?$/.test(frameURI.scheme)) {
          return null;
        }
        return configForFrame(
          frameURI,
          topURI || frameURI,
          browsingContext?.originAttributes
        );
      }
      case "TieShields:PickedElement": {
        let site = TieShieldsStore.siteKeyForURI(topURI || frameURI);
        let selector = message.data?.selector;
        if (
          site &&
          typeof selector === "string" &&
          selector.length > 0 &&
          selector.length <= 512 &&
          !/[{};]/.test(selector)
        ) {
          let entry = TieShieldsStore.getForSite(site);
          let blocked = new Set(entry.blockedElements || []);
          blocked.add(selector);
          TieShieldsStore.setForSite(
            site,
            { blockedElements: [...blocked].slice(0, 500) },
            "panel"
          );
        }
        return null;
      }
      case "TieShields:Counts": {
        try {
          let browser = topContext?.embedderElement;
          if (browser) {
            TieShieldsStats.recordExternal(browser, {
              blocked: 0,
              cosmetic: message.data?.cosmetic || 0,
              scriptlets: message.data?.scriptlets || 0,
            });
          }
        } catch (e) {
          console.error("TieShields: count report failed", e);
        }
        return null;
      }
      default:
        return null;
    }
  }
}

export const TieShieldsPhase2 = {
  init() {
    getSessionSeed();
    if (!actorRegistered) {
      ChromeUtils.registerWindowActor("TieShields", {
        parent: {
          esModuleURI:
            "moz-src:///browser/components/tieshields/TieShieldsPhase2.sys.mjs",
        },
        child: {
          esModuleURI:
            "moz-src:///browser/components/tieshields/TieShieldsContentChild.sys.mjs",
          events: {
            DOMDocElementInserted: {},
          },
        },
        matches: ["http://*/*", "https://*/*"],
        allFrames: true,
      });
      actorRegistered = true;
    }
    // Subscription refresh: once at startup (consent-gated inside),
    // then on Brave's 5-hour component interval, and whenever the
    // subscription list pref changes.
    refreshSubscriptions().catch(e =>
      console.error("TieShields: subscription refresh failed", e)
    );
    if (!subscriptionTimer) {
      subscriptionTimer = setInterval(
        () =>
          refreshSubscriptions().catch(e =>
            console.error("TieShields: subscription refresh failed", e)
          ),
        5 * 60 * 60 * 1000
      );
      Services.prefs.addObserver(PREF.subscriptions, () => {
        refreshSubscriptions().catch(e =>
          console.error("TieShields: subscription refresh failed", e)
        );
      });
    }
  },

  /**
   * CNAME uncloaking, called from TieShieldsStore's channel observer
   * for requests that look first-party (standard) or any third-party
   * request (aggressive). Returns true when the channel was taken
   * over (suspended pending DNS); the caller must not touch it then.
   * Fail-open on DNS error: a resolver hiccup must not break the web,
   * and the request is still subject to every other layer.
   */
  maybeUncloak(channel, requestHost, topSite, preset) {
    if (!prefBool(PREF.cname, true) || prefBool(PREF.adblockOnly, false)) {
      return false;
    }
    // Never resolve outside a proxy: with Tor or any proxy configured
    // for this channel, a direct DNS lookup would leak the host.
    try {
      if (channel.proxyInfo) {
        return false;
      }
    } catch {}
    let host = String(requestHost || "").toLowerCase();
    if (!host || host === topSite || /^\d+\.\d+\.\d+\.\d+$/.test(host)) {
      return false;
    }
    let cached = cnameCache.get(host);
    if (cached && cached.expires > Date.now()) {
      if (cached.cloaked) {
        try {
          channel.cancel(Cr.NS_BINDING_ABORTED);
        } catch {}
        return true;
      }
      return false;
    }
    let dns;
    try {
      dns = Cc["@mozilla.org/network/dns-service;1"].getService(
        Ci.nsIDNSService
      );
      channel.suspend();
    } catch {
      return false;
    }
    let resumed = false;
    let finish = cloaked => {
      cnameCache.set(host, {
        cloaked,
        expires: Date.now() + CNAME_CACHE_TTL_MS,
      });
      if (resumed) {
        return;
      }
      resumed = true;
      try {
        if (cloaked) {
          channel.cancel(Cr.NS_BINDING_ABORTED);
        }
      } catch {}
      try {
        channel.resume();
      } catch {}
    };
    // Hard cap: a hung resolver must not hang the page.
    let timer = setTimeout(() => finish(false), 3000);
    try {
      dns.asyncResolve(
        host,
        Ci.nsIDNSService.RESOLVE_TYPE_DEFAULT,
        Ci.nsIDNSService.RESOLVE_CANONICAL_NAME,
        null,
        {
          onLookupComplete(request, record, status) {
            clearTimeout(timer);
            let cloaked = false;
            try {
              if (Components.isSuccessCode(status) && record) {
                let canonical = record.canonicalName;
                cloaked =
                  canonical &&
                  canonical.toLowerCase() !== host &&
                  isCloakedTracker(canonical);
              }
            } catch {}
            finish(cloaked);
          },
        },
        Services.tm.mainThread
      );
    } catch (e) {
      clearTimeout(timer);
      finish(false);
    }
    return true;
  },

  // For diagnostics/tests. Never exposes the seed.
  getSubscriptionStats() {
    return {
      cosmetic: subscriptionRules.cosmetic.length,
      scriptlets: subscriptionRules.scriptlets.length,
      network: subscriptionRules.network,
      cnameCacheSize: cnameCache.size,
    };
  },
};
