/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * TieFox "special frame" (特別枠) extensions.
 *
 * TieFox lets the user permanently install unsigned XPIs (see
 * tiefox/docs/SPECIAL-EXTENSIONS.md). On top of that, an extension may
 * enter the "special frame" only when ALL THREE of these hold:
 *
 *  1. Declaration in the XPI itself. The manifest must self-declare
 *     as a special extension:
 *       "browser_specific_settings": {
 *         "gecko": { "id": "..." },
 *         "tiefox": { "special_extension": true }
 *       }
 *     (optionally with "special_extension_purpose": "...", shown to
 *     the user at consent time). An extension without this exact
 *     declaration can never enter the special frame, no matter what
 *     the user clicks. The declaration is captured from the manifest
 *     at install time (AddonInternal.tiefoxSpecial, persisted in the
 *     add-on DB and addonStartup.json) and re-checked against the
 *     live manifest when the extension starts.
 *  2. Explicit user consent in about:addons, bound to the exact
 *     identity shown at consent time (name, creator, version,
 *     signedState, declaration purpose). Any field that is missing
 *     or differs later fails closed; there is no "field not supplied
 *     so skip the check" path.
 *  3. OS authentication at grant time (Windows Hello / account
 *     password, macOS Touch ID / account password) via
 *     nsIOSReauthenticator through OSKeyStore.ensureLoggedIn().
 *     No OS password, an unsupported platform (e.g. Linux, where
 *     Gecko has no reauthenticator), a cancelled prompt, or a failed
 *     prompt all refuse the grant. There is no fallback.
 *
 * A special-frame extension is treated as privileged (isPrivileged):
 * experiment_apis parent scripts run with full chrome privileges and
 * can reach browser UI, preferences, files and engine internals
 * (Services / ChromeUtils / XPCOM), plus the privileged permission
 * set. That is the point of the feature, and it is exactly as
 * dangerous as running an arbitrary native program. There is no
 * sandbox to fall back on once consent is given.
 * 必要な人以外は触らないでください。
 *
 * Honest limits:
 *  - Unsigned code cannot be authenticated. A malicious XPI copying
 *    the exact ID, name, creator, version, signedState and
 *    declaration of a granted extension is indistinguishable here;
 *    identity binding only makes silent/accidental changes (and
 *    updates) fail closed and demand fresh consent + OS auth.
 *  - Grants live in a pref, so a profile-writing process (or an
 *    already-privileged special extension) can rewrite them. This
 *    feature hands full power to code the user trusted; it does not
 *    confine untrusted code.
 *  - Revoking / the kill switch take effect at next start; already
 *    running privileged code is not stopped mid-flight.
 *
 * The global extensions.experiments.enabled preference is defaulted
 * to false in TieFox branding, so experiment APIs are available only
 * to built-in/privileged-signed add-ons and to special-frame
 * extensions granted through this registry.
 */

// TieFox bundled (built-in) add-ons. These IDs are reserved: a
// package with one of these IDs may only ever be the copy packed
// into the application (app-builtin location). Installing a
// same-ID XPI into the profile (or any other location) would
// shadow the bundled add-on -- with unsigned permanent installs
// allowed, that is an impersonation path for the standard
// blocker -- so XPIInstall.loadManifest refuses it and
// XPIProvider.installTieFoxBuiltinAddons removes any pre-existing
// shadow copy instead of keeping it. They also can never enter
// the special frame: they are already built-in/privileged, and a
// grant record for one of these IDs could only ever bind to an
// impersonating copy. Keep in sync with the registration table
// in XPIProvider.installTieFoxBuiltinAddons.
export const TIEFOX_BUILTIN_ADDON_IDS = Object.freeze([
  "tieblock-origin@seasea1010.github.io",
  "uBlock0@raymondhill.net",
  "cookie-switcher@seasea1010.github.io",
]);

export function isTieFoxBuiltinAddonId(id) {
  return (
    typeof id == "string" &&
    TIEFOX_BUILTIN_ADDON_IDS.some(
      builtinId => builtinId.toLowerCase() === id.toLowerCase()
    )
  );
}

const PREF_ENABLED = "tiefox.specialExtensions.enabled";
const PREF_REGISTRY = "tiefox.specialExtensions.registry";

// Identity fields that must all be present and exactly equal for a
// grant to be live. `declared` is the manifest self-declaration.
const IDENTITY_FIELDS = [
  "declared",
  "purpose",
  "name",
  "creator",
  "version",
  "signedState",
];

function readRegistry() {
  try {
    let raw = Services.prefs.getStringPref(PREF_REGISTRY, "");
    if (!raw) {
      return { version: 2, entries: {} };
    }
    let parsed = JSON.parse(raw);
    if (
      !parsed ||
      typeof parsed !== "object" ||
      Array.isArray(parsed) ||
      !parsed.entries ||
      typeof parsed.entries !== "object" ||
      Array.isArray(parsed.entries)
    ) {
      return { version: 2, entries: {} };
    }
    return parsed;
  } catch (e) {
    // A corrupt registry must fail closed, never open.
    return { version: 2, entries: {} };
  }
}

