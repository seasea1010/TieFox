/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// TieFox startup wiring for site access restriction, userChrome.css
// official support and light Easter eggs.
// Registered in BrowserComponents.manifest:
//   browser-before-ui-startup -> TieFoxInit.init (first in category,
//     so the Tor proxy filter / site restriction / pre-consent
//     communication shutdown are in place before SessionStore and
//     the other before-ui consumers run)
//   browser-window-domcontentloaded -> TieFoxInit.initWindow
//     (before onLoad: session restore is triggered from onLoad via
//     "browser-window-before-show" and the initial URI is loaded in
//     delayed startup, so the modal consent gate shown here blocks
//     both restored-tab and initial-URI loading until consent)
//
// BUGCHECK15 (routes 1/4/14) hardening:
//  - No static imports of TieFox modules: one broken module must not
//    take down every other startup feature (single point of failure).
//  - Initialization failures are recorded, shown to the user with a
//    retry prompt, and only the failed steps are re-run. Nothing
//    fails open silently anymore; the "initialized" flag no longer
//    runs ahead of the work it claims to have done.
//  - The consent gate has no pref kill switches and no private-window
//    or restored-welcome-tab exemption. Closing it without completing
//    (the x button, or "decide later") quits the application instead
//    of allowing consent-less browsing in that session.
//  - Before consent completes, background-communication prefs are
//    forced off at every startup, so a migrated profile's user prefs
//    (updates / Remote Settings / suggestions / signed-in Sync)
//    cannot communicate before the choice. The consent step re-asks
//    and applies the user's actual choices afterwards.

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  TieFoxSiteRestriction: "resource:///modules/TieFoxSiteRestriction.sys.mjs",
  TieFoxUserChrome: "resource:///modules/TieFoxUserChrome.sys.mjs",
  TieFoxEasterEggs: "resource:///modules/TieFoxEasterEggs.sys.mjs",
  TieFoxTor: "resource:///modules/TieFoxTor.sys.mjs",
  TieFoxPhase4: "resource:///modules/TieFoxPhase4.sys.mjs",
  TieFoxMaterialTheme: "resource:///modules/TieFoxMaterialTheme.sys.mjs",
  BrowserWindowTracker: "resource:///modules/BrowserWindowTracker.sys.mjs",
  TieShieldsPanel:
    "moz-src:///browser/components/tieshields/TieShieldsPanel.sys.mjs",
  TieShieldsStore:
    "moz-src:///browser/components/tieshields/TieShieldsStore.sys.mjs",
  TieShieldsPhase2:
    "moz-src:///browser/components/tieshields/TieShieldsPhase2.sys.mjs",
  TieFoxSpecialExtensions:
    "resource://gre/modules/addons/TieFoxSpecialExtensions.sys.mjs",
  AddonManager: "resource://gre/modules/AddonManager.sys.mjs",
  CustomizableUI:
    "moz-src:///browser/components/customizableui/CustomizableUI.sys.mjs",
  // lazy.SearchService no longer exists; the search service is this
  // module singleton (same import AboutWelcomeParent uses).
  SearchService: "moz-src:///toolkit/components/search/SearchService.sys.mjs",
});

// ---------------------------------------------------------------------
// Initialization step tracking: visible failures + retry
// ---------------------------------------------------------------------

const doneSteps = new Set();
const pendingSteps = new Set();
const failedSteps = new Map(); // id -> { label, error }
// Ids already shown in a failure prompt. A prompt the user declined
// must not silence failures that happen afterwards, so this is a
// per-id set, not a one-shot boolean.
const shownFailureIds = new Set();

function recordFailure(id, label, error) {
  failedSteps.set(id, { label, error });
  console.error(`TieFox init step failed: ${id}`, error);
  // Async steps can fail after the first window is up; surface those
  // too instead of leaving them in the console only.
  try {
    let win = lazy.BrowserWindowTracker.getTopWindow();
    if (win && !win.closed && win.document?.readyState === "complete") {
      maybeShowFailurePrompt(win);
    }
  } catch {}
}

function runStep(id, label, fn) {
  if (doneSteps.has(id) || pendingSteps.has(id)) {
    // Already done, or an async run is still in flight (init() can
    // be reached twice: the explicit BrowserGlue call and the
    // category dispatch). Never run the same step concurrently.
    return true;
  }
  try {
    let result = fn();
    if (result && typeof result.then === "function") {
      // Async step: only mark done when it actually succeeds.
      pendingSteps.add(id);
      result.then(
        () => {
          pendingSteps.delete(id);
          doneSteps.add(id);
          failedSteps.delete(id);
        },
        e => {
          pendingSteps.delete(id);
          recordFailure(id, label, e);
        }
      );
      return true;
    }
    doneSteps.add(id);
    failedSteps.delete(id);
    return true;
  } catch (e) {
    recordFailure(id, label, e);
    return false;
  }
}

