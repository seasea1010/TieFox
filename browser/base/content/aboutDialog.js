/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

"use strict";

/* import-globals-from aboutDialog-appUpdater.js */
/* import-globals-from utilityOverlay.js */

// Services = object with smart getters for common XPCOM services
var { AppConstants } = ChromeUtils.importESModule(
  "resource://gre/modules/AppConstants.sys.mjs"
);
if (AppConstants.MOZ_UPDATER) {
  Services.scriptloader.loadSubScript(
    "chrome://browser/content/aboutDialog-appUpdater.js",
    this
  );
}

function init() {
  let defaults = Services.prefs.getDefaultBranch(null);
  let distroId = defaults.getCharPref("distribution.id", "");
  if (distroId) {
    let distroAbout = defaults.getStringPref("distribution.about", "");
    // If there is about text, we always show it.
    if (distroAbout) {
      let distroField = document.getElementById("distribution");
      distroField.value = distroAbout;
      distroField.style.display = "block";
    }
    // If it's not a mozilla distribution, show the rest,
    // unless about text exists, then we always show.
    if (!distroId.startsWith("mozilla-") || distroAbout) {
      let distroVersion = defaults.getCharPref("distribution.version", "");
      if (distroVersion) {
        distroId += " - " + distroVersion;
      }

      let distroIdField = document.getElementById("distributionId");
      distroIdField.value = distroId;
      distroIdField.style.display = "block";
    }
  }

  // Include the build ID and display warning if this is an "a#" (nightly or aurora) build
  let versionIdMap = new Map([
    ["base", "aboutDialog-version"],
    ["base-nightly", "aboutDialog-version-nightly"],
    ["base-arch", "aboutdialog-version-arch"],
    ["base-arch-nightly", "aboutdialog-version-arch-nightly"],
  ]);
  let versionIdKey = "base";
  let versionAttributes = {
    version: AppConstants.MOZ_APP_VERSION_DISPLAY,
  };

  let arch = Services.sysinfo.get("arch");
  if (["x86", "x86-64"].includes(arch)) {
    versionAttributes.bits = Services.appinfo.is64Bit ? 64 : 32;
  } else {
    versionIdKey += "-arch";
    versionAttributes.arch = arch;
  }

  let version = Services.appinfo.version;
  if (/a\d+$/.test(version)) {
    versionIdKey += "-nightly";
    let buildID = Services.appinfo.appBuildID;
    let year = buildID.slice(0, 4);
    let month = buildID.slice(4, 6);
    let day = buildID.slice(6, 8);
    versionAttributes.isodate = `${year}-${month}-${day}`;

    document.getElementById("experimental").hidden = false;
    document.getElementById("communityDesc").hidden = true;
  }

  // Use Fluent arguments for append version and the architecture of the build
  let versionField = document.getElementById("version");

  document.l10n.setAttributes(
    versionField,
    versionIdMap.get(versionIdKey),
    versionAttributes
  );

  // Show a release notes link if we have a URL.
  let relNotesLink = document.getElementById("releasenotes");
  let relNotesPrefType = Services.prefs.getPrefType(
    "app.releaseNotesURL.aboutDialog"
  );
  if (relNotesPrefType != Services.prefs.PREF_INVALID) {
    let relNotesURL = Services.urlFormatter.formatURLPref(
      "app.releaseNotesURL.aboutDialog"
    );
    if (relNotesURL != "about:blank") {
      relNotesLink.href = relNotesURL;
      relNotesLink.hidden = false;
    }
  }

  if (AppConstants.MOZ_UPDATER) {
    gAppUpdater = new appUpdater({ buttonAutoFocus: true });

    let channelLabel = document.getElementById("currentChannelText");
    let channelAttrs = document.l10n.getAttributes(channelLabel);
    let channel = UpdateUtils.UpdateChannel;
    document.l10n.setAttributes(channelLabel, channelAttrs.id, { channel });
    if (
      /^release($|\-)/.test(channel) ||
      Services.sysinfo.getProperty("isPackagedApp")
    ) {
      channelLabel.hidden = true;
    }
  }

  if (AppConstants.IS_ESR) {
    document.getElementById("release").hidden = false;
  }

  // TieFox signed-manifest update check (no MAR updater in this
  // build). Manual check only here; background checks additionally
  // require the welcome updates consent (TieFoxUpdateCheck).
  let tiefoxUpdateButton = document.getElementById("tiefoxCheckForUpdates");
  if (tiefoxUpdateButton) {
    let status = document.getElementById("tiefoxUpdateStatus");
    let download = document.getElementById("tiefoxUpdateDownload");
    let knownVersion = Services.prefs.getStringPref(
      "tiefox.update.availableVersion",
      ""
    );
    if (
      knownVersion &&
      Services.vc.compare(knownVersion, Services.appinfo.version) > 0
    ) {
      status.value = `新しいバージョン ${knownVersion} があります`;
      download.value = "インストーラーをダウンロード";
      download.href = Services.prefs.getStringPref(
        "tiefox.update.availableUrl",
        "https://tiefox.pages.dev/download/"
      );
      download.hidden = false;
    }
    tiefoxUpdateButton.addEventListener("command", async () => {
      tiefoxUpdateButton.disabled = true;
      status.value = "更新を確認しています…";
      download.hidden = true;
      try {
        let { TieFoxUpdateCheck } = ChromeUtils.importESModule(
          "resource:///modules/TieFoxUpdateCheck.sys.mjs"
        );
        let result = await TieFoxUpdateCheck.checkNow();
        if (result.status === "update-available") {
          status.value = `新しいバージョン ${result.version} があります`;
          download.value = "インストーラーをダウンロード";
          download.href = result.artifact?.url || result.notesUrl;
          download.hidden = false;
        } else if (result.status === "no-manifest") {
          status.value = "公開されている更新はまだありません";
        } else {
          status.value = "最新バージョンです";
        }
      } catch (e) {
        // Never claim "up to date" when the check itself failed.
        status.value = `更新確認に失敗しました: ${e.message || e}`;
        console.error("TieFox update check failed", e);
      } finally {
        tiefoxUpdateButton.disabled = false;
      }
    });
  }

  // TieFox: clicking the logo seven times straightens Tai's tie.
  let tiefoxLogoClicks = 0;
  let tiefoxLogoClickAt = 0;
  document.getElementById("leftBox")?.addEventListener("click", () => {
    let eggs = null;
    try {
      eggs = ChromeUtils.importESModule(
        "resource:///modules/TieFoxEasterEggs.sys.mjs"
      ).TieFoxEasterEggs;
    } catch {}
    if (!eggs?.isEnabled()) {
      return;
    }
    const now = Date.now();
    if (now - tiefoxLogoClickAt > 3000) {
      tiefoxLogoClicks = 0;
    }
    tiefoxLogoClickAt = now;
    tiefoxLogoClicks++;
    if (tiefoxLogoClicks < 7) {
      return;
    }
    tiefoxLogoClicks = 0;
    if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      const leftBox = document.getElementById("leftBox");
      leftBox.style.transition = "transform 350ms ease";
      leftBox.style.transform = "rotate(-4deg) scale(1.05)";
      setTimeout(() => {
        leftBox.style.transform = "";
      }, 450);
    }
    eggs.unlock("about-icon-7", window);
  });

  document
    .getElementById("aboutDialogEscapeKey")
    .addEventListener("command", () => {
      window.close();
    });
  if (AppConstants.MOZ_UPDATER) {
    document
      .getElementById("aboutDialogHelpLink")
      .addEventListener("click", () => {
        openHelpLink("firefox-help");
      });
    document
      .getElementById("submit-feedback")
      .addEventListener("click", openFeedbackPage);
    document
      .getElementById("checkForUpdatesButton")
      .addEventListener("command", () => {
        gAppUpdater.checkForUpdates();
      });
    document
      .getElementById("downloadAndInstallButton")
      .addEventListener("command", () => {
        gAppUpdater.startDownload();
      });
    document.getElementById("updateButton").addEventListener("command", () => {
      gAppUpdater.buttonRestartAfterDownload();
    });
    window.addEventListener("unload", e => {
      onUnload(e);
    });
  }
}

init();
