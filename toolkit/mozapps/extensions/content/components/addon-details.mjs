/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import {
  AboutAddonsHTMLElement,
  formatUTMParams,
  getOptionsType,
  getUpdateInstall,
  hasPermission,
  isAddonOptionsUIAllowed,
  isAllowedInPrivateBrowsing,
  nl2br,
} from "../aboutaddons-utils.mjs";
import { gViewController } from "../view-controller.mjs";

const { AddonManager } = ChromeUtils.importESModule(
  "resource://gre/modules/AddonManager.sys.mjs"
);
const { TieFoxSpecialExtensions } = ChromeUtils.importESModule(
  "resource://gre/modules/addons/TieFoxSpecialExtensions.sys.mjs"
);

const { XPCOMUtils } = ChromeUtils.importESModule(
  "resource://gre/modules/XPCOMUtils.sys.mjs"
);
const lazy = {};
XPCOMUtils.defineLazyPreferenceGetter(
  lazy,
  "DATA_COLLECTION_PERMISSIONS_ENABLED",
  "extensions.dataCollectionPermissions.enabled",
  false
);

export class AddonDetails extends AboutAddonsHTMLElement {
  static get markup() {
    return `
      <template>
        <button-group class="tab-group">
          <button
            is="named-deck-button"
            deck="details-deck"
            name="details"
            data-l10n-id="details-addon-button"
            class="tab-button ghost-button"
          ></button>
          <button
            is="named-deck-button"
            deck="details-deck"
            name="preferences"
            data-l10n-id="preferences-addon-button"
            class="tab-button ghost-button"
          ></button>
          <button
            is="named-deck-button"
            deck="details-deck"
            name="permissions"
            data-l10n-id="permissions-addon-button"
            class="tab-button ghost-button"
          ></button>
          <button
            is="named-deck-button"
            deck="details-deck"
            name="release-notes"
            data-l10n-id="release-notes-addon-button"
            class="tab-button ghost-button"
          ></button>
        </button-group>
        <named-deck id="details-deck" is-tabbed>
          <section name="details">
            <div class="addon-detail-description-wrapper">
              <div class="addon-detail-description"></div>
              <button
                class="button-link addon-detail-description-toggle"
                data-l10n-id="addon-detail-description-expand"
                hidden
              ></button>
            </div>
            <div class="addon-detail-contribute">
              <label data-l10n-id="detail-contributions-description"></label>
              <button
                class="addon-detail-contribute-button"
                action="contribute"
                data-l10n-id="detail-contributions-button"
                data-l10n-attrs="accesskey"
              ></button>
            </div>
            <div class="addon-detail-sitepermissions">
              <addon-sitepermissions-list></addon-sitepermissions-list>
            </div>
            <div class="addon-detail-mlmodel">
              <addon-mlmodel-details></addon-mlmodel-details>
            </div>
            <div
              class="addon-detail-row addon-detail-row-updates"
              role="group"
              data-l10n-id="addon-detail-group-label-updates"
            >
              <span data-l10n-id="addon-detail-updates-label"></span>
              <div class="addon-detail-actions">
                <button
                  class="button-link"
                  data-l10n-id="addon-detail-update-check-label"
                  action="update-check"
                  hidden
                ></button>
                <label class="radio-container-with-text">
                  <input type="radio" name="autoupdate" value="1" />
                  <span
                    data-l10n-id="addon-detail-updates-radio-default"
                  ></span>
                </label>
                <label class="radio-container-with-text">
                  <input type="radio" name="autoupdate" value="2" />
                  <span data-l10n-id="addon-detail-updates-radio-on"></span>
                </label>
                <label class="radio-container-with-text">
                  <input type="radio" name="autoupdate" value="0" />
                  <span data-l10n-id="addon-detail-updates-radio-off"></span>
                </label>
              </div>
            </div>
            <div
              class="addon-detail-row addon-detail-row-has-help addon-detail-row-private-browsing"
              role="group"
              data-l10n-id="addon-detail-group-label-private-browsing"
              hidden
            >
              <span data-l10n-id="detail-private-browsing-label"></span>
              <div class="addon-detail-actions">
                <label class="radio-container-with-text">
                  <input type="radio" name="private-browsing" value="1" />
                  <span
                    data-l10n-id="addon-detail-private-browsing-allow"
                  ></span>
                </label>
                <label class="radio-container-with-text">
                  <input type="radio" name="private-browsing" value="0" />
                  <span
                    data-l10n-id="addon-detail-private-browsing-disallow"
                  ></span>
                </label>
              </div>
            </div>
            <div
              class="addon-detail-row addon-detail-help-row"
              data-l10n-id="addon-detail-private-browsing-help"
              hidden
            >
              <a
                is="moz-support-link"
                support-page="extensions-pb"
                data-l10n-name="learn-more"
              ></a>
            </div>
            <div
              class="addon-detail-row addon-detail-row-has-help addon-detail-row-private-browsing-disallowed"
              hidden
            >
              <label
                data-l10n-id="detail-private-disallowed-label"
              ></label>
            </div>
            <div
              class="addon-detail-row addon-detail-help-row"
              data-l10n-id="detail-private-disallowed-description2"
              hidden
            >
              <a
                is="moz-support-link"
                data-l10n-name="learn-more"
                support-page="extensions-pb"
              ></a>
            </div>
            <div
              class="addon-detail-row addon-detail-row-has-help addon-detail-row-private-browsing-required"
              hidden
            >
              <label
                class="learn-more-label-link"
                data-l10n-id="detail-private-required-label"
              ></label>
            </div>
            <div
              class="addon-detail-row addon-detail-help-row"
              data-l10n-id="detail-private-required-description2"
              hidden
            >
              <a
                is="moz-support-link"
                data-l10n-name="learn-more"
                support-page="extensions-pb"
              ></a>
            </div>
            <div
              class="addon-detail-row addon-detail-row-has-help addon-detail-row-quarantined-domains"
              role="group"
              data-l10n-id="addon-detail-group-label-quarantined-domains"
              hidden
            >
              <span
                data-l10n-id="addon-detail-quarantined-domains-label"
              ></span>
              <div class="addon-detail-actions">
                <label class="radio-container-with-text">
                  <input
                    type="radio"
                    name="quarantined-domains-user-allowed"
                    value="1"
                  />
                  <span
                    data-l10n-id="addon-detail-quarantined-domains-allow"
                  ></span>
                </label>
                <label class="radio-container-with-text">
                  <input
                    type="radio"
                    name="quarantined-domains-user-allowed"
                    value="0"
                  />
                  <span
                    data-l10n-id="addon-detail-quarantined-domains-disallow"
                  ></span>
                </label>
              </div>
            </div>
            <div class="addon-detail-row addon-detail-help-row" hidden>
              <span
                data-l10n-id="addon-detail-quarantined-domains-help"
              ></span>
              <a
                is="moz-support-link"
                support-page="quarantined-domains"
              ></a>
            </div>
            <div class="addon-detail-row addon-detail-row-author">
              <label data-l10n-id="addon-detail-author-label"></label>
              <a target="_blank"></a>
            </div>
            <div class="addon-detail-row addon-detail-row-version">
              <label data-l10n-id="addon-detail-version-label"></label>
            </div>
            <div class="addon-detail-row addon-detail-row-lastUpdated">
              <label data-l10n-id="addon-detail-last-updated-label"></label>
            </div>
            <div class="addon-detail-row addon-detail-row-homepage">
              <label data-l10n-id="addon-detail-homepage-label"></label>
              <!-- URLs should always be displayed as LTR. -->
              <a target="_blank" dir="ltr"></a>
            </div>
            <div class="addon-detail-row addon-detail-row-tiefox-special" hidden>
              <label>TieFox 特別枠</label>
              <div class="addon-detail-actions">
                <span class="tiefox-special-status"></span>
                <button
                  class="button-link tiefox-special-toggle"
                  type="button"
                ></button>
                <button
                  class="button-link tiefox-special-revoke"
                  type="button"
                  hidden
                >特別枠を取り消す</button>
              </div>
            </div>
            <div class="addon-detail-row addon-detail-row-rating">
              <label data-l10n-id="addon-detail-rating-label"></label>
              <div class="addon-detail-rating">
                <moz-five-star></moz-five-star>
                <a target="_blank"></a>
              </div>
            </div>
          </section>
          <inline-options-browser name="preferences"></inline-options-browser>
          <addon-permissions-list name="permissions"></addon-permissions-list>
          <update-release-notes name="release-notes"></update-release-notes>
        </named-deck>
      </template>
    `;
  }

