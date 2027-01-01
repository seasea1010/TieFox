/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// TieFox welcome (about:welcome).
// Self-contained: no React bundle, no Nimbus/ASRouter, no built-in
// extension, and no network access from this page. Privileged work
// (prefs, search engine, migration wizard, default browser) goes
// through the AboutWelcome JSWindowActor via AWSendToParent, which
// AboutWelcomeChild exports into this page.

"use strict";

// 独立ウィンドウ表示 (TieFoxInit が chrome ページとして開く) か、
// 従来の about:welcome タブ表示か。ウィンドウ表示では AboutWelcome
// actor が付かない (actor は about:welcome 専用) ので、spotlight と
// 同じやり方で AboutWelcomeParent を直接呼ぶ AWSendToParent を用意
// する。タブ表示では actor が export したものがそのまま使われる。
const IS_WELCOME_WINDOW =
  location.protocol === "chrome:" &&
  new URLSearchParams(location.search).has("tiefox-welcome-window");

if (IS_WELCOME_WINDOW && typeof window.AWSendToParent !== "function") {
  try {
    const { AboutWelcomeParent } = ChromeUtils.importESModule(
      "resource:///actors/AboutWelcomeParent.sys.mjs"
    );
    const parent = new AboutWelcomeParent();
    window.AWSendToParent = (name, data) =>
      parent.onContentMessage(`AWPage:${name}`, data, {
        documentGlobal: window,
      });
  } catch (e) {
    console.error("TieFox welcome window parent setup failed", e);
  }
}

// 決定 (2026-12-27): 候補は Google / DuckDuckGo / Brave Search /
// Onion Search Engine + おすすめ1件。Yahoo と Bing は入れない。
// おすすめは Mojeek: Google/Bing の結果を借りず自前のクローラーと
// インデックスで検索する数少ない独立系で、追跡しない方針を掲げる
// ため TieFox の方針に合う。Ecosia は Bing 系インデックス依存、
// Startpage は Google 結果の代理で、どちらも独立性で劣るため
// おすすめにはしなかった。Mojeek は日本語の網羅性では弱い場合が
// あることも正直に書く。
const ENGINES = [
  { name: "Google", note: "いちばん定番の検索エンジン" },
  { name: "DuckDuckGo", note: "追跡しないことを掲げる検索エンジン" },
  { name: "Brave Search", note: "Braveの独立インデックス検索" },
  {
    name: "Onion Search Engine",
    note: ".onionサイトを探す検索。通常ウィンドウでは検索語は通常回線で送られ、結果の.onionはTorウィンドウで開く必要があります",
  },
  {
    name: "Mojeek",
    note: "おすすめ：自前インデックスの独立系で追跡なし（日本語は弱めな場合あり）",
  },
];

const STEP_LABELS = [
  "はじめに",
  "通信の同意",
  "検索",
  "同期",
  "引っ越し",
  "既定ブラウザ",
  "完了",
];

const state = {
  step: 0,
  engine: "DuckDuckGo",
  sync: "none",
  imported: false,
  madeDefault: false,
  // Set only after waiting for the AboutWelcome actor and still not
  // finding it; cleared as soon as the actor shows up. Never snapshot
  // actor availability once at script-evaluation time: the child actor
  // exports AWSendToParent from actorCreated(), which can land after
  // this script has already run (cold privilegedabout process on first
  // run), and a cached "unavailable" would break saving for the whole
  // page lifetime even though the actor arrived moments later.
  actorMissing: false,
  previouslyCompleted: false,
  // Whether getState ever succeeded. Without it the checkboxes
  // show HTML defaults, and saving would overwrite a previously
  // saved consent the page never managed to read back.
  getStateOk: false,
  busy: false,
};

function actorReady() {
  return typeof window.AWSendToParent === "function";
}

