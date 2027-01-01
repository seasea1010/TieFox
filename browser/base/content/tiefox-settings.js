/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */
"use strict";

const { TieFoxSiteRestriction } = ChromeUtils.importESModule(
  "resource:///modules/TieFoxSiteRestriction.sys.mjs"
);
const { TieFoxUserChrome, userChromeWarnings } = ChromeUtils.importESModule(
  "resource:///modules/TieFoxUserChrome.sys.mjs"
);
const { TieFoxEasterEggs } = ChromeUtils.importESModule(
  "resource:///modules/TieFoxEasterEggs.sys.mjs"
);

const $ = id => document.getElementById(id);

// --- Site access restriction ---
function refreshRestriction() {
  const domains = TieFoxSiteRestriction.getDomains();
  $("restriction-domains").value = domains.join("\n");
  $("restriction-status").textContent = domains.length
    ? `${domains.length} 件のドメインを制限中`
    : "制限中のドメインはありません";
}

$("restriction-save").addEventListener("click", () => {
  const { domains, invalid } = TieFoxSiteRestriction.setDomains(
    $("restriction-domains").value
  );
  $("restriction-error").textContent = invalid.length
    ? "ドメインとして読めなかったため保存しませんでした: " +
      invalid.join(", ") +
      "（入力欄に残してあります。直して再保存してください）"
    : "";
  if (!invalid.length) {
    $("restriction-domains").value = domains.join("\n");
  }
  $("restriction-status").textContent =
    `保存しました（${domains.length} 件を制限中）`;
});

// --- userChrome.css editor ---
let editingKind = "userChrome";
let cssDirty = false;
let cssLoadFailed = false;
let cssLoadGeneration = 0;
let cssSaving = false;

async function refreshBackupButton() {
  try {
    $("userchrome-restore").disabled =
      cssSaving || !(await TieFoxUserChrome.hasBackup(editingKind));
  } catch {
    $("userchrome-restore").disabled = true;
  }
}

async function loadCss(kind) {
  if (
    cssDirty &&
    !window.confirm("未保存の変更があります。破棄して読み込み直しますか？")
  ) {
    return;
  }
  // Generation token: a slow read for the previous kind must not
  // land after a newer switch and overwrite the editor (which
  // then saved one file's CSS over the other).
  const generation = ++cssLoadGeneration;
  editingKind = kind;
  cssDirty = false;
  cssLoadFailed = false;
  $("userchrome-editor").disabled = true;
  $("userchrome-save").disabled = true;
  $("userchrome-status").textContent = `${kind}.css を読み込んでいます…`;
  const result = await TieFoxUserChrome.readDetailed(kind);
  if (generation !== cssLoadGeneration) {
    return; // superseded by a newer load
  }
  $("userchrome-path").textContent = result.path;
  if (!result.ok) {
    // Read failure is not an empty file. Keep Save disabled so
    // the existing CSS cannot be overwritten with a blank editor.
    cssLoadFailed = true;
    $("userchrome-editor").value = "";
    $("userchrome-editor").disabled = true;
    $("userchrome-save").disabled = true;
    $("userchrome-status").textContent =
      "読み込みに失敗しました（既存のCSSは消していません）。" +
      "保存は無効化しています。再読み込みするか、ファイルを確認してください: " +
      result.error;
    updateWarnings();
    refreshBackupButton();
    return;
  }
  $("userchrome-editor").value = result.css;
  $("userchrome-editor").disabled = false;
  $("userchrome-save").disabled = false;
  $("userchrome-status").textContent = result.exists
    ? `${kind}.css を編集中`
    : `${kind}.css はまだありません（保存すると作成されます）`;
  updateWarnings();
  refreshBackupButton();
}

function updateWarnings() {
  $("userchrome-warning").textContent = userChromeWarnings(
    $("userchrome-editor").value
  ).join("\n");
}

