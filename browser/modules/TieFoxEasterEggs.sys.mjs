/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// TieFox Easter eggs: registry, achievement state and toast.
// Local only. No network access, no telemetry. All artwork and sound
// are generated in code (no third-party assets).

const PREF_UNLOCKED = "tiefox.eastereggs.unlocked";
const PREF_ENABLED = "tiefox.eastereggs.enabled";
const PREF_SOUND = "tiefox.eastereggs.sound";

// status: "implemented" eggs have a real trigger wired up in this phase.
// "planned" eggs are catalogued so the debug page can list/simulate them;
// their triggers land in later phases.
export const TieFoxEasterEggCatalog = [
  { id: "tiefox-visit", name: "Taiに会いに来た", desc: "隠しページを開いた", batch: 1, status: "implemented" },
  { id: "about-icon-7", name: "ネクタイ締め直し", desc: "Aboutのアイコンを7回クリックした", batch: 1, status: "implemented" },
  { id: "tidefox-alias", name: "もう一つの名前", desc: "コードネームでページを開いた", batch: 1, status: "implemented" },
  { id: "key-sequence-tai", name: "Tai、Tai、Tai", desc: "キーでTaiの名前を打った", batch: 1, status: "implemented" },
  { id: "settings-fox", name: "ネクタイの雨", desc: "設定でfoxと検索した", batch: 2, status: "implemented" },
  { id: "private-sunglasses", name: "プライベートTai", desc: "プライベートウィンドウでTaiに会った", batch: 2, status: "implemented" },
  { id: "weekday-tie", name: "曜日のネクタイ", desc: "曜日で変わるネクタイの色を見た", batch: 2, status: "implemented" },
  { id: "tai-7-clicks", name: "目が回るTai", desc: "Taiを7回連打した", batch: 4, status: "implemented" },
  { id: "site-restriction-gatekeeper", name: "門番Tai", desc: "サイトアクセス制限が働いた", batch: 8, status: "implemented" },
  { id: "muse-command", name: "隠しコマンド", desc: "museと打ってTaiのページを開いた", batch: 10, status: "implemented", challenge: true },
  { id: "download-tail-wag", name: "尻尾ふりふり", desc: "ダウンロード完了で尻尾が揺れた", batch: 2, status: "implemented" },
  { id: "crash-fox", name: "ごめんねTai", desc: "クラッシュ画面で謝るTaiを見た", batch: 2, status: "planned" },
  { id: "shields-wink", name: "ウインク", desc: "TieShieldsパネルでTaiがウインクした", batch: 2, status: "planned" },
  { id: "tie-collect-game", name: "ネクタイ集め", desc: "ミニゲームでネクタイを10本集めた", batch: 3, status: "implemented" },
  { id: "blocked-1000", name: "遮断1000件", desc: "遮断数が1000件を超えた", batch: 3, status: "implemented", condition: "blocked1000" },
  { id: "midnight-yawn", name: "深夜のあくび", desc: "深夜0時にTaiがあくびをした", batch: 3, status: "implemented", condition: "midnight" },
  { id: "tabs-100", name: "タブ100個", desc: "タブを100個開いてTaiが汗をかいた", batch: 3, status: "implemented", condition: "tabs100" },
  { id: "seasonal-hat", name: "季節の帽子", desc: "季節の帽子をかぶったTaiを見た", batch: 3, status: "implemented", condition: "december" },
  { id: "april-fools-tie", name: "逆さまネクタイ", desc: "4月1日にネクタイが逆さまになった", batch: 3, status: "implemented", condition: "april1" },
  { id: "idle-sleep", name: "お昼寝Tai", desc: "5分放置でTaiが眠った", batch: 3, status: "implemented" },
  { id: "developer-credit", name: "開発者クレジット", desc: "設定で開発者の名前を検索した", batch: 3, status: "implemented" },
  { id: "achievements-list", name: "実績一覧", desc: "実績一覧を開いた", batch: 4, status: "implemented" },
  { id: "first-anniversary", name: "1周年ケーキ", desc: "初回起動から1年が経った", batch: 4, status: "implemented", challenge: true },
  { id: "tabs-close-10", name: "お掃除Tai", desc: "タブを10個連続で閉じた", batch: 5, status: "implemented" },
  { id: "fullscreen-peek", name: "端からTai", desc: "フルスクリーンでTaiが覗いた", batch: 5, status: "implemented" },
  { id: "history-1000", name: "履歴1000件", desc: "履歴が1000件を超えた", batch: 6, status: "planned" },
  { id: "zoom-200", name: "でかTai", desc: "ズーム200%でTaiが大きくなった", batch: 6, status: "implemented" },
  { id: "downloads-100", name: "ダウンロード100件", desc: "ダウンロードが100件を超えた", batch: 7, status: "implemented" },
  { id: "reader-glasses", name: "眼鏡Tai", desc: "リーダーモードで眼鏡をかけた", batch: 7, status: "implemented" },
  { id: "config-warning", name: "設定の奥", desc: "高度な設定画面を開いた", batch: 8, status: "implemented" },
  { id: "devtools-helmet", name: "ヘルメットTai", desc: "開発者ツールを開いた", batch: 8, status: "implemented" },
  { id: "console-fox", name: "コンソールのTai", desc: "コンソールでtiefox()を呼んだ", batch: 8, status: "planned" },
  { id: "morning-stretch", name: "朝の伸び", desc: "朝6時にTaiが伸びをした", batch: 9, status: "implemented", condition: "morning6" },
  { id: "clicks-10000", name: "10000クリック", desc: "10000回クリックした", batch: 9, status: "implemented", challenge: true },
  { id: "all-achievements", name: "金色Tai", desc: "全実績を達成した", batch: 10, status: "implemented", challenge: true },
  { id: "rainbow-tie", name: "虹色ネクタイ", desc: "虹色のネクタイを解放した", batch: 10, status: "implemented", challenge: true },
  { id: "tie-game-boss", name: "ボス撃破", desc: "Tie Gameでボストラッカーを倒した", batch: 3, status: "implemented", challenge: true },
];

