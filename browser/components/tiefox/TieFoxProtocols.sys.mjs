/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// TieFox protocol handlers beyond ftp/ftps (TieFoxFtp.sys.mjs):
// gemini, gopher, vnc, ssh, sftp, smb, webdav, webdavs, rdp, ipfs,
// ipns, magnet, irc, ircs, matrix, telnet, feed, webcal.
//
// Every handler routes a top-level navigation to the privileged
// viewer page (about:tiefox-protocol), which implements the client
// side for real where a browser can: Gemini (TLS socket), Gopher
// (plain socket), Telnet (terminal over socket), VNC (RFB client,
// Raw encoding), WebDAV (PROPFIND), feed (fetch + parse), IPFS
// (configurable gateway), magnet (Tidespeed delegation). SSH/SFTP/
// SMB/RDP/IRC/Matrix have no safe in-browser client without crypto
// or OS integration, so the viewer shows the parsed target and an
// explicit "open in external app" action instead of pretending.
//
// Security: web content cannot embed these schemes (document loads
// only, or system-triggered), link-triggered loads do not
// auto-connect, the Tor container is refused (direct sockets would
// bypass Tor), site restriction applies, and credentials in the URL
// are stripped before the viewer URL is built (never persisted in
// history/session restore).

export const PROTOCOL_SCHEMES = [
  "gemini",
  "gopher",
  "vnc",
  "ssh",
  "sftp",
  "smb",
  "webdav",
  "webdavs",
  "rdp",
  "ipfs",
  "ipns",
  "magnet",
  "irc",
  "ircs",
  "matrix",
  "telnet",
  "feed",
  "webcal",
];

export const PROTOCOL_DEFAULT_PORTS = {
  gemini: 1965,
  gopher: 70,
  vnc: 5900,
  ssh: 22,
  sftp: 22,
  smb: 445,
  webdav: 80,
  webdavs: 443,
  rdp: 3389,
  irc: 6667,
  ircs: 6697,
  telnet: 23,
};

/** Pure classification for tests + handler. */
export function classifyProtocolUrl(spec) {
  let url;
  try {
    url = new URL(spec);
  } catch {
    return { ok: false, reason: "invalid-url" };
  }
  let scheme = url.protocol.replace(/:$/, "").toLowerCase();
  if (!PROTOCOL_SCHEMES.includes(scheme)) {
    return { ok: false, reason: "unknown-scheme", scheme };
  }
  // feed:https://... and webcal:// are wrappers around http(s).
  let inner = null;
  if (scheme == "feed" && /^https?:/i.test(url.pathname)) {
    inner = url.pathname;
  }
  let host = url.hostname || "";
  let needsHost = !["magnet", "ipfs", "ipns", "matrix"].includes(scheme);
  if (needsHost && !host && !inner) {
    return { ok: false, reason: "missing-host", scheme };
  }
  if (scheme == "magnet" && !/xt=urn:btih:/i.test(url.search)) {
    return { ok: false, reason: "invalid-magnet", scheme };
  }
  // Strip credentials from the display/persisted form.
  let clean = new URL(url.href);
  let hadCredentials = !!(clean.username || clean.password);
  clean.username = "";
  clean.password = "";
  return {
    ok: true,
    scheme,
    host,
    port: url.port
      ? Number(url.port)
      : PROTOCOL_DEFAULT_PORTS[scheme] || -1,
    username: url.username || "",
    hadCredentials,
    cleanSpec: clean.href,
    inner,
    client: {
      gemini: "socket-tls",
      gopher: "socket",
      telnet: "terminal",
      vnc: "rfb",
      webdav: "propfind",
      webdavs: "propfind",
      feed: "fetch",
      webcal: "fetch",
      ipfs: "gateway",
      ipns: "gateway",
      magnet: "tidespeed",
    }[scheme] || "external",
  };
}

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

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  TieFoxSiteRestriction: "resource:///modules/TieFoxSiteRestriction.sys.mjs",
});

function channelForAboutSpec(aboutSpec, originalURI, loadInfo) {
  let aboutURI = Services.io.newURI(aboutSpec);
  loadInfo.resultPrincipalURI = aboutURI;
  let channel = Services.io.newChannelFromURIWithLoadInfo(aboutURI, loadInfo);
  channel.originalURI = originalURI;
  return channel;
}

class TieFoxProtocolHandler {
  scheme = "";
  defaultPort = -1;
  protocolFlags =
    Ci.nsIProtocolHandler.URI_STD |
    Ci.nsIProtocolHandler.URI_LOADABLE_BY_ANYONE |
    Ci.nsIProtocolHandler.URI_FORBIDS_AUTOMATIC_DOCUMENT_REPLACEMENT;

  allowPort(port) {
    return port > 0;
  }

