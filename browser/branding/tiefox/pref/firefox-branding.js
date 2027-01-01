/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// This file contains branding-specific prefs.

pref("startup.homepage_override_url", "");
pref("startup.homepage_welcome_url", "");
pref("startup.homepage_welcome_url.additional", "");
// The time interval between checks for a new version (in seconds)
pref("app.update.interval", 86400); // 24 hours
// Give the user x seconds to react before showing the big UI. default=24 hours
pref("app.update.promptWaitTime", 86400);
// app.update.url.manual / .details are set to the TieFox site
// below (search "tiefox.pages.dev/wiki/install.html"); do not
// re-add the upstream nightly.mozilla.org values here, they were
// dead defaults overridden later in this same file.

// The number of days a binary is permitted to be old
// without checking for an update.  This assumes that
// app.update.checkInstallTime is true.
pref("app.update.checkInstallTime.days", 2);

// Give the user x seconds to reboot before showing a badge on the hamburger
// button. default=immediately
pref("app.update.badgeWaitTime", 0);

// Number of usages of the web console.
// If this is less than 5, then pasting code into the web console is disabled
// until the user types the self-XSS warning acknowledgement. TieFox is a
// general-distribution build, not Nightly: start at 0 like release
// Firefox so the paste warning protects the Browser Console (system
// principal, Ctrl+Shift+J) as well as the web console. (BUGCHECK15-15)
pref("devtools.selfxss.count", 0);

// --- DevTools: official-release defaults, not local-build defaults ---
// TieFox is built without MOZILLA_OFFICIAL, so upstream all.js /
// firefox.js would otherwise ship the local-build defaults: Browser
// Toolbox and remote debugging enabled from first run (menu visible,
// --jsdebugger / --start-debugger-server ungated), about:debugging
// showing local tabs and hidden add-ons, dump()/chrome stdout on, and
// the detailed firefox-platform profiler preset. That hands out the
// same chrome-wide power the special frame gates behind consent + OS
// authentication, with no authentication at all. Pin the
// MOZILLA_OFFICIAL values here; developers can still turn each one on
// deliberately in about:config. (BUGCHECK15-15)
pref("devtools.chrome.enabled", false, sticky);
pref("devtools.debugger.remote-enabled", false, sticky);
pref("devtools.debugger.prompt-connection", true, sticky);
pref("devtools.debugger.force-local", true);
pref("devtools.aboutdebugging.local-tab-debugging", false);
pref("devtools.aboutdebugging.showHiddenAddons", false);
pref("browser.dom.window.dump.enabled", false, sticky);
pref("devtools.console.stdout.chrome", false, sticky);
// Profiler: capturing a profile must not silently hand it to Mozilla.
// The WebChannel to profiler.firefox.com stays unregistered and
// openProfilerTab asks first until this per-device consent is given
// (see DevToolsStartup / performance-new browser.js). Localhost
// profiler front-ends are unaffected. Consent never travels via Sync.
pref("tiefox.consent.profilerUpload", false);
pref("services.sync.prefs.sync.tiefox.consent.profilerUpload", false);
pref("toolkit.aboutLogging.uploadProfileToCloud", false);
pref("devtools.performance.popup.feature-flag", false);
pref("devtools.performance.recording.preset", "web-developer");
pref("devtools.performance.recording.preset.remote", "web-developer");

// ===========================================================================
// TieFox Phase 1 (担当B): プライバシー既定 + デブロート + 同意ゲート
// ---------------------------------------------------------------------------
// 方針:
// - 初回起動で、ユーザーがウェルカムページ (about:welcome) で同意するまで
//   バックグラウンド通信をしないことを目指す。テレメトリ / Studies /
//   Normandy / Nimbus / スポンサー / AI / プロモ類は既定で切る。
// - 安全系リスト (Remote Settings / Safe Browsing) と拡張機能更新は、
//   同意ゲートで許可されたときにだけ AboutWelcomeParent がユーザー pref
//   として有効化する。同意しなければ切れたまま使える。
// - ここは「既定値」でありロックではない。設定画面から変更できるものは
//   変更できる (テレメトリ送信先など、送る理由がないものは空にする)。
// - ローカル翻訳は ML 基盤を使うため、browser.ml.enable 自体は切らず、
//   AI 機能だけを browser.ai.control.* で blocked にする。
// ===========================================================================

