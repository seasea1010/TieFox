/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

"use strict";

const {
  parseFtpUrl,
  displayFtpUrl,
  joinFtpPath,
  parentFtpPath,
  parsePasvResponse,
  parseEpsvResponse,
  parseListLine,
  parseMlsdLine,
  parseListing,
  formatFtpSize,
  decideFtpLoad,
  stashFtpCredential,
  takeFtpCredential,
  sanitizeFtpLocalName,
  ftpDangerousExtension,
  isDangerousFtpDownloadName,
  isPrivateFtpHost,
} = ChromeUtils.importESModule(
  "moz-src:///browser/components/tiefox/TieFoxFtp.sys.mjs"
);

add_task(function test_parse_url() {
  let p = parseFtpUrl("ftp://ftp.example.com/pub/file.txt");
  Assert.equal(p.host, "ftp.example.com");
  Assert.equal(p.port, 21);
  Assert.equal(p.path, "/pub/file.txt");
  Assert.equal(p.secure, false);
  Assert.equal(p.isDirectoryHint, false);

  p = parseFtpUrl("ftps://user:secret@ftp.example.com:990/dir/");
  Assert.equal(p.implicitTls, true);
  Assert.equal(p.username, "user");
  Assert.equal(p.hasPassword, true);
  // Display form must never leak the password.
  Assert.equal(
    displayFtpUrl(p),
    "ftps://ftp.example.com/dir/"
  );

  p = parseFtpUrl("ftps://ftp.example.com/?tls=explicit");
  Assert.equal(p.explicitTls, true);
  Assert.equal(p.port, 21);

  Assert.equal(parseFtpUrl("https://example.com/"), null);
  Assert.equal(parseFtpUrl("ftp://"), null);
  Assert.equal(parseFtpUrl("not a url"), null);
});

add_task(function test_paths() {
  Assert.equal(joinFtpPath("/pub/", "a.txt"), "/pub/a.txt");
  Assert.equal(joinFtpPath("/pub", "a.txt"), "/pub/a.txt");
  Assert.equal(parentFtpPath("/pub/sub/"), "/pub/");
  Assert.equal(parentFtpPath("/pub/"), "/");
  Assert.equal(parentFtpPath("/"), "/");
});

add_task(function test_passive_replies() {
  let pasv = parsePasvResponse(
    "227 Entering Passive Mode (192,168,1,2,19,136)."
  );
  Assert.equal(pasv.host, "192.168.1.2");
  Assert.equal(pasv.port, 19 * 256 + 136);
  Assert.equal(parsePasvResponse("227 no numbers"), null);
  Assert.equal(parseEpsvResponse("229 Entering Extended Passive Mode (|||6446|)"), 6446);
  Assert.equal(parseEpsvResponse("229 (|||99999|)"), null);
});

add_task(function test_list_lines() {
  let now = Date.UTC(2026, 11, 27);
  let dir = parseListLine(
    "drwxr-xr-x 2 user group 4096 Jan  2  2024 pub",
    now
  );
  Assert.equal(dir.name, "pub");
  Assert.equal(dir.isDir, true);

  let file = parseListLine(
    "-rw-r--r-- 1 user group 12345 Dec 26 23:59 file name.txt",
    now
  );
  Assert.equal(file.name, "file name.txt");
  Assert.equal(file.size, 12345);
  Assert.equal(new Date(file.modified).getUTCFullYear(), 2026);

  let link = parseListLine(
    "lrwxrwxrwx 1 user group 7 Jan  2  2024 link -> target",
    now
  );
  Assert.equal(link.name, "link");
  Assert.equal(link.isLink, true);

  let dos = parseListLine("01-02-24  03:04PM       <DIR>          dirname", now);
  Assert.equal(dos.isDir, true);
  Assert.equal(dos.name, "dirname");

  Assert.equal(parseListLine("total 42", now), null);
  Assert.equal(
    parseListLine("drwxr-xr-x 2 u g 4096 Jan 2 2024 .", now),
    null
  );
  // Hostile names with separators are dropped.
  Assert.equal(
    parseListLine("-rw-r--r-- 1 u g 1 Jan 2 2024 ../evil", now),
    null
  );
});

add_task(function test_mlsd_and_listing() {
  let entry = parseMlsdLine(
    "Type=file;Size=99;Modify=20240102030405; readme.txt"
  );
  Assert.equal(entry.name, "readme.txt");
  Assert.equal(entry.size, 99);
  Assert.equal(
    parseMlsdLine("Type=cdir;Modify=20240102030405; ."),
    null
  );

  let entries = parseListing(
    [
      "Type=file;Size=1;Modify=20240102030405; b.txt",
      "Type=dir;Modify=20240102030405; adir",
      "Type=file;Size=2;Modify=20240102030405; a.txt",
    ].join("\r\n"),
    { mlsd: true }
  );
  Assert.deepEqual(
    entries.map(e => e.name),
    ["adir", "a.txt", "b.txt"]
  );
});

