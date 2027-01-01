/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Pure-logic tests for the built-in Material theme: palette
// generation, dynamic-colour rotation input, and -- most
// importantly -- stylesheet coverage. The theme must reach every
// built-in surface, not just the toolbar, so coverage assertions
// are explicit per surface. If a surface is dropped from the CSS,
// this test fails instead of the theme silently becoming a
// toolbar-only recolour.

const {
  buildMaterialCss,
  paletteFromSeed,
  materialRoles,
  parseSeed,
  MATERIAL_ICON_SLOTS,
  DEFAULT_SEED,
} = ChromeUtils.importESModule(
  "resource:///modules/TieFoxMaterialTheme.sys.mjs"
);

add_task(async function test_seed_parsing() {
  Assert.deepEqual(parseSeed("#6750a4"), { r: 0x67, g: 0x50, b: 0xa4 });
  Assert.deepEqual(parseSeed("6750a4"), { r: 0x67, g: 0x50, b: 0xa4 });
  // Invalid seeds fall back to the default instead of throwing.
  Assert.deepEqual(parseSeed("not-a-colour"), parseSeed(DEFAULT_SEED));
  Assert.deepEqual(parseSeed(""), parseSeed(DEFAULT_SEED));
  Assert.deepEqual(parseSeed(null), parseSeed(DEFAULT_SEED));
});

add_task(async function test_palette_roles() {
  let roles = materialRoles(paletteFromSeed("#6750a4"));
  for (let key of [
    "primary",
    "onPrimary",
    "primaryContainer",
    "secondaryContainer",
    "tertiaryContainer",
    "error",
    "surface",
    "onSurface",
    "surfaceContainerLow",
    "surfaceContainerHighest",
    "outline",
    "outlineVariant",
    "inverseSurface",
  ]) {
    Assert.ok(
      roles[key].startsWith("light-dark("),
      `${key} follows light/dark: ${roles[key]}`
    );
  }
  // A grey seed still yields a usable (non-grey) primary.
  let grey = materialRoles(paletteFromSeed("#808080"));
  Assert.ok(!grey.primary.includes(" 0.0%"), "grey seed is clamped");
});

add_task(async function test_dynamic_rotation_changes_palette() {
  let a = buildMaterialCss("#6750a4", 0);
  let b = buildMaterialCss("#6750a4", 120);
  Assert.notEqual(a, b, "hue rotation changes the generated sheet");
  Assert.equal(
    buildMaterialCss("#6750a4", 360),
    a,
    "full rotation returns to the seed palette"
  );
});

add_task(async function test_stylesheet_coverage() {
  let css = buildMaterialCss("#6750a4", 0);
  let required = [
    // Scoping: chrome + every internal page, never web content.
    '@-moz-document url-prefix("chrome://browser/content/")',
    'url-prefix("about:")',
    'url-prefix("chrome://mozapps/content/")',
    'url-prefix("chrome://global/content/")',
    'url-prefix("chrome://devtools/")',
    "@media not (forced-colors)",
    // Browser chrome surfaces.
    "#navigator-toolbox",
    ".tab-background",
    ".tab-close-button",
    "#nav-bar",
    ".toolbarbutton-1",
    "#urlbar",
    ".urlbarView-row[selected]",
    "#identity-box",
    ".bookmark-item",
    "#sidebar-box",
    "findbar",
    ".findbar-textbox",
    "panel",
    ".subviewbutton",
    "#appMenu-popup",
    "#downloadsPanel-mainView",
    "#identity-popup",
    "#protections-popup",
    "#unified-extensions-panel",
    "menuitem[_moz-menuactive]",
    "notification-message",
    "#statuspanel-label",
    "tooltip",
    // TieShields panel, including its switches.
    "#tieshields-panel",
    '#tieshields-panel [role="switch"][aria-checked="true"]',
    // Internal pages: settings/addons navigation, cards, forms.
    "#categories",
    ".category[selected]",
    ".addon-card",
    "button.primary",
    "button.destructive",
    'input[type="text"]',
    'input[type="checkbox"]',
    "select",
    "textarea",
    "dialog",
    "table",
    // New tab / home, welcome, error pages, reader.
    ".search-wrapper input",
    ".top-site-outer .tile",
    ".primary-cta",
    ".errorPageContainer",
    ".reader-toolbar",
    // Token remap that carries the palette into pages we do not
    // restyle element-by-element.
    "--background-color-canvas:",
    "--button-background-color-primary:",
    "--panel-background-color:",
    "--toolbar-bgcolor:",
    "--in-content-page-background:",
    "--newtab-background-color:",
    "--md-primary:",
    "--md-surface-container-low:",
  ];
  for (let needle of required) {
    Assert.ok(css.includes(needle), `stylesheet covers ${needle}`);
  }
  // Flat design: no gradients anywhere.
  Assert.ok(!css.includes("gradient"), "flat: no gradients");
  // Balanced braces (a truncated sheet would silently half-apply).
  Assert.equal(
    (css.match(/{/g) || []).length,
    (css.match(/}/g) || []).length,
    "braces balance"
  );
});

add_task(async function test_material_icons() {
  let slots = Object.entries(MATERIAL_ICON_SLOTS);
  Assert.greater(slots.length, 30, "icon coverage is broad");
  let css = buildMaterialCss("#6750a4", 0);
  for (let [selector, name] of slots) {
    Assert.ok(
      css.includes(
        `${selector} { list-style-image: url("chrome://browser/skin/material-icons/${name}.svg")`
      ),
      `${selector} uses material icon ${name}`
    );
  }
});
