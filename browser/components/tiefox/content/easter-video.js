/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// tiefox://easter-video. A 12-second canvas animation (no media
// files, no network) with play/pause and seeking.

"use strict";

(function () {
  const canvas = document.getElementById("screen");
  const ctx = canvas.getContext("2d");
  const W = canvas.width;
  const H = canvas.height;
  const DURATION = 12000;
  let playing = false;
  let position = 0;
  let last = 0;
  let scrubbing = false;
  let rafId = 0;

  function drawTai(x, y, scale, bounce) {
    ctx.save();
    ctx.translate(x, y + bounce);
    ctx.scale(scale, scale);
    ctx.fillStyle = "#e8762c";
    ctx.beginPath();
    ctx.moveTo(-34, -16);
    ctx.lineTo(-40, -60);
    ctx.lineTo(-8, -34);
    ctx.moveTo(34, -16);
    ctx.lineTo(40, -60);
    ctx.lineTo(8, -34);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(0, 0, 36, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#fff4e8";
    ctx.beginPath();
    ctx.arc(0, 16, 20, 0, Math.PI);
    ctx.fill();
    ctx.fillStyle = "#222";
    ctx.beginPath();
    ctx.arc(-14, -6, 4.5, 0, Math.PI * 2);
    ctx.arc(14, -6, 4.5, 0, Math.PI * 2);
    ctx.fill();
    // The tie.
    ctx.fillStyle = "#c81e3a";
    ctx.beginPath();
    ctx.moveTo(0, 34);
    ctx.lineTo(13, 48);
    ctx.lineTo(8, 84);
    ctx.lineTo(0, 94);
    ctx.lineTo(-8, 84);
    ctx.lineTo(-13, 48);
    ctx.closePath();
    ctx.fill();
    ctx.fillRect(-10, 28, 20, 12);
    ctx.restore();
  }
  function draw() {
    const t = position / DURATION;
    const sky = ctx.createLinearGradient(0, 0, 0, H);
    sky.addColorStop(0, t < 0.5 ? "#1d2c44" : "#3a4a6b");
    sky.addColorStop(1, "#101722");
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, W, H);
    // Stars / confetti dots, deterministic per index.
    for (let i = 0; i < 90; i++) {
      const x = (i * 137) % W;
      const y = ((i * 89) % (H - 90)) + Math.sin(position / 700 + i) * 3;
      ctx.fillStyle = i % 5 === 0 ? "#ffd166" : "rgba(255,255,255,0.75)";
      ctx.fillRect(x, y, 3, 3);
    }
    ctx.fillStyle = "#22314a";
    ctx.fillRect(0, H - 70, W, 70);
    const x = 90 + t * (W - 180);
    const bounce = -Math.abs(Math.sin(position / 260)) * 26;
    drawTai(x, H - 150, 1.15, bounce);
    ctx.fillStyle = "rgba(255,255,255,0.95)";
    ctx.font = "bold 30px sans-serif";
    ctx.textAlign = "center";
    const caption =
      t < 0.33
        ? "Taiがやってきた"
        : t < 0.72
          ? "ネクタイをなびかせて"
          : "TieFoxで、よいブラウジングを";
    ctx.fillText(caption, W / 2, 58);
    if (!scrubbing) {
      document.getElementById("seek").value = String(position);
    }
    document.getElementById("time").textContent =
      (position / 1000).toFixed(1) + " / 12.0 秒";
  }
  function frame(now) {
    if (!playing) {
      return;
    }
    position += now - last;
    last = now;
    if (position >= DURATION) {
      position = DURATION;
      playing = false;
    }
    draw();
    if (playing) {
      rafId = requestAnimationFrame(frame);
    } else {
      updatePlayLabel();
    }
  }
  function updatePlayLabel() {
    document.getElementById("play").textContent = playing
      ? "一時停止"
      : position >= DURATION
        ? "もう一度再生"
        : "再生";
  }
  document.getElementById("play").addEventListener("click", () => {
    if (position >= DURATION) {
      position = 0;
    }
    playing = !playing;
    last = performance.now();
    if (playing) {
      if (rafId) {
        cancelAnimationFrame(rafId);
      }
      rafId = requestAnimationFrame(frame);
    }
    updatePlayLabel();
    draw();
  });
  const seek = document.getElementById("seek");
  seek.addEventListener("pointerdown", () => {
    scrubbing = true;
  });
  window.addEventListener("pointerup", () => {
    scrubbing = false;
  });
  seek.addEventListener("input", event => {
    position = Number(event.target.value);
    last = performance.now();
    draw();
  });
  updatePlayLabel();
  draw();
})();