function maybeShowFailurePrompt(win) {
  if (!failedSteps.size || !win || win.closed) {
    return;
  }
  if ([...failedSteps.keys()].every(id => shownFailureIds.has(id))) {
    return;
  }
  for (let id of failedSteps.keys()) {
    shownFailureIds.add(id);
  }
  try {
    let lines = [...failedSteps.values()].map(
      f => `・${f.label}: ${f.error?.message || f.error}`
    );
    let retry = Services.prompt.confirm(
      win,
      "TieFoxの初期化に失敗しました",
      "次の機能を初期化できませんでした。このままでは、その機能は" +
        "働いていません（安全側に倒れているとは限りません）。\n\n" +
        lines.join("\n") +
        "\n\n「OK」で失敗した項目だけ再試行します。" +
        "直らない場合はTieFoxを再起動してください。"
    );
    if (retry) {
      for (let id of [...shownFailureIds]) {
        if (failedSteps.has(id)) {
          shownFailureIds.delete(id);
        }
      }
      retryFailedSteps();
      if (failedSteps.size) {
        maybeShowFailurePrompt(win);
      } else {
        Services.prompt.alert(
          win,
          "TieFoxの初期化",
          "再試行で初期化できました。"
        );
      }
    }
  } catch (e) {
    console.error("TieFox init failure prompt failed", e);
  }
}

function retryFailedSteps() {
  for (let id of [...failedSteps.keys()]) {
    let step = INIT_STEPS.find(s => s.id === id);
    if (step) {
      failedSteps.delete(id);
      runStep(step.id, step.label, step.run);
    }
  }
}

// ---------------------------------------------------------------------
// Pre-consent communication shutdown
// ---------------------------------------------------------------------

function welcomeCompleted() {
  return Services.prefs.getBoolPref("tiefox.welcome.completed", false);
}

// Forced off at every startup until the welcome consent completes.
// Branding prefs are only defaults; a migrated profile's user values
// would otherwise win and communicate before consent. This destroys
// migrated values for these prefs on purpose: the consent step
// re-asks and writes the user's choices back.
const PRE_CONSENT_BOOL_OFF = [
  "toolkit.telemetry.enabled",
  "toolkit.telemetry.unified",
  "toolkit.telemetry.archive.enabled",
  "toolkit.telemetry.dap_enabled",
  "datareporting.usage.uploadEnabled",
  "browser.topsites.contile.enabled",
  "browser.newtabpage.activity-stream.unifiedAds.tiles.enabled",
  "browser.newtabpage.activity-stream.unifiedAds.spocs.enabled",
  "browser.newtabpage.activity-stream.showSponsored",
  "browser.newtabpage.activity-stream.asrouter.userprefs.cfr.addons",
  "browser.newtabpage.activity-stream.asrouter.userprefs.cfr.features",
  "datareporting.policy.dataSubmissionEnabled",
  "datareporting.healthreport.uploadEnabled",
  "app.normandy.enabled",
  "app.shield.optoutstudies.enabled",
  "nimbus.experiments.enabled",
  "nimbus.rollouts.enabled",
  "messaging-system.rsexperimentloader.enabled",
  "browser.safebrowsing.malware.enabled",
  "browser.safebrowsing.phishing.enabled",
  "browser.safebrowsing.downloads.remote.enabled",
  "extensions.update.enabled",
  "extensions.systemAddon.update.enabled",
  "extensions.getAddons.cache.enabled",
  "app.update.enabled",
  "app.update.auto",
  "app.update.service.enabled",
  "app.update.langpack.enabled",
  "app.update.checkInstallTime",
  "browser.search.update",
  "browser.region.update.enabled",
  "browser.search.suggest.enabled",
  "browser.search.suggest.enabled.private",
  "browser.urlbar.suggest.searches",
  "browser.discovery.enabled",
  "network.captive-portal-service.enabled",
  "network.connectivity-service.enabled",
  "dom.push.connection.enabled",
  "media.gmp-provider.enabled",
  "media.gmp-manager.updateEnabled",
  "media.eme.enabled",
  "browser.tabs.crashReporting.sendReport",
  "browser.crashReports.unsubmittedCheck.enabled",
  "browser.crashReports.unsubmittedCheck.autoSubmit2",
  // A signed-in migrated profile must not Sync before the user
  // chooses Sync in the welcome. The sync step turns this back on
  // only for an explicit Firefox Sync choice.
  "identity.fxaccounts.enabled",
];

