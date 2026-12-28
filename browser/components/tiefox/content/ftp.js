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

  async function ensureClient() {
    if (client) {
      return client;
    }
    client = new TieFoxFtpClient(parsed, { onLog: log });
    await client.connect();
    await client.login(username, password);
    $("whoami").textContent =
      client.loggedInAs === "anonymous"
        ? "匿名ログイン中"
        : client.loggedInAs + " としてログイン中";
    return client;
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
      picker.appendFilters(Ci.nsIFilePicker.filterAll);
      picker.open(result => {
        if (result === Ci.nsIFilePicker.returnCancel || !picker.file) {
          resolve(null);
        } else {
          resolve(picker.file);
        }
      });
    });
  }

  async function downloadPath(path, name, size) {
    let file = await pickSaveFile(name);
    if (!file) {
      return;
    }
    let ftp = await ensureClient();
    let stream = Cc[
      "@mozilla.org/network/file-output-stream;1"
    ].createInstance(Ci.nsIFileOutputStream);
    // PR_WRONLY | PR_CREATE_FILE | PR_TRUNCATE, 0644
    stream.init(file, 0x02 | 0x08 | 0x20, 0o644, 0);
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
      setStatus(name + " を保存しました（" + formatFtpSize(done) + "）");
    } finally {
      try { binary.close(); } catch {}
      try { stream.close(); } catch {}
      hideProgress();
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
    if (/[\/\\]/.test(next)) {
      throw new Error("名前に / や \\ は使えません");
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
    let ftp = await ensureClient();
    await ftp.upload(joinFtpPath(currentDir, file.name), bytes, (done, total) =>
      showProgress(done, total, file.name + " をアップロード中")
    );
    hideProgress();
    setStatus(file.name + " をアップロードしました");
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
  $("login-button").addEventListener("click", () => {
    if (client) {
      client.quit().catch(() => {});
      client = null;
    }
    showLoginForm();
  });
  $("tls-reconnect").addEventListener("click", () => {
    let target = { ...parsed, scheme: "ftps", explicitTls: true, secure: true };
    location.href = displayFtpUrl(target);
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
      if (/[\/\\]/.test(name)) {
        throw new Error("名前に / や \\ は使えません");
      }
      let ftp = await ensureClient();
      await ftp.mkdir(joinFtpPath(currentDir, name));
      await refreshListing();
    })().catch(showError);
  });

  window.addEventListener("beforeunload", () => {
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
