/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * TieShields urlbar button + panel.
 *
 * The UI is a Gecko reimplementation of the Brave Shields panel
 * (brave-core, MPL-2.0: components/brave_shields/resources/panel_new,
 * served by browser/ui/webui/brave_shields/shields_panel_ui.cc).
 * Layout, item order, state transitions and metrics follow that
 * implementation; no Brave code or assets are copied. In particular:
 *
 *  - The button lives at the right end of the address bar (a pinned
 *    page action inserted before the bookmark star), like Brave's
 *    lion icon, not in the toolbar / extensions area.
 *  - The panel is a 388px-wide bubble anchored under that button
 *    (BravePageInfoBubbleView::kMinBubbleWidth), height follows the
 *    content, capped like panel_new's app.style (window height - 112).
 *  - Main card: site icon in a circle, host, "Shields up/down for
 *    this site" status and a large toggle; below it either the
 *    blocked-count card (on) or the report prompt (off, card greyed,
 *    favicon desaturated).
 *  - "Advanced options" collapsible header (persisted), then rows in
 *    Brave's order: block trackers & ads (dropdown + counter +
 *    details), upgrade connections to HTTPS (dropdown), block
 *    scripts (toggle + counter + details), block fingerprinting
 *    (toggle + details), block cookies (dropdown), forget me when I
 *    close this site (toggle). Phase 2 adds: farbling per-method
 *    toggles in the fingerprinting details view, element picker
 *    (block element / clear blocked elements), shred (clear site
 *    data + close tab) and copy clean link.
 *  - Footer: outline buttons "Filter lists" / "Global settings"
 *    (shown when shields are off or advanced options are expanded)
 *    and, while shields are on, the centred "try shields down" note.
 *  - Details subviews (trackers & ads / scripts / fingerprinting)
 *    replace the main view with a back header, like panel_new.
 *  - Changing a per-site setting reloads the page, like Brave.
 *
 * Strings are Japanese literals, matching tiefox-settings.xhtml:
 * the direct ja build packages no en-US fallback locale, so
 * en-US-only Fluent messages render as empty labels (the original
 * broken-panel bug). The en-US messages in browser.ftl remain for a
 * future localized build.
 *
 * All state goes through TieShieldsStore, counts through
 * TieShieldsStats.
 */

import {
  TieShieldsStore,
  TIESHIELDS_CHANGED_TOPIC,
  FP_METHODS,
} from "moz-src:///browser/components/tieshields/TieShieldsStore.sys.mjs";
import { cleanLinkURL } from "moz-src:///browser/components/tieshields/TieShieldsFilters.sys.mjs";
import { TieShieldsStats } from "moz-src:///browser/components/tieshields/TieShieldsStats.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  PageActions: "resource:///modules/PageActions.sys.mjs",
});

const XHTML_NS = "http://www.w3.org/1999/xhtml";
const PANEL_WIDTH = 388; // Brave kMinBubbleWidth
const PREF_ADVANCED_VIEW = "tiefox.tieshields.advancedView";

// Brave Nala (Leo) palette, approximated with theme-aware mixes so
// the panel follows the Firefox light/dark theme like Brave follows
// its own. Toggle purple is Leo's primary.
// Current toolkit tokens are --panel-background-color /
// --panel-text-color (popup.css); the older --panel-background /
// --panel-color names are kept only as a fallback chain so a dark
// theme can never fall through to the hard-coded light colours.
const PANEL_BG =
  "var(--panel-background-color, var(--panel-background, #fff))";
const PANEL_TEXT = "var(--panel-text-color, var(--panel-color, #15141a))";
const C = {
  bg: PANEL_BG,
  text: PANEL_TEXT,
  secondary: `color-mix(in srgb, ${PANEL_TEXT} 72%, transparent)`,
  tertiary: `color-mix(in srgb, ${PANEL_TEXT} 54%, transparent)`,
  divider: "var(--panel-separator-color, rgba(21,20,26,.12))",
  card: `color-mix(in srgb, ${PANEL_TEXT} 5%, ${PANEL_BG})`,
  cardOff: `color-mix(in srgb, ${PANEL_TEXT} 9%, ${PANEL_BG})`,
  inner: PANEL_BG,
  hover: `color-mix(in srgb, ${PANEL_TEXT} 8%, transparent)`,
  border: `color-mix(in srgb, ${PANEL_TEXT} 22%, transparent)`,
  toggleOn: "#a78bfa",
  toggleOnThumb: "#4c1d95",
  toggleOff: `color-mix(in srgb, ${PANEL_TEXT} 24%, transparent)`,
  toggleOffThumb: PANEL_BG,
  primary: "#6d4bd8",
  shadow: "0 1px 2px rgba(0,0,0,.14), 0 1px 6px rgba(0,0,0,.10)",
};

function h(doc, tag, style = "", text = null) {
  let node = doc.createElementNS(XHTML_NS, tag);
  if (style) {
    node.setAttribute("style", style);
  }
  if (text != null) {
    node.textContent = text;
  }
  return node;
}