  connectedCallback() {
    if (!this.children.length) {
      this.render();
    }
    this.deck.addEventListener("view-changed", this);
    this.descriptionShowMoreButton.addEventListener("click", this);
  }

  disconnectedCallback() {
    this.inlineOptions.destroyBrowser();
    this.deck.removeEventListener("view-changed", this);
    this.descriptionShowMoreButton.removeEventListener("click", this);
  }

  handleEvent(e) {
    if (e.type == "view-changed" && e.target == this.deck) {
      switch (this.deck.selectedViewName) {
        case "release-notes": {
          let releaseNotes = this.querySelector("update-release-notes");
          let uri = this.releaseNotesUri;
          if (uri) {
            releaseNotes.loadForUri(uri);
          }
          break;
        }
        case "preferences":
          if (getOptionsType(this.addon) == "inline") {
            this.inlineOptions.ensureBrowserCreated();
          }
          break;
      }

      // When a details view is rendered again, the default details view is
      // unconditionally shown. So if any other tab is selected, do not save
      // the current scroll offset, but start at the top of the page instead.
      gViewController.scrollOffsets.canRestore =
        this.deck.selectedViewName === "details";
    } else if (
      e.type == "click" &&
      e.target == this.descriptionShowMoreButton
    ) {
      this.toggleDescription();
    }
  }

