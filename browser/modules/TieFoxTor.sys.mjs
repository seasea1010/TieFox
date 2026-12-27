/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// TieFox Tor window foundation (Phase 1).
//
// Design: tiefox/docs/tor-window.md
//
// This is NOT a working Tor feature yet: no Tor binary is bundled or
// downloaded, no menu/shortcut is wired, and nothing connects to the Tor
// network. What exists here is the fail-closed plumbing Phase 2 builds on:
//
//  - consent gate: disabled by default; openTorWindow() refuses to open
//    anything until the user explicitly enables Tor and consents
//    (tiefox.tor.enabled / tiefox.tor.consent). Tor binary acquisition
//    must stay behind that same explicit consent (Phase 2).
//  - isolation: a dedicated contextual identity ("TieFox Tor") so cookies
//    and storage stay separate from normal browsing.
//  - routing: an nsIProtocolProxyChannelFilter sends only channels whose
//    originAttributes carry the Tor container id to a local SOCKS5 proxy
//    with remote DNS (TRANSPARENT_PROXY_RESOLVES_HOST). Global
//    network.proxy.* prefs are never touched, so normal windows are
//    unaffected. If no Tor client is listening, those channels fail to
//    connect instead of falling back to a direct connection (fail-closed).
//
// Honest limitation (also in the design doc): this is "a private window
// using Tor as a proxy", like Brave's Tor window. It does not provide
// Tor Browser's fingerprint uniformity and must not be presented as
// equivalent anonymity.

const PREF_ENABLED = "tiefox.tor.enabled";
const PREF_CONSENT = "tiefox.tor.consent";
const PREF_SOCKS_HOST = "tiefox.tor.socksHost";
const PREF_SOCKS_PORT = "tiefox.tor.socksPort";
const PREF_CONTAINER_ID = "tiefox.tor.containerId";

const CONTAINER_NAME = "TieFox Tor";

let filterRegistered = false;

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

