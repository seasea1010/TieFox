/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// tiefox://versions (also tide://versions, firefox://versions and
// about:versions; tiefox://version is an alias). The rows mirror
// chrome://version (Chromium components/webui/version/resources/
// about_version.html) read across to Gecko:
//
//   Chromium row            TieFox value
//   ----------------------  ----------------------------------------
//   <product> version       TieFox version (official/unofficial,
//                           update channel, bitness, architecture)
//   Revision                source revision URL + build ID
//   OS                      OS name/version/build + architecture
//   JavaScript              SpiderMonkey (Gecko rv from the UA)
//   User Agent              HTTP user agent
//   Command Line            this process's command line
//   Executable Path         XREExeF
//   Profile Path            ProfD
//   Linker (macOS)          widget toolkit (macOS only, like Chromium)
//   Variations Source       Nimbus / Normandy (local enrollment store)
//   Variations Seed         none in Gecko (shown as such)
//   Command-line Variations active experiments as slug:branch list
//   Active Variations       active Nimbus experiments and rollouts
//   Sanitizer               ASAN/debug build flags (row only when set)
//
// Classic script, no static imports. Every row is collected in its
// own try/catch: a failing source shows "取得できませんでした（理由）"
// in that row instead of blanking the page. Everything is read
// locally; this page makes no network requests. The experiment list
// comes from the local enrollment store only (no fetch is triggered).

"use strict";