  onInstalled() {
    let policy = WebExtensionPolicy.getByID(this.addon.id);
    let extension = policy && policy.extension;
    if (extension && extension.startupReason === "ADDON_UPGRADE") {
      // Ensure the options browser is recreated when a new version starts.
      this.extensionShutdown();
      this.extensionStartup();
    }
  }

  onDisabled() {
    this.extensionShutdown();
  }

  onEnabled() {
    this.extensionStartup();
  }

  extensionShutdown() {
    this.inlineOptions.destroyBrowser();
  }

  extensionStartup() {
    if (this.deck.selectedViewName === "preferences") {
      this.inlineOptions.ensureBrowserCreated();
    }
  }

  toggleDescription() {
    this.descriptionCollapsed = !this.descriptionCollapsed;

    this.descriptionWrapper.classList.toggle(
      "addon-detail-description-collapse",
      this.descriptionCollapsed
    );

    this.descriptionShowMoreButton.hidden = false;
    document.l10n.setAttributes(
      this.descriptionShowMoreButton,
      this.descriptionCollapsed
        ? "addon-detail-description-expand"
        : "addon-detail-description-collapse"
    );
  }

  get releaseNotesUri() {
    let { releaseNotesURI } = getUpdateInstall(this.addon) || this.addon;
    return releaseNotesURI;
  }

  setAddon(addon) {
    this.addon = addon;
  }

  update() {
    let { addon } = this;

    // TieFox: keep signature/special-frame status fresh on updates.
    if (this.querySelector(".addon-detail-row-tiefox-special")) {
      this.renderTieFoxSpecial();
    }

    // Hide tab buttons that won't have any content.
    let getButtonByName = name =>
      this.tabGroup.querySelector(`[name="${name}"]`);
    let permsBtn = getButtonByName("permissions");
    permsBtn.hidden = addon.type != "extension";
    let notesBtn = getButtonByName("release-notes");
    notesBtn.hidden = !this.releaseNotesUri;
    let prefsBtn = getButtonByName("preferences");
    prefsBtn.hidden = getOptionsType(addon) !== "inline";
    if (prefsBtn.hidden) {
      if (this.deck.selectedViewName === "preferences") {
        this.deck.selectedViewName = "details";
      }
    } else {
      isAddonOptionsUIAllowed(addon).then(allowed => {
        prefsBtn.hidden = !allowed;
      });
    }

    // Override the deck button string when the feature is enabled, which isn't
    // the case by default for now.
    if (lazy.DATA_COLLECTION_PERMISSIONS_ENABLED) {
      permsBtn.setAttribute("data-l10n-id", "permissions-data-addon-button");
    }

    // Hide the tab group if "details" is the only visible button.
    let tabGroupButtons = this.tabGroup.querySelectorAll(".tab-button");
    this.tabGroup.hidden = Array.from(tabGroupButtons).every(button => {
      return button.name == "details" || button.hidden;
    });

    // Show the update check button if necessary. The button might not exist if
    // the add-on doesn't support updates.
    let updateButton = this.querySelector('[action="update-check"]');
    if (updateButton) {
      updateButton.hidden =
        this.addon.updateInstall || AddonManager.shouldAutoUpdate(this.addon);
    }

    // Set the value for auto updates.
    let inputs = this.querySelectorAll(".addon-detail-row-updates input");
    for (let input of inputs) {
      input.checked = input.value == addon.applyBackgroundUpdates;
    }
  }

