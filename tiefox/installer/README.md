# TieFox インストーラー

配布はインストーラーのみ（ポータブル版なし）。2系統ある。

## 1. Fluentインストーラー（本命）

`TieFoxSetup/` は WinUI 3（本物のFluent UI: Mica、ToggleSwitch、InfoBar、
AccentButton等）製のセットアップ。成果物名は `TieFox-Setup-<version>.exe`
（単一ファイル、自己完結、Windows App SDK同梱）。

- ペイロード: ビルド時に `payload.zip`（中身に `tiefox.exe` または
  `firefox.exe` を含むzip）を埋め込む。zip内のexeのあるフォルダを
  インストール先へ展開する。
- 既定のインストール先: `%LOCALAPPDATA%\Programs\TieFox`（管理者権限不要）。
  参照ボタンで変更可。
- デスクトップ／スタートメニューのショートカット、インストール後の起動は
  トグルで選択。アンインストール情報（HKCU）を登録し、セットアップ自身を
  インストール先へコピーして `--uninstall` で削除できる。
- 既定ブラウザ化はWindowsの仕様上インストーラーから直接設定できないため、
  「既定のブラウザ設定を開く」ボタンで `ms-settings:defaultapps` を開く。
- ペイロードが無いビルドは警告を出し、インストールできない（無言で
  成功したふりをしない）。

ビルド: GitHub Actions「Build Installer (Fluent)」
（`.github/workflows/build-installer.yml`）を手動実行し、`version` と
`payload_url`（TieFox本体zipのURL）を渡す。`payload_url` 空の場合は
ビルド検証用のダミーペイロード入りになり、成果物名は
`TieFox-Setup-DUMMY-<version>.exe`、インストーラー自身もインストールを拒否し、
`--selftest` は終了コード2を返す（配布禁止）。`payload_url` 指定時は
`payload_sha256` 必須で、ハッシュ不一致ならビルドが落ちる。
本体zipはWindowsビルド成果物 `TieFox-<version>-win64.zip` を使う。
`TieFox-Setup-<version>.exe --selftest` でバージョンとペイロード有無を表示する。

## 2. NSISインストーラー（mach package産、日本語）

`mach package` が作る従来インストーラー。日本語化の仕組み:

- 本体UIロケールは `ja`（mozconfigの `--enable-ui-locale=ja`、
  l10nは mozilla-l10n/firefox-l10n の `ja`）。
- NSISの文言（`browser/installer/{custom,mui,nsisstrings,override}.properties`）は
  l10n側 `ja/browser/installer/` の日本語訳がそのまま使われる。
- ブランディング文字列は `browser/branding/tiefox/locales/ja/`
  （brand.ftl / brand.properties）を正本とし、ワークフローは
  `cp -rn` で不足分だけen-USから補う（jaを上書きしない）。
- `browser/branding/tiefox/branding.nsi` のURLは tiefox.pages.dev を指す。

Fluent版が配布の本命で、NSIS版はビルド成果物の確認・予備として残す。

安全性: ペイロードは埋め込みのみ（隣のpayload.zipは読まない）。
インストールはステージングへ展開してから入れ替え（失敗時は旧版へロールバック）、
起動中は拒否。既存ファイルのあるフォルダ・ルート・システムフォルダは拒否。
アンインストールはレジストリ記録のフォルダ内マニフェスト記載ファイルだけを削除し、
未知のファイルやセットアップ自身は残して明示する（rmdir一括削除はしない）。
既定ブラウザ候補としてHKCUにCapabilities/ProgIDを登録する。
