/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// TieFox site access restriction.
// The user lists domains in settings; those domains and every subdomain
// cannot be opened. The default list is empty: nothing is restricted
// until the user adds a domain themselves. There is no bypass button on
// the blocked page -- removing the domain in settings is the only way.
// All http/https requests (documents, frames, subresources, fetch,
// websockets) to a restricted domain are cancelled, so the restriction
// cannot be walked around through an iframe or a reader/fetch proxy.

import { TieFoxEasterEggs } from "resource:///modules/TieFoxEasterEggs.sys.mjs";

export const PREF_DOMAINS = "tiefox.siteRestriction.domains";
const PREF_LAST_BLOCKED = "tiefox.siteRestriction.lastBlockedHost";

// Normalize one user-entered entry to a bare ASCII host, or null when it
// is not a plausible domain. Accepts pasted URLs ("https://x.example/p")
// and wildcard spellings ("*.example.com") for convenience.
// Canonical form for IP literals, so equivalent spellings compare
// equal: IPv6 compression variants ([0:0::1] vs ::1) and IPv4
// alternate forms (0x7f000001, 2130706433, 0177.0.0.1) that the
// URL parser -- and therefore the browser's own host parsing --
// canonicalizes to dotted decimal. Returns null when not an IP.
function canonicalIpLiteral(value) {
  try {
    let host = new URL("http://[" + value + "]/").hostname;
    if (host) {
      return host.replace(/^\[(.*)\]$/, "$1");
    }
  } catch {}
  if (/^[0-9a-fx.]+$/i.test(value)) {
    try {
      let host = new URL("http://" + value + "/").hostname;
      if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
        return host;
      }
    } catch {}
  }
  return null;
}

