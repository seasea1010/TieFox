/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const lazy = {};

ChromeUtils.defineESModuleGetters(lazy, {
  AboutWelcomeDefaults:
    "resource:///modules/aboutwelcome/AboutWelcomeDefaults.sys.mjs",
  AboutWelcomeTelemetry:
    "resource:///modules/aboutwelcome/AboutWelcomeTelemetry.sys.mjs",
  AddonManager: "resource://gre/modules/AddonManager.sys.mjs",
  ASRouterScreenUtils:
    "resource:///modules/asrouter/ASRouterScreenUtils.sys.mjs",
  BackupService: "resource:///modules/backup/BackupService.sys.mjs",
  BrowserUtils: "resource://gre/modules/BrowserUtils.sys.mjs",
  BuiltInThemes: "resource:///modules/BuiltInThemes.sys.mjs",
  EnrollmentType: "resource://nimbus/ExperimentAPI.sys.mjs",
  ExperimentAPI: "resource://nimbus/ExperimentAPI.sys.mjs",
  FxAccounts: "resource://gre/modules/FxAccounts.sys.mjs",
  LangPackMatcher: "resource://gre/modules/LangPackMatcher.sys.mjs",
  NimbusFeatures: "resource://nimbus/ExperimentAPI.sys.mjs",
  SearchService: "moz-src:///toolkit/components/search/SearchService.sys.mjs",
  ShellService: "moz-src:///browser/components/shell/ShellService.sys.mjs",
  SpecialMessageActions:
    "resource://messaging-system/lib/SpecialMessageActions.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
});

ChromeUtils.defineLazyGetter(lazy, "log", () => {
  const { Logger } = ChromeUtils.importESModule(
    "resource://messaging-system/lib/Logger.sys.mjs"
  );
  return new Logger("AboutWelcomeParent");
});

ChromeUtils.defineLazyGetter(
  lazy,
  "Telemetry",
  () => new lazy.AboutWelcomeTelemetry()
);

const DID_SEE_ABOUT_WELCOME_PREF = "trailhead.firstrun.didSeeAboutWelcome";
const DID_HANDLE_CAMAPAIGN_ACTION_PREF =
  "trailhead.firstrun.didHandleCampaignAction";
const CHECK_DEFAULT_BROWSER_PREF = "browser.shell.checkDefaultBrowser";
const SET_DEFAULT_CAMPAIGN_ACTIONS = ["SET_DEFAULT_BROWSER", "PIN_AND_DEFAULT"];
const EXPERIMENTS_GATE_PREF = "browser.aboutwelcome.experimentsGate.enabled";
const EXPERIMENTS_GATE_MAX_MS_PREF =
  "browser.aboutwelcome.experimentsGate.maxDisplayMs";
const AWTerminate = {
  WINDOW_CLOSED: "welcome-window-closed",
  TAB_CLOSED: "welcome-tab-closed",
  APP_SHUT_DOWN: "app-shut-down",
  ADDRESS_BAR_NAVIGATED: "address-bar-navigated",
};
const LIGHT_WEIGHT_THEMES = {
  AUTOMATIC: "default-theme@mozilla.org",
  DARK: "firefox-compact-dark@mozilla.org",
  LIGHT: "firefox-compact-light@mozilla.org",
  ALPENGLOW: "firefox-alpenglow@mozilla.org",
};

let nimbusReadyPromise = null;

// Only gate about:welcome on Nimbus being ready when:
// - the experiments gate pref is enabled
// - about:welcome has never been seen
// - the user is eligible for the TOU preonboarding modal
function shouldGateNimbusForAboutWelcome() {
  if (!Services.prefs.getBoolPref(EXPERIMENTS_GATE_PREF, false)) {
    return false;
  }
  // If Nimbus experiments are globally disabled, there is nothing to wait for.
  if (!lazy.ExperimentAPI.enabled) {
    return false;
  }
  if (Services.prefs.getBoolPref(DID_SEE_ABOUT_WELCOME_PREF, false)) {
    return false;
  }
  // If all conditions pass, enable gating.
  // Note: We don't check shouldShowTOU() here because this function is called
  // both from the preonboarding modal where TOU is already showing and from
  // about:welcome where we want to gate if user hasn't seen it yet.
  return true;
}

/**
 * Wait for Nimbus (and its Remote Settings recipes) to be ready for
 * about:welcome, with a safety timeout.
 *
 * @returns {Promise<"ready"|"timeout"|"error"|"skipped">}
 */
async function waitForNimbusForAboutWelcome() {
  if (!shouldGateNimbusForAboutWelcome()) {
    lazy.log.debug("AboutWelcomeParent: skipping Nimbus wait (gate disabled)");
    return "skipped";
  }

  if (nimbusReadyPromise) {
    lazy.log.debug(
      "AboutWelcomeParent: Nimbus wait already in progress, reusing promise"
    );
    return nimbusReadyPromise;
  }

  const maxMs = Services.prefs.getIntPref(EXPERIMENTS_GATE_MAX_MS_PREF, 8000);
  lazy.log.debug(`AboutWelcomeParent: waiting for Nimbus (maxMs=${maxMs})`);

  nimbusReadyPromise = (async () => {
    let timeoutId;
    try {
      const timeoutPromise = new Promise(resolve => {
        timeoutId = lazy.setTimeout(() => resolve("timeout"), maxMs);
      });

      const initPromise = (async () => {
        try {
          await lazy.ExperimentAPI.init();
          lazy.log.debug(
            "AboutWelcomeParent: ExperimentAPI.init() resolved, waiting for RS loader"
          );
          await lazy.ExperimentAPI._rsLoader.finishedUpdating();
          return "ready";
        } catch (e) {
          lazy.log.error(
            "AboutWelcomeParent: Nimbus init failed for about:welcome",
            e
          );
          return "error";
        }
      })();

      const result = await Promise.race([initPromise, timeoutPromise]);
      lazy.log.debug(`AboutWelcomeParent: Nimbus wait result: ${result}`);
      return result;
    } finally {
      if (timeoutId) {
        lazy.clearTimeout(timeoutId);
      }
    }
  })();

  return nimbusReadyPromise;
}