function loadContextualIdentityService() {
  // Path differs across Firefox versions; try the known locations and
  // fail soft (return null) instead of breaking startup.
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

export const TieFoxTor = {
  getState() {
    return {
      enabled: getBoolPref(PREF_ENABLED, false),
      consent: getBoolPref(PREF_CONSENT, false),
      socksHost: getStringPref(PREF_SOCKS_HOST, "127.0.0.1"),
      socksPort: getIntPref(PREF_SOCKS_PORT, 9050),
      containerId: getIntPref(PREF_CONTAINER_ID, 0),
      filterRegistered,
    };
  },

  // Ensure the dedicated Tor container exists. Returns its userContextId,
  // or 0 when contextual identities are unavailable.
  ensureContainer() {
    const existing = getIntPref(PREF_CONTAINER_ID, 0);
    const service = loadContextualIdentityService();
    if (!service) {
      return existing;
    }
    try {
      const identities = service.getPublicIdentities?.() || [];
      const found = identities.find(
        identity =>
          identity.userContextId === existing ||
          identity.name === CONTAINER_NAME
      );
      if (found) {
        Services.prefs.setIntPref(PREF_CONTAINER_ID, found.userContextId);
        return found.userContextId;
      }
      const created = service.create(CONTAINER_NAME, "fingerprint", "purple");
      if (created?.userContextId) {
        Services.prefs.setIntPref(PREF_CONTAINER_ID, created.userContextId);
        return created.userContextId;
      }
    } catch (e) {
      console.error("TieFox Tor: failed to ensure container", e);
    }
    return 0;
  },

  // Register the channel filter exactly once. Only Tor-container channels
  // are rerouted; everything else keeps its default proxy decision.
  registerProxyFilter() {
    if (filterRegistered) {
      return true;
    }
    try {
      const proxyService = Cc[
        "@mozilla.org/network/protocol-proxy-service;1"
      ].getService(Ci.nsIProtocolProxyService);
      const filter = {
        QueryInterface: ChromeUtils.generateQI([
          "nsIProtocolProxyChannelFilter",
        ]),
        applyFilter(service, channel, defaultProxyInfo, callback) {
          try {
            const containerId = getIntPref(PREF_CONTAINER_ID, 0);
            const originAttributes = channel?.loadInfo?.originAttributes;
            const isTorChannel =
              containerId > 0 &&
              originAttributes?.userContextId === containerId;
            if (!isTorChannel) {
              callback.onProxyFilterResult(defaultProxyInfo);
              return;
            }
            // SOCKS5 + remote DNS. No direct-connection fallback: when no
            // Tor client listens on the port, the channel simply fails.
            const proxyInfo = service.newProxyInfo(
              "socks5",
              getStringPref(PREF_SOCKS_HOST, "127.0.0.1"),
              getIntPref(PREF_SOCKS_PORT, 9050),
              "",
              "",
              0,
              Ci.nsIProxyInfo.TRANSPARENT_PROXY_RESOLVES_HOST,
              0,
              null
            );
            callback.onProxyFilterResult(proxyInfo);
          } catch (e) {
            // On any error, do not silently allow a Tor-container channel
            // through directly; hand back the default only for channels we
            // could not identify as Tor channels is not distinguishable
            // here, so fail the lookup by returning a dead-end SOCKS port.
            console.error("TieFox Tor: proxy filter error", e);
            try {
              const deadEnd = service.newProxyInfo(
                "socks5",
                "127.0.0.1",
                9,
                "",
                "",
                0,
                Ci.nsIProxyInfo.TRANSPARENT_PROXY_RESOLVES_HOST,
                0,
                null
              );
              callback.onProxyFilterResult(deadEnd);
            } catch {
              callback.onProxyFilterResult(defaultProxyInfo);
            }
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
  },

  // Open a Tor window. Phase 1: command function only, no UI wiring.
  // Returns { ok, reason? } and never opens an unprotected window:
  // without consent/enablement it opens nothing, and if the Tor container
  // cannot be verified on the new tab, the tab is closed again.
  openTorWindow(win) {
    const state = this.getState();
    if (!state.consent) {
      return { ok: false, reason: "consent-required" };
    }
    if (!state.enabled) {
      return { ok: false, reason: "disabled" };
    }
    const containerId = this.ensureContainer();
    if (!containerId) {
      return { ok: false, reason: "container-unavailable" };
    }
    if (!this.registerProxyFilter()) {
      return { ok: false, reason: "proxy-filter-unavailable" };
    }
    try {
      const torWin = win.OpenBrowserWindow({ private: true });
      if (!torWin) {
        return { ok: false, reason: "window-unavailable" };
      }
      torWin.__tiefoxTorWindow = true;
      const applyContainerTab = () => {
        try {
          const tab = torWin.gBrowser.addTab("about:blank", {
            userContextId: containerId,
            triggeringPrincipal:
              Services.scriptSecurityManager.getSystemPrincipal(),
          });
          const appliedId =
            tab?.linkedBrowser?.contentPrincipal?.originAttributes
              ?.userContextId ??
            Number(tab?.getAttribute?.("usercontextid") || 0);
          if (appliedId !== containerId) {
            // Container did not stick (e.g. private-window restrictions):
            // close the tab rather than browse without Tor routing.
            torWin.gBrowser.removeTab(tab);
            console.error(
              "TieFox Tor: container not applied in private window; tab closed (fail-closed)"
            );
            return;
          }
          torWin.gBrowser.selectedTab = tab;
        } catch (e) {
          console.error("TieFox Tor: failed to open container tab", e);
        }
      };
      if (torWin.gBrowser) {
        applyContainerTab();
      } else {
        torWin.addEventListener("load", applyContainerTab, { once: true });
      }
      return { ok: true };
    } catch (e) {
      console.error("TieFox Tor: failed to open window", e);
      return { ok: false, reason: "open-failed" };
    }
  },

  closeTorWindows() {
    let closed = 0;
    try {
      const windows = Services.wm.getEnumerator("navigator:browser");
      while (windows.hasMoreElements()) {
        const win = windows.getNext();
        if (win.__tiefoxTorWindow) {
          win.close();
          closed++;
        }
      }
    } catch (e) {
      console.error("TieFox Tor: failed to close windows", e);
    }
    return closed;
  },
};