function enforcePreConsentShutdown() {
  if (welcomeCompleted()) {
    return;
  }
  for (let pref of PRE_CONSENT_BOOL_OFF) {
    Services.prefs.setBoolPref(pref, false);
  }
  Services.prefs.setStringPref(
    "services.settings.server",
    "data:,#remote-settings-dummy/v1"
  );
  Services.prefs.setIntPref("services.settings.poll_interval", 31536000);
  Services.prefs.setIntPref("security.OCSP.enabled", 0);
}

// Built-in add-ons held until consent. Tieblock fetches filter lists,
// so it stays held unless the user consented to updates or security
// lists; releasing it unconditionally on an all-off consent started
// filter fetches the consent text said would not happen. Cookie
// Switcher does no background communication and is released once the
// welcome completes. Re-checked at every startup (not one-shot), so
// enabling updates later in settings + restart also releases it, and
// a pre-consent profile re-holds Tieblock even if a previous run's
// hold was lost. Manually enabling a held add-on in about:addons
// clears its hold (see the addon listener below).
const BUILTIN_HOLDS = [
  { id: "tieblock-origin@seasea1010.github.io", needsCommConsent: true },
  { id: "cookie-switcher@seasea1010.github.io", needsCommConsent: false },
];

async function waitForBuiltinAddon(id) {
  // Built-in registration (XPIProvider.installTieFoxBuiltinAddons)
  // is async: it fetches and validates the packed manifest before
  // registering. At before-ui-startup the add-on may simply not be
  // registered yet, and treating "not there yet" as "nothing to
  // hold/release" lost the race in both directions (Tieblock left
  // enabled before consent, or left held after it). Wait briefly;
  // a genuinely missing add-on is a visible failure, not silence.
  for (let attempt = 0; attempt < 40; attempt++) {
    let addon = await lazy.AddonManager.getAddonByID(id);
    if (addon) {
      return addon;
    }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  return null;
}

async function syncBuiltinHolds() {
  let completed = welcomeCompleted();
  let commConsent =
    Services.prefs.getBoolPref("tiefox.consent.updates", false) ||
    Services.prefs.getBoolPref("tiefox.consent.securityLists", false);
  for (let { id, needsCommConsent } of BUILTIN_HOLDS) {
    let heldPref = "tiefox.builtin.consentHeld." + id;
    let held = Services.prefs.getBoolPref(heldPref, false);
    let shouldHold = !completed || (needsCommConsent && !commConsent);
    if (shouldHold) {
      if (!completed || held) {
        let addon = await waitForBuiltinAddon(id);
        if (!addon) {
          throw new Error(`built-in add-on not found: ${id}`);
        }
        if (!addon.userDisabled) {
          // AddonWrapper.userDisabled is getter-only. Only claim
          // the hold when we are the ones disabling it: an add-on
          // the user had already disabled themselves must not be
          // re-enabled by the consent release later.
          await addon.disable({ allowSystemAddons: true });
          Services.prefs.setBoolPref(heldPref, true);
        }
      }
    } else if (held) {
      let addon = await waitForBuiltinAddon(id);
      if (!addon) {
        throw new Error(`built-in add-on not found: ${id}`);
      }
      await addon.enable({ allowSystemAddons: true });
      Services.prefs.clearUserPref(heldPref);
    }
  }
}

// ---------------------------------------------------------------------
// Shield-button placement migration (one-time)
// ---------------------------------------------------------------------

// Tieblock Origin and uBlock Origin both declare
// browser_action.default_area: "navbar" in their manifests, so their
// shield buttons were pinned to the toolbar by default, next to the
// address bar. The TieShields button (a urlbar page action, before
// the bookmark star, like Brave's Shields icon) is the shield that
// belongs there; the extension shields next to it were mistaken for
// it, and on about:home -- where page actions used to be hidden --
// the Tieblock button was the only shield on screen, so clicking it
// opened the Tieblock popup instead of the TieShields panel.
//
// The build workflows now strip default_area from the bundled
// manifests, so fresh profiles get these buttons in the extensions
// panel. Existing profiles already have the navbar placement saved,
// so unpin them once here. This is a migration, not a policy: the
// pref is set when it runs, and a user who pins Tieblock back to
// the toolbar afterwards keeps it there.
// v2: v1 could mark itself done at DOMContentLoaded, before
// CustomizableUI had restored the saved placements, and then
// never run again while the shield stayed pinned. v2 only marks
// itself done on the load-complete attempt, and also unpins from
// the tab strip (the other always-visible toolbar area). A user
// who re-pinned after v1 is unpinned once more by v2; after v2,
// re-pinning sticks.
const SHIELD_WIDGET_UNPIN_PREF = "tiefox.builtin.shieldWidgetsUnpinned.v2";
const SHIELD_BUILTIN_ADDON_IDS = [
  "tieblock-origin@seasea1010.github.io",
  "uBlock0@raymondhill.net",
];

function unpinBuiltinShieldWidgets(finalAttempt = false) {
  if (Services.prefs.getBoolPref(SHIELD_WIDGET_UNPIN_PREF, false)) {
    return;
  }
  try {
    // Throws until the toolbar areas have been registered; leave
    // the pref unset so the next window (or the load retry in
    // initWindow) tries again.
    lazy.CustomizableUI.getWidgetIdsInArea(lazy.CustomizableUI.AREA_NAVBAR);
  } catch {
    return;
  }
  let visibleAreas = new Set([
    lazy.CustomizableUI.AREA_NAVBAR,
    lazy.CustomizableUI.AREA_TABSTRIP,
  ]);
  for (let addonId of SHIELD_BUILTIN_ADDON_IDS) {
    // Same transform as ExtensionCommon.makeWidgetId, plus the
    // "-browser-action" suffix from ext-browserAction.js.
    let widgetId =
      addonId.toLowerCase().replace(/[^a-z0-9_-]/g, "_") +
      "-browser-action";
    let placement = null;
    try {
      placement = lazy.CustomizableUI.getPlacementOfWidget(widgetId);
    } catch {}
    if (placement && visibleAreas.has(placement.area)) {
      // Removing the placement is enough: the widget is in
      // CustomizableUI's seen set, so on (re)creation it lands in
      // the extensions panel instead of returning to its default
      // area. It stays reachable there and can be re-pinned.
      lazy.CustomizableUI.removeWidgetFromArea(widgetId);
    }
  }
  // Only the load-complete attempt may declare the migration
  // done: at DOMContentLoaded the saved placements may not be
  // restored yet, so "not in the navbar" proves nothing.
  if (finalAttempt) {
    Services.prefs.setBoolPref(SHIELD_WIDGET_UNPIN_PREF, true);
  }
}

// ---------------------------------------------------------------------
// Welcome consent gate (modal, no bypass)
// ---------------------------------------------------------------------

let welcomeGateShown = false;

function quitWithoutConsent() {
  // Closing the gate without completing it (x button or "decide
  // later") must not leave a consent-less browsing session behind.
  // Quitting is the deferral: the welcome returns next launch and
  // background communication stays off until then.
  try {
    // eForceQuit, not eAttemptQuit: an attempt quit that cannot
    // close every window synchronously (the common case when
    // called from JS, per nsAppStartup::Quit) silently gives up
    // and waits for the last window to close -- but the welcome
    // gate holds the last-window-closing survival area, so that
    // quit would never come and a consent-less session would stay
    // behind. Nothing has browsed yet at this point, so forcing
    // the quit loses no user work.
    Services.startup.quit(Ci.nsIAppStartup.eForceQuit);
  } catch (e) {
    console.error("TieFox quit without consent failed", e);
  }
}

function maybeShowWelcomeGate(win) {
  if (welcomeGateShown || !win || win.closed || welcomeCompleted()) {
    return;
  }
  // No pref kill switches (tiefox.welcome.window.enabled /
  // browser.aboutwelcome.enabled / tiefox.welcome.modal.enabled no
  // longer disable or de-modalize the gate), no private-window
  // exemption, and no restored-about:welcome-tab exemption: every
  // first window goes through the modal gate before onLoad triggers
  // session restore and before delayed startup loads the initial URI.
  welcomeGateShown = true;
  // The gate opens at DOMContentLoaded, before the main window has
  // been shown. The dialog is then the only visible window, so
  // closing it on completion made Gecko treat it as the last window
  // closing and quit the whole app instead of revealing the main
  // window (reported on device: welcome finishes, no browser window
  // appears, TieFox has to be relaunched by hand). Hold the app in
  // the last-window-closing survival area across the modal, and
  // only leave it once the main window is actually up.
  let survivalAreaEntered = false;
  try {
    Services.startup.enterLastWindowClosingSurvivalArea();
    survivalAreaEntered = true;
  } catch (e) {
    console.error("TieFox welcome survival area failed", e);
  }
  let dialog = null;
  try {
    dialog = Services.ww.openWindow(
      win,
      "chrome://browser/content/aboutwelcome/aboutwelcome.html?tiefox-welcome-window=1",
      "_blank",
      "chrome,dialog,centerscreen,resizable,width=800,height=780,modal=yes",
      null
    );
  } catch (e) {
    console.error("TieFox welcome gate failed to open", e);
  }
  // openWindow with modal=yes blocks until the dialog closes, so
  // everything after this point is post-gate code. (The old code
  // registered load/unload listeners here; they could only fire
  // after the dialog was already gone -- dead code, now removed.
  // Minimizing the main window is likewise impossible from here and
  // unnecessary: the modal dialog is in front and the main window
  // has not loaded anything yet.)
  let exitSurvivalArea = () => {
    if (survivalAreaEntered) {
      survivalAreaEntered = false;
      try {
        Services.startup.exitLastWindowClosingSurvivalArea();
      } catch {}
    }
  };
  if (!dialog) {
    try {
      Services.prompt.alert(
        win,
        "TieFox",
        "同意画面を開けなかったため、同意なしで閲覧できる状態には" +
          "せずに終了します。TieFoxを再起動してください。"
      );
    } catch {}
    // Leave the survival area before quitting on every path: if
    // the quit is refused (a window vetoes closing), a leaked
    // survival area would keep the app alive forever after the
    // last window closes.
    exitSurvivalArea();
    quitWithoutConsent();
    return;
  }
  if (!welcomeCompleted()) {
    exitSurvivalArea();
    quitWithoutConsent();
    return;
  }
  // Completion: make sure a main browser window is actually shown
  // before leaving the survival area. The startup window may have
  // been suppressed while the modal was up, or closed underneath
  // it; focus alone does not resurrect either case. Prefer the
  // startup window itself: getTopWindow() filters out cloaked /
  // taskbar-tab / toolbar-less windows, and treating "filtered
  // out" as "gone" opened a second browser window next to the
  // still-living startup window.
  try {
    let top =
      win && !win.closed ? win : lazy.BrowserWindowTracker.getTopWindow();
    if (!top || top.closed) {
      lazy.BrowserWindowTracker.openWindow();
    } else {
      if (top.windowState === top.STATE_MINIMIZED) {
        top.restore();
      }
      top.focus();
    }
  } catch (e) {
    console.error("TieFox main window restore after welcome failed", e);
    try {
      if (!win.closed) {
        win.focus();
      }
    } catch {}
  } finally {
    exitSurvivalArea();
  }
}

// ---------------------------------------------------------------------
// Init steps
// ---------------------------------------------------------------------

let widevineObserverRegistered = false;
let addonListenerRegistered = false;
let searchCleanupStarted = false;

const INIT_STEPS = [
  {
    id: "pre-consent-shutdown",
    label: "同意前の通信停止",
    run: enforcePreConsentShutdown,
  },
  {
    id: "widevine-consent",
    label: "Widevine同意の整合",
    run() {
      // tiefox.consent.widevine を正とし、EME/GMP取得系 pref を
      // 起動時に寄せる。Sync 経由で media.eme.enabled だけ反転
      // しても同意にはならないよう、起動後も監視して寄せ直す。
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
      if (!widevineObserverRegistered) {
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
              recordFailure("widevine-consent", "Widevine同意の整合", e);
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
        widevineObserverRegistered = true;
      }
    },
  },
  {
    id: "tieshields-store",
    label: "TieShields（遮断ルールの保存・適用）",
    run: () => lazy.TieShieldsStore.init(),
  },
  {
    id: "tieshields-phase2",
    label: "TieShields Phase 2（farbling・cosmetic・scriptlet・CNAME）",
    run: () => lazy.TieShieldsPhase2.init(),
  },
  {
    id: "special-grant-prune",
    label: "特別枠grantの残留掃除",
    async run() {
      // アンインストール済み拡張の同意記録が残っていると、同じ
      // identity の XPI を入れ直したときに無言で特権が復活して
      // しまう。起動時に実在しない grant を消し、以後のアンイン
      // ストールでも即座に取り消す。
      if (!addonListenerRegistered) {
        lazy.AddonManager.addAddonListener({
          onUninstalled: addon => {
            try {
              lazy.TieFoxSpecialExtensions.revoke(addon.id);
            } catch (e) {
              recordFailure(
                "special-grant-prune",
                "特別枠grantの残留掃除",
                e
              );
            }
          },
          // Manually enabling a consent-held built-in is the user's
          // explicit choice; clear the hold so startup does not
          // silently re-disable it.
          onEnabled: addon => {
            // Only the held built-ins: clearing hold prefs for
            // every add-on that gets enabled would also erase a
            // hold recorded under a same-named pref by anything else.
            if (!BUILTIN_HOLDS.some(hold => hold.id === addon.id)) {
              return;
            }
            try {
              Services.prefs.clearUserPref(
                "tiefox.builtin.consentHeld." + addon.id
              );
            } catch {}
          },
        });
        addonListenerRegistered = true;
      }
      for (let entry of lazy.TieFoxSpecialExtensions.listEntries()) {
        let addon = await lazy.AddonManager.getAddonByID(entry.id);
        if (addon) {
          continue;
        }
        // Race guard: an uninstall+reinstall (or a fresh grant) that
        // landed while we awaited must not be pruned by this stale
        // snapshot. Only revoke if the entry is unchanged and the
        // add-on is still absent on a second check.
        let current = lazy.TieFoxSpecialExtensions.getEntry(entry.id);
        if (!current || current.grantedAt !== entry.grantedAt) {
          continue;
        }
        addon = await lazy.AddonManager.getAddonByID(entry.id);
        if (!addon) {
          lazy.TieFoxSpecialExtensions.revoke(entry.id);
        }
      }
    },
  },
  {
    id: "builtin-holds",
    label: "同意までの組み込み拡張の保留・解放",
    run: () => syncBuiltinHolds(),
  },
  {
    id: "search-cleanup",
    label: "検索エンジンの掃除",
    async run() {
      // 既存プロファイル掃除 (一度だけ): 旧プロファイルに残った
      // Bing / Yahoo 系の組み込み検索エンジンを一覧から外す。
      // ユーザーが後から自分で追加し直したものは対象にしない。
      const excludedCleaned = Services.prefs.getBoolPref(
        "tiefox.search.excludedEnginesCleaned.v1",
        false
      );
      const privateRepaired = Services.prefs.getBoolPref(
        "tiefox.search.privateDefaultRepaired.v1",
        false
      );
      if (searchCleanupStarted || (excludedCleaned && privateRepaired)) {
        return;
      }
      searchCleanupStarted = true;
      try {
        await lazy.SearchService.init();
        const engines = await lazy.SearchService.getEngines();
        // Explicit preference order; a partial-name match in list
        // order could Google-ify the default as a cleanup side
        // effect.
        const pickFallback = exclude => {
          for (let name of ["Mojeek", "DuckDuckGo", "Brave Search", "Google"]) {
            let found = engines.find(e => e !== exclude && e.name === name);
            if (found) {
              return found;
            }
          }
          return null;
        };
        // Before the welcome choice, do not send address-bar
        // searches to Google by default: the welcome preselects
        // DuckDuckGo, so match it until the user chooses. Cover the
        // private default too.
        if (!welcomeCompleted()) {
          const ddg = lazy.SearchService.getEngineByName("DuckDuckGo");
          if (ddg && lazy.SearchService.defaultEngine?.name === "Google") {
            // defaultEngine is getter-only; setDefault is the setter.
            await lazy.SearchService.setDefault(
              ddg,
              lazy.SearchService.CHANGE_REASON.USER
            );
          }
          if (
            ddg &&
            Services.prefs.getBoolPref(
              "browser.search.separatePrivateDefault",
              false
            ) &&
            lazy.SearchService.defaultPrivateEngine?.name === "Google"
          ) {
            await lazy.SearchService.setDefaultPrivate(
              ddg,
              lazy.SearchService.CHANGE_REASON.USER
            );
          }
        }
        // One-time repair for profiles whose welcome ran before
        // the welcome choice was applied to the private default:
        // normal default is a non-Google welcome engine while the
        // private default is still Google is exactly that bug's
        // signature. New welcomes record the choice and mark this
        // repaired, so a later intentional private=Google setting
        // is never overridden. Defer while a Tor window's saved
        // private engine is pending restore (crash recovery), so
        // we judge the real private default, not the Tor swap.
        if (welcomeCompleted() && !privateRepaired) {
          const torSaved = Services.prefs.getStringPref(
            "tiefox.tor.savedPrivateSearchEngine",
            ""
          );
          if (!torSaved) {
            const normal = lazy.SearchService.defaultEngine;
            const welcomeEngines = [
              "DuckDuckGo",
              "Brave Search",
              "Mojeek",
              "Onion Search Engine",
            ];
            if (
              normal &&
              welcomeEngines.includes(normal.name) &&
              lazy.SearchService.defaultPrivateEngine?.name === "Google"
            ) {
              Services.prefs.setBoolPref(
                "browser.search.separatePrivateDefault",
                true
              );
              Services.prefs.setBoolPref(
                "browser.search.separatePrivateDefault.ui.enabled",
                true
              );
              await lazy.SearchService.setDefaultPrivate(
                normal,
                lazy.SearchService.CHANGE_REASON.USER
              );
            }
            Services.prefs.setBoolPref(
              "tiefox.search.privateDefaultRepaired.v1",
              true
            );
          }
        }
        if (excludedCleaned) {
          // Only the repair above was outstanding; do not re-run
          // the excluded-engine sweep (a Bing/Yahoo engine the
          // user re-added on purpose must stay).
          return;
        }
        for (let engine of engines) {
          let host = "";
          try {
            host = engine.getSubmission("test").uri.host.toLowerCase();
          } catch {}
          // Narrow match: a config identifier, or a Bing/Yahoo
          // search host together with a Bing/Yahoo name. A
          // user-added engine that merely starts with those words
          // (e.g. "Bing Maps search") or points at an unrelated
          // yahoo.* host must not be deleted by this one-time
          // cleanup.
          const id = String(engine.id || "").toLowerCase();
          const excluded =
            /^(bing|yahoo)(-|$)/.test(id) ||
            ((/(^|\.)bing\.com$/.test(host) ||
              /^search\.yahoo\./.test(host) ||
              /(^|\.)yahoo\.co\.jp$/.test(host)) &&
              /^(bing|yahoo)/i.test(engine.name || ""));
          if (!excluded) {
            continue;
          }
          if (lazy.SearchService.defaultEngine?.name === engine.name) {
            const fallback = pickFallback(engine);
            if (!fallback) {
              // Never remove the only default engine and leave
              // address-bar search with nothing.
              continue;
            }
            await lazy.SearchService.setDefault(
              fallback,
              lazy.SearchService.CHANGE_REASON.USER
            );
          }
          if (
            Services.prefs.getBoolPref(
              "browser.search.separatePrivateDefault",
              false
            ) &&
            lazy.SearchService.defaultPrivateEngine?.name === engine.name
          ) {
            const fallback = pickFallback(engine);
            if (fallback) {
              await lazy.SearchService.setDefaultPrivate(
                fallback,
                lazy.SearchService.CHANGE_REASON.USER
              );
            }
          }
          await lazy.SearchService.removeEngine(
            engine,
            lazy.SearchService.CHANGE_REASON.CONFIG
          );
        }
        Services.prefs.setBoolPref(
          "tiefox.search.excludedEnginesCleaned.v1",
          true
        );
      } catch (e) {
        searchCleanupStarted = false;
        throw e;
      }
    },
  },
  {
    id: "userchrome",
    label: "userChrome.css",
    run: () => lazy.TieFoxUserChrome.syncDefault(),
  },
  {
    id: "site-restriction",
    label: "サイトアクセス制限",
    run: () => lazy.TieFoxSiteRestriction.init(),
  },
  {
    id: "tieshields-panel",
    label: "TieShieldsボタン",
    run: () => lazy.TieShieldsPanel.init(),
  },
  {
    id: "tor",
    label: "Tor（プロキシ振り分け）",
    // Registers the fail-closed Tor proxy filter and crash-recovery
    // for leak-reduction prefs. Downloads nothing and connects to
    // nothing: Tor stays off until explicit consent + enablement.
    // A filter-registration failure now throws (see TieFoxTor.init)
    // so a restored Tor-container tab can never silently go direct.
    run: () => lazy.TieFoxTor.init(),
  },
  {
    id: "material-theme",
    label: "Materialテーマ",
    // Registers the built-in Material theme agent sheet only when
    // tiefox.theme.preset == "material"; a no-op for the default
    // look, so existing profiles are untouched.
    run: () => lazy.TieFoxMaterialTheme.init(),
  },
  {
    id: "phase4",
    label: "カスタマイズ（ワークスペース/!bangs/パレット等）",
    run: () => lazy.TieFoxPhase4.init(),
  },
];

export const TieFoxInit = {
  init() {
    for (let step of INIT_STEPS) {
      runStep(step.id, step.label, step.run);
    }
  },

  // For diagnostics / tests.
  getInitFailures() {
    return [...failedSteps.entries()].map(([id, f]) => ({
      id,
      label: f.label,
      error: String(f.error?.message || f.error),
    }));
  },

  retryFailedSteps,

  initWindow(win) {
    if (!win || win.closed) {
      return;
    }
    // Consent gate first, while still in DOMContentLoaded: modal
    // blocks onLoad (session restore) and delayed startup (initial
    // URI) until the choice is made or the app quits.
    maybeShowWelcomeGate(win);
    try {
      // TieShields per-window wiring (apply-on-navigation,
      // forget-on-close) must exist from startup, not only after
      // the panel is first opened in this window.
      lazy.TieShieldsPanel.initWindow?.(win);
    } catch (e) {
      recordFailure("tieshields-window", "TieShieldsウィンドウ配線", e);
    }
    try {
      if (win.document?.readyState === "complete") {
        unpinBuiltinShieldWidgets(true);
      } else {
        unpinBuiltinShieldWidgets(false);
        if (!Services.prefs.getBoolPref(SHIELD_WIDGET_UNPIN_PREF, false)) {
          // Toolbar placements may not be restored yet at
          // DOMContentLoaded; the load-complete attempt is the one
          // that may mark the migration done.
          win.addEventListener(
            "load",
            () => {
              try {
                unpinBuiltinShieldWidgets(true);
              } catch (e) {
                recordFailure(
                  "shield-widget-unpin",
                  "盾ボタンの配置移行",
                  e
                );
              }
            },
            { once: true }
          );
        }
      }
    } catch (e) {
      recordFailure("shield-widget-unpin", "盾ボタンの配置移行", e);
    }
    try {
      lazy.TieFoxTor.initWindow(win);
    } catch (e) {
      recordFailure("tor-window", "Torウィンドウ配線", e);
    }
    try {
      lazy.TieFoxPhase4.initWindow(win);
    } catch (e) {
      recordFailure("phase4-window", "カスタマイズウィンドウ配線", e);
    }
    // Init failures become visible once the window has loaded (the
    // gate above has already been answered by then).
    if (failedSteps.size) {
      if (win.document?.readyState === "complete") {
        maybeShowFailurePrompt(win);
      } else {
        win.addEventListener(
          "load",
          () => maybeShowFailurePrompt(win),
          { once: true }
        );
      }
    }
    if (win.__tiefoxEggKeysInstalled) {
      return;
    }
    win.__tiefoxEggKeysInstalled = true;
    let buffer = "";
    let bufferAt = 0;
    const clearBuffer = () => {
      buffer = "";
    };
    // Sequences must be typed promptly, in one place: blur and tab
    // switches reset, and keys more than 2s apart do not chain.
    win.addEventListener("blur", clearBuffer);
    win.addEventListener("TabSelect", clearBuffer);
    win.addEventListener("keydown", event => {
      try {
        if (event.ctrlKey || event.metaKey || event.altKey || event.repeat) {
          buffer = "";
          return;
        }
        // IME composition / dead keys never count.
        if (event.isComposing || event.keyCode === 229) {
          buffer = "";
          return;
        }
        const target = event.target;
        const tag = target?.tagName?.toUpperCase();
        // Web content key events are retargeted to the <browser>
        // element in the chrome window, so the input-field guard
        // alone let typing "muse"/"tai" in a page input fire the
        // eggs. Anything originating in content (browser element
        // in the composed path) or in a text field is ignored;
        // only browser-chrome focus counts.
        const path = event.composedPath?.() || [];
        const fromContent = path.some(
          node =>
            node?.localName === "browser" ||
            node?.classList?.contains?.("browserStack")
        );
        if (
          fromContent ||
          tag === "BROWSER" ||
          tag === "INPUT" ||
          tag === "TEXTAREA" ||
          tag === "SELECT" ||
          target?.isContentEditable ||
          target?.closest?.("#urlbar")
        ) {
          buffer = "";
          return;
        }
        if (!/^[a-z]$/i.test(event.key)) {
          return;
        }
        const now = Date.now();
        if (now - bufferAt > 2000) {
          buffer = "";
        }
        bufferAt = now;
        buffer = (buffer + event.key.toLowerCase()).slice(-8);
        if (buffer.endsWith("tai")) {
          lazy.TieFoxEasterEggs.unlock("key-sequence-tai", win);
          buffer = "";
        } else if (buffer.endsWith("muse")) {
          buffer = "";
          // Disabled eggs stay disabled: no tab opens either.
          if (!lazy.TieFoxEasterEggs.isEnabled()) {
            return;
          }
          // Open the Tai page only on the first unlock. Reopening
          // a tab every time the letters happen to be typed in
          // chrome focus was the reported misfire.
          if (lazy.TieFoxEasterEggs.unlock("muse-command", win)) {
            win.openTrustedLinkIn?.("about:tiefox", "tab");
          }
        }
      } catch {}
    });
  },
};
