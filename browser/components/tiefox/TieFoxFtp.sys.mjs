/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * ftp:// and ftps:// for TieFox.
 *
 * Firefox removed FTP in version 88; this is a fresh implementation,
 * not a resurrection of the old C++ channel. A JS-implemented
 * nsIChannel cannot work here: document loads run in a content
 * process, and content processes cannot open sockets. So, exactly
 * like the tiefox:// internal schemes, the protocol handler
 * substitutes a privileged internal page (about:tiefox-ftp) while
 * keeping the typed ftp:// URI as the channel's originalURI and the
 * result principal as the about: URI. The page runs in the parent
 * process (dom/ipc/ProcessIsolation.cpp maps ftp/ftps to
 * about:tiefox-ftp for process selection) and drives the client in
 * this module over nsISocketTransportService.
 *
 * What the client does:
 *   - directory listing (MLSD when offered, else LIST; Unix and DOS
 *     listing formats), rendered old-Firefox style by content/ftp.js
 *   - download to a user-picked file, upload from a user-picked file
 *     (STOR), plus mkdir/rename/delete from the listing page
 *   - anonymous login by default, explicit login from the URL or the
 *     page's login form; passwords are never stored, never put in
 *     history/bookmarks by us, and never autofilled
 *   - passive mode only (EPSV, falling back to PASV). Active mode
 *     would need a listening socket and is deliberately not offered.
 *   - ftps:// is implicit TLS (default port 990); explicit AUTH TLS
 *     is available as ftps://host/?tls=explicit or from the page.
 *     A failed TLS upgrade is an error, never a silent plaintext
 *     fallback.
 *
 * Safety rules enforced here, not just in the page:
 *   - only top-level document loads (or system-principal loads) may
 *     open ftp; web content cannot embed ftp subresources/frames
 *   - the site access restriction list applies to ftp hosts too
 *   - TieShields per-site "https: strict/upgrade" forces ftps
 *   - plaintext ftp shows a warning in the page before any password
 *     is sent; the handler itself never sends credentials
 */

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  TieFoxSiteRestriction:
    "resource:///modules/TieFoxSiteRestriction.sys.mjs",
  TieShieldsStore:
    "moz-src:///browser/components/tieshields/TieShieldsStore.sys.mjs",
});

export const FTP_PREFS = {
  enabled: "tiefox.ftp.enabled",
  anonymousPassword: "tiefox.ftp.anonymousPassword",
  connectTimeoutSec: "tiefox.ftp.connectTimeoutSec",
  readTimeoutSec: "tiefox.ftp.readTimeoutSec",
  maxListingBytes: "tiefox.ftp.maxListingBytes",
};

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
function prefString(name, fallback) {
  try {
    return Services.prefs.getStringPref(name, fallback);
  } catch {
    return fallback;
  }
}

// One-time in-memory credential stash. A URL password must never be
// re-embedded in a URL we hand to the UI (history, session restore
// and the address bar would keep it). The handler stashes the
// credential here and passes only a random one-time token to the
// page; the page takes (and thereby destroys) it. Tokens expire.
const credentialStash = new Map();
export function stashFtpCredential(username, password) {
  // Prune expired entries and cap the stash: tokens are created
  // per navigation, so an unbounded map is a slow leak of
  // credentials in memory.
  let now = Date.now();
  for (let [key, entry] of credentialStash) {
    if (entry.expires < now) {
      credentialStash.delete(key);
    }
  }
  while (credentialStash.size >= 32) {
    credentialStash.delete(credentialStash.keys().next().value);
  }
  const token =
    globalThis.crypto?.randomUUID?.() ||
    [...crypto.getRandomValues(new Uint8Array(16))]
      .map(b => b.toString(16).padStart(2, "0"))
      .join("");
  credentialStash.set(token, {
    username: username || "",
    password: password || "",
    expires: Date.now() + 60000,
  });
  return token;
}
export function takeFtpCredential(token) {
  const entry = credentialStash.get(token);
  credentialStash.delete(token);
  if (!entry || entry.expires < Date.now()) {
    return null;
  }
  return entry;
}

/**
 * Parse an ftp/ftps URL spec into the pieces the client needs.
 * Returns null for anything that is not a usable ftp(s) URL.
 * The password is returned separately and must never be logged,
 * rendered, or written into a URL we hand back to the UI.
 */
export function parseFtpUrl(spec) {
  let url;
  try {
    url = new URL(spec);
  } catch {
    return null;
  }
  if (url.protocol !== "ftp:" && url.protocol !== "ftps:") {
    return null;
  }
  let scheme = url.protocol.slice(0, -1);
  // WHATWG URL keeps brackets on IPv6 hostnames; sockets and the
  // display form want the bare address.
  let host = url.hostname.replace(/^\[(.*)\]$/, "$1");
  if (!host) {
    return null;
  }
  let tlsMode = url.searchParams.get("tls") || "";
  let explicitTls = scheme === "ftps" && tlsMode === "explicit";
  let implicitTls = scheme === "ftps" && !explicitTls;
  let port = url.port
    ? Number(url.port)
    : implicitTls
      ? 990
      : 21;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return null;
  }
  let path = "/";
  try {
    path = decodeURIComponent(url.pathname || "/");
  } catch {
    path = url.pathname || "/";
  }
  if (!path.startsWith("/")) {
    path = "/" + path;
  }
  let username = "";
  let password = "";
  try {
    username = decodeURIComponent(url.username || "");
    password = decodeURIComponent(url.password || "");
  } catch {
    username = url.username || "";
    password = url.password || "";
  }
  return {
    scheme,
    host,
    port,
    path,
    username,
    password,
    hasPassword: !!url.password,
    implicitTls,
    explicitTls,
    secure: implicitTls || explicitTls,
    isDirectoryHint: path.endsWith("/"),
  };
}

