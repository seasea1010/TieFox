# 署名なしXPI恒常導入と特別枠拡張（TieFox）

TieFox は Firefox ESR ベースだが、拡張機能まわりの方針は本家と違う。
この文書はその仕様とセキュリティ境界を正直に書くもの。危険性を
隠さないことが前提。

## 1. 署名なしXPIの恒常導入

- 署名なしXPIを**恒常導入**できる。一時導入（about:debugging）と違い、
  再起動後も残る。
- 導線: `about:addons` 右上の歯車メニュー
  「署名なしXPIを恒常導入（TieFox）…」（従来の「ファイルからアドオンを
  インストール」も同じく恒常導入になる）。導入前に警告ダイアログが出る。
- 実装:
  - `toolkit/moz.configure`: `MOZ_REQUIRE_SIGNING` は全マイルストーンで
    無効（ビルドレベルで署名必須にしない）。
  - ブランディング既定値（`browser/branding/tiefox/pref/firefox-branding.js`）:
    `xpinstall.signatures.required=false`、
    `extensions.langpacks.signatures.required=false`、
    `extensions.install.requireBuiltInCerts=false`、
    `extensions.update.requireBuiltInCerts=false`。
  - 署名状態は各拡張の詳細画面（特別枠の行）に表示される。
- 危険性: 署名がないため作者・改変の有無を認証できない。悪意あるXPIは
  通常の拡張権限（閲覧履歴・ページ内容・Cookie等、manifestで宣言した
  範囲）で動く。出所を信頼できるファイルだけを入れること。
  ユーザーが自分で `xpinstall.signatures.required=true` にすれば署名必須に
  戻せる（その場合、導入済み署名なし拡張は無効化される）。

## 2. 特別枠拡張（特権API・全権限）

**必要な人以外は触らないでください。** 特別枠の拡張はブラウザを
好き放題触れる全権限で動作します。

特別枠に入った拡張は**特権拡張（isPrivileged）**として扱われ、次が解禁される。

- `experiment_apis`（実験的API）: 拡張自身が定義するAPIの親プロセス側
  スクリプトが chrome 特権で実行される。ブラウザUI・設定（pref）・
  ファイル・ウィンドウ/タブ管理・エンジン内部（Services / ChromeUtils /
  XPCOM）まで触れる。つまり「ブラウザ本体と同等の権限で動くコード」であり、
  任意のネイティブプログラムを実行させるのと同じ危険さ。サンドボックスは無い。
- 特権権限セット（privileged permissions: `mozillaAddons`、`telemetry`、
  `activityLog`、`networkStatus`、`geckoProfiler` 等。manifestで宣言したもの）。
  `mozillaAddons` 宣言時はスキーム制限も外れる。
- その他 isPrivileged に紐付く緩和: `hidden`、`l10n_resources`、
  ホスト権限の自動付与保持、プライベートブラウジング自動許可、
  隔離ドメイン（quarantined domains）免除。

なお全権限は「上限が全開」という意味で、WebExtension権限は通常どおり
manifest宣言が前提。chrome特権が要る処理は `experiment_apis` の
親スクリプトに書く（サンプル参照）。

### 入る条件は3つ全部（宣言＋同意＋OS認証）

どれか1つでも欠けると特権は付かない。

1. **XPI内での自己宣言**: manifest に次を書いた拡張だけが候補になる。
   宣言が無い拡張は、ユーザーが同意しようとしても特別枠に入れられない。
   逆に宣言だけでは何も付かない（候補になるだけ）。

   ```json
   "browser_specific_settings": {
     "gecko": { "id": "your-id@example.com" },
     "tiefox": {
       "special_extension": true,
       "special_extension_purpose": "なぜ全権限が必要か（同意画面に表示され、同意に紐付く）"
     }
   }
   ```

   `special_extension` は厳密に真偽値 `true` のみ有効（文字列や数値は不可）。
   宣言と生manifestの名前・作者は導入時に取り込まれ、アドオンDBと
   `addonStartup.json` に保存され、起動時に実manifestと再照合される。
   宣言を消したパッケージに差し替えると特権は付かない。
   この仕組みより前に導入した拡張は宣言を取り込んでいないため、
   再導入（または更新）するまで候補にならない。
2. **ユーザーの明示同意**: `about:addons` → 拡張の詳細画面 →
   「特別枠に入れる…」。ダイアログに名前・作者・ID・バージョン・署名状態・
   宣言目的と危険性（「必要な人以外は触らないでください」を含む）が出る。
3. **PCのパスワード（OS認証）**: 同意の直後にOS認証を求める。
   実装は Gecko の `nsIOSReauthenticator`（`OSKeyStore.ensureLoggedIn()` 経由）で、
   Windows は Windows Hello / アカウントパスワード、macOS は Touch ID /
   アカウントパスワードのOS標準プロンプトが出る。次の場合は**付与を拒否**し、
   代替手段（再起動だけ、同意だけ等）では入らない。
   - プロンプトをキャンセル／認証失敗
   - OSアカウントにパスワード／PINが未設定（プロンプトが素通りになるため。
     先にOSのパスワードを設定すること）
   - OS認証が使えないプラットフォーム（Linux は Gecko に再認証の仕組みが
     無いため現状は特別枠に入れない）

   導入（インストール）自体は通常権限のままで、特別枠の有効化は上記
   同意＋OS認証の時点。更新・再導入で identity が変われば再同意＋OS認証が要る。
   取り消しは安全側の操作なのでOS認証なしでできる。