export function normalizeDomain(input) {
  if (typeof input !== "string") {
    return null;
  }
  let value = input.trim().toLowerCase();
  if (!value) {
    return null;
  }
  value = value.replace(/^[a-z][a-z0-9+.-]*:\/\//, "");
  value = value.split(/[/?#]/)[0];
  value = value.split("@").pop();
  // Bracketed IPv6 literal, optionally with a port: [::1]:8080
  const v6 = /^\[([0-9a-f:]+)\](?::\d+)?$/.exec(value);
  if (v6) {
    return canonicalIpLiteral(v6[1]);
  }
  if (/^[0-9a-f]*:[0-9a-f:]+$/.test(value) && value.includes("::")) {
    return canonicalIpLiteral(value); // bare IPv6 literal
  }
  value = value.replace(/:\d+$/, "");
  value = value.replace(/^\*\./, "").replace(/^\.+/, "").replace(/\.+$/, "");
  if (!value || value.includes(" ") || value.includes("_")) {
    return null;
  }
  // Convert internationalized names to punycode when the IDN service is
  // available (in-browser); plain ASCII passes through unchanged.
  try {
    const idn = globalThis.Services?.idn;
    if (idn && /[^\x00-\x7f]/.test(value)) {
      value = idn.convertUTF8toACE(value);
    }
  } catch {
    return null;
  }
  const labels = value.split(".");
  // IPv4 literals (including alternate spellings) are allowed as
  // exact hosts, in canonical dotted-decimal form.
  let ip = canonicalIpLiteral(value);
  if (ip && ip.includes(".")) {
    return ip;
  }
  if (
    labels.length === 4 &&
    labels.every(l => /^\d{1,3}$/.test(l) && Number(l) <= 255)
  ) {
    return value;
  }
  for (const label of labels) {
    if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(label) || label.length > 63) {
      return null;
    }
  }
  if (/^\d+$/.test(labels[labels.length - 1])) {
    return null; // numeric TLD / malformed IP
  }
  // Single-label intranet names (e.g. "nas") are allowed.
  return value;
}

export function parseDomainList(raw) {
  const domains = [];
  const invalid = [];
  for (const part of String(raw || "").split(/[\s,;]+/)) {
    if (!part.trim()) {
      continue;
    }
    const normalized = normalizeDomain(part);
    if (normalized) {
      if (!domains.includes(normalized)) {
        domains.push(normalized);
      }
    } else {
      invalid.push(part.trim());
    }
  }
  return { domains, invalid };
}

export function isHostRestricted(host, domains) {
  if (!host || !domains?.length) {
    return false;
  }
  let normalizedHost = String(host)
    .toLowerCase()
    .replace(/^\[(.*)\]$/, "$1")
    .replace(/\.+$/, "");
  if (normalizedHost.includes(":") || /^[0-9a-fx.]+$/i.test(normalizedHost)) {
    normalizedHost = canonicalIpLiteral(normalizedHost) || normalizedHost;
  }
  return domains.some(domain => {
    if (normalizedHost === domain) {
      return true;
    }
    // IP literals match exactly; suffix matching would also block
    // unrelated hosts that merely end in the address text.
    if (/^[0-9.]+$/.test(domain) || domain.includes(":")) {
      return false;
    }
    return normalizedHost.endsWith("." + domain);
  });
}

let cachedDomains = null;

function loadDomains() {
  try {
    const raw =
      globalThis.Services?.prefs?.getStringPref(PREF_DOMAINS, "") || "";
    cachedDomains = parseDomainList(raw).domains;
  } catch {
    cachedDomains = [];
  }
  return cachedDomains;
}

export const TieFoxSiteRestriction = {
  _initialized: false,

  getDomains() {
    return cachedDomains ?? loadDomains();
  },

  setDomains(domains) {
    const { domains: valid, invalid } = parseDomainList(
      Array.isArray(domains) ? domains.join("\n") : domains
    );
    globalThis.Services.prefs.setStringPref(PREF_DOMAINS, valid.join("\n"));
    cachedDomains = valid;
    return { domains: valid, invalid };
  },

  isRestrictedHost(host) {
    return isHostRestricted(host, this.getDomains());
  },

  init() {
    if (this._initialized || !globalThis.Services?.obs) {
      return;
    }
    loadDomains();
    globalThis.Services.prefs.addObserver(PREF_DOMAINS, {
      observe: () => {
        loadDomains();
        // Adding a domain must also stop tabs that are already open
        // on it, not only future navigations.
        this.sweepOpenTabs();
      },
    });
    globalThis.Services.obs.addObserver(this, "http-on-modify-request");
    // Flag only after the observers are really registered, so a
    // failure leaves init() retryable (BUGCHECK15 fail-open fix).
    this._initialized = true;
    this.sweepOpenTabs();
  },

  // Navigate every open tab currently showing a restricted host to
  // the blocked page. Covers http/https/ftp/ftps documents; IP
  // literals match exactly (a domain entry cannot know which IPs it
  // resolves to, so list the IP itself to block it).
  sweepOpenTabs() {
    const domains = this.getDomains();
    if (!domains.length || !globalThis.Services?.wm) {
      return;
    }
    try {
      const windows = globalThis.Services.wm.getEnumerator(
        "navigator:browser"
      );
      while (windows.hasMoreElements()) {
        const win = windows.getNext();
        for (const browser of win.gBrowser?.browsers || []) {
          try {
            const uri = browser.currentURI;
            if (
              !uri ||
              !["http", "https", "ftp", "ftps"].includes(uri.scheme)
            ) {
              continue;
            }
            const host = uri.asciiHost || uri.host;
            if (!isHostRestricted(host, domains)) {
              continue;
            }
            browser.loadURI(
              globalThis.Services.io.newURI(
                "about:tiefox-blocked?domain=" + encodeURIComponent(host)
              ),
              {
                triggeringPrincipal:
                  globalThis.Services.scriptSecurityManager.getSystemPrincipal(),
                // Replace, not push: Back must not bounce straight
                // back into the restricted page and re-block.
                loadFlags:
                  globalThis.Ci.nsIWebNavigation
                    .LOAD_FLAGS_REPLACE_HISTORY,
              }
            );
          } catch {}
        }
      }
    } catch (e) {
      console.error("TieFox site restriction sweep failed", e);
    }
  },

  observe(subject, topic) {
    if (topic !== "http-on-modify-request") {
      return;
    }
    const domains = this.getDomains();
    if (!domains.length) {
      return; // fast path: empty list restricts nothing
    }
    let channel;
    try {
      channel = subject.QueryInterface(globalThis.Ci.nsIHttpChannel);
    } catch {
      return;
    }
    const uri = channel.URI;
    if (
      !uri ||
      !["http", "https", "ws", "wss"].includes(uri.scheme)
    ) {
      return;
    }
    const host = uri.asciiHost || uri.host;
    if (!isHostRestricted(host, domains)) {
      return;
    }

    const loadInfo = channel.loadInfo;
    const isDocument =
      loadInfo?.externalContentPolicyType ===
      globalThis.Ci.nsIContentPolicy.TYPE_DOCUMENT;
    const browsingContext = loadInfo?.browsingContext;
    const browser = isDocument
      ? browsingContext?.top?.embedderElement
      : null;
    const isPrivate =
      (loadInfo?.originAttributes?.privateBrowsingId || 0) !== 0;

    try {
      channel.cancel(globalThis.Cr.NS_BINDING_ABORTED);
    } catch {}

    if (isDocument && browser) {
      if (!isPrivate) {
        try {
          globalThis.Services.prefs.setStringPref(PREF_LAST_BLOCKED, host);
        } catch {}
      }
      const blockedURL =
        "about:tiefox-blocked?domain=" + encodeURIComponent(host);
      // Navigate after the current stack unwinds; loading synchronously
      // inside the channel observer can re-enter the load machinery.
      const win = browser.ownerGlobal;
      const blockedSpec = uri.spec;
      win?.setTimeout(() => {
        // The user may already have navigated elsewhere in the
        // meantime; do not drag that page to the blocked page.
        // Only redirect when the tab still shows the cancelled
        // load (or another restricted host).
        try {
          const current = browser.currentURI;
          if (
            current &&
            current.spec !== blockedSpec &&
            !isHostRestricted(current.asciiHost || current.host, domains)
          ) {
            return;
          }
        } catch {}
        try {
          browser.loadURI(globalThis.Services.io.newURI(blockedURL), {
            triggeringPrincipal:
              globalThis.Services.scriptSecurityManager.getSystemPrincipal(),
            loadFlags:
              globalThis.Ci.nsIWebNavigation.LOAD_FLAGS_REPLACE_HISTORY,
          });
        } catch {
          try {
            browser.setAttribute("src", blockedURL);
          } catch {}
        }
        try {
          TieFoxEasterEggs.unlock("site-restriction-gatekeeper", win);
        } catch {}
      }, 0);
    }
  },
};