// --- ウェルカム / 同意ゲート ---
// ウェルカムはタブではなく独立ウィンドウで出す (TieFoxInit が
// tiefox.welcome.completed=false の初回起動で開く)。そのため
// homepage_welcome_url は空にして、初回タブに about:welcome を
// 開かない。about:welcome 自体は手動で開けば今まで通りタブで使える。
pref("startup.homepage_welcome_url", "");
// No kill-switch prefs: tiefox.welcome.window.enabled /
// tiefox.welcome.modal.enabled used to disable or de-modalize the
// consent gate and are no longer read (TieFoxInit always shows the
// modal gate until consent completes). Do not re-add them.
pref("startup.homepage_welcome_url.additional", "");
pref("startup.homepage_override_url", "");
pref("browser.aboutwelcome.enabled", true);
// Nimbus の準備待ちでウェルカムを止めない (実験基盤自体を使わない)。
pref("browser.aboutwelcome.experimentsGate.enabled", false);
pref("tiefox.welcome.completed", false);
pref("tiefox.consent.version", 0);
pref("tiefox.consent.securityLists", false);
pref("tiefox.consent.updates", false);
pref("tiefox.consent.searchSuggest", false);
pref("tiefox.consent.widevine", false);
pref("tiefox.consent.crashReports", false);
// 更新案内先は TieFox 公式サイトへ (Mozilla の nightly ページではない)。
pref("app.update.url.manual", "https://tiefox.pages.dev/wiki/install.html");
pref("app.update.url.details", "https://tiefox.pages.dev/wiki/install.html");

// --- テレメトリ / データ送信 (Mozilla へ送る理由がない) ---
pref("toolkit.telemetry.enabled", false);
pref("toolkit.telemetry.unified", false);
pref("toolkit.telemetry.archive.enabled", false);
pref("toolkit.telemetry.bhrPing.enabled", false);
pref("toolkit.telemetry.firstShutdownPing.enabled", false);
pref("toolkit.telemetry.newProfilePing.enabled", false);
pref("toolkit.telemetry.shutdownPingSender.enabled", false);
pref("toolkit.telemetry.shutdownPingSender.enabledFirstSession", false);
pref("toolkit.telemetry.updatePing.enabled", false);
pref("toolkit.telemetry.user_characteristics_ping.opt-out", true);
pref("toolkit.telemetry.server", "");
pref("toolkit.coverage.enabled", false);
pref("datareporting.policy.dataSubmissionEnabled", false);
pref("datareporting.policy.dataSubmissionPolicyBypassNotification", true);
pref("datareporting.healthreport.uploadEnabled", false);
pref("datareporting.usage.uploadEnabled", false);
pref("browser.newtabpage.activity-stream.telemetry", false);
pref("browser.newtabpage.activity-stream.feeds.telemetry", false);
pref("browser.newtabpage.activity-stream.telemetry.privatePing.enabled", false);
pref("browser.search.serpEventTelemetryCategorization.enabled", false);
pref("identity.fxaccounts.telemetry.clientAssociationPing.enabled", false);

// --- Normandy / Studies / Nimbus (遠隔実験・遠隔設定変更) ---
pref("app.normandy.enabled", false);
pref("app.normandy.api_url", "");
pref("app.normandy.first_run", false);
pref("app.shield.optoutstudies.enabled", false);
pref("nimbus.rollouts.enabled", false);
pref("nimbus.experiments.enabled", false);
// Consent choices are per-device and must never arrive via Sync.
pref("services.sync.prefs.sync.tiefox.consent.securityLists", false);
pref("services.sync.prefs.sync.tiefox.consent.updates", false);
pref("services.sync.prefs.sync.tiefox.consent.searchSuggest", false);
pref("services.sync.prefs.sync.tiefox.consent.widevine", false);
pref("services.sync.prefs.sync.tiefox.consent.crashReports", false);
// Consent/completion are per-device: another device finishing the
// welcome must never mark this device consented (or vice versa).
pref("services.sync.prefs.sync.tiefox.welcome.completed", false);
pref("services.sync.prefs.sync.tiefox.consent.version", false);
pref("services.sync.prefs.sync.tiefox.sync.choice", false);
pref("services.sync.prefs.sync.media.eme.enabled", false);
pref("services.sync.prefs.sync.media.gmp-provider.enabled", false);
pref("services.sync.prefs.sync.media.gmp-manager.updateEnabled", false);
pref("nimbus.telemetry.targetingContextEnabled", false);