/** URL spec safe to display: credentials stripped, path re-encoded. */
export function displayFtpUrl(parsed, pathOverride) {
  let host = parsed.host.includes(":")
    ? "[" + parsed.host + "]"
    : parsed.host;
  let defaultPort = parsed.implicitTls ? 990 : 21;
  let portPart = parsed.port === defaultPort ? "" : ":" + parsed.port;
  let path = pathOverride ?? parsed.path;
  let encoded = path
    .split("/")
    .map(seg => encodeURIComponent(seg))
    .join("/");
  let tlsPart = parsed.explicitTls ? "?tls=explicit" : "";
  return `${parsed.scheme}://${host}${portPart}${encoded}${tlsPart}`;
}

/** Join a listing entry name onto a directory path (decoded form). */
export function joinFtpPath(dirPath, name) {
  let base = dirPath.endsWith("/") ? dirPath : dirPath + "/";
  return base + name;
}

export function parentFtpPath(path) {
  let trimmed = path.replace(/\/+$/, "");
  let idx = trimmed.lastIndexOf("/");
  if (idx <= 0) {
    return "/";
  }
  return trimmed.slice(0, idx + 1);
}

/** Parse a 227 PASV reply. Returns {host, port} or null. */
export function parsePasvResponse(text) {
  let m = /\((\d{1,3}),(\d{1,3}),(\d{1,3}),(\d{1,3}),(\d{1,3}),(\d{1,3})\)/.exec(
    text || ""
  );
  if (!m) {
    return null;
  }
  let nums = m.slice(1).map(Number);
  if (nums.some(n => n > 255)) {
    return null;
  }
  let port = nums[4] * 256 + nums[5];
  if (port < 1) {
    return null;
  }
  return {
    host: nums.slice(0, 4).join("."),
    port,
  };
}

/** Parse a 229 EPSV reply: (|||port|). Returns port or null. */
export function parseEpsvResponse(text) {
  let m = /\(\|\|\|(\d{1,5})\|\)/.exec(text || "");
  if (!m) {
    return null;
  }
  let port = Number(m[1]);
  return port >= 1 && port <= 65535 ? port : null;
}

const MONTHS = {
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
  jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
};

/**
 * Parse one LIST line (Unix ls -l style or DOS style).
 * Returns {name, isDir, isLink, size, modified} or null.
 * `now` is injectable for tests (Unix listings omit the year for
 * recent files).
 */
export function parseListLine(line, now = Date.now()) {
  if (!line || /^total\s+\d+/i.test(line)) {
    return null;
  }
  // Unix: drwxr-xr-x 2 user group 4096 Jan  2  2024 name
  //       -rw-r--r-- 1 user group  123 Dec 31 23:59 name with spaces
  //       lrwxrwxrwx 1 user group    7 Jan  2  2024 link -> target
  let m =
    /^([dlbcps-])[rwxstST-]{9}[+.@]?\s+\d+\s+\S+\s+\S+\s+(\d+)\s+([A-Za-z]{3})\s+(\d{1,2})\s+(\d{4}|\d{1,2}:\d{2})\s+(.+)$/.exec(
      line
    );
  if (m) {
    let [, type, size, mon, day, yearOrTime, name] = m;
    let isLink = type === "l";
    if (isLink) {
      let arrow = name.indexOf(" -> ");
      if (arrow >= 0) {
        name = name.slice(0, arrow);
      }
    }
    let month = MONTHS[mon.toLowerCase()];
    let modified = null;
    if (month !== undefined) {
      if (/^\d{4}$/.test(yearOrTime)) {
        modified = Date.UTC(Number(yearOrTime), month, Number(day));
      } else {
        let [hh, mm] = yearOrTime.split(":").map(Number);
        let d = new Date(now);
        modified = Date.UTC(d.getUTCFullYear(), month, Number(day), hh, mm);
        // ls shows a time instead of a year for the last ~6 months;
        // a future date means it was actually last year.
        if (modified > now + 24 * 3600 * 1000) {
          modified = Date.UTC(
            d.getUTCFullYear() - 1, month, Number(day), hh, mm
          );
        }
      }
    }
    return cleanEntry({
      name,
      isDir: type === "d",
      isLink,
      size: Number(size),
      modified,
    });
  }
  // DOS: 01-02-24  03:04PM       <DIR>          dirname
  //      12-31-2023  11:59PM              12345 file name.txt
  m =
    /^(\d{2})-(\d{2})-(\d{2,4})\s+(\d{1,2}):(\d{2})(AM|PM)\s+(<DIR>|\d+)\s+(.+)$/i.exec(
      line
    );
  if (m) {
    let [, mo, day, year, hh, mm, ampm, sizeOrDir, name] = m;
    let y = Number(year);
    if (y < 100) {
      y += y < 70 ? 2000 : 1900;
    }
    let hour = Number(hh) % 12 + (ampm.toUpperCase() === "PM" ? 12 : 0);
    return cleanEntry({
      name,
      isDir: sizeOrDir.toUpperCase() === "<DIR>",
      isLink: false,
      size: sizeOrDir.toUpperCase() === "<DIR>" ? 0 : Number(sizeOrDir),
      modified: Date.UTC(y, Number(mo) - 1, Number(day), hour, Number(mm)),
    });
  }
  return null;
}

