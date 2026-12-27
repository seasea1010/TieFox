# TieFox 更新経路と署名の方針

作成: 2026-12-27（バグチェック第2弾 S1/S2 対応）

## 現在の状態（正直に）

- **ブラウザ内アップデーターは無い。** mozconfig は
  `--disable-updater` で、updater も Maintenance Service も入らない。
  MAR署名鍵も持っていない。
- そのため `app.update.url` は空にしてある。存在しない
  `update.xml` を指したり、プレースホルダ無しの静的URLで
  バージョン出し分けのふりをしたりしない。
  `app.update.auto` / `app.update.enabled` /
  `app.update.service.enabled` も既定オフ。
- システムアドオン更新URL（`extensions.systemAddon.update.url`）も
  空。更新サーバーが無い間は、404を叩かせない。
- **更新方法はインストーラーの再実行**（上書きインストール）。
  案内先は https://tiefox.pages.dev/download/ 。
  ESRのセキュリティ更新も同梱拡張の更新も、再インストールするまで
  届かない。拡張機能個別の更新確認は同意ゲートの「拡張機能の
  更新確認」をオンにした場合のみ動く。

## 将来の更新経路（設計決定が必要）

次のどちらかを決めるまで、ブラウザ内更新は有効化しない。

1. 自前MAR署名鍵を生成し、公開鍵を埋め込んで署名付きMARを配る。
   鍵管理（保管・失効・ローテーション）の運用が要る。
2. インストーラー再実行型のまま、バージョンチェックだけを
   実装する（新版があればダウンロードページへ案内する）。
   署名なし更新（`--enable-unverified-updates`）は改ざん耐性を
   捨てるため採用しない。

## 署名

- 現在のWindows成果物（NSIS / Fluent / 本体exe）は**未署名**。
  SmartScreen警告が出る。macOSのdmgも未署名・未公証で
  Gatekeeper警告が出る。公証・Hardened Runtime・entitlementsは
  未設計（パスキー/Touch IDはApple承認済みエンタイトルメントが
  必要で、本家のものを流用できない）。
- `browser/branding/tiefox/branding.nsi` の
  `CertNameDownload` / `CertIssuerDownload` は Mozilla の証明書を
  名乗らない。TieFox自身の証明書（名義 seasea1010）を用意するまで、
  スタブインストーラーの証明書検証は fail-closed で失敗するのが
  正しい。Mozilla詐称表示の地雷を残さない。
- 未署名の間は、成果物と一緒にSHA-256チェックサムを出す
  （各ビルドワークフローの `SHA256SUMS.txt`）。入手したファイルの
  ハッシュが公式のものと一致するか確認できる。
- 将来署名する場合は、Windowsコード署名証明書とApple Developer
  Program加入が前提。証明書名義が決まったら branding.nsi と
  本書を同時に更新する。
