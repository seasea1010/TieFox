/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// TieFox built-in Material Design theme.
//
// This is a real, selectable built-in theme (Phase 4 theme preset
// "material"), not a userChrome.css snippet and not a static
// lightweight theme: a static theme can only recolour the toolbar,
// which is exactly the half-measure this theme exists to avoid.
//
// How it reaches every surface:
//   One agent stylesheet is registered with the style sheet service
//   while the theme is selected. Agent sheets apply to chrome
//   documents, panels/menus (same document as the browser window),
//   dialog windows and internal pages alike, so a single sheet can
//   cover the tab strip, navigation bar, urlbar and its results,
//   bookmarks toolbar, sidebar / vertical tabs, find bar, every
//   panel and menu, notifications, the TieShields panel, and -- via
//   @-moz-document scoping -- every about: page (settings, add-ons,
//   new tab / home, welcome, private browsing, Firefox View,
//   logins, protections, config, support, profiles, reader, error
//   pages, about:tiefox*) plus chrome://mozapps and resource://gre
//   internal documents. Web content is never matched: the sheet is
//   scoped to chrome/about/internal URLs only, so sites keep their
//   own design. Extension pages (moz-extension:) are deliberately
//   not restyled; arbitrary extension UIs would break.
//
// Design language (reference: Pylon OS / Material 3, flat):
//   - Rounded everything: pill urlbar and buttons, 16-28px cards,
//     panels and menus, fully rounded tab and toolbar-button states.
//   - Flat surfaces, no gradients, elevation only as a soft shadow
//     on floating panels.
//   - Dynamic colour: one seed colour generates a Material-style
//     tonal palette (primary / secondary / tertiary / neutral /
//     neutral-variant / error) for both light and dark, following
//     the browser's own light/dark choice via light-dark(). The
//     seed hue can slowly rotate (the wallpaper colour "going
//     round" the UI), re-registering the sheet live with no restart.
//   - Icons: original Material-style SVGs drawn for TieFox under
//     browser/themes/shared/material-icons/ (chrome://browser/skin/
//     material-icons/*.svg), swapped in for the toolbar, tab,
//     urlbar, menu and in-content icon slots listed below. No emoji
//     is used as an icon anywhere in this theme.
//
// Selection model (existing defaults are untouched):
//   tiefox.theme.preset = "" (default, current look) or "material".
//   Selecting another Phase 4 preset clears this pref; selecting
//   Material sets it and applies immediately, no restart needed.
//   tiefox.theme.material.seed          seed colour, #rrggbb
//   tiefox.theme.material.dynamic       rotate the seed hue over time
//   tiefox.theme.material.rotateMinutes minutes per 1 degree of hue
//
// Honest limits:
//   - The OS wallpaper itself cannot be read portably from Gecko,
//     so "dynamic" is seed + hue rotation, with a colour picker in
//     about:tiefox-settings, not wallpaper sampling.
//   - DevTools has its own theme engine; this sheet only feeds it
//     the palette variables, it does not reshape its layout.
//   - Forced-colours mode wins: the whole sheet is wrapped in
//     @media not (forced-colors) so accessibility settings are
//     never overridden.

export const PREF_THEME_PRESET = "tiefox.theme.preset";
export const PREF_MATERIAL_SEED = "tiefox.theme.material.seed";
export const PREF_MATERIAL_DYNAMIC = "tiefox.theme.material.dynamic";
export const PREF_MATERIAL_ROTATE_MINUTES =
  "tiefox.theme.material.rotateMinutes";
export const MATERIAL_PRESET_ID = "material";
export const DEFAULT_SEED = "#6750a4";

// ------------------------------------------------------------------
// Colour math (pure, unit-tested)
// ------------------------------------------------------------------