function writeRegistry(registry) {
  registry.version = 2;
  Services.prefs.setStringPref(PREF_REGISTRY, JSON.stringify(registry));
}

function normalizeIdentity(identity = {}) {
  return {
    declared: identity.declared === true,
    purpose:
      typeof identity.purpose == "string" ? identity.purpose : "",
    name: identity.name == null ? null : String(identity.name),
    creator: identity.creator == null ? null : String(identity.creator),
    version: identity.version == null ? null : String(identity.version),
    signedState:
      typeof identity.signedState == "number" ? identity.signedState : null,
  };
}

export const TieFoxSpecialExtensions = {
  /** Exact warning shown in install/consent UI and about:addons. */
  WARNING_JA:
    "必要な人以外は触らないでください。特別枠の拡張はブラウザを" +
    "好き放題触れる全権限（UI・設定・ファイル・エンジン内部）で" +
    "動作します。",

  get enabled() {
    return Services.prefs.getBoolPref(PREF_ENABLED, false);
  },

  set enabled(value) {
    Services.prefs.setBoolPref(PREF_ENABLED, !!value);
  },

  /** IDs that can never enter the special frame. */
  isGrantableId(id) {
    if (typeof id != "string") {
      return false;
    }
    let lower = id.toLowerCase();
    return (
      id.length > 0 &&
      id.length <= 256 &&
      id === id.trim() &&
      !/[\s\x00-\x1f\x7f]/.test(id) &&
      // Registry is a plain JSON object: these ids would vanish
      // into the prototype chain instead of being stored.
      lower !== "__proto__" &&
      lower !== "constructor" &&
      lower !== "prototype" &&
      !lower.endsWith("@mozilla.org") &&
      !lower.endsWith("@mozilla.com") &&
      // Bundled add-ons are already privileged as built-ins; a
      // special-frame grant for one of these IDs could only bind
      // to an impersonating same-ID copy.
      !isTieFoxBuiltinAddonId(id)
    );
  },

  /**
   * Read the special-frame self-declaration from a raw manifest.
   * Only the exact boolean true counts; truthy strings/numbers do
   * not, so a declaration is always a deliberate act by the author.
   *
   * @returns {{declared: boolean, purpose: string}}
   */
  declarationFromManifest(manifest) {
    let tiefox = manifest?.browser_specific_settings?.tiefox;
    if (!tiefox || typeof tiefox !== "object") {
      return { declared: false, purpose: "" };
    }
    return {
      declared: tiefox.special_extension === true,
      purpose:
        typeof tiefox.special_extension_purpose == "string"
          ? tiefox.special_extension_purpose.slice(0, 500)
          : "",
    };
  },

  getEntry(id) {
    if (!id) {
      return null;
    }
    let entries = readRegistry().entries;
    if (!Object.prototype.hasOwnProperty.call(entries, id)) {
      return null;
    }
    let entry = entries[id];
    return entry && typeof entry === "object" && !Array.isArray(entry)
      ? entry
      : null;
  },

  listEntries() {
    return Object.entries(readRegistry().entries)
      .filter(
        ([, entry]) =>
          entry && typeof entry === "object" && !Array.isArray(entry)
      )
      // id last: a hand-edited registry entry must not be able to
      // override which add-on a revoke button acts on.
      .map(([id, entry]) => ({
        ...entry,
        id,
      }));
  },

  hasAnyGrant() {
    return this.enabled && this.listEntries().length > 0;
  },

  /**
   * Whether the given extension currently holds special-frame
   * privilege. `identity` must carry the full current identity
   * (declared, purpose, name, creator, version, signedState) as
   * captured from the installed package; a missing field or any
   * mismatch against the consented identity fails closed. Grants
   * recorded before declaration + OS-auth were required (no
   * osAuthenticated flag) are dead and need fresh consent.
   */
  isSpecialExtension(id, identity = {}) {
    if (!this.enabled || !this.isGrantableId(id)) {
      return false;
    }
    let entry = this.getEntry(id);
    if (!entry || entry.declared !== true || entry.osAuthenticated !== true) {
      return false;
    }
    let current = normalizeIdentity(identity);
    if (current.declared !== true) {
      return false;
    }
    if (
      [current.purpose, current.name, current.creator, current.version].some(
        value => typeof value === "string" && value.length > 2000
      )
    ) {
      return false;
    }
    for (let field of IDENTITY_FIELDS) {
      if (current[field] === null || entry[field] === undefined) {
        return false;
      }
      if (String(current[field]) !== String(entry[field])) {
        return false;
      }
    }
    return true;
  },

  /**
   * Demand OS authentication (Windows Hello / account password on
   * Windows, Touch ID / account password on macOS) through Gecko's
   * nsIOSReauthenticator, via OSKeyStore.ensureLoggedIn().
   *
   * Resolves to a proof object on success and rejects otherwise:
   * cancelled/failed prompt, account with no OS password/PIN (the
   * prompt would be a no-op, so it must not count), or a platform
   * with no reauthenticator (Linux). Callers must not grant on
   * rejection; there is deliberately no fallback path.
   *
   * @param {Window} parentWindow window to anchor the OS prompt to
   * @param {string} prompt text shown in the OS prompt
   */
  async authenticateOSUser(parentWindow, prompt) {
    const { OSKeyStore } = ChromeUtils.importESModule(
      "resource://gre/modules/OSKeyStore.sys.mjs"
    );
    // TieFox is a non-official build, so OSKeyStore's test-only
    // reauth pref would simulate a successful OS prompt. It must
    // never count as authentication for a grant.
    if (
      Services.prefs.getBoolPref(
        "toolkit.osKeyStore.unofficialBuildOnlyLogin",
        false
      )
    ) {
      throw new Error(
        "OS認証のテスト用設定が有効なため、特別枠には入れられません。"
      );
    }
    if (!OSKeyStore.canReauth()) {
      throw new Error(
        "このOSではOS認証（PCのパスワード確認）が使えないため、" +
          "特別枠には入れられません。"
      );
    }
    // generateKeyIfNotAvailable=false: reauth only, do not create an
    // OS key-store secret as a side effect of granting.
    let result = await OSKeyStore.ensureLoggedIn(
      prompt,
      "TieFox",
      parentWindow,
      false
    );
    if (!result?.authenticated) {
      throw new Error("OS認証が完了しなかったため、特別枠には入れませんでした。");
    }
    let details = String(result.auth_details || "");
    if (!details.startsWith("success")) {
      // OSKeyStore reports "success" / "success_no_password" /
      // "success_unsupported_platform" on the reauth path. Anything
      // else (including a missing detail) is not proof that the OS
      // prompt actually ran.
      throw new Error(
        "OS認証の結果を確認できないため、特別枠には入れませんでした。"
      );
    }
    if (details.includes("no_password")) {
      throw new Error(
        "このPCのアカウントにパスワード／PINが設定されていないため、" +
          "OS認証を確認できません。先にOSのパスワードを設定してください。"
      );
    }
    if (details.includes("unsupported")) {
      throw new Error(
        "このOSではOS認証（PCのパスワード確認）が使えないため、" +
          "特別枠には入れられません。"
      );
    }
    return {
      authenticated: true,
      method: "os-reauth",
      authDetails: details,
      authenticatedAt: new Date().toISOString(),
    };
  },

  /**
   * Record explicit user consent for a declared special extension.
   * `osAuth` must be the proof returned by authenticateOSUser() in
   * the same user gesture flow; without it this throws. Callers
   * (the about:addons UI) are responsible for showing the danger
   * warning and identity before calling this.
   */
  grant({ id, osAuth, ...identity }) {
    if (!this.isGrantableId(id)) {
      throw new Error(`Extension ID ${id} cannot enter the special frame`);
    }
    let normalized = normalizeIdentity(identity);
    if (normalized.declared !== true) {
      throw new Error(
        "manifestで特別な拡張機能と宣言していない拡張は特別枠に入れられません" +
          "（browser_specific_settings.tiefox.special_extension: true が必要です）。"
      );
    }
    for (let field of IDENTITY_FIELDS) {
      if (normalized[field] === null) {
        throw new Error(`Special-frame identity is missing ${field}`);
      }
      if (
        typeof normalized[field] === "string" &&
        normalized[field].length > 2000
      ) {
        throw new Error(`Special-frame identity field ${field} is too long`);
      }
    }
    if (
      !osAuth ||
      osAuth.authenticated !== true ||
      osAuth.method !== "os-reauth" ||
      !String(osAuth.authDetails || "").startsWith("success") ||
      String(osAuth.authDetails || "").includes("no_password") ||
      String(osAuth.authDetails || "").includes("unsupported")
    ) {
      throw new Error(
        "特別枠に入れるにはPCのパスワード（OS認証）が必須です。"
      );
    }
    let registry = readRegistry();
    registry.entries[id] = {
      ...normalized,
      osAuthenticated: true,
      osAuthMethod: osAuth.method,
      osAuthenticatedAt: osAuth.authenticatedAt || null,
      grantedAt: new Date().toISOString(),
    };
    writeRegistry(registry);
    // Granting is itself the explicit opt-in to the feature.
    this.enabled = true;
    return registry.entries[id];
  },

  revoke(id) {
    let registry = readRegistry();
    if (id in registry.entries) {
      delete registry.entries[id];
      writeRegistry(registry);
    }
  },
};