$("userchrome-enabled").checked = TieFoxUserChrome.isEnabled();
$("userchrome-enabled").addEventListener("change", event => {
  TieFoxUserChrome.setEnabled(event.target.checked);
  $("userchrome-status").textContent = event.target.checked
    ? "有効にしました（次回起動時から反映）"
    : "無効にしました（次回起動時から反映）";
});
$("edit-userchrome").addEventListener("click", () => loadCss("userChrome"));
$("edit-usercontent").addEventListener("click", () => loadCss("userContent"));
$("userchrome-editor").addEventListener("input", () => {
  cssDirty = true;
  updateWarnings();
});
$("userchrome-save").addEventListener("click", async () => {
  if (cssSaving || cssLoadFailed) {
    return;
  }
  // Capture kind + text at click time; edits made while the write
  // is in flight stay dirty instead of being marked saved.
  const kind = editingKind;
  const text = $("userchrome-editor").value;
  cssSaving = true;
  $("userchrome-save").disabled = true;
  try {
    const path = await TieFoxUserChrome.write(text, kind);
    if (editingKind === kind && $("userchrome-editor").value === text) {
      cssDirty = false;
    }
    $("userchrome-status").textContent =
      `保存しました: ${path}（次回起動時から反映）` +
      (cssDirty ? " ※保存中に加えた変更は未保存です" : "");
  } catch (e) {
    $("userchrome-status").textContent = "保存に失敗しました: " + e;
  } finally {
    cssSaving = false;
    $("userchrome-save").disabled = cssLoadFailed;
    refreshBackupButton();
  }
  updateWarnings();
});
$("userchrome-restore").addEventListener("click", async () => {
  if (
    cssDirty &&
    !window.confirm("未保存の変更があります。バックアップ復元で破棄しますか？")
  ) {
    return;
  }
  if (
    !window.confirm(
      `${editingKind}.css を1世代前のバックアップ（.bak）に戻しますか？` +
        "現在の内容も .bak に退避されるので、もう一度押せば戻せます。"
    )
  ) {
    return;
  }
  try {
    await TieFoxUserChrome.restoreBackup(editingKind);
    cssDirty = false;
    await loadCss(editingKind);
    $("userchrome-status").textContent =
      "バックアップから復元しました（次回起動時から反映）";
  } catch (e) {
    $("userchrome-status").textContent = "復元に失敗しました: " + e;
  }
});
$("userchrome-restart").addEventListener("click", () => {
  if (
    window.confirm(
      "TieFox を再起動しますか？保存したCSSは再起動後から反映されます。"
    )
  ) {
    Services.startup.quit(
      Services.startup.eAttemptQuit | Services.startup.eRestart
    );
  }
});

// --- Settings search (filters sections) ---
$("settings-search").addEventListener("input", event => {
  const query = event.target.value.trim().toLowerCase();
  for (const section of document.querySelectorAll("section.card")) {
    const haystack = (section.dataset.search || "") + " " + section.textContent;
    section.hidden = !!query && !haystack.toLowerCase().includes(query);
  }
  if (query === "fox" && TieFoxEasterEggs.isEnabled()) {
    // Rain only when the achievement is newly unlocked (or in a
    // private window, where unlock is session-only); typing fox
    // again afterwards must not replay the effect every time.
    if (TieFoxEasterEggs.unlock("settings-fox", window)) {
      rainTies();
    }
  }
});

function rainTies() {
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    return;
  }
  const layer = document.createElement("div");
  layer.className = "tie-rain";
  for (let i = 0; i < 28; i++) {
    const tie = document.createElement("span");
    tie.style.left = Math.random() * 100 + "vw";
    tie.style.animationDelay = Math.random() * 0.9 + "s";
    layer.appendChild(tie);
  }
  document.body.appendChild(layer);
  setTimeout(() => layer.remove(), 4200);
}

refreshRestriction();
loadCss("userChrome");


// --- Tor window ---
const { TieFoxTor } = ChromeUtils.importESModule(
  "resource:///modules/TieFoxTor.sys.mjs"
);
const { Services } = ChromeUtils.importESModule(
  "resource://gre/modules/Services.sys.mjs"
);