// --- スポンサー / おすすめ / Pocket 残骸 / Suggest 広告 ---
pref("browser.newtabpage.activity-stream.showSponsored", false);
pref("browser.newtabpage.activity-stream.showSponsoredTopSites", false);
pref("browser.newtabpage.activity-stream.showSponsoredCheckboxes", false);
pref("browser.newtabpage.activity-stream.feeds.section.topstories", false);
pref("browser.newtabpage.activity-stream.feeds.system.topstories", false);
pref("browser.newtabpage.activity-stream.discoverystream.enabled", false);
pref("browser.newtabpage.activity-stream.discoverystream.spocs-endpoint", "");
pref("browser.newtabpage.activity-stream.discoverystream.merino-provider.endpoint", "");
pref("browser.newtabpage.activity-stream.showWeather", false);
pref("browser.urlbar.suggest.quicksuggest.sponsored", false);
pref("browser.urlbar.suggest.quicksuggest.nonsponsored", false);
pref("browser.urlbar.quicksuggest.enabled", false);
pref("browser.urlbar.quicksuggest.online.enabled", false);
pref("browser.urlbar.sponsoredTopSites", false);
pref("browser.discovery.enabled", false);
pref("extensions.htmlaboutaddons.recommendations.enabled", false);
pref("extensions.pocket.enabled", false);

// --- AI 機能 (既定 blocked、ローカル翻訳だけ生かす) ---
pref("browser.ai.control.default", "blocked");
pref("browser.ai.control.sidebarChatbot", "blocked");
pref("browser.ai.control.linkPreviewKeyPoints", "blocked");
pref("browser.ai.control.pdfjsAltText", "blocked");
pref("browser.ai.control.smartTabGroups", "blocked");
pref("browser.ai.control.smartWindow", "blocked");
pref("browser.ai.control.translations", "enabled");
pref("browser.ml.chat.enabled", false);
pref("browser.ml.chat.sidebar", false);
pref("browser.ml.chat.menu", false);
pref("browser.ml.linkPreview.enabled", false);
pref("browser.ml.pageAssist.enabled", false);
pref("browser.smartwindow.enabled", false);
pref("browser.tabs.groups.smart.enabled", false);
pref("browser.tabs.groups.smart.userEnabled", false);
pref("browser.translations.enable", true);
pref("browser.translations.automaticallyPopup", false);

// --- プロモ / ASRouter / What's New / 既定ブラウザ常駐確認 ---
pref("browser.newtabpage.activity-stream.asrouter.userprefs.cfr.addons", false);
pref("browser.newtabpage.activity-stream.asrouter.userprefs.cfr.features", false);
pref("browser.uitour.enabled", false);
pref("default-browser-agent.enabled", false);
pref("browser.vpn_promo.enabled", false);
pref("browser.promo.focus.enabled", false);
pref("browser.promo.pin.enabled", false);
pref("browser.promo.cookiebanners.enabled", false);
pref("browser.contentblocking.report.monitor.enabled", false);
pref("browser.contentblocking.report.lockwise.enabled", false);
pref("browser.contentblocking.report.hide_vpn_banner", true);
pref("browser.ipProtection.enabled", false);
pref("browser.ipProtection.autoStartEnabled", false);
pref("identity.fxaccounts.toolbar.enabled", false);
// 既定ブラウザ設定はウェルカムのステップで聞く。起動のたびには聞かない。
pref("browser.shell.checkDefaultBrowser", false);
pref("browser.shell.skipDefaultBrowserCheckOnFirstRun", true);

