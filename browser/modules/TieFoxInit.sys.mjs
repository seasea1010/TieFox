/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// TieFox startup wiring for site access restriction, userChrome.css
// official support and light Easter eggs.
// Registered in BrowserComponents.manifest:
//   browser-before-ui-startup -> TieFoxInit.init
//   browser-window-delayed-startup -> TieFoxInit.initWindow

import { TieFoxSiteRestriction } from "resource:///modules/TieFoxSiteRestriction.sys.mjs";
import { TieFoxUserChrome } from "resource:///modules/TieFoxUserChrome.sys.mjs";
import { TieFoxEasterEggs } from "resource:///modules/TieFoxEasterEggs.sys.mjs";
import { TieFoxTor } from "resource:///modules/TieFoxTor.sys.mjs";
import { BrowserWindowTracker } from "resource:///modules/BrowserWindowTracker.sys.mjs";
import { PrivateBrowsingUtils } from "resource://gre/modules/PrivateBrowsingUtils.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  TieShieldsPanel:
    "moz-src:///browser/components/tieshields/TieShieldsPanel.sys.mjs",
  TieShieldsStore:
    "moz-src:///browser/components/tieshields/TieShieldsStore.sys.mjs",
  TieFoxSpecialExtensions:
    "resource://gre/modules/addons/TieFoxSpecialExtensions.sys.mjs",
  AddonManager: "resource://gre/modules/AddonManager.sys.mjs",
});

let initialized = false;

// ウェルカム独立ウィンドウ: このセッションで既に出したかと、
// 開いているウィンドウ自体。二重起動と、閉じた直後の再表示を防ぐ。
// 完了せずに閉じた場合は tiefox.welcome.completed が false のまま
// なので、次回起動でまた出る (同意していない間、通信系は切れたまま)。
let welcomeWindowShown = false;
let welcomeWindow = null;

function maybeShowWelcomeWindow(win) {
  try {
    if (welcomeWindowShown || !win || win.closed) {
      return;
    }
    if (welcomeWindow && !welcomeWindow.closed) {
      welcomeWindow.focus();
      return;
    }
    if (
      !Services.prefs.getBoolPref("tiefox.welcome.window.enabled", true) ||
      !Services.prefs.getBoolPref("browser.aboutwelcome.enabled", true) ||
      Services.prefs.getBoolPref("tiefox.welcome.completed", false)
    ) {
      return;
    }
    // プライベートウィンドウでは出さない (通常ウィンドウで出す)。
    if (PrivateBrowsingUtils.isWindowPrivate(win)) {
      return;
    }
    // 旧プロファイルの復元等で about:welcome タブが既に開いている
    // 場合は、タブ側の流れを邪魔しない。
    let browsers = win.gBrowser?.browsers || [];
    if (
      browsers.some(b => b.currentURI?.spec === "about:welcome")
    ) {
      welcomeWindowShown = true;
      return;
    }
    welcomeWindowShown = true;
    // Modal by default so browsing cannot start before the consent
    // choice; tiefox.welcome.modal.enabled=false is the kill switch
    // back to the non-modal standalone window.
    let modal = Services.prefs.getBoolPref(
      "tiefox.welcome.modal.enabled",
      true
    );
    let dialog = Services.ww.openWindow(
      modal ? win : null,
      "chrome://browser/content/aboutwelcome/aboutwelcome.html?tiefox-welcome-window=1",
      "_blank",
      "chrome,dialog,centerscreen,resizable,width=800,height=780" +
        (modal ? ",modal=yes" : ""),
      null
    );
    if (!dialog) {
      throw new Error("welcome window did not open");
    }
    welcomeWindow = dialog;
    // 独立ウィンドウらしく、通常ウィンドウは後ろに引っ込める
    // (Windows のみ。他OSではダイアログを前面に出すだけ)。
    // ダイアログが実際に読み込めてから最小化するので、開けなかった
    // 場合に通常ウィンドウだけ消えることはない。
    let minimizedMain = false;
    dialog.addEventListener(
      "load",
      () => {
        try {
          if (
            Services.appinfo.OS === "WINNT" &&
            !win.closed &&
            win.windowState !== win.STATE_MINIMIZED
          ) {
            win.minimize();
            minimizedMain = true;
          }
          dialog.focus();
        } catch (e) {
          console.error("TieFox welcome window focus failed", e);
        }
      },
      { once: true }
    );
    // 完了でも × で閉じても、通常ウィンドウへ戻る。
    dialog.addEventListener(
      "unload",
      () => {
        if (welcomeWindow === dialog) {
          welcomeWindow = null;
        }
        try {
          if (!win.closed) {
            if (minimizedMain) {
              win.restore();
            }
            win.focus();
          } else if (!BrowserWindowTracker.getTopWindow()) {
            // 通常ウィンドウが先に閉じられていたら、新しく開く。
            BrowserWindowTracker.openWindow();
          }
        } catch (e) {
          console.error("TieFox welcome window return failed", e);
        }
      },
      { once: true }
    );
  } catch (e) {
    // ウィンドウで出せなかったら、同意ゲート自体は失わないよう
    // 従来通りタブで開く。
    console.error("TieFox welcome window failed, falling back to tab", e);
    try {
      win.openTrustedLinkIn?.("about:welcome", "tab");
    } catch {}
  }
}

