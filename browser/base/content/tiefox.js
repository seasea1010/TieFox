/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */
"use strict";

const { TieFoxEasterEggs } = ChromeUtils.importESModule(
  "resource:///modules/TieFoxEasterEggs.sys.mjs"
);

const WEEKDAY_TIE_COLORS = [
  "#7d3c98", // Sun
  "#c0392b", // Mon
  "#2471a3", // Tue
  "#1e8449", // Wed
  "#b7950b", // Thu
  "#ca6f1e", // Fri
  "#2e4053", // Sat
];

function isPrivateWindow() {
  try {
    const { PrivateBrowsingUtils } = ChromeUtils.importESModule(
      "resource://gre/modules/PrivateBrowsingUtils.sys.mjs"
    );
    return PrivateBrowsingUtils.isContentWindowPrivate(window);
  } catch {
    return false;
  }
}

function render() {
  if (isPrivateWindow()) {
    // Private windows neither reveal nor record achievement
    // state from the normal profile.
    document.getElementById("progress-text").textContent =
      "プライベートウィンドウでは実績の状態を表示しません。";
    document.getElementById("progress-fill").style.width = "0%";
    document.getElementById("achievement-list").textContent = "";
    return;
  }
  const unlocked = new Set(TieFoxEasterEggs.unlockedIds());
  const { unlocked: count, total, percent } = TieFoxEasterEggs.progress();
  document.getElementById("progress-text").textContent =
    `${count} / ${total} 達成（${percent}%）`;
  document.getElementById("progress-fill").style.width = percent + "%";
  const list = document.getElementById("achievement-list");
  list.textContent = "";
  // Implemented eggs only, matching the progress denominator:
  // planned ones used to pad the list with locked rows that can
  // never be unlocked yet.
  for (const egg of TieFoxEasterEggs.catalog.filter(
    e => e.status === "implemented"
  )) {
    const li = document.createElement("li");
    const done = unlocked.has(egg.id);
    if (!done) {
      li.className = "locked";
    }
    const left = document.createElement("div");
    const name = document.createElement("div");
    name.textContent = done ? egg.name : "？？？";
    const desc = document.createElement("div");
    desc.className = "desc";
    desc.textContent = done ? egg.desc : "まだ見つかっていない実績";
    left.append(name, desc);
    const mark = document.createElement("div");
    mark.textContent = done ? "達成" : "未達成";
    li.append(left, mark);
    list.appendChild(li);
  }
}

// Weekday tie color (visual effect follows the enabled pref).
const tie = document.getElementById("tai-tie");
if (TieFoxEasterEggs.isEnabled()) {
  tie.setAttribute("fill", WEEKDAY_TIE_COLORS[new Date().getDay()]);
}
TieFoxEasterEggs.unlock("weekday-tie", window);

// Visit achievements (code-name alias gets its own, in every
// spelling: about:tidefox, tiefox://tidefox, tide://tidefox...).
if (/^(about:|tiefox:\/\/|tide:\/\/|firefox:\/\/)tidefox\b/.test(location.href)) {
  TieFoxEasterEggs.unlock("tidefox-alias", window);
} else {
  TieFoxEasterEggs.unlock("tiefox-visit", window);
}
// This page is the achievement list.
TieFoxEasterEggs.unlock("achievements-list", window);

// Private window sunglasses.
if (isPrivateWindow()) {
  document.getElementById("tai-sunglasses").removeAttribute("hidden");
  document.getElementById("tai-message").textContent =
    "プライベートウィンドウの Tai はサングラス姿です。";
  TieFoxEasterEggs.unlock("private-sunglasses", window);
}

// Clicking Tai seven times makes the eyes spin.
let taiClicks = 0;
const tai = document.getElementById("tai");
tai.addEventListener("click", () => {
  if (!TieFoxEasterEggs.isEnabled()) {
    return;
  }
  taiClicks++;
  tai.classList.remove("spin");
  void tai.getBBox?.();
  if (taiClicks >= 7) {
    taiClicks = 0;
    if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      tai.classList.add("spin");
      setTimeout(() => tai.classList.remove("spin"), 600);
    }
    TieFoxEasterEggs.unlock("tai-7-clicks", window);
    render();
  }
});

// Key sequences also work on this page itself (chrome-window key
// handling only sees keys while the browser UI has focus).
let keyBuffer = "";
let keyBufferAt = 0;
window.addEventListener("blur", () => {
  keyBuffer = "";
});
window.addEventListener("keydown", event => {
  if (
    event.ctrlKey ||
    event.metaKey ||
    event.altKey ||
    event.isComposing ||
    event.keyCode === 229 ||
    event.target?.isContentEditable ||
    ["INPUT", "TEXTAREA", "SELECT"].includes(
      event.target?.tagName?.toUpperCase()
    )
  ) {
    keyBuffer = "";
    return;
  }
  if (!/^[a-z]$/i.test(event.key)) {
    return;
  }
  const now = Date.now();
  if (now - keyBufferAt > 2000) {
    keyBuffer = "";
  }
  keyBufferAt = now;
  keyBuffer = (keyBuffer + event.key.toLowerCase()).slice(-8);
  if (keyBuffer.endsWith("tai")) {
    TieFoxEasterEggs.unlock("key-sequence-tai", window);
    keyBuffer = "";
    render();
  }
});

render();
