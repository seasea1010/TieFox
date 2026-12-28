/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */
"use strict";

const { TieFoxEasterEggs } = ChromeUtils.importESModule(
  "resource:///modules/TieFoxEasterEggs.sys.mjs"
);

const CONDITIONS = [
  ["midnight", "深夜0時"],
  ["april1", "4月1日"],
  ["december", "12月"],
  ["tabs100", "タブ100個"],
  ["blocked1000", "遮断1000件"],
  ["morning6", "朝6時"],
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
    // No profile state leaks into a private window, and nothing
    // here can mutate it (reset/try are disabled below).
    document.getElementById("debug-progress").textContent =
      "プライベートウィンドウでは実績の状態を表示・変更しません。通常ウィンドウで開いてください。";
    document.getElementById("egg-rows").textContent = "";
    document.getElementById("reset-achievements").disabled = true;
    for (const button of document.querySelectorAll(
      "#condition-buttons button"
    )) {
      button.disabled = true;
    }
    return;
  }
  if (!TieFoxEasterEggs.isEnabled()) {
    document.getElementById("simulate-status").textContent =
      "隠し演出と実績が無効化されています（TieFox設定で有効化できます）。試すボタンは動きません。";
  }
  const unlocked = new Set(TieFoxEasterEggs.unlockedIds());
  const { unlocked: count, total, percent } = TieFoxEasterEggs.progress();
  document.getElementById("debug-progress").textContent =
    `${count} / ${total} 達成（${percent}%）`;
  const tbody = document.getElementById("egg-rows");
  tbody.textContent = "";
  for (const egg of TieFoxEasterEggs.catalog) {
    const tr = document.createElement("tr");

    const nameCell = document.createElement("td");
    const name = document.createElement("div");
    name.textContent = egg.name;
    const desc = document.createElement("div");
    desc.className = "desc small";
    desc.textContent = `${egg.desc}（第${egg.batch}弾）`;
    nameCell.append(name, desc);

    const stateCell = document.createElement("td");
    stateCell.textContent = unlocked.has(egg.id) ? "発動済み" : "未発動";

    const implCell = document.createElement("td");
    implCell.textContent =
      egg.status === "implemented" ? "実装済み" : "計画（土台のみ）";

    const actionCell = document.createElement("td");
    const tryButton = document.createElement("button");
    tryButton.className = "secondary";
    tryButton.textContent = "試す";
    tryButton.addEventListener("click", () => {
      // Trying an implemented egg records it; planned eggs only preview.
      if (egg.status === "implemented") {
        if (!TieFoxEasterEggs.unlock(egg.id, window)) {
          TieFoxEasterEggs.simulate(egg.id, window);
        }
      } else {
        TieFoxEasterEggs.simulate(egg.id, window);
      }
      render();
    });
    actionCell.appendChild(tryButton);

    tr.append(nameCell, stateCell, implCell, actionCell);
    tbody.appendChild(tr);
  }
}

const conditionRow = document.getElementById("condition-buttons");
for (const [condition, label] of CONDITIONS) {
  const button = document.createElement("button");
  button.className = "secondary";
  button.textContent = label;
  button.addEventListener("click", () => {
    const fired = TieFoxEasterEggs.simulateCondition(condition, window);
    document.getElementById("simulate-status").textContent = fired.length
      ? `${label} をシミュレーションしました（${fired.length} 件）`
      : `${label} に対応する実績はまだありません`;
  });
  conditionRow.appendChild(button);
}

document
  .getElementById("reset-achievements")
  .addEventListener("click", () => {
    if (
      !window.confirm(
        "達成済みの実績をすべてリセットしますか？この操作は戻せません。"
      )
    ) {
      return;
    }
    const done = TieFoxEasterEggs.reset(window);
    document.getElementById("reset-status").textContent = done
      ? "実績をリセットしました"
      : "リセットできませんでした（プライベートウィンドウでは実行できません）";
    render();
  });

render();