// --- 同意前は止める安全系・更新系 (同意ゲートで有効化) ---
// Remote Settings は同意前はダミー先にして実通信させない。
pref("services.settings.server", "data:,#remote-settings-dummy/v1");
pref("services.settings.poll_interval", 31536000);
// OCSP: consent-gated like the other security lists. Before consent
// (and if the user declines) no certificate serial is sent to a CA;
// CRLite data already in the profile still applies. The consent step
// sets security.OCSP.enabled=1 only with securityLists consent.
pref("security.OCSP.enabled", 0);
pref("browser.safebrowsing.malware.enabled", false);
pref("browser.safebrowsing.phishing.enabled", false);
pref("browser.safebrowsing.downloads.enabled", true);
pref("browser.safebrowsing.downloads.remote.enabled", false);
// The remote download verdict needs a Safe Browsing API key TieFox
// does not ship, so the uncommon/unwanted checks it gates stay off
// instead of looking enabled in settings while doing nothing.
pref("browser.safebrowsing.downloads.remote.block_uncommon", false);
pref("browser.safebrowsing.downloads.remote.block_potentially_unwanted", false);
pref("browser.safebrowsing.provider.google4.dataSharing.enabled", false);
pref("extensions.update.enabled", false);
pref("extensions.systemAddon.update.enabled", false);
pref("extensions.getAddons.cache.enabled", false);
pref("app.update.checkInstallTime", false);
pref("browser.search.update", false);
pref("browser.region.update.enabled", false);
pref("browser.region.network.scan", false);

// --- 検索サジェスト / 投機的接続 / 先読み (入力や閲覧先を先に送らない) ---
pref("browser.search.suggest.enabled", false);
pref("browser.search.suggest.enabled.private", false);
pref("browser.urlbar.suggest.searches", false);
pref("browser.urlbar.speculativeConnect.enabled", false);
pref("browser.places.speculativeConnect.enabled", false);
pref("network.prefetch-next", false);
pref("network.dns.disablePrefetch", true);
pref("network.http.speculative-parallel-limit", 0);
pref("browser.newtab.preload", false);

// --- 接続性チェック / キャプティブポータル / プッシュ ---
pref("network.captive-portal-service.enabled", false);
pref("network.connectivity-service.enabled", false);
pref("captivedetect.canonicalURL", "");
pref("dom.push.connection.enabled", false);
// Push is not restored by any consent choice yet (no TieFox push
// service); keep it fully off instead of half-broken.
pref("dom.push.enabled", false);

// --- クラッシュレポート (既定 OFF、同意した場合のみ手動送信可) ---
pref("breakpad.reportURL", "");
pref("browser.tabs.crashReporting.sendReport", false);
pref("browser.tabs.crashReporting.includeURL", false);
pref("browser.crashReports.unsubmittedCheck.enabled", false);
pref("browser.crashReports.unsubmittedCheck.autoSubmit2", false);

// --- 追跡防止の既定 (厳格寄り、設定で変更可) ---
pref("browser.contentblocking.category", "strict");
pref("privacy.trackingprotection.enabled", true);
pref("privacy.trackingprotection.pbmode.enabled", true);
pref("privacy.trackingprotection.cryptomining.enabled", true);
pref("privacy.trackingprotection.fingerprinting.enabled", true);
pref("privacy.trackingprotection.socialtracking.enabled", true);
pref("network.cookie.cookieBehavior", 5);
pref("network.cookie.cookieBehavior.pbmode", 5);
pref("privacy.globalprivacycontrol.enabled", true);
pref("privacy.globalprivacycontrol.pbmode.enabled", true);
pref("privacy.query_stripping.enabled", true);
pref("privacy.query_stripping.strip_on_share.enabled", true);
pref("dom.security.https_first", true);

// --- パスワード / フォーム (残すが既定オフ) ---
pref("signon.rememberSignons", false);
pref("signon.autofillForms", false);
pref("extensions.formautofill.addresses.enabled", false);
pref("extensions.formautofill.creditCards.enabled", false);

// --- Sync (機能は残す、既定は未接続・宣伝なし) ---
pref("identity.fxaccounts.enabled", true);

