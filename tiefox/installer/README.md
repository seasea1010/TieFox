# TieFox インストーラー

配布はインストーラーのみ（ポータブル版なし）。2系統ある。

## 1. Fluentインストーラー（本命）

`TieFoxSetup/` は WinUI 3（本物のFluent UI: Mica、ToggleSwitch、InfoBar、
AccentButton等）製のセットアップ。成果物名は `TieFox-Setup-<version>.exe`
（単一ファイル、自己完結、Windows App SDK同梱）。

- ペイロード: ビルド時に `payload.zip`（中身に `tiefox.exe` または
  `firefox.exe` を含むzip）を、publish後の単体exeへオーバーレイとして
  末尾に付ける（`append-payload.ps1`）。アセンブリ埋め込みにすると、
  WinUI単体ファイル必須の `IncludeAllContentForSelfExtract` により
  初回起動時にブラウザ本体サイズのzipまで `%TEMP%` へ展開されて
  ウィンドウ表示が遅くなるため。オーバーレイは展開対象外で、
  インストール実行時にだけ読まれる。zip内のexeのあるフォルダを
  インストール先へ展開する。起動高速化としてReadyToRunも有効
  （単体ファイル圧縮は起動時に展開コストが増えるため意図的に無効）。
- 既存インストール検出: レジストリ（InstallLocation／DisplayVersion、
  無ければインストール済みexeのファイルバージョン）とセットアップの
  バージョンを比べ、新規／更新（現在版→新版表示・更新ボタン・完了も
  更新文言）／同版（再インストール・修復）／ダウングレード（警告付き）／
  バージョン不明（修復）に分岐する。既存インストールがある場合は
  インストール先を固定し、別フォルダへの二重インストールを防ぐ。
- 既定のインストール先: `%LOCALAPPDATA%\Programs\TieFox`（管理者権限不要）。
  参照ボタンで変更可。
- デスクトップ／スタートメニューのショートカット、インストール後の起動は
  トグルで選択。アンインストール情報（HKCU）を登録し、セットアップ自身を
  インストール先へコピーして `--uninstall` で削除できる。
- 既定ブラウザ登録は本体が期待する形（`FirefoxURL/HTML/PDF-<install hash>`
  ProgID、.pdf・mailto含むCapabilities、StartMenuInternet、
  RegisteredApplications、TaskBarIDs）をHKCUへ登録する。NSIS版と
  同じ形なので、本体内の「既定にする」も設定画面の候補も一本化される。
  旧Fluent登録と、exeが消えた古い登録は掃除する。直接既定化は
  Windowsの仕様上できないため、「既定のブラウザ設定を開く」ボタンで
  `ms-settings:defaultapps` を開く。
- ペイロードが無いビルドは警告を出し、インストールできない（無言で
  成功したふりをしない）。

ビルド: 通常はGitHub Actions「Build Windows」
（`.github/workflows/build-windows.yml`）が、本体ビルドと同じrunの中で
そのrunの `TieFox-<version>-win64.zip` をペイロードとしてオーバーレイで付け、
`TieFox-Setup-<version>.exe` としてArtifactへ出す（署名・SHA256SUMS・
`--selftest` ゲート込み）。単体確認用に「Build Installer (Fluent)」
（`.github/workflows/build-installer.yml`）もあり、手動実行で `version` と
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

Fluent版が配布の本命で、成果物名 `TieFox-Setup-<version>.exe` はFluent版。
NSIS版は `TieFox-Setup-NSIS-<version>.exe` と明示して、ビルド成果物の
確認・予備としてだけ残す（正規のセットアップとして渡さない）。

アンインストールは失敗したら成功表示にせず、登録・マニフェスト・
再試行ボタンを残す。ジャンクション経由の削除は拒否し、プロファイル
削除はチェックした場合だけ。セットアップ自身はcmd.exeを使わず
一時コピー経由で終了後に削除する。QuietUninstallString対応。

安全性: ペイロードは埋め込みのみ（隣のpayload.zipは読まない）。
インストールはステージングへ展開してから入れ替え（失敗時は旧版へロールバック）、
起動中は拒否。既存ファイルのあるフォルダ・ルート・システムフォルダは拒否。
アンインストールはレジストリ記録のフォルダ内マニフェスト記載ファイルだけを削除し、
未知のファイルやセットアップ自身は残して明示する（rmdir一括削除はしない）。
既定ブラウザ候補としてHKCUにCapabilities/ProgIDを登録する。