  renderDescription(addon) {
    this.descriptionWrapper = this.querySelector(
      ".addon-detail-description-wrapper"
    );
    this.descriptionContents = this.querySelector(".addon-detail-description");
    this.descriptionShowMoreButton = this.querySelector(
      ".addon-detail-description-toggle"
    );

    if (addon.getFullDescription) {
      this.descriptionContents.appendChild(addon.getFullDescription(document));
    } else if (addon.fullDescription) {
      this.descriptionContents.appendChild(nl2br(addon.fullDescription));
    }

    this.descriptionCollapsed = false;

    requestAnimationFrame(() => {
      const remSize = parseFloat(
        getComputedStyle(document.documentElement).fontSize
      );
      const { height } = this.descriptionContents.getBoundingClientRect();

      // collapse description if there are too many lines,i.e. height > (20 rem)
      if (height > 20 * remSize) {
        this.toggleDescription();
      }
    });
  }

  updateQuarantinedDomainsUserAllowed() {
    const { addon } = this;
    let quarantinedDomainsUserAllowedRow = this.querySelector(
      ".addon-detail-row-quarantined-domains"
    );
    if (addon.canChangeQuarantineIgnored) {
      quarantinedDomainsUserAllowedRow.hidden = false;
      quarantinedDomainsUserAllowedRow.nextElementSibling.hidden = false;
      quarantinedDomainsUserAllowedRow.querySelector(
        `[value="${addon.quarantineIgnoredByUser ? 1 : 0}"]`
      ).checked = true;
    } else {
      quarantinedDomainsUserAllowedRow.hidden = true;
      quarantinedDomainsUserAllowedRow.nextElementSibling.hidden = true;
    }
  }