// ---------------------------------------------------------------------------
// TieFox welcome (about:welcome) actions.
//
// The welcome page is a self-contained static page: it does not use the
// React bundle, Nimbus/ASRouter, or any built-in extension. All privileged
// work goes through the "AWPage:TIEFOX_ACTION" message handled here.
// Background services stay off (see browser/branding/tiefox/pref) until
// the user turns them on in the consent step.
// ---------------------------------------------------------------------------

// 決定 (2026-12-27): ウェルカムの候補は Google / DuckDuckGo /
// Brave Search / Onion Search Engine + おすすめの Mojeek。
// Yahoo / Bing は候補にも既定のエンジン一覧にも入れない
// (SearchEngineSelector 側でも除外する)。Brave / Mojeek /
// Onion Search Engine は SearchEngineSelector が既定一覧へ注入する
// が、注入が効かない場合の保険としてここでも追加できるようにする。
// おすすめに Mojeek を選んだ理由: Google/Bing の結果を借りない
// 自前インデックスの独立系で追跡なし。Ecosia (Bing系依存) と
// Startpage (Google結果の代理) は独立性で劣るため外した。
const TIEFOX_WELCOME_ENGINES = new Set([
  "Google",
  "DuckDuckGo",
  "Brave Search",
  "Onion Search Engine",
  "Mojeek",
]);

const TIEFOX_CUSTOM_ENGINES = {
  "Brave Search": {
    name: "Brave Search",
    url: "https://search.brave.com/search?q={searchTerms}",
    alias: "@brave",
  },
  "Onion Search Engine": {
    name: "Onion Search Engine",
    url: "https://onionsearchengine.com/search.php?search={searchTerms}",
    alias: "@onion",
  },
  Mojeek: {
    name: "Mojeek",
    url: "https://www.mojeek.com/search?q={searchTerms}",
    alias: "@mojeek",
  },
};

// A same-named engine added by the user, an extension, or an import
// must not silently receive searches meant for the engine named on
// the welcome screen. Verify the submission host before trusting it.
const TIEFOX_ENGINE_HOSTS = {
  Google: ["google.com", "www.google.com"],
  DuckDuckGo: ["duckduckgo.com", "www.duckduckgo.com"],
  "Brave Search": ["search.brave.com"],
  "Onion Search Engine": ["onionsearchengine.com"],
  Mojeek: ["mojeek.com", "www.mojeek.com"],
};

const TIEFOX_ENGINE_PATHS = {
  Google: ["/search"],
  DuckDuckGo: ["/"],
  "Brave Search": ["/search"],
  "Onion Search Engine": ["/search.php"],
  Mojeek: ["/search"],
};
const TIEFOX_SUGGEST_HOSTS = {
  Google: ["www.google.com", "google.com"],
  DuckDuckGo: ["ac.duckduckgo.com", "duckduckgo.com"],
  "Brave Search": ["search.brave.com"],
  Mojeek: ["www.mojeek.com", "mojeek.com"],
};