async function refreshTor() {
  const state = await TieFoxTor.getDetailedState();
  $("tor-consent").checked = state.consent;
  $("tor-enabled").checked = state.enabled;
  $("tor-mode").value = state.mode;
  $("tor-socks-port").value = state.socksPort;
  $("tor-control-port").value = state.controlPort;
  $("tor-bridge-enabled").checked = state.bridgeEnabled;
  if (document.activeElement !== $("tor-bridge-lines")) {
    $("tor-bridge-lines").value = state.bridgeLines;
  }
  $("tor-onion-location").checked = state.onionLocation;
  $("tor-search-engine").value = state.searchEngine;
  $("tor-search-status").textContent = state.searchEngineChosen
    ? ""
    : "（初回にTorウィンドウを開いたときに選択を聞きます）";
  const binaryText =
    state.mode === "external"
      ? "外部Torモード"
      : state.binaryPresent
        ? `Tor ${state.installedVersion || state.pinnedVersion} 取得済み`
        : `Tor未取得（取得ボタンで公式Expert Bundle ${state.pinnedVersion} を検証付きで取得）`;
  const stateText = {
    stopped: "停止中",
    starting: `起動中（bootstrap ${state.bootstrap}%）`,
    running: "接続中",
    stopping: "停止処理中",
    error: "エラー",
  }[state.torState];
  $("tor-status").textContent = `${binaryText} / 状態: ${stateText}`;
  $("tor-error").textContent = state.lastError || "";
  return state;
}

function torBusy(promise) {
  return promise
    .catch(e => {
      $("tor-error").textContent = String(e?.message || e);
    })
    .finally(() => refreshTor());
}

$("tor-consent").addEventListener("change", () => {
  TieFoxTor.setConsentAndEnabled(
    $("tor-consent").checked,
    $("tor-enabled").checked
  );
  refreshTor();
});
$("tor-enabled").addEventListener("change", () => {
  TieFoxTor.setConsentAndEnabled(
    $("tor-consent").checked,
    $("tor-enabled").checked
  );
  refreshTor();
});
$("tor-mode").addEventListener("change", async () => {
  await TieFoxTor.stopTor();
  Services.prefs.setStringPref("tiefox.tor.mode", $("tor-mode").value);
  refreshTor();
});
$("tor-ports-save").addEventListener("click", async () => {
  const socks = parseInt($("tor-socks-port").value, 10);
  const control = parseInt($("tor-control-port").value, 10);
  if (
    !(socks >= 1 && socks <= 65535) ||
    !(control >= 1 && control <= 65535) ||
    socks === control
  ) {
    $("tor-error").textContent =
      "ポートは1〜65535で、SOCKSと制御ポートは別の番号にしてください。";
    return;
  }
  await TieFoxTor.stopTor();
  Services.prefs.setIntPref("tiefox.tor.socksPort", socks);
  Services.prefs.setIntPref("tiefox.tor.controlPort", control);
  $("tor-error").textContent = "";
  refreshTor();
});
$("tor-open").addEventListener("click", () => {
  torBusy(
    (async () => {
      const win =
        Services.wm.getMostRecentWindow("navigator:browser") || window;
      const result = await TieFoxTor.openTorWindow(win);
      if (!result.ok && result.reason !== "consent-required") {
        $("tor-error").textContent =
          result.message || `Torウィンドウを開けませんでした (${result.reason})`;
      }
    })()
  );
});
$("tor-download").addEventListener("click", () => {
  if (!$("tor-consent").checked || !$("tor-enabled").checked) {
    $("tor-error").textContent =
      "先に同意と有効化の両方をオンにしてください。";
    return;
  }
  $("tor-status").textContent = "Torをダウンロードして検証しています…";
  torBusy(
    TieFoxTor.downloadTor({ force: true }).then(result => {
      if (!result.ok) {
        $("tor-error").textContent =
          result.message || `取得に失敗しました (${result.reason})`;
      }
    })
  );
});
$("tor-start").addEventListener("click", () => {
  torBusy(
    TieFoxTor.startTor().then(result => {
      if (!result.ok) {
        $("tor-error").textContent =
          result.message ||
          (result.reason === "binary-missing"
            ? "Torが未取得です。先に「Torを取得」を押してください。"
            : `起動に失敗しました (${result.reason})`);
      }
    })
  );
});
$("tor-stop").addEventListener("click", () => torBusy(TieFoxTor.stopTor()));
$("tor-remove").addEventListener("click", () => {
  if (
    window.confirm(
      "取得済みのTor本体を削除しますか？（Torのデータと設定は残ります）"
    )
  ) {
    torBusy(TieFoxTor.removeTorBinary());
  }
});
$("tor-circuits-refresh").addEventListener("click", async () => {
  try {
    const circuits = await TieFoxTor.getCircuits();
    $("tor-circuits").textContent = circuits.length
      ? circuits
          .map(
            circuit =>
              `#${circuit.id} ${circuit.status}${circuit.purpose ? ` (${circuit.purpose})` : ""}` +
              (circuit.hops.length
                ? `\n  ${circuit.hops.map(hop => hop.name).join(" → ")}`
                : "")
          )
          .join("\n")
      : "回路情報がまだありません。";
  } catch (e) {
    $("tor-circuits").textContent = `回路情報を取得できませんでした: ${e?.message || e}`;
  }
});
$("tor-new-circuit").addEventListener("click", () => {
  torBusy(
    TieFoxTor.newCircuit().then(result => {
      $("tor-circuits").textContent = result.ok
        ? "新規回路を要求しました。次に開く接続から新しい回路が使われます。"
        : `新規回路に失敗しました: ${result.message || result.reason}`;
    })
  );
});
$("tor-bridge-save").addEventListener("click", () => {
  torBusy(
    TieFoxTor.applyBridgeSettings(
      $("tor-bridge-enabled").checked,
      $("tor-bridge-lines").value
    ).then(result => {
      $("tor-bridge-status").textContent = result.ok
        ? `保存しました（${result.count}件）`
        : "";
      if (!result.ok) {
        $("tor-error").textContent =
          result.message ||
          `ブリッジ行として読めない行があります: ${(result.invalid || []).join(" / ")}`;
      }
    })
  );
});
$("tor-onion-location").addEventListener("change", () => {
  Services.prefs.setBoolPref(
    "tiefox.tor.onionLocation",
    $("tor-onion-location").checked
  );
});