  async render() {
    let { addon } = this;
    if (!addon) {
      throw new Error("addon-details must be initialized by setAddon");
    }

    this.textContent = "";
    this.appendChild(AddonDetails.fragment);

    this.deck = this.querySelector("named-deck");
    this.tabGroup = this.querySelector(".tab-group");

    // Set the add-on for the permissions section.
    this.permissionsList = this.querySelector("addon-permissions-list");
    this.permissionsList.setAddon(addon);

    // Set the add-on for the sitepermissions section.
    this.sitePermissionsList = this.querySelector("addon-sitepermissions-list");
    if (addon.type == "sitepermission") {
      this.sitePermissionsList.setAddon(addon);
    }
    this.querySelector(".addon-detail-sitepermissions").hidden =
      addon.type !== "sitepermission";

    // Set the add-on for the mlmodel details.
    if (addon.type == "mlmodel") {
      this.mlModelDetails = this.querySelector("addon-mlmodel-details");
      this.mlModelDetails.setAddon(addon);
      this.querySelector(".addon-detail-mlmodel").hidden = false;
    }

    // Set the add-on for the preferences section.
    this.inlineOptions = this.querySelector("inline-options-browser");
    this.inlineOptions.setAddon(addon);

    // Full description.
    this.renderDescription(addon);
    this.querySelector(".addon-detail-contribute").hidden =
      !addon.contributionURL;
    this.querySelector(".addon-detail-row-updates").hidden =
      !hasPermission(addon, "upgrade") ||
      addon.isApplyBackgroundUpdatesControlledByPolicies;

    if (addon.type != "extension") {
      // Don't show any private browsing related section for non-extension
      // addon types, because not relevant or they are either always allowed
      // (e.g. static themes).
      //
      // TODO(Bug 1799090): introduce ad-hoc UI for "sitepermission" addon type.
    } else if (addon.incognito == "not_allowed") {
      let pbRowNotAllowed = this.querySelector(
        ".addon-detail-row-private-browsing-disallowed"
      );
      pbRowNotAllowed.hidden = false;
      pbRowNotAllowed.nextElementSibling.hidden = false;
    } else if (!hasPermission(addon, "change-privatebrowsing")) {
      let pbRowRequired = this.querySelector(
        ".addon-detail-row-private-browsing-required"
      );
      pbRowRequired.hidden = false;
      pbRowRequired.nextElementSibling.hidden = false;
    } else {
      let pbRow = this.querySelector(".addon-detail-row-private-browsing");
      pbRow.hidden = false;
      pbRow.nextElementSibling.hidden = false;
      let isAllowed = await isAllowedInPrivateBrowsing(addon);
      pbRow.querySelector(`[value="${isAllowed ? 1 : 0}"]`).checked = true;
    }

    this.updateQuarantinedDomainsUserAllowed();

    // Author.
    let creatorRow = this.querySelector(".addon-detail-row-author");
    if (addon.creator) {
      let link = creatorRow.querySelector("a");
      link.hidden = !addon.creator.url;
      if (link.hidden) {
        creatorRow.appendChild(new Text(addon.creator.name));
      } else {
        link.href = formatUTMParams(
          "addons-manager-user-profile-link",
          addon.creator.url
        );
        link.target = "_blank";
        link.textContent = addon.creator.name;
      }
    } else {
      creatorRow.hidden = true;
    }

    // Version. Don't show a version for LWTs.
    let version = this.querySelector(".addon-detail-row-version");
    if (addon.version && !/@personas\.mozilla\.org/.test(addon.id)) {
      version.appendChild(new Text(addon.version));
    } else {
      version.hidden = true;
    }

    // Last updated.
    let updateDate = this.querySelector(".addon-detail-row-lastUpdated");
    if (addon.updateDate) {
      let lastUpdated = addon.updateDate.toLocaleDateString(undefined, {
        year: "numeric",
        month: "long",
        day: "numeric",
      });
      updateDate.appendChild(new Text(lastUpdated));
    } else {
      updateDate.hidden = true;
    }

    // Homepage.
    let homepageRow = this.querySelector(".addon-detail-row-homepage");
    if (addon.homepageURL) {
      let homepageURL = homepageRow.querySelector("a");
      homepageURL.href = addon.homepageURL;
      homepageURL.textContent = addon.homepageURL;
    } else {
      homepageRow.hidden = true;
    }

    // Rating.
    let ratingRow = this.querySelector(".addon-detail-row-rating");
    if (addon.reviewURL) {
      ratingRow.querySelector("moz-five-star").rating = addon.averageRating;
      let reviews = ratingRow.querySelector("a");
      reviews.href = formatUTMParams(
        "addons-manager-reviews-link",
        addon.reviewURL
      );
      document.l10n.setAttributes(reviews, "addon-detail-reviews-link", {
        numberOfReviews: addon.reviewCount,
      });
    } else {
      ratingRow.hidden = true;
    }

    this.renderTieFoxSpecial();

    this.update();
  }

