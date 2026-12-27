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
  isEnabled() {
    try {
      return globalThis.Services.prefs.getBoolPref(
        PREF_USERCHROME_ENABLED,
        true
      );
    } catch {
      return true;
    }
  },

  // Keep the engine pref in sync. The settings toggle writes both as
  // user prefs; startup only aligns the default branch so an explicit
  // user choice in about:config is never stomped.
  syncDefault() {
    try {
      globalThis.Services.prefs
        .getDefaultBranch(null)
        .setBoolPref(PREF_LEGACY_STYLESHEETS, this.isEnabled());
    } catch {}
  },

  setEnabled(enabled) {
    globalThis.Services.prefs.setBoolPref(PREF_USERCHROME_ENABLED, !!enabled);
    globalThis.Services.prefs.setBoolPref(PREF_LEGACY_STYLESHEETS, !!enabled);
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

  async read(kind = "userChrome") {
    const path =
      kind === "userContent" ? this.userContentPath() : this.userChromePath();
    try {
      return await globalThis.IOUtils.readUTF8(path);
    } catch {
      return "";
    }
  },

  async write(css, kind = "userChrome") {
    const path =
      kind === "userContent" ? this.userContentPath() : this.userChromePath();
    await globalThis.IOUtils.makeDirectory(this.chromeDir(), {
      ignoreExisting: true,
    });
    // Keep a one-generation backup so a bad edit is recoverable.
    try {
      const existing = await globalThis.IOUtils.readUTF8(path);
      if (existing && existing !== String(css || "")) {
        await globalThis.IOUtils.writeUTF8(path + ".bak", existing);
      }
    } catch {}
    await globalThis.IOUtils.writeUTF8(path, String(css || ""));
    return path;
  },
};