$("tor-search-engine").addEventListener("change", () => {
  torBusy(
    TieFoxTor.setSearchEngine($("tor-search-engine").value).then(result => {
      $("tor-search-status").textContent = result.ok
        ? "保存しました"
        : `保存できませんでした (${result.reason})`;
    })
  );
});

// --- Widevine consent ---
function refreshWidevine() {
  const consent = Services.prefs.getBoolPref(
    "tiefox.consent.widevine",
    false
  );
  $("widevine-consent").checked = consent;
  $("widevine-status").textContent = consent
    ? "同意オン：必要なときにメディア部品を取得します"
    : "同意オフ：メディア部品は取得しません（保護コンテンツは再生できません）";
}
$("widevine-consent").addEventListener("change", () => {
  const consent = $("widevine-consent").checked;
  Services.prefs.setBoolPref("tiefox.consent.widevine", consent);
  Services.prefs.setBoolPref("media.gmp-provider.enabled", consent);
  Services.prefs.setBoolPref("media.gmp-manager.updateEnabled", consent);
  // media.eme.enabled の切り替えで GMPProvider が取得開始/削除を行う。
  Services.prefs.setBoolPref("media.eme.enabled", consent);
  refreshWidevine();
});
refreshWidevine();

// --- Easter egg toggles (previously about:config only) ---
// NOTE: this block used to sit *inside* the widevine change
// handler (missing "});" above), so the toggles were only wired
// after the first Widevine toggle and re-wired on every toggle.
{
  const enabledBox = $("eastereggs-enabled");
  const soundBox = $("eastereggs-sound");
  enabledBox.checked = Services.prefs.getBoolPref(
    "tiefox.eastereggs.enabled",
    true
  );
  soundBox.checked = Services.prefs.getBoolPref(
    "tiefox.eastereggs.sound",
    true
  );
  soundBox.disabled = !enabledBox.checked;
  enabledBox.addEventListener("change", () => {
    Services.prefs.setBoolPref(
      "tiefox.eastereggs.enabled",
      enabledBox.checked
    );
    soundBox.disabled = !enabledBox.checked;
    $("eastereggs-status").textContent = enabledBox.checked
      ? "隠し演出と実績を有効にしました"
      : "隠し演出と実績を無効にしました（達成済みの記録は残ります）";
  });
  soundBox.addEventListener("change", () => {
    Services.prefs.setBoolPref("tiefox.eastereggs.sound", soundBox.checked);
  });
}