### 同意と識別の仕組み

- 既定では何も特別枠に入っていない。マスタースイッチ
  `tiefox.specialExtensions.enabled` は既定 `false`。
- 記録先は pref `tiefox.specialExtensions.registry`（JSON、version 2）。
  実装は `toolkit/mozapps/extensions/internal/TieFoxSpecialExtensions.sys.mjs`。
  宣言＋OS認証が必須になる前の旧形式の同意記録は無効で、再同意＋OS認証が要る。
- **識別（誰の拡張か）**: 同意時の宣言有無・宣言目的・生manifestの名前・作者・
  バージョン・署名状態を全部記録し、判定では全部が揃って一致した場合だけ
  特権を付ける。欠けたフィールドを「チェック省略」にはしない
  （作者不明は空文字として厳密比較）。表示名やリポジトリ由来の作者名では
  判定しない。詳細画面に「誰の・どのバージョンに・いつ同意＋OS認証したか」を表示する。
- `about:addons` 上部には、特別枠の同意が有効な間、対象拡張名と
  「必要な人以外は触らないでください」を含む警告バーが、他の警告とは独立に
  常時表示される。導入ダイアログと同意ダイアログにも同じ警告が出る。
- **更新時は再同意＋OS認証**: 名前・作者・バージョン・署名状態・宣言目的の
  どれかが同意時と変わると、特権は自動で外れる（fail closed）。
  更新後に詳細画面で再同意しOS認証を通すまで特権APIは使えない。
- `@mozilla.org` / `@mozilla.com` のIDは特別枠に入れられない
  （Mozilla組み込み拡張へのなりすまし防止）。
- **キルスイッチ**: `tiefox.specialExtensions.enabled=false` で全特別枠の
  特権が次回起動から外れる（同意記録は残る）。個別の取り消しは詳細画面から。
- 付与・取り消しは再起動後に反映される（UIが再起動を提案する）。
  動いている特権コードを即座に止める仕組みは無い。

### 境界の限界（正直に）

- 署名なし拡張は認証できない。同意済み拡張と**同じID・名前・作者・
  バージョン・署名状態・宣言を名乗る別物のXPI**を、同じIDで上書き導入すれば
  区別できない。識別バインドとOS認証は「うっかり／無言の identity 変化」と
  「その場に居ない人の同意」を止めるもので、意図的ななりすましへの防御ではない。
  パッケージ内容そのものの同一性（ハッシュ等）や更新経路の制限は別途扱う。
- 特別枠拡張のコードは特権で動くため、同意記録（pref）自体を書き換える
  ことも技術的には可能。特別枠は「信頼したコードに全権を渡す」機能であり、
  信頼できないコードを閉じ込める仕組みではない。
- OS認証は「付与の瞬間にPCの持ち主が居た」ことの確認であり、付与後の
  コードの安全性を保証しない。OSアカウントを共有している環境では
  その全員が付与できてしまう。
- `extensions.experiments.enabled` は既定 `false` にしてある。これを
  `true` に戻すと、特別枠でない全拡張にも experiment_apis が開く
  （本家ESRの既定動作）。開発目的以外で戻さないこと。
  なおこの既定変更により、about:debugging の一時導入拡張も既定では
  特権を持たない（開発時は上記prefを一時的にtrueにする）。
  また署名なしテーマの `theme_experiment` も既定では使えない
  （特別枠は拡張typeのみ対象）。

### 特別枠拡張の作り方

通常のWebExtensionに上記の宣言と `experiment_apis` を足す。最小サンプルは
`tiefox/examples/special-extension/`（manifest / schema / 親スクリプト /
背景スクリプト）。XPI化して恒常導入し、詳細画面で特別枠に同意＋OS認証すると
`browser.tiefoxSpecial.*` が使えるようになる。

## 3. 組み込み拡張と独自アプリID

TieFox は独自のアプリIDを持つ。組み込み拡張（New Tab、About Welcome、
フォーム自動入力等）はアプリ同梱物であり TieFox 本体の一部なので、
署名・互換判定で無効化されないよう、`XPIDatabase.isUsableAddon` で
組み込み2ロケーション（app-builtin / app-builtin-addons）のアドオンは
（壊れたmanifestを除き）常に使用可能として扱う。Normandy用の
app-system-profile 等の system ロケーションは緩和対象外で、本家の
署名・ブロックリスト判定を維持する。また Firefox のアプリID
`{ec8030f7-c20a-464f-9b0e-13a3a9e97384}` を宣言するアドオン
（プロファイル移行・旧 targetApplications）は TieFox 向けとして
互換判定する。

注意: 調査時点の実コードでは、WebExtension の targetApplications は
常に `toolkit@mozilla.org` で、組み込み拡張は署名不要・特権扱いが
既定のため、アプリID変更が直接組み込み拡張を無効化する経路は
確認できていない（New Tab真っ暗の真因は未確定）。上記緩和は
「独自IDでも組み込み拡張が有効になる」ことを保証側に倒すためのもので、
真因の確定には実機コンソールのエラー実読が要る。
