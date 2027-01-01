/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// tiefox://tie-game — Tie Game. Tai (shield fox) collects ties,
// deflects tracker monsters with the shield (Space / gamepad A),
// clears stages, and fights a boss tracker every 3 stages.
// Keyboard, pointer and gamepad. Progress (stage, high score) is
// saved in prefs; private windows keep it session-only. No network,
// no assets; everything is drawn here.

"use strict";

(function () {
  const canvas = document.getElementById("game");
  const ctx = canvas.getContext("2d");
  const W = canvas.width;
  const H = canvas.height;
  const $ = id => document.getElementById(id);
  const isPrivate = (() => {
    try {
      const { PrivateBrowsingUtils } = ChromeUtils.importESModule(
        "resource://gre/modules/PrivateBrowsingUtils.sys.mjs"
      );
      return PrivateBrowsingUtils.isContentWindowPrivate(window);
    } catch {
      return false;
    }
  })();

  let sessionSave = { high: 0, stage: 1, ties: 0 };
  function loadSave() {
    if (isPrivate) {
      return sessionSave;
    }
    try {
      return {
        high: Services.prefs.getIntPref("tiefox.tieGame.highScore", 0),
        stage: Math.max(
          1,
          Services.prefs.getIntPref("tiefox.tieGame.stage", 1)
        ),
        ties: Services.prefs.getIntPref("tiefox.tieGame.tiesTotal", 0),
      };
    } catch {
      return sessionSave;
    }
  }
  function storeSave(save) {
    sessionSave = save;
    if (isPrivate) {
      return;
    }
    try {
      Services.prefs.setIntPref("tiefox.tieGame.highScore", save.high);
      Services.prefs.setIntPref("tiefox.tieGame.stage", save.stage);
      Services.prefs.setIntPref("tiefox.tieGame.tiesTotal", save.ties);
    } catch {}
  }
  function unlock(id) {
    try {
      const { TieFoxEasterEggs } = ChromeUtils.importESModule(
        "resource:///modules/TieFoxEasterEggs.sys.mjs"
      );
      TieFoxEasterEggs.unlock(id, window);
    } catch {}
  }

  let save = loadSave();
  let running = false;
  let paused = false;
  let score = 0;
  let lives = 3;
  let stage = save.stage;
  let tiesCollected = 0;
  let player = { x: W / 2, y: H - 60, r: 18, shieldUntil: 0, invulnUntil: 0 };
  let ties = [];
  let monsters = [];
  let boss = null;
  let keys = new Set();
  let pointer = null;
  let last = 0;
  let spawnTimer = 0;
  let rafId = 0;
  let stageGoal = 10;

  function isBossStage(s) {
    return s % 3 == 0;
  }
  function renderHud() {
    $("score").textContent = String(score);
    $("lives").textContent = String(lives);
    $("level").textContent =
      stage + (isBossStage(stage) ? "（ボス）" : "") +
      " / ネクタイ " + tiesCollected + "/" + stageGoal;
    $("high").textContent = String(Math.max(save.high, score));
  }
  function setStatus(text) {
    $("status").textContent = text;
  }

  function startStage(s) {
    stage = s;
    ties = [];
    monsters = [];
    boss = null;
    tiesCollected = 0;
    stageGoal = isBossStage(s) ? 5 : 8 + s * 2;
    player.x = W / 2;
    player.y = H - 60;
    if (isBossStage(s)) {
      boss = {
        x: W / 2,
        y: 80,
        r: 44,
        hp: 12 + s * 4,
        maxHp: 12 + s * 4,
        vx: 90 + s * 12,
        shootTimer: 1.2,
      };
      setStatus("ステージ" + s + ": ボストラッカー出現！盾（スペース）で弾を跳ね返して当てよう");
    } else {
      setStatus("ステージ" + s + ": ネクタイを" + stageGoal + "本集めよう");
    }
    renderHud();
  }

  function reset(fromSave) {
    score = 0;
    lives = 3;
    startStage(fromSave ? save.stage : 1);
  }

  function spawn() {
    let x = 30 + Math.random() * (W - 60);
    if (Math.random() < 0.6) {
      ties.push({ x, y: -20, vy: 90 + stage * 16 + Math.random() * 60 });
    } else {
      monsters.push({
        x,
        y: -24,
        r: 17,
        vy: 105 + stage * 20 + Math.random() * 70,
        vx: (Math.random() - 0.5) * 60,
        hp: 1,
        shot: false,
      });
    }
  }

  function gameOver() {
    running = false;
    save.high = Math.max(save.high, score);
    save.stage = Math.max(1, stage);
    storeSave(save);
    setStatus(
      "ゲームオーバー。スコア " + score + " 点。ステージ" + stage +
        "から再開できます。"
    );
    renderHud();
  }

  function clearStage() {
    score += 200 + stage * 50;
    save.high = Math.max(save.high, score);
    save.stage = stage + 1;
    save.ties += tiesCollected;
    storeSave(save);
    if (save.ties >= 10) {
      unlock("tie-collect-game");
    }
    if (isBossStage(stage)) {
      unlock("tie-game-boss");
    }
    setStatus("ステージ" + stage + "クリア！");
    startStage(stage + 1);
  }

  function hitPlayer(now) {
    if (now < player.invulnUntil) {
      return;
    }
    lives--;
    player.invulnUntil = now + 1500;
    renderHud();
    if (lives <= 0) {
      gameOver();
    } else {
      setStatus("当たった！残りライフ " + lives);
    }
  }

  function gamepadInput() {
    let pads = navigator.getGamepads ? navigator.getGamepads() : [];
    for (let pad of pads) {
      if (!pad || !pad.connected) {
        continue;
      }
      return {
        x: Math.abs(pad.axes[0] || 0) > 0.25 ? pad.axes[0] : 0,
        y: Math.abs(pad.axes[1] || 0) > 0.25 ? pad.axes[1] : 0,
        shield: !!(pad.buttons[0]?.pressed || pad.buttons[2]?.pressed),
        pause: !!pad.buttons[9]?.pressed,
      };
    }
    return null;
  }
  let padPauseWas = false;

  function step(ts) {
    if (!running) {
      return;
    }
    rafId = requestAnimationFrame(step);
    if (paused) {
      last = ts;
      return;
    }
    let dt = Math.min(0.05, (ts - last) / 1000 || 0.016);
    last = ts;
    let now = ts;

    // Movement: keyboard, pointer drag, gamepad.
    let speed = 340;
    let pad = gamepadInput();
    if (keys.has("arrowleft") || keys.has("a")) player.x -= speed * dt;
    if (keys.has("arrowright") || keys.has("d")) player.x += speed * dt;
    if (keys.has("arrowup") || keys.has("w")) player.y -= speed * dt;
    if (keys.has("arrowdown") || keys.has("s")) player.y += speed * dt;
    if (pad) {
      player.x += pad.x * speed * dt;
      player.y += pad.y * speed * dt;
      if (pad.shield) {
        player.shieldUntil = now + 220;
      }
      if (pad.pause && !padPauseWas) {
        togglePause();
      }
      padPauseWas = pad.pause;
    }
    if (pointer) {
      player.x += (pointer.x - player.x) * Math.min(1, dt * 14);
      player.y += (pointer.y - player.y) * Math.min(1, dt * 14);
    }
    player.x = Math.max(player.r, Math.min(W - player.r, player.x));
    player.y = Math.max(player.r, Math.min(H - player.r, player.y));
    let shielding = now < player.shieldUntil;

    spawnTimer -= dt;
    if (spawnTimer <= 0) {
      spawn();
      spawnTimer = Math.max(0.3, 0.8 - stage * 0.05);
    }

    for (let tie of ties) {
      tie.y += tie.vy * dt;
    }
    ties = ties.filter(tie => {
      if (tie.y > H + 30) return false;
      if (Math.hypot(tie.x - player.x, tie.y - player.y) < player.r + 14) {
        tiesCollected++;
        score += 10;
        renderHud();
        if (tiesCollected >= stageGoal && !boss) {
          clearStage();
        }
        return false;
      }
      return true;
    });

    // Boss behaviour: patrol + aimed shots (monsters with shot=true).
    if (boss) {
      boss.x += boss.vx * dt;
      if (boss.x < boss.r || boss.x > W - boss.r) {
        boss.vx *= -1;
        boss.x = Math.max(boss.r, Math.min(W - boss.r, boss.x));
      }
      boss.shootTimer -= dt;
      if (boss.shootTimer <= 0) {
        boss.shootTimer = Math.max(0.55, 1.5 - stage * 0.08);
        let dx = player.x - boss.x;
        let dy = player.y - boss.y;
        let len = Math.hypot(dx, dy) || 1;
        monsters.push({
          x: boss.x,
          y: boss.y + boss.r,
          r: 11,
          vx: (dx / len) * 190,
          vy: (dy / len) * 190,
          hp: 1,
          shot: true,
        });
      }
    }

    monsters = monsters.filter(m => {
      m.x += (m.vx || 0) * dt;
      m.y += m.vy * dt;
      if (m.y > H + 40 || m.x < -40 || m.x > W + 40) {
        return false;
      }
      // Reflected shots fly back up and can hit the boss/monsters.
      if (m.reflected) {
        if (boss && Math.hypot(m.x - boss.x, m.y - boss.y) < boss.r + m.r) {
          boss.hp -= 2;
          score += 50;
          setStatus("ボスに命中！残りHP " + Math.max(0, boss.hp));
          if (boss.hp <= 0) {
            score += 500;
            boss = null;
            clearStage();
          }
          renderHud();
          return false;
        }
        return m.y > -40;
      }
      if (Math.hypot(m.x - player.x, m.y - player.y) < player.r + m.r) {
        if (shielding) {
          // Shield deflect: bounce it back upward.
          m.reflected = true;
          m.vy = -Math.abs(m.vy) - 160;
          m.vx = (m.x - player.x) * 4;
          score += 25;
          renderHud();
          return true;
        }
        hitPlayer(now);
        return false;
      }
      return true;
    });

    draw(now, shielding);
  }

  function drawTai(x, y, r, shielding, invuln) {
    ctx.save();
    ctx.globalAlpha = invuln ? 0.45 : 1;
    // Ears
    ctx.fillStyle = "#e07b2a";
    for (let s of [-1, 1]) {
      ctx.beginPath();
      ctx.moveTo(x + s * r * 0.75, y - r * 0.55);
      ctx.lineTo(x + s * r * 0.95, y - r * 1.35);
      ctx.lineTo(x + s * r * 0.25, y - r * 0.95);
      ctx.closePath();
      ctx.fill();
    }
    // Face
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fillStyle = "#f59b3c";
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(x, y + r * 0.35, r * 0.55, r * 0.42, 0, 0, Math.PI * 2);
    ctx.fillStyle = "#fff3e0";
    ctx.fill();
    // Eyes / nose
    ctx.fillStyle = "#222";
    for (let s of [-1, 1]) {
      ctx.beginPath();
      ctx.arc(x + s * r * 0.38, y - r * 0.15, r * 0.09, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.beginPath();
    ctx.arc(x, y + r * 0.22, r * 0.11, 0, Math.PI * 2);
    ctx.fill();
    // Tie
    ctx.fillStyle = "#c0392b";
    ctx.beginPath();
    ctx.moveTo(x, y + r * 0.62);
    ctx.lineTo(x - r * 0.22, y + r * 1.05);
    ctx.lineTo(x, y + r * 1.5);
    ctx.lineTo(x + r * 0.22, y + r * 1.05);
    ctx.closePath();
    ctx.fill();
    if (shielding) {
      ctx.beginPath();
      ctx.arc(x, y, r + 16, Math.PI * 1.05, Math.PI * 1.95);
      ctx.strokeStyle = "#2e7fd9";
      ctx.lineWidth = 6;
      ctx.stroke();
    }
    ctx.restore();
  }

  function draw(now, shielding) {
    ctx.clearRect(0, 0, W, H);
    let dark = window.matchMedia("(prefers-color-scheme: dark)").matches;
    ctx.fillStyle = dark ? "#14181d" : "#eef4f8";
    ctx.fillRect(0, 0, W, H);
    // Ties
    for (let tie of ties) {
      ctx.save();
      ctx.translate(tie.x, tie.y);
      ctx.fillStyle = "#c0392b";
      ctx.beginPath();
      ctx.moveTo(0, -14);
      ctx.lineTo(-8, 4);
      ctx.lineTo(0, 18);
      ctx.lineTo(8, 4);
      ctx.closePath();
      ctx.fill();
      ctx.fillRect(-5, -18, 10, 7);
      ctx.restore();
    }
    // Tracker monsters
    for (let m of monsters) {
      ctx.save();
      ctx.translate(m.x, m.y);
      ctx.fillStyle = m.reflected ? "#2e7fd9" : m.shot ? "#7d3c98" : "#555f6b";
      ctx.beginPath();
      ctx.arc(0, 0, m.r, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#fff";
      ctx.beginPath();
      ctx.arc(0, -2, m.r * 0.45, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#c0392b";
      ctx.beginPath();
      ctx.arc(0, -2, m.r * 0.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
    if (boss) {
      ctx.save();
      ctx.translate(boss.x, boss.y);
      ctx.fillStyle = "#3b2d4d";
      ctx.beginPath();
      ctx.arc(0, 0, boss.r, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#fff";
      ctx.beginPath();
      ctx.arc(0, -6, boss.r * 0.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#c0392b";
      ctx.beginPath();
      ctx.arc(0, -6, boss.r * 0.24, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      // Boss HP bar
      ctx.fillStyle = "#8886";
      ctx.fillRect(W / 2 - 160, 14, 320, 12);
      ctx.fillStyle = "#c0392b";
      ctx.fillRect(
        W / 2 - 160,
        14,
        320 * Math.max(0, boss.hp / boss.maxHp),
        12
      );
    }
    drawTai(player.x, player.y, player.r, shielding, now < player.invulnUntil);
  }

  function togglePause() {
    if (!running) {
      return;
    }
    paused = !paused;
    setStatus(paused ? "一時停止中" : "再開");
  }

  $("start").addEventListener("click", () => {
    save = loadSave();
    reset(true);
    running = true;
    paused = false;
    last = performance.now();
    cancelAnimationFrame(rafId);
    rafId = requestAnimationFrame(step);
    canvas.focus();
  });
  $("pause").addEventListener("click", togglePause);
  window.addEventListener("keydown", e => {
    let key = e.key.toLowerCase();
    if (key == " " || key == "spacebar") {
      e.preventDefault();
      if (running && !paused) {
        player.shieldUntil = performance.now() + 260;
      }
      return;
    }
    if (key == "p" || key == "escape") {
      togglePause();
      return;
    }
    keys.add(key);
    if (key.startsWith("arrow")) {
      e.preventDefault();
    }
  });
  window.addEventListener("keyup", e => keys.delete(e.key.toLowerCase()));
  canvas.addEventListener("pointerdown", e => {
    let rect = canvas.getBoundingClientRect();
    pointer = {
      x: ((e.clientX - rect.left) / rect.width) * W,
      y: ((e.clientY - rect.top) / rect.height) * H,
    };
    player.shieldUntil = performance.now() + 260;
  });
  canvas.addEventListener("pointermove", e => {
    if (!pointer) return;
    let rect = canvas.getBoundingClientRect();
    pointer = {
      x: ((e.clientX - rect.left) / rect.width) * W,
      y: ((e.clientY - rect.top) / rect.height) * H,
    };
  });
  window.addEventListener("pointerup", () => (pointer = null));
  window.addEventListener("gamepadconnected", e => {
    setStatus("ゲームパッド接続: " + e.gamepad.id);
  });

  reset(true);
  draw(performance.now(), false);
  setStatus(
    "ステージ" + stage + "から開始できます。スペース/クリック/ゲームパッドAで盾、Pで一時停止。"
  );
})();
