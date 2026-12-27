# TieFox 特別枠サンプル拡張

`experiment_apis` で特権API `browser.tiefoxSpecial` を定義する最小サンプル。
親スクリプト（api.js）は chrome 特権で動き、Services 経由で
ブラウザ内部（ウィンドウ/タブ数、任意のpref、再起動）に触れる。

**必要な人以外は触らないでください。** 特別枠の拡張はブラウザを
好き放題触れる全権限（UI・設定・ファイル・エンジン内部）で動作します。

特別枠に入るには、次の3つ全部が必要です。どれか1つでも欠けると
特権は付きません。

1. **manifest宣言**（このサンプルは宣言済み）:
   ```json
   "browser_specific_settings": {
     "gecko": { "id": "special-sample@tiefox.example" },
     "tiefox": {
       "special_extension": true,
       "special_extension_purpose": "なぜ全権限が必要か（同意画面に出ます）"
     }
   }
   ```
   宣言が無い拡張は、ユーザーが同意しようとしても特別枠に入れられません。
   宣言だけでも特権は付きません（候補になるだけです）。
2. **ユーザーの明示同意**: `about:addons` → 詳細画面 →「特別枠に入れる…」。
3. **PCのパスワード（OS認証）**: 同意の直後に Windows Hello /
   アカウントパスワード（macOS は Touch ID / パスワード）を求めます。
   認証できない・キャンセル・OSパスワード未設定の場合は入りません。

使い方:
1. このフォルダを zip 化して `.xpi` にする（署名不要）。
2. `about:addons` 歯車メニュー「署名なしXPIを恒常導入（TieFox）…」で導入。
   導入だけでは通常の拡張権限でしか動きません。
3. 詳細画面で「特別枠に入れる…」に同意し、OS認証を通して再起動。
4. 背景スクリプトのログ（about:debugging → 調査）に getInfo の結果が出る。

名前・作者・バージョン・署名状態・宣言目的のどれかが変わると特権は
自動で外れ、再同意＋OS認証が必要になります。

仕様と危険性は `tiefox/docs/SPECIAL-EXTENSIONS.md` を参照。