// Small geometric icons drawn for TieFox (20px, stroke currentColor),
// one per Brave row: hand, lock, code, fingerprint, cookie, broom,
// gear, carats, arrow-left.
const ICON_PATHS = {
  hand: "M7 11V5.5a1.5 1.5 0 0 1 3 0V10m0-5.5v-1a1.5 1.5 0 0 1 3 0V10m0-5.5a1.5 1.5 0 0 1 3 0V12m0-4.5a1.5 1.5 0 0 1 3 0v4c0 4-2.5 7-6.5 7S6 16.5 4.6 13.6L3 10.4c-.4-.9.8-1.7 1.5-1L6 11",
  lock: "M6 10V7a4 4 0 0 1 8 0v3M5 10h10v8H5zM10 13.5v2",
  code: "M7 6 3.5 10 7 14m6-8 3.5 4L13 14",
  fingerprint:
    "M10 3a7 7 0 0 1 7 7c0 2-.5 3.5-1 5M3.6 8.5A7 7 0 0 1 10 3m-6.8 5.5C3.1 9.6 3 10.8 3 12c0 1.5.3 3 .8 4.2M10 6.5A3.5 3.5 0 0 1 13.5 10c0 2.5-.6 4.8-1.6 6.8M6.5 10a3.5 3.5 0 0 1 3.5-3.5M6.7 12.5c.2 1.8.7 3.4 1.5 4.7M10 10v3c0 1.6-.3 3.2-.9 4.6",
  cookie:
    "M10 3a7 7 0 1 0 7 7c-1.8 0-3-1.2-3-3 0-1-.5-1.8-1.2-2.3C12.2 4.3 11.2 3 10 3ZM7.5 9h.01M10.5 13.5h.01M7 15.5h.01",
  broom: "M13 3 9.5 9.5M6 9l4.5 4.5-1 3.5H4L6 9Zm0 0-2.5.5L2 15l2 2h5.5",
  gear: "M10 7.5A2.5 2.5 0 1 0 10 12.5 2.5 2.5 0 0 0 10 7.5ZM10 2.5v2.2m0 10.6v2.2m7.5-7.5h-2.2M4.7 10H2.5m12.8-5.3-1.6 1.6M6.3 13.7l-1.6 1.6m10.6 0-1.6-1.6M6.3 6.3 4.7 4.7",
  caratDown: "m5 7.5 5 5 5-5",
  caratUp: "m5 12.5 5-5 5 5",
  caratRight: "m7.5 5 5 5-5 5",
  arrowLeft: "M16 10H4m5-5-5 5 5 5",
  shield:
    "M10 2.5 4 4.5v5c0 4 2.6 6.8 6 8 3.4-1.2 6-4 6-8v-5L10 2.5Zm-2.6 7.6 1.9 1.9 3.4-3.6",
};

function icon(doc, name, size = 20) {
  let span = h(
    doc,
    "span",
    `display:inline-flex;flex:0 0 auto;width:${size}px;height:${size}px;color:${C.secondary};`
  );
  if (name == "caratRight" || name == "arrowLeft") {
    span.className = "tieshields-flip-rtl";
  }
  span.innerHTML =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" ` +
    `viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" ` +
    `stroke-linecap="round" stroke-linejoin="round"><path d="${ICON_PATHS[name]}"/></svg>`;
  return span;
}

function makeToggle(doc, { large = false, onChange }) {
  let w = large ? 65 : 44;
  let ht = large ? 40 : 26;
  let thumb = large ? 32 : 20;
  let btn = h(
    doc,
    "button",
    `flex:0 0 auto;width:${w}px;height:${ht}px;border-radius:${ht / 2}px;` +
      `border:none;padding:0;cursor:pointer;position:relative;` +
      `transition:background .12s;`
  );
  btn.setAttribute("role", "switch");
  let knob = h(
    doc,
    "span",
    `position:absolute;top:${(ht - thumb) / 2}px;width:${thumb}px;height:${thumb}px;` +
      `border-radius:50%;transition:inset-inline-start .12s,background .12s;box-shadow:${C.shadow};`
  );
  btn.appendChild(knob);
  btn._set = (checked, disabled = false) => {
    btn.setAttribute("aria-checked", String(!!checked));
    btn.disabled = disabled;
    btn.style.background = checked ? C.toggleOn : C.toggleOff;
    btn.style.opacity = disabled ? "0.5" : "1";
    btn.style.cursor = disabled ? "default" : "pointer";
    knob.style.insetInlineStart = checked ? `${w - thumb - (ht - thumb) / 2}px` : `${(ht - thumb) / 2}px`;
    knob.style.background = checked ? C.toggleOnThumb : C.toggleOffThumb;
    btn._checked = !!checked;
  };
  btn.addEventListener("click", () => {
    if (!btn.disabled) {
      onChange(!btn._checked);
    }
  });
  return btn;
}

function counterChip(doc, count) {
  let chip = h(
    doc,
    "span",
    `flex:0 0 auto;border-radius:6px;padding:2px 4px;background:${C.card};` +
      `font-size:11px;font-weight:600;color:${C.secondary};`,
    count > 99 ? "99+" : String(count)
  );
  chip.hidden = !(count > 0);
  chip._set = n => {
    chip.hidden = !(n > 0);
    chip.textContent = n > 99 ? "99+" : String(n);
  };
  return chip;
}