const byId = new Map(TieFoxEasterEggCatalog.map(e => [e.id, e]));

function prefs() {
  return globalThis.Services?.prefs || null;
}

export const TieFoxEasterEggs = {
  catalog: TieFoxEasterEggCatalog,

  get(id) {
    return byId.get(id) || null;
  },

  isEnabled() {
    try {
      return prefs()?.getBoolPref(PREF_ENABLED, true) ?? true;
    } catch {
      return true;
    }
  },

  unlockedIds() {
    try {
      const raw = prefs()?.getStringPref(PREF_UNLOCKED, "[]") || "[]";
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.filter(id => byId.has(id)) : [];
    } catch {
      return [];
    }
  },

  isUnlocked(id) {
    return this.unlockedIds().includes(id);
  },

  progress() {
    // Denominator is implemented eggs only: counting planned ones
    // capped progress at ~28% and made "all achievements"
    // unreachable-looking. Planned count is reported separately.
    const implemented = TieFoxEasterEggCatalog.filter(
      e => e.status === "implemented"
    );
    const unlockedSet = new Set(this.unlockedIds());
    const unlocked = implemented.filter(e => unlockedSet.has(e.id)).length;
    const total = implemented.length;
    return {
      unlocked,
      total,
      planned: TieFoxEasterEggCatalog.length - total,
      percent: total ? Math.round((unlocked / total) * 100) : 0,
    };
  },

  _isPrivateWindow(win) {
    try {
      return !!win?.docShell
        ?.QueryInterface(globalThis.Ci.nsILoadContext)
        ?.usePrivateBrowsing;
    } catch {
      return false;
    }
  },

  // Returns true when the toast was shown. Achievements triggered from
  // a private window are shown but never persisted, so private browsing
  // leaves no trace in the profile. In private windows each egg
  // toasts at most once per window session, and eggs already
  // unlocked in the profile do not toast again.
  _privateShown: new WeakMap(),

  unlock(id, win = null) {
    const egg = byId.get(id);
    if (!egg || !this.isEnabled()) {
      return false;
    }
    if (this._isPrivateWindow(win)) {
      if (this.isUnlocked(id)) {
        return false;
      }
      let shown = this._privateShown.get(win);
      if (!shown) {
        shown = new Set();
        this._privateShown.set(win, shown);
      }
      if (shown.has(id)) {
        return false;
      }
      shown.add(id);
      this.showToast(egg, win);
      return true;
    }
    const unlocked = this.unlockedIds();
    if (unlocked.includes(id)) {
      return false;
    }
    unlocked.push(id);
    try {
      prefs()?.setStringPref(PREF_UNLOCKED, JSON.stringify(unlocked));
    } catch {
      // Persisting failed: do not toast a success that will
      // re-fire (and re-toast) on every trigger.
      return false;
    }
    this.showToast(egg, win);
    return true;
  },

  // Debug/simulation: show the toast without recording the achievement.
  simulate(id, win = null) {
    const egg = byId.get(id);
    if (!egg || !this.isEnabled()) {
      return false;
    }
    this.showToast(egg, win, { simulated: true });
    return true;
  },

  simulateCondition(condition, win = null) {
    const eggs = TieFoxEasterEggCatalog.filter(e => e.condition === condition);
    for (const egg of eggs) {
      this.simulate(egg.id, win);
    }
    return eggs.map(e => e.id);
  },

  // Refused from a private window: resetting there used to wipe
  // the normal profile's achievements, a private-browsing trace
  // in reverse. Returns whether the reset happened.
  reset(win = null) {
    if (this._isPrivateWindow(win)) {
      return false;
    }
    try {
      prefs()?.setStringPref(PREF_UNLOCKED, "[]");
      return true;
    } catch {
      return false;
    }
  },

  _targetWindow(win) {
    const isXulDialog =
      win?.document?.documentElement?.localName === "window";
    if (win?.document?.documentElement && !isXulDialog) {
      return win;
    }
    if (isXulDialog) {
      try {
        const browserWin =
          globalThis.Services?.wm?.getMostRecentWindow("navigator:browser");
        if (browserWin) {
          return browserWin;
        }
      } catch {}
      return win;
    }
    try {
      return globalThis.Services?.wm?.getMostRecentWindow("navigator:browser") || null;
    } catch {
      return null;
    }
  },

  showToast(egg, win = null, { simulated = false } = {}) {
    try {
      return this._showToastInner(egg, win, { simulated });
    } catch {
      return false; // a toast failure must never break the trigger path
    }
  },

  _showToastInner(egg, win = null, { simulated = false } = {}) {
    const target = this._targetWindow(win);
    if (!target) {
      return false;
    }
    const doc = target.document;
    const XHTML = "http://www.w3.org/1999/xhtml";
    const el = doc.createElementNS(XHTML, "div");
    el.setAttribute("data-tiefox-toast", "true");
    el.setAttribute("role", "status");
    el.setAttribute("aria-live", "polite");
    // Self-drawn shield-fox mark: simple shapes, no copied assets.
    const icon =
      '<svg width="36" height="36" viewBox="0 0 36 36" aria-hidden="true">' +
      '<path d="M18 2 L31 6 V17 C31 26 25 31 18 34 C11 31 5 26 5 17 V6 Z" fill="#2b2b2b" stroke="#8a8a8a" stroke-width="1.5"/>' +
      '<path d="M11 9 L15 14 L18 12 L21 14 L25 9 L24 19 L18 24 L12 19 Z" fill="#e07b39"/>' +
      '<path d="M16.5 20 L19.5 20 L18.8 23 L18 29 L17.2 23 Z" fill="#c0392b"/>' +
      "</svg>";
    const heading = egg.challenge ? "挑戦を完了！" : "進捗を達成！";
    const headingColor = egg.challenge ? "#ff7ad9" : "#ffff54";
    el.innerHTML =
      '<div style="flex:0 0 auto;line-height:0">' + icon + "</div>" +
      '<div style="min-width:0">' +
      '<div style="color:' + headingColor + ';font-weight:700;font-size:14px"></div>' +
      '<div style="color:#ffffff;font-size:14px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis"></div>' +
      "</div>";
    el.children[1].children[0].textContent = heading + (simulated ? "（シミュレーション）" : "");
    el.children[1].children[1].textContent = egg.name;
    el.title = egg.desc || "";
    const stackIndex = doc.querySelectorAll("[data-tiefox-toast]").length;
    if (stackIndex >= 5) {
      return false; // achievement is recorded; do not stack off-screen
    }
    const reducedMotion = target.matchMedia?.(
      "(prefers-reduced-motion: reduce)"
    ).matches;
    Object.assign(el.style, {
      position: "fixed",
      top: 12 + stackIndex * 76 + "px",
      right: "12px",
      zIndex: "2147483647",
      display: "flex",
      gap: "10px",
      alignItems: "center",
      maxWidth: "340px",
      padding: "10px 14px 10px 10px",
      background: "#212121",
      border: "2px solid #555555",
      borderRadius: "4px",
      boxShadow: "0 4px 16px rgba(0,0,0,.45)",
      fontFamily: "system-ui, sans-serif",
      transform: reducedMotion
        ? "translateX(0)"
        : "translateX(calc(100% + 24px))",
      transition: reducedMotion ? "none" : "transform 320ms ease-out",
      pointerEvents: "none",
    });
    doc.documentElement.appendChild(el);
    // Force layout so the slide-in transition runs.
    void el.offsetWidth;
    el.style.transform = "translateX(0)";
    target.setTimeout(() => {
      el.style.transform = reducedMotion
        ? "translateX(0)"
        : "translateX(calc(100% + 24px))";
      target.setTimeout(() => {
        el.remove();
        // Restack the remaining toasts so gaps do not linger.
        doc
          .querySelectorAll("[data-tiefox-toast]")
          .forEach((node, i) => {
            node.style.top = 12 + i * 76 + "px";
          });
      }, reducedMotion ? 0 : 380);
    }, 4200);
    this._playChime(target);
    return true;
  },

  _playChime(win) {
    try {
      if (!(prefs()?.getBoolPref(PREF_SOUND, true) ?? true)) {
        return;
      }
      const AudioCtor = win.AudioContext || win.webkitAudioContext;
      if (!AudioCtor) {
        return;
      }
      const ctx = new AudioCtor();
      ctx.resume?.().catch(() => {});
      const notes = [880, 1318.5];
      notes.forEach((freq, i) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "triangle";
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.0001, ctx.currentTime + i * 0.12);
        gain.gain.exponentialRampToValueAtTime(0.08, ctx.currentTime + i * 0.12 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + i * 0.12 + 0.35);
        osc.connect(gain).connect(ctx.destination);
        osc.start(ctx.currentTime + i * 0.12);
        osc.stop(ctx.currentTime + i * 0.12 + 0.4);
      });
      win.setTimeout(() => ctx.close().catch(() => {}), 900);
    } catch {}
  },
};