  newChannel(uri, loadInfo) {
    let parsed = classifyProtocolUrl(uri.spec);
    let isDocument =
      loadInfo?.externalContentPolicyType ===
      Ci.nsIContentPolicy.TYPE_DOCUMENT;
    let systemTriggered = !!loadInfo?.triggeringPrincipal?.isSystemPrincipal;
    if (!parsed.ok) {
      return channelForAboutSpec(
        "about:tiefox-error?reason=" +
          encodeURIComponent(parsed.reason) +
          "&input=" +
          encodeURIComponent(
            uri.spec
              .replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/?#@]*@/i, "$1")
              .slice(0, 200)
          ),
        uri,
        loadInfo
      );
    }
    if (!isDocument && !systemTriggered) {
      return channelForAboutSpec(
        "about:tiefox-error?reason=refused-page&input=" +
          encodeURIComponent(parsed.cleanSpec),
        uri,
        loadInfo
      );
    }
    if (!prefBool("tiefox.protocols.enabled", true)) {
      return channelForAboutSpec(
        "about:tiefox-error?reason=refused-page&input=" +
          encodeURIComponent(parsed.cleanSpec),
        uri,
        loadInfo
      );
    }
    let torContainerId = prefInt("tiefox.tor.containerId", 0);
    if (
      torContainerId > 0 &&
      loadInfo?.originAttributes?.userContextId === torContainerId &&
      // Every client that touches the network directly (sockets,
      // fetch, PROPFIND, gateway redirect, Tidespeed delegation)
      // would bypass Tor from the Tor container.
      [
        "socket-tls",
        "socket",
        "terminal",
        "rfb",
        "fetch",
        "propfind",
        "gateway",
        "tidespeed",
      ].includes(parsed.client)
    ) {
      return channelForAboutSpec(
        "about:tiefox-error?reason=refused-page&input=" +
          encodeURIComponent(parsed.cleanSpec),
        uri,
        loadInfo
      );
    }
    try {
      let innerHost = "";
      try {
        innerHost = parsed.inner ? new URL(parsed.inner).hostname : "";
      } catch {}
      let restrictedHost = [parsed.host, innerHost].find(
        h => h && lazy.TieFoxSiteRestriction.isRestrictedHost(h)
      );
      if (restrictedHost) {
        return channelForAboutSpec(
          "about:tiefox-blocked?domain=" +
            encodeURIComponent(restrictedHost),
          uri,
          loadInfo
        );
      }
    } catch {}
    let params = new URLSearchParams({ url: parsed.cleanSpec });
    if (parsed.username) {
      params.set("user", parsed.username);
    }
    // Only a URL the user typed (system-triggered, not handed in
    // by an external app) may auto-connect. An OS protocol-handler
    // invocation must not silently probe vnc/telnet/gemini targets
    // on the local network.
    if (!systemTriggered || loadInfo?.loadTriggeredFromExternal) {
      params.set("autoconnect", "0");
    }
    return channelForAboutSpec(
      "about:tiefox-protocol?" + params.toString(),
      uri,
      loadInfo
    );
  }

  QueryInterface = ChromeUtils.generateQI(["nsIProtocolHandler"]);
}

function makeHandler(scheme) {
  return class extends TieFoxProtocolHandler {
    scheme = scheme;
    defaultPort = PROTOCOL_DEFAULT_PORTS[scheme] || -1;
  };
}

export const GeminiProtocolHandler = makeHandler("gemini");
export const GopherProtocolHandler = makeHandler("gopher");
export const VncProtocolHandler = makeHandler("vnc");
export const SshProtocolHandler = makeHandler("ssh");
export const SftpProtocolHandler = makeHandler("sftp");
export const SmbProtocolHandler = makeHandler("smb");
export const WebdavProtocolHandler = makeHandler("webdav");
export const WebdavsProtocolHandler = makeHandler("webdavs");
export const RdpProtocolHandler = makeHandler("rdp");
export const IpfsProtocolHandler = makeHandler("ipfs");
export const IpnsProtocolHandler = makeHandler("ipns");
export const MagnetProtocolHandler = makeHandler("magnet");
export const IrcProtocolHandler = makeHandler("irc");
export const IrcsProtocolHandler = makeHandler("ircs");
export const MatrixProtocolHandler = makeHandler("matrix");
export const TelnetProtocolHandler = makeHandler("telnet");
export const FeedProtocolHandler = makeHandler("feed");
export const WebcalProtocolHandler = makeHandler("webcal");

export class AboutTieFoxProtocolModule {
  getURIFlags() {
    return (
      Ci.nsIAboutModule.ALLOW_SCRIPT |
      Ci.nsIAboutModule.IS_SECURE_CHROME_UI |
      Ci.nsIAboutModule.HIDE_FROM_ABOUTABOUT
    );
  }
  getChromeURI(uri) {
    let suffix = uri.pathQueryRef.slice("tiefox-protocol".length);
    return Services.io.newURI(
      "chrome://browser/content/tiefox/protocol.html" + suffix
    );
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
