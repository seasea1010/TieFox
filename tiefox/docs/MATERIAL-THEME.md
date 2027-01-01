# TieFox 標準搭載 Material テーマ

Phase 4 テーマプリセット「Material」。ツールバーだけの色替えではなく、
ブラウザ最初からある全要素に効く標準搭載テーマとして実装した。
見た目の参考は Pylon OS / Material 3（丸み、フラット、壁紙色が回る
ダイナミックカラー）。

## 使い方

- `about:tiefox-settings` →「カスタマイズと全部盛り」→
  テーマプリセット「Material（標準搭載・UI全部・即時反映）」→ 適用。
  再起動不要で即時反映。他のプリセットを選ぶと Material は解除される。
- 既定は従来の見た目のまま（`tiefox.theme.preset = ""`）。
  Material は選択肢として追加しただけで、既存の既定は壊していない。
- 種色ピッカーでダイナミックカラーの種色を変更。「色をゆっくり回す」
  （既定オン、5分で色相1度）で色が UI を回っていく。回転速度は
  1/5/15/60分・回さない、から選択。

設定（prefs）:

| pref | 既定 | 意味 |
|---|---|---|
| `tiefox.theme.preset` | `""` | `"material"` で Material 有効 |
| `tiefox.theme.material.seed` | `#6750a4` | 種色 |
| `tiefox.theme.material.dynamic` | `true` | 色相回転オン/オフ |
| `tiefox.theme.material.rotateMinutes` | `5` | 1度回るのにかかる分（0で停止） |

## 仕組み（なぜ全部に効くのか）

静的テーマ（lightweight theme）はツールバーの色しか変えられず、
userChrome.css スニペットは内部ページ・パネル・アイコンに届かない。
どちらも「見せかけ」になるため使っていない。

代わりに `browser/modules/TieFoxMaterialTheme.sys.mjs` が、選択中だけ
エージェントスタイルシート1枚を StyleSheetService に登録する。
エージェントシートはブラウザウィンドウ・パネル・メニュー・ダイアログ・
内部ページの全部に適用される。`@-moz-document` で
`chrome://browser/content/`、`about:`、`chrome://mozapps/content/`、
`chrome://global/content/`、`resource://gre/`、`view-source:`、
`chrome://devtools/`（パレットのみ）に限定するので、Webサイト自体の
見た目は一切変えない。拡張機能ページ（`moz-extension:`）は任意の
拡張UIを壊すため意図的に触らない。

色は種色1色から Material 3 式トーナルパレット
（primary/secondary/tertiary/neutral/neutral-variant/error）を生成し、
light/dark 両対応（`light-dark()`、ブラウザの明暗設定に追従）。
既存の Firefox デザイントークン
（`--background-color-canvas`、`--button-background-color-primary`、
`--panel-background-color`、`--toolbar-bgcolor`、
`--in-content-*`、`--newtab-*` 等）を Material ロールへ張り替える
ことで、要素ごとに書き直さなくても設定・アドオン・パネル・
ダイアログ全体が追従する。加えて丸み（ピル型ボタン/urlbar、
16〜28px カード・パネル・メニュー、丸いタブ）と状態色
（hover/selected/focus/disabled）を要素別に上書きする。
グラデーションは使わない（フラット）。強制カラーモード
（forced-colors）ではシート全体を無効化し、アクセシビリティ設定を
上書きしない。動きは `prefers-reduced-motion` を尊重する。

アイコンは `browser/themes/shared/material-icons/` の自作 SVG
42点（24x24、Material 系の幾何形状、既存アイコンセットからの
コピーではない。絵文字代用なし）。ツールバー・タブ・urlbar・
メニューの実在するスロット38件へ差し替え、jar.inc.mn に登録済み
（`chrome://browser/skin/material-icons/*.svg`）。

## 全要素棚卸し（カバー範囲）

ブラウザ外枠:
タブバー/タイトルバー、タブ（選択・hover・ピン留め・音声・閉じる・
グループ・縦タブ）、新規タブ/全タブボタン、ナビゲーションバー、
ツールバーボタン全種（戻る/進む/再読み込み/ホーム/ブックマーク/
履歴/ダウンロード/メニュー/設定/拡張機能/サイドバー等）、
urlbar（フォーカス・開いた状態・候補リスト・選択行・URL色・
アイデンティティ・トラッキング保護・スター・ズーム・検索モード）、
ブックマークツールバー、サイドバー（従来/リバンプ/縦タブ）、
検索バー（findbar）、ステータスパネル、ツールチップ、通知・
インフォバー・許可プロンプト、カスタマイズ画面、分割表示の
スプリッタ、コンテンツ枠。

パネル/メニュー:
アプリメニュー、ダウンロード、ID/トラスト、プロテクション、
統合拡張機能、オーバーフロー、ページアクション、コンテキスト
メニュー、通常メニュー（選択・無効・アクセラレータ）、
サブビューボタン、セパレータ、バッジ、TieShields パネル
（本体・ボタン・トグルスイッチのオン/オフ/つまみ）。

内部ページ（`about:` 全部）:
設定（about:preferences、カテゴリナビ・検索・トグル・各種入力）、
アドオン（about:addons、カード・カテゴリ）、新しいタブ/ホーム
（検索・トップサイト・カード・コンテキストメニュー）、
ウェルカム（about:welcome、CTA・進捗）、プライベートブラウジング、
Firefox View、ログイン、プロテクション、about:config（表）、
about:support / profiles / memory / networking / cache（表・コード）、
リーダーモード、エラー/情報ページ（neterror・証明書・ブロック・
クラッシュ）、about:tiefox / about:tiefox-settings（`--tf-accent`
張り替え）、about:sessionrestore、mozapps/global のダイアログ
（共通ダイアログ・サニタイズ・ページ情報等）、view-source。

フォーム部品: ボタン（通常/プライマリ/破壊的/無効/フォーカス）、
テキスト入力・検索・URL・メール・パスワード・数値、セレクト、
テキストエリア、チェックボックス、ラジオ、レンジ、カラー、
スイッチ、進捗バー、ダイアログ（backdrop 含む）、メッセージ
バー、表（見出し・縞・hover）、リンク（訪問済み含む）、選択色、
スクロールバー色。

DevTools: 自前のテーマエンジンがあるためレイアウトは触らず、
パレット変数（`--theme-*`）だけ供給する。

## 正直な限界

- OS の壁紙そのものは Gecko から移植可能に読めないため、
  ダイナミックカラーは「種色＋色相回転＋ピッカー」で実装した。
  壁紙サンプリングではない。
- 拡張機能ページと Web サイトは意図的に非対象（上記理由）。
- 実機確認は未了。ビルドは回していない（指示どおり）。
  静的検証（構文・CSS生成・カバー範囲テスト
  `test_TieFoxMaterialTheme.js`）まで実施済みで、実ビルドでの
  見た目確認が次のステップ。

## 配線

- `browser/modules/TieFoxMaterialTheme.sys.mjs` — 本体（パレット生成、
  CSS生成、シート登録/解除、pref監視、回転タイマー）。
  `browser/modules/moz.build` 登録、TieFoxInit の
  `material-theme` ステップから起動（既定では何もしない）。
- Phase 4 統合: `THEME_PRESETS.material` はマーカーで、
  設定UIが userChrome.css ではなく本テーマへ振り分ける。
  他プリセット選択時は Material を解除する。
- 既定値: `browser/app/profile/firefox.js`。
- テスト: `browser/modules/test/unit/test_TieFoxMaterialTheme.js`
  （種色・パレット・回転・全表面カバー・アイコン差し替えを assert。
  表面を落とすとテストが落ちる）。