function cleanEntry(entry) {
  entry.name = String(entry.name || "").trim();
  if (!entry.name || entry.name === "." || entry.name === "..") {
    return null;
  }
  // A hostile server must not smuggle path separators or control
  // characters into names we later use for downloads/uploads.
  if (/[\/\\\0-\x1f\x7f]/.test(entry.name)) {
    return null;
  }
  if (!Number.isFinite(entry.size) || entry.size < 0) {
    entry.size = 0;
  }
  return entry;
}

/** Parse one MLSD line: "Type=file;Size=123;Modify=20240102030405; name" */
export function parseMlsdLine(line) {
  let sep = line.indexOf("; ");
  if (sep < 0) {
    return null;
  }
  let facts = {};
  for (let part of line.slice(0, sep + 1).split(";")) {
    let eq = part.indexOf("=");
    if (eq > 0) {
      facts[part.slice(0, eq).toLowerCase()] = part.slice(eq + 1);
    }
  }
  let name = line.slice(sep + 2);
  let type = (facts.type || "").toLowerCase();
  if (type === "cdir" || type === "pdir") {
    return null;
  }
  let modified = null;
  let mm = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})/.exec(
    facts.modify || ""
  );
  if (mm) {
    modified = Date.UTC(
      Number(mm[1]), Number(mm[2]) - 1, Number(mm[3]),
      Number(mm[4]), Number(mm[5]), Number(mm[6])
    );
  }
  return cleanEntry({
    name,
    isDir: type === "dir",
    isLink: type.startsWith("os.unix=symlink") || type === "link",
    size: Number(facts.size || 0),
    modified,
  });
}

export function parseListing(text, { mlsd = false, now = Date.now() } = {}) {
  let entries = [];
  for (let line of String(text || "").split(/\r?\n/)) {
    if (!line.trim()) {
      continue;
    }
    let entry = mlsd ? parseMlsdLine(line) : parseListLine(line, now);
    if (entry) {
      entries.push(entry);
    }
  }
  entries.sort((a, b) => {
    if (a.isDir !== b.isDir) {
      return a.isDir ? -1 : 1;
    }
    return a.name.localeCompare(b.name, undefined, { numeric: true });
  });
  return entries;
}

const FTP_DANGEROUS_EXTENSIONS = new Set([
  "exe", "msi", "msp", "msm", "bat", "cmd", "com", "scr", "pif",
  "ps1", "psm1", "vbs", "vbe", "js", "jse", "wsf", "wsh", "msc",
  "jar", "xpi", "crx", "dmg", "pkg", "deb", "rpm", "appimage",
  "sh", "bash", "dll", "sys", "reg", "lnk", "url", "hta", "cpl",
  "inf", "gadget", "vxd", "scf", "ins", "isp", "jnt", "lib",
  "mde", "nsh", "sct", "shb", "shs", "u3p", "vb", "vsmacros",
  "workflow", "xbap", "xamlx", "application", "deploy", "appref-ms",
  "msix", "msixbundle", "appx", "appxbundle", "apk", "ipa", "chm",
  "mst", "wsc", "scpt", "command", "action", "mpkg", "xip", "elf",
  "run", "desktop", "cer", "crt",
]);

/** Extension (lowercase, no dot) that makes a download dangerous. */
export function ftpDangerousExtension(name) {
  let base = String(name || "").split(/[\\/]/).pop() || "";
  // Double extensions ("file.txt.exe", "file.exe.txt" tricks and
  // trailing-dot/space variants) are judged by every suffix, not
  // just the last one Windows happens to show.
  let parts = base.replace(/[. ]+$/, "").toLowerCase().split(".");
  for (let part of parts.slice(1)) {
    if (FTP_DANGEROUS_EXTENSIONS.has(part)) {
      return part;
    }
  }
  return null;
}

export function isDangerousFtpDownloadName(name) {
  return !!ftpDangerousExtension(name);
}

/**
 * Make a server-supplied name safe to create on the local disk,
 * especially Windows: forbidden characters, reserved device names,
 * trailing dots/spaces, and bidi controls that disguise the real
 * extension (U+202E and friends).
 */
export function sanitizeFtpLocalName(name) {
  let clean = String(name || "")
    .split(/[\\/]/)
    .pop()
    .replace(/[\u202a-\u202e\u2066-\u2069\u200e\u200f\ufeff]/g, "")
    .replace(/[<>:"/\\|?*\0-\x1f\x7f]/g, "_")
    .replace(/[. ]+$/, "")
    .trim();
  if (!clean || clean === "." || clean === "..") {
    clean = "download";
  }
  let stem = clean.split(".")[0].toUpperCase();
  if (
    ["CON", "PRN", "AUX", "NUL"].includes(stem) ||
    /^(COM|LPT)[1-9]$/.test(stem)
  ) {
    clean = "_" + clean;
  }
  return clean;
}

export function formatFtpSize(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) {
    return "-";
  }
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let size = bytes;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit++;
  }
  return unit === 0
    ? `${bytes} B`
    : `${size.toFixed(1)} ${units[unit]}`;
}

/**
 * Decide whether an ftp load may proceed, and where it lands.
 * Pure enough to unit-test: callers inject restriction/shields
 * answers. Returns {action: "page"|"blocked"|"error", ...}.
 */
export function isPrivateFtpHost(host) {
  const h = String(host || "")
    .toLowerCase()
    .replace(/^\[(.*)\]$/, "$1")
    .replace(/\.+$/, "");
  if (
    h === "localhost" ||
    h.endsWith(".localhost") ||
    h.endsWith(".local") ||
    h.endsWith(".internal") ||
    h === "::1" ||
    h === "::"
  ) {
    return true;
  }
  // IPv4-mapped IPv6: judge the embedded IPv4 address.
  let mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(h);
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(
    mapped ? mapped[1] : h
  );
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    return (
      a === 10 ||
      a === 127 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 169 && b === 254) ||
      (a === 100 && b >= 64 && b <= 127) || // CGNAT shared space
      (a === 198 && (b === 18 || b === 19)) || // benchmarking
      (a === 192 && b === 0) ||
      a >= 224 || // multicast + reserved
      a === 0
    );
  }
  return /^(fc|fd|fe8|fe9|fea|feb|ff)/.test(h) && h.includes(":");
}

