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

let initialized = false;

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
      // Registers the fail-closed Tor proxy filter and crash-recovery
      // for leak-reduction prefs. Downloads nothing and connects to
      // nothing: Tor stays off until explicit consent + enablement.
      TieFoxTor.init();
    } catch (e) {
      console.error("TieFox Tor failed to initialize", e);
    }
  },

  initWindow(win) {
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
