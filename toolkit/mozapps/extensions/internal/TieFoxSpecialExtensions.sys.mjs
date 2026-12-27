/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * TieFox "special frame" (特別枠) extensions.
 *
 * TieFox lets the user permanently install unsigned XPIs (see
 * tiefox/docs/SPECIAL-EXTENSIONS.md). On top of that, the user may
 * explicitly promote an installed extension into the "special frame":
 * such an extension is treated as privileged (isPrivileged), which
 * unlocks experiment_apis and the privileged permission set. Code in an
 * experiment API parent script runs with full chrome privileges: it can
 * reach browser UI, preferences, files and the engine internals. That
 * is the point of the feature, and it is also exactly as dangerous as
 * running an arbitrary native program. There is no sandbox to fall
 * back on once consent is given.
 *
 * Security boundary implemented here:
 *  - Nothing is special by default. The master switch
 *    (tiefox.specialExtensions.enabled) defaults to false and every
 *    grant is recorded per extension ID in
 *    tiefox.specialExtensions.registry.
 *  - A grant binds the identity shown to the user at consent time
 *    (name, creator, version). If a later check supplies a different
 *    name/creator/version for the same ID (e.g. after an update), the
 *    extension is NOT privileged until the user re-consents in
 *    about:addons. This does not stop a malicious XPI that copies the
 *    exact ID, name, creator and version of a granted extension; no
 *    unsigned code can be authenticated. It only makes accidental or
 *    silent identity changes fail closed.
 *  - IDs in the mozilla.org namespace can never be granted, so a
 *    special-frame extension cannot impersonate a Mozilla built-in.
 *  - Turning the master switch off revokes privilege from every
 *    special extension at the next start (kill switch). Grants are
 *    kept so the user can turn it back on deliberately.
 *
 * The global extensions.experiments.enabled preference is defaulted to
 * false in TieFox branding, so experiment APIs are available only to
 * built-in/privileged-signed add-ons and to special-frame extensions
 * granted through this registry. Users who flip that preference back
 * on re-open experiment APIs to every installed extension; the UI
 * warns about that in about:addons.
 */

const PREF_ENABLED = "tiefox.specialExtensions.enabled";
const PREF_REGISTRY = "tiefox.specialExtensions.registry";

function readRegistry() {
  try {
    let raw = Services.prefs.getStringPref(PREF_REGISTRY, "");
    if (!raw) {
      return { version: 1, entries: {} };
    }
    let parsed = JSON.parse(raw);
    if (
      !parsed ||
      typeof parsed !== "object" ||
      !parsed.entries ||
      typeof parsed.entries !== "object"
    ) {
      return { version: 1, entries: {} };
    }
    return parsed;
  } catch (e) {
    // A corrupt registry must fail closed, never open.
    return { version: 1, entries: {} };
  }
}

function writeRegistry(registry) {
  Services.prefs.setStringPref(PREF_REGISTRY, JSON.stringify(registry));
}

export const TieFoxSpecialExtensions = {
  get enabled() {
    return Services.prefs.getBoolPref(PREF_ENABLED, false);
  },

  set enabled(value) {
    Services.prefs.setBoolPref(PREF_ENABLED, !!value);
  },

  /** IDs that can never enter the special frame. */
  isGrantableId(id) {
    return (
      typeof id == "string" &&
      id.length > 0 &&
      !id.endsWith("@mozilla.org") &&
      !id.endsWith("@mozilla.com")
    );
  },

  getEntry(id) {
    if (!id) {
      return null;
    }
    return readRegistry().entries[id] || null;
  },

  listEntries() {
    return Object.entries(readRegistry().entries).map(([id, entry]) => ({
      id,
      ...entry,
    }));
  },

  hasAnyGrant() {
    return this.enabled && this.listEntries().length > 0;
  },

  /**
   * Whether the given extension currently holds special-frame
   * privilege. `identity` may carry name/creator/version as known by
   * the caller; any supplied field that differs from the consented
   * identity makes the check fail closed.
   */
  isSpecialExtension(id, identity = {}) {
    if (!this.enabled || !this.isGrantableId(id)) {
      return false;
    }
    let entry = this.getEntry(id);
    if (!entry) {
      return false;
    }
    for (let field of ["name", "creator", "version"]) {
      if (
        identity[field] != null &&
        entry[field] != null &&
        String(identity[field]) !== String(entry[field])
      ) {
        return false;
      }
    }
    return true;
  },

  /**
   * Record explicit user consent for an extension. Callers (the
   * about:addons UI) are responsible for showing the danger warning
   * and identity before calling this.
   */
  grant({ id, name, creator, version, signedState }) {
    if (!this.isGrantableId(id)) {
      throw new Error(`Extension ID ${id} cannot enter the special frame`);
    }
    let registry = readRegistry();
    registry.entries[id] = {
      name: name || "",
      creator: creator || "",
      version: version || "",
      signedState: signedState ?? null,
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