refreshTor().catch(e => {
  $("tor-error").textContent = "Tor状態を取得できませんでした: " + (e?.message || e);
});
if (location.hash === "#tor") {
  document.getElementById("tor")?.scrollIntoView();
}

// --- Phase 4: customization / Helium leftovers / everything else ---
{
  const { TieFoxPhase4, THEME_PRESETS } = ChromeUtils.importESModule(
    "resource:///modules/TieFoxPhase4.sys.mjs"
  );
  const p4Error = e => {
    $("p4-error").textContent = "失敗しました: " + (e?.message || e);
  };
  const boolPref = (id, pref, fallback) => {
    let box = $(id);
    box.checked = Services.prefs.getBoolPref(pref, fallback);
    box.addEventListener("change", () =>
      Services.prefs.setBoolPref(pref, box.checked)
    );
  };
  try {
    $("p4-layout").value = Services.prefs.getStringPref(
      "tiefox.layout.mode",
      "classic"
    );
    $("p4-layout-apply").addEventListener("click", () => {
      try {
        TieFoxPhase4.applyLayout($("p4-layout").value);
        $("p4-layout-status").textContent = "適用しました";
      } catch (e) {
        p4Error(e);
      }
    });
    // Material is the built-in theme, not a userChrome snippet:
    // reflect the current selection and wire its dynamic-colour
    // controls. Selecting any other preset deselects Material.
    const { TieFoxMaterialTheme } = ChromeUtils.importESModule(
      "resource:///modules/TieFoxMaterialTheme.sys.mjs"
    );
    if (TieFoxMaterialTheme.isSelected()) {
      $("p4-theme").value = "material";
    }
    $("p4-material-seed").value = Services.prefs.getStringPref(
      "tiefox.theme.material.seed",
      "#6750a4"
    );
    $("p4-material-dynamic").checked = Services.prefs.getBoolPref(
      "tiefox.theme.material.dynamic",
      true
    );
    $("p4-material-rotate").value = String(
      Services.prefs.getIntPref("tiefox.theme.material.rotateMinutes", 5)
    );
    $("p4-material-seed").addEventListener("input", () => {
      Services.prefs.setStringPref(
        "tiefox.theme.material.seed",
        $("p4-material-seed").value
      );
    });
    $("p4-material-dynamic").addEventListener("change", () => {
      Services.prefs.setBoolPref(
        "tiefox.theme.material.dynamic",
        $("p4-material-dynamic").checked
      );
    });
    $("p4-material-rotate").addEventListener("change", () => {
      Services.prefs.setIntPref(
        "tiefox.theme.material.rotateMinutes",
        Number($("p4-material-rotate").value) || 0
      );
    });
    $("p4-theme-apply").addEventListener("click", async () => {
      try {
        if ($("p4-theme").value === "material") {
          TieFoxMaterialTheme.select();
          $("p4-theme-status").textContent =
            "Materialテーマを適用しました（UI全部・再起動不要）";
          return;
        }
        TieFoxMaterialTheme.deselect();
        let css = THEME_PRESETS[$("p4-theme").value] || "";
        let current = await TieFoxUserChrome.read("userChrome");
        let marker = "/* tiefox-theme-preset */";
        let base = current.includes(marker)
          ? current.slice(0, current.indexOf(marker)).trimEnd()
          : current;
        await TieFoxUserChrome.write(
          (base ? base + "\n" : "") + marker + "\n" + css + "\n",
          "userChrome"
        );
        $("p4-theme-status").textContent =
          "保存しました（再起動で反映）";
      } catch (e) {
        p4Error(e);
      }
    });
    const renderWorkspaces = () => {
      let active = TieFoxPhase4.activeWorkspaceId();
      $("p4-workspaces").textContent = TieFoxPhase4.getWorkspaces()
        .map(w => (w.id == active ? "● " : "○ ") + w.name)
        .join("　");
    };
    renderWorkspaces();
    $("p4-workspace-create").addEventListener("click", () => {
      try {
        let name = $("p4-workspace-name").value.trim();
        if (!name) {
          throw new Error("名前を入れてください");
        }
        TieFoxPhase4.createWorkspace(name);
        $("p4-workspace-name").value = "";
        renderWorkspaces();
        $("p4-workspace-status").textContent =
          "作成しました（コマンドパレットから切替）";
      } catch (e) {
        p4Error(e);
      }
    });
    $("p4-hibernate").value = Services.prefs.getIntPref(
      "tiefox.tabs.hibernateMinutes",
      0
    );
    $("p4-hibernate-save").addEventListener("click", () => {
      Services.prefs.setIntPref(
        "tiefox.tabs.hibernateMinutes",
        Math.min(
          100000,
          Math.max(0, Math.floor(Number($("p4-hibernate").value) || 0))
        )
      );
    });
    boolPref("p4-cookie-autodelete", "tiefox.cookies.autoDelete", false);
    $("p4-cookie-keep").value = Services.prefs.getStringPref(
      "tiefox.cookies.keepList",
      ""
    );
    $("p4-cookie-save").addEventListener("click", () => {
      Services.prefs.setStringPref(
        "tiefox.cookies.keepList",
        $("p4-cookie-keep").value
      );
    });
    boolPref("p4-bangs", "tiefox.bangs.enabled", true);
    $("p4-bangs-custom").value = Services.prefs.getStringPref(
      "tiefox.bangs.custom",
      "{}"
    );
    $("p4-bangs-save").addEventListener("click", () => {
      try {
        let parsed = JSON.parse($("p4-bangs-custom").value || "{}");
        if (!parsed || typeof parsed != "object" || Array.isArray(parsed)) {
          throw new Error("名前→URLのオブジェクトで書いてください");
        }
        for (let v of Object.values(parsed)) {
          if (typeof v != "string" || !/^(https?:|tiefox:|about:)/i.test(v)) {
            throw new Error("URLはhttps://等で始めてください: " + v);
          }
        }
        Services.prefs.setStringPref(
          "tiefox.bangs.custom",
          $("p4-bangs-custom").value || "{}"
        );
        $("p4-bangs-status").textContent = "保存しました";
      } catch (e) {
        $("p4-bangs-status").textContent = "JSONとして読めません: " + e.message;
      }
    });
    boolPref("p4-palette", "tiefox.palette.enabled", true);
    boolPref("p4-gestures", "tiefox.gestures.enabled", false);
    $("p4-doh").value = String(
      Services.prefs.getIntPref("network.trr.mode", 5)
    );
    $("p4-doh-url").value = Services.prefs.getStringPref(
      "network.trr.uri",
      ""
    );
    $("p4-doh-save").addEventListener("click", () => {
      let mode = Number($("p4-doh").value);
      let uri = $("p4-doh-url").value.trim();
      if (![0, 2, 3, 5].includes(mode)) {
        $("p4-doh-status").textContent = "DoHモードが不正です";
        return;
      }
      if (uri) {
        let parsed;
        try {
          parsed = new URL(uri);
        } catch {
          $("p4-doh-status").textContent = "DoH URLを読めません";
          return;
        }
        if (parsed.protocol != "https:" || parsed.username || parsed.password) {
          $("p4-doh-status").textContent =
            "DoH URLは認証情報なしのhttps://で始めてください";
          return;
        }
      }
      Services.prefs.setIntPref("network.trr.mode", mode);
      // Clearing the field must clear the prefs too, not leave a
      // stale resolver silently in effect.
      Services.prefs.setStringPref("network.trr.uri", uri);
      Services.prefs.setStringPref("network.trr.custom_uri", uri);
      $("p4-doh-status").textContent = "保存しました";
    });
    $("p4-proxy-type").value = String(
      Services.prefs.getIntPref("network.proxy.type", 0)
    );
    $("p4-proxy-host").value = Services.prefs.getStringPref(
      "network.proxy.http",
      ""
    );
    $("p4-proxy-port").value = Services.prefs.getIntPref(
      "network.proxy.http_port",
      8080
    );
    $("p4-proxy-pac").value = Services.prefs.getStringPref(
      "network.proxy.autoconfig_url",
      ""
    );
    $("p4-proxy-save").addEventListener("click", () => {
      let type = Number($("p4-proxy-type").value);
      if (![0, 1, 2, 4, 5].includes(type)) {
        $("p4-proxy-status").textContent = "プロキシ種別が不正です";
        return;
      }
      let host = $("p4-proxy-host").value.trim();
      let port = Math.floor(Number($("p4-proxy-port").value) || 8080);
      if (host && (/[\s/:@]/.test(host) || !(port >= 1 && port <= 65535))) {
        $("p4-proxy-status").textContent =
          "ホストは名前/IPだけ、ポートは1〜65535で入れてください";
        return;
      }
      let pac = $("p4-proxy-pac").value.trim();
      if (pac && !/^https?:\/\//i.test(pac)) {
        $("p4-proxy-status").textContent =
          "PAC URLはhttp://かhttps://で始めてください";
        return;
      }
      Services.prefs.setIntPref("network.proxy.type", type);
      if (host) {
        for (let kind of ["http", "ssl", "socks"]) {
          Services.prefs.setStringPref("network.proxy." + kind, host);
          Services.prefs.setIntPref("network.proxy." + kind + "_port", port);
        }
        Services.prefs.setBoolPref("network.proxy.share_proxy_settings", true);
      }
      Services.prefs.setStringPref("network.proxy.autoconfig_url", pac);
      $("p4-proxy-status").textContent = "保存しました";
    });
    boolPref("p4-tidespeed", "tiefox.tidespeed.enabled", false);
    boolPref("p4-tidespeed-auto", "tiefox.tidespeed.autoDelegate", false);
    $("p4-tidespeed-url").value = Services.prefs.getStringPref(
      "tiefox.tidespeed.apiUrl",
      "http://127.0.0.1:9999"
    );
    $("p4-tidespeed-token").value = Services.prefs.getStringPref(
      "tiefox.tidespeed.apiToken",
      ""
    );
    $("p4-tidespeed-ext").value = Services.prefs.getStringPref(
      "tiefox.tidespeed.extensions",
      ""
    );
    $("p4-tidespeed-min").value = Services.prefs.getIntPref(
      "tiefox.tidespeed.minBytes",
      0
    );
    $("p4-tidespeed-save").addEventListener("click", () => {
      Services.prefs.setStringPref(
        "tiefox.tidespeed.apiUrl",
        $("p4-tidespeed-url").value.trim() || "http://127.0.0.1:9999"
      );
      Services.prefs.setStringPref(
        "tiefox.tidespeed.apiToken",
        $("p4-tidespeed-token").value
      );
      Services.prefs.setStringPref(
        "tiefox.tidespeed.extensions",
        $("p4-tidespeed-ext").value
      );
      Services.prefs.setIntPref(
        "tiefox.tidespeed.minBytes",
        Math.min(
          2147483647,
          Math.max(0, Math.floor(Number($("p4-tidespeed-min").value) || 0))
        )
      );
      $("p4-tidespeed-status").textContent = "保存しました";
    });
    boolPref("p4-protocols", "tiefox.protocols.enabled", true);
    // Developer-credit egg: searching the developer name in settings.
    $("settings-search").addEventListener("input", event => {
      if (event.target.value.trim() == "seasea1010") {
        TieFoxEasterEggs.unlock("developer-credit", window);
      }
    });
  } catch (e) {
    p4Error(e);
  }
}
