# FTP / FTPS in TieFox

Firefox removed FTP in version 88. TieFox implements it again from
scratch (`browser/components/tiefox/TieFoxFtp.sys.mjs` plus the
listing page in `browser/components/tiefox/content/ftp.*`).

## How it loads

A JS `nsIChannel` cannot open sockets from a content process, so the
`ftp`/`ftps` protocol handlers substitute the privileged internal
page `about:tiefox-ftp` while keeping the typed `ftp://` URI as the
channel's `originalURI` — the same pattern as the `tiefox://`
internal schemes. `dom/ipc/ProcessIsolation.cpp` maps `ftp`/`ftps`
to `about:tiefox-ftp` for process selection so the page runs in the
parent process, where `nsISocketTransportService` is available.

## Features

- Directory listing, old-Firefox style (`Index of ftp://…`, name /
  size / modified table, parent-directory link). MLSD when the
  server offers it, LIST otherwise (Unix and DOS formats).
- Download (save-file picker, progress), upload (STOR, overwrite
  confirmation), mkdir, rename, delete.
- Anonymous login by default; `ftp://user@host/` and the page's
  login form for named logins. Passwords are never stored, never
  autofilled, and are scrubbed from the visible address. They are
  redacted in the connection log.
- Passive mode only (EPSV, PASV fallback). The data connection
  always goes to the control connection's host, so a hostile server
  cannot redirect it at an internal address. Active mode is not
  offered (it needs a listening socket).
- `ftps://` is implicit TLS (port 990). Explicit AUTH TLS is
  `ftps://host/?tls=explicit` or the "FTPS で再接続" button on the
  plaintext warning. A failed TLS upgrade is an error, never a
  silent plaintext fallback. Note: servers that require TLS session
  resumption on the data connection may reject FTPS transfers; the
  error is shown as-is.

## Safety rules

- Only top-level document loads (or system-principal loads) may open
  FTP. Web content cannot embed FTP frames/subresources/fetch.
- The site access restriction list applies to FTP hosts; restricted
  hosts land on `about:tiefox-blocked` with no bypass.
- TieShields per-site HTTPS `strict`/`upgrade` upgrades `ftp://` to
  `ftps://` for that site.
- Plaintext FTP shows a warning banner before any password field;
  uploads over plaintext ask for confirmation.
- Server-supplied names are rendered with `textContent` only and
  names containing path separators/control characters are dropped.

## Prefs

- `tiefox.ftp.enabled` (default true)
- `tiefox.ftp.anonymousPassword` (default `tiefox@`)
- `tiefox.ftp.connectTimeoutSec` / `tiefox.ftp.readTimeoutSec`
- `tiefox.ftp.maxListingBytes` (listing size cap)

## Known limits

- No proxy support for FTP yet (direct connections only); a Tor
  window must not use FTP until that is wired, since it would bypass
  Tor. This is called out rather than silently leaking.
- No active mode, no FXP, no resume (REST) yet.
- Listing encodings are decoded as UTF-8; legacy Shift_JIS/EUC-JP
  names may display garbled (bytes are not dropped).
