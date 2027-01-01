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
    "browser.newtabpage.activity-stream.telemetry",
    "browser.aboutwelcome.experimentsGate.enabled",
    "termsofuse.acceptedVersion",
    "termsofuse.currentVersion",
    "termsofuse.minimumVersion",
    "termsofuse.bypassNotification",
    "browser.preonboarding.enabled",
    "datareporting.policy.dataSubmissionPolicyBypassNotification",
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
            (Services.prefs.getPrefType("tiefox.siteRestriction.domains") ===
              Ci.nsIPrefBranch.PREF_STRING &&
            Services.prefs.getStringPref("tiefox.siteRestriction.domains")
              ? "(設定あり)"
              : "(空)"),
        ].join("\n");
      })
    );
parts.push(
      await section("New Tab / Activity Stream", async () => {
        // 真因確認用: MOZ_NORMANDY 無効ビルドでは ExperimentAPI.init() が
        // 誰からも呼ばれず Nimbus ready が永遠に pending になり、
        // ActivityStream が生成されずホームが真っ暗になっていた。
        // ここでは状態を読むだけで初期化は進めない (import のみ)。
        const withTimeout = (promise, ms) =>
          Promise.race([
            Promise.resolve(promise).then(
              () => "resolved",
              e => "rejected: " + (e && e.message ? e.message : e)
            ),
            new Promise(resolve =>
              setTimeout(() => resolve("pending (>" + ms + "ms)"), ms)
            ),
          ]);
        let lines = [];
        const { AppConstants } = ChromeUtils.importESModule(
          "resource://gre/modules/AppConstants.sys.mjs"
        );
        lines.push("MOZ_NORMANDY: " + AppConstants.MOZ_NORMANDY);
        lines.push("MOZ_DATA_REPORTING: " + AppConstants.MOZ_DATA_REPORTING);
        lines.push("MOZILLA_OFFICIAL: " + AppConstants.MOZILLA_OFFICIAL);
        const { AboutNewTab } = ChromeUtils.importESModule(
          "resource:///modules/AboutNewTab.sys.mjs"
        );
        lines.push("AboutNewTab.initialized: " + AboutNewTab.initialized);
        lines.push(
          "AboutNewTab.activityStream: " +
            (AboutNewTab.activityStream
              ? "あり initialized=" + AboutNewTab.activityStream.initialized
              : "なし")
        );
        lines.push(
          "activityStreamPromise: " +
            (AboutNewTab.activityStreamPromise
              ? await withTimeout(AboutNewTab.activityStreamPromise, 1500)
              : "(なし)")
        );
        const { AboutNewTabResourceMapping } = ChromeUtils.importESModule(
          "resource:///modules/AboutNewTabResourceMapping.sys.mjs"
        );
        lines.push(
          "ResourceMapping.initialized: " +
            AboutNewTabResourceMapping.initialized
        );
        lines.push(
          "ResourceMapping.newTabAsAddonDisabled: " +
            AboutNewTabResourceMapping.newTabAsAddonDisabled
        );
        try {
          let redirector = Cc[
            "@mozilla.org/network/protocol/about;1?what=newtab"
          ].getService(Ci.nsIAboutModule).wrappedJSObject;
          lines.push(
            "promiseBuiltInAddonInitialized: " +
              await withTimeout(
                redirector.promiseBuiltInAddonInitialized,
                1500
              )
          );
        } catch (e) {
          lines.push("promiseBuiltInAddonInitialized: (取得失敗: " + e.message + ")");
        }
        try {
          const { NimbusFeatures } = ChromeUtils.importESModule(
            "resource://nimbus/ExperimentAPI.sys.mjs"
          );
          lines.push(
            "Nimbus newtabTrainhop.ready(): " +
              await withTimeout(NimbusFeatures.newtabTrainhop.ready(), 1500)
          );
        } catch (e) {
          lines.push("Nimbus ready: (取得失敗: " + e.message + ")");
        }
        for (let url of [
          "resource://newtab/prerendered/activity-stream-noscripts.html",
          "chrome://newtab/content/css/activity-stream.css",
          "resource://newtab/data/css/activity-stream.css",
        ]) {
          try {
            let res = await fetch(url);
            let text = await res.text();
            lines.push(url + ": status=" + res.status + " length=" + text.length);
          } catch (e) {
            lines.push(url + ": (取得失敗: " + e.message + ")");
          }
        }
        try {
          let l10n = new Localization(
            ["browser/newtab/newtab.ftl", "toolkit/neterror/netError.ftl"],
            true
          );
          lines.push(
            "Fluent newtab-page-title: " +
              JSON.stringify(l10n.formatValueSync("newtab-page-title"))
          );
        } catch (e) {
          lines.push("Fluent format: (取得失敗: " + e.message + ")");
        }
        lines.push(
          "availableLocales: " + Services.locale.availableLocales.join(",")
        );
        lines.push(
          "requestedLocales: " + Services.locale.requestedLocales.join(",")
        );
        return lines.join("\n");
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
