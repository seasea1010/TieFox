// TieFox site local search (no network requests)
(function () {
  var root = document.documentElement.getAttribute("data-root") || "";
  var PAGES = [
    ["トップ", "index.html", "TieFox 紹介 ダウンロード 特徴"],
    ["Wiki トップ", "wiki/index.html", "ドキュメント 一覧"],
    ["インストール", "wiki/install.html", "ダウンロード インストーラー Windows Mac 対応OS"],
    ["TieShields", "wiki/tieshields.html", "広告 トラッカー 遮断 farbling 指紋 Cookie HTTPS Tor"],
    ["Tieblock Origin", "wiki/tieblock.html", "uBlock Origin 広告ブロッカー 標準搭載 built-in 保護"],
    ["カスタマイズ", "wiki/customize.html", "userChrome.css テーマ Material 縦タブ レイアウト ショートカット"],
    ["プロトコル一覧", "wiki/protocols.html", "ftp vnc gemini gopher ssh sftp smb webdav rdp ipfs magnet irc matrix telnet"],
    ["tiefox:// 内部ページ", "wiki/internal-pages.html", "about settings config addons 内部ページ"],
    ["FAQ", "wiki/faq.html", "質問 同期 Sync 検索エンジン パスワード"],
    ["開発", "wiki/development.html", "Phase ビルド GitHub Actions 参加"],
    ["ライセンス・出典", "wiki/license.html", "MPL Firefox Brave 出典 商標"],
    ["サポート", "support/index.html", "ヘルプ 困った 不具合 使い方"],
    ["プライバシー", "privacy/index.html", "プライバシー テレメトリ 送信"],
    ["利用条件", "terms/index.html", "利用条件 MPL ライセンス"],
    ["ダウンロード", "download/index.html", "ダウンロード インストーラー 入手"],
    ["フィードバック", "feedback/index.html", "感想 要望 不具合報告 Issues"]
  ];
  var input = document.getElementById("site-search");
  var box = document.getElementById("search-results");
  if (!input || !box) return;
  function render(q) {
    q = q.trim().toLowerCase();
    if (!q) { box.hidden = true; box.innerHTML = ""; return; }
    var hits = PAGES.filter(function (p) {
      return (p[0] + " " + p[2]).toLowerCase().indexOf(q) !== -1;
    });
    box.hidden = false;
    if (!hits.length) {
      box.innerHTML = '<div class="none">見つかりませんでした</div>';
      return;
    }
    box.innerHTML = hits.map(function (p) {
      return '<a href="' + root + p[1] + '">' + p[0] + "</a>";
    }).join("");
  }
  input.addEventListener("input", function () { render(input.value); });
  document.addEventListener("click", function (e) {
    if (!box.contains(e.target) && e.target !== input) box.hidden = true;
  });

  // Theme toggle (stored locally only)
  var btn = document.getElementById("theme-toggle");
  function apply(t) {
    document.documentElement.setAttribute("data-theme", t);
    try { localStorage.setItem("tiefox-theme", t); } catch (e) {}
  }
  var saved = null;
  try { saved = localStorage.getItem("tiefox-theme"); } catch (e) {}
  if (saved) apply(saved);
  else if (window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches) apply("dark");
  if (btn) btn.addEventListener("click", function () {
    var cur = document.documentElement.getAttribute("data-theme");
    apply(cur === "dark" ? "light" : "dark");
  });
})();