export const TieFoxInit = {
  init() {
    if (initialized) {
      return;
    }
    initialized = true;
    try {
      // Widevine 同意ゲートの整合: tiefox.consent.widevine を正とし、
      // EME/GMP取得系 pref を起動時に寄せる (移行プロファイル等で
      // media.eme.enabled だけ true でも同意なし取得は起きない)。
      // Sync 経由で media.eme.enabled だけ反転しても同意にはなら
      // ないよう、起動後も監視して寄せ直す。
      const syncWidevine = () => {
        let consent = Services.prefs.getBoolPref(
          "tiefox.consent.widevine",
          false
        );
        for (let pref of [
          "media.eme.enabled",
          "media.gmp-provider.enabled",
          "media.gmp-manager.updateEnabled",
        ]) {
          if (Services.prefs.getBoolPref(pref, false) !== consent) {
            Services.prefs.setBoolPref(pref, consent);
          }
        }
      };
      syncWidevine();
      let syncing = false;
      const observer = {
        observe: () => {
          if (syncing) {
            return;
          }
          syncing = true;
          try {
            syncWidevine();
          } catch (e) {
            console.error("TieFox Widevine consent sync failed", e);
          } finally {
            syncing = false;
          }
        },
      };
      for (let pref of [
        "tiefox.consent.widevine",
        "media.eme.enabled",
        "media.gmp-provider.enabled",
        "media.gmp-manager.updateEnabled",
      ]) {
        Services.prefs.addObserver(pref, observer);
      }
    } catch (e) {
      console.error("TieFox Widevine consent sync failed", e);
    }
    try {
      lazy.TieShieldsStore.init();
    } catch (e) {
      console.error("TieShields store failed to initialize", e);
    }
    // 特別枠 grant の残留掃除: アンインストール済み拡張の同意記録が
    // 残っていると、同じ identity の XPI を入れ直したときに無言で
    // 特権が復活してしまう。起動時に実在しない grant を消し、
    // 以後のアンインストールでも即座に取り消す。
    try {
      lazy.AddonManager.addAddonListener({
        onUninstalled: addon => {
          try {
            lazy.TieFoxSpecialExtensions.revoke(addon.id);
          } catch {}
        },
      });
      (async () => {
        for (let entry of lazy.TieFoxSpecialExtensions.listEntries()) {
          let addon = await lazy.AddonManager.getAddonByID(entry.id);
          if (!addon) {
            lazy.TieFoxSpecialExtensions.revoke(entry.id);
          }
        }
      })().catch(e =>
        console.error("TieFox special grant prune failed", e)
      );
    } catch (e) {
      console.error("TieFox special grant wiring failed", e);
    }
    // 既存プロファイル掃除 (一度だけ): 旧プロファイルに残った
    // Bing / Yahoo 系の組み込み検索エンジンを一覧から外す。
    // ユーザーが後から自分で追加し直したものは対象にしない。
    try {
      if (
        !Services.prefs.getBoolPref(
          "tiefox.search.excludedEnginesCleaned.v1",
          false
        )
      ) {
        (async () => {
          await Services.search.init();
          // Before the welcome choice, do not send address-bar
          // searches to Google by default: the welcome preselects
          // DuckDuckGo, so match it until the user chooses.
          if (
            !Services.prefs.getBoolPref("tiefox.welcome.completed", false) &&
            Services.search.defaultEngine?.name === "Google"
          ) {
            const ddg = Services.search.getEngineByName("DuckDuckGo");
            if (ddg) {
              Services.search.defaultEngine = ddg;
            }
          }
          const engines = await Services.search.getEngines();
          for (let engine of engines) {
            let host = "";
            try {
              host = engine
                .getSubmission("test")
                .uri.host.toLowerCase();
            } catch {}
            const excluded =
              /(^|\.)bing\.com$/.test(host) ||
              /(^|\.)yahoo\./.test(host) ||
              /^(bing|yahoo)/i.test(engine.name || "");
            if (!excluded) {
              continue;
            }
            if (Services.search.defaultEngine?.name === engine.name) {
              const fallback = engines.find(
                e =>
                  e !== engine &&
                  /google|mojeek|duckduckgo/i.test(e.name || "")
              );
              if (fallback) {
                Services.search.defaultEngine = fallback;
              }
            }
            await Services.search.removeEngine(engine);
          }
          Services.prefs.setBoolPref(
            "tiefox.search.excludedEnginesCleaned.v1",
            true
          );
        })().catch(e =>
          console.error("TieFox search engine cleanup failed", e)
        );
      }
    } catch (e) {
      console.error("TieFox search cleanup wiring failed", e);
    }
    try {
      TieFoxUserChrome.syncDefault();
    } catch {}
    try {
      TieFoxSiteRestriction.init();
    } catch (e) {
      console.error("TieFox site restriction failed to initialize", e);
    }
    try {
      // Registers the TieShields urlbar page action (right end of
      // the address bar, Brave-style); PageActions defers placement
      // until its own init.
      lazy.TieShieldsPanel.init();
    } catch (e) {
      console.error("TieShields failed to initialize", e);
    }
    try {
      // Registers the fail-closed Tor proxy filter and crash-recovery
      // for leak-reduction prefs. Downloads nothing and connects to
      // nothing: Tor stays off until explicit consent + enablement.
      TieFoxTor.init();
    } catch (e) {
      console.error("TieFox Tor failed to initialize", e);
    }
  },

  initWindow(win) {
    maybeShowWelcomeWindow(win);
    try {
      TieFoxTor.initWindow(win);
    } catch (e) {
      console.error("TieFox Tor window wiring failed", e);
    }
    if (!win || win.__tiefoxEggKeysInstalled) {
      return;
    }
    win.__tiefoxEggKeysInstalled = true;
    let buffer = "";
    win.addEventListener("keydown", event => {
      try {
        if (event.ctrlKey || event.metaKey || event.altKey) {
          buffer = "";
          return;
        }
        const target = event.target;
        const tag = target?.tagName?.toUpperCase();
        if (
          tag === "INPUT" ||
          tag === "TEXTAREA" ||
          target?.isContentEditable ||
          target?.closest?.("#urlbar")
        ) {
          buffer = "";
          return;
        }
        if (!/^[a-z]$/i.test(event.key)) {
          return;
        }
        buffer = (buffer + event.key.toLowerCase()).slice(-8);
        if (buffer.endsWith("tai")) {
          TieFoxEasterEggs.unlock("key-sequence-tai", win);
          buffer = "";
        } else if (buffer.endsWith("muse")) {
          TieFoxEasterEggs.unlock("muse-command", win);
          win.openTrustedLinkIn?.("about:tiefox", "tab");
          buffer = "";
        }
      } catch {}
    });
  },
};
