/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * TieShields toolbar button + panel.
 *
 * Registered as a customizable widget (see CustomizableWidgets);
 * the panel itself is built per window in onBuild so no static
 * panelview markup has to live in browser.xhtml. All state goes
 * through TieShieldsStore, counts through TieShieldsStats.
 */

import {
  TieShieldsStore,
  TIESHIELDS_CHANGED_TOPIC,
} from "moz-src:///browser/components/tieshields/TieShieldsStore.sys.mjs";
import { TieShieldsStats } from "moz-src:///browser/components/tieshields/TieShieldsStats.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  CustomizableUI:
    "moz-src:///browser/components/customizableui/CustomizableUI.sys.mjs",
});

const GLOBAL_TOGGLES = [
  // [element id suffix, l10n id, prefs set together]
  [
    "gpc",
    "tieshields-global-gpc",
    ["privacy.globalprivacycontrol.enabled"],
  ],
  [
    "query",
    "tieshields-global-query-stripping",
    [
      "privacy.query_stripping.enabled",
      "privacy.query_stripping.enabled.pbmode",
    ],
  ],
  [
    "https-strict",
    "tieshields-global-https-strict",
    ["dom.security.https_only_mode"],
  ],
  [
    "referrer",
    "tieshields-global-referrer",
    ["network.http.referer.disallowCrossSiteRelaxingDefault.top_navigation"],
  ],
  [
    "native-engine",
    "tieshields-global-native-engine",
    ["privacy.trackingprotection.content.protection.enabled"],
  ],
];

function el(doc, name, attrs = {}) {
  let node = doc.createXULElement(name);
  for (let [key, value] of Object.entries(attrs)) {
    node.setAttribute(key, value);
  }
  return node;
}

function labelled(doc, name, l10nId, attrs = {}) {
  let node = el(doc, name, attrs);
  doc.l10n.setAttributes(node, l10nId);
  return node;
}

function menuList(doc, id, options) {
  let list = el(doc, "menulist", { id });
  let popup = el(doc, "menupopup");
  for (let [value, l10nId] of options) {
    popup.appendChild(labelled(doc, "menuitem", l10nId, { value }));
  }
  list.appendChild(popup);
  return list;
}

function buildPanel(doc, win) {
  let panel = el(doc, "panel", {
    id: "tieshields-panel",
    type: "arrow",
    role: "group",
    "aria-label": "TieShields",
  });
  let body = el(doc, "vbox", { style: "padding: 12px; min-width: 300px;" });
  panel.appendChild(body);

  let title = labelled(doc, "label", "tieshields-panel-title", {
    style: "font-weight: bold; font-size: 1.1em;",
  });
  let siteLabel = el(doc, "label", { id: "tieshields-site" });
  let countLabel = el(doc, "label", { id: "tieshields-count" });
  let enabledBox = labelled(doc, "checkbox", "tieshields-site-enabled", {
    id: "tieshields-enabled",
  });
  let presetList = menuList(doc, "tieshields-preset", [
    ["standard", "tieshields-preset-standard"],
    ["aggressive", "tieshields-preset-aggressive"],
    ["off", "tieshields-preset-off"],
  ]);
  let cookieList = menuList(doc, "tieshields-cookies", [
    ["default", "tieshields-cookies-default"],
    ["block-third", "tieshields-cookies-block-third"],
    ["block-all", "tieshields-cookies-block-all"],
    ["allow-all", "tieshields-cookies-allow-all"],
  ]);
  let httpsList = menuList(doc, "tieshields-https", [
    ["default", "tieshields-https-default"],
    ["upgrade", "tieshields-https-upgrade"],
    ["strict", "tieshields-https-strict"],
    ["dont-upgrade", "tieshields-https-dont-upgrade"],
  ]);
  let pauseButton = labelled(doc, "button", "tieshields-pause", {
    id: "tieshields-pause",
  });
  let reloadButton = labelled(doc, "button", "tieshields-reload", {
    id: "tieshields-reload",
    hidden: "true",
  });
  let settingsButton = labelled(doc, "button", "tieshields-open-settings", {
    id: "tieshields-settings",
  });

  body.append(
    title,
    siteLabel,
    countLabel,
    enabledBox,
    labelled(doc, "label", "tieshields-preset-label"),
    presetList,
    labelled(doc, "label", "tieshields-cookies-label"),
    cookieList,
    labelled(doc, "label", "tieshields-https-label"),
    httpsList,
    pauseButton,
    reloadButton,
    el(doc, "separator"),
    labelled(doc, "label", "tieshields-global-label", {
      style: "font-weight: bold;",
    })
  );
  let globalBoxes = {};
  for (let [suffix, l10nId] of GLOBAL_TOGGLES) {
    let box = labelled(doc, "checkbox", l10nId, {
      id: `tieshields-global-${suffix}`,
    });
    globalBoxes[suffix] = box;
    body.appendChild(box);
  }
  body.appendChild(settingsButton);

  let currentSite = () =>
    TieShieldsStore.siteKeyForURI(win.gBrowser.currentURI);

  let refresh = () => {
    let browser = win.gBrowser.selectedBrowser;
    let entry = TieShieldsStore.getForURI(win.gBrowser.currentURI);
    siteLabel.value = entry.site || win.gBrowser.currentURI.spec;
    let counts = TieShieldsStats.countsForBrowser(browser);
    doc.l10n.setAttributes(countLabel, "tieshields-blocked-count", {
      count: counts.total,
    });
    let usable = !!entry.site;
    for (let node of [enabledBox, presetList, cookieList, httpsList, pauseButton]) {
      node.disabled = !usable;
    }
    enabledBox.checked = entry.effectiveEnabled;
    presetList.value = entry.preset;
    cookieList.value = entry.cookies;
    httpsList.value = entry.https;
    for (let [suffix, , prefs] of GLOBAL_TOGGLES) {
      globalBoxes[suffix].checked = Services.prefs.getBoolPref(prefs[0], false);
    }
  };

  let applySiteUpdate = update => {
    let site = currentSite();
    if (!site) {
      return;
    }
    TieShieldsStore.setForSite(site, update, "panel");
    TieShieldsStore.applyToBrowser(win.gBrowser.selectedBrowser);
    reloadButton.hidden = false;
    refresh();
  };

  enabledBox.addEventListener("command", () =>
    applySiteUpdate({
      enabled: enabledBox.checked,
      preset: enabledBox.checked ? "standard" : "off",
      pausedUntil: 0,
    })
  );
  presetList.addEventListener("command", () =>
    applySiteUpdate({ preset: presetList.value })
  );
  cookieList.addEventListener("command", () =>
    applySiteUpdate({ cookies: cookieList.value })
  );
  httpsList.addEventListener("command", () =>
    applySiteUpdate({ https: httpsList.value })
  );
  pauseButton.addEventListener("command", () =>
    applySiteUpdate({ pausedUntil: Date.now() + 10 * 60 * 1000 })
  );
  reloadButton.addEventListener("command", () => {
    panel.hidePopup();
    win.gBrowser.reload();
  });
  settingsButton.addEventListener("command", () => {
    panel.hidePopup();
    win.openPreferences("privacy");
  });
  for (let [suffix, , prefs] of GLOBAL_TOGGLES) {
    globalBoxes[suffix].addEventListener("command", () => {
      for (let pref of prefs) {
        Services.prefs.setBoolPref(pref, globalBoxes[suffix].checked);
      }
    });
  }
  panel.addEventListener("popupshowing", () => {
    reloadButton.hidden = true;
    refresh();
  });
  return panel;
}

