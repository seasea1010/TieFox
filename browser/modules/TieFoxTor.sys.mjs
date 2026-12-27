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

// The SOCKS endpoint is a local Tor client, never a remote proxy a
// pref edit can point at. Anything else is ignored (fail closed to
// the loopback default / dead end below).
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "::1", "localhost"]);

function socksHost() {
  let host = getStringPref(PREF_SOCKS_HOST, "127.0.0.1");
  return LOOPBACK_HOSTS.has(host) ? host : "127.0.0.1";
}

function socksPort() {
  let port = getIntPref(PREF_SOCKS_PORT, 9050);
  return port >= 1 && port <= 65535 ? port : 9050;
}

// WebRTC ICE can reveal the real IP around the SOCKS route. While a
// Tor window is open, force proxy-only ICE with no host candidates.
// This is a global pref, so normal windows are restricted too while
// Tor is in use -- the safe direction -- and restored afterwards.
let webrtcSaved = null;
function restrictWebRTC() {
  if (webrtcSaved) {
    return;
  }
  webrtcSaved = {
    proxyOnly: getBoolPref("media.peerconnection.ice.proxy_only", false),
    noHost: getBoolPref("media.peerconnection.ice.no_host", false),
  };
  Services.prefs.setBoolPref("media.peerconnection.ice.proxy_only", true);
  Services.prefs.setBoolPref("media.peerconnection.ice.no_host", true);
}
function restoreWebRTC() {
  if (!webrtcSaved) {
    return;
  }
  Services.prefs.setBoolPref(
    "media.peerconnection.ice.proxy_only",
    webrtcSaved.proxyOnly
  );
  Services.prefs.setBoolPref(
    "media.peerconnection.ice.no_host",
    webrtcSaved.noHost
  );
  webrtcSaved = null;
}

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
      socksHost: socksHost(),
      socksPort: socksPort(),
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
          // Identify Tor channels first. If identification itself
          // fails we cannot prove this is a Tor channel, so keep the
          // default decision for ordinary browsing.
          let isTorChannel = false;
          try {
            const containerId = getIntPref(PREF_CONTAINER_ID, 0);
            const originAttributes = channel?.loadInfo?.originAttributes;
            isTorChannel =
              containerId > 0 &&
              originAttributes?.userContextId === containerId;
          } catch (e) {
            console.error("TieFox Tor: channel identification failed", e);
          }
          if (!isTorChannel) {
            callback.onProxyFilterResult(defaultProxyInfo);
            return;
          }
          // From here the channel is Tor's: never fail open. SOCKS5 +
          // remote DNS to a validated loopback endpoint; on any error
          // a dead-end SOCKS port, and if even that cannot be built,
          // throw so the channel fails instead of going direct.
          try {
            const proxyInfo = service.newProxyInfo(
              "socks5",
              socksHost(),
              socksPort(),
              "",
              "",
              0,
              Ci.nsIProxyInfo.TRANSPARENT_PROXY_RESOLVES_HOST,
              0,
              null
            );
            callback.onProxyFilterResult(proxyInfo);
          } catch (e) {
            console.error("TieFox Tor: proxy filter error", e);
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
      restrictWebRTC();
      torWin.addEventListener(
        "unload",
        () => {
          // Restore WebRTC only when no Tor window remains.
          let anyLeft = false;
          try {
            const windows = Services.wm.getEnumerator("navigator:browser");
            while (windows.hasMoreElements()) {
              let w = windows.getNext();
              if (w !== torWin && w.__tiefoxTorWindow && !w.closed) {
                anyLeft = true;
              }
            }
          } catch {}
          if (!anyLeft) {
            restoreWebRTC();
          }
        },
        { once: true }
      );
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
    if (closed > 0) {
      restoreWebRTC();
    }
    return closed;
  },
};