async function waitForActor(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (!actorReady() && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  return actorReady();
}

function el(id) {
  return document.getElementById(id);
}

function showNotice(message) {
  const notice = el("notice");
  if (!message) {
    notice.hidden = true;
    notice.textContent = "";
    return;
  }
  notice.hidden = false;
  notice.textContent = message;
}

async function send(action, data) {
  // Give the actor a chance to appear before declaring saving broken.
  // The first wait is generous (cold start); once it has timed out,
  // later sends only re-check briefly so navigation is not stalled,
  // but they still recover if the actor arrives late.
  if (!(await waitForActor(state.actorMissing ? 300 : 5000))) {
    state.actorMissing = true;
    showNotice(
      "この画面から設定を保存できませんでした。設定画面から同じ内容を変更できます。"
    );
    return { ok: false, error: "actor-unavailable" };
  }
  state.actorMissing = false;
  try {
    const result = await window.AWSendToParent("TIEFOX_ACTION", {
      action,
      ...data,
    });
    if (result && result.ok === false) {
      showNotice(
        "保存に失敗しました（" +
          (result.error || "不明なエラー") +
          "）。設定画面から変更できます。"
      );
    } else {
      showNotice("");
    }
    return result || { ok: true };
  } catch (e) {
    showNotice("保存に失敗しました。設定画面から変更できます。");
    return { ok: false, error: String(e) };
  }
}

function buildEngineList() {
  const list = el("engineList");
  for (const engine of ENGINES) {
    const label = document.createElement("label");
    label.className = "choice";
    const input = document.createElement("input");
    input.type = "radio";
    input.name = "engine";
    input.value = engine.name;
    input.checked = engine.name === state.engine;
    input.addEventListener("change", () => {
      state.engine = engine.name;
    });
    const span = document.createElement("span");
    const strong = document.createElement("strong");
    strong.textContent = engine.name;
    const small = document.createElement("small");
    small.textContent = engine.note;
    span.append(strong, small);
    label.append(input, span);
    list.append(label);
  }
}

function buildDots() {
  const dots = el("stepDots");
  STEP_LABELS.forEach((label, i) => {
    const li = document.createElement("li");
    li.title = label;
    li.dataset.index = String(i);
    dots.append(li);
  });
}

function render() {
  document.querySelectorAll(".step").forEach(section => {
    section.hidden = Number(section.dataset.step) !== state.step;
  });
  document.querySelectorAll("#stepDots li").forEach(li => {
    li.classList.toggle("done", Number(li.dataset.index) <= state.step);
  });
  el("backButton").hidden = state.step === 0;
  el("skipButton").hidden = state.step === STEP_LABELS.length - 1;
  el("nextButton").textContent =
    state.step === 0
      ? "始める"
      : state.step === STEP_LABELS.length - 1
        ? "TieFoxを使う"
        : "次へ";
  if (state.step === STEP_LABELS.length - 1) {
    renderSummary();
  }
}

function consentChoices() {
  return {
    securityLists: el("consentSecurity").checked,
    updates: el("consentUpdates").checked,
    searchSuggest: el("consentSuggest").checked,
    widevine: el("consentWidevine").checked,
    crashReports: el("consentCrash").checked,
  };
}

function renderSummary() {
  // Summarize what was actually saved, not unsaved checkbox state.
  const consent = state.savedConsent || consentChoices();
  const items = [
    "安全系リストの更新：" + (consent.securityLists ? "オン" : "オフ"),
    "拡張機能の更新確認：" + (consent.updates ? "オン" : "オフ"),
    "検索サジェスト：" +
      (consent.searchSuggest
        ? "オン（通常ウィンドウのみ。プライベート／Torではオフ、Onion Search Engineでは候補なし）"
        : "オフ"),
    "動画再生用部品（Widevine等）の取得：" +
      (consent.widevine ? "オン" : "オフ"),
    "検索エンジン：" +
      (state.savedEngine || state.engine || state.currentEngine || "変更なし") +
      "（プライベートウィンドウも同じ）",
    "同期：" +
      (state.sync === "firefox"
        ? "Firefox Sync（完了後にサインイン画面を開きます）"
        : "使わない"),
    "インポート：" +
      (state.imported ? "完了後に画面を開きます" : "しない"),
    "既定のブラウザ：" +
      (state.madeDefault
        ? "TieFoxに設定済み"
        : state.defaultRequested
          ? "完了後に設定画面を開きます"
          : "変更なし"),
  ];
  const summary = el("summary");
  summary.textContent = "";
  for (const item of items) {
    const li = document.createElement("li");
    li.textContent = item;
    summary.append(li);
  }
}

async function applyStep(step) {
  // Returns false when saving failed; the caller must not advance
  // or mark the welcome complete on a failed save.
  if (step === 1 && !state.getStateOk) {
    // The initial getState failed (actor not up yet) but saving
    // might work now. Re-read before writing: if a consent was
    // already saved, restore it into the checkboxes and let the
    // user review instead of silently overwriting it with the
    // HTML defaults.
    const result = await send("getState", {});
    if (!result?.ok) {
      return false;
    }
    state.getStateOk = true;
    state.previouslyCompleted = !!result.completed;
    if ((result.completed || result.consentVersion >= 1) && result.consent) {
      el("consentSecurity").checked = !!result.consent.securityLists;
      el("consentUpdates").checked = !!result.consent.updates;
      el("consentSuggest").checked = !!result.consent.searchSuggest;
      el("consentWidevine").checked = !!result.consent.widevine;
      el("consentCrash").checked = !!result.consent.crashReports;
      showNotice(
        "保存済みの同意内容を読み直しました。確認してから次へ進んでください。"
      );
      return false;
    }
  }
  if (step === 1) {
    // Capture before the await: checkboxes stay toggleable while the
    // save is in flight, and the summary must show what was saved.
    const choices = consentChoices();
    const result = await send("consent", choices);
    if (!result?.ok) {
      return false;
    }
    state.savedConsent = choices;
  } else if (step === 2) {
    if (!state.engine) {
      // Current default is outside the candidate list and the user
      // picked nothing: keep it instead of silently switching to
      // the preselected candidate.
      state.savedEngine = state.currentEngine || null;
      return true;
    }
    const chosenEngine = state.engine;
    const result = await send("search", { engine: chosenEngine });
    if (!result?.ok) {
      return false;
    }
    state.savedEngine = chosenEngine;
  } else if (step === 3) {
    state.sync =
      document.querySelector('input[name="sync"]:checked')?.value || "none";
    const result = await send("sync", { choice: state.sync });
    if (!result?.ok) {
      return false;
    }
  }
  return true;
}

async function finish() {
  const result = await send("finish", {});
  if (!result?.ok) {
    showNotice(
      "完了状態を保存できませんでした。もう一度お試しください。"
    );
    return false;
  }
  if (IS_WELCOME_WINDOW) {
    // 独立ウィンドウを閉じ、後ろの通常ウィンドウへ戻る
    // (復帰とフォーカスは TieFoxInit 側の unload ハンドラ)。
    window.close();
  } else {
    window.location.href = "about:home";
  }
  return true;
}

document.addEventListener("DOMContentLoaded", async () => {
  if (IS_WELCOME_WINDOW) {
    document.documentElement.classList.add("tiefox-welcome-window");
  }
  buildDots();
  buildEngineList();
  render();

  {
    // send() waits for the AboutWelcome actor before giving up, and
    // only then shows the "cannot save from this screen" notice.
    const result = await send("getState", {});
    if (result?.ok) {
      state.getStateOk = true;
      state.previouslyCompleted = !!result.completed;
      // Restore a saved consent even when the welcome was never
      // finished (consent saved, then closed): falling back to the
      // HTML defaults would silently overwrite the earlier choice
      // (e.g. security lists the user turned off back on).
      if ((result.completed || result.consentVersion >= 1) && result.consent) {
        el("consentSecurity").checked = !!result.consent.securityLists;
        el("consentUpdates").checked = !!result.consent.updates;
        el("consentSuggest").checked = !!result.consent.searchSuggest;
        el("consentWidevine").checked = !!result.consent.widevine;
        el("consentCrash").checked = !!result.consent.crashReports;
      }
      if (result.defaultEngine) {
        state.currentEngine = result.defaultEngine;
        const known = ENGINES.some(e => e.name === result.defaultEngine);
        if (known && (result.completed || result.defaultEngine !== "Google")) {
          state.engine = result.defaultEngine;
        } else if (known) {
          // Pre-consent, a Google default is the migrated/app
          // default TieFoxInit's search cleanup is replacing with
          // DuckDuckGo; it is not a choice the user made here.
          // Keep the DuckDuckGo preselection instead of presenting
          // Google as already chosen (and saving it as such when
          // the user just presses through).
          state.engine = "DuckDuckGo";
        } else if (result.completed) {
          // Revisit with a non-candidate default: preselect nothing
          // so pressing next does not replace it unasked.
          state.engine = null;
          showNotice(
            "現在の検索エンジン（" +
              result.defaultEngine +
              "）は候補にありません。選ばずに進むとそのまま使います。"
          );
        }
        document
          .querySelectorAll('input[name="engine"]')
          .forEach(
            input => (input.checked = input.value === state.engine)
          );
      }
      if (result.syncChoice === "firefox" || result.syncSignedIn) {
        // Already signed in (migrated/refreshed profile): show
        // Firefox Sync as the current state so choosing
        // 「使わない」 is a conscious disconnect, and the summary
        // cannot claim Sync is off while it is still connected.
        state.sync = "firefox";
        document
          .querySelectorAll('input[name="sync"]')
          .forEach(input => (input.checked = input.value === state.sync));
      }
      if (result.isDefaultBrowser) {
        el("defaultText").textContent =
          "TieFoxはすでに既定のブラウザになっています。";
        el("defaultButton").disabled = true;
        state.madeDefault = true;
      }
    }
  }

  el("nextButton").addEventListener("click", async () => {
    if (state.busy) {
      return;
    }
    state.busy = true;
    el("nextButton").disabled = true;
    try {
      if (state.step === STEP_LABELS.length - 1) {
        await finish();
        return;
      }
      if (!(await applyStep(state.step))) {
        return;
      }
      state.step += 1;
      render();
      document
        .querySelector('.step[data-step="' + state.step + '"] h2')
        ?.focus?.();
    } finally {
      state.busy = false;
      el("nextButton").disabled = false;
    }
  });

  el("backButton").addEventListener("click", () => {
    if (state.busy) {
      return;
    }
    state.step = Math.max(0, state.step - 1);
    render();
  });

  el("skipButton").addEventListener("click", async () => {
    if (state.busy) {
      return;
    }
    state.busy = true;
    try {
      if (state.previouslyCompleted) {
        // Re-opening about:welcome later: skipping must not overwrite
        // the choices the user already made.
        await finish();
        return;
      }
      // "あとで決める" means defer, not an all-off decision and not
      // consent-less browsing: record nothing, mark nothing
      // completed, and close. In the startup gate window, closing
      // without completing quits TieFox (TieFoxInit enforces this
      // for the x button too); background services stay off and the
      // welcome returns on next launch.
      if (
        IS_WELCOME_WINDOW &&
        !window.confirm(
          "同意をあとで決める場合、TieFoxは終了します。" +
            "次回起動時にまた聞きます。終了しますか？"
        )
      ) {
        return;
      }
      showNotice(
        "あとで決めることにしました。同意するまでバックグラウンド通信はオフのままです。次回起動時にまた聞きます。"
      );
      if (IS_WELCOME_WINDOW) {
        window.close();
      } else {
        window.location.href = "about:home";
      }
    } finally {
      state.busy = false;
    }
  });

  el("importButton").addEventListener("click", async () => {
    if (state.busy) {
      return;
    }
    state.busy = true;
    el("importButton").disabled = true;
    try {
      const result = await send("import", {});
      if (result?.ok) {
        state.imported = true;
        // The wizard opens after the modal gate closes, not behind it.
        showNotice(
          "インポート画面は、このウェルカムを完了したあとに開きます。"
        );
      }
    } finally {
      state.busy = false;
      el("importButton").disabled = false;
    }
  });

  el("defaultButton").addEventListener("click", async () => {
    if (state.busy) {
      return;
    }
    state.busy = true;
    el("defaultButton").disabled = true;
    try {
      const result = await send("defaultBrowser", {});
      if (result?.ok) {
        state.madeDefault = !!result.isDefaultBrowser;
        state.defaultRequested = !result.isDefaultBrowser;
        el("defaultText").textContent = result.isDefaultBrowser
          ? "TieFoxが既定のブラウザになりました。"
          : "既定ブラウザの設定画面は、このウェルカムを完了したあとに開きます。OSの画面でTieFoxを選んでください。";
      }
    } finally {
      state.busy = false;
      if (!state.madeDefault) {
        el("defaultButton").disabled = false;
      }
    }
  });
});