export function decideFtpLoad(parsed, context = {}) {
  if (!parsed) {
    return { action: "error", reason: "invalid-ftp-url" };
  }
  if (context.enabled === false) {
    return { action: "error", reason: "ftp-disabled" };
  }
  if (context.restricted) {
    return { action: "blocked", host: parsed.host };
  }
  // FTP connects directly; with a proxy configured it would silently
  // bypass the proxy (and leak the destination). Refuse instead.
  if (context.proxyConfigured) {
    return { action: "error", reason: "ftp-proxy" };
  }
  // A web page linking to a private/loopback FTP host is an SSRF
  // shape. Typed/external loads may still reach LAN servers.
  if (context.contentTriggered && isPrivateFtpHost(parsed.host)) {
    return { action: "error", reason: "ftp-private" };
  }
  // A web page linking to a non-standard FTP port is a port-scan /
  // service-probe shape. Typed/external loads may use any port.
  const defaultPort = parsed.implicitTls ? 990 : 21;
  if (parsed.port !== defaultPort && context.contentTriggered) {
    return { action: "error", reason: "ftp-port" };
  }
  // TieShields: a site the user pinned to HTTPS must not be reached
  // over plaintext FTP either. Upgrade the scheme; the page will
  // fail loudly if the server has no TLS instead of downgrading.
  if (
    !parsed.secure &&
    (context.shieldsHttps === "strict" ||
      context.shieldsHttps === "upgrade")
  ) {
    let upgraded = { ...parsed, scheme: "ftps", implicitTls: true, secure: true };
    if (parsed.port === 21) {
      upgraded.port = 990;
    }
    return { action: "page", parsed: upgraded, upgradedByShields: true };
  }
  return { action: "page", parsed };
}

// ------------------------------------------------------------------
// Socket plumbing
// ------------------------------------------------------------------

class FtpError extends Error {
  constructor(message, code = 0) {
    super(message);
    this.name = "FtpError";
    this.code = code;
  }
}
export { FtpError };

function socketTransportService() {
  return Cc["@mozilla.org/network/socket-transport-service;1"].getService(
    Ci.nsISocketTransportService
  );
}

function openTransport(host, port, { implicitTls = false, startTls = false } = {}) {
  let types = implicitTls ? ["ssl"] : startTls ? ["starttls"] : [];
  let transport = socketTransportService().createTransport(
    types, host, port, null, null
  );
  transport.setTimeout(
    Ci.nsISocketTransport.TIMEOUT_CONNECT,
    prefInt(FTP_PREFS.connectTimeoutSec, 30)
  );
  transport.setTimeout(
    Ci.nsISocketTransport.TIMEOUT_READ_WRITE,
    prefInt(FTP_PREFS.readTimeoutSec, 60)
  );
  return transport;
}

/**
 * One socket with promise-based line/byte reads. Control replies are
 * line based; data connections are byte streams. Bytes are decoded
 * as UTF-8 with a Latin-1 fallback per chunk for listings (servers
 * still send Shift_JIS/EUC names; we keep the raw bytes decodable
 * instead of dropping them).
 */
class FtpSocket {
  constructor(transport) {
    this.transport = transport;
    this.input = transport.openInputStream(0, 0, 0);
    this.output = transport.openOutputStream(0, 0, 0);
    this.binaryIn = Cc["@mozilla.org/binaryinputstream;1"].createInstance(
      Ci.nsIBinaryInputStream
    );
    this.binaryIn.setInputStream(this.input);
    this.buffer = new Uint8Array(0);
    this.eof = false;
    this.waiters = [];
    this.asyncIn = this.input.QueryInterface(Ci.nsIAsyncInputStream);
    this._arm();
  }

  _arm() {
    if (this.eof) {
      return;
    }
    this.asyncIn.asyncWait(
      {
        onInputStreamReady: () => {
          try {
            let available = this.input.available();
            if (available > 0) {
              let bytes = this.binaryIn.readByteArray(available);
              let merged = new Uint8Array(this.buffer.length + bytes.length);
              merged.set(this.buffer);
              merged.set(bytes, this.buffer.length);
              this.buffer = merged;
            } else {
              this.eof = true;
            }
          } catch {
            this.eof = true;
          }
          this._wake();
          if (!this.eof) {
            this._arm();
          }
        },
      },
      0, 0, Services.tm.mainThread
    );
  }

  _wake() {
    let waiters = this.waiters.splice(0);
    for (let resolve of waiters) {
      resolve();
    }
  }

  async _waitForData() {
    if (this.buffer.length || this.eof) {
      return;
    }
    await new Promise(resolve => this.waiters.push(resolve));
  }

  async readLine() {
    let decoder = new TextDecoder("utf-8", { fatal: false });
    for (;;) {
      if (this.buffer.length > 64 * 1024) {
        throw new FtpError("サーバーの応答が長すぎます (reply too long)");
      }
      let idx = this.buffer.indexOf(0x0a);
      if (idx >= 0) {
        let lineBytes = this.buffer.slice(0, idx + 1);
        this.buffer = this.buffer.slice(idx + 1);
        return decoder.decode(lineBytes).replace(/\r?\n$/, "");
      }
      if (this.eof) {
        if (this.buffer.length) {
          let rest = decoder.decode(this.buffer);
          this.buffer = new Uint8Array(0);
          return rest.replace(/\r$/, "");
        }
        throw new FtpError("接続が閉じられました (connection closed)");
      }
      await this._waitForData();
    }
  }

