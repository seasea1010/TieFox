/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// TieFox userChrome.css official support (foundation).
// Enabled by default; editable from about:tiefox-settings.
// CSS only -- userChrome.js (chrome-privileged script) is intentionally
// not part of this foundation.

export const PREF_USERCHROME_ENABLED = "tiefox.userchrome.enabled";
export const PREF_LEGACY_STYLESHEETS =
  "toolkit.legacyUserProfileCustomizations.stylesheets";

export function userChromeWarnings(css) {
  const warnings = [];
  const text = String(css || "");
  if (/@import\s+(url\(\s*)?["']?https?:/i.test(text)) {
    warnings.push(
      "リモートの @import が含まれています。読み込み先に接続が発生し、" +
        "相手に利用が伝わる可能性があります。"
    );
  }
  if (/url\(\s*["']?https?:/i.test(text)) {
    warnings.push(
      "外部URLの参照が含まれています。画像などの読み込みで接続が発生します。"
    );
  }
  let depth = 0;
  let unbalanced = false;
  for (const ch of text.replace(/\/\*[\s\S]*?\*\//g, "")) {
    if (ch === "{") {
      depth++;
    } else if (ch === "}") {
      depth--;
      if (depth < 0) {
        unbalanced = true;
        break;
      }
    }
  }
  if (unbalanced || depth !== 0) {
    warnings.push("波括弧 { } の対応が取れていないようです。保存前に確認してください。");
  }
  if (/javascript:|expression\s*\(|-moz-binding/i.test(text)) {
    warnings.push(
      "スクリプト実行につながる記述が含まれています。信頼できるCSSだけを使ってください。"
    );
  }
  return warnings;
}

export const TieFoxUserChrome = {
  // Single source of truth: the engine pref
  // (toolkit.legacyUserProfileCustomizations.stylesheets), the
  // only pref the CSS loader reads -- and it reads it early,
  // before TieFox startup code runs, so a second pref can never
  // be reconciled in time. tiefox.userchrome.enabled is a legacy
  // mirror from earlier builds: it is migrated into the engine
  // pref once (syncDefault) and then cleared, never written
  // again. Previously the UI read the TieFox pref while the
  // engine obeyed the legacy pref, so display and reality could
  // disagree with no way to fix it from the UI.
  isEnabled() {
    try {
      let prefs = globalThis.Services.prefs;
      if (prefs.prefHasUserValue(PREF_LEGACY_STYLESHEETS)) {
        return prefs.getBoolPref(PREF_LEGACY_STYLESHEETS, true);
      }
      if (prefs.prefHasUserValue(PREF_USERCHROME_ENABLED)) {
        // Pre-migration profile: show the value the user chose
        // until syncDefault persists it into the engine pref.
        return prefs.getBoolPref(PREF_USERCHROME_ENABLED, true);
      }
      return prefs.getBoolPref(PREF_LEGACY_STYLESHEETS, true);
    } catch {
      return true;
    }
  },

  // Startup migration: fold any legacy mirror value into the
  // engine pref as a persisted user value (so the loader sees it
  // from the next start, before any TieFox code), then clear the
  // mirror. If both were set and disagreed, the engine pref --
  // the one that actually governed loading -- wins.
  syncDefault() {
    try {
      let prefs = globalThis.Services.prefs;
      if (prefs.prefHasUserValue(PREF_USERCHROME_ENABLED)) {
        if (!prefs.prefHasUserValue(PREF_LEGACY_STYLESHEETS)) {
          prefs.setBoolPref(
            PREF_LEGACY_STYLESHEETS,
            prefs.getBoolPref(PREF_USERCHROME_ENABLED, true)
          );
        }
        prefs.clearUserPref(PREF_USERCHROME_ENABLED);
      }
      prefs
        .getDefaultBranch(null)
        .setBoolPref(PREF_LEGACY_STYLESHEETS, this.isEnabled());
    } catch {}
  },

  setEnabled(enabled) {
    let prefs = globalThis.Services.prefs;
    prefs.setBoolPref(PREF_LEGACY_STYLESHEETS, !!enabled);
    if (prefs.prefHasUserValue(PREF_USERCHROME_ENABLED)) {
      prefs.clearUserPref(PREF_USERCHROME_ENABLED);
    }
  },

  chromeDir() {
    return globalThis.PathUtils.join(globalThis.PathUtils.profileDir, "chrome");
  },

  userChromePath() {
    return globalThis.PathUtils.join(this.chromeDir(), "userChrome.css");
  },

  userContentPath() {
    return globalThis.PathUtils.join(this.chromeDir(), "userContent.css");
  },

  pathFor(kind = "userChrome") {
    return kind === "userContent"
      ? this.userContentPath()
      : this.userChromePath();
  },

  // Distinguishes "no file yet" (empty editor is correct) from a
  // real read failure (permission, locked, undecodable). Callers
  // must not offer Save over a failed read: that used to turn a
  // transient read error into an empty file on save.
  async readDetailed(kind = "userChrome") {
    const path = this.pathFor(kind);
    try {
      const css = await globalThis.IOUtils.readUTF8(path);
      return { ok: true, exists: true, css, path, error: null };
    } catch (e) {
      if (e?.name === "NotFoundError") {
        return { ok: true, exists: false, css: "", path, error: null };
      }
      return { ok: false, exists: true, css: "", path, error: e };
    }
  },

  async read(kind = "userChrome") {
    const result = await this.readDetailed(kind);
    if (!result.ok) {
      throw result.error;
    }
    return result.css;
  },

  async hasBackup(kind = "userChrome") {
    try {
      return await globalThis.IOUtils.exists(this.pathFor(kind) + ".bak");
    } catch {
      return false;
    }
  },

  // Restore the one-generation .bak over the current file. The
  // current file is itself backed up first (swap), so restoring
  // twice toggles back instead of destroying either version.
  async restoreBackup(kind = "userChrome") {
    const path = this.pathFor(kind);
    const backup = await globalThis.IOUtils.readUTF8(path + ".bak");
    let current = null;
    try {
      current = await globalThis.IOUtils.readUTF8(path);
    } catch (e) {
      if (e?.name !== "NotFoundError") {
        throw e;
      }
    }
    await globalThis.IOUtils.writeUTF8(path, backup, {
      tmpPath: path + ".tmp",
    });
    if (current != null && current !== backup) {
      await globalThis.IOUtils.writeUTF8(path + ".bak", current, {
        tmpPath: path + ".bak.tmp",
      });
    }
    return path;
  },

  async write(css, kind = "userChrome") {
    const path = this.pathFor(kind);
    await globalThis.IOUtils.makeDirectory(this.chromeDir(), {
      ignoreExisting: true,
    });
    // Keep a one-generation backup so a bad edit is recoverable.
    // A read failure other than "not found" aborts the write:
    // overwriting a file we could not read (and therefore could
    // not back up) is how CSS used to vanish silently.
    let existing = null;
    try {
      existing = await globalThis.IOUtils.readUTF8(path);
    } catch (e) {
      if (e?.name !== "NotFoundError") {
        throw e;
      }
    }
    if (existing && existing !== String(css || "")) {
      await globalThis.IOUtils.writeUTF8(path + ".bak", existing, {
        tmpPath: path + ".bak.tmp",
      });
    }
    // Atomic replace: a crash mid-write must not truncate the CSS.
    await globalThis.IOUtils.writeUTF8(path, String(css || ""), {
      tmpPath: path + ".tmp",
    });
    return path;
  },
};
