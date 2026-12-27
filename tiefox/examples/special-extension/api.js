/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Experiment API parent script. This runs in the parent process with
// full chrome privileges ONLY because all three held: the manifest
// self-declares as a TieFox special extension
// (browser_specific_settings.tiefox.special_extension: true), the
// user consented in about:addons, and OS authentication (PC
// password / Windows Hello / Touch ID) succeeded at grant time.
// Without that, the manifest is rejected (experiments.tiefoxSpecial
// is privileged). 必要な人以外は触らないでください。
"use strict";

this.tiefoxSpecial = class extends ExtensionAPI {
  getAPI(context) {
    return {
      tiefoxSpecial: {
        async getInfo() {
          let windows = 0;
          let tabs = 0;
          for (let win of Services.wm.getEnumerator("navigator:browser")) {
            windows++;
            tabs += win.gBrowser?.tabs?.length || 0;
          }
          return {
            appName: Services.appinfo.name,
            appVersion: Services.appinfo.version,
            appID: Services.appinfo.ID,
            extensionId: context.extension.id,
            windows,
            tabs,
          };
        },

        async getPref(name) {
          // Deliberately unrestricted in the sample: special-frame
          // code can reach any preference, file, or XPCOM service.
          // Real special extensions should allowlist what they touch.
          switch (Services.prefs.getPrefType(name)) {
            case Ci.nsIPrefBranch.PREF_BOOL:
              return Services.prefs.getBoolPref(name);
            case Ci.nsIPrefBranch.PREF_INT:
              return Services.prefs.getIntPref(name);
            case Ci.nsIPrefBranch.PREF_STRING:
              return Services.prefs.getStringPref(name);
            default:
              return null;
          }
        },

        async restart() {
          Services.startup.quit(
            Ci.nsIAppStartup.eAttemptQuit | Ci.nsIAppStartup.eRestart
          );
        },
      },
    };
  }
};
