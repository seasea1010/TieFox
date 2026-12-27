/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// System Info (tiefox://si). Classic script with no static imports:
// every collector is isolated in try/catch so one failing data source
// shows up as a row in the diagnostics section instead of blanking
// the page. All data is read locally; nothing is sent anywhere.
// Copy/export only happen from the buttons, and the exported text is
// exactly what is rendered.

"use strict";

(function () {
  const UNAVAILABLE = "取得できません";
  let currentData = null;
  let autoTimer = null;
  let collecting = false;

  function $(id) {
    return document.getElementById(id);
  }

  function formatBytes(value) {
    const bytes = Number(value);
    if (!Number.isFinite(bytes) || bytes < 0) {
      return UNAVAILABLE;
    }
    const units = ["B", "KiB", "MiB", "GiB", "TiB"];
    let size = bytes;
    let unit = 0;
    while (size >= 1024 && unit < units.length - 1) {
      size /= 1024;
      unit++;
    }
    return (
      (unit === 0 ? String(bytes) : size.toFixed(2)) +
      " " +
      units[unit] +
      " (" +
      bytes.toLocaleString("ja-JP") +
      " B)"
    );
  }

  function formatValue(value) {
    if (value === null || value === undefined || value === "") {
      return UNAVAILABLE;
    }
    if (typeof value === "boolean") {
      return value ? "はい" : "いいえ";
    }
    if (Array.isArray(value)) {
      return value.length ? value.join(", ") : "なし";
    }
    if (typeof value === "object") {
      const entries = Object.entries(value);
      if (!entries.length) {
        return "なし";
      }
      return entries
        .map(([key, val]) => key + ": " + formatValue(val))
        .join(" / ");
    }
    return String(value);
  }

  // A section is { title, rows: [[label, value], ...] } with values
  // already formatted for display, so rendering, copying and export
  // can never disagree.
  function section(title, rows) {
    return { title, rows: rows.filter(Boolean) };
  }

  function row(label, value) {
    return [label, formatValue(value)];
  }

  function sysinfoProperty(name) {
    try {
      if (Services.sysinfo.hasKey && !Services.sysinfo.hasKey(name)) {
        return null;
      }
      return Services.sysinfo.getProperty(name);
    } catch (e) {
      return null;
    }
  }

  function dirPath(key) {
    try {
      return Services.dirsvc.get(key, Ci.nsIFile).path;
    } catch (e) {
      return null;
    }
  }

  function prefValue(name) {
    try {
      switch (Services.prefs.getPrefType(name)) {
        case Ci.nsIPrefBranch.PREF_BOOL:
          return Services.prefs.getBoolPref(name);
        case Ci.nsIPrefBranch.PREF_INT:
          return Services.prefs.getIntPref(name);
        case Ci.nsIPrefBranch.PREF_STRING:
          return Services.prefs.getStringPref(name);
        default:
          return null;
      }
    } catch (e) {
      return null;
    }
  }

  async function collect() {
    const errors = [];
    async function guard(name, fn) {
      try {
        return await fn();
      } catch (e) {
        errors.push(name + ": " + (e && e.message ? e.message : e));
        return null;
      }
    }

    let AppConstants = null;
    await guard("AppConstants", () => {
      AppConstants = ChromeUtils.importESModule(
        "resource://gre/modules/AppConstants.sys.mjs"
      ).AppConstants;
    });

    let snapshot = null;
    await guard("Troubleshoot.snapshot", async () => {
      const { Troubleshoot } = ChromeUtils.importESModule(
        "resource://gre/modules/Troubleshoot.sys.mjs"
      );
      snapshot = await Troubleshoot.snapshot();
    });
    const app = (snapshot && snapshot.application) || {};
    const sections = [];

    sections.push(
      section("ブラウザ", [
        row("名前", Services.appinfo.name),
        row("バージョン", app.version || Services.appinfo.version),
        row("ビルドID", app.buildID || Services.appinfo.appBuildID),
        row("ベンダー", Services.appinfo.vendor),
        row("更新チャンネル", app.updateChannel),
        row("配布ID", app.distributionID),
        row("User Agent", app.userAgent || navigator.userAgent),
        row("セーフモード", Services.appinfo.inSafeMode),
        row("プロセスタイプ", Services.appinfo.processType),
        row("リモートタイプ", Services.appinfo.remoteType || "親プロセス"),
        row("実行ファイル", dirPath("XREExeF")),
        row("プロファイル", dirPath("ProfD")),
        row("キャッシュ", dirPath("ProfLD")),
        row(
          "ウィンドウ数",
          app.numTotalWindows != null
            ? app.numTotalWindows +
                "（リモート " +
                app.numRemoteWindows +
                " / Fission " +
                app.numFissionWindows +
                "）"
            : null
        ),
        row("Fission", app.fissionAutoStart),
        row("マルチプロセス", app.remoteAutoStart),
        row("最大Webコンテンツプロセス数", Services.appinfo.maxWebProcessCount),
      ])
    );

    sections.push(
      section("OS", [
        row("OS", app.osVersion),
        row("プラットフォーム", AppConstants && AppConstants.platform),
        row("アーキテクチャ", sysinfoProperty("arch") || Services.appinfo.XPCOMABI),
        row("OSテーマ", app.osTheme),
        row("Rosetta", app.rosetta),
        row("パッケージ版アプリ", sysinfoProperty("isPackagedApp")),
        row(
          "セキュリティソフト（ウイルス対策）",
          snapshot && snapshot.securitySoftware
            ? snapshot.securitySoftware.registeredAntiVirus
            : null
        ),
        row(
          "セキュリティソフト（ファイアウォール）",
          snapshot && snapshot.securitySoftware
            ? snapshot.securitySoftware.registeredFirewall
            : null
        ),
      ])
    );

    const cpuRows = [
      row("論理プロセッサ数", navigator.hardwareConcurrency),
      row("CPU数（システム情報）", sysinfoProperty("cpucount")),
      row("ページサイズ", sysinfoProperty("pagesize")),
    ];
    for (const key of ["cpuName", "cpuModel", "processorName", "cpuSpeed"]) {
      const value = sysinfoProperty(key);
      if (value != null) {
        cpuRows.push(row(key, value));
      }
    }
    sections.push(section("CPU", cpuRows));

    sections.push(
      section("メモリ", [
        [
          "搭載メモリ",
          app.memorySizeBytes != null
            ? formatBytes(app.memorySizeBytes)
            : formatBytes(sysinfoProperty("memsize")),
        ],
        row(
          "ブラウザが申告するメモリ量（概算）",
          navigator.deviceMemory ? navigator.deviceMemory + " GiB" : null
        ),
        [
          "このページのJSヒープ使用量",
          performance.memory
            ? formatBytes(performance.memory.usedJSHeapSize) +
              " / 上限 " +
              formatBytes(performance.memory.jsHeapSizeLimit)
            : UNAVAILABLE,
        ],
      ])
    );

    const storageEstimate = await guard("navigator.storage.estimate", async () => {
      if (!navigator.storage || !navigator.storage.estimate) {
        return null;
      }
      return navigator.storage.estimate();
    });
    sections.push(
      section("ストレージ", [
        [
          "プロファイルのあるドライブの空き容量",
          app.diskAvailableBytes != null
            ? formatBytes(app.diskAvailableBytes)
            : UNAVAILABLE,
        ],
        [
          "このオリジンの使用量（概算）",
          storageEstimate ? formatBytes(storageEstimate.usage) : UNAVAILABLE,
        ],
        [
          "このオリジンの上限（概算）",
          storageEstimate ? formatBytes(storageEstimate.quota) : UNAVAILABLE,
        ],
      ])
    );

    const gpuRows = [];
    await guard("WebGL", () => {
      const canvas = document.createElement("canvas");
      const gl =
        canvas.getContext("webgl2") || canvas.getContext("webgl");
      if (!gl) {
        gpuRows.push(row("WebGL", "利用できません"));
        return;
      }
      gpuRows.push(row("WebGLバージョン", gl.getParameter(gl.VERSION)));
      gpuRows.push(
        row("シェーディング言語", gl.getParameter(gl.SHADING_LANGUAGE_VERSION))
      );
      const debugInfo = gl.getExtension("WEBGL_debug_renderer_info");
      if (debugInfo) {
        gpuRows.push(
          row("GPUベンダー", gl.getParameter(debugInfo.UNMASKED_VENDOR_WEBGL))
        );
        gpuRows.push(
          row("GPUレンダラー", gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL))
        );
      } else {
        gpuRows.push(
          row("GPUレンダラー", "フィンガープリント保護のため取得できません")
        );
      }
      gpuRows.push(
        row(
          "最大テクスチャサイズ",
          gl.getParameter(gl.MAX_TEXTURE_SIZE) + " px"
        )
      );
    });
    const graphics = (snapshot && snapshot.graphics) || {};
    const graphicsInfo = graphics.info || graphics;
    if (graphicsInfo && typeof graphicsInfo === "object") {
      let shown = 0;
      for (const [key, value] of Object.entries(graphicsInfo)) {
        if (
          shown >= 24 ||
          value === null ||
          typeof value === "object" ||
          String(value).length > 200
        ) {
          continue;
        }
        gpuRows.push(row("グラフィックス: " + key, value));
        shown++;
      }
    }
    sections.push(section("GPU", gpuRows));

    sections.push(
      section("ディスプレイ", [
        row(
          "画面解像度",
          screen.width + " × " + screen.height + "（色深度 " + screen.colorDepth + " bit）"
        ),
        row("利用可能領域", screen.availWidth + " × " + screen.availHeight),
        row("ウィンドウ内側", innerWidth + " × " + innerHeight),
        row("デバイスピクセル比", devicePixelRatio),
        row(
          "向き",
          screen.orientation ? screen.orientation.type : null
        ),
        row(
          "テーマ",
          matchMedia("(prefers-color-scheme: dark)").matches
            ? "ダーク"
            : "ライト"
        ),
        row(
          "コントラスト強調",
          matchMedia("(prefers-contrast: more)").matches
        ),
        row(
          "アニメーション抑制",
          matchMedia("(prefers-reduced-motion: reduce)").matches
        ),
        row("強制カラー", matchMedia("(forced-colors: active)").matches),
      ])
    );

    sections.push(section("ネットワーク", networkRows()));
    sections.push(section("バッテリー", await batteryRows(guard)));
    sections.push(section("入力デバイス", await inputRows(app, guard)));

    const addons = (snapshot && snapshot.addons) || [];
    const extensionRows = addons.length
      ? addons.map(addon => [
          addon.name || addon.id,
          [
            addon.type,
            "バージョン " + (addon.version || "?"),
            addon.isActive ? "有効" : "無効",
            addon.id,
          ].join(" / "),
        ])
      : [["拡張機能", "なし、または取得できません"]];
    sections.push(section("拡張機能とテーマ", extensionRows));

    sections.push(section("TieShields / Tieblock", shieldsRows(addons)));

    const processes = (snapshot && snapshot.processes) || {};
    sections.push(
      section("プロセス", [
        row("種類別プロセス数", processes.remoteTypes),
        row("最大Webコンテンツプロセス数", processes.maxWebContentProcesses),
        row("親プロセスID", Services.appinfo.processID),
      ])
    );

    const intl = (snapshot && snapshot.intl) || {};
    sections.push(
      section("言語・地域", [
        row("ブラウザの言語", navigator.language),
        row("言語リスト", navigator.languages),
        row(
          "アプリのロケール",
          intl.localeService ? intl.localeService.appLocalesAsBCP47 : null
        ),
        row(
          "OSのロケール",
          intl.osPrefs ? intl.osPrefs.systemLocales : null
        ),
        row(
          "タイムゾーン",
          Intl.DateTimeFormat().resolvedOptions().timeZone
        ),
        row("現在時刻", new Date().toLocaleString("ja-JP")),
      ])
    );

    const libraries = (snapshot && snapshot.libraryVersions) || null;
    if (libraries && typeof libraries === "object") {
      sections.push(
        section(
          "ライブラリ",
          Object.entries(libraries).map(([name, info]) =>
            row(name, typeof info === "object" ? info.version || info : info)
          )
        )
      );
    }

    if (errors.length) {
      sections.push(
        section(
          "取得できなかった項目",
          errors.map((message, index) => ["エラー " + (index + 1), message])
        )
      );
    }

    return {
      generatedAt: new Date().toISOString(),
      sections,
    };
  }

  function networkRows() {
    const connection = navigator.connection || {};
    return [
      row("オンライン", navigator.onLine),
      row("ブラウザのオフライン状態", Services.io.offline),
      row("接続タイプ", connection.effectiveType),
      row(
        "下り速度の概算",
        connection.downlink != null ? connection.downlink + " Mbps" : null
      ),
      row(
        "往復遅延の概算",
        connection.rtt != null ? connection.rtt + " ms" : null
      ),
      row("データセーバー", connection.saveData),
      row("DoH（DNS over HTTPS）モード", prefValue("network.trr.mode")),
      row("プロキシ設定タイプ", prefValue("network.proxy.type")),
    ];
  }

  async function batteryRows(guard) {
    const battery = await guard("navigator.getBattery", async () => {
      if (!navigator.getBattery) {
        return null;
      }
      return navigator.getBattery();
    });
    if (!battery) {
      return [["バッテリー", "取得できません（非搭載か、APIが無効です）"]];
    }
    const formatSeconds = seconds =>
      Number.isFinite(seconds) && seconds > 0
        ? Math.round(seconds / 60) + " 分"
        : UNAVAILABLE;
    return [
      row("充電中", battery.charging),
      row("残量", Math.round(battery.level * 100) + " %"),
      row("満充電まで", formatSeconds(battery.chargingTime)),
      row("空になるまで", formatSeconds(battery.dischargingTime)),
    ];
  }

  async function inputRows(app, guard) {
    const pointing = {
      "pointing-device-mouse": "マウス",
      "pointing-device-touchscreen": "タッチスクリーン",
      "pointing-device-pen-digitizer": "ペン",
      "pointing-device-none": "なし",
    };
    const rows = [
      row(
        "ポインティングデバイス",
        Array.isArray(app.pointingDevices)
          ? app.pointingDevices.map(name => pointing[name] || name)
          : null
      ),
      row("最大タッチポイント数", navigator.maxTouchPoints),
      row(
        "ゲームパッド",
        navigator.getGamepads
          ? Array.from(navigator.getGamepads())
              .filter(Boolean)
              .map(pad => pad.id)
          : null
      ),
    ];
    const devices = await guard("mediaDevices.enumerateDevices", async () => {
      if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) {
        return null;
      }
      return navigator.mediaDevices.enumerateDevices();
    });
    if (devices) {
      const counts = {};
      for (const device of devices) {
        counts[device.kind] = (counts[device.kind] || 0) + 1;
      }
      rows.push(row("メディアデバイス数（種類別）", counts));
      const labels = devices.map(device => device.label).filter(Boolean);
      rows.push(
        row(
          "メディアデバイス名",
          labels.length
            ? labels
            : "権限が無いため名前は表示されません"
        )
      );
    }
    return rows;
  }

  function shieldsRows(addons) {
    // TieShields/Tieblock state lives in other components; report
    // only what can actually be observed from here instead of
    // guessing preference names.
    const rows = [];
    const tieblock = addons.find(
      addon =>
        /tieblock|ublock/i.test(addon.name || "") ||
        /tieblock|ublock/i.test(addon.id || "")
    );
    rows.push([
      "Tieblock / uBlock Origin",
      tieblock
        ? (tieblock.name || tieblock.id) +
          " " +
          (tieblock.version || "") +
          "（" +
          (tieblock.isActive ? "有効" : "無効") +
          "）"
        : "検出できませんでした",
    ]);
    let tiefoxPrefs = [];
    try {
      tiefoxPrefs = Services.prefs.getChildList("tiefox.");
    } catch (e) {}
    rows.push([
      "TieFox関連の設定（tiefox.*）",
      tiefoxPrefs.length
        ? tiefoxPrefs.length + " 件: " + tiefoxPrefs.join(", ")
        : "まだありません",
    ]);
    rows.push([
      "TieShields",
      formatValue(
        prefValue("tiefox.tieshields.enabled") === null
          ? true
          : prefValue("tiefox.tieshields.enabled")
      ) + "（既定は有効）",
    ]);
    let siteSettingsCount = null;
    try {
      const raw = prefValue("tiefox.tieshields.siteSettings");
      if (raw) {
        siteSettingsCount = Object.keys(JSON.parse(raw)).length;
      } else {
        siteSettingsCount = 0;
      }
    } catch (e) {}
    rows.push([
      "TieShieldsのサイト別設定",
      siteSettingsCount === null
        ? UNAVAILABLE
        : siteSettingsCount + " サイト分（ドメイン名は表示しません）",
    ]);
    rows.push([
      "トラッキング保護",
      formatValue(prefValue("privacy.trackingprotection.enabled")),
    ]);
    rows.push([
      "フィンガープリント保護",
      formatValue(prefValue("privacy.fingerprintingProtection")),
    ]);
    return rows;
  }

  function render(data) {
    const container = $("sections");
    container.textContent = "";
    for (const { title, rows } of data.sections) {
      const card = document.createElement("section");
      card.className = "tf-card";
      const heading = document.createElement("h2");
      heading.textContent = title;
      card.appendChild(heading);
      const table = document.createElement("table");
      table.className = "tf-kv";
      for (const [label, value] of rows) {
        const tr = document.createElement("tr");
        const th = document.createElement("th");
        th.scope = "row";
        th.textContent = label;
        const td = document.createElement("td");
        td.textContent = value;
        tr.append(th, td);
        table.appendChild(tr);
      }
      card.appendChild(table);
      container.appendChild(card);
    }
  }

  function toText(data) {
    const lines = [
      "TieFox システム情報",
      "取得時刻: " + data.generatedAt,
      "",
    ];
    for (const { title, rows } of data.sections) {
      lines.push("## " + title);
      for (const [label, value] of rows) {
        lines.push(label + ": " + value);
      }
      lines.push("");
    }
    return lines.join("\n");
  }

  function setStatus(message) {
    $("status").textContent = message;
  }

  async function refresh() {
    if (collecting) {
      return;
    }
    collecting = true;
    $("refresh").disabled = true;
    try {
      currentData = await collect();
      render(currentData);
      setStatus(
        "取得しました（" +
          new Date(currentData.generatedAt).toLocaleTimeString("ja-JP") +
          "）。この情報は外部へ送信されていません。"
      );
    } catch (e) {
      setStatus("取得に失敗しました: " + e.message);
      console.error(e);
    } finally {
      collecting = false;
      $("refresh").disabled = false;
    }
  }

  async function copyText(text, label) {
    if (!currentData) {
      setStatus("まだ取得できていません。");
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      setStatus(label + "をコピーしました。共有前に中身を確認してください。");
    } catch (e) {
      setStatus("コピーできませんでした: " + e.message);
    }
  }

  function download(filename, text, type) {
    if (!currentData) {
      setStatus("まだ取得できていません。");
      return;
    }
    const blob = new Blob([text], { type });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    setStatus(filename + " を保存しました。共有前に中身を確認してください。");
  }

  function stamp() {
    return new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  }

  function updateAutoRefresh() {
    if (autoTimer) {
      clearInterval(autoTimer);
      autoTimer = null;
    }
    if ($("auto-refresh").checked) {
      autoTimer = setInterval(() => {
        if (!document.hidden) {
          refresh();
        }
      }, 30000);
    }
  }

  $("refresh").addEventListener("click", refresh);
  $("copy-text").addEventListener("click", () =>
    copyText(currentData && toText(currentData), "テキスト")
  );
  $("copy-json").addEventListener("click", () =>
    copyText(
      currentData && JSON.stringify(currentData, null, 2),
      "JSON"
    )
  );
  $("export-json").addEventListener("click", () =>
    download(
      "tiefox-system-info-" + stamp() + ".json",
      JSON.stringify(currentData, null, 2),
      "application/json"
    )
  );
  $("export-text").addEventListener("click", () =>
    download(
      "tiefox-system-info-" + stamp() + ".txt",
      toText(currentData),
      "text/plain"
    )
  );
  $("auto-refresh").addEventListener("change", updateAutoRefresh);
  window.addEventListener("online", refresh);
  window.addEventListener("offline", refresh);

  refresh();
  updateAutoRefresh();
})();