  /** Read until EOF, calling onChunk(Uint8Array) as data arrives. */
  async readAll(onChunk, maxBytes = Infinity) {
    let total = 0;
    for (;;) {
      if (this.buffer.length) {
        let chunk = this.buffer;
        this.buffer = new Uint8Array(0);
        total += chunk.length;
        if (total > maxBytes) {
          throw new FtpError(
            `データが大きすぎます (over ${maxBytes} bytes)`
          );
        }
        if (onChunk) {
          await onChunk(chunk);
        }
        continue;
      }
      if (this.eof) {
        return total;
      }
      await this._waitForData();
    }
  }

  writeBytes(bytes) {
    let binaryOut = Cc["@mozilla.org/binaryoutputstream;1"].createInstance(
      Ci.nsIBinaryOutputStream
    );
    binaryOut.setOutputStream(this.output);
    binaryOut.writeByteArray(Array.from(bytes));
    binaryOut.flush();
  }

  writeLine(line) {
    // Commands are UTF-8; control characters in user input would be
    // command injection, so refuse them outright.
    if (/[\r\n\0]/.test(line)) {
      throw new FtpError("不正な文字が含まれています (invalid characters)");
    }
    this.writeBytes(new TextEncoder().encode(line + "\r\n"));
  }

  close() {
    try { this.input.close(); } catch {}
    try { this.output.close(); } catch {}
    try { this.transport.close(Cr.NS_OK); } catch {}
  }
}

// ------------------------------------------------------------------
// FTP client
// ------------------------------------------------------------------

export class TieFoxFtpClient {
  constructor(parsed, { onLog = null } = {}) {
    this.parsed = parsed;
    this.onLog = onLog;
    this.control = null;
    this.features = new Set();
    this.loggedInAs = null;
    this._queue = Promise.resolve();
    this._activeData = null;
    this._aborted = false;
  }

  // One control connection: serialize operations so concurrent
  // list/download/upload calls cannot interleave commands/replies.
  _serialize(fn) {
    const run = this._queue.then(fn, fn);
    this._queue = run.catch(() => {});
    return run;
  }

  log(line) {
    // Never log PASS lines; callers pass already-redacted text.
    if (this.onLog) {
      this.onLog(line);
    }
  }

  async connect() {
    let transport = openTransport(this.parsed.host, this.parsed.port, {
      implicitTls: this.parsed.implicitTls,
      startTls: this.parsed.explicitTls,
    });
    this.control = new FtpSocket(transport);
    let greeting = await this._readReply();
    if (greeting.code !== 220) {
      throw new FtpError(greeting.text, greeting.code);
    }
    if (this.parsed.explicitTls) {
      await this._command("AUTH TLS", [234]);
      // Plaintext bytes pipelined after the 234 reply must not be
      // consumed as if they arrived over TLS.
      if (this.control.buffer.length) {
        throw new FtpError("AUTH TLS の応答に余分なデータがありました");
      }
      let control = transport.securityInfo.QueryInterface(
        Ci.nsITLSSocketControl
      );
      control.startTLS();
      await this._command("PBSZ 0", [200]);
      await this._command("PROT P", [200]);
    }
    try {
      let feat = await this._command("FEAT", [211]);
      for (let line of feat.lines) {
        let name = line.trim().split(/\s+/)[0]?.toUpperCase();
        if (name) {
          this.features.add(name);
        }
      }
    } catch {
      // FEAT is optional; LIST fallback covers old servers.
    }
    try {
      await this._command("OPTS UTF8 ON", [200, 202]);
    } catch {}
    await this._command("TYPE I", [200]);
  }

  async _readReply() {
    let first = await this.control.readLine();
    let m = /^(\d{3})([ -])(.*)$/.exec(first);
    if (!m) {
      throw new FtpError("サーバーの応答を理解できません: " + first);
    }
    let code = Number(m[1]);
    let lines = [first];
    if (m[2] === "-") {
      for (;;) {
        if (lines.length > 200) {
          throw new FtpError("サーバーの応答が長すぎます (reply too long)");
        }
        let line = await this.control.readLine();
        lines.push(line);
        if (line.startsWith(m[1] + " ")) {
          break;
        }
      }
    }
    let text = lines[lines.length - 1].slice(4);
    this.log("< " + lines.join("\n< "));
    return { code, lines, text };
  }

  async _command(command, okCodes) {
    // Command injection guard: CRLF in a username/password/path
    // must never become extra FTP commands.
    if (/[\r\n\0]/.test(command)) {
      throw new FtpError("不正な文字を含むため送信しませんでした");
    }
    this.log("> " + (/^PASS /i.test(command) ? "PASS ********" : command));
    this.control.writeLine(command);
    let reply = await this._readReply();
    if (okCodes && !okCodes.includes(reply.code)) {
      throw new FtpError(reply.text || command + " failed", reply.code);
    }
    return reply;
  }

  async login(username, password) {
    let user = username || "anonymous";
    let pass =
      password ||
      (user === "anonymous"
        ? prefString(FTP_PREFS.anonymousPassword, "tiefox@")
        : "");
    let reply = await this._command("USER " + user, [230, 331]);
    if (reply.code === 331) {
      await this._command("PASS " + pass, [230]);
    }
    this.loggedInAs = user;
    return user;
  }

