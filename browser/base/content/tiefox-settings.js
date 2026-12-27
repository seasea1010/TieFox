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
