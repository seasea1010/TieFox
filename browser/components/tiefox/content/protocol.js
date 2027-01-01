/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

"use strict";

// Viewer for tiefox protocol handlers. Runs with system principal
// (about:tiefox-protocol). All server output is inserted as text,
// never as HTML.

(function () {
  const $ = id => document.getElementById(id);
  const params = new URLSearchParams(location.search);
  const spec = params.get("url") || "";
  const autoconnect = params.get("autoconnect") !== "0";
  let url;
  try {
    url = new URL(spec);
  } catch {
    $("out").textContent = "URLを読めませんでした: " + spec;
    return;
  }
  const scheme = url.protocol.replace(/:$/, "");
  $("title").textContent = scheme + "://";
  $("target").textContent = spec;
  document.title = spec;

  const NOTES = {
    ssh: "SSHは暗号化ターミナルのため、ブラウザ内では安全に実装できません。外部のSSHクライアントで開いてください。",
    sftp: "SFTPはSSH上のファイル転送のため、外部のSFTPクライアントで開いてください。",
    smb: "SMBはOSのファイル共有で開くのが安全です。外部アプリ（エクスプローラー等）で開いてください。",
    rdp: "RDPは外部のリモートデスクトップクライアントで開いてください。",
    irc: "IRCは外部のIRCクライアントで開いてください（チャンネルはURLのフラグメント/パス）。",
    ircs: "IRCSは外部のIRCクライアントで開いてください。",
    matrix: "Matrixは外部のMatrixクライアント（Element等）で開いてください。",
    vnc: "VNC（RFB）クライアントです。Rawエンコーディングで描画します。パスワードは保存しません。",
    gemini: "Geminiカプセルです。リンクはこのページ内で辿れます。",
    gopher: "Gopherメニューです。",
    telnet: "Telnetターミナルです。平文通信なのでパスワード入力には注意してください。",
    magnet: "magnetリンクはTidespeedへ渡せます。",
    ipfs: "IPFSゲートウェイ経由で開きます（設定 tiefox.ipfs.gateway）。",
    ipns: "IPNSゲートウェイ経由で開きます（設定 tiefox.ipfs.gateway）。",
    feed: "フィードを取得して表示します。",
    webcal: "カレンダー（iCalendar）を取得して表示します。",
    webdav: "WebDAVの一覧（PROPFIND）を表示します。",
    webdavs: "WebDAVの一覧（PROPFIND）を表示します。",
  };
  $("note").textContent = NOTES[scheme] || "";

  function log(text) {
    $("out").textContent = text;
  }
  function append(text) {
    let out = $("out");
    // Cap retained terminal output; unbounded += is O(n^2) and
    // grows the DOM forever on a chatty telnet server.
    out.textContent = (out.textContent + text).slice(-262144);
    out.scrollTop = out.scrollHeight;
  }
  function fail(e) {
    log("失敗しました: " + (e?.message || e));
  }

  // --- socket helper (same transport pattern as TieFoxFtp) ---
  function openSocket(host, port, tls) {
    let service = Cc["@mozilla.org/network/socket-transport-service;1"].getService(
      Ci.nsISocketTransportService
    );
    let transport = service.createTransport(
      tls ? ["ssl"] : [],
      host,
      port,
      null,
      null
    );
    transport.setTimeout(Ci.nsISocketTransport.TIMEOUT_CONNECT, 20);
    transport.setTimeout(Ci.nsISocketTransport.TIMEOUT_READ_WRITE, 60);
    let input = transport.openInputStream(0, 0, 0);
    let output = transport.openOutputStream(0, 0, 0);
    let binaryIn = Cc["@mozilla.org/binaryinputstream;1"].createInstance(
      Ci.nsIBinaryInputStream
    );
    binaryIn.setInputStream(input);
    let buffer = new Uint8Array(0);
    let eof = false;
    let waiters = [];
    let asyncIn = input.QueryInterface(Ci.nsIAsyncInputStream);
    let arm = () => {
      if (eof) {
        return;
      }
      asyncIn.asyncWait(
        {
          onInputStreamReady() {
            try {
              let available = input.available();
              if (available > 0) {
                let bytes = new Uint8Array(
                  binaryIn.readByteArray(available)
                );
                let merged = new Uint8Array(buffer.length + bytes.length);
                merged.set(buffer);
                merged.set(bytes, buffer.length);
                buffer = merged;
              } else {
                eof = true;
              }
            } catch {
              eof = true;
            }
            let w = waiters.splice(0);
            w.forEach(r => r());
            if (!eof) {
              arm();
            }
          },
        },
        0,
        0,
        Services.tm.mainThread
      );
    };
    arm();
    return {
      transport,
      async readAtLeast(n) {
        while (buffer.length < n && !eof) {
          await new Promise(r => waiters.push(r));
        }
        let out = buffer.slice(0, n);
        buffer = buffer.slice(out.length);
        return out;
      },
      async readAll(maxBytes = 8 * 1024 * 1024) {
        let chunks = [];
        let total = 0;
        while (!eof && total < maxBytes) {
          if (buffer.length) {
            chunks.push(buffer);
            total += buffer.length;
            buffer = new Uint8Array(0);
          } else {
            await new Promise(r => waiters.push(r));
          }
        }
        if (buffer.length) {
          chunks.push(buffer);
          buffer = new Uint8Array(0);
        }
        let out = new Uint8Array(chunks.reduce((a, c) => a + c.length, 0));
        let off = 0;
        for (let c of chunks) {
          out.set(c, off);
          off += c.length;
        }
        return out;
      },
      onData(cb) {
        let pump = async () => {
          for (;;) {
            if (buffer.length) {
              let data = buffer;
              buffer = new Uint8Array(0);
              cb(data);
            } else if (eof) {
              cb(null);
              return;
            } else {
              await new Promise(r => waiters.push(r));
            }
          }
        };
        pump();
      },
      write(data) {
        let bytes =
          typeof data == "string" ? new TextEncoder().encode(data) : data;
        this.writeBytes(bytes);
      },
      writeBytes(bytes) {
        let binaryOut = Cc[
          "@mozilla.org/binaryoutputstream;1"
        ].createInstance(Ci.nsIBinaryOutputStream);
        binaryOut.setOutputStream(output);
        binaryOut.writeByteArray(bytes);
      },
      close() {
        try {
          transport.close(Cr.NS_OK);
        } catch {}
      },
    };
  }

  async function gemini() {
    let port = url.port ? Number(url.port) : 1965;
    let sock = openSocket(url.hostname, port, true);
    sock.write(spec.split("#")[0] + "\r\n");
    let data = await sock.readAll();
    sock.close();
    let text = new TextDecoder().decode(data);
    let nl = text.indexOf("\r\n");
    let header = nl >= 0 ? text.slice(0, nl) : text;
    let body = nl >= 0 ? text.slice(nl + 2) : "";
    let m = /^(\d{2})\s*(.*)$/.exec(header);
    if (!m) {
      log("Gemini応答を読めませんでした:\n" + text.slice(0, 2000));
      return;
    }
    let status = Number(m[1]);
    if (status >= 30 && status < 40 && m[2]) {
      // Server-controlled redirect: never into internal pages or
      // other privileged schemes from this system-principal page.
      let dest = new URL(m[2], spec);
      if (!["gemini:", "https:", "http:"].includes(dest.protocol)) {
        log("許可されていないリダイレクト先です: " + dest.href);
        return;
      }
      location.href = dest.href;
      return;
    }
    if (status == 10 || status == 11) {
      log((m[2] || "入力してください") + "\n下の入力欄から送信できます。");
      $("input-row").hidden = false;
      $("send").onclick = () => {
        let q = $("line").value;
        location.href =
          spec.split("?")[0] + "?" + encodeURIComponent(q);
      };
      return;
    }
    if (status < 20 || status >= 30) {
      log("Geminiステータス " + status + ": " + m[2] + "\n\n" + body);
      return;
    }
    // Render gemtext as text with clickable => links.
    let out = $("out");
    out.textContent = "";
    for (let line of body.split("\n")) {
      let link = /^=>\s*(\S+)(?:\s+(.*))?$/.exec(line.trim());
      if (link) {
        let a = document.createElement("a");
        let dest = new URL(link[1], spec);
        a.href = ["gemini:", "gopher:", "https:", "http:", "mailto:"].includes(
          dest.protocol
        )
          ? dest.href
          : "#";
        a.textContent = link[2] || link[1];
        out.append(a, document.createTextNode("\n"));
      } else {
        out.append(document.createTextNode(line + "\n"));
      }
    }
  }

  async function gopher() {
    let port = url.port ? Number(url.port) : 70;
    let selector = decodeURIComponent(url.pathname || "/");
    if (selector.length > 1 && /^\/[0-9a-zA-Z]/.test(selector)) {
      selector = selector.slice(2) || "/";
    }
    let sock = openSocket(url.hostname, port, false);
    sock.write(selector + "\r\n");
    let data = await sock.readAll();
    sock.close();
    let text = new TextDecoder().decode(data);
    let out = $("out");
    out.textContent = "";
    for (let line of text.split("\r\n")) {
      let parts = line.split("\t");
      if (parts.length >= 4 && parts[0].length > 1) {
        let type = parts[0][0];
        let label = parts[0].slice(1);
        let sel = parts[1];
        let host = parts[2];
        let p = parts[3];
        if (type == "i" || type == "3") {
          out.append(document.createTextNode(label + "\n"));
        } else {
          let a = document.createElement("a");
          a.href =
            /^[a-z0-9.-]+$/i.test(host) && /^\d{1,5}$/.test(p)
              ? "gopher://" + host + ":" + p + "/" + type + encodeURI(sel)
              : "#";
          a.textContent = "[" + type + "] " + label;
          out.append(a, document.createTextNode("\n"));
        }
      } else {
        out.append(document.createTextNode(line + "\n"));
      }
    }
  }

  function telnet() {
    let port = url.port ? Number(url.port) : 23;
    let sock = openSocket(url.hostname, port, false);
    $("out").id = "out";
    $("out").classList.add("term");
    log("");
    $("input-row").hidden = false;
    sock.onData(data => {
      if (!data) {
        append("\n[切断されました]\n");
        return;
      }
      // Strip IAC negotiation sequences (255 cmd opt).
      let clean = [];
      for (let i = 0; i < data.length; i++) {
        if (data[i] == 255) {
          i += data[i + 1] == 250 ? 0 : 2;
          if (data[i - 1] == 250) {
            while (i < data.length && !(data[i] == 255 && data[i + 1] == 240)) {
              i++;
            }
            i++;
          }
          continue;
        }
        clean.push(data[i]);
      }
      append(new TextDecoder().decode(new Uint8Array(clean)));
    });
    let send = () => {
      sock.write($("line").value + "\r\n");
      $("line").value = "";
    };
    $("send").onclick = send;
    $("line").addEventListener("keydown", e => {
      if (e.key == "Enter" && !e.isComposing && e.keyCode !== 229) {
        send();
      }
    });
  }

  async function vnc() {
    $("auth-row").hidden = false;
    let port = url.port ? Number(url.port) : 5900;
    if (port < 100 && port > 0) {
      port += 5900; // display number form vnc://host:1
    }
    let sock = openSocket(url.hostname, port, false);
    let readExact = async n => {
      let data = await sock.readAtLeast(n);
      if (data.length < n) {
        throw new Error("VNCサーバーが切断しました");
      }
      return data;
    };
    let version = new TextDecoder().decode(await readExact(12));
    if (!version.startsWith("RFB ")) {
      throw new Error("RFBサーバーではありません: " + version);
    }
    sock.writeBytes(new TextEncoder().encode("RFB 003.008\n"));
    let secCount = (await readExact(1))[0];
    if (!secCount) {
      throw new Error("VNCセキュリティ方式がありません");
    }
    let secTypes = await readExact(secCount);
    let chosen = secTypes.includes(1) ? 1 : secTypes.includes(2) ? 2 : 0;
    if (!chosen) {
      throw new Error(
        "対応セキュリティ方式がありません（None/VNC認証のみ）: " +
          [...secTypes].join(",")
      );
    }
    sock.writeBytes(new Uint8Array([chosen]));
    if (chosen == 2) {
      // VNC authentication: DES challenge. WebCrypto has no DES;
      // refuse honestly instead of faking it.
      throw new Error(
        "このサーバーはVNCパスワード認証（DES）が必要です。ブラウザ内ではDESを安全に実装できないため、パスワードなし/None認証のサーバーか外部VNCクライアントを使ってください。"
      );
    }
    let secResult = new DataView((await readExact(4)).buffer).getUint32(0);
    if (secResult !== 0) {
      throw new Error("VNC認証に失敗しました");
    }
    sock.writeBytes(new Uint8Array([1])); // shared
    let init = await readExact(24);
    let view = new DataView(init.buffer, init.byteOffset);
    let width = view.getUint16(0);
    let height = view.getUint16(2);
    let nameLen = view.getUint32(20);
    if (
      !width ||
      !height ||
      width > 16384 ||
      height > 16384 ||
      width * height > 67108864 ||
      nameLen > 4096
    ) {
      throw new Error("VNCサーバーの画面サイズが不正です");
    }
    let name = new TextDecoder().decode(await readExact(nameLen));
    log("接続しました: " + name + " (" + width + "x" + height + ")");
    let canvas = $("screen");
    canvas.width = width;
    canvas.height = height;
    canvas.hidden = false;
    let ctx = canvas.getContext("2d");
    // SetPixelFormat: 32bpp, depth 24, little-endian, true-colour.
    let pf = new Uint8Array(20);
    pf[0] = 0;
    pf[4] = 32;
    pf[5] = 24;
    pf[6] = 0;
    pf[7] = 1;
    let pfView = new DataView(pf.buffer);
    pfView.setUint16(8, 255);
    pfView.setUint16(10, 255);
    pfView.setUint16(12, 255);
    pf[14] = 16;
    pf[15] = 8;
    pf[16] = 0;
    sock.writeBytes(pf);
    // SetEncodings: Raw only.
    let enc = new Uint8Array(8);
    enc[0] = 2;
    new DataView(enc.buffer).setUint16(2, 1);
    new DataView(enc.buffer).setInt32(4, 0);
    sock.writeBytes(enc);
    let requestUpdate = incremental => {
      let req = new Uint8Array(10);
      req[0] = 3;
      req[1] = incremental ? 1 : 0;
      let v = new DataView(req.buffer);
      v.setUint16(2, 0);
      v.setUint16(4, 0);
      v.setUint16(6, width);
      v.setUint16(8, height);
      sock.writeBytes(req);
    };
    requestUpdate(false);
    // Pointer + key forwarding.
    canvas.addEventListener("mousemove", e => {
      let rect = canvas.getBoundingClientRect();
      let x = Math.floor(((e.clientX - rect.left) / rect.width) * width);
      let y = Math.floor(((e.clientY - rect.top) / rect.height) * height);
      let msg = new Uint8Array(6);
      msg[0] = 5;
      msg[1] = e.buttons & 1 ? 1 : 0;
      let v = new DataView(msg.buffer);
      v.setUint16(2, x);
      v.setUint16(4, y);
      sock.writeBytes(msg);
    });
    canvas.tabIndex = 0;
    canvas.addEventListener("keydown", e => {
      let keysym = e.key.length == 1 ? e.key.codePointAt(0) : 0;
      if (!keysym) {
        return;
      }
      let msg = new Uint8Array(8);
      msg[0] = 4;
      msg[1] = 1;
      new DataView(msg.buffer).setUint32(4, keysym);
      sock.writeBytes(msg);
      msg[1] = 0;
      sock.writeBytes(msg);
    });
    for (;;) {
      let type = (await readExact(1))[0];
      if (type == 0) {
        let head = await readExact(3);
        let rects = new DataView(head.buffer, head.byteOffset).getUint16(1);
        for (let i = 0; i < rects; i++) {
          let rh = await readExact(12);
          let rv = new DataView(rh.buffer, rh.byteOffset);
          let x = rv.getUint16(0);
          let y = rv.getUint16(2);
          let w = rv.getUint16(4);
          let h = rv.getUint16(6);
          let encoding = rv.getInt32(8);
          if (encoding !== 0) {
            throw new Error("未対応のVNCエンコーディング: " + encoding);
          }
          if (x + w > width || y + h > height || w * h > 16777216) {
            throw new Error("VNC矩形が画面外です");
          }
          let pixels = await readExact(w * h * 4);
          let image = ctx.createImageData(w, h);
          for (let p = 0; p < w * h; p++) {
            image.data[p * 4] = pixels[p * 4 + 2];
            image.data[p * 4 + 1] = pixels[p * 4 + 1];
            image.data[p * 4 + 2] = pixels[p * 4];
            image.data[p * 4 + 3] = 255;
          }
          ctx.putImageData(image, x, y);
        }
        requestUpdate(true);
      } else if (type == 1) {
        let head = await readExact(5);
        let count = new DataView(head.buffer, head.byteOffset).getUint16(3);
        await readExact(count * 6);
      } else if (type == 2) {
        // Bell: ignore.
      } else if (type == 3) {
        let head = await readExact(7);
        let len = new DataView(head.buffer, head.byteOffset).getUint32(3);
        await readExact(len);
      } else {
        throw new Error("不明なVNCメッセージ: " + type);
      }
    }
  }

  async function fetchText(target, options) {
    let res = await fetch(target, {
      ...options,
      credentials: "omit",
      signal: AbortSignal.timeout(30000),
    });
    if (!res.ok) {
      throw new Error("HTTP " + res.status + " " + res.statusText);
    }
    // Bounded read: a feed/WebDAV endpoint must not be able to
    // exhaust memory with an unbounded body.
    let reader = res.body.getReader();
    let chunks = [];
    let total = 0;
    for (;;) {
      let { done, value } = await reader.read();
      if (done) {
        break;
      }
      total += value.length;
      if (total > 8 * 1024 * 1024) {
        await reader.cancel();
        throw new Error("応答が大きすぎます（8MB超）");
      }
      chunks.push(value);
    }
    let bytes = new Uint8Array(total);
    let off = 0;
    for (let chunk of chunks) {
      bytes.set(chunk, off);
      off += chunk.length;
    }
    return new TextDecoder().decode(bytes);
  }

  async function feed() {
    let target = spec;
    if (scheme == "feed") {
      target = spec.slice(5);
      if (!/^https?:/i.test(target)) {
        target = "https://" + target.replace(/^\/\//, "");
      }
    } else if (scheme == "webcal") {
      target = "https://" + spec.slice("webcal://".length);
    }
    let text = await fetchText(target);
    if (scheme == "webcal") {
      log(text.slice(0, 200000));
      return;
    }
    let doc = new DOMParser().parseFromString(text, "text/xml");
    let items = [...doc.querySelectorAll("item, entry")];
    if (!items.length) {
      log(text.slice(0, 200000));
      return;
    }
    let out = $("out");
    out.textContent = "";
    let title =
      doc.querySelector("channel > title, feed > title")?.textContent || "";
    out.append(document.createTextNode(title + "\n\n"));
    for (let item of items.slice(0, 100)) {
      let t = item.querySelector("title")?.textContent || "(無題)";
      let link =
        item.querySelector("link")?.textContent ||
        item.querySelector("link")?.getAttribute("href") ||
        "";
      let date =
        item.querySelector("pubDate, published, updated")?.textContent || "";
      if (/^https?:/i.test(link)) {
        let a = document.createElement("a");
        a.href = link;
        a.textContent = t;
        out.append(a);
      } else {
        out.append(document.createTextNode(t));
      }
      out.append(document.createTextNode("  " + date + "\n"));
    }
  }

  async function webdav() {
    let target =
      (scheme == "webdavs" ? "https://" : "http://") +
      url.host +
      url.pathname;
    let text = await fetchText(target, {
      method: "PROPFIND",
      headers: { Depth: "1", "Content-Type": "application/xml" },
      body: '<?xml version="1.0"?><propfind xmlns="DAV:"><prop><displayname/><getcontentlength/><resourcetype/></prop></propfind>',
    });
    let doc = new DOMParser().parseFromString(text, "text/xml");
    let responses = [...doc.getElementsByTagNameNS("DAV:", "response")];
    if (!responses.length) {
      log(text.slice(0, 200000));
      return;
    }
    let out = $("out");
    out.textContent = "";
    for (let r of responses) {
      let href =
        r.getElementsByTagNameNS("DAV:", "href")[0]?.textContent || "";
      let isDir = !!r.getElementsByTagNameNS("DAV:", "collection")[0];
      let size =
        r.getElementsByTagNameNS("DAV:", "getcontentlength")[0]
          ?.textContent || "";
      let a = document.createElement("a");
      a.href = scheme + "://" + url.host + href;
      let label = href;
      try {
        label = decodeURIComponent(href);
      } catch {}
      a.textContent = (isDir ? "[DIR] " : "") + label;
      out.append(a, document.createTextNode("  " + size + "\n"));
    }
  }

  function ipfs() {
    let gateway = "https://ipfs.io";
    try {
      gateway =
        Services.prefs.getStringPref("tiefox.ipfs.gateway", gateway) ||
        gateway;
    } catch {}
    let path = spec.replace(/^(ipfs|ipns):\/\//, "/$1/");
    let gatewayUrl;
    try {
      gatewayUrl = new URL(gateway);
    } catch {
      gatewayUrl = null;
    }
    if (
      !gatewayUrl ||
      !["https:", "http:"].includes(gatewayUrl.protocol) ||
      gatewayUrl.username ||
      gatewayUrl.password
    ) {
      log("IPFSゲートウェイ設定が不正です: " + gateway);
      return;
    }
    log("ゲートウェイで開きます: " + gateway + path);
    location.href = gateway.replace(/\/$/, "") + path;
  }

  async function magnet() {
    $("tidespeed").hidden = false;
    log("magnetリンクです。Tidespeedへ渡すか、外部アプリで開いてください。\n\n" + spec);
  }

  function external() {
    $("external").hidden = false;
    log(
      "このプロトコルは外部アプリで開きます。\n\n" +
        spec +
        "\n\n「外部アプリで開く」を押すとOSの既定アプリへ渡します。"
    );
  }

  $("external").addEventListener("click", () => {
    try {
      let service = Cc[
        "@mozilla.org/uriloader/external-protocol-service;1"
      ].getService(Ci.nsIExternalProtocolService);
      service.loadURI(Services.io.newURI(spec));
    } catch (e) {
      fail(e);
    }
  });
  $("tidespeed").addEventListener("click", async () => {
    try {
      const { TieFoxPhase4 } = ChromeUtils.importESModule(
        "resource:///modules/TieFoxPhase4.sys.mjs"
      );
      await TieFoxPhase4.delegateToTidespeed(spec);
      log("Tidespeedへ渡しました。");
    } catch (e) {
      fail(e);
    }
  });

  async function connect() {
    $("connect").disabled = true;
    log("接続中…");
    try {
      if (scheme == "gemini") {
        await gemini();
      } else if (scheme == "gopher") {
        await gopher();
      } else if (scheme == "telnet") {
        telnet();
      } else if (scheme == "vnc") {
        await vnc();
      } else if (scheme == "feed" || scheme == "webcal") {
        await feed();
      } else if (scheme == "webdav" || scheme == "webdavs") {
        await webdav();
      } else if (scheme == "ipfs" || scheme == "ipns") {
        ipfs();
      } else if (scheme == "magnet") {
        await magnet();
      } else {
        external();
      }
    } catch (e) {
      fail(e);
    } finally {
      $("connect").disabled = false;
    }
  }
  $("connect").addEventListener("click", connect);
  if (autoconnect) {
    connect();
  } else {
    log("リンクから開かれたため、自動接続していません。「接続」を押してください。");
  }
})();
