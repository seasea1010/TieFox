# TieFox 特別枠サンプル拡張

`experiment_apis` で特権API `browser.tiefoxSpecial` を定義する最小サンプル。
親スクリプト（api.js）は chrome 特権で動き、Services 経由で
ブラウザ内部（ウィンドウ/タブ数、任意のpref、再起動）に触れる。

使い方:
1. このフォルダを zip 化して `.xpi` にする（署名不要）。
2. `about:addons` 歯車メニュー「署名なしXPIを恒常導入（TieFox）…」で導入。
3. 詳細画面で「特別枠に入れる…」に同意して再起動。
4. 背景スクリプトのログ（about:debugging → 調査）に getInfo の結果が出る。

仕様と危険性は `tiefox/docs/SPECIAL-EXTENSIONS.md` を参照。