(function () {
  const UNAVAILABLE = "取得できませんでした";
  // Values as displayed, keyed by row id, so copying can never
  // disagree with what is on screen.
  let current = {};

  function $(id) {
    return document.getElementById(id);
  }

  function setRow(id, value) {
    current[id] = value;
    $(id).textContent = value;
  }

  // Run one row's collector; on failure show the reason in the row.
  async function row(id, collect) {
    try {
      let value = await collect();
      if (value === null || value === undefined || value === "") {
        value = UNAVAILABLE;
      }
      setRow(id, String(value));
    } catch (e) {
      setRow(id, UNAVAILABLE + "（" + (e && e.message ? e.message : e) + "）");
    }
  }

  function sysinfo(name) {
    if (Services.sysinfo.hasKey && !Services.sysinfo.hasKey(name)) {
      return null;
    }
    return Services.sysinfo.getProperty(name);
  }

  function dirPath(key) {
    return Services.dirsvc.get(key, Ci.nsIFile).path;
  }

  function quoteArg(arg) {
    return /[\s"]/.test(arg) ? '"' + arg.replace(/"/g, '\\"') + '"' : arg;
  }

  // Gecko exposes no JS API for the process command line, so read it
  // from the OS: /proc on Linux, GetCommandLineW on Windows,
  // _NSGetArgv on macOS. Each path is guarded; failure is reported
  // in the row like any other collector.
  async function commandLine(platform) {
    if (platform === "linux" || platform === "android") {
      let bytes = await IOUtils.read("/proc/self/cmdline");
      let text = new TextDecoder().decode(bytes);
      let args = text.split("\0").filter(Boolean);
      if (!args.length) {
        throw new Error("/proc/self/cmdline が空です");
      }
      return args.map(quoteArg).join(" ");
    }
    const { ctypes } = ChromeUtils.importESModule(
      "resource://gre/modules/ctypes.sys.mjs"
    );
    if (platform === "win") {
      let kernel32 = ctypes.open("kernel32.dll");
      try {
        let getCommandLineW = kernel32.declare(
          "GetCommandLineW",
          ctypes.winapi_abi,
          ctypes.char16_t.ptr
        );
        let ptr = getCommandLineW();
        if (ptr.isNull()) {
          throw new Error("GetCommandLineW が空を返しました");
        }
        return ptr.readString();
      } finally {
        kernel32.close();
      }
    }
    if (platform === "macosx") {
      let libSystem = ctypes.open("libSystem.B.dylib");
      try {
        let getArgc = libSystem.declare(
          "_NSGetArgc",
          ctypes.default_abi,
          ctypes.int.ptr
        );
        let getArgv = libSystem.declare(
          "_NSGetArgv",
          ctypes.default_abi,
          ctypes.char.ptr.ptr.ptr
        );
        let argc = getArgc().contents;
        let argv = getArgv().contents;
        let args = [];
        for (let i = 0; i < argc; i++) {
          args.push(argv[i].readString());
        }
        if (!args.length) {
          throw new Error("_NSGetArgv が空を返しました");
        }
        return args.map(quoteArg).join(" ");
      } finally {
        libSystem.close();
      }
    }
    throw new Error("このOSではコマンドラインを取得できません");
  }

  // Active experiments from the local Nimbus/Normandy enrollment
  // store. store.ready() resolves from local state; it does not
  // fetch recipes. Returns [{slug, branch, kind}].
  async function activeExperiments() {
    const { ExperimentAPI } = ChromeUtils.importESModule(
      "resource://nimbus/ExperimentAPI.sys.mjs"
    );
    await ExperimentAPI.manager.store.ready();
    let [experiments, rollouts] = await Promise.all([
      ExperimentAPI.manager.store.getAllActiveExperiments(),
      ExperimentAPI.manager.store.getAllActiveRollouts(),
    ]);
    let items = [];
    for (let e of experiments || []) {
      items.push({
        slug: e.slug,
        branch: e.branch && e.branch.slug,
        kind: "実験",
      });
    }
    for (let e of rollouts || []) {
      items.push({
        slug: e.slug,
        branch: e.branch && e.branch.slug,
        kind: "ロールアウト",
      });
    }
    items.sort((a, b) => a.slug.localeCompare(b.slug));
    return items;
  }

  async function collect() {
    current = {};

    let AppConstants = null;
    try {
      AppConstants = ChromeUtils.importESModule(
        "resource://gre/modules/AppConstants.sys.mjs"
      ).AppConstants;
    } catch (e) {
      // Rows that need it report the failure individually below.
    }
    let platform = (AppConstants && AppConstants.platform) || "";
    let appinfo = Services.appinfo;

    // Company / copyright block under the logo.
    try {
      $("company").textContent = appinfo.vendor || "TieFox";
    } catch (e) {}
    $("copyright").textContent =
      "Copyright " +
      new Date().getFullYear() +
      " TieFox contributors. MPL 2.0 / Firefox ESR ベース";

    try {
      $("application-label").textContent = appinfo.name || "TieFox";
    } catch (e) {}

    await row("version", () => {
      let version =
        (AppConstants && AppConstants.MOZ_APP_VERSION_DISPLAY) ||
        appinfo.version;
      let parts = [version];
      // Chromium: "(Official Build)" / "(Developer Build)".
      if (AppConstants) {
        parts.push(
          AppConstants.MOZILLA_OFFICIAL ? "(公式ビルド)" : "(非公式ビルド)"
        );
      }
      // Chromium: channel modifier (Stable/Beta/...). Gecko:
      // the update channel.
      let channel = null;
      try {
        channel = ChromeUtils.importESModule(
          "resource://gre/modules/UpdateUtils.sys.mjs"
        ).UpdateUtils.UpdateChannel;
      } catch (e) {
        channel = AppConstants && AppConstants.MOZ_UPDATE_CHANNEL;
      }
      if (channel) {
        parts.push(channel);
      }
      // Chromium: processor variation, e.g. "(64-bit)".
      let bits = null;
      try {
        bits = appinfo.is64Bit ? "(64-bit)" : "(32-bit)";
      } catch (e) {}
      let arch = null;
      try {
        arch = sysinfo("arch") || appinfo.XPCOMABI;
      } catch (e) {}
      if (bits || arch) {
        parts.push([bits, arch].filter(Boolean).join(" "));
      }
      return parts.join(" ");
    });

    await row("revision", () => {
      let parts = [];
      let source = AppConstants && AppConstants.SOURCE_REVISION_URL;
      if (source) {
        parts.push(source);
      }
      let buildID =
        (AppConstants && AppConstants.MOZ_BUILDID) || appinfo.appBuildID;
      if (buildID) {
        parts.push("ビルドID " + buildID);
      }
      if (!parts.length) {
        throw new Error("リビジョン情報がありません");
      }
      return parts.join(" / ");
    });

    await row("os", () => {
      let parts = [sysinfo("name"), sysinfo("version"), sysinfo("build")]
        .filter(Boolean)
        .join(" ");
      let arch = sysinfo("arch") || appinfo.XPCOMABI;
      let toolkit = null;
      try {
        toolkit = appinfo.widgetToolkit;
      } catch (e) {}
      let extra = [arch, toolkit].filter(Boolean).join(", ");
      return extra ? parts + " (" + extra + ")" : parts;
    });

    await row("js-engine", () => {
      // SpiderMonkey has no separate public version string; the
      // Gecko milestone (rv:) is its version in practice.
      let ua = navigator.userAgent || "";
      let match = /rv:([0-9.]+)/.exec(ua);
      let gecko = match ? match[1] : appinfo.version;
      return "SpiderMonkey (Gecko " + gecko + ")";
    });

    await row("useragent", () => {
      try {
        return Cc["@mozilla.org/network/protocol;1?name=http"].getService(
          Ci.nsIHttpProtocolHandler
        ).userAgent;
      } catch (e) {
        return navigator.userAgent;
      }
    });

    await row("command-line", () => commandLine(platform));
    await row("executable-path", () => dirPath("XREExeF"));
    await row("profile-path", () => dirPath("ProfD"));

    // Chromium shows Linker on macOS only.
    if (platform === "macosx") {
      $("linker-section").hidden = false;
      await row("linker", () => appinfo.widgetToolkit);
    }

    // Variations rows. Collected once, shared by the three rows;
    // a failure is shown in each of them.
    let experiments = null;
    let experimentsError = null;
    try {
      experiments = await activeExperiments();
    } catch (e) {
      experimentsError = e;
    }
    let experimentText = item =>
      item.slug + (item.branch ? ":" + item.branch : "");
    await row("variations-source", () => {
      if (experimentsError) {
        throw experimentsError;
      }
      return "Nimbus / Normandy（ローカルの登録情報）";
    });
    await row("variations-seed", () => {
      // Chromium's variations seed has no Gecko counterpart.
      return "なし（Geckoにはシードの概念がありません）";
    });
    await row("variations-cmd", () => {
      if (experimentsError) {
        throw experimentsError;
      }
      return experiments.length
        ? experiments.map(experimentText).join(",")
        : "なし";
    });
    await row("variations-list", () => {
      if (experimentsError) {
        throw experimentsError;
      }
      return experiments.length
        ? experiments
            .map(item => experimentText(item) + "（" + item.kind + "）")
            .join("\n")
        : "なし";
    });

    // Chromium shows Sanitizer only on sanitizer builds.
    if (AppConstants && (AppConstants.ASAN || AppConstants.DEBUG)) {
      $("sanitizer-section").hidden = false;
      await row("sanitizer", () => {
        let parts = [];
        if (AppConstants.ASAN) {
          parts.push("AddressSanitizer");
        }
        if (AppConstants.DEBUG) {
          parts.push("Debug");
        }
        return parts.join(", ");
      });
    }
  }

  function announce(text) {
    $("messages").textContent = text;
  }

  async function copyText(text, label) {
    try {
      await navigator.clipboard.writeText(text);
      announce(
        label + "をコピーしました。共有前に中身を確認してください。"
      );
    } catch (e) {
      announce("コピーできませんでした: " + (e && e.message ? e.message : e));
    }
  }

  const ROW_LABELS = [
    ["version", "TieFox"],
    ["revision", "リビジョン"],
    ["os", "OS"],
    ["js-engine", "JavaScript"],
    ["useragent", "ユーザーエージェント"],
    ["command-line", "コマンドライン"],
    ["executable-path", "実行ファイルのパス"],
    ["profile-path", "プロファイルのパス"],
    ["linker", "Linker"],
    ["variations-source", "実験の取得元"],
    ["variations-seed", "実験シード"],
    ["variations-cmd", "コマンドライン形式の実験"],
    ["variations-list", "有効な実験"],
    ["sanitizer", "Sanitizer"],
  ];

  function allText() {
    return ROW_LABELS.filter(([id]) => current[id] !== undefined)
      .map(([id, label]) => label + ": " + current[id])
      .join("\n");
  }

  $("copy-to-clipboard").addEventListener("click", () =>
    copyText(current.version || "", "バージョン文字列")
  );
  $("copy-variations-to-clipboard").addEventListener("click", () =>
    copyText(current["variations-cmd"] || "", "実験文字列")
  );
  $("copy-active-variations-to-clipboard").addEventListener("click", () =>
    copyText(current["variations-list"] || "", "有効な実験")
  );
  $("copy-all").addEventListener("click", () =>
    copyText(allText(), "全項目")
  );
  $("refresh").addEventListener("click", () => {
    announce("再取得しています…");
    collect().then(
      () => announce("再取得しました。"),
      e => announce("再取得に失敗しました: " + (e && e.message ? e.message : e))
    );
  });

  collect().catch(e => {
    // collect() guards each row; this is only for failures in the
    // scaffolding itself, and must still be visible.
    announce(
      "情報の取得に失敗しました: " + (e && e.message ? e.message : e)
    );
    console.error(e);
  });
})();