add_task(function test_decide_load() {
  let plain = parseFtpUrl("ftp://ftp.example.com/");
  Assert.equal(decideFtpLoad(plain, {}).action, "page");
  Assert.equal(
    decideFtpLoad(plain, { restricted: true }).action,
    "blocked"
  );
  Assert.equal(
    decideFtpLoad(plain, { enabled: false }).reason,
    "ftp-disabled"
  );
  let upgraded = decideFtpLoad(plain, { shieldsHttps: "strict" });
  Assert.equal(upgraded.action, "page");
  Assert.equal(upgraded.parsed.scheme, "ftps");
  Assert.equal(upgraded.parsed.port, 990);
  Assert.equal(upgraded.upgradedByShields, true);
  // Already-secure loads are untouched.
  let secure = parseFtpUrl("ftps://ftp.example.com/");
  Assert.equal(
    decideFtpLoad(secure, { shieldsHttps: "strict" }).upgradedByShields,
    undefined
  );
});

add_task(function test_format_size() {
  Assert.equal(formatFtpSize(0), "0 B");
  Assert.equal(formatFtpSize(2048), "2.0 KiB");
  Assert.equal(formatFtpSize(-1), "-");
});

add_task(function test_decide_load_proxy_and_port() {
  let plain = parseFtpUrl("ftp://ftp.example.com/");
  Assert.equal(
    decideFtpLoad(plain, { proxyConfigured: true }).reason,
    "ftp-proxy"
  );
  let customPort = parseFtpUrl("ftp://ftp.example.com:2121/");
  Assert.equal(
    decideFtpLoad(customPort, { contentTriggered: true }).reason,
    "ftp-port"
  );
  Assert.equal(decideFtpLoad(customPort, {}).action, "page");
  Assert.equal(
    decideFtpLoad(plain, { contentTriggered: true }).action,
    "page"
  );
});

add_task(function test_credential_stash_one_time() {
  const token = stashFtpCredential("alice", "secret");
  Assert.ok(!token.includes("secret"));
  const entry = takeFtpCredential(token);
  Assert.equal(entry.username, "alice");
  Assert.equal(entry.password, "secret");
  Assert.equal(takeFtpCredential(token), null);
});

add_task(function test_sanitize_local_name() {
  Assert.equal(sanitizeFtpLocalName("normal file.txt"), "normal file.txt");
  Assert.equal(sanitizeFtpLocalName("a:b*c?.txt"), "a_b_c_.txt");
  Assert.equal(sanitizeFtpLocalName("CON.txt"), "_CON.txt");
  Assert.equal(sanitizeFtpLocalName("com1"), "_com1");
  Assert.equal(sanitizeFtpLocalName("trailing. "), "trailing");
  Assert.equal(sanitizeFtpLocalName(".."), "download");
  Assert.equal(sanitizeFtpLocalName("dir/evil.exe"), "evil.exe");
  // Bidi override disguising the extension is stripped.
  Assert.equal(sanitizeFtpLocalName("evil\u202etxt.exe"), "eviltxt.exe");
});

add_task(function test_dangerous_extension() {
  Assert.equal(ftpDangerousExtension("setup.exe"), "exe");
  Assert.equal(ftpDangerousExtension("setup.txt.exe"), "exe");
  Assert.equal(ftpDangerousExtension("setup.exe.txt"), "exe");
  Assert.equal(ftpDangerousExtension("SETUP.MSI "), "msi");
  Assert.equal(ftpDangerousExtension("photo.jpg"), null);
  Assert.ok(isDangerousFtpDownloadName("addon.xpi"));
  Assert.equal(ftpDangerousExtension("app.msixbundle"), "msixbundle");
  Assert.equal(ftpDangerousExtension("app.apk"), "apk");
  Assert.equal(ftpDangerousExtension("help.chm"), "chm");
  Assert.ok(!isDangerousFtpDownloadName("notes.txt"));
});

add_task(function test_private_host_and_explicit_tls_port() {
  for (const host of [
    "127.0.0.1", "10.0.0.5", "100.64.1.2", "198.18.0.9",
    "224.0.0.1", "::ffff:127.0.0.1", "foo.localhost", "[::1]",
  ]) {
    Assert.ok(isPrivateFtpHost(host), host);
  }
  Assert.ok(!isPrivateFtpHost("ftp.example.com"));
  Assert.ok(!isPrivateFtpHost("8.8.8.8"));
  // Explicit AUTH TLS lives on port 21: a content-triggered load
  // must not be refused as a non-standard port.
  let explicit = parseFtpUrl("ftps://ftp.example.com/?tls=explicit");
  Assert.equal(explicit.port, 21);
  Assert.equal(
    decideFtpLoad(explicit, { contentTriggered: true }).action,
    "page"
  );
  Assert.equal(parsePasvResponse("227 (1,2,3,4,0,0)"), null);
});
