# TieFox 更新経路と署名の方針

作成: 2026-12-27（バグチェック第2弾 S1/S2 対応）。更新: Phase 5（署名付きマニフェスト更新チェック＋リリースワークフロー）

## 現在の状態（正直に）

- **MARアップデーターは無い。** mozconfig は `--disable-updater` で、
  updater も Maintenance Service も入らない。MAR署名鍵も持っていない。
  `app.update.url` は空、`app.update.auto` / `app.update.enabled` /
  `app.update.service.enabled` も既定オフのまま。
  システムアドオン更新URL（`extensions.systemAddon.update.url`）も空。
- **更新チェックはある（Phase 5）。** `TieFoxUpdateCheck`
  （`browser/modules/TieFoxUpdateCheck.sys.mjs`）が
  `https://tiefox.pages.dev/update-manifest.json` と detached 署名
  `update-manifest.json.sig` を取得し、下記のピン留めしたTieFox
  コード署名鍵で RSASSA-PKCS1-v1_5 + SHA-256 署名を検証できた
  場合だけ、新しいバージョンがあることを知らせる。ダウンロードや
  インストールを自動では行わない。署名検証に失敗したマニフェストは
  「更新なし」ではなくエラーとして扱う。
  - バックグラウンド確認は、ウェルカム完了かつ更新への同意
    （`tiefox.consent.updates`）がある場合だけ、遅延起動の60秒後
    以降に最大で1日1回。同意前・同意なしでは通信しない。
  - Aboutダイアログの「更新を確認」は明示的なユーザー操作として
    いつでも実行でき、結果（最新／新版あり／未公開／失敗）を
    その場に表示する。
  - マニフェスト未公開（404）の間は「公開されている更新はまだ
    ありません」と表示する。最初の公開リリースでマニフェストを
    tiefox.pages.dev へ配置するまでは、この状態が正しい。
- **更新方法はインストーラーの再実行**（上書きインストール）。
  案内先は https://tiefox.pages.dev/download/ と、署名済み
  マニフェスト内のインストーラーURL（GitHub Releases）。
  ESRのセキュリティ更新も同梱拡張の更新も、再インストールするまで
  届かない。拡張機能個別の更新確認は同意ゲートの「拡張機能の
  更新確認」をオンにした場合のみ動く。
- **リリース手順は soft → hard の二段階**（`.github/workflows/release.yml`、
  詳細は `tiefox/release/README.md`）。成功した Build Windows の
  成果物を再検証してドラフトリリース＋署名済みマニフェストを作り
  （soft）、確認後に公開し（hard）、最後にマニフェストを
  tiefox.pages.dev へ配置して初めてブラウザに更新が届く。
  署名なし更新（`--enable-unverified-updates`）は改ざん耐性を
  捨てるため採用しない。MAR方式へ移る場合は自前MAR署名鍵の生成と
  鍵管理（保管・失効・ローテーション）の設計が別途必要。

## 署名

- Windows成果物（本体 `tiefox.exe` 等の `dist/bin/*.exe`、NSIS
  インストーラー、Fluentインストーラー）は、TieFox専用の
  **自己署名証明書**で署名する（2026-12-27 導入、Phase 1-U）。
  既存の別用途の証明書は使わない。
  - 名義（Subject / Issuer、自己署名なので同一）:
    `CN=seasea1010, O=TieFox, OU=TieFox Code Signing, C=JP`
  - RSA 4096bit / SHA-256、コード署名専用（EKU codeSigning）、
    有効期間 2026-12-27 〜 2036-12-24（10年）。
  - SHA-256フィンガープリント:
    `F8:72:61:12:53:64:60:A5:26:17:E3:4B:B4:AD:59:E7:48:4F:8F:CF:1F:28:51:DC:FC:FB:65:31:14:27:90:BF`
  - 公開鍵側の証明書は `tiefox/docs/tiefox-signing-cert.cer` に
    置いてある。入手したexeの署名者とこの証明書が一致するか
    確認できる。信頼済みルートに手で入れれば、そのPCでは
    発行元が検証済みとして扱われる。
  - 秘密鍵入りPFXとそのパスワードは GitHub Actions の Secrets
    （`TIEFOX_SIGNING_CERT_PFX_BASE64` /
    `TIEFOX_SIGNING_CERT_PASSWORD`）にだけ置く。リポジトリにも
    ローカルにも控えは残していない。Secretsを失ったら新しい
    証明書を作り直す（フィンガープリントが変わるので本書と
    `.cer` も同時に更新する）。
  - 署名は `tiefox/tools/sign-windows.ps1` が行い、
    `build-windows.yml`（本体exeはパッケージ前、インストーラーは
    パッケージ後）と `build-installer.yml`（Fluentインストーラー、
    DUMMYビルドは署名しない）から呼ばれる。RFC 3161
    タイムスタンプ付き（証明書の期限が切れても署名は有効）。
    Secretsが無い環境（フォーク等）では警告を出して未署名のまま
    ビルドが通るが、公式ワークフローは `TIEFOX_REQUIRE_SIGNING=1`
    のため未署名では落ちる。
  - 本体exe・DLL（サブフォルダ含む再帰）・インストーラーを署名する。
    ただしMicrosoft等、他者が署名済みのDLL（dxcompiler.dll等）は
    自己署名で上書きせず、元の署名を保ったまま検証だけする。
  - 署名証明書は拇印（SHA-1）とSHA-256フィンガープリントで
    ピン留め検証する。CNが同じだけの別証明書では署名できない。
    タイムスタンプは必須で、付かない場合はビルドを落とす
    （無言でタイムスタンプ無し署名を出さない）。署名後は
    署名者・タイムスタンプ・状態を再検証し、最終Artifactに対しても
    `-VerifyOnly` で事後検証する。
- **自己署名なのでSmartScreen警告は消えない。** 発行元名が
  `seasea1010` と表示されるようになるだけで、警告を消すには
  商用コード署名証明書（OV/EV）とレピュテーション蓄積が要る。
  これは前提として受け入れる。
- macOSのdmgは未署名・未公証でGatekeeper警告が出る。公証・
  Hardened Runtime・entitlementsは未設計（パスキー/Touch IDは
  Apple承認済みエンタイトルメントが必要で、本家のものを
  流用できない）。
- `browser/branding/tiefox/branding.nsi` の
  `CertNameDownload` / `CertIssuerDownload` はどちらも
  `seasea1010`（上記証明書のCN）。Mozillaの証明書を名乗らない。
- 成果物と一緒にSHA-256チェックサムを出す（各ビルド
  ワークフローの `SHA256SUMS.txt`、署名後に計算）。入手した
  ファイルのハッシュが公式のものと一致するか確認できる。
- 将来、商用証明書やApple Developer Programに加入したら、
  本書と `branding.nsi` を同時に更新する。