// --- 追加の初回通信止め (同意ゲートで有効化するものを含む) ---
pref("toolkit.telemetry.dap_enabled", false);
pref("browser.messaging-system.whatsNewPanel.enabled", false);
// メディア部品 (Widevine / OpenH264) の取得は専用の同意制
// (tiefox.consent.widevine)。同意するまで GMP の取得経路を全部止める:
// provider 無効だけでは EMEVideo:CDMMissing 経由の取得を止められない
// ため、GMPInstallManager でも同意を必須にし、EME 自体も既定オフにする
// (同意オンで media.eme.enabled=true、オフで CDM 削除)。
pref("media.gmp-provider.enabled", false);
pref("media.gmp-manager.updateEnabled", false);
pref("media.eme.enabled", false);
pref("app.update.langpack.enabled", false);
// DoH は勝手に有効化しない (設定から明示的に有効化できる)。
pref("network.trr.mode", 5);

// TieFox: unsigned XPI permanent install + special-frame extensions.
// See tiefox/docs/SPECIAL-EXTENSIONS.md for the security boundary.
pref("xpinstall.signatures.required", false);
// Language packs are not user-installed unsigned extensions:
// keep requiring AMO signatures for them (app.update.langpack
// follows the updates consent, and an unsigned langpack update
// would otherwise be accepted silently).
pref("extensions.langpacks.signatures.required", true);
pref("extensions.install.requireBuiltInCerts", false);
// Background update checks fetch update manifests without a user
// gesture, so they must chain to built-in roots; a CA added to
// the profile must not be able to impersonate an update server.
pref("extensions.update.requireBuiltInCerts", true);
// Experiment APIs must NOT be open to every installed extension.
// Privilege comes from built-in/privileged-signed add-ons or from an
// explicit special-frame grant (TieFoxSpecialExtensions.sys.mjs).
pref("extensions.experiments.enabled", false);
pref("tiefox.specialExtensions.enabled", false);
pref("tiefox.specialExtensions.registry", "");

// --- Torウィンドウ土台 (Phase 1: 既定オフ・同意なし。Torバイナリ取得も接続もしない) ---
pref("tiefox.tor.enabled", false);
pref("tiefox.tor.consent", false);
pref("tiefox.tor.socksHost", "127.0.0.1");
pref("tiefox.tor.socksPort", 9050);
pref("tiefox.tor.containerId", 0);
// Torウィンドウの検索エンジン: 初回起動時に選択を聞き (初回のみ)、
// 後から about:tiefox-settings#tor で変更できる。適用はプライベート
// 既定エンジンの保存・差し替え・復元で行うため、プライベート既定の
// UI/機構を有効にしておく (setDefaultPrivate が通常既定を書き換えない
// ようにするため必須)。
pref("tiefox.tor.searchEngine", "duckduckgo");
pref("tiefox.tor.searchEngineChosen", false);
pref("tiefox.tor.savedPrivateSearchEngine", "");
pref("browser.search.separatePrivateDefault", true);
pref("browser.search.separatePrivateDefault.ui.enabled", true);

// TieFox Phase 1-A: update/support URLs, UA compat, password/userChrome defaults
pref("browser.startup.homepage", "about:home");
// No MAR updater exists (mozconfig --disable-updater, no MAR
// signing key), so the Mozilla update prefs stay off and empty.
// Updates are installer re-runs; TieFoxUpdateCheck only *checks*
// the signed manifest at tiefox.pages.dev/update-manifest.json
// (background checks require the welcome updates consent) and
// links to the download. See tiefox/docs/UPDATE-AND-SIGNING.md.
pref("app.update.url", "");
pref("app.update.auto", false);
pref("app.update.enabled", false);
pref("app.update.service.enabled", false);
pref("tiefox.update.checkEnabled", true);
pref("tiefox.update.initialDelaySeconds", 60);
pref("tiefox.update.checkIntervalSeconds", 86400);
pref("extensions.systemAddon.update.url", "");
pref("app.support.baseURL", "https://tiefox.pages.dev/support/");
pref("app.feedback.baseURL", "https://tiefox.pages.dev/wiki/faq.html");
pref("general.useragent.compatMode.firefox", true);
pref("datareporting.policy.firstRunURL", "https://tiefox.pages.dev/wiki/license.html");
pref("datareporting.healthreport.infoURL", "https://tiefox.pages.dev/wiki/license.html");
pref("browser.ping-centre.telemetry", false);
pref("browser.topsites.contile.endpoint", "");
pref("browser.partnerlink.attributionURL", "");
pref("browser.newtabpage.activity-stream.unifiedAds.endpoint", "");
// userChrome.css support, on by default. This engine pref is the
// single source of truth (TieFoxUserChrome migrates/clears the old
// tiefox.userchrome.enabled mirror); do not add a second toggle.
pref("toolkit.legacyUserProfileCustomizations.stylesheets", true);