  // TieFox: signature state display + special-frame (特別枠) consent.
  // Entry requires all three: manifest self-declaration
  // (browser_specific_settings.tiefox.special_extension: true),
  // explicit consent here, and OS authentication (PC password /
  // Windows Hello / Touch ID). Strings are hardcoded Japanese for
  // Phase 1; move to Fluent when the TieFox locale work covers
  // about:addons.
  renderTieFoxSpecial() {
    let { addon } = this;
    let row = this.querySelector(".addon-detail-row-tiefox-special");
    // TieFox (BUGCHECK15-15): an existing grant record must always
    // keep its revoke UI reachable, even if the add-on later became
    // built-in/system or its ID is no longer grantable. Only the
    // grant path is restricted to grantable non-built-in extensions.
    let existingEntry = TieFoxSpecialExtensions.getEntry(addon.id);
    if (
      addon.type !== "extension" ||
      (!existingEntry &&
        !addon.isBuiltin &&
        (addon.isSystem ||
          !TieFoxSpecialExtensions.isGrantableId(addon.id)))
    ) {
      row.hidden = true;
      return;
    }
    row.hidden = false;

    let signedLabel = addon.isBuiltin
      ? "TieFox標準搭載（組み込み・署名不要）"
      : addon.signedState === AddonManager.SIGNEDSTATE_PRIVILEGED
        ? "特権署名あり"
        : addon.signedState === AddonManager.SIGNEDSTATE_SYSTEM
          ? "システム署名あり"
          : addon.signedState >= AddonManager.SIGNEDSTATE_SIGNED
            ? "署名あり"
            : "署名なし（TieFoxでは恒常導入できます）";

    // Identity bound to the grant is the raw manifest identity
    // captured at install time, not localized/repository strings.
    let declared = addon.tiefoxSpecial?.declared === true;
    let identity = {
      declared,
      purpose: addon.tiefoxSpecial?.purpose || "",
      name: addon.tiefoxSpecial?.name ?? null,
      creator: addon.tiefoxSpecial?.creator ?? null,
      version: addon.version,
      signedState: addon.signedState ?? null,
    };
    let entry = TieFoxSpecialExtensions.getEntry(addon.id);
    let active = TieFoxSpecialExtensions.isSpecialExtension(
      addon.id,
      identity
    );

    let status = row.querySelector(".tiefox-special-status");
    if (addon.isBuiltin && !existingEntry) {
      status.textContent =
        `${signedLabel} / この拡張はブラウザ本体と一緒に更新され、` +
        "削除はできません（無効化はできます）。" +
        "同じIDのXPIを導入して上書きすることもできません。" +
        "特別枠への同意は不要です（組み込みとして動作します）。";
    } else if (active) {
      status.textContent =
        `${signedLabel} / 特別枠：有効（${entry.name} ${entry.version}` +
        `${entry.creator ? "、作者 " + entry.creator : ""}、` +
        `${entry.grantedAt} に同意＋OS認証）。` +
        TieFoxSpecialExtensions.WARNING_JA;
    } else if (!declared) {
      status.textContent =
        `${signedLabel} / 特別枠：無効。この拡張はmanifestで` +
        "「特別な拡張機能」と宣言していないため、特別枠には" +
        "入れられません（browser_specific_settings.tiefox." +
        "special_extension: true が必要です）。" +
        (entry
          ? "過去の同意記録がありますが、宣言が無い間は無効です。"
          : "") +
        TieFoxSpecialExtensions.WARNING_JA;
    } else if (entry) {
      status.textContent =
        `${signedLabel} / 特別枠：宣言あり・同意記録ありですが現在は無効です` +
        "（マスタースイッチOFF、名前・作者・バージョン・署名状態・" +
        "宣言目的が同意時と違う、または旧形式の同意のため、" +
        "再同意＋PCのパスワード（OS認証）が必要です）。" +
        TieFoxSpecialExtensions.WARNING_JA;
    } else {
      status.textContent =
        `${signedLabel} / 特別枠：無効（manifestで特別な拡張機能と` +
        "宣言済み。入れるには同意＋PCのパスワード（OS認証）が必須です）。" +
        TieFoxSpecialExtensions.WARNING_JA;
    }

    let button = row.querySelector(".tiefox-special-toggle");
    let revokeButton = row.querySelector(".tiefox-special-revoke");
    revokeButton.hidden = !entry || active;
    revokeButton.onclick = () => {
      TieFoxSpecialExtensions.revoke(addon.id);
      this.renderTieFoxSpecial();
      this.offerTieFoxRestart(
        "特別枠を取り消しました。特権を完全に外すには再起動が必要です。"
      );
    };

    if (active) {
      button.hidden = false;
      button.textContent = "特別枠を取り消す";
    } else if (
      declared &&
      !addon.isBuiltin &&
      !addon.isSystem &&
      TieFoxSpecialExtensions.isGrantableId(addon.id)
    ) {
      button.hidden = false;
      button.textContent = entry
        ? "再同意して特別枠に入れる…（OS認証必須）"
        : "特別枠に入れる…（OS認証必須）";
    } else {
      button.hidden = true;
    }

    button.onclick = async () => {
      if (active) {
        // Revoking is a safety action: no OS authentication needed.
        TieFoxSpecialExtensions.revoke(addon.id);
        this.renderTieFoxSpecial();
        this.offerTieFoxRestart(
          "特別枠を取り消しました。特権を完全に外すには再起動が必要です。"
        );
        return;
      }
      let message =
        TieFoxSpecialExtensions.WARNING_JA +
        "\n\nこの拡張を TieFox の特別枠に入れますか？\n\n" +
        `名前（表示）: ${addon.name}\n` +
        `名前（manifest・同意対象）: ${identity.name || "(不明)"}\n` +
        `作者（表示）: ${addon.creator?.name || "(不明)"}\n` +
        `作者（manifest・同意対象）: ${identity.creator || "(不明)"}\n` +
        `ID: ${addon.id}\n` +
        `バージョン: ${identity.version}\n` +
        `署名: ${signedLabel}\n` +
        "manifest宣言: browser_specific_settings.tiefox." +
        "special_extension: true\n" +
        (identity.purpose
          ? `宣言された目的: ${identity.purpose}\n`
          : "") +
        "\n特別枠の拡張は experiment_apis の親スクリプトが chrome 特権で" +
        "動き、ブラウザのUI・設定（pref）・ファイル・ウィンドウ/タブ・" +
        "エンジン内部（Services / ChromeUtils / XPCOM）まで好き放題" +
        "触れる全権限を持ちます。特権権限セットも解禁されます。" +
        "これは任意のプログラムを実行させるのと同じ危険さで、" +
        "サンドボックスはありません。署名なし拡張は作者を認証できないため、" +
        "同じID・名前・作者・バージョン・署名状態を名乗る別物と" +
        "区別できません。更新や identity の変化で特権は自動で外れ、" +
        "再同意＋OS認証が必要になります。\n\n" +
        "出所を信頼できる拡張だけに同意してください。" +
        "同意のあと、PCのパスワード（Windows Hello / Touch ID 等の" +
        "OS認証）を求めます。認証できない場合は特別枠に入りません。";
      if (!Services.prompt.confirm(window, "TieFox 特別枠の同意", message)) {
        return;
      }
      let osAuth;
      try {
        osAuth = await TieFoxSpecialExtensions.authenticateOSUser(
          window,
          `「${addon.name}」を TieFox の特別枠（全権限）に入れるため、` +
            "PCのパスワードで本人確認してください。" +
            "必要な人以外は触らないでください。"
        );
      } catch (e) {
        Services.prompt.alert(
          window,
          "TieFox 特別枠",
          String(e?.message || e)
        );
        return;
      }
      try {
        TieFoxSpecialExtensions.grant({
          id: addon.id,
          ...identity,
          osAuth,
        });
      } catch (e) {
        Services.prompt.alert(
          window,
          "TieFox 特別枠",
          String(e?.message || e)
        );
        return;
      }
      this.renderTieFoxSpecial();
      this.offerTieFoxRestart(
        "特別枠に入れました。特権APIを有効にするには再起動が必要です。"
      );
    };
  }

  offerTieFoxRestart(message) {
    if (
      Services.prompt.confirm(
        window,
        "TieFox 特別枠",
        message + "\n\n今すぐ再起動しますか？"
      )
    ) {
      Services.startup.quit(
        Ci.nsIAppStartup.eAttemptQuit | Ci.nsIAppStartup.eRestart
      );
    }
  }

  showPrefs() {
    if (getOptionsType(this.addon) == "inline") {
      this.deck.selectedViewName = "preferences";
      this.inlineOptions.ensureBrowserCreated();
    }
  }
}
customElements.define("addon-details", AddonDetails);
