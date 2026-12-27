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

async function loadCss(kind) {
  if (
    cssDirty &&
    kind !== editingKind &&
    !window.confirm("未保存の変更があります。破棄して切り替えますか？")
  ) {
    return;
  }
  editingKind = kind;
  cssDirty = false;
  $("userchrome-editor").value = await TieFoxUserChrome.read(kind);
  $("userchrome-path").textContent =
    kind === "userContent"
      ? TieFoxUserChrome.userContentPath()
      : TieFoxUserChrome.userChromePath();
  $("userchrome-status").textContent = `${kind}.css を編集中`;
  updateWarnings();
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
  try {
    const path = await TieFoxUserChrome.write(
      $("userchrome-editor").value,
      editingKind
    );
    cssDirty = false;
    $("userchrome-status").textContent =
      `保存しました: ${path}（次回起動時から反映）`;
  } catch (e) {
    $("userchrome-status").textContent = "保存に失敗しました: " + e;
  }
  updateWarnings();
});

// --- Settings search (filters sections) ---
$("settings-search").addEventListener("input", event => {
  const query = event.target.value.trim().toLowerCase();
  for (const section of document.querySelectorAll("section.card")) {
    const haystack = (section.dataset.search || "") + " " + section.textContent;
    section.hidden = !!query && !haystack.toLowerCase().includes(query);
  }
  if (query === "fox") {
    TieFoxEasterEggs.unlock("settings-fox", window);
    rainTies();
  }
});

function rainTies() {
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

refreshTor();
if (location.hash === "#tor") {
  document.getElementById("tor")?.scrollIntoView();
}
