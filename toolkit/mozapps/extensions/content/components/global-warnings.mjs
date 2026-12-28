/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { AddonManagerListenerHandler } from "../aboutaddons-utils.mjs";
import { MessageBarStackElement } from "./message-bar-stack.mjs";

const { AddonManager, AMBrowserExtensionsImport } = ChromeUtils.importESModule(
  "resource://gre/modules/AddonManager.sys.mjs"
);
const { TieFoxSpecialExtensions } = ChromeUtils.importESModule(
  "resource://gre/modules/addons/TieFoxSpecialExtensions.sys.mjs"
);

class GlobalWarnings extends MessageBarStackElement {
  constructor() {
    super();
    // This won't change at runtime, but we'll want to fake it in tests.
    this.inSafeMode = Services.appinfo.inSafeMode;
    this.globalWarning = null;
  }

  connectedCallback() {
    this.refresh();
    this.addEventListener("click", this);
    AddonManagerListenerHandler.addListener(this);
  }

  disconnectedCallback() {
    this.removeEventListener("click", this);
    AddonManagerListenerHandler.removeListener(this);
  }

  refresh() {
    if (this.inSafeMode) {
      this.setWarning("safe-mode", {
        supportPage: "diagnose-firefox-issues-using-troubleshoot-mode",
      });
    } else if (
      AddonManager.checkUpdateSecurityDefault &&
      !AddonManager.checkUpdateSecurity
    ) {
      this.setWarning("update-security", { action: true });
    } else if (!AddonManager.checkCompatibility) {
      this.setWarning("check-compatibility", { action: true });
    } else if (AMBrowserExtensionsImport.canCompleteOrCancelInstalls) {
      this.setWarning("imported-addons", { action: true });
    } else {
      this.removeWarning();
    }
    this.refreshTieFoxSpecialWarning();
  }

  // TieFox: the special-frame warning bar is independent of the
  // other global warnings and stays visible whenever a grant record
  // exists. It is deliberately NOT dismissable and carries a revoke
  // button per grant (BUGCHECK15-15): a hidden=true special-frame
  // extension, a grant on a built-in-location add-on, or a grant
  // whose add-on was uninstalled has no reachable details page, so
  // this bar is the revoke UI of last resort and must not be
  // closable into unreachability. Hardcoded Japanese for Phase 1.
  refreshTieFoxSpecialWarning() {
    let existing = this.querySelector(
      '[warning-type="tiefox-special"]'
    );
    let entries = TieFoxSpecialExtensions.listEntries();
    if (!entries.length) {
      existing?.remove();
      return;
    }
    let names = entries
      .map(e => `${e.name || e.id} ${e.version || ""}`.trim())
      .join("、");
    let message =
      `TieFox 特別枠の拡張が有効です（${names}）。` +
      TieFoxSpecialExtensions.WARNING_JA +
      (TieFoxSpecialExtensions.enabled
        ? ""
        : "（現在マスタースイッチはOFFで特権は止まっていますが、同意記録は残っています。）") +
      "取り消しは右のボタンか、各拡張の詳細画面からできます" +
      "（反映は再起動後）。";
    // Rebuild each time so revoke buttons always match the grant set.
    existing?.remove();
    let bar = document.createElement("moz-message-bar");
    bar.setAttribute("warning-type", "tiefox-special");
    bar.setAttribute("message", message);
    for (let entry of entries) {
      let button = document.createElement("button");
      button.setAttribute("slot", "actions");
      button.textContent = `「${entry.name || entry.id}」の特別枠を取り消す`;
      button.addEventListener("click", () => {
        if (
          !Services.prompt.confirm(
            window,
            "TieFox 特別枠",
            `「${entry.name || entry.id}」(${entry.id}) の特別枠の同意を取り消しますか？` +
              "特権を完全に外すには再起動が必要です。"
          )
        ) {
          return;
        }
        TieFoxSpecialExtensions.revoke(entry.id);
        this.refreshTieFoxSpecialWarning();
        Services.prompt.alert(
          window,
          "TieFox 特別枠",
          "特別枠を取り消しました。特権を完全に外すには再起動が必要です。"
        );
      });
      bar.appendChild(button);
    }
    this.appendChild(bar);
  }

  setWarning(type, { action, supportPage }) {
    if (
      this.globalWarning &&
      this.globalWarning.getAttribute("warning-type") !== type
    ) {
      this.removeWarning();
    }
    if (!this.globalWarning) {
      this.globalWarning = document.createElement("moz-message-bar");
      this.globalWarning.setAttribute("warning-type", type);
      let { messageId, buttonId } = this.getGlobalWarningL10nIds(type);
      document.l10n.setAttributes(this.globalWarning, messageId);
      this.globalWarning.setAttribute("data-l10n-attrs", "message");
      if (supportPage) {
        let link = document.createElement("a", { is: "moz-support-link" });
        link.setAttribute("slot", "support-link");
        link.setAttribute("support-page", supportPage);
        this.globalWarning.appendChild(link);
      }
      if (action) {
        let button = document.createElement("button");
        document.l10n.setAttributes(button, buttonId);
        button.setAttribute("action", type);
        button.setAttribute("slot", "actions");
        this.globalWarning.appendChild(button);
      }
      this.appendChild(this.globalWarning);
    }
  }

  getGlobalWarningL10nIds(type) {
    const WARNING_TYPE_TO_L10NID_MAPPING = {
      "safe-mode": {
        messageId: "extensions-warning-safe-mode3",
      },
      "update-security": {
        messageId: "extensions-warning-update-security2",
        buttonId: "extensions-warning-update-security-button",
      },
      "check-compatibility": {
        messageId: "extensions-warning-check-compatibility2",
        buttonId: "extensions-warning-check-compatibility-button",
      },
      "imported-addons": {
        messageId: "extensions-warning-imported-addons2",
        buttonId: "extensions-warning-imported-addons-button",
      },
    };

    return WARNING_TYPE_TO_L10NID_MAPPING[type];
  }

  removeWarning() {
    if (this.globalWarning) {
      this.globalWarning.remove();
      this.globalWarning = null;
    }
  }

  handleEvent(e) {
    if (e.type === "click") {
      switch (e.target.getAttribute("action")) {
        case "update-security":
          AddonManager.checkUpdateSecurity = true;
          break;
        case "check-compatibility":
          AddonManager.checkCompatibility = true;
          break;
        case "imported-addons":
          AMBrowserExtensionsImport.completeInstalls();
          break;
      }
    }
  }

  /**
   * AddonManager listener events.
   */

  onCompatibilityModeChanged() {
    this.refresh();
  }

  onCheckUpdateSecurityChanged() {
    this.refresh();
  }

  onBrowserExtensionsImportChanged() {
    this.refresh();
  }
}
customElements.define("global-warnings", GlobalWarnings);
