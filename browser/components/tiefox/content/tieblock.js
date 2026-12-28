/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// tiefox://tieblock. Shows the real built-in blocker state from
// AddonManager and lets the user enable/disable each blocker or open
// its options. Text is rendered with textContent only.

"use strict";

(function () {
  const BLOCKERS = [
    { id: "tieblock-origin@seasea1010.github.io", label: "Tieblock Origin" },
    { id: "uBlock0@raymondhill.net", label: "uBlock Origin" },
  ];
  const root = document.getElementById("addons");
  const status = document.getElementById("status");

  async function refresh() {
    root.textContent = "";
    let AddonManager;
    try {
      ({ AddonManager } = ChromeUtils.importESModule(
        "resource://gre/modules/AddonManager.sys.mjs"
      ));
    } catch (e) {
      root.textContent = "AddonManagerを読み込めませんでした: " + e.message;
      return;
    }
    for (const { id, label } of BLOCKERS) {
      const row = document.createElement("p");
      let addon = null;
      try {
        addon = await AddonManager.getAddonByID(id);
      } catch {}
      if (!addon) {
        row.textContent =
          label + ": このビルドには組み込まれていません（" + id + "）";
        root.appendChild(row);
        continue;
      }
      const text = document.createElement("span");
      text.textContent =
        label +
        " " +
        addon.version +
        " — " +
        (addon.userDisabled || !addon.isActive ? "無効" : "有効") +
        (addon.isBuiltin ? "（組み込み・削除不可）" : "") +
        " ";
      row.appendChild(text);
      const toggle = document.createElement("button");
      toggle.type = "button";
      toggle.textContent = addon.userDisabled ? "有効にする" : "無効にする";
      toggle.addEventListener("click", async () => {
        try {
          addon.userDisabled = !addon.userDisabled;
          status.textContent =
            label +
            "を" +
            (addon.userDisabled ? "無効" : "有効") +
            "にしました。反映にはページの再読み込みが必要な場合があります。";
        } catch (e) {
          status.textContent = "切り替えできませんでした: " + e.message;
        }
        refresh();
      });
      row.appendChild(toggle);
      if (addon.optionsURL) {
        const options = document.createElement("button");
        options.type = "button";
        options.textContent = "設定を開く";
        options.addEventListener("click", () => {
          location.href = addon.optionsURL;
        });
        row.appendChild(options);
      }
      root.appendChild(row);
    }
  }
  refresh();
})();
