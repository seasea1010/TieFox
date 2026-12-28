/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// about:tiefox-diagnostics (tiefox://diagnostics).
// Purpose: when an internal page (new tab, network error, ...) renders
// blank, this page shows what the Browser Console would show, plus the
// state that decides those pages, in one copyable block. It is a plain
// classic script with no module imports of its own beyond AddonManager,
// collected section by section so one failure cannot blank the page.

"use strict";

(function () {
  const PREFS = [
    "security.certerrors.felt-privacy-v1",
    "browser.newtabpage.enabled",
    "browser.startup.homepage",
    "xpinstall.signatures.required",
    "extensions.update.enabled",
    "extensions.systemAddon.update.enabled",
    "app.normandy.enabled",
    "app.shield.optoutstudies.enabled",
    "nimbus.rollouts.enabled",
    "toolkit.telemetry.enabled",
    "datareporting.policy.dataSubmissionEnabled",
    "browser.aboutwelcome.enabled",
    "tiefox.welcome.completed",
    "intl.accept_languages",
    "general.useragent.compatMode.firefox",
    "tiefox.consent.securityLists",
    "tiefox.consent.updates",
    "tiefox.consent.searchSuggest",
    "tiefox.consent.widevine",
    "tiefox.tieshields.enabled",
    "tiefox.tor.enabled",
    "tiefox.tor.consent",
    "tiefox.tor.containerId",
    "media.eme.enabled",
    "network.proxy.type",
    "nimbus.experiments.enabled",
    "browser.safebrowsing.malware.enabled",
    "browser.safebrowsing.downloads.remote.enabled",
    "tiefox.consent.version",
    "services.settings.server",
    "security.OCSP.enabled",
    "media.gmp-provider.enabled",
    "privacy.trackingprotection.content.protection.enabled",
    "privacy.resistFingerprinting",
    "intl.multilingual.downloadEnabled",
    "extensions.experiments.enabled",
    "tiefox.specialExtensions.enabled",
    "dom.ipc.processCount.webIsolated",
  ];

  function prefValue(name) {
    try {
      switch (Services.prefs.getPrefType(name)) {
        case Ci.nsIPrefBranch.PREF_BOOL:
          return String(Services.prefs.getBoolPref(name));
        case Ci.nsIPrefBranch.PREF_INT:
          return String(Services.prefs.getIntPref(name));
        case Ci.nsIPrefBranch.PREF_STRING:
          return Services.prefs.getStringPref(name);
        default:
          return "(unset)";
      }
    } catch (e) {
      return "(error: " + e.message + ")";
    }
  }

  async function section(title, collect) {
    try {
      return "## " + title + "\n" + (await collect()) + "\n";
    } catch (e) {
      return "## " + title + "\n(取得失敗: " + (e && e.message ? e.message : e) + ")\n";
    }
  }

  async function buildReport() {
    let parts = [];
    parts.push(
      await section("アプリ", () => {
        let a = Services.appinfo;
        return [
          "name: " + a.name,
          "version: " + a.version,
          "appBuildID: " + a.appBuildID,
          "platformVersion: " + a.platformVersion,
          "ID: " + a.ID,
          "OS: " + a.OS + " " + a.XPCOMABI,
          "locale: " + Services.locale.appLocaleAsBCP47,
          "UA: " + navigator.userAgent,
        ].join("\n");
      })
    );
    parts.push(
      await section("設定", () =>
        PREFS.map(name => name + " = " + prefValue(name)).join("\n")
      )
    );
    parts.push(
      await section("拡張機能", async () => {
        const { AddonManager } = ChromeUtils.importESModule(
          "resource://gre/modules/AddonManager.sys.mjs"
        );
        let addons = await AddonManager.getAllAddons();
        if (!addons.length) {
          return "(なし)";
        }
        return addons
          .map(
            addon =>
              addon.id +
              " " +
              addon.version +
              " type=" + addon.type +
              " active=" + addon.isActive +
              " appDisabled=" + addon.appDisabled +
              " userDisabled=" + addon.userDisabled +
              " location=" + (addon.location ? addon.location.name : "?") +
              " visible=" + addon.visible +
              " signedState=" + addon.signedState +
              " scope=" + addon.scope
          )
          .join("\n");
      })
    );
    parts.push(
      await section("distribution/extensions", async () => {
        let gre = Services.dirsvc.get("GreD", Ci.nsIFile).path;
        let candidates = [
          PathUtils.join(gre, "distribution", "extensions"),
          PathUtils.join(gre, "..", "Resources", "distribution", "extensions"),
        ];
        let lines = [];
        for (let dir of candidates) {
          try {
            let children = await IOUtils.getChildren(dir);
            lines.push(dir + ": " + children.map(p => PathUtils.filename(p)).join(", "));
          } catch (e) {
            lines.push(dir + ": (なし)");
          }
        }
        return lines.join("\n");
      })
    );
    parts.push(
      await section("検索・同期", async () => {
        let engine = "(不明)";
        try {
          await Services.search.init();
          engine = Services.search.defaultEngine?.name || "(なし)";
        } catch (e) {
          engine = "(取得失敗: " + e.message + ")";
        }
        return [
          "defaultEngine: " + engine,
          "syncChoice: " + prefValue("tiefox.sync.choice"),
          "siteRestrictionDomains: " +
            (prefValue("tiefox.siteRestriction.domains") ? "(設定あり)" : "(空)"),
        ].join("\n");
      })
    );
    parts.push(
      await section("ブラウザコンソール（最近のメッセージ）", () => {
        let messages = Services.console.getMessageArray();
        if (!messages.length) {
          return "(なし)";
        }
        return messages
          .slice(-100)
          .map(m => {
            let text = m.message || String(m);
            if (m instanceof Ci.nsIScriptError) {
              text =
                "[" + (m.flags & Ci.nsIScriptError.warningFlag ? "warn" : "error") + "] " +
                text +
                (m.sourceName ? " (" + m.sourceName + ":" + m.lineNumber + ")" : "");
            }
            return text;
          })
          .join("\n");
      })
    );
    return parts.join("\n");
  }

  async function render() {
    document.getElementById("report").textContent = await buildReport();
  }

  document.getElementById("reload").addEventListener("click", render);
  document.getElementById("copy").addEventListener("click", async () => {
    let text = document.getElementById("report").textContent;
    try {
      await navigator.clipboard.writeText(text);
    } catch (e) {
      // Clipboard may be unavailable; select the text instead.
      let range = document.createRange();
      range.selectNodeContents(document.getElementById("report"));
      let selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    }
  });
  render();
})();
