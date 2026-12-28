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
    let dialog = Services.ww.openWindow(
      null,
      "chrome://browser/content/aboutwelcome/aboutwelcome.html?tiefox-welcome-window=1",
      "_blank",
      "chrome,dialog,centerscreen,resizable,width=800,height=780",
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
      let widevineConsent = Services.prefs.getBoolPref(
        "tiefox.consent.widevine",
        false
      );
      Services.prefs.setBoolPref("media.eme.enabled", widevineConsent);
      Services.prefs.setBoolPref(
        "media.gmp-provider.enabled",
        widevineConsent
      );
      Services.prefs.setBoolPref(
        "media.gmp-manager.updateEnabled",
        widevineConsent
      );
    } catch (e) {
      console.error("TieFox Widevine consent sync failed", e);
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