// --- TieFox Phase 1-M (bugcheck 2026-12-27) ---
// ASRouter remote providers off: no Mozilla message/CFR/experiment
// collections are fetched or applied. Local onboarding stays.
pref("browser.newtabpage.activity-stream.asrouter.providers.message-groups", "{\"id\":\"message-groups\",\"enabled\":false,\"type\":\"remote-settings\",\"collection\":\"message-groups\",\"updateCycleInMs\":3600000}");
pref("browser.newtabpage.activity-stream.asrouter.providers.cfr", "{\"id\":\"cfr\",\"enabled\":false,\"type\":\"remote-settings\",\"collection\":\"cfr\",\"updateCycleInMs\":3600000}");
pref("browser.newtabpage.activity-stream.asrouter.providers.messaging-experiments", "{\"id\":\"messaging-experiments\",\"enabled\":false,\"type\":\"remote-experiments\",\"updateCycleInMs\":3600000}");
pref("browser.newtabpage.activity-stream.asrouter.useRemoteL10n", false);
pref("messaging-system.askForFeedback", false);
// Sponsored tiles/ads off (endpoint already blanked above).
pref("browser.topsites.contile.enabled", false);
pref("browser.newtabpage.activity-stream.unifiedAds.tiles.enabled", false);
pref("browser.newtabpage.activity-stream.unifiedAds.spocs.enabled", false);
pref("browser.newtabpage.activity-stream.unifiedAds.ohttp.enabled", false);
// Firefox Labs is Nimbus-driven; keep its pane hidden by default.
pref("browser.preferences.experimental.hidden", true);
// Data-collection info link: TieFox site, not Mozilla privacy page.
pref("toolkit.datacollection.infoURL", "https://tiefox.pages.dev/wiki/license.html");
// Help links stay on tiefox.pages.dev/support/<slug>: the official
// site serves a slug redirect table (担当Q). Do not point at SUMO.
pref("app.support.baseURL", "https://tiefox.pages.dev/support/");
pref("app.feedback.baseURL", "https://tiefox.pages.dev/wiki/faq.html");
pref("datareporting.policy.firstRunURL", "https://tiefox.pages.dev/wiki/license.html");
pref("datareporting.healthreport.infoURL", "https://tiefox.pages.dev/wiki/license.html");
pref("extensions.systemAddon.update.url", "");

// --- FTP / FTPS (Firefox 88 で消えた FTP の再実装) ---
// 平文 FTP はページ側で警告を出す。パスワードは保存しない。
pref("tiefox.ftp.enabled", true);
pref("tiefox.ftp.anonymousPassword", "tiefox@");
pref("tiefox.ftp.connectTimeoutSec", 30);
pref("tiefox.ftp.readTimeoutSec", 60);
pref("tiefox.ftp.maxListingBytes", 4194304);