export function parseSeed(seed) {
  let m = /^#?([0-9a-f]{6})$/i.exec(String(seed || "").trim());
  if (!m) {
    m = /^#?([0-9a-f]{6})$/i.exec(DEFAULT_SEED);
  }
  let n = parseInt(m[1], 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

export function rgbToHsl({ r, g, b }) {
  r /= 255;
  g /= 255;
  b /= 255;
  let max = Math.max(r, g, b);
  let min = Math.min(r, g, b);
  let l = (max + min) / 2;
  if (max === min) {
    return { h: 0, s: 0, l: l * 100 };
  }
  let d = max - min;
  let s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h;
  if (max === r) {
    h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
  } else if (max === g) {
    h = ((b - r) / d + 2) * 60;
  } else {
    h = ((r - g) / d + 4) * 60;
  }
  return { h, s: s * 100, l: l * 100 };
}

function tone(h, s, l) {
  h = ((h % 360) + 360) % 360;
  s = Math.max(0, Math.min(100, s));
  l = Math.max(0, Math.min(100, l));
  return `hsl(${h.toFixed(1)} ${s.toFixed(1)}% ${l.toFixed(1)}%)`;
}

// Material 3 style tonal palette from one seed. Saturation is
// clamped into a usable band so a grey or neon seed still produces
// a coherent, readable palette instead of washing out or shouting.
export function paletteFromSeed(seed, hueShift = 0) {
  let { h, s } = rgbToHsl(parseSeed(seed));
  h += hueShift;
  let primary = Math.max(32, Math.min(72, s || 48));
  let secondary = Math.max(14, primary * 0.42);
  let tertiary = Math.max(20, primary * 0.62);
  let neutral = Math.max(4, primary * 0.14);
  let neutralVariant = Math.max(8, primary * 0.26);
  let pal = (hue, sat) => ({
    tone: l => tone(hue, sat, l),
  });
  return {
    hue: ((h % 360) + 360) % 360,
    primary: pal(h, primary),
    secondary: pal(h, secondary),
    tertiary: pal(h + 60, tertiary),
    neutral: pal(h, neutral),
    neutralVariant: pal(h, neutralVariant),
    error: pal(4, 62),
  };
}

// Semantic Material colour roles, light/dark pairs. Tone numbers
// follow the Material 3 scheme (primary 40/80, containers 90/30,
// surface 98/6, on-surface 10/90, outline-variant 80/30, ...).
export function materialRoles(p) {
  let ld = (light, dark) => `light-dark(${light}, ${dark})`;
  return {
    primary: ld(p.primary.tone(40), p.primary.tone(80)),
    onPrimary: ld(p.primary.tone(100), p.primary.tone(20)),
    primaryContainer: ld(p.primary.tone(90), p.primary.tone(30)),
    onPrimaryContainer: ld(p.primary.tone(10), p.primary.tone(90)),
    secondary: ld(p.secondary.tone(40), p.secondary.tone(80)),
    onSecondary: ld(p.secondary.tone(100), p.secondary.tone(20)),
    secondaryContainer: ld(p.secondary.tone(90), p.secondary.tone(30)),
    onSecondaryContainer: ld(p.secondary.tone(10), p.secondary.tone(90)),
    tertiary: ld(p.tertiary.tone(40), p.tertiary.tone(80)),
    onTertiary: ld(p.tertiary.tone(100), p.tertiary.tone(20)),
    tertiaryContainer: ld(p.tertiary.tone(90), p.tertiary.tone(30)),
    onTertiaryContainer: ld(p.tertiary.tone(10), p.tertiary.tone(90)),
    error: ld(p.error.tone(40), p.error.tone(80)),
    onError: ld(p.error.tone(100), p.error.tone(20)),
    errorContainer: ld(p.error.tone(90), p.error.tone(30)),
    onErrorContainer: ld(p.error.tone(10), p.error.tone(90)),
    surface: ld(p.neutral.tone(98), p.neutral.tone(6)),
    onSurface: ld(p.neutral.tone(10), p.neutral.tone(90)),
    surfaceVariant: ld(p.neutralVariant.tone(90), p.neutralVariant.tone(30)),
    onSurfaceVariant: ld(
      p.neutralVariant.tone(30),
      p.neutralVariant.tone(80)
    ),
    surfaceContainerLowest: ld(p.neutral.tone(100), p.neutral.tone(4)),
    surfaceContainerLow: ld(p.neutral.tone(96), p.neutral.tone(10)),
    surfaceContainer: ld(p.neutral.tone(94), p.neutral.tone(12)),
    surfaceContainerHigh: ld(p.neutral.tone(92), p.neutral.tone(17)),
    surfaceContainerHighest: ld(p.neutral.tone(90), p.neutral.tone(22)),
    outline: ld(p.neutralVariant.tone(50), p.neutralVariant.tone(60)),
    outlineVariant: ld(p.neutralVariant.tone(80), p.neutralVariant.tone(30)),
    inverseSurface: ld(p.neutral.tone(20), p.neutral.tone(90)),
    inverseOnSurface: ld(p.neutral.tone(95), p.neutral.tone(20)),
    inversePrimary: ld(p.primary.tone(80), p.primary.tone(40)),
    scrim: ld(p.neutral.tone(0), p.neutral.tone(0)),
  };
}

const ICON = name => `url("chrome://browser/skin/material-icons/${name}.svg")`;

// Toolbar / tab / urlbar / menu icon slots -> Material icons.
// Every id here is a real built-in widget (see
// browser/themes/shared/toolbarbutton-icons.css); extension buttons
// keep their own icons.
export const MATERIAL_ICON_SLOTS = {
  "#back-button": "back",
  "#forward-button": "forward",
  "#reload-button": "reload",
  "#stop-button": "close",
  "#home-button": "home",
  "#bookmarks-toolbar-button": "bookmark",
  "#bookmarks-menu-button": "star",
  "#history-panelmenu": "history",
  "#downloads-button": "download",
  "#open-file-button": "open",
  "#screenshot-button": "fullscreen",
  "#save-page-button": "save",
  "#sync-button": "sync",
  "#send-tab-button": "send",
  "#new-window-button": "window",
  "#new-tab-button": "new-tab",
  "#privatebrowsing-button": "private",
  "#find-button": "search",
  "#print-button": "print",
  "#fullscreen-button": "fullscreen",
  "#preferences-button": "settings",
  "#PanelUI-menu-button": "menu",
  "#cut-button": "cut",
  "#copy-button": "copy",
  "#paste-button": "paste",
  "#zoom-out-button": "minus",
  "#zoom-in-button": "plus",
  "#nav-bar-overflow-button": "chevron-down",
  "#unified-extensions-button": "extension",
  "#sidebar-button": "sidebar",
  "#library-button": "library",
  "#alltabs-button": "chevron-down",
  "#star-button": "star",
  "#identity-icon": "lock",
  "#tracking-protection-icon": "shield",
  ".tab-close-button": "close",
  "#tabs-newtab-button": "plus",
  ".urlbarView-type-icon": "globe",
};

// ------------------------------------------------------------------
// Stylesheet construction (pure, unit-tested)
// ------------------------------------------------------------------

export function buildMaterialCss(seed, hueShift = 0) {
  let r = materialRoles(paletteFromSeed(seed, hueShift));
  let iconRules = Object.entries(MATERIAL_ICON_SLOTS)
    .map(([sel, name]) => `${sel} { list-style-image: ${ICON(name)} !important; }`)
    .join("\n");

  // Shared design tokens. Declared once and reused by the chrome
  // document and every internal page, so the whole browser speaks
  // one palette. Existing Firefox token names are remapped onto
  // Material roles -- that is what makes settings, add-ons, panels
  // and dialogs follow without restyling each page by hand -- and
  // the Material roles themselves are exposed as --md-* for
  // TieFox's own pages (about:tiefox*, TieShields panel).
  let tokens = `
    --md-primary: ${r.primary};
    --md-on-primary: ${r.onPrimary};
    --md-primary-container: ${r.primaryContainer};
    --md-on-primary-container: ${r.onPrimaryContainer};
    --md-secondary: ${r.secondary};
    --md-on-secondary: ${r.onSecondary};
    --md-secondary-container: ${r.secondaryContainer};
    --md-on-secondary-container: ${r.onSecondaryContainer};
    --md-tertiary: ${r.tertiary};
    --md-on-tertiary: ${r.onTertiary};
    --md-tertiary-container: ${r.tertiaryContainer};
    --md-on-tertiary-container: ${r.onTertiaryContainer};
    --md-error: ${r.error};
    --md-on-error: ${r.onError};
    --md-error-container: ${r.errorContainer};
    --md-on-error-container: ${r.onErrorContainer};
    --md-surface: ${r.surface};
    --md-on-surface: ${r.onSurface};
    --md-surface-variant: ${r.surfaceVariant};
    --md-on-surface-variant: ${r.onSurfaceVariant};
    --md-surface-container-lowest: ${r.surfaceContainerLowest};
    --md-surface-container-low: ${r.surfaceContainerLow};
    --md-surface-container: ${r.surfaceContainer};
    --md-surface-container-high: ${r.surfaceContainerHigh};
    --md-surface-container-highest: ${r.surfaceContainerHighest};
    --md-outline: ${r.outline};
    --md-outline-variant: ${r.outlineVariant};
    --md-inverse-surface: ${r.inverseSurface};
    --md-inverse-on-surface: ${r.inverseOnSurface};
    --md-inverse-primary: ${r.inversePrimary};
    --md-radius-xs: 8px;
    --md-radius-s: 12px;
    --md-radius-m: 16px;
    --md-radius-l: 24px;
    --md-radius-xl: 28px;
    --md-radius-full: 999px;
    --md-shadow: 0 1px 2px rgb(0 0 0 / 0.18), 0 4px 16px rgb(0 0 0 / 0.14);
    --md-font: "Roboto", "Segoe UI", "Noto Sans JP", "Hiragino Sans",
      system-ui, sans-serif;
  `;

  // Firefox token remap (in-content + panel + toolbar tokens).
  let firefoxTokens = `
    --background-color-canvas: ${r.surface};
    --background-color-box: ${r.surfaceContainerLow};
    --background-color-box-info: ${r.secondaryContainer};
    --background-color-list-item-hover: ${r.surfaceContainerHigh};
    --text-color: ${r.onSurface};
    --text-color-disabled: ${r.onSurfaceVariant};
    --text-color-error: ${r.error};
    --text-color-list-item-hover: ${r.onSurface};
    --border-color: ${r.outlineVariant};
    --border-color-error: ${r.error};
    --card-background-color: ${r.surfaceContainerLow};
    --card-border-color: ${r.outlineVariant};
    --card-border-radius: 16px;
    --card-box-shadow: none;
    --card-box-shadow-hover: var(--md-shadow);
    --color-accent-primary: ${r.primary};
    --color-accent-primary-hover: ${r.primary};
    --color-accent-primary-active: ${r.primary};
    --color-accent-primary-selected: ${r.primaryContainer};
    --text-color-accent-primary-selected: ${r.onPrimaryContainer};
    --link-color: ${r.primary};
    --link-color-hover: ${r.primary};
    --link-color-active: ${r.primary};
    --link-color-visited: ${r.tertiary};
    --focus-outline-color: ${r.primary};
    --button-background-color: ${r.surfaceContainerHigh};
    --button-background-color-hover: ${r.surfaceContainerHighest};
    --button-background-color-active: ${r.secondaryContainer};
    --button-text-color: ${r.onSurface};
    --button-border-color: transparent;
    --button-border-radius: 999px;
    --button-background-color-primary: ${r.primary};
    --button-background-color-primary-hover: ${r.primary};
    --button-background-color-primary-active: ${r.primary};
    --button-text-color-primary: ${r.onPrimary};
    --button-border-color-primary: transparent;
    --button-background-color-destructive: ${r.error};
    --button-background-color-destructive-hover: ${r.error};
    --button-background-color-destructive-active: ${r.error};
    --panel-background-color: ${r.surfaceContainerLow};
    --panel-background: ${r.surfaceContainerLow};
    --panel-text-color: ${r.onSurface};
    --panel-color: ${r.onSurface};
    --panel-border-color: ${r.outlineVariant};
    --panel-separator-color: ${r.outlineVariant};
    --panel-border-radius: 24px;
    --panel-padding: 12px;
    --arrowpanel-background: ${r.surfaceContainerLow};
    --arrowpanel-color: ${r.onSurface};
    --arrowpanel-border-color: ${r.outlineVariant};
    --arrowpanel-dimmed: ${r.surfaceContainerHigh};
    --arrowpanel-dimmed-further: ${r.surfaceContainerHighest};
    --toolbar-bgcolor: ${r.surfaceContainer};
    --toolbar-color: ${r.onSurface};
    --toolbar-field-background-color: ${r.surfaceContainerHighest};
    --toolbar-field-color: ${r.onSurface};
    --toolbar-field-border-color: transparent;
    --toolbar-field-focus-background-color: ${r.surfaceContainerLowest};
    --toolbar-field-focus-color: ${r.onSurface};
    --toolbar-field-focus-border-color: ${r.primary};
    --toolbarbutton-icon-fill: ${r.onSurfaceVariant};
    --toolbarbutton-hover-background: ${r.surfaceContainerHighest};
    --toolbarbutton-active-background: ${r.secondaryContainer};
    --toolbarbutton-checked-background: ${r.secondaryContainer};
    --tab-selected-bgcolor: ${r.surfaceContainerLowest};
    --tab-selected-textcolor: ${r.onSurface};
    --tab-hover-background-color: ${r.surfaceContainerHigh};
    --tabs-navbar-separator-color: transparent;
    --chrome-content-separator-color: ${r.outlineVariant};
    --toolbox-background-color: ${r.surfaceContainer};
    --toolbox-text-color: ${r.onSurface};
    --sidebar-background-color: ${r.surfaceContainerLow};
    --sidebar-text-color: ${r.onSurface};
    --sidebar-border-color: ${r.outlineVariant};
    --input-border-color: ${r.outline};
    --message-bar-background-color-warning: ${r.tertiaryContainer};
    --message-bar-text-color-warning: ${r.onTertiaryContainer};
    --in-content-page-background: ${r.surface};
    --in-content-page-color: ${r.onSurface};
    --in-content-box-background: ${r.surfaceContainerLow};
    --in-content-box-border-color: ${r.outlineVariant};
    --in-content-primary-button-background: ${r.primary};
    --in-content-primary-button-text-color: ${r.onPrimary};
    --in-content-link-color: ${r.primary};
    --in-content-accent-color: ${r.primary};
    --in-content-focus-outline-color: ${r.primary};
    --newtab-background-color: ${r.surface};
    --newtab-background-color-secondary: ${r.surfaceContainerLow};
    --newtab-text-primary-color: ${r.onSurface};
    --newtab-text-secondary-color: ${r.onSurfaceVariant};
    --newtab-card-background-color: ${r.surfaceContainerLow};
    --newtab-element-hover-color: ${r.surfaceContainerHigh};
    --newtab-element-active-color: ${r.secondaryContainer};
    --newtab-primary-action-background: ${r.primary};
    --newtab-primary-element-text-color: ${r.onPrimary};
    --tf-accent: ${r.primary};
    --tf-accent-fg: ${r.onPrimary};
    --tiefox-accent: ${r.primary};
    scrollbar-color: ${r.outline} transparent;
  `;

  return `
@media not (forced-colors) {

/* ================= Browser chrome =================
   Tab strip, titlebar, navigation bar, urlbar + results, bookmarks
   toolbar, sidebar / vertical tabs, find bar, status panel,
   notifications, panels, menus, context menus, dialogs anchored in
   the browser window, customization mode, TieShields panel. */
@-moz-document url-prefix("chrome://browser/content/") {
  :root {
    ${tokens}
    ${firefoxTokens}
    font-family: var(--md-font) !important;
  }

  /* --- Toolbox / tab strip / titlebar --- */
  #navigator-toolbox {
    background: var(--md-surface-container) !important;
    color: var(--md-on-surface) !important;
    border-bottom: none !important;
    box-shadow: none !important;
  }
  #titlebar, #TabsToolbar {
    background: var(--md-surface-container) !important;
    color: var(--md-on-surface-variant) !important;
  }
  .tabbrowser-tab { padding-inline: 2px !important; }
  .tab-background {
    border-radius: var(--md-radius-m) var(--md-radius-m) 0 0 !important;
    margin-block: 4px 0 !important;
    background: transparent !important;
    box-shadow: none !important;
    outline: none !important;
  }
  .tabbrowser-tab:hover .tab-background {
    background: var(--md-surface-container-high) !important;
  }
  .tabbrowser-tab[selected] .tab-background {
    background: var(--md-surface) !important;
    box-shadow: none !important;
  }
  .tabbrowser-tab[selected] .tab-label {
    color: var(--md-on-surface) !important;
    font-weight: 600 !important;
  }
  .tab-label { color: var(--md-on-surface-variant) !important; }
  .tab-line { display: none !important; }
  .tab-close-button {
    border-radius: var(--md-radius-full) !important;
    color: var(--md-on-surface-variant) !important;
  }
  .tab-close-button:hover {
    background: var(--md-error-container) !important;
    color: var(--md-on-error-container) !important;
  }
  .tab-icon-overlay, .tab-audio-button {
    border-radius: var(--md-radius-full) !important;
    background: var(--md-secondary-container) !important;
    color: var(--md-on-secondary-container) !important;
  }
  #tabs-newtab-button, #new-tab-button, #alltabs-button {
    border-radius: var(--md-radius-full) !important;
    color: var(--md-on-surface-variant) !important;
  }
  #tabs-newtab-button:hover, #alltabs-button:hover {
    background: var(--md-secondary-container) !important;
    color: var(--md-on-secondary-container) !important;
  }
  .tab-group-label, .tab-group-line {
    border-radius: var(--md-radius-full) !important;
  }
  #tabbrowser-tabs[orient="vertical"] .tab-background,
  .tabbrowser-tab[vertical] .tab-background {
    border-radius: var(--md-radius-full) !important;
    margin: 2px 6px !important;
  }
  #tabbrowser-tabs[orient="vertical"] .tabbrowser-tab[selected] .tab-background {
    background: var(--md-secondary-container) !important;
  }
  #tabbrowser-tabs[orient="vertical"] .tabbrowser-tab[selected] .tab-label {
    color: var(--md-on-secondary-container) !important;
  }

  /* --- Navigation bar + toolbar buttons --- */
  #nav-bar, #PersonalToolbar, #toolbar-menubar {
    background: var(--md-surface) !important;
    color: var(--md-on-surface) !important;
    border: none !important;
    box-shadow: none !important;
  }
  .toolbarbutton-1, .toolbarbutton-1 > .toolbarbutton-icon,
  .toolbarbutton-1 > .toolbarbutton-badge-stack {
    border-radius: var(--md-radius-full) !important;
  }
  .toolbarbutton-1 {
    color: var(--md-on-surface-variant) !important;
    --toolbarbutton-icon-fill: var(--md-on-surface-variant);
  }
  .toolbarbutton-1:hover {
    background: var(--md-surface-container-high) !important;
    color: var(--md-on-surface) !important;
  }
  .toolbarbutton-1:active, .toolbarbutton-1[open],
  .toolbarbutton-1[checked] {
    background: var(--md-secondary-container) !important;
    color: var(--md-on-secondary-container) !important;
    --toolbarbutton-icon-fill: var(--md-on-secondary-container);
  }
  .toolbarbutton-1[disabled] { opacity: 0.38 !important; }
  .toolbarbutton-badge {
    background: var(--md-error) !important;
    color: var(--md-on-error) !important;
    border-radius: var(--md-radius-full) !important;
  }
  #back-button, #forward-button { border-radius: var(--md-radius-full) !important; }

  /* --- Urlbar / search bar --- */
  #urlbar, #searchbar {
    border-radius: var(--md-radius-full) !important;
    background: var(--md-surface-container-highest) !important;
    color: var(--md-on-surface) !important;
    border: 1px solid transparent !important;
    box-shadow: none !important;
  }
  #urlbar[focused], #searchbar:focus-within {
    background: var(--md-surface-container-lowest) !important;
    border-color: var(--md-primary) !important;
    outline: 2px solid var(--md-primary-container) !important;
    outline-offset: 0 !important;
  }
  #urlbar[open] {
    border-radius: var(--md-radius-xl) !important;
    box-shadow: var(--md-shadow) !important;
  }
  #urlbar-input, .urlbar-input-box, #searchbar input {
    color: var(--md-on-surface) !important;
    font-family: var(--md-font) !important;
  }
  #urlbar-input::placeholder { color: var(--md-on-surface-variant) !important; }
  .urlbarView {
    background: var(--md-surface-container-low) !important;
    color: var(--md-on-surface) !important;
    border-radius: 0 0 var(--md-radius-xl) var(--md-radius-xl) !important;
    border: none !important;
  }
  .urlbarView-row { border-radius: var(--md-radius-m) !important; margin-inline: 8px !important; }
  .urlbarView-row[selected] {
    background: var(--md-secondary-container) !important;
    color: var(--md-on-secondary-container) !important;
  }
  .urlbarView-url { color: var(--md-primary) !important; }
  .urlbarView-title-separator, .urlbarView-action { color: var(--md-on-surface-variant) !important; }
  #identity-box, #tracking-protection-icon-container,
  .urlbar-page-action, #star-button-box, #page-action-buttons > * {
    border-radius: var(--md-radius-full) !important;
    color: var(--md-on-surface-variant) !important;
  }
  #identity-box:hover, .urlbar-page-action:hover {
    background: var(--md-surface-container-high) !important;
  }
  #star-button[starred] { fill: var(--md-tertiary) !important; color: var(--md-tertiary) !important; }
  #urlbar-zoom-button {
    border-radius: var(--md-radius-full) !important;
    background: var(--md-secondary-container) !important;
    color: var(--md-on-secondary-container) !important;
  }
  #urlbar-searchmode-indicator, .searchmode-switcher {
    border-radius: var(--md-radius-full) !important;
    background: var(--md-primary-container) !important;
    color: var(--md-on-primary-container) !important;
  }

  /* --- Bookmarks toolbar --- */
  .bookmark-item {
    border-radius: var(--md-radius-full) !important;
    color: var(--md-on-surface-variant) !important;
    padding-inline: 10px !important;
  }
  .bookmark-item:hover {
    background: var(--md-surface-container-high) !important;
    color: var(--md-on-surface) !important;
  }
  .bookmark-item[open] {
    background: var(--md-secondary-container) !important;
    color: var(--md-on-secondary-container) !important;
  }

  /* --- Sidebar (classic + revamp + vertical tabs) --- */
  #sidebar-box, #sidebar-main, .sidebar-panel, #sidebar-header {
    background: var(--md-surface-container-low) !important;
    color: var(--md-on-surface) !important;
    border-color: var(--md-outline-variant) !important;
  }
  #sidebar-splitter { background: var(--md-outline-variant) !important; border: none !important; }
  .sidebar-placesTree treechildren::-moz-tree-row(selected),
  treechildren::-moz-tree-row(selected) {
    background: var(--md-secondary-container) !important;
  }
  treechildren::-moz-tree-cell-text(selected) {
    color: var(--md-on-secondary-container) !important;
  }

  /* --- Find bar --- */
  findbar, .findbar-container {
    background: var(--md-surface-container) !important;
    color: var(--md-on-surface) !important;
    border-top: 1px solid var(--md-outline-variant) !important;
  }
  .findbar-textbox {
    border-radius: var(--md-radius-full) !important;
    background: var(--md-surface-container-highest) !important;
    color: var(--md-on-surface) !important;
    border: 1px solid transparent !important;
    padding-inline: 14px !important;
  }
  .findbar-textbox[focused] { border-color: var(--md-primary) !important; }
  .findbar-button, .findbar-find-previous, .findbar-find-next,
  .findbar-closebutton {
    border-radius: var(--md-radius-full) !important;
    color: var(--md-on-surface-variant) !important;
  }
  .findbar-button[checked] {
    background: var(--md-secondary-container) !important;
    color: var(--md-on-secondary-container) !important;
  }

  /* --- Panels: app menu, downloads, identity/trust, protections,
         unified extensions, overflow, customization, page info --- */
  panel, .panel-arrowcontent, menupopup, .menupopup-arrowscrollbox {
    --panel-background-color: var(--md-surface-container-low);
    --panel-text-color: var(--md-on-surface);
    background: var(--md-surface-container-low) !important;
    color: var(--md-on-surface) !important;
    border: 1px solid var(--md-outline-variant) !important;
    border-radius: var(--md-radius-xl) !important;
    box-shadow: var(--md-shadow) !important;
    padding: 8px !important;
  }
  .panel-header, .panel-subview-header {
    color: var(--md-on-surface) !important;
    border-bottom: 1px solid var(--md-outline-variant) !important;
  }
  .subviewbutton, .panel-subview-body .toolbarbutton-1,
  .unified-extensions-item, .download-state, .identity-popup-section {
    border-radius: var(--md-radius-m) !important;
    color: var(--md-on-surface) !important;
  }
  .subviewbutton:hover, .unified-extensions-item:hover,
  .download-state:hover {
    background: var(--md-surface-container-high) !important;
  }
  .subviewbutton[checked], .subviewbutton:active {
    background: var(--md-secondary-container) !important;
    color: var(--md-on-secondary-container) !important;
  }
  .panel-separator, toolbarseparator, menuseparator {
    border-color: var(--md-outline-variant) !important;
    color: var(--md-outline-variant) !important;
  }
  #appMenu-fxa-label, .panel-banner-item {
    background: var(--md-primary-container) !important;
    color: var(--md-on-primary-container) !important;
    border-radius: var(--md-radius-m) !important;
  }
  .downloadProgress, progress {
    accent-color: var(--md-primary) !important;
    border-radius: var(--md-radius-full) !important;
  }
  #downloadsPanel-mainView, #identity-popup, #trustpanel-popup,
  #protections-popup, #unified-extensions-panel, #appMenu-popup,
  #customization-container, #pageActionPanel {
    background: var(--md-surface-container-low) !important;
    color: var(--md-on-surface) !important;
  }
  #customization-container { background: var(--md-surface) !important; }
  .customizationmode-button, #customization-done-button {
    border-radius: var(--md-radius-full) !important;
    background: var(--md-primary) !important;
    color: var(--md-on-primary) !important;
  }

  /* --- Menus + context menus --- */
  menu, menuitem {
    border-radius: var(--md-radius-s) !important;
    color: var(--md-on-surface) !important;
    padding-block: 6px !important;
  }
  menu[_moz-menuactive], menuitem[_moz-menuactive] {
    background: var(--md-secondary-container) !important;
    color: var(--md-on-secondary-container) !important;
  }
  menu[disabled], menuitem[disabled] { color: var(--md-on-surface-variant) !important; opacity: 0.5 !important; }
  .menu-accel, .menu-iconic-accel { color: var(--md-on-surface-variant) !important; }

  /* --- Notifications, infobars, permission prompts --- */
  notification-message, .notificationbox-stack, #notification-popup,
  .popup-notification-body, .infobar {
    background: var(--md-surface-container-low) !important;
    color: var(--md-on-surface) !important;
    border: 1px solid var(--md-outline-variant) !important;
    border-radius: var(--md-radius-l) !important;
    box-shadow: var(--md-shadow) !important;
  }
  .notification-button, .popup-notification-button {
    border-radius: var(--md-radius-full) !important;
    background: var(--md-primary) !important;
    color: var(--md-on-primary) !important;
  }
  .notification-close, .messageCloseButton {
    border-radius: var(--md-radius-full) !important;
    color: var(--md-on-surface-variant) !important;
  }

  /* --- Content frame, status panel, splitter, PiP --- */
  #tabbrowser-tabpanels, .browserStack, #browser {
    background: var(--md-surface) !important;
  }
  #statuspanel-label {
    background: var(--md-inverse-surface) !important;
    color: var(--md-inverse-on-surface) !important;
    border: none !important;
    border-radius: var(--md-radius-full) !important;
    padding: 4px 14px !important;
    margin: 8px !important;
  }
  tooltip {
    background: var(--md-inverse-surface) !important;
    color: var(--md-inverse-on-surface) !important;
    border: none !important;
    border-radius: var(--md-radius-s) !important;
    padding: 6px 10px !important;
  }
  .split-view-splitter, #sidebar-splitter { background: var(--md-outline-variant) !important; }

  /* --- TieShields panel (inline-styled DOM: !important wins) --- */
  #tieshields-panel {
    background: var(--md-surface-container-low) !important;
    color: var(--md-on-surface) !important;
    border-radius: var(--md-radius-xl) !important;
    border: 1px solid var(--md-outline-variant) !important;
    box-shadow: var(--md-shadow) !important;
    font-family: var(--md-font) !important;
  }
  #tieshields-panel button { border-radius: var(--md-radius-full) !important; }
  #tieshields-panel [role="switch"][aria-checked="true"] {
    background: var(--md-primary) !important;
  }
  #tieshields-panel [role="switch"][aria-checked="false"] {
    background: var(--md-surface-container-highest) !important;
    outline: 2px solid var(--md-outline) !important;
    outline-offset: -2px !important;
  }
  #tieshields-panel [role="switch"] > * {
    background: var(--md-on-primary) !important;
    border-radius: var(--md-radius-full) !important;
  }
  #tieshields-panel [role="switch"][aria-checked="false"] > * {
    background: var(--md-outline) !important;
  }

  /* --- Icons (original Material-style SVGs) --- */
  ${iconRules}
  .toolbarbutton-icon, .menu-iconic-icon, .tab-icon-image {
    -moz-context-properties: fill, fill-opacity, stroke !important;
  }
  #identity-icon { fill: var(--md-primary) !important; }
  #tracking-protection-icon { fill: var(--md-tertiary) !important; }
  #star-button { fill: var(--md-on-surface-variant) !important; }

  @media (prefers-reduced-motion: no-preference) {
    .tab-background, .toolbarbutton-1, .bookmark-item, #urlbar,
    .subviewbutton, menu, menuitem {
      transition: background-color 160ms ease, color 160ms ease !important;
    }
  }
}

/* ================= Internal pages =================
   Every about: page (preferences/settings, addons, newtab, home,
   welcome, privatebrowsing, firefoxview, logins, protections,
   config, support, profiles, memory, networking, cache, reader,
   sessionrestore, neterror/info pages, tiefox + tiefox-settings,
   blocked/debug pages), mozapps dialogs and gre internal docs. */
@-moz-document url-prefix("about:"),
  url-prefix("chrome://mozapps/content/"),
  url-prefix("chrome://global/content/"),
  url-prefix("resource://gre/"),
  url-prefix("view-source:") {
  :root {
    ${tokens}
    ${firefoxTokens}
    font-family: var(--md-font) !important;
    color-scheme: light dark;
  }
  body, html {
    background: var(--md-surface) !important;
    color: var(--md-on-surface) !important;
    font-family: var(--md-font) !important;
  }
  a { color: var(--md-primary) !important; }
  a:visited { color: var(--md-tertiary) !important; }
  h1, h2, h3 { color: var(--md-on-surface) !important; font-weight: 600 !important; }
  ::selection { background: var(--md-primary-container) !important; color: var(--md-on-primary-container) !important; }

  /* Cards, boxes, dialogs, message bars */
  .card, .box, fieldset, .dialogBox, dialog, .modal,
  .addon-card, .recommended-addon-card, .top-site-outer .tile,
  .card-outer, .ds-card, .section-card, .info-box, .message-bar,
  moz-message-bar, .container, .main-content, .category {
    border-radius: var(--md-radius-l) !important;
  }
  .card, .addon-card, .card-outer, .ds-card, .section-card,
  fieldset, .info-box {
    background: var(--md-surface-container-low) !important;
    color: var(--md-on-surface) !important;
    border: 1px solid var(--md-outline-variant) !important;
    box-shadow: none !important;
  }
  dialog, .dialogBox, .modal {
    background: var(--md-surface-container-low) !important;
    color: var(--md-on-surface) !important;
    border: none !important;
    border-radius: var(--md-radius-xl) !important;
    box-shadow: var(--md-shadow) !important;
  }
  dialog::backdrop { background: rgb(0 0 0 / 0.4) !important; }
  .message-bar, moz-message-bar {
    background: var(--md-tertiary-container) !important;
    color: var(--md-on-tertiary-container) !important;
    border: none !important;
  }

  /* Buttons: filled / tonal / outlined / text, pill shaped */
  button, .button, input[type="button"], input[type="submit"],
  moz-button, .primary-button, .footer-button {
    border-radius: var(--md-radius-full) !important;
    font-family: var(--md-font) !important;
    font-weight: 600 !important;
    min-height: 40px !important;
    padding-inline: 20px !important;
    background: var(--md-surface-container-high) !important;
    color: var(--md-on-surface) !important;
    border: 1px solid transparent !important;
    box-shadow: none !important;
  }
  button:hover, .button:hover { background: var(--md-surface-container-highest) !important; }
  button:active, .button:active {
    background: var(--md-secondary-container) !important;
    color: var(--md-on-secondary-container) !important;
  }
  button.primary, .primary-button, button[type="submit"],
  input[type="submit"], .button-primary, moz-button[type="primary"] {
    background: var(--md-primary) !important;
    color: var(--md-on-primary) !important;
  }
  button.destructive, .button-destructive, .danger-button {
    background: var(--md-error) !important;
    color: var(--md-on-error) !important;
  }
  button:disabled, .button:disabled { opacity: 0.38 !important; }
  button:focus-visible, a:focus-visible, input:focus-visible,
  select:focus-visible, textarea:focus-visible, [tabindex]:focus-visible {
    outline: 2px solid var(--md-primary) !important;
    outline-offset: 2px !important;
  }

  /* Text fields, selects, textareas: filled, rounded top */
  input[type="text"], input[type="search"], input[type="url"],
  input[type="email"], input[type="password"], input[type="number"],
  input:not([type]), select, textarea, moz-input-search,
  .search-input, #search-input, .textbox {
    border-radius: var(--md-radius-s) var(--md-radius-s) 4px 4px !important;
    background: var(--md-surface-container-highest) !important;
    color: var(--md-on-surface) !important;
    border: none !important;
    border-bottom: 2px solid var(--md-on-surface-variant) !important;
    min-height: 48px !important;
    padding-inline: 16px !important;
    font-family: var(--md-font) !important;
    box-shadow: none !important;
  }
  input:focus, select:focus, textarea:focus {
    border-bottom-color: var(--md-primary) !important;
    outline: none !important;
  }
  input::placeholder, textarea::placeholder { color: var(--md-on-surface-variant) !important; }
  input[type="color"] {
    border-radius: var(--md-radius-full) !important;
    border: 2px solid var(--md-outline-variant) !important;
    padding: 2px !important;
    background: var(--md-surface-container-low) !important;
  }
  input[type="range"] { accent-color: var(--md-primary) !important; }
  input[type="checkbox"], input[type="radio"] {
    accent-color: var(--md-primary) !important;
    width: 20px !important;
    height: 20px !important;
  }
  input[type="checkbox"] { border-radius: 4px !important; }

  /* Switches / toggles (settings, addons, TieFox settings) */
  .toggle-button, moz-toggle, [role="switch"] {
    border-radius: var(--md-radius-full) !important;
  }
  .toggle-button[aria-pressed="true"], [role="switch"][aria-checked="true"] {
    background: var(--md-primary) !important;
  }

  /* Settings + add-ons category navigation */
  #categories, .categories, .sidebar, #category-box, .category-list {
    background: var(--md-surface-container-low) !important;
    color: var(--md-on-surface) !important;
    border: none !important;
    border-radius: var(--md-radius-l) !important;
  }
  .category, .category-item, #categories > * {
    border-radius: var(--md-radius-full) !important;
    color: var(--md-on-surface-variant) !important;
    margin-inline: 8px !important;
  }
  .category[selected], .category-item[selected], .category[aria-selected="true"] {
    background: var(--md-secondary-container) !important;
    color: var(--md-on-secondary-container) !important;
    font-weight: 600 !important;
  }
  .category:hover, .category-item:hover {
    background: var(--md-surface-container-high) !important;
  }
  .sticky-container, .main-heading, .header, .page-header {
    background: var(--md-surface) !important;
    color: var(--md-on-surface) !important;
    border-bottom: 1px solid var(--md-outline-variant) !important;
  }
  .search-container input, #header-search input {
    border-radius: var(--md-radius-full) !important;
    border-bottom: none !important;
  }

  /* Tables (about:config, support, memory, networking, cache) */
  table { border-collapse: separate !important; border-spacing: 0 !important; }
  th {
    background: var(--md-surface-container-high) !important;
    color: var(--md-on-surface) !important;
    font-weight: 600 !important;
  }
  td, th { border-color: var(--md-outline-variant) !important; padding: 8px 12px !important; }
  tr:nth-child(even) td { background: var(--md-surface-container-low) !important; }
  tr:hover td { background: var(--md-surface-container-high) !important; }
  code, pre, .mono {
    background: var(--md-surface-container-high) !important;
    color: var(--md-on-surface) !important;
    border-radius: var(--md-radius-s) !important;
  }

  /* New tab / home */
  .search-wrapper input, .search-handoff-button, #newtab-search-text {
    border-radius: var(--md-radius-full) !important;
    background: var(--md-surface-container-highest) !important;
    color: var(--md-on-surface) !important;
    border: none !important;
    box-shadow: none !important;
    min-height: 52px !important;
  }
  .top-site-outer .tile, .top-site-outer .icon-wrapper {
    background: var(--md-surface-container-low) !important;
    border: 1px solid var(--md-outline-variant) !important;
    border-radius: var(--md-radius-l) !important;
    box-shadow: none !important;
  }
  .top-site-outer:hover .tile { background: var(--md-surface-container-high) !important; }
  .ds-card, .card-outer { border-radius: var(--md-radius-l) !important; }
  .context-menu, .context-menu-list {
    background: var(--md-surface-container-low) !important;
    color: var(--md-on-surface) !important;
    border-radius: var(--md-radius-l) !important;
    box-shadow: var(--md-shadow) !important;
    border: 1px solid var(--md-outline-variant) !important;
  }
  .context-menu-item:hover { background: var(--md-surface-container-high) !important; }

  /* Welcome / onboarding, private browsing, Firefox View, logins,
     protections: hero surfaces + primary actions */
  .welcome-container, .onboarding-container, .private-browsing,
  .firefoxview, .logins, .protections {
    background: var(--md-surface) !important;
    color: var(--md-on-surface) !important;
  }
  .primary-cta, .cta-button, .get-started-button {
    background: var(--md-primary) !important;
    color: var(--md-on-primary) !important;
    border-radius: var(--md-radius-full) !important;
    min-height: 48px !important;
    padding-inline: 28px !important;
  }
  .secondary-cta, .skip-button {
    background: transparent !important;
    color: var(--md-primary) !important;
    border-radius: var(--md-radius-full) !important;
  }
  .progress-bar, .step-indicator .active {
    background: var(--md-primary) !important;
    border-radius: var(--md-radius-full) !important;
  }

  /* Error / info pages (neterror, certerror, blocked, crashed) */
  .errorPageContainer, .container, #errorPageContainer {
    background: var(--md-surface) !important;
    color: var(--md-on-surface) !important;
  }
  #errorTitle, .title-text { color: var(--md-on-surface) !important; }
  #advancedButton, .advanced-button {
    background: transparent !important;
    color: var(--md-primary) !important;
  }

  /* Reader view */
  .reader-toolbar, #reader-toolbar {
    background: var(--md-surface-container-low) !important;
    color: var(--md-on-surface) !important;
    border-radius: var(--md-radius-l) !important;
    box-shadow: var(--md-shadow) !important;
  }
  .reader-toolbar button, .dropdown-popup {
    border-radius: var(--md-radius-m) !important;
  }

  /* In-content icon slots */
  .category-icon, .addon-icon, .icon {
    -moz-context-properties: fill, fill-opacity, stroke !important;
    fill: var(--md-on-surface-variant) !important;
  }
  .category[selected] .category-icon { fill: var(--md-on-secondary-container) !important; }

  @media (prefers-reduced-motion: no-preference) {
    button, .button, .card, .category, .top-site-outer .tile {
      transition: background-color 160ms ease, color 160ms ease !important;
    }
  }
}

/* ================= DevTools (palette only) =================
   DevTools owns its layout/theme engine; feed it the palette so it
   does not stay a foreign-coloured island. */
@-moz-document url-prefix("chrome://devtools/") {
  :root {
    --theme-body-background: ${r.surface};
    --theme-body-color: ${r.onSurface};
    --theme-sidebar-background: ${r.surfaceContainerLow};
    --theme-toolbar-background: ${r.surfaceContainer};
    --theme-toolbar-color: ${r.onSurface};
    --theme-selection-background: ${r.primary};
    --theme-selection-color: ${r.onPrimary};
    --theme-highlight-blue: ${r.primary};
    --theme-highlight-purple: ${r.tertiary};
    --theme-highlight-red: ${r.error};
    --theme-splitter-color: ${r.outlineVariant};
  }
}
}
`;
}

// ------------------------------------------------------------------
// Runtime: register / unregister the agent sheet, follow prefs,
// rotate the seed hue while dynamic colour is on.
// ------------------------------------------------------------------

let registeredUri = null;
let hueShift = 0;
let rotateTimer = null;
let observerRegistered = false;

function styleSheetService() {
  return Cc["@mozilla.org/content/style-sheet-service;1"].getService(
    Ci.nsIStyleSheetService
  );
}

function prefString(name, fallback) {
  try {
    return Services.prefs.getStringPref(name, fallback);
  } catch {
    return fallback;
  }
}
function prefBool(name, fallback) {
  try {
    return Services.prefs.getBoolPref(name, fallback);
  } catch {
    return fallback;
  }
}
function prefInt(name, fallback) {
  try {
    return Services.prefs.getIntPref(name, fallback);
  } catch {
    return fallback;
  }
}

export const TieFoxMaterialTheme = {
  isSelected() {
    return prefString(PREF_THEME_PRESET, "") === MATERIAL_PRESET_ID;
  },

  // Apply (or remove) the sheet to match current prefs. Safe to
  // call repeatedly; the old sheet is always unregistered first so
  // seed/rotation changes never stack sheets.
  apply() {
    let sss = styleSheetService();
    if (registeredUri) {
      try {
        if (sss.sheetRegistered(registeredUri, sss.AGENT_SHEET)) {
          sss.unregisterSheet(registeredUri, sss.AGENT_SHEET);
        }
      } catch {}
      registeredUri = null;
    }
    this._syncRotationTimer();
    if (!this.isSelected()) {
      return false;
    }
    let css = buildMaterialCss(
      prefString(PREF_MATERIAL_SEED, DEFAULT_SEED),
      hueShift
    );
    let uri = Services.io.newURI(
      "data:text/css;charset=utf-8," + encodeURIComponent(css)
    );
    sss.loadAndRegisterSheet(uri, sss.AGENT_SHEET);
    registeredUri = uri;
    return true;
  },

  select() {
    Services.prefs.setStringPref(PREF_THEME_PRESET, MATERIAL_PRESET_ID);
    // Pref observer applies; apply directly too so callers in the
    // same tick (settings UI) see it even before notification.
    return this.apply();
  },

  deselect() {
    if (this.isSelected()) {
      Services.prefs.setStringPref(PREF_THEME_PRESET, "");
    }
    hueShift = 0;
    return this.apply();
  },

  _syncRotationTimer() {
    let minutes = prefInt(PREF_MATERIAL_ROTATE_MINUTES, 5);
    let want =
      this.isSelected() &&
      prefBool(PREF_MATERIAL_DYNAMIC, true) &&
      minutes > 0;
    if (!want) {
      if (rotateTimer) {
        rotateTimer.cancel();
        rotateTimer = null;
      }
      return;
    }
    if (rotateTimer) {
      return;
    }
    rotateTimer = Cc["@mozilla.org/timer;1"].createInstance(Ci.nsITimer);
    rotateTimer.initWithCallback(
      {
        notify: () => {
          hueShift = (hueShift + 1) % 360;
          try {
            this.apply();
          } catch (e) {
            console.error("TieFox Material theme rotation failed", e);
          }
        },
      },
      Math.max(1, minutes) * 60 * 1000,
      Ci.nsITimer.TYPE_REPEATING_SLACK
    );
  },

  init() {
    if (!observerRegistered) {
      observerRegistered = true;
      Services.prefs.addObserver("tiefox.theme.", {
        observe: () => {
          try {
            this.apply();
          } catch (e) {
            console.error("TieFox Material theme apply failed", e);
          }
        },
      });
    }
    this.apply();
  },
};