// Brave leo-dropdown: a bordered field showing the selected label
// (plus optional counter chip) and a carat; the menu is a native
// menupopup anchored under the field, like Chromium's.
function makeDropdown(doc, win, { options, onChange }) {
  let btn = h(
    doc,
    "button",
    `flex:1 1 auto;min-width:0;display:flex;align-items:center;gap:6px;` +
      `padding-block:10px;padding-inline:10px 6px;border:1px solid ${C.border};border-radius:8px;` +
      `background:${C.inner};color:${C.text};font:inherit;font-size:13px;` +
      `cursor:pointer;text-align:start;`
  );
  let label = h(
    doc,
    "span",
    "flex:1 1 auto;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;"
  );
  let chip = counterChip(doc, 0);
  let carat = icon(doc, "caratDown", 16);
  btn.append(label, chip, carat);

  let popup = doc.createXULElement("menupopup");
  popup.setAttribute("id", `tieshields-menu-${Math.random().toString(36).slice(2, 8)}`);
  (doc.getElementById("mainPopupSet") || doc.documentElement).appendChild(popup);
  for (let [value, text] of options) {
    let item = doc.createXULElement("menuitem");
    item.setAttribute("label", text);
    item.setAttribute("value", value);
    item.setAttribute("type", "radio");
    item.addEventListener("command", () => onChange(value));
    popup.appendChild(item);
  }
  btn.addEventListener("click", () => {
    if (!btn.disabled) {
      // Brave's leo-dropdown menu is exactly the field width; an
      // unconstrained menupopup sizes to its longest label and can
      // run off the right edge of the window.
      let width = btn.getBoundingClientRect().width;
      popup.style.width = `${width}px`;
      popup.style.minWidth = `${width}px`;
      popup.style.maxWidth = "calc(100vw - 16px)";
      popup.openPopup(btn, "after_start", 0, 2, false, false);
    }
  });
  btn._set = (value, count = 0, disabled = false) => {
    let found = options.find(([v]) => v == value);
    label.textContent = found ? found[1] : "";
    chip._set(count);
    btn.disabled = disabled;
    btn.style.opacity = disabled ? "0.5" : "1";
    btn.style.cursor = disabled ? "default" : "pointer";
    for (let item of popup.children) {
      item.toggleAttribute("checked", item.getAttribute("value") == value);
    }
  };
  btn._popup = popup;
  return btn;
}

function chevronButton(doc, onClick, label) {
  let btn = h(
    doc,
    "button",
    `flex:0 0 auto;width:28px;height:28px;padding:4px;margin-inline-start:-4px;` +
      `border:none;border-radius:8px;background:transparent;color:${C.secondary};` +
      `cursor:pointer;display:inline-flex;align-items:center;justify-content:center;`
  );
  btn.setAttribute("aria-label", label);
  btn.appendChild(icon(doc, "caratRight", 18));
  btn.addEventListener("mouseenter", () => (btn.style.background = C.hover));
  btn.addEventListener("mouseleave", () => (btn.style.background = "transparent"));
  btn.addEventListener("click", () => {
    if (!btn.disabled) {
      onClick();
    }
  });
  btn._setEnabled = enabled => {
    // Brave hides the details button entirely when there is
    // nothing to show (visibility: hidden keeps the row layout).
    btn.disabled = !enabled;
    btn.style.visibility = enabled ? "visible" : "hidden";
  };
  return btn;
}

function row(doc, iconName) {
  let r = h(
    doc,
    "div",
    "display:flex;align-items:center;gap:8px;padding-block:0;padding-inline:8px 4px;"
  );
  r.appendChild(icon(doc, iconName));
  return r;
}

function toggleRow(doc, iconName, text, onChange, { withCounter = false } = {}) {
  let r = row(doc, iconName);
  let box = h(
    doc,
    "div",
    "flex:1 1 auto;display:flex;align-items:center;gap:8px;padding:11px 8px;"
  );
  let label = h(doc, "span", "flex:0 1 auto;", text);
  let chip = counterChip(doc, 0);
  let toggle = makeToggle(doc, { onChange });
  toggle.style.marginInlineStart = "auto";
  box.append(label);
  if (withCounter) {
    box.appendChild(chip);
  }
  box.appendChild(toggle);
  r.appendChild(box);
  return { row: r, toggle, chip };
}

function outlineButton(doc, text, onClick) {
  let btn = h(
    doc,
    "button",
    `flex:1 1 calc(50% - 8px);white-space:nowrap;padding:8px 12px;` +
      `border:1px solid ${C.border};border-radius:8px;background:transparent;` +
      `color:${C.text};font:inherit;font-size:13px;font-weight:600;cursor:pointer;`,
    text
  );
  btn.addEventListener("mouseenter", () => (btn.style.background = C.hover));
  btn.addEventListener("mouseleave", () => (btn.style.background = "transparent"));
  btn.addEventListener("click", onClick);
  return btn;
}

