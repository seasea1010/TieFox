/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// TieFox internal error page. Classic script, no imports: this page is
// the fallback for unknown schemes and unknown internal pages, so it
// must keep working even if module-based internal pages do not.
// Everything taken from the URL is written with textContent only.

"use strict";

(function () {
  const REASONS = {
    "unknown-scheme": {
      heading: "このスキームは存在しません",
      description:
        "入力されたスキーム（:// の前の部分）に対応する機能がTieFoxにありません。" +
        "検索エンジンへは自動で回していません。検索したい場合は下のボタンを使ってください。",
    },
    "unknown-page": {
      heading: "その内部ページは存在しません",
      description:
        "スキームは正しいのですが、その名前の内部ページがありません。" +
        "内部URL一覧で開けるページを確認できます。",
    },
    "invalid-internal-url": {
      heading: "内部URLの書き方が正しくありません",
      description:
        "内部ページは tiefox://settings のように、スキームのあとにページ名を書きます。" +
        "ユーザー名やポート番号は付けられません。",
    },
    "ftp-proxy": {
      heading: "プロキシ設定のためFTPを開けません",
      description:
        "FTPは直接接続しかできないため、プロキシ設定を迂回してしまいます。" +
        "安全のため接続を止めました。プロキシを切るか、別のFTPクライアントを使ってください。",
    },
    "ftp-port": {
      heading: "このFTPポートには接続できません",
      description:
        "ウェブページのリンクから標準以外のFTPポートへ接続することは、" +
        "ポートスキャン防止のため止めています。アドレスバーに直接入力すれば開けます。",
    },
    "ftp-private": {
      heading: "このFTPアドレスには接続できません",
      description:
        "ウェブページのリンクからプライベート／ループバックアドレスのFTPへ接続することは、" +
        "SSRF防止のため止めています。アドレスバーに直接入力すれば開けます。",
    },
    "ftp-disabled": {
      heading: "FTPは無効になっています",
      description: "設定でFTPが無効化されているため開けません。",
    },
    "invalid-ftp-url": {
      heading: "FTPのアドレスが正しくありません",
      description: "ftp:// または ftps:// のアドレスを確認してください。",
    },
    "refused-page": {
      heading: "その内部ページはここから開けません",
      description:
        "そのページは仕様上、または安全のため、このスキームからは開けないようにしています。",
    },
  };

  function $(id) {
    return document.getElementById(id);
  }

  let params;
  try {
    params = new URLSearchParams(location.search);
  } catch (e) {
    params = new URLSearchParams();
  }
  const reason = params.get("reason") || "";
  const input = params.get("input") || "";
  const page = params.get("page") || "";

  const text = REASONS[reason];
  if (text) {
    $("heading").textContent = text.heading;
    document.title = text.heading + " - TieFox";
    $("description").textContent = text.description;
    if (page && reason !== "unknown-scheme") {
      $("description").textContent += "（ページ名: " + page + "）";
    }
  }

  if (input) {
    $("input").textContent = input;
    $("input-row").hidden = false;
    $("copy").hidden = false;
    $("search").hidden = false;
  }

  $("back").addEventListener("click", () => {
    if (history.length > 1) {
      history.back();
    } else {
      location.href = "tiefox://about";
    }
  });

  $("copy").addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(input);
      $("status").textContent = "コピーしました。";
    } catch (e) {
      $("status").textContent = "コピーできませんでした。";
    }
  });

  $("search").addEventListener("click", () => {
    // Searching is an explicit user choice on this page, never an
    // automatic fallback for an unknown scheme.
    try {
      const engine = Services.search.defaultEngine;
      const submission = engine.getSubmission(input);
      location.href = submission.uri.spec;
    } catch (e) {
      $("status").textContent =
        "検索エンジンが設定されていないため検索できませんでした。";
    }
  });
})();
