/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// tiefox://tie-game. Self-contained canvas game: move Tai, collect
// ties, avoid blocks. No network, no assets; shapes are drawn here.

"use strict";

(function () {
  const canvas = document.getElementById("game");
  const ctx = canvas.getContext("2d");
  const W = canvas.width;
  const H = canvas.height;
  const $ = id => document.getElementById(id);

  let running = false;
  let paused = false;
  let score = 0;
  let lives = 3;
  let level = 1;
  let player = { x: W / 2, y: H - 60, r: 18 };
  let ties = [];
  let blocks = [];
  let keys = new Set();
  let last = 0;
  let spawnTimer = 0;
  let rafId = 0;
  let tiesCollected = 0;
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

  let sessionHigh = 0;
  function highScore() {
    if (isPrivate) {
      // Private windows leave no trace: session-only high score.
      return sessionHigh;
    }
    try {
      return Services.prefs.getIntPref("tiefox.tieGame.highScore", 0);
    } catch {
      return 0;
    }
  }
  function saveHighScore() {
    if (isPrivate) {
      sessionHigh = Math.max(sessionHigh, score);
    } else {
      try {
        if (score > highScore()) {
          Services.prefs.setIntPref("tiefox.tieGame.highScore", score);
        }
      } catch {}
    }
    $("high").textContent = String(highScore());
  }
  function renderHud() {
    $("score").textContent = String(score);
    $("lives").textContent = String(lives);
    $("level").textContent = String(level);
  }
  function spawn() {
    const x = 30 + Math.random() * (W - 60);
    if (Math.random() < 0.62) {
      ties.push({ x, y: -20, vy: 90 + level * 18 + Math.random() * 60 });
    } else {
      blocks.push({
        x,
        y: -24,
        w: 34,
        h: 34,
        vy: 110 + level * 22 + Math.random() * 70,
      });
    }
  }
  function drawTie(x, y) {
    ctx.fillStyle = "#c81e3a";
    ctx.beginPath();
    ctx.moveTo(x, y - 14);
    ctx.lineTo(x + 8, y - 4);
    ctx.lineTo(x + 5, y + 16);
    ctx.lineTo(x, y + 21);
    ctx.lineTo(x - 5, y + 16);
    ctx.lineTo(x - 8, y - 4);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = "#8f1228";
    ctx.fillRect(x - 6, y - 17, 12, 7);
  }
  function drawPlayer() {
    const { x, y } = player;
    // Ears and face (Tai, drawn from shapes; no emoji, no assets).
    ctx.fillStyle = "#e8762c";
    ctx.beginPath();
    ctx.moveTo(x - 17, y - 8);
    ctx.lineTo(x - 20, y - 30);
    ctx.lineTo(x - 4, y - 17);
    ctx.moveTo(x + 17, y - 8);
    ctx.lineTo(x + 20, y - 30);
    ctx.lineTo(x + 4, y - 17);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(x, y, player.r, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#fff4e8";
    ctx.beginPath();
    ctx.arc(x, y + 8, 10, 0, Math.PI);
    ctx.fill();
    ctx.fillStyle = "#222";
    ctx.beginPath();
    ctx.arc(x - 7, y - 3, 2.4, 0, Math.PI * 2);
    ctx.arc(x + 7, y - 3, 2.4, 0, Math.PI * 2);
    ctx.fill();
    drawTie(x, y + 24);
  }
  function draw() {
    ctx.fillStyle = "#16202e";
    ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = "rgba(255,255,255,0.08)";
    for (let gx = 0; gx < W; gx += 48) {
      ctx.beginPath();
      ctx.moveTo(gx, 0);
      ctx.lineTo(gx, H);
      ctx.stroke();
    }
    for (const t of ties) {
      drawTie(t.x, t.y);
    }
    ctx.fillStyle = "#5a6675";
    for (const b of blocks) {
      ctx.fillRect(b.x - b.w / 2, b.y - b.h / 2, b.w, b.h);
    }
    drawPlayer();
    if (!running) {
      ctx.fillStyle = "rgba(255,255,255,0.92)";
      ctx.font = "bold 28px sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(
        lives <= 0 ? "ゲームオーバー" : "スタートを押してね",
        W / 2,
        H / 2
      );
    } else if (paused) {
      ctx.fillStyle = "rgba(255,255,255,0.92)";
      ctx.font = "bold 28px sans-serif";
      ctx.textAlign = "center";
      ctx.fillText("一時停止中", W / 2, H / 2);
    }
  }
  function step(now) {
    if (!running) {
      draw();
      return;
    }
    const dt = Math.min(0.05, (now - last) / 1000 || 0);
    last = now;
    if (!paused) {
      const speed = 330;
      if (keys.has("arrowleft") || keys.has("a")) {
        player.x -= speed * dt;
      }
      if (keys.has("arrowright") || keys.has("d")) {
        player.x += speed * dt;
      }
      if (keys.has("arrowup") || keys.has("w")) {
        player.y -= speed * dt;
      }
      if (keys.has("arrowdown") || keys.has("s")) {
        player.y += speed * dt;
      }
      player.x = Math.max(22, Math.min(W - 22, player.x));
      player.y = Math.max(34, Math.min(H - 30, player.y));
      spawnTimer -= dt;
      if (spawnTimer <= 0) {
        spawn();
        spawnTimer = Math.max(0.28, 0.75 - level * 0.06);
      }
      for (const t of ties) {
        t.y += t.vy * dt;
      }
      for (const b of blocks) {
        b.y += b.vy * dt;
      }
      ties = ties.filter(t => {
        if (Math.hypot(t.x - player.x, t.y - player.y) < 34) {
          score += 10;
          tiesCollected++;
          if (tiesCollected === 10) {
            try {
              const { TieFoxEasterEggs } = ChromeUtils.importESModule(
                "resource:///modules/TieFoxEasterEggs.sys.mjs"
              );
              TieFoxEasterEggs.unlock("tie-collect-game", window);
            } catch {}
          }
          if (score % 150 === 0) {
            level += 1;
          }
          renderHud();
          return false;
        }
        return t.y < H + 30;
      });
      blocks = blocks.filter(b => {
        if (
          Math.abs(b.x - player.x) < b.w / 2 + 14 &&
          Math.abs(b.y - player.y) < b.h / 2 + 14
        ) {
          lives -= 1;
          renderHud();
          if (lives <= 0) {
            running = false;
            saveHighScore();
            $("status").textContent =
              "ゲームオーバー。スコア " + score + " 点。";
          }
          return false;
        }
        return b.y < H + 40;
      });
    }
    draw();
    if (running) {
      rafId = requestAnimationFrame(step);
    }
  }
  function start() {
    // One loop only: repeated Start clicks used to stack
    // requestAnimationFrame loops and multiply game speed.
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    tiesCollected = 0;
    score = 0;
    lives = 3;
    level = 1;
    ties = [];
    blocks = [];
    player = { x: W / 2, y: H - 60, r: 18 };
    paused = false;
    running = true;
    last = performance.now();
    spawnTimer = 0;
    $("status").textContent = "";
    renderHud();
    canvas.focus();
    rafId = requestAnimationFrame(step);
  }
  $("start").addEventListener("click", start);
  $("pause").addEventListener("click", () => {
    paused = !paused;
    draw();
  });
  window.addEventListener("keydown", event => {
    const key = event.key.toLowerCase();
    if (key === " ") {
      event.preventDefault();
      paused = !paused;
      draw();
      return;
    }
    keys.add(key);
    if (key.startsWith("arrow")) {
      event.preventDefault();
    }
  });
  window.addEventListener("keyup", event => {
    keys.delete(event.key.toLowerCase());
  });
  window.addEventListener("blur", () => {
    // A missed keyup must not leave Tai moving forever.
    keys.clear();
    if (running && !paused) {
      paused = true;
      draw();
    }
  });
  canvas.addEventListener("pointermove", event => {
    if (!running || paused || !(event.buttons & 1)) {
      return;
    }
    const rect = canvas.getBoundingClientRect();
    player.x = ((event.clientX - rect.left) / rect.width) * W;
    player.y = ((event.clientY - rect.top) / rect.height) * H;
  });
  renderHud();
  saveHighScore();
  draw();
})();
