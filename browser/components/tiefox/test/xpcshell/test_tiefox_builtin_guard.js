/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

"use strict";

// TieFox built-in add-on protection, special-frame side: the
// bundled add-ons (Tieblock Origin, uBlock Origin, Cookie
// Switcher) can never enter the special frame, and a grant record
// can never be made to point at a different add-on than its key.

const {
  TieFoxSpecialExtensions,
  TIEFOX_BUILTIN_ADDON_IDS,
  isTieFoxBuiltinAddonId,
} = ChromeUtils.importESModule(
  "resource://gre/modules/addons/TieFoxSpecialExtensions.sys.mjs"
);

add_task(function test_builtin_ids_reserved() {
  Assert.deepEqual(
    [...TIEFOX_BUILTIN_ADDON_IDS],
    [
      "tieblock-origin@seasea1010.github.io",
      "uBlock0@raymondhill.net",
      "cookie-switcher@seasea1010.github.io",
    ],
    "bundled add-on IDs are the reserved set"
  );
  for (let id of TIEFOX_BUILTIN_ADDON_IDS) {
    Assert.ok(isTieFoxBuiltinAddonId(id), `${id} is a built-in ID`);
    Assert.ok(
      isTieFoxBuiltinAddonId(id.toLowerCase()),
      `${id} case variant is still reserved`
    );
    Assert.ok(
      !TieFoxSpecialExtensions.isGrantableId(id),
      `${id} can never enter the special frame`
    );
    Assert.ok(
      !TieFoxSpecialExtensions.isSpecialExtension(id, {
        declared: true,
        purpose: "",
        name: "x",
        creator: "",
        version: "1",
        signedState: 0,
      }),
      `${id} holds no special-frame privilege`
    );
  }
  Assert.ok(!isTieFoxBuiltinAddonId("someone@example.com"));
  Assert.ok(!isTieFoxBuiltinAddonId(null));
  Assert.ok(TieFoxSpecialExtensions.isGrantableId("someone@example.com"));
});

add_task(function test_grant_rejects_builtin_id() {
  Assert.throws(
    () =>
      TieFoxSpecialExtensions.grant({
        id: "uBlock0@raymondhill.net",
        declared: true,
        purpose: "",
        name: "uBlock Origin",
        creator: "",
        version: "1.78.2",
        signedState: 0,
        osAuth: {
          authenticated: true,
          method: "os-reauth",
          authDetails: "success",
        },
      }),
    /cannot enter the special frame/,
    "granting a built-in ID throws even with OS auth proof"
  );
});

add_task(function test_grant_requires_positive_os_auth() {
  let badDetails = [
    "",
    "fail",
    "success_no_password",
    "success_unsupported_platform",
  ];
  for (let authDetails of badDetails) {
    Assert.throws(
      () =>
        TieFoxSpecialExtensions.grant({
          id: "someone@example.com",
          declared: true,
          purpose: "",
          name: "x",
          creator: "",
          version: "1",
          signedState: 0,
          osAuth: { authenticated: true, method: "os-reauth", authDetails },
        }),
      /OS認証/,
      `authDetails=${JSON.stringify(authDetails)} is not proof of OS auth`
    );
  }
});

add_task(function test_list_entries_id_not_overridable() {
  Services.prefs.setStringPref(
    "tiefox.specialExtensions.registry",
    JSON.stringify({
      version: 2,
      entries: {
        "someone@example.com": {
          id: "uBlock0@raymondhill.net",
          name: "x",
          version: "1",
        },
      },
    })
  );
  try {
    let entries = TieFoxSpecialExtensions.listEntries();
    Assert.equal(entries.length, 1);
    Assert.equal(
      entries[0].id,
      "someone@example.com",
      "registry key wins over a hand-edited entry id"
    );
  } finally {
    Services.prefs.clearUserPref("tiefox.specialExtensions.registry");
  }
});
