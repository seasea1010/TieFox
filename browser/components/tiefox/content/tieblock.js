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
    let activeBlockers = 0;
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
      const held =
        Services.prefs.getBoolPref(
          "tiefox.builtin.consentHeld." + id,
          false
        ) && addon.userDisabled;
      const state = addon.appDisabled
        ? "使用できません（互換性・署名などの問題）"
        : held
          ? "無効（同意までは保留中。有効にすると保留は解除されます）"
          : addon.userDisabled || !addon.isActive
            ? "無効"
            : "有効";
      const text = document.createElement("span");
      text.textContent =
        label +
        " " +
        addon.version +
        " — " +
        state +
        (addon.isBuiltin ? "（組み込み・削除不可）" : "") +
        " ";
      row.appendChild(text);
      const toggle = document.createElement("button");
      toggle.type = "button";
      toggle.textContent = addon.userDisabled ? "有効にする" : "無効にする";
      toggle.disabled = !!addon.appDisabled;
      toggle.addEventListener("click", async () => {
        toggle.disabled = true;
        try {
          // AddonWrapper.userDisabled is getter-only; assigning to
          // it threw and this toggle never worked. Use enable() /
          // disable() like TieFoxInit and AboutWelcomeParent do.
          if (addon.userDisabled) {
            await addon.enable({ allowSystemAddons: true });
          } else {
            await addon.disable({ allowSystemAddons: true });
          }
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
      if (!addon.userDisabled && addon.isActive) {
        activeBlockers++;
      }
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
    if (activeBlockers > 1) {
      const warn = document.createElement("p");
      warn.textContent =
        "警告: Tieblock OriginとuBlock Originが両方有効です。" +
        "二重ブロックでサイトが壊れることがあるため、どちらか一方だけ有効にしてください。";
      root.appendChild(warn);
    }
  }
  refresh();
})();