function tiefoxEngineHostMatches(engine, name) {
  let hosts = TIEFOX_ENGINE_HOSTS[name];
  if (!engine || !hosts) {
    return false;
  }
  try {
    // Host alone is not identity: an http:// downgrade, a
    // different path on the right host, or a suggestions endpoint
    // pointing elsewhere must not inherit the welcome choice.
    let uri = engine.getSubmission("test").uri;
    if (
      uri.scheme !== "https" ||
      !hosts.includes(uri.host.toLowerCase()) ||
      !(TIEFOX_ENGINE_PATHS[name] || []).includes(uri.filePath)
    ) {
      return false;
    }
    let suggestHosts = TIEFOX_SUGGEST_HOSTS[name];
    if (suggestHosts && engine.supportsResponseType?.("application/x-suggestions+json")) {
      let suggestUri = engine.getSubmission(
        "test",
        "application/x-suggestions+json"
      ).uri;
      if (
        suggestUri.scheme !== "https" ||
        !suggestHosts.includes(suggestUri.host.toLowerCase())
      ) {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

function tiefoxSetBool(name, value) {
  Services.prefs.setBoolPref(name, !!value);
}

// ウェルカムは about:welcome タブと独立ウィンドウの両方から来る。
// 独立ウィンドウ (chrome ページ) には openLinkIn / openPreferences
// が無いので、タブを開く操作は通常のブラウザウィンドウへ回す。
// インポートだけは逆で、独立ウィンドウから呼ぶと MigrationUtils が
// 単体のインポートダイアログを開いてくれるため、そのまま渡す。
function tiefoxOpenerWindow(browser) {
  return browser?.documentGlobal || null;
}

function tiefoxTabBrowser(browser) {
  if (tiefoxOpenerWindow(browser)?.openLinkIn) {
    return browser;
  }
  let win = Services.wm.getMostRecentWindow("navigator:browser");
  return win?.gBrowser?.selectedBrowser || browser;
}

function tiefoxIsWelcomeWindow(browser) {
  let win = tiefoxOpenerWindow(browser);
  return (
    win?.location?.protocol === "chrome:" &&
    win.location.href.includes("tiefox-welcome-window")
  );
}


// BUGCHECK15 route 4: consent saving is atomic. Every pref the
// consent step touches is snapshotted first; on any failure the
// snapshot is restored (and any built-in released along the way is
// re-held), so a half-applied consent with a recorded version can
// never be left behind. Built-in release failure is an error, not
// a swallowed debug log with a success result.
const TIEFOX_CONSENT_BOOL_PREFS = [
  "tiefox.consent.securityLists",
  "tiefox.consent.updates",
  "tiefox.consent.searchSuggest",
  "tiefox.consent.widevine",
  "tiefox.consent.crashReports",
  "toolkit.telemetry.unified",
  "datareporting.policy.dataSubmissionEnabled",
  "datareporting.healthreport.uploadEnabled",
  "browser.safebrowsing.malware.enabled",
  "browser.safebrowsing.phishing.enabled",
  "browser.safebrowsing.downloads.remote.enabled",
  "browser.safebrowsing.downloads.remote.block_uncommon",
  "browser.safebrowsing.downloads.remote.block_potentially_unwanted",
  "browser.search.suggest.enabled.private",
  "nimbus.experiments.enabled",
  "nimbus.rollouts.enabled",
  "app.shield.optoutstudies.enabled",
  "messaging-system.rsexperimentloader.enabled",
  "browser.preferences.experimental.hidden",
  "extensions.update.enabled",
  "extensions.systemAddon.update.enabled",
  "extensions.getAddons.cache.enabled",
  "media.gmp-provider.enabled",
  "media.gmp-manager.updateEnabled",
  "media.eme.enabled",
  "app.update.langpack.enabled",
  "browser.search.suggest.enabled",
  "browser.urlbar.suggest.searches",
  "browser.tabs.crashReporting.sendReport",
  "browser.crashReports.unsubmittedCheck.enabled",
  "browser.crashReports.unsubmittedCheck.autoSubmit2",
];
const TIEFOX_CONSENT_INT_PREFS = [
  "tiefox.consent.version",
  "services.settings.poll_interval",
  "security.OCSP.enabled",
];
const TIEFOX_CONSENT_STRING_PREFS = ["services.settings.server"];

function tiefoxSnapshotPrefs() {
  let snapshot = [];
  for (let name of TIEFOX_CONSENT_BOOL_PREFS) {
    snapshot.push({
      name,
      type: "bool",
      hadUserValue: Services.prefs.prefHasUserValue(name),
      value: Services.prefs.getBoolPref(name, false),
    });
  }
  for (let name of TIEFOX_CONSENT_INT_PREFS) {
    snapshot.push({
      name,
      type: "int",
      hadUserValue: Services.prefs.prefHasUserValue(name),
      value: Services.prefs.getIntPref(name, 0),
    });
  }
  for (let name of TIEFOX_CONSENT_STRING_PREFS) {
    snapshot.push({
      name,
      type: "string",
      hadUserValue: Services.prefs.prefHasUserValue(name),
      value: Services.prefs.getStringPref(name, ""),
    });
  }
  return snapshot;
}

function tiefoxRestorePrefs(snapshot) {
  for (let { name, type, hadUserValue, value } of snapshot) {
    try {
      if (!hadUserValue) {
        Services.prefs.clearUserPref(name);
      } else if (type === "bool") {
        Services.prefs.setBoolPref(name, value);
      } else if (type === "int") {
        Services.prefs.setIntPref(name, value);
      } else {
        Services.prefs.setStringPref(name, value);
      }
    } catch (e) {
      lazy.log.debug(`TieFox consent rollback failed for ${name}: ${e}`);
    }
  }
}

// Sync sign-in, the import wizard and the OS default-browser flow
// used to open behind the modal welcome window (dead-end UI the
// user could not reach until the gate closed). They are now queued
// and executed after finish, once the modal is gone.
let tiefoxPendingActions = { sync: false, import: false, defaultBrowser: false };

function tiefoxConsentSaved() {
  return Services.prefs.getIntPref("tiefox.consent.version", 0) >= 1;
}

async function tiefoxRunPendingActions(browser) {
  let pending = tiefoxPendingActions;
  tiefoxPendingActions = { sync: false, import: false, defaultBrowser: false };
  let errors = [];
  if (pending.sync) {
    try {
      await lazy.SpecialMessageActions.handleAction(
        {
          type: "SHOW_FIREFOX_ACCOUNTS",
          data: { entrypoint: "tiefox-welcome", where: "tab" },
        },
        tiefoxTabBrowser(browser)
      );
    } catch (e) {
      errors.push(`同期サインイン画面: ${e?.message || e}`);
    }
  }
  if (pending.import) {
    try {
      await lazy.SpecialMessageActions.handleAction(
        { type: "SHOW_MIGRATION_WIZARD" },
        tiefoxTabBrowser(browser)
      );
    } catch (e) {
      errors.push(`インポート画面: ${e?.message || e}`);
    }
  }
  if (pending.defaultBrowser) {
    try {
      await lazy.ShellService.setAsDefault();
    } catch (e) {
      errors.push(`既定ブラウザ設定: ${e?.message || e}`);
    }
  }
  if (errors.length) {
    try {
      let win = Services.wm.getMostRecentWindow("navigator:browser");
      Services.prompt.alert(
        win,
        "TieFoxウェルカム",
        "次の画面を開けませんでした。設定画面からやり直せます。\n\n" +
          errors.join("\n")
      );
    } catch {}
  }
}

async function handleTieFoxAction(data, browser) {
  try {
    switch (data?.action) {
      case "getState": {
        let defaultEngine = null;
        try {
          defaultEngine = (await lazy.SearchService.getDefault())?.name ?? null;
        } catch {}
        return {
          ok: true,
          completed: Services.prefs.getBoolPref(
            "tiefox.welcome.completed",
            false
          ),
          consentVersion: Services.prefs.getIntPref(
            "tiefox.consent.version",
            0
          ),
          defaultEngine,
          consent: {
            securityLists: Services.prefs.getBoolPref(
              "tiefox.consent.securityLists",
              false
            ),
            updates: Services.prefs.getBoolPref(
              "tiefox.consent.updates",
              false
            ),
            searchSuggest: Services.prefs.getBoolPref(
              "tiefox.consent.searchSuggest",
              false
            ),
            widevine: Services.prefs.getBoolPref(
              "tiefox.consent.widevine",
              false
            ),
            crashReports: Services.prefs.getBoolPref(
              "tiefox.consent.crashReports",
              false
            ),
          },
          syncChoice: Services.prefs.getStringPref(
            "tiefox.sync.choice",
            "none"
          ),
          syncSignedIn: !!Services.prefs.getStringPref(
            "services.sync.username",
            ""
          ),
          isDefaultBrowser: AboutWelcomeParent.isDefaultBrowser(),
        };
      }
      case "consent": {
        const securityLists = !!data.securityLists;
        const updates = !!data.updates;
        const searchSuggest = !!data.searchSuggest;
        const widevine = !!data.widevine;
        // Crash reporting has no endpoint (crashreporter is disabled
        // at build time and breakpad.reportURL is empty), so consent
        // cannot enable it. Record false instead of promising a
        // manual-send flow that cannot send anywhere.
        const crashReports = false;
        const snapshot = tiefoxSnapshotPrefs();
        const releasedBuiltins = [];
        try {
          // tiefox.consent.version is written LAST (below), after
          // every pref and built-in release succeeded, so no other
          // code can observe "consent saved" mid-application.
          tiefoxSetBool("tiefox.consent.securityLists", securityLists);
          tiefoxSetBool("tiefox.consent.updates", updates);
          tiefoxSetBool("tiefox.consent.searchSuggest", searchSuggest);
          tiefoxSetBool("tiefox.consent.widevine", widevine);
          tiefoxSetBool("tiefox.consent.crashReports", crashReports);
          // Telemetry stays off no matter what was chosen.
          tiefoxSetBool("toolkit.telemetry.unified", false);
          tiefoxSetBool("datareporting.policy.dataSubmissionEnabled", false);
          tiefoxSetBool("datareporting.healthreport.uploadEnabled", false);
          // Safe Browsing + Remote Settings security lists.
          if (securityLists) {
            Services.prefs.setStringPref(
              "services.settings.server",
              "https://firefox.settings.services.mozilla.com/v1"
            );
            Services.prefs.setIntPref("services.settings.poll_interval", 86400);
          } else {
            Services.prefs.setStringPref(
              "services.settings.server",
              "data:,#remote-settings-dummy/v1"
            );
            Services.prefs.setIntPref(
              "services.settings.poll_interval",
              31536000
            );
          }
          // OCSP follows the same consent: on only with security lists.
          // security.OCSP.enabled is a Uint32 pref (0=off, 1=DV+EV,
          // 2=EV only; StaticPrefList.yaml) -- writing it as bool
          // throws and would abort the rest of the consent save.
          Services.prefs.setIntPref(
            "security.OCSP.enabled",
            securityLists ? 1 : 0
          );
          tiefoxSetBool("browser.safebrowsing.malware.enabled", securityLists);
          tiefoxSetBool("browser.safebrowsing.phishing.enabled", securityLists);
          // Remote download checks send download metadata to Google
          // and need a Safe Browsing API key TieFox does not ship;
          // keep them off instead of pretending consent enables them.
          tiefoxSetBool("browser.safebrowsing.downloads.remote.enabled", false);
        // The remote verdict those two prefs gate cannot run without
        // an API key; keep them off so settings never show a
        // protection that is not actually happening.
        tiefoxSetBool(
          "browser.safebrowsing.downloads.remote.block_uncommon",
          false
        );
        tiefoxSetBool(
          "browser.safebrowsing.downloads.remote.block_potentially_unwanted",
          false
        );
          // Remote Settings consent must not enable Nimbus experiments.
          tiefoxSetBool("nimbus.experiments.enabled", false);
          tiefoxSetBool("nimbus.rollouts.enabled", false);
          tiefoxSetBool("app.shield.optoutstudies.enabled", false);
          tiefoxSetBool("messaging-system.rsexperimentloader.enabled", false);
          tiefoxSetBool("browser.preferences.experimental.hidden", true);
          // Release built-in add-ons held back until consent.
          // Tieblock fetches filter lists, so an all-off consent must
          // NOT release it (that started filter fetches the consent
          // text said would not happen); it stays held until updates
          // or security-lists consent, a manual enable in
          // about:addons, or a later consent change + restart
          // (TieFoxInit re-checks the hold at every startup). Cookie
          // Switcher does no background communication. A release
          // failure fails the whole consent save (rolled back below)
          // instead of being swallowed as success.
          const { AddonManager } = ChromeUtils.importESModule(
            "resource://gre/modules/AddonManager.sys.mjs"
          );
          for (let { id, needsCommConsent } of [
            {
              id: "tieblock-origin@seasea1010.github.io",
              needsCommConsent: true,
            },
            {
              id: "cookie-switcher@seasea1010.github.io",
              needsCommConsent: false,
            },
          ]) {
            let heldPref = "tiefox.builtin.consentHeld." + id;
            if (needsCommConsent && !updates && !securityLists) {
              // Consent revoked (or never given): re-hold even if a
              // previous consent released it, so filter-list
              // fetches stop. A later manual enable in
              // about:addons remains the user's explicit escape.
              let addon = await AddonManager.getAddonByID(id);
              if (addon && !addon.userDisabled) {
                await addon.disable({ allowSystemAddons: true });
                Services.prefs.setBoolPref(heldPref, true);
                // On rollback the restored consent + held pref make
                // TieFoxInit release it again at next startup.
              }
              continue;
            }
            if (!Services.prefs.getBoolPref(heldPref, false)) {
              continue;
            }
            let addon = await AddonManager.getAddonByID(id);
            if (!addon) {
              throw new Error(`built-in add-on not found: ${id}`);
            }
            await addon.enable({ allowSystemAddons: true });
            releasedBuiltins.push(id);
            Services.prefs.clearUserPref(heldPref);
          }
          // Extension / system add-on update checks.
          tiefoxSetBool("extensions.update.enabled", updates);
          tiefoxSetBool("extensions.systemAddon.update.enabled", updates);
          tiefoxSetBool("extensions.getAddons.cache.enabled", updates);
          // Widevine / OpenH264 (GMP) は拡張機能更新とは別の同意。
          tiefoxSetBool("media.gmp-provider.enabled", widevine);
          tiefoxSetBool("media.gmp-manager.updateEnabled", widevine);
          tiefoxSetBool("media.eme.enabled", widevine);
          tiefoxSetBool("app.update.langpack.enabled", updates);
          // Search suggestions send typed text to the search engine.
          tiefoxSetBool("browser.search.suggest.enabled", searchSuggest);
          tiefoxSetBool("browser.urlbar.suggest.searches", searchSuggest);
        // Suggestions stay off in private/Tor windows regardless of
        // this consent; say so in the welcome summary instead of
        // implying the toggle covers every window.
        tiefoxSetBool("browser.search.suggest.enabled.private", false);
          // Crash reports: manual sending only, never automatic.
          tiefoxSetBool(
            "browser.tabs.crashReporting.sendReport",
            crashReports
          );
          tiefoxSetBool(
            "browser.crashReports.unsubmittedCheck.enabled",
            crashReports
          );
          tiefoxSetBool(
            "browser.crashReports.unsubmittedCheck.autoSubmit2",
            false
          );
          Services.prefs.setIntPref("tiefox.consent.version", 1);
        } catch (e) {
          // Atomicity: no recorded consent version, no partial
          // application, no silently released built-in.
          tiefoxRestorePrefs(snapshot);
          try {
            const { AddonManager } = ChromeUtils.importESModule(
              "resource://gre/modules/AddonManager.sys.mjs"
            );
            for (let id of releasedBuiltins) {
              let addon = await AddonManager.getAddonByID(id);
              if (addon) {
                await addon.disable({ allowSystemAddons: true });
              }
              Services.prefs.setBoolPref(
                "tiefox.builtin.consentHeld." + id,
                true
              );
            }
          } catch (rollbackError) {
            lazy.log.debug(
              `TieFox builtin rollback failed: ${rollbackError}`
            );
          }
          throw e;
        }
        // Consent fully applied and recorded; only now may the
        // Remote Settings poll/clear run. Doing it inside the try
        // above started network fetches that a later failure then
        // "rolled back" on paper only.
        // Apply the Remote Settings choice now, not at the next poll
        // (up to a day later) or restart. Turning consent off also
        // drops the already-fetched search configuration so Mozilla
        // partner codes do not keep being used after withdrawal;
        // the bundled dump takes over on the next search-service
        // load (engines already loaded keep running until restart).
        try {
          const { RemoteSettings } = ChromeUtils.importESModule(
            "resource://services-settings/remote-settings.sys.mjs"
          );
          if (securityLists) {
            RemoteSettings.pollChanges({
              trigger: "tiefox-consent",
            }).catch(e =>
              lazy.log.debug(`TieFox Remote Settings poll failed: ${e}`)
            );
          } else {
            for (let key of [
              "search-config-v2",
              "search-config-overrides-v2",
            ]) {
              RemoteSettings(key)
                .db.clear()
                .catch(e =>
                  lazy.log.debug(
                    `TieFox search config clear failed (${key}): ${e}`
                  )
                );
            }
          }
        } catch (e) {
          lazy.log.debug(`TieFox Remote Settings consent apply failed: ${e}`);
        }
        return { ok: true };
      }
      case "search": {
        if (!tiefoxConsentSaved()) {
          return { ok: false, error: "consent-required" };
        }
        const name = String(data.engine || "");
        if (!TIEFOX_WELCOME_ENGINES.has(name)) {
          return { ok: false, error: "unknown-engine" };
        }
        await lazy.SearchService.init();
        let engine = lazy.SearchService.getEngineByName(name);
        if (engine && !tiefoxEngineHostMatches(engine, name)) {
          // Same name, different destination: do not trust it. For
          // engines we can define ourselves, add a clearly named
          // TieFox copy; for Google/DuckDuckGo there is no safe
          // fallback definition, so fail visibly instead.
          engine = null;
          if (TIEFOX_CUSTOM_ENGINES[name]) {
            let def = {
              ...TIEFOX_CUSTOM_ENGINES[name],
              name: name + " (TieFox)",
            };
            delete def.alias;
            engine =
              lazy.SearchService.getEngineByName(def.name) &&
              tiefoxEngineHostMatches(
                lazy.SearchService.getEngineByName(def.name),
                name
              )
                ? lazy.SearchService.getEngineByName(def.name)
                : await lazy.SearchService.addUserEngine(def);
          }
        }
        if (!engine && TIEFOX_CUSTOM_ENGINES[name]) {
          try {
            engine = await lazy.SearchService.addUserEngine(
              TIEFOX_CUSTOM_ENGINES[name]
            );
          } catch {
            // Alias already taken by another engine: retry without it
            // rather than failing the whole welcome choice.
            let def = { ...TIEFOX_CUSTOM_ENGINES[name] };
            delete def.alias;
            engine = await lazy.SearchService.addUserEngine(def);
          }
        }
        if (!engine) {
          return { ok: false, error: "engine-host-mismatch" };
        }
        let previousDefault = null;
        let previousPrivate = null;
        try {
          previousDefault = await lazy.SearchService.getDefault();
          previousPrivate = await lazy.SearchService.getDefaultPrivate?.();
        } catch {}
        try {
          await lazy.SearchService.setDefault(
            engine,
            lazy.SearchService.CHANGE_REASON.USER
          );
          // The choice must cover private windows too: with a separate
        // private default enabled, setDefault alone left private
        // searches on the app default (Google-leaning) while the
        // summary claimed the chosen engine. Tor windows swap the
        // private default only while open and restore this value.
        Services.prefs.setBoolPref(
          "browser.search.separatePrivateDefault",
          true
        );
        Services.prefs.setBoolPref(
          "browser.search.separatePrivateDefault.ui.enabled",
          true
        );
          await lazy.SearchService.setDefaultPrivate(
            engine,
            lazy.SearchService.CHANGE_REASON.USER
          );
          if (
            lazy.SearchService.defaultEngine?.name !== engine.name ||
            lazy.SearchService.defaultPrivateEngine?.name !== engine.name
          ) {
            throw new Error("search default did not take effect");
          }
        } catch (e) {
          // Half-applied search choice (normal changed, private not,
          // or vice versa) must not survive a reported failure.
          try {
            if (previousDefault) {
              await lazy.SearchService.setDefault(
                previousDefault,
                lazy.SearchService.CHANGE_REASON.USER
              );
            }
            if (previousPrivate) {
              await lazy.SearchService.setDefaultPrivate(
                previousPrivate,
                lazy.SearchService.CHANGE_REASON.USER
              );
            }
          } catch {}
          throw e;
        }
        // Remember the welcome choice so TieFoxInit can repair
        // profiles created before the private default was applied,
        // and so a later intentional private-default change in
        // settings is distinguishable from that old bug.
        Services.prefs.setStringPref("tiefox.search.welcomeEngine", name);
        Services.prefs.setBoolPref(
          "tiefox.search.privateDefaultRepaired.v1",
          true
        );
        return { ok: true, engine: engine.name, privateEngine: engine.name };
      }
      case "sync": {
        if (!tiefoxConsentSaved()) {
          return { ok: false, error: "consent-required" };
        }
        // Phase 1: Firefox Sync only, off unless chosen here.
        // Google Sync is a future, switchable alternative and is
        // shown disabled in the welcome page; anything that is not
        // an explicit "firefox" choice records "none".
        const choice = data.choice === "firefox" ? "firefox" : "none";
        if (choice === "firefox") {
          // Pre-consent shutdown forced this off; the explicit
          // choice turns Sync back on. The sign-in screen itself is
          // queued until after finish so it does not open behind
          // the modal gate.
          tiefoxSetBool("identity.fxaccounts.enabled", true);
          Services.prefs.setStringPref("tiefox.sync.choice", choice);
          tiefoxPendingActions.sync = true;
        } else {
          // "使わない" must actually stop Sync, including a migrated
          // signed-in profile, not just record the choice. Disabling
          // FxA alone leaves the account data in the profile, ready
          // to resurrect when re-enabled, so sign out locally first
          // (local-only: choosing "none" must not itself cause
          // server communication). On failure the step fails and
          // the summary cannot claim Sync is off while it is on.
          const { getFxAccountsSingleton } = ChromeUtils.importESModule(
            "resource://gre/modules/FxAccounts.sys.mjs"
          );
          let fxAccounts = getFxAccountsSingleton();
          if (await fxAccounts.getSignedInUser()) {
            await fxAccounts.signOut(true /* localOnly */);
            if (await fxAccounts.getSignedInUser()) {
              throw new Error("Sync sign-out did not take effect");
            }
          }
          Services.prefs.clearUserPref("services.sync.username");
          // Residual services.sync.* user prefs (device name,
          // engine choices, last-sync state) must not resurrect
          // the account if Sync is re-enabled later.
          for (let pref of Services.prefs.getChildList("services.sync.")) {
            try {
              Services.prefs.clearUserPref(pref);
            } catch {}
          }
          tiefoxSetBool("identity.fxaccounts.enabled", false);
          Services.prefs.setStringPref("tiefox.sync.choice", choice);
          tiefoxPendingActions.sync = false;
        }
        return { ok: true, deferred: choice === "firefox" };
      }
      case "import": {
        if (!tiefoxConsentSaved()) {
          return { ok: false, error: "consent-required" };
        }
        tiefoxPendingActions.import = true;
        return { ok: true, deferred: true };
      }
      case "defaultBrowser": {
        if (!tiefoxConsentSaved()) {
          return { ok: false, error: "consent-required" };
        }
        // Queued until after finish: the OS default-apps screen must
        // not open behind the modal gate.
        tiefoxPendingActions.defaultBrowser = true;
        return {
          ok: true,
          deferred: true,
          isDefaultBrowser: AboutWelcomeParent.isDefaultBrowser(),
        };
      }
      case "finish": {
        if (!tiefoxConsentSaved()) {
          return { ok: false, error: "consent-required" };
        }
        tiefoxSetBool("tiefox.welcome.completed", true);
        tiefoxSetBool(DID_SEE_ABOUT_WELCOME_PREF, true);
        if (tiefoxIsWelcomeWindow(browser)) {
          // ページ側も window.close() するが、閉じ損ねた場合の保険。
          // 応答を返してから閉じるため少し遅らせる。
          let win = tiefoxOpenerWindow(browser);
          lazy.setTimeout(() => {
            try {
              if (!win.closed) {
                win.close();
              }
            } catch {}
          }, 300);
        }
        // Queued Sync/import/default-browser screens open only after
        // the modal gate has closed.
        lazy.setTimeout(() => {
          tiefoxRunPendingActions(browser).catch(e =>
            lazy.log.debug(`TieFox pending welcome actions failed: ${e}`)
          );
        }, 600);
        return { ok: true };
      }
      default:
        return { ok: false, error: "unknown-action" };
    }
  } catch (e) {
    lazy.log.debug(`TieFox welcome action failed: ${e}`);
    return { ok: false, error: String(e?.message || e) };
  }
}

class AboutWelcomeObserver {
  constructor() {
    Services.obs.addObserver(this, "quit-application");

    this.win = Services.focus.activeWindow;
    if (!this.win) {
      return;
    }

    this.terminateReason = AWTerminate.ADDRESS_BAR_NAVIGATED;

    this.onWindowClose = () => {
      this.terminateReason = AWTerminate.WINDOW_CLOSED;
    };

    this.onTabClose = () => {
      this.terminateReason = AWTerminate.TAB_CLOSED;
    };

    this.win.addEventListener("TabClose", this.onTabClose, { once: true });
    this.win.addEventListener("unload", this.onWindowClose, { once: true });
  }

  observe(aSubject, aTopic) {
    switch (aTopic) {
      case "quit-application":
        this.terminateReason = AWTerminate.APP_SHUT_DOWN;
        break;
    }
  }

  // Added for testing
  get AWTerminate() {
    return AWTerminate;
  }

  stop() {
    lazy.log.debug(`Terminate reason is ${this.terminateReason}`);
    // Clear the entrypoint pref
    Services.prefs.clearUserPref("browser.aboutwelcome.entrypoint");
    Services.obs.removeObserver(this, "quit-application");
    if (!this.win) {
      return;
    }
    this.win.removeEventListener("TabClose", this.onTabClose);
    this.win.removeEventListener("unload", this.onWindowClose);
    this.win = null;
  }
}

export class AboutWelcomeParent extends JSWindowActorParent {
  constructor() {
    super();
    this.startAboutWelcomeObserver();
  }

  startAboutWelcomeObserver() {
    this.AboutWelcomeObserver = new AboutWelcomeObserver();
  }

  // Static methods that calls into ShellService to check
  // if Firefox is pinned or already default
  static async doesAppNeedPin() {
    return (
      (await lazy.ShellService.doesAppNeedPin()) ||
      (await lazy.ShellService.doesAppNeedStartMenuPin())
    );
  }

  static isDefaultBrowser() {
    return lazy.ShellService.isDefaultBrowser();
  }

  didDestroy() {
    if (this.AboutWelcomeObserver) {
      this.AboutWelcomeObserver.stop();
    }
    this.RegionHomeObserver?.stop();

    if (
      !Services.prefs.getBoolPref(
        "datareporting.policy.dataSubmissionEnabled",
        false
      )
    ) {
      return;
    }
    lazy.Telemetry.sendTelemetry({
      event: "SESSION_END",
      event_context: {
        reason: this.AboutWelcomeObserver.terminateReason,
        page: "about:welcome",
      },
      message_id: this.AWMessageId,
    });
  }

  /**
   * Handle messages from AboutWelcomeChild.sys.mjs
   *
   * @param {string} type
   * @param {any=} data
   * @param {Browser} the xul:browser rendering the page
   */
  async onContentMessage(type, data, browser) {
    lazy.log.debug(`Received content event: ${type}`);
    switch (type) {
      case "AWPage:SET_WELCOME_MESSAGE_SEEN":
        this.AWMessageId = data;
        try {
          Services.prefs.setBoolPref(DID_SEE_ABOUT_WELCOME_PREF, true);
        } catch (e) {
          lazy.log.debug(`Fails to set ${DID_SEE_ABOUT_WELCOME_PREF}.`);
        }
        break;
      case "AWPage:TIEFOX_ACTION":
        return handleTieFoxAction(data, browser);
      case "AWPage:SPECIAL_ACTION":
        return lazy.SpecialMessageActions.handleAction(data, browser);
      case "AWPage:FXA_METRICS_FLOW_URI":
        return lazy.FxAccounts.config.promiseMetricsFlowURI("aboutwelcome");
      case "AWPage:TELEMETRY_EVENT":
        lazy.Telemetry.sendTelemetry(data);
        break;
      case "AWPage:GET_ATTRIBUTION_DATA": {
        let attributionData =
          await lazy.AboutWelcomeDefaults.getAttributionContent();
        return attributionData;
      }
      case "AWPage:ENSURE_ADDON_INSTALLED":
        return new Promise(resolve => {
          let listener = {
            onInstallEnded(install, addon) {
              if (addon.id === data) {
                lazy.AddonManager.removeInstallListener(listener);
                resolve("complete");
              }
            },
            onInstallCancelled() {
              lazy.AddonManager.removeInstallListener(listener);
              resolve("install cancelled");
            },
            onDownloadCancelled() {
              lazy.AddonManager.removeInstallListener(listener);
              resolve("install cancelled");
            },
            onInstallFailed() {
              lazy.AddonManager.removeInstallListener(listener);
              resolve("install failed");
            },
          };
          lazy.AddonManager.addInstallListener(listener);
        });
      case "AWPage:GET_INSTALLED_ADDONS":
        return lazy.AddonManager.getActiveAddons().then(response =>
          response.addons.map(addon => addon.id)
        );
      case "AWPage:GET_ADDON_DETAILS": {
        let addonDetails =
          await lazy.AboutWelcomeDefaults.getAddonFromRepository(data);

        return {
          addonId: addonDetails.id,
          label: addonDetails.name,
          icon: addonDetails.iconURL,
          type: addonDetails.type,
          screenshots: addonDetails.screenshots,
          url: addonDetails.url,
        };
      }
      case "AWPage:SELECT_THEME":
        await lazy.BuiltInThemes.ensureBuiltInThemes();
        return lazy.AddonManager.getAddonByID(LIGHT_WEIGHT_THEMES[data]).then(
          addon => addon.enable()
        );
      case "AWPage:GET_SELECTED_THEME": {
        let themes = await lazy.AddonManager.getAddonsByTypes(["theme"]);
        let activeTheme = themes.find(addon => addon.isActive);
        // Store the current theme ID so user can restore their previous theme.
        if (activeTheme?.id) {
          LIGHT_WEIGHT_THEMES.AUTOMATIC = activeTheme.id;
        }
        // convert this to the short form name that the front end code
        // expects
        let themeShortName = Object.keys(LIGHT_WEIGHT_THEMES).find(
          key => LIGHT_WEIGHT_THEMES[key] === activeTheme?.id
        );
        return themeShortName?.toLowerCase();
      }
      case "AWPage:DOES_APP_NEED_PIN":
        return AboutWelcomeParent.doesAppNeedPin();
      case "AWPage:NEED_DEFAULT":
        // Only need to set default if we're supposed to check and not default.
        return (
          Services.prefs.getBoolPref("browser.shell.checkDefaultBrowser") &&
          !AboutWelcomeParent.isDefaultBrowser()
        );
      case "AWPage:WAIT_FOR_MIGRATION_CLOSE":
        // Support multiples types of migration: 1) content modal 2) old
        // migration modal 3) standalone content modal
        return new Promise(resolve => {
          const topics = [
            "MigrationWizard:Closed",
            "MigrationWizard:Destroyed",
          ];
          const observer = () => {
            topics.forEach(t => Services.obs.removeObserver(observer, t));
            resolve();
          };
          topics.forEach(t => Services.obs.addObserver(observer, t));
        });
      case "AWPage:GET_APP_AND_SYSTEM_LOCALE_INFO":
        return lazy.LangPackMatcher.getAppAndSystemLocaleInfo();
      case "AWPage:EVALUATE_SCREEN_TARGETING":
        return lazy.ASRouterScreenUtils.evaluateTargetingAndRemoveScreens(data);
      case "AWPage:ADD_SCREEN_IMPRESSION":
        return lazy.ASRouterScreenUtils.addScreenImpression(data);
      case "AWPage:IMPRESSION_ACTION":
        return lazy.ASRouterScreenUtils.handleImpressionAction(data, browser);
      case "AWPage:EVALUATE_ATTRIBUTE_TARGETING":
        return lazy.ASRouterScreenUtils.evaluateScreenTargeting(data);
      case "AWPage:NEGOTIATE_LANGPACK":
        return lazy.LangPackMatcher.negotiateLangPackForLanguageMismatch(data);
      case "AWPage:ENSURE_LANG_PACK_INSTALLED":
        return lazy.LangPackMatcher.ensureLangPackInstalled(data);
      case "AWPage:SET_REQUESTED_LOCALES":
        return lazy.LangPackMatcher.setRequestedAppLocales(data);
      case "AWPage:SEND_TO_DEVICE_EMAILS_SUPPORTED": {
        return lazy.BrowserUtils.sendToDeviceEmailsSupported();
      }
      case "AWPage:GET_UNHANDLED_CAMPAIGN_ACTION": {
        if (
          !Services.prefs.getBoolPref(DID_HANDLE_CAMAPAIGN_ACTION_PREF, false)
        ) {
          return lazy.ASRouterScreenUtils.getUnhandledCampaignAction();
        }
        break;
      }
      case "AWPage:HANDLE_CAMPAIGN_ACTION": {
        if (
          !Services.prefs.getBoolPref(DID_HANDLE_CAMAPAIGN_ACTION_PREF, false)
        ) {
          if (
            SET_DEFAULT_CAMPAIGN_ACTIONS.includes(data) &&
            !Services.prefs.getBoolPref(CHECK_DEFAULT_BROWSER_PREF, true)
          ) {
            break;
          }
          lazy.SpecialMessageActions.handleAction({ type: data }, browser);
          try {
            Services.prefs.setBoolPref(DID_HANDLE_CAMAPAIGN_ACTION_PREF, true);
          } catch (e) {
            lazy.log.debug(`Fails to set ${DID_HANDLE_CAMAPAIGN_ACTION_PREF}.`);
          }
          return true;
        }
        break;
      }
      case "AWPage:BACKUP_FIND_WELL_KNOWN": {
        // Ask the BackupService to probe default locations.
        let bs;
        try {
          bs = lazy.BackupService.get();
        } catch {
          bs = lazy.BackupService.init();
        }
        return bs.findBackupsInWellKnownLocations(data);
      }
      case "AWPage:WAIT_FOR_NIMBUS": {
        return waitForNimbusForAboutWelcome();
      }
      case "AWPage:GET_ABOUTWELCOME_FEATURE_CONFIG": {
        return {
          experimentMetadata:
            lazy.NimbusFeatures.aboutwelcome.getEnrollmentMetadata(
              lazy.EnrollmentType.EXPERIMENT
            ) ?? {},
          featureConfig: lazy.NimbusFeatures.aboutwelcome.getAllVariables(),
        };
      }
      default:
        lazy.log.debug(`Unexpected event ${type} was not handled.`);
    }

    return undefined;
  }

  /**
   * @param {{name: string, data?: any}} message
   * @override
   */
  receiveMessage(message) {
    const { name, data } = message;
    let browser;

    if (this.manager.rootFrameLoader) {
      browser = this.manager.rootFrameLoader.ownerElement;
      return this.onContentMessage(name, data, browser);
    }

    lazy.log.warn(`Not handling ${name} because the browser doesn't exist.`);
    return null;
  }
}

export function resetNimbusReadyPromiseForTesting() {
  nimbusReadyPromise = null;
}