  async _openDataSocket() {
    let host = this.parsed.host;
    let port = null;
    if (!this.parsed.host.includes(":")) {
      // EPSV first (works for IPv4 too), PASV as fallback.
      try {
        let reply = await this._command("EPSV", [229]);
        port = parseEpsvResponse(reply.lines.join(" "));
      } catch {
        port = null;
      }
    } else {
      let reply = await this._command("EPSV", [229]);
      port = parseEpsvResponse(reply.lines.join(" "));
    }
    if (!port && this.parsed.host.includes(":")) {
      // PASV cannot express IPv6; fail clearly instead.
      throw new FtpError("このサーバーはEPSVに対応していないためIPv6でデータ接続できません");
    }
    if (!port) {
      let reply = await this._command("PASV", [227]);
      let pasv = parsePasvResponse(reply.lines.join(" "));
      if (!pasv) {
        throw new FtpError("パッシブ接続先を理解できません", reply.code);
      }
      // Ignore the advertised host when it is a private/NAT address
      // that differs from the control host only by being unroutable
      // from here is a guess; the common safe behaviour (curl et al.)
      // is to use the control connection's host. We do that, which
      // also stops a hostile server redirecting the data connection
      // at an unrelated internal address.
      port = pasv.port;
    }
    let transport = openTransport(host, port, {
      implicitTls: this.parsed.secure,
      startTls: false,
    });
    return new FtpSocket(transport);
  }

  /**
   * Run a transfer command: open data socket, send command, stream
   * data, then read the completion reply.
   */
  async _transfer(command, onChunk, maxBytes = Infinity) {
    let data = await this._openDataSocket();
    this._activeData = data;
    try {
      let reply = await this._command(command, [125, 150]);
      let total = await data.readAll(onChunk, maxBytes);
      data.close();
      if (this._aborted) {
        throw new FtpError("転送を中止しました");
      }
      let done = await this._readReply();
      if (![226, 250].includes(done.code)) {
        throw new FtpError(done.text, done.code);
      }
      return total;
    } catch (e) {
      data.close();
      if (this._aborted && !/中止/.test(e.message || "")) {
        throw new FtpError("転送を中止しました");
      }
      throw e;
    } finally {
      if (this._activeData === data) {
        this._activeData = null;
      }
    }
  }

  /**
   * Abort an in-progress transfer. FTP ABOR needs a second control
   * channel in practice, so this closes the data and control
   * sockets; the client is unusable afterwards and callers must
   * reconnect. That is still strictly better than the previous
   * state, where the only way to stop was closing the tab.
   */
  abort() {
    this._aborted = true;
    try {
      this._activeData?.close();
    } catch {}
    try {
      this.control?.close();
    } catch {}
    this.control = null;
  }

  async list(dirPath) {
    return this._serialize(() => this._list(dirPath));
  }

  async _list(dirPath) {
    let maxBytes = prefInt(FTP_PREFS.maxListingBytes, 4 * 1024 * 1024);
    let useMlsd = this.features.has("MLST") || this.features.has("MLSD");
    let chunks = [];
    let collect = chunk => chunks.push(chunk);
    let command = (useMlsd ? "MLSD " : "LIST ") + dirPath;
    try {
      await this._transfer(command, collect, maxBytes);
    } catch (e) {
      if (!useMlsd) {
        throw e;
      }
      // Some servers advertise MLST but reject MLSD on a path.
      chunks = [];
      await this._transfer("LIST " + dirPath, collect, maxBytes);
      useMlsd = false;
    }
    let bytes = concatBytes(chunks);
    let text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
    return parseListing(text, { mlsd: useMlsd });
  }

  /** Stat one path via MLST when available; null when unknown. */
  async stat(path) {
    return this._serialize(() => this._stat(path));
  }

  async _stat(path) {
    if (!this.features.has("MLST")) {
      return null;
    }
    try {
      let reply = await this._command("MLST " + path, [250]);
      for (let line of reply.lines) {
        // MLST echoes the full path as the name; listing-name
        // validation rightly rejects separators, so reduce to the
        // basename before parsing.
        let trimmed = line.trim();
        let sep = trimmed.indexOf("; ");
        if (sep >= 0) {
          let name = trimmed.slice(sep + 2).split("/").pop();
          trimmed = trimmed.slice(0, sep + 2) + name;
        }
        let entry = parseMlsdLine(trimmed);
        if (entry) {
          return entry;
        }
      }
    } catch {}
    return null;
  }

  async download(path, onChunk) {
    return this._serialize(() => this._download(path, onChunk));
  }

  async _download(path, onChunk) {
    return this._transfer("RETR " + path, onChunk);
  }

  async upload(path, bytes, onProgress = null) {
    return this._serialize(() => this._upload(path, bytes, onProgress));
  }