function buildPanel(doc, win) {
  let panel = doc.createXULElement("panel");
  panel.setAttribute("id", "tieshields-panel");
  panel.setAttribute("type", "arrow");
  panel.setAttribute("class", "panel-no-padding");
  panel.setAttribute("role", "group");
  panel.setAttribute("aria-label", "TieShields");
  panel.setAttribute("flip", "both");
  panel.setAttribute("consumeoutsideclicks", "true");

  // [hidden] must beat the inline display:flex on panel children:
  // the UA [hidden] rule has no !important, so without this the
  // details view, report prompt etc. are always shown (~700px tall).
  let style = doc.createElementNS(XHTML_NS, "style");
  style.textContent =
    "#tieshields-panel [hidden]{display:none !important}" +
    ":root:dir(rtl) .tieshields-flip-rtl{transform:scaleX(-1)}" +
    "@media (prefers-reduced-motion: reduce){" +
    "#tieshields-panel *{transition:none !important}}";
  panel.appendChild(style);

  let root = h(
    doc,
    "div",
    `width:min(${PANEL_WIDTH}px,calc(100vw - 16px));` +
      `max-width:calc(100vw - 16px);box-sizing:border-box;` +
      `background:${C.bg};color:${C.text};overflow-y:auto;` +
      `font-size:13px;line-height:1.4;display:flex;flex-direction:column;`
  );
  panel.appendChild(root);

  let view = "main"; // main | ads | scripts | fingerprinting
  let advancedOpen = Services.prefs.getBoolPref(PREF_ADVANCED_VIEW, false);

  // ---- main card -------------------------------------------------
  let card = h(
    doc,
    "div",
    `padding:12px;display:flex;flex-direction:column;gap:12px;` +
      `border-bottom:1px solid ${C.divider};`
  );
  let siteInfo = h(
    doc,
    "div",
    "padding:12px;display:flex;align-items:center;gap:16px;"
  );
  let siteIcon = h(
    doc,
    "div",
    `flex:0 0 auto;width:32px;height:32px;padding:6px;box-sizing:border-box;` +
      `border-radius:50%;background:${C.inner};box-shadow:${C.shadow};` +
      `display:flex;align-items:center;justify-content:center;`
  );
  let favicon = h(doc, "img", "display:block;width:20px;height:20px;");
  siteIcon.appendChild(favicon);
  let siteText = h(doc, "div", "flex:1 1 auto;overflow:hidden;");
  let hostLabel = h(
    doc,
    "div",
    "font-size:16px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;"
  );
  let statusLabel = h(doc, "div", "font-size:14px;");
  siteText.append(hostLabel, statusLabel);
  let masterToggle = makeToggle(doc, {
    large: true,
    onChange: checked => applySiteUpdate({ enabled: checked, pausedUntil: 0 }),
  });
  masterToggle.setAttribute("aria-label", "TieShields を有効にする");
  siteInfo.append(siteIcon, siteText, masterToggle);

  let blockInfo = h(
    doc,
    "div",
    `border-radius:16px;padding:12px 8px;background:${C.inner};` +
      `box-shadow:${C.shadow};display:flex;align-items:center;` +
      `justify-content:center;gap:8px;`
  );
  let countLabel = h(doc, "span", "font-size:24px;font-weight:600;", "0");
  blockInfo.append(
    countLabel,
    h(doc, "span", "", "件のトラッカー・広告などをブロック")
  );

  let reportPrompt = h(
    doc,
    "div",
    `padding:12px 16px;border-radius:16px;background:${C.inner};` +
      `box-shadow:${C.shadow};display:flex;align-items:center;gap:12px;`
  );
  let reportButton = h(
    doc,
    "button",
    `margin-inline-start:auto;flex:0 1 auto;padding:8px 16px;border:none;` +
      `border-radius:8px;background:${C.primary};color:#fff;font:inherit;` +
      `font-size:13px;font-weight:600;cursor:pointer;`,
    "報告"
  );
  reportButton.addEventListener("click", () => {
    panel.hidePopup();
    let site = TieShieldsStore.siteKeyForURI(win.gBrowser.currentURI) || "";
    win.openTrustedLinkIn(
      "https://github.com/seasea1010/TieFox/issues/new?title=" +
        encodeURIComponent(`TieShields: ${site} が正しく表示されない`),
      "tab"
    );
  });
  reportPrompt.append(
    h(doc, "span", "", "TieShields を有効にすると、このサイトは正しく表示されませんか？"),
    reportButton
  );
  card.append(siteInfo, blockInfo, reportPrompt);

  // ---- advanced options header -----------------------------------
  let advHeader = h(
    doc,
    "button",
    `padding:8px 16px;display:flex;align-items:center;gap:16px;width:100%;` +
      `box-sizing:border-box;border:none;background:transparent;color:${C.text};` +
      `font:inherit;font-size:13px;cursor:pointer;text-align:start;`
  );
  let advHeaderText = h(doc, "span", "flex:1 1 auto;", "詳細オプション");
  let advCarat = h(doc, "span", "display:inline-flex;");
  advHeader.append(icon(doc, "gear"), advHeaderText, advCarat);
  advHeader.addEventListener("click", () => {
    advancedOpen = !advancedOpen;
    Services.prefs.setBoolPref(PREF_ADVANCED_VIEW, advancedOpen);
    refresh();
  });

  // ---- advanced rows ----------------------------------------------
  let advanced = h(
    doc,
    "div",
    "padding:8px;display:flex;flex-direction:column;gap:8px;overflow-y:auto;min-height:0;flex:1 1 auto;"
  );

  let adsDropdown = makeDropdown(doc, win, {
    options: [
      ["aggressive", "トラッカーと広告を積極的にブロック"],
      ["standard", "トラッカーと広告をブロック"],
      ["off", "トラッカーと広告をすべて許可"],
    ],
    onChange: value =>
      applySiteUpdate({ preset: value, enabled: value != "off" }),
  });
  let adsRow = row(doc, "hand");
  let adsChevron = chevronButton(doc, () => showView("ads"), "詳細を表示");
  adsRow.append(adsDropdown, adsChevron);

  let httpsDropdown = makeDropdown(doc, win, {
    options: [
      ["strict", "HTTPS のみで接続"],
      ["upgrade", "接続を HTTPS にアップグレード"],
      ["dont-upgrade", "HTTP 接続をアップグレードしない"],
    ],
    onChange: value => applySiteUpdate({ https: value }),
  });
  let httpsRow = row(doc, "lock");
  httpsRow.append(httpsDropdown, h(doc, "span", "flex:0 0 auto;width:28px;"));

  let scripts = toggleRow(doc, "code", "スクリプトをブロック", checked =>
    applySiteUpdate({ scripts: checked })
  , { withCounter: true });
  let scriptsChevron = chevronButton(doc, () => showView("scripts"), "詳細を表示");
  scripts.row.appendChild(scriptsChevron);

  let fingerprinting = toggleRow(
    doc,
    "fingerprint",
    "フィンガープリントをブロック",
    checked => applySiteUpdate({ fingerprinting: checked })
  );
  let fpChevron = chevronButton(
    doc,
    () => showView("fingerprinting"),
    "詳細を表示"
  );
  fingerprinting.row.appendChild(fpChevron);

  let cookiesDropdown = makeDropdown(doc, win, {
    options: [
      ["block-all", "すべての Cookie をブロック"],
      ["block-third", "サードパーティ Cookie をブロック"],
      ["allow-all", "すべての Cookie を許可"],
    ],
    onChange: value => applySiteUpdate({ cookies: value }),
  });
  let cookiesRow = row(doc, "cookie");
  cookiesRow.append(cookiesDropdown, h(doc, "span", "flex:0 0 auto;width:28px;"));

  let forget = toggleRow(doc, "broom", "このサイトを閉じたら忘れる", checked =>
    applySiteUpdate({ forget: checked }, { reload: false })
  );
  forget.row.appendChild(h(doc, "span", "flex:0 0 auto;width:28px;"));

  // Phase 2 actions: element picker, shred, copy clean link.
  let actionsRow = h(
    doc,
    "div",
    "display:flex;flex-wrap:wrap;gap:8px;padding:8px;"
  );
  let blockElementButton = outlineButton(doc, "要素をブロック", () => {
    panel.hidePopup();
    try {
      let actor = win.gBrowser.selectedBrowser.browsingContext
        .currentWindowGlobal.getActor("TieShields");
      actor.sendAsyncMessage("TieShields:StartPicker", {});
    } catch (e) {
      console.error("TieShields: element picker failed", e);
      Services.prompt.alert(
        win,
        "TieShields",
        "要素ピッカーを開始できませんでした。\n\n" + String(e?.message || e)
      );
    }
  });
  let clearBlockedButton = outlineButton(
    doc,
    "ブロックした要素を消す",
    () => applySiteUpdate({ blockedElements: [] })
  );
  let shredButton = outlineButton(doc, "今すぐ忘れる", () => {
    let entry = currentEntry();
    panel.hidePopup();
    if (!entry.site) {
      return;
    }
    try {
      let clearData = Cc["@mozilla.org/clear-data-service;1"].getService(
        Ci.nsIClearDataService
      );
      clearData.deleteDataFromHost(
        entry.site,
        true,
        Ci.nsIClearDataService.CLEAR_ALL,
        () => {}
      );
    } catch (e) {
      console.error("TieShields: shred failed", e);
    }
    win.gBrowser.removeTab(win.gBrowser.selectedTab);
  });
  let cleanLinkButton = outlineButton(doc, "きれいなリンクをコピー", () => {
    let clean = cleanLinkURL(win.gBrowser.currentURI.spec);
    try {
      Cc["@mozilla.org/widget/clipboardhelper;1"]
        .getService(Ci.nsIClipboardHelper)
        .copyString(clean);
    } catch (e) {
      console.error("TieShields: copy clean link failed", e);
    }
    panel.hidePopup();
  });
  actionsRow.append(
    blockElementButton,
    clearBlockedButton,
    shredButton,
    cleanLinkButton
  );

  advanced.append(
    adsRow,
    httpsRow,
    scripts.row,
    fingerprinting.row,
    cookiesRow,
    forget.row,
    actionsRow
  );

  // ---- footer ------------------------------------------------------
  let footerActions = h(
    doc,
    "div",
    `padding:16px;display:flex;flex-wrap:wrap;align-items:center;gap:8px;` +
      `border-top:1px solid ${C.divider};`
  );
  footerActions.append(
    outlineButton(doc, "フィルターリスト", () => {
      panel.hidePopup();
      win.openTrustedLinkIn("about:addons", "tab");
    }),
    outlineButton(doc, "全体設定", () => {
      panel.hidePopup();
      win.openPreferences("privacy-tieshields");
    })
  );
  let tryOff = h(
    doc,
    "div",
    `padding:12px 8px 16px;border-top:1px solid ${C.divider};` +
      `color:${C.tertiary};font-size:12px;text-align:center;`
  );
  let learnMore = h(doc, "a", `color:inherit;text-decoration:underline;cursor:pointer;`, "詳しくはこちら");
  learnMore.addEventListener("click", () => {
    panel.hidePopup();
    win.openTrustedLinkIn("https://tiefox.pages.dev/", "tab");
  });
  tryOff.append(
    h(doc, "div", "", "このサイトの表示がおかしい場合は、TieShields を無効にしてみてください。"),
    h(doc, "div", "", "プライバシー保護が弱くなる可能性があります。"),
    learnMore
  );

  let mainView = h(doc, "div", "display:flex;flex-direction:column;min-height:0;flex:1 1 auto;");
  mainView.append(card, advHeader, advanced, footerActions, tryOff);

  // ---- details views ------------------------------------------------
  let detailsView = h(doc, "div", "display:flex;flex-direction:column;min-height:0;flex:1 1 auto;");
  let detailsHeader = h(
    doc,
    "div",
    `padding:12px 16px;display:flex;align-items:flex-start;gap:12px;` +
      `border-bottom:1px solid ${C.divider};`
  );
  let backButton = h(
    doc,
    "button",
    `flex:0 0 auto;width:32px;height:32px;border:none;border-radius:8px;` +
      `background:transparent;color:${C.secondary};cursor:pointer;` +
      `display:inline-flex;align-items:center;justify-content:center;`
  );
  backButton.setAttribute("aria-label", "戻る");
  backButton.appendChild(icon(doc, "arrowLeft", 18));
  backButton.addEventListener("mouseenter", () => (backButton.style.background = C.hover));
  backButton.addEventListener("mouseleave", () => (backButton.style.background = "transparent"));
  backButton.addEventListener("click", () => showView("main"));
  let detailsTitle = h(doc, "div", "font-size:14px;font-weight:600;");
  let detailsHost = h(
    doc,
    "div",
    `font-size:12px;color:${C.tertiary};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;`
  );
  let detailsText = h(doc, "div", "flex:1 1 auto;overflow:hidden;");
  detailsText.append(detailsTitle, detailsHost);
  detailsHeader.append(backButton, detailsText);
  let detailsList = h(
    doc,
    "div",
    "padding:8px 16px 16px;display:flex;flex-direction:column;gap:4px;overflow-y:auto;min-height:0;flex:1 1 auto;"
  );
  detailsView.append(detailsHeader, detailsList);

  root.append(mainView, detailsView);

  function showView(next) {
    view = next;
    refresh();
  }

  function currentEntry() {
    return TieShieldsStore.getForURI(win.gBrowser.currentURI);
  }

  function applySiteUpdate(update, { reload = true } = {}) {
    let site = TieShieldsStore.siteKeyForURI(win.gBrowser.currentURI);
    if (!site) {
      return;
    }
    TieShieldsStore.setForSite(site, update, "panel");
    TieShieldsStore.applyToBrowser(win.gBrowser.selectedBrowser);
    refresh();
    if (reload) {
      // Brave reloads the page when a Shields setting changes.
      win.gBrowser.reload();
    }
  }

  function blockedOrigins() {
    let browser = win.gBrowser.selectedBrowser;
    let origins = [];
    try {
      let log = JSON.parse(browser.getContentBlockingLog());
      for (let [origin, actions] of Object.entries(log || {})) {
        let blocked = (actions || []).filter(
          a => Array.isArray(a) && a[0] & Ci.nsIWebProgressListener.STATE_BLOCKED_TRACKING_CONTENT
        ).length;
        origins.push({ origin, count: (actions || []).length, blocked });
      }
    } catch (e) {}
    return origins.sort((a, b) => b.count - a.count);
  }

  function refreshDetails(entry, counts) {
    detailsHost.textContent = entry.site || "";
    detailsList.replaceChildren();
    let addLine = (text, sub = null) => {
      let line = h(doc, "div", "padding:6px 0;");
      line.appendChild(
        h(doc, "div", "white-space:nowrap;overflow:hidden;text-overflow:ellipsis;", text)
      );
      if (sub) {
        line.appendChild(h(doc, "div", `font-size:12px;color:${C.tertiary};`, sub));
      }
      detailsList.appendChild(line);
    };
    if (view == "ads") {
      let origins = blockedOrigins();
      detailsTitle.textContent = `トラッカーと広告 (${counts.total})`;
      if (!origins.length) {
        addLine("このページでブロックされた項目はありません。");
      }
      for (let { origin, count } of origins) {
        addLine(origin, `${count} 件`);
      }
    } else if (view == "scripts") {
      detailsTitle.textContent = "スクリプト";
      addLine(
        entry.scripts
          ? "このサイトではスクリプトをブロックしています。"
          : "このサイトではスクリプトをブロックしていません。",
        "スクリプト単位の一覧はまだ取得できません。"
      );
    } else if (view == "fingerprinting") {
      detailsTitle.textContent = "フィンガープリント保護";
      addLine(
        "サイトごと・セッションごとに値をずらします（farbling）。" +
          "適用中の保護は、このページがフィンガープリントを試みていることを示すものではありません。"
      );
      let labels = {
        canvas: "Canvas",
        webgl: "WebGL",
        audio: "Audio",
        fonts: "フォント",
        hardware: "ハードウェア同時実行数・デバイスメモリ",
        screen: "画面の色深度",
        languages: "言語",
        devices: "メディアデバイス",
        voices: "音声合成の声",
        battery: "バッテリー",
        plugins: "プラグイン",
      };
      for (let method of FP_METHODS) {
        let line = h(
          doc,
          "div",
          "display:flex;align-items:center;gap:8px;padding:6px 0;"
        );
        let label = h(doc, "span", "flex:1 1 auto;", labels[method] || method);
        let toggle = makeToggle(doc, {
          onChange: checked => {
            let current = currentEntry();
            applySiteUpdate({
              fpMethods: { ...current.fpMethods, [method]: checked },
            });
          },
        });
        toggle._set(entry.fpMethods?.[method] !== false, !entry.site);
        toggle.setAttribute("aria-label", labels[method] || method);
        line.append(label, toggle);
        detailsList.appendChild(line);
      }
    }
  }

  function refresh() {
    let entry = currentEntry();
    let counts = { total: 0 };
    try {
      counts = TieShieldsStats.countsForBrowser(win.gBrowser.selectedBrowser);
    } catch (e) {
      // A stats failure must not blank the whole panel.
      console.error("TieShields: blocked-count lookup failed", e);
    }
    let usable = !!entry.site;
    let enabled = usable && entry.effectiveEnabled;

    root.style.maxHeight = `${Math.max(win.innerHeight - 112, 320)}px`;
    mainView.hidden = view != "main";
    detailsView.hidden = view == "main";
    if (view != "main") {
      refreshDetails(entry, counts);
      return;
    }

    let uri = win.gBrowser.currentURI;
    hostLabel.textContent = usable
      ? uri.host
      : win.gBrowser.selectedTab?.label || uri.spec;
    hostLabel.title = hostLabel.textContent;
    let tabImage = win.gBrowser.selectedTab?.getAttribute("image");
    favicon.src = tabImage || "chrome://browser/skin/tieshields.svg";
    favicon.style.filter = enabled ? "" : "grayscale(100%)";
    card.style.background = enabled ? C.card : C.cardOff;
    card.style.color = enabled ? C.text : C.secondary;
    statusLabel.replaceChildren(
      h(doc, "span", "", "このサイトでは TieShields が "),
      h(doc, "strong", "font-weight:600;", enabled ? "有効" : "無効"),
      h(doc, "span", "", " です")
    );
    masterToggle._set(enabled, !usable);
    blockInfo.hidden = !enabled;
    reportPrompt.hidden = enabled;
    countLabel.textContent =
      counts.total > 99 ? "99+" : String(counts.total);
    countLabel.title = String(counts.total);

    advHeader.hidden = !enabled;
    advanced.hidden = !enabled || !advancedOpen;
    advCarat.replaceChildren(icon(doc, advancedOpen ? "caratUp" : "caratDown"));
    advHeader.style.color = advancedOpen ? C.primary : C.text;

    adsDropdown._set(entry.preset, counts.total, !usable);
    adsChevron._setEnabled(counts.total > 0);
    httpsDropdown._set(
      entry.https == "default" ? "upgrade" : entry.https,
      0,
      !usable
    );
    scripts.toggle._set(!!entry.scripts, !usable);
    scripts.chip._set(0);
    scriptsChevron._setEnabled(!!entry.scripts);
    fingerprinting.toggle._set(entry.fingerprinting !== false, !usable);
    fpChevron._setEnabled(entry.fingerprinting !== false);
    cookiesDropdown._set(
      entry.cookies == "default" ? "block-third" : entry.cookies,
      0,
      !usable
    );
    forget.toggle._set(!!entry.forget, !usable);
    clearBlockedButton.disabled = !(entry.blockedElements?.length > 0);
    clearBlockedButton.style.opacity = clearBlockedButton.disabled
      ? "0.5"
      : "1";

    // Brave footer: actions when off or advanced expanded; the
    // "try shields down" note only while shields are on.
    footerActions.hidden = enabled && !advancedOpen;
    footerActions.style.borderTop =
      enabled && advancedOpen ? `1px solid ${C.divider}` : "none";
    tryOff.hidden = !enabled;
  }

  panel.addEventListener("popupshowing", () => {
    view = "main";
    refresh();
  });
  win.addEventListener("resize", () => {
    if (panel.state == "open") {
      refresh();
    }
  });
  panel._tieshieldsRefresh = refresh;
  return panel;
}