// --- BUGCHECK10 follow-up ---
// Consent-gated prefs must never flip via Sync from another device.
pref("services.sync.prefs.sync.app.shield.optoutstudies.enabled", false);
pref("services.sync.prefs.sync.nimbus.rollouts.enabled", false);
pref("services.sync.prefs.sync.browser.safebrowsing.malware.enabled", false);
pref("services.sync.prefs.sync.browser.safebrowsing.phishing.enabled", false);
pref("services.sync.prefs.sync.browser.safebrowsing.downloads.enabled", false);
pref("services.sync.prefs.sync.browser.safebrowsing.downloads.remote.block_potentially_unwanted", false);
pref("services.sync.prefs.sync.extensions.update.enabled", false);
pref("services.sync.prefs.sync.browser.search.update", false);
pref("services.sync.prefs.sync.browser.urlbar.suggest.searches", false);
pref("services.sync.prefs.sync.browser.newtabpage.activity-stream.showSponsored", false);
pref("services.sync.prefs.sync.browser.newtabpage.activity-stream.showSponsoredTopSites", false);
pref("messaging-system.rsexperimentloader.enabled", false);
pref("browser.preferences.experimental.hidden", true);
// Language-pack list fetching is background communication: explicit
// opt-in in Settings > Languages, default off.
pref("intl.multilingual.downloadEnabled", false);
// Welcome modal has no kill switch (see TieFoxInit); the old
// tiefox.welcome.modal.enabled pref is intentionally gone.

// --- Phase 4: カスタマイズ / Helium残り / 全部盛り ---
pref("tiefox.workspaces.data", "[]");
pref("tiefox.workspaces.active", "default");
pref("tiefox.tabs.hibernateMinutes", 0);
pref("tiefox.tabs.hibernateExcludePinned", true);
pref("tiefox.containers.temporaryAuto", false);
pref("tiefox.cookies.autoDelete", false);
pref("tiefox.cookies.autoDeleteDelaySec", 10);
pref("tiefox.cookies.keepList", "");
pref("tiefox.bangs.enabled", true);
pref("tiefox.bangs.custom", "{}");
pref("tiefox.palette.enabled", true);
pref("tiefox.gestures.enabled", false);
pref("tiefox.tidespeed.enabled", false);
pref("tiefox.tidespeed.autoDelegate", false);
pref("tiefox.tidespeed.apiUrl", "http://127.0.0.1:9999");
pref("tiefox.tidespeed.apiToken", "");
pref("tiefox.tidespeed.extensions", "zip,7z,rar,iso,mp4,mkv,exe,msi,dmg,pdf");
pref("tiefox.tidespeed.minBytes", 0);
pref("tiefox.layout.mode", "classic");
pref("tiefox.protocols.enabled", true);
pref("tiefox.ipfs.gateway", "https://ipfs.io");

// --- Sync must not weaken consent/privacy choices (担当B) ---
// firefox.js marks these syncable; another device (or a migrated
// Firefox profile on the same account) flipping them would silently
// undo TieFox defaults the user never agreed to change here.
pref("services.sync.prefs.sync.browser.crashReports.unsubmittedCheck.autoSubmit2", false);
pref("services.sync.prefs.sync.browser.newtabpage.activity-stream.asrouter.userprefs.cfr.addons", false);
pref("services.sync.prefs.sync.browser.newtabpage.activity-stream.asrouter.userprefs.cfr.features", false);
pref("services.sync.prefs.sync.browser.newtabpage.activity-stream.feeds.section.topstories", false);
pref("services.sync.prefs.sync.browser.newtabpage.activity-stream.showSponsoredTopSites", false);
pref("services.sync.prefs.sync.signon.rememberSignons", false);
pref("services.sync.prefs.sync.signon.autofillForms", false);
pref("services.sync.prefs.sync.browser.contentblocking.category", false);
pref("services.sync.prefs.sync.browser.contentblocking.features.strict", false);
pref("services.sync.prefs.sync.network.cookie.cookieBehavior", false);
pref("services.sync.prefs.sync.privacy.trackingprotection.enabled", false);
pref("services.sync.prefs.sync.privacy.trackingprotection.pbmode.enabled", false);
pref("services.sync.prefs.sync.privacy.trackingprotection.cryptomining.enabled", false);
pref("services.sync.prefs.sync.privacy.trackingprotection.fingerprinting.enabled", false);
pref("services.sync.prefs.sync.privacy.trackingprotection.harmfuladdon.enabled", false);
pref("services.sync.prefs.sync.privacy.globalprivacycontrol.enabled", false);
pref("services.sync.prefs.sync.dom.security.https_only_mode", false);
pref("services.sync.prefs.sync.dom.security.https_only_mode_pbm", false);
pref("services.sync.prefs.sync.browser.startup.homepage", false);
