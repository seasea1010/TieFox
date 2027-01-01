/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// FTP directory listing page (about:tiefox-ftp, reached via ftp://
// and ftps://). Classic script like the other TieFox internal pages.
// Everything the server sends (file names above all) is rendered via
// textContent only: this page runs with chrome privileges, so a
// hostile listing must never become markup.

"use strict";

(function () {
  const {
    parseFtpUrl,
    displayFtpUrl,
    joinFtpPath,
    parentFtpPath,
    formatFtpSize,
    TieFoxFtpClient,
    stashFtpCredential,
    takeFtpCredential,
    sanitizeFtpLocalName,
    ftpDangerousExtension,
  } = ChromeUtils.importESModule(
    "moz-src:///browser/components/tiefox/TieFoxFtp.sys.mjs"
  );

  const $ = id => document.getElementById(id);
  const params = new URLSearchParams(location.search);
  const parsed = parseFtpUrl(params.get("url") || "");
  // Credentials arrive via the one-time in-memory stash, never in
  // the URL. Taking the token destroys it.
  const stashed = params.get("cred")
    ? takeFtpCredential(params.get("cred"))
    : null;
  let username = stashed?.username || "";
  let password = stashed?.password || "";
  const cameFromUrlCredential = !!stashed;
  let client = null;
  let currentDir = parsed ? parsed.path : "/";
  let currentEntries = [];
  let transferBusy = false;
  let lastSavedFile = null;

  // Scrub the query (including the one-time token) from the visible
  // address right away; credentials live only in this closure.
  try {
    history.replaceState(null, "", displayFtpUrl(parsed));
  } catch {}

  function setStatus(text) {
    $("status").textContent = text;
  }

  function showError(error) {
    let box = $("error");
    box.hidden = false;
    box.textContent =
      "エラー: " + (error && error.message ? error.message : String(error));
    setStatus("");
  }

  function clearError() {
    $("error").hidden = true;
    $("error").textContent = "";
  }

  function log(line) {
    let el = $("log");
    el.textContent += line + "\n";
    // Bound the log: a chatty/hostile server must not grow the
    // page (and memory) without limit.
    if (el.textContent.length > 200000) {
      el.textContent = el.textContent.slice(-100000);
    }
  }

  function showProgress(done, total, label) {
    let wrap = $("progress-wrap");
    wrap.hidden = false;
    let bar = $("progress");
    if (total > 0) {
      bar.max = total;
      bar.value = done;
    } else {
      bar.removeAttribute("value");
    }
    $("progress-text").textContent =
      label +
      " " +
      formatFtpSize(done) +
      (total > 0 ? " / " + formatFtpSize(total) : "");
  }

  function hideProgress() {
    $("progress-wrap").hidden = true;
  }

  function navigate(path) {
    if (transferBusy) {
      setStatus("転送中です。終わるか中止してから移動してください。");
      return;
    }
    // Real navigation through the ftp handler, so history, the
    // restriction list and TieShields checks all run again.
    let target = { ...parsed, path };
    let url = displayFtpUrl(target);
    if (username && username !== "anonymous" && password) {
      // Carry the login to the next directory through the one-time
      // stash again -- never by re-embedding the password in the
      // URL, where history/session restore would keep it. The
      // fragment carries only the expiring one-time token. Form
      // logins are carried the same way, so form login survives
      // directory navigation without a password in the URL.
      url +=
        "#tiefox-cred=" +
        encodeURIComponent(stashFtpCredential(username, password));
    }
    location.href = url;
  }

  let clientPromise = null;
  async function ensureClient() {
    if (client) {
      return client;
    }
    if (clientPromise) {
      return clientPromise;
    }
    clientPromise = (async () => {
      let fresh = new TieFoxFtpClient(parsed, { onLog: log });
      try {
        await fresh.connect();
        await fresh.login(username, password);
      } catch (e) {
        // A failed connect/login must not leave a broken client
        // cached for every later operation.
        try {
          fresh.abort();
        } catch {}
        throw e;
      }
      client = fresh;
      $("whoami").textContent =
        client.loggedInAs === "anonymous"
          ? "匿名ログイン中"
          : client.loggedInAs + " としてログイン中";
      return client;
    })();
    try {
      return await clientPromise;
    } finally {
      clientPromise = null;
    }
  }

  async function refreshListing() {
    clearError();
    setStatus("一覧を取得しています…");
    let ftp = await ensureClient();
    currentEntries = await ftp.list(currentDir);
    renderListing();
    setStatus("");
  }

  function renderListing() {
    $("listing-view").hidden = false;
    $("file-view").hidden = true;
    $("login-form").hidden = true;
    let body = $("listing-body");
    body.textContent = "";

    if (currentDir !== "/") {
      let row = document.createElement("tr");
      let nameCell = document.createElement("td");
      let link = document.createElement("a");
      link.href = displayFtpUrl({ ...parsed, path: parentFtpPath(currentDir) });
      link.textContent = "上のディレクトリへ";
      link.addEventListener("click", event => {
        event.preventDefault();
        navigate(parentFtpPath(currentDir));
      });
      nameCell.appendChild(link);
      row.append(nameCell, td(""), td(""), td(""));
      body.appendChild(row);
    }

    for (let entry of currentEntries) {
      let row = document.createElement("tr");
      let nameCell = document.createElement("td");
      let link = document.createElement("a");
      let entryPath = joinFtpPath(currentDir, entry.name);
      link.href = displayFtpUrl({
        ...parsed,
        path: entry.isDir ? entryPath + "/" : entryPath,
      });
      link.textContent = entry.name + (entry.isDir ? "/" : "");
      link.addEventListener("click", event => {
        event.preventDefault();
        if (entry.isDir) {
          navigate(entryPath + "/");
        } else {
          downloadEntry(entry).catch(showError);
        }
      });
      nameCell.appendChild(link);
      row.appendChild(nameCell);
      row.appendChild(td(entry.isDir ? "-" : formatFtpSize(entry.size), "size"));
      row.appendChild(
        td(
          entry.modified
            ? new Date(entry.modified).toLocaleString("ja-JP")
            : "-",
          "date"
        )
      );
      let ops = td("", "ops");
      if (!entry.isDir) {
        ops.appendChild(opButton("ダウンロード", () => downloadEntry(entry)));
      }
      ops.appendChild(opButton("名前変更", () => renameEntry(entry)));
      ops.appendChild(opButton("削除", () => deleteEntry(entry)));
      row.appendChild(ops);
      body.appendChild(row);
    }
    if (!currentEntries.length) {
      let row = document.createElement("tr");
      let cell = td("（空のディレクトリ）");
      cell.colSpan = 4;
      row.appendChild(cell);
      body.appendChild(row);
    }
  }

  function td(text, className) {
    let cell = document.createElement("td");
    if (className) {
      cell.className = className;
    }
    cell.textContent = text;
    return cell;
  }

  function opButton(label, handler) {
    let button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.addEventListener("click", () => {
      clearError();
      Promise.resolve()
        .then(handler)
        .catch(showError);
    });
    return button;
  }

  // Follow the same save-location settings as normal downloads
  // (browser.download.*) instead of always showing a picker.
  function downloadDirectory() {
    try {
      let folderList = Services.prefs.getIntPref(
        "browser.download.folderList",
        1
      );
      if (folderList === 2) {
        return Services.prefs.getComplexValue(
          "browser.download.dir",
          Ci.nsIFile
        );
      }
      if (folderList === 0) {
        return Services.dirsvc.get("Desk", Ci.nsIFile);
      }
      return Services.dirsvc.get("DfltDwnld", Ci.nsIFile);
    } catch {
      return null;
    }
  }

  function uniqueFileIn(dir, leafName) {
    let file = dir.clone();
    file.append(leafName);
    if (!file.exists()) {
      return file;
    }
    let dot = leafName.lastIndexOf(".");
    let stem = dot > 0 ? leafName.slice(0, dot) : leafName;
    let ext = dot > 0 ? leafName.slice(dot) : "";
    for (let i = 1; i < 1000; i++) {
      let candidate = dir.clone();
      candidate.append(stem + " (" + i + ")" + ext);
      if (!candidate.exists()) {
        return candidate;
      }
    }
    return file;
  }

  function pickSaveFile(suggestedName) {
    return new Promise((resolve, reject) => {
      let picker = Cc["@mozilla.org/filepicker;1"].createInstance(
        Ci.nsIFilePicker
      );
      picker.init(
        window.browsingContext,
        "保存先を選んでください",
        Ci.nsIFilePicker.modeSave
      );
      picker.defaultString = suggestedName;
      try {
        picker.displayDirectory =
          Services.prefs.getComplexValue(
            "browser.download.lastDir",
            Ci.nsIFile
          ) || downloadDirectory();
      } catch {
        try {
          picker.displayDirectory = downloadDirectory();
        } catch {}
      }
      picker.appendFilters(Ci.nsIFilePicker.filterAll);
      picker.open(result => {
        if (result === Ci.nsIFilePicker.returnCancel || !picker.file) {
          resolve(null);
        } else {
          try {
            Services.prefs.setComplexValue(
              "browser.download.lastDir",
              Ci.nsIFile,
              picker.file.parent
            );
          } catch {}
          resolve(picker.file);
        }
      });
    });
  }

  async function resolveSaveFile(localName) {
    let useDownloadDir = true;
    try {
      useDownloadDir = Services.prefs.getBoolPref(
        "browser.download.useDownloadDir",
        true
      );
    } catch {}
    if (useDownloadDir) {
      let dir = downloadDirectory();
      if (dir) {
        return uniqueFileIn(dir, localName);
      }
    }
    return pickSaveFile(localName);
  }

  function confirmDangerousDownload(name, { skipPlainWarning = false } = {}) {
    let ext = ftpDangerousExtension(name);
    let bidi = /[\u202a-\u202e\u2066-\u2069]/.test(name);
    if (!ext && !bidi && (parsed.secure || skipPlainWarning)) {
      return true;
    }
    let lines = [];
    if (ext) {
      lines.push(
        "このファイルは実行できる形式（." +
          ext +
          "）です。開くとプログラムが実行される可能性があります。"
      );
    }
    if (bidi) {
      lines.push(
        "ファイル名に表示を偽装できる特殊文字が含まれています。拡張子をよく確認してください。"
      );
    }
    if (!parsed.secure && !skipPlainWarning) {
      lines.push(
        "平文 FTP のため、途中で内容が書き換えられていても検知できません。"
      );
    }
    if (!lines.length) {
      return true;
    }
    return confirm(
      lines.join("\n") + "\n\n" + name + " をダウンロードしますか？"
    );
  }

  async function writeMotw(file) {
    // Mark-of-the-Web on Windows, so SmartScreen treats an FTP
    // download like a browser download. Best effort only.
    try {
      if (Services.appinfo.OS !== "WINNT") {
        return;
      }
      await IOUtils.writeUTF8(
        file.path + ":Zone.Identifier",
        "[ZoneTransfer]\nZoneId=3\n"
      );
    } catch {}
  }

  async function downloadPath(path, name, size) {
    if (transferBusy) {
      setStatus("別の転送が進行中です。");
      return;
    }
    // Claim before any await (confirm/picker/stat): claiming only
    // once the stream opened let a second click start a parallel
    // transfer on the same client during the picker.
    transferBusy = true;
    try {
      await downloadPathInner(path, name, size);
    } finally {
      transferBusy = false;
      hideProgress();
    }
  }

  async function downloadPathInner(path, name, size) {
    if (!confirmDangerousDownload(name)) {
      return;
    }
    let localName = sanitizeFtpLocalName(name);
    let file = await resolveSaveFile(localName);
    if (!file) {
      return;
    }
    // The picker may rename the target to a dangerous extension
    // the remote name did not have; warn on the final local name.
    if (
      file.leafName !== localName &&
      ftpDangerousExtension(file.leafName) &&
      ftpDangerousExtension(file.leafName) !== ftpDangerousExtension(name) &&
      !confirmDangerousDownload(file.leafName, { skipPlainWarning: true })
    ) {
      return;
    }
    if (size > 0) {
      try {
        let available = file.parent.diskSpaceAvailable;
        if (available >= 0 && available < size) {
          throw new Error(
            "保存先の空き容量が足りません（必要: " +
              formatFtpSize(size) +
              "）"
          );
        }
      } catch (e) {
        if (/空き容量/.test(e.message || "")) {
          throw e;
        }
      }
    }
    let ftp = await ensureClient();
    if (!size) {
      // Listing size can be unknown/zero; ask the server so the
      // completed .part can still be size-verified before it
      // replaces anything.
      try {
        let info = await ftp.stat(path);
        if (info && !info.isDir && info.size > 0) {
          size = info.size;
        }
      } catch {}
    }
    // Download to a .part sibling first and only replace the target
    // after the transfer completed and the size checks out. The old
    // code truncated the chosen existing file before RETR even
    // started, so any failure destroyed it.
    let part = uniqueFileIn(file.parent, file.leafName + ".part");
    let stream = Cc[
      "@mozilla.org/network/file-output-stream;1"
    ].createInstance(Ci.nsIFileOutputStream);
    try {
      // PR_WRONLY | PR_CREATE_FILE | PR_TRUNCATE, 0644. `part` is a
      // fresh unique name, so truncating it cannot touch user data.
      stream.init(part, 0x02 | 0x08 | 0x20, 0o644, 0);
    } catch (e) {
      try {
        if (part.exists()) {
          part.remove(false);
        }
      } catch {}
      throw e;
    }
    let binary = Cc["@mozilla.org/binaryoutputstream;1"].createInstance(
      Ci.nsIBinaryOutputStream
    );
    binary.setOutputStream(stream);
    let done = 0;
    try {
      await ftp.download(path, chunk => {
        binary.writeByteArray(Array.from(chunk));
        done += chunk.length;
        showProgress(done, size || 0, name + " をダウンロード中");
      });
      binary.flush();
      if (size > 0 && done !== size) {
        throw new Error(
          "サイズが一致しません（" +
            formatFtpSize(done) +
            " / " +
            formatFtpSize(size) +
            "）。保存しませんでした。"
        );
      }
      try { binary.close(); } catch {}
      try { stream.close(); } catch {}
      // Replace via a backup rename so a failed move cannot leave
      // neither the old nor the new file.
      let backup = null;
      if (file.exists()) {
        backup = uniqueFileIn(
          file.parent,
          file.leafName + ".tiefox-backup"
        );
        file.moveTo(file.parent, backup.leafName);
      }
      try {
        part.moveTo(file.parent, file.leafName);
      } catch (e) {
        if (backup && backup.exists() && !file.exists()) {
          try {
            backup.moveTo(file.parent, file.leafName);
            backup = null;
          } catch {}
        }
        throw e;
      }
      if (backup) {
        try {
          backup.remove(false);
        } catch {}
      }
      await writeMotw(file);
      lastSavedFile = file;
      $("saved-path").textContent = file.path + " に保存しました";
      $("saved-wrap").hidden = false;
      setStatus(name + " を保存しました（" + formatFtpSize(done) + "）");
    } catch (e) {
      try { binary.close(); } catch {}
      try { stream.close(); } catch {}
      try {
        if (part.exists()) {
          part.remove(false);
        }
      } catch {}
      if (/中止/.test(e.message || "")) {
        client = null;
        setStatus("ダウンロードを中止しました。再接続するには再読み込みしてください。");
        return;
      }
      throw e;
    }
  }

  async function downloadEntry(entry) {
    await downloadPath(
      joinFtpPath(currentDir, entry.name),
      entry.name,
      entry.size
    );
  }

  async function renameEntry(entry) {
    let next = prompt("新しい名前", entry.name);
    if (!next || next === entry.name) {
      return;
    }
    if (/[\/\\\x00-\x1f\x7f]/.test(next) || next === "." || next === "..") {
      throw new Error("その名前は使えません");
    }
    let ftp = await ensureClient();
    await ftp.rename(
      joinFtpPath(currentDir, entry.name),
      joinFtpPath(currentDir, next)
    );
    await refreshListing();
  }

  async function deleteEntry(entry) {
    if (!confirm(entry.name + " を削除しますか？")) {
      return;
    }
    let ftp = await ensureClient();
    await ftp.remove(joinFtpPath(currentDir, entry.name), entry.isDir);
    await refreshListing();
  }

  async function uploadFile(file) {
    if (transferBusy) {
      setStatus("別の転送が進行中です。");
      return;
    }
    // Claim before the fresh-listing/confirm/read awaits, for the
    // same reason as downloadPath.
    transferBusy = true;
    try {
      await uploadFileInner(file);
    } finally {
      transferBusy = false;
      hideProgress();
    }
  }

  async function uploadFileInner(file) {
    // Re-check against a fresh listing: the displayed one may be
    // stale, and overwriting a file created since then must still
    // ask first.
    let ftp = await ensureClient();
    try {
      currentEntries = await ftp.list(currentDir);
    } catch {}
    let exists = currentEntries.some(e => e.name === file.name);
    if (
      exists &&
      !confirm(file.name + " は既にあります。上書きしますか？")
    ) {
      return;
    }
    if (!parsed.secure) {
      let ok = confirm(
        "平文 FTP でアップロードします。内容は暗号化されません。続けますか？"
      );
      if (!ok) {
        return;
      }
    }
    let bytes = new Uint8Array(await file.arrayBuffer());
    try {
      await ftp.upload(
        joinFtpPath(currentDir, file.name),
        bytes,
        (done, total) =>
          showProgress(done, total, file.name + " をアップロード中")
      );
      // Verify the stored size when the server supports MLST.
      try {
        let info = await ftp.stat(joinFtpPath(currentDir, file.name));
        if (info && info.size && info.size !== bytes.length) {
          throw new Error(
            "アップロード後のサイズが一致しません（" +
              formatFtpSize(info.size) +
              " / " +
              formatFtpSize(bytes.length) +
              "）"
          );
        }
      } catch (e) {
        if (/サイズが一致/.test(e.message || "")) {
          throw e;
        }
      }
      setStatus(file.name + " をアップロードしました");
    } catch (e) {
      if (/中止/.test(e.message || "")) {
        client = null;
        setStatus("アップロードを中止しました。再接続するには再読み込みしてください。");
        return;
      }
      throw e;
    }
    await refreshListing();
  }

  function showLoginForm() {
    $("login-form").hidden = false;
    $("listing-view").hidden = true;
    $("file-view").hidden = true;
    $("login-user").value = username || "";
    setStatus("");
  }

  async function start() {
    if (!parsed) {
      showError(new Error("FTP のアドレスを理解できませんでした"));
      return;
    }
    document.title = "Index of " + displayFtpUrl(parsed);
    $("heading").textContent = "Index of " + displayFtpUrl(parsed);
    if (parsed.secure) {
      let note = $("secure-note");
      note.hidden = false;
      note.textContent = parsed.implicitTls
        ? "FTPS（暗黙的 TLS）で接続します。"
        : "FTPS（AUTH TLS）で接続します。";
    } else {
      $("plain-warning").hidden = false;
    }
    if (params.get("upgraded")) {
      let note = $("secure-note");
      note.hidden = false;
      note.textContent =
        "TieShields の設定により、平文 FTP から FTPS へ切り替えました。";
    }

    // Link-triggered loads do not auto-connect: show the form so
    // connecting is an explicit user action.
    if (params.get("autoconnect") === "0") {
      showLoginForm();
      setStatus(
        "リンクから開かれたFTPアドレスです。接続する場合はログインしてください。"
      );
      return;
    }
    // A named user without a password gets the form first, so we
    // never send an empty password by accident.
    if (username && username !== "anonymous" && !password) {
      showLoginForm();
      return;
    }
    await openTarget();
  }

  async function openTarget() {
    clearError();
    setStatus("接続しています…");
    let ftp = await ensureClient();
    if (!parsed.isDirectoryHint) {
      let info = await ftp.stat(parsed.path);
      if (info && info.isDir) {
        navigate(parsed.path + "/");
        return;
      }
      if (info && !info.isDir) {
        showFileView(info);
        return;
      }
      // No MLST: try listing it as a directory; a 550 means it is
      // most likely a file.
      try {
        currentDir = parsed.path + "/";
        currentEntries = await ftp.list(currentDir);
        renderListing();
        setStatus("");
        return;
      } catch {
        currentDir = parentFtpPath(parsed.path);
        showFileView(null);
        return;
      }
    }
    currentDir = parsed.path;
    await refreshListing();
  }

  function showFileView(info) {
    $("file-view").hidden = false;
    $("listing-view").hidden = true;
    $("login-form").hidden = true;
    let name = parsed.path.split("/").filter(Boolean).pop() || parsed.path;
    $("file-name").textContent = name;
    $("file-info").textContent =
      displayFtpUrl(parsed) +
      (info && info.size ? "（" + formatFtpSize(info.size) + "）" : "");
    $("heading").textContent = name;
    let parent = $("file-parent");
    parent.href = displayFtpUrl({ ...parsed, path: parentFtpPath(parsed.path) });
    parent.onclick = event => {
      event.preventDefault();
      navigate(parentFtpPath(parsed.path));
    };
    $("file-download").onclick = () => {
      clearError();
      downloadPath(parsed.path, name, info ? info.size : 0).catch(showError);
    };
    setStatus("");
  }

  $("login-form").addEventListener("submit", event => {
    event.preventDefault();
    username = $("login-user").value.trim();
    password = $("login-pass").value;
    $("login-pass").value = "";
    client = null;
    openTarget().catch(showError);
  });
  $("login-anonymous").addEventListener("click", () => {
    username = "";
    password = "";
    client = null;
    openTarget().catch(showError);
  });
  $("transfer-cancel").addEventListener("click", () => {
    if (client && transferBusy) {
      client.abort();
    }
  });
  $("saved-open-folder").addEventListener("click", () => {
    try {
      lastSavedFile?.parent?.reveal();
    } catch {}
  });
  $("login-button").addEventListener("click", () => {
    if (transferBusy) {
      setStatus("転送中です。終わるか中止してください。");
      return;
    }
    if (client) {
      client.quit().catch(() => {});
      client = null;
    }
    showLoginForm();
  });
  $("tls-reconnect").addEventListener("click", () => {
    let target = {
      ...parsed,
      scheme: "ftps",
      explicitTls: true,
      implicitTls: false,
      secure: true,
    };
    let url = displayFtpUrl(target);
    if (username && username !== "anonymous" && password) {
      url +=
        "#tiefox-cred=" +
        encodeURIComponent(stashFtpCredential(username, password));
    }
    location.href = url;
  });
  $("upload-button").addEventListener("click", () => {
    $("upload-input").click();
  });
  $("upload-input").addEventListener("change", event => {
    let file = event.target.files && event.target.files[0];
    event.target.value = "";
    if (file) {
      clearError();
      uploadFile(file).catch(showError);
    }
  });
  $("mkdir-button").addEventListener("click", () => {
    clearError();
    (async () => {
      let name = prompt("新しいフォルダ名");
      if (!name) {
        return;
      }
      if (
        /[\/\\\x00-\x1f\x7f]/.test(name) ||
        name === "." ||
        name === ".."
      ) {
        throw new Error("その名前は使えません");
      }
      let ftp = await ensureClient();
      await ftp.mkdir(joinFtpPath(currentDir, name));
      await refreshListing();
    })().catch(showError);
  });

  window.addEventListener("beforeunload", event => {
    if (transferBusy) {
      // Do not let a stray navigation kill a transfer silently, and
      // never interleave QUIT with an in-flight transfer reply.
      event.preventDefault();
      event.returnValue = "";
      return;
    }
    if (client) {
      client.quit().catch(() => {});
    }
  });

  start().catch(error => {
    // Login failures land back on the form instead of a dead page.
    if (error && (error.code === 530 || error.code === 332)) {
      showError(error);
      showLoginForm();
      return;
    }
    showError(error);
  });
})();