let registered = false;
let ensureWindowWiring = null;

export const TieShieldsPanel = {
  /**
   * Register the urlbar page action. Called once at startup from
   * TieFoxInit; PageActions defers placement until its own init and
   * places the button in every browser window, at the right end of
   * the address bar, before the bookmark star (Brave's lion slot).
   */
  init() {
    if (registered) {
      return;
    }
    let panels = new WeakMap();
    ensureWindowWiring = win => panelForWindow(win);

    function panelForWindow(win) {
      let panel = panels.get(win);
      if (!panel) {
        panel = buildPanel(win.document, win);
        (win.document.getElementById("mainPopupSet") ||
          win.document.documentElement).appendChild(panel);

        let progressListener = {
          onLocationChange(browser, webProgress) {
            if (webProgress.isTopLevel) {
              TieShieldsStats.resetExternal(browser);
              // Per-site script blocking is a docshell flag; reapply
              // it (and the other site settings) on every navigation.
              TieShieldsStore.applyToBrowser(browser);
              updateButton(win);
              if (panel.state == "open") {
                panel._tieshieldsRefresh();
              }
            }
          },
          onContentBlockingEvent() {
            updateButton(win);
            if (panel.state == "open") {
              panel._tieshieldsRefresh();
            }
          },
        };
        win.gBrowser.addTabsProgressListener(progressListener);
        win.addEventListener("TabSelect", () => updateButton(win));
        win.addEventListener("TabClose", event => {
          let browser = event.target.linkedBrowser;
          let entry = TieShieldsStore.getForURI(browser?.currentURI);
          // Forget when the site closes: only when no other tab
          // (any window) still shows the site, and only while
          // shields are actually on for it.
          let stillOpen = false;
          try {
            for (let otherWin of Services.wm.getEnumerator(
              "navigator:browser"
            )) {
              for (let other of otherWin.gBrowser?.browsers || []) {
                if (
                  other !== browser &&
                  TieShieldsStore.siteKeyForURI(other.currentURI) ===
                    entry.site
                ) {
                  stillOpen = true;
                }
              }
            }
          } catch {}
          if (entry.site && entry.forget && entry.effectiveEnabled && !stillOpen) {
            try {
              let clearData = Cc["@mozilla.org/clear-data-service;1"].getService(
                Ci.nsIClearDataService
              );
              clearData.deleteDataFromHost(
                entry.site,
                true,
                Ci.nsIClearDataService.CLEAR_ALL,
                () => {}
              );
            } catch (e) {
              console.error("TieShields: forget-on-close failed", e);
            }
          }
        });
        let observer = {
          observe: () => {
            updateButton(win);
            if (panel.state == "open") {
              panel._tieshieldsRefresh();
            }
          },
        };
        Services.obs.addObserver(observer, TIESHIELDS_CHANGED_TOPIC);
        win.addEventListener(
          "unload",
          () => {
            Services.obs.removeObserver(observer, TIESHIELDS_CHANGED_TOPIC);
            panels.delete(win);
          },
          { once: true }
        );
        panels.set(win, panel);
      }
      return panel;
    }

    function updateButton(win) {
      let button = win.document.getElementById("pageAction-urlbar-tieshields");
      if (!button) {
        return;
      }
      let entry = TieShieldsStore.getForURI(win.gBrowser.currentURI);
      let off = !!entry.site && !entry.effectiveEnabled;
      button.toggleAttribute("data-tieshields-off", off);
      // Blocked-count badge (Brave shows the count on the lion).
      // The count rides in an attribute for the CSS badge and in
      // the tooltip so it is reachable even where ::after on a
      // XUL toolbarbutton does not render.
      let count = 0;
      try {
        count = TieShieldsStats.countsForBrowser(
          win.gBrowser.selectedBrowser
        ).total;
      } catch {}
      let showBadge =
        !off &&
        count > 0 &&
        Services.prefs.getBoolPref("tiefox.tieshields.showBadge", true);
      button.toggleAttribute("badged", showBadge);
      if (showBadge) {
        button.setAttribute(
          "data-tieshields-count",
          count > 99 ? "99+" : String(count)
        );
      } else {
        button.removeAttribute("data-tieshields-count");
      }
      button.setAttribute(
        "tooltiptext",
        off
          ? "TieShields: このサイトでは無効です"
          : count > 0
            ? `TieShields: ${count} 件をブロック`
            : "TieShields: トラッカー・広告などをブロック"
      );
    }

    // Anchor resolution mirroring BrowserPageActions
    // .panelAnchorNodeForAction: when invoked from the overflow
    // ("...") menu the clicked node lives in the closing panel and
    // has no usable rect, so anchor to the first visible urlbar
    // node instead (the TieShields button, then the "..." button
    // itself at the right end of the address bar).
    function anchorFor(win, buttonNode) {
      let doc = win.document;
      let candidates = [
        doc.getElementById("pageAction-urlbar-tieshields"),
        doc.getElementById("pageActionButton"),
        buttonNode,
        doc.getElementById("identity-icon-box"),
        doc.getElementById("urlbar"),
      ];
      for (let node of candidates) {
        if (!node || node.hidden || node.closest?.("panel")) {
          continue;
        }
        let rect = node.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          return node;
        }
      }
      return buttonNode;
    }

    let action = new lazy.PageActions.Action({
        id: "tieshields",
        title: "TieShields",
        tooltip: "TieShields: トラッカー・広告などをブロック",
        iconURL: "chrome://browser/skin/tieshields.svg",
        pinnedToUrlbar: true,
        _insertBeforeActionID: "bookmark",
        onCommand(event, buttonNode) {
          if (
            !Services.prefs.getBoolPref("tiefox.tieshields.enabled", true)
          ) {
            return;
          }
          let win = buttonNode.documentGlobal;
          let panel;
          try {
            panel = panelForWindow(win);
          } catch (e) {
            // Visible failure, not a silently dead button.
            console.error("TieShields: panel creation failed", e);
            try {
              Services.prompt.alert(
                win,
                "TieShields",
                "TieShields パネルを開けませんでした。\n\n" +
                  String(e?.message || e)
              );
            } catch {}
            return;
          }
          if (panel.state == "open") {
            panel.hidePopup();
          } else {
            // Anchor the bubble under the urlbar button, right edges
            // aligned, like Brave's Shields bubble under the lion.
            // From the narrow-window overflow menu, anchorFor falls
            // back to the "..." button so the panel still opens at
            // the right end of the address bar.
            panel.openPopup(
              anchorFor(win, buttonNode),
              "after_end",
              0,
              0,
              false,
              false
            );
          }
        },
        onLocationChange(win) {
          updateButton(win);
        },
        onPlacedInUrlbar(buttonNode) {
          updateButton(buttonNode.documentGlobal);
        },
    });

    // tiefox.tieshields.enabled is live: toggling it adds/removes
    // the button without a restart (previously init-time only, so
    // neither disabling nor re-enabling took effect).
    let added = false;
    let syncEnabled = () => {
      let enabled = Services.prefs.getBoolPref(
        "tiefox.tieshields.enabled",
        true
      );
      try {
        if (enabled && !added) {
          if (!lazy.PageActions.actionForID?.("tieshields")) {
            lazy.PageActions.addAction(action);
          }
          added = true;
        } else if (!enabled && added) {
          lazy.PageActions.onActionRemoved(action);
          added = false;
        }
      } catch (e) {
        console.error("TieShields: enabled toggle failed", e);
      }
    };
    Services.prefs.addObserver("tiefox.tieshields.enabled", syncEnabled);
    Services.prefs.addObserver("tiefox.tieshields.showBadge", () => {
      for (let win of Services.wm.getEnumerator("navigator:browser")) {
        updateButton(win);
      }
    });
    syncEnabled();
    // Claim registration only after wiring succeeded: retryable.
    registered = true;
  },

  // Per-window wiring from startup (called by TieFoxInit for
  // every browser window): apply-on-navigation and
  // forget-on-close must not wait for the first panel open.
  initWindow(win) {
    if (!registered) {
      this.init();
    }
    ensureWindowWiring?.(win);
  },
};

// Backwards-compatible name for any remaining importers; the widget
// registration itself is gone (the button is a urlbar page action).
export const TieShieldsWidget = TieShieldsPanel;