  async _upload(path, bytes, onProgress = null) {
    // Upload to a temp name first: STOR truncates the destination
    // immediately, so a failed upload would destroy the original.
    // Unguessable suffix: STOR truncates whatever already carries
    // the temp name, so it must not collide with (or be plantable
    // as) an existing server file.
    const suffix =
      globalThis.crypto?.randomUUID?.().replace(/-/g, "") ||
      Math.random().toString(36).slice(2) +
        Math.random().toString(36).slice(2);
    const tempPath = path + ".tiefox-uploading-" + suffix;
    const backupPath = path + ".tiefox-backup-" + suffix;
    let data = await this._openDataSocket();
    this._activeData = data;
    let originalMovedAside = false;
    let uploadComplete = false;
    try {
      await this._command("STOR " + tempPath, [125, 150]);
      const CHUNK = 64 * 1024;
      let sent = 0;
      for (let offset = 0; offset < bytes.length; offset += CHUNK) {
        if (this._aborted) {
          throw new FtpError("転送を中止しました");
        }
        let slice = bytes.subarray(offset, offset + CHUNK);
        data.writeBytes(slice);
        sent += slice.length;
        if (onProgress) {
          onProgress(sent, bytes.length);
        }
      }
      data.close();
      if (this._aborted) {
        throw new FtpError("転送を中止しました");
      }
      let done = await this._readReply();
      if (![226, 250].includes(done.code)) {
        throw new FtpError(done.text, done.code);
      }
      // From here the temp file holds the only copy of the new
      // content: no failure path below may delete it.
      uploadComplete = true;
      // Replace the original only now that the upload completed.

      // Never DELE the original first: if the rename then failed,
      // the old code deleted the temp file too and both copies were
      // gone. Most servers rename over an existing file; for those
      // that do not, move the original aside, rename, and only then
      // delete the backup.
      try {
        await this._command("RNFR " + tempPath, [350]);
        await this._command("RNTO " + path, [250]);
        return sent;
      } catch (renameError) {
        if (this._aborted) {
          throw renameError;
        }
        // Rename-over refused (or the file does not exist yet and
        // something else failed). Move the original aside; if that
        // fails the original is still intact at `path` -- and the
        // completed upload stays at tempPath, named in the error,
        // instead of being deleted by the outer cleanup.
        try {
          await this._command("RNFR " + path, [350]);
          await this._command("RNTO " + backupPath, [250]);
        } catch (e) {
          throw new FtpError(
            "置き換えに失敗しました。新しい内容はサーバー上の " +
              tempPath +
              " に残っています。元のファイルはそのままです (" +
              (e.message || e) +
              ")"
          );
        }
        originalMovedAside = true;
        try {
          await this._command("RNFR " + tempPath, [350]);
          await this._command("RNTO " + path, [250]);
        } catch (e) {
          // Put the original back; keep the uploaded temp file on
          // the server and name it in the error so the new content
          // is recoverable instead of silently deleted.
          try {
            await this._command("RNFR " + backupPath, [350]);
            await this._command("RNTO " + path, [250]);
            originalMovedAside = false;
          } catch {}
          throw new FtpError(
            "置き換えに失敗しました。新しい内容はサーバー上の " +
              tempPath +
              " に残っています" +
              (originalMovedAside
                ? "。元のファイルは " + backupPath + " にあります"
                : "。元のファイルはそのままです") +
              " (" +
              (e.message || e) +
              ")"
          );
        }
        try {
          await this._command("DELE " + backupPath, [250]);
        } catch {}
        return sent;
      }
    } catch (e) {
      data.close();
      // Clean up the temp file only when the upload never
      // completed. Once STOR finished it is the only copy of the
      // new content, whatever state the original is in.
      if (!uploadComplete && !originalMovedAside && !this._aborted) {
        try {
          await this._command("DELE " + tempPath, [250]);
        } catch {}
      }
      if (this._aborted && !/中止/.test(e.message || "")) {
        throw new FtpError("転送を中止しました");
      }
      throw e;
    } finally {
      if (this._activeData === data) {
        this._activeData = null;
      }
    }
  }

  async mkdir(path) {
    return this._serialize(() => this._mkdir(path));
  }

  async _mkdir(path) {
    await this._command("MKD " + path, [257]);
  }

  async remove(path, isDir) {
    return this._serialize(() => this._remove(path, isDir));
  }

  async _remove(path, isDir) {
    await this._command((isDir ? "RMD " : "DELE ") + path, [250]);
  }

  async rename(from, to) {
    return this._serialize(() => this._rename(from, to));
  }

  async _rename(from, to) {
    await this._command("RNFR " + from, [350]);
    await this._command("RNTO " + to, [250]);
  }

  async quit() {
    // Through the queue: QUIT must not interleave with an
    // in-flight transfer's replies.
    return this._serialize(async () => {
      try {
        if (this.control) {
          await this._command("QUIT", [221]);
        }
      } catch {}
      this.control?.close();
      this.control = null;
    });
  }
}