export const TieShieldsWidget = {
  id: "tieshields-button",
  l10nId: "toolbar-button-tieshields",
  type: "custom",
  defaultArea: "nav-bar",
  onBuild(aDocument) {
    let win = aDocument.defaultView;
    let node = el(aDocument, "toolbarbutton", {
      id: this.id,
      class: "toolbarbutton-1 chromeclass-toolbar-additional",
    });
    aDocument.l10n.setAttributes(node, "toolbar-button-tieshields");

    let panel = buildPanel(aDocument, win);
    (aDocument.getElementById("mainPopupSet") || aDocument.documentElement)
      .appendChild(panel);

    let updateButtonState = () => {
      let entry = TieShieldsStore.getForURI(win.gBrowser.currentURI);
      node.toggleAttribute(
        "data-tieshields-off",
        !!entry.site && !entry.effectiveEnabled
      );
    };
    node.addEventListener("command", () => {
      if (panel.state == "open") {
        panel.hidePopup();
      } else {
        panel.openPopup(node, "after_end", 0, 0, false, false);
      }
    });

    let progressListener = {
      onLocationChange(browser, webProgress) {
        if (webProgress.isTopLevel) {
          TieShieldsStats.resetExternal(browser);
          updateButtonState();
        }
      },
      onContentBlockingEvent() {
        updateButtonState();
      },
    };
    win.gBrowser.addTabsProgressListener(progressListener);
    win.addEventListener("TabSelect", updateButtonState);
    let observer = { observe: () => updateButtonState() };
    Services.obs.addObserver(observer, TIESHIELDS_CHANGED_TOPIC);
    updateButtonState();

    let widgetListener = {
      onWidgetInstanceRemoved: (aWidgetId, aDoc) => {
        if (aWidgetId != this.id || aDoc != aDocument) {
          return;
        }
        lazy.CustomizableUI.removeListener(widgetListener);
        win.gBrowser.removeTabsProgressListener(progressListener);
        win.removeEventListener("TabSelect", updateButtonState);
        Services.obs.removeObserver(observer, TIESHIELDS_CHANGED_TOPIC);
        panel.remove();
      },
    };
    lazy.CustomizableUI.addListener(widgetListener);
    return node;
  },
};
