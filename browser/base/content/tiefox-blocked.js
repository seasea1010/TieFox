/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */
"use strict";

// No bypass: this page only explains and links to settings.
let domain = "";
try {
  domain = new URLSearchParams(location.search).get("domain") || "";
} catch {}
if (!domain) {
  try {
    domain = Services.prefs.getStringPref(
      "tiefox.siteRestriction.lastBlockedHost",
      ""
    );
  } catch {}
}
document.getElementById("blocked-domain").textContent =
  domain || "（ドメイン不明）";