function concatBytes(chunks) {
  let total = chunks.reduce((n, c) => n + c.length, 0);
  let out = new Uint8Array(total);
  let offset = 0;
  for (let chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

// ------------------------------------------------------------------
// Protocol handler + about module
// ------------------------------------------------------------------

function channelForAboutSpec(aboutSpec, originalURI, loadInfo) {
  let aboutURI = Services.io.newURI(aboutSpec);
  loadInfo.resultPrincipalURI = aboutURI;
  let channel = Services.io.newChannelFromURIWithLoadInfo(aboutURI, loadInfo);
  channel.originalURI = originalURI;
  return channel;
}

class FtpProtocolHandler {
  scheme = "ftp";
  defaultPort = 21;
  protocolFlags =
    Ci.nsIProtocolHandler.URI_STD |
    Ci.nsIProtocolHandler.URI_LOADABLE_BY_ANYONE |
    Ci.nsIProtocolHandler.URI_FORBIDS_AUTOMATIC_DOCUMENT_REPLACEMENT;

  allowPort(port) {
    return port > 0;
  }

  newChannel(uri, loadInfo) {
    let parsed = parseFtpUrl(uri.spec);
    let isDocument =
      loadInfo?.externalContentPolicyType ===
      Ci.nsIContentPolicy.TYPE_DOCUMENT;
    let systemTriggered = !!loadInfo?.triggeringPrincipal?.isSystemPrincipal;
    if (!isDocument && !systemTriggered) {
      // Web content must not embed ftp: no subframes, no
      // subresources, no fetch. Top-level navigation is fine.
      let spec =
        "about:tiefox-error?reason=refused-page&input=" +
        encodeURIComponent(uri.spec);
      return channelForAboutSpec(spec, uri, loadInfo);
    }
    // FTP connects directly (no proxy support yet), so it must never
    // run inside the Tor container: that would bypass Tor entirely.
    let torContainerId = prefInt("tiefox.tor.containerId", 0);
    if (
      torContainerId > 0 &&
      loadInfo?.originAttributes?.userContextId === torContainerId
    ) {
      return channelForAboutSpec(
        "about:tiefox-error?reason=refused-page&input=" +
          encodeURIComponent(displaySafeSpec(uri.spec)),
        uri,
        loadInfo
      );
    }
    let restricted = false;
    let shieldsHttps = "default";
    try {
      restricted = lazy.TieFoxSiteRestriction.isRestrictedHost(
        parsed?.host || ""
      );
      let entry = lazy.TieShieldsStore.getForSite(
        lazy.TieShieldsStore.siteKeyForHost(parsed?.host || "")
      );
      if (entry.effectiveEnabled) {
        shieldsHttps = entry.https;
      }
    } catch (e) {
      // Restriction/shields lookup failure must fail closed, not
      // wave the load through as unrestricted plaintext.
      console.error("TieFox FTP: restriction check failed", e);
      return channelForAboutSpec(
        "about:tiefox-error?reason=refused-page&input=" +
          encodeURIComponent(displaySafeSpec(uri.spec)),
        uri,
        loadInfo
      );
    }
    let decision = decideFtpLoad(parsed, {
      enabled: prefBool(FTP_PREFS.enabled, true),
      restricted,
      shieldsHttps,
      // network.proxy.type: 0 = direct, anything else means the user
      // expects traffic to go through a proxy/PAC/system setting.
      proxyConfigured: prefInt("network.proxy.type", 0) !== 0,
      contentTriggered: !systemTriggered && !loadInfo?.loadTriggeredFromExternal,
    });
    if (decision.action === "blocked") {
      return channelForAboutSpec(
        "about:tiefox-blocked?domain=" +
          encodeURIComponent(decision.host),
        uri,
        loadInfo
      );
    }
    if (decision.action === "error") {
      return channelForAboutSpec(
        "about:tiefox-error?reason=" +
          encodeURIComponent(decision.reason) +
          "&input=" +
          encodeURIComponent(displaySafeSpec(uri.spec)),
        uri,
        loadInfo
      );
    }
    // The page receives the URL without credentials in its own
    // address. A URL password is handed over through the one-time
    // in-memory stash (token only in the query), never re-embedded
    // in a URL that history/session restore could keep.
    let target = decision.parsed;
    let params = new URLSearchParams({
      url: displayFtpUrl(target),
    });
    // Directory navigation from the FTP page carries a one-time
    // credential token in the fragment instead of a password.
    let fragmentToken = null;
    try {
      const frag = new URL(uri.spec).hash;
      const m = /^#tiefox-cred=(.+)$/.exec(frag);
      if (m) {
        fragmentToken = decodeURIComponent(m[1]);
      }
    } catch {}
    const fragmentEntry = fragmentToken
      ? takeFtpCredential(fragmentToken)
      : null;
    if (fragmentEntry) {
      // Re-stash under a fresh token for the page (the fragment
      // token is consumed here so it cannot be replayed from
      // history).
      const entry = fragmentEntry;
      params.set("cred", stashFtpCredential(entry.username, entry.password));
    } else if (target.username || target.hasPassword) {
      params.set(
        "cred",
        stashFtpCredential(target.username, target.password)
      );
    }
    if (!systemTriggered && !loadInfo?.loadTriggeredFromExternal) {
      // Link-triggered FTP must not auto-connect (a page could make
      // the browser probe arbitrary FTP servers). The page shows a
      // connect form first; typed/external loads connect directly.
      params.set("autoconnect", "0");
    }
    if (decision.upgradedByShields) {
      params.set("upgraded", "1");
    }
    return channelForAboutSpec(
      "about:tiefox-ftp?" + params.toString(),
      uri,
      loadInfo
    );
  }

  QueryInterface = ChromeUtils.generateQI(["nsIProtocolHandler"]);
}

function displaySafeSpec(spec) {
  let parsed = parseFtpUrl(spec);
  if (parsed) {
    return displayFtpUrl(parsed);
  }
  // Unparseable specs can still carry a password; strip any
  // userinfo before the spec lands in an error-page URL.
  return String(spec || "").replace(
    /^([a-z][a-z0-9+.-]*:\/\/)[^/?#@]*@/i,
    "$1"
  );
}

export class TieFoxFtpProtocolHandler extends FtpProtocolHandler {
  scheme = "ftp";
  defaultPort = 21;
}

export class TieFoxFtpsProtocolHandler extends FtpProtocolHandler {
  scheme = "ftps";
  defaultPort = 990;
}

export class AboutTieFoxFtpModule {
  getURIFlags() {
    return (
      Ci.nsIAboutModule.ALLOW_SCRIPT |
      Ci.nsIAboutModule.IS_SECURE_CHROME_UI |
      Ci.nsIAboutModule.HIDE_FROM_ABOUTABOUT
    );
  }

  getChromeURI(uri) {
    // Query/fragment only; a path suffix must not glue onto the
    // chrome file name.
    let suffix = uri.pathQueryRef.slice("tiefox-ftp".length);
    let queryIndex = suffix.search(/[?#]/);
    return Services.io.newURI(
      "chrome://browser/content/tiefox/ftp.html" +
        (queryIndex >= 0 ? suffix.slice(queryIndex) : "")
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
