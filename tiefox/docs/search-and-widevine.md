# TieFox 検索エンジンと Widevine 同意制（Phase 1 担当R、2026-12-27）

## 検索エンジン候補（決定）

ウェルカム（about:welcome）の候補は次の5件。Yahoo / Bing は入れない。

- Google
- DuckDuckGo
- Brave Search
- Onion Search Engine（.onion サイトを探す検索。通常 Web 検索とは別物）
- Mojeek（おすすめ）

おすすめに Mojeek を選んだ理由: Google / Bing の結果を借りず、自前の
クローラーとインデックスで検索する数少ない独立系で、追跡しない方針を
掲げるため。Ecosia は Bing 系インデックス依存、Startpage は Google
結果の代理で、どちらも独立性で劣るためおすすめにしなかった。
Mojeek は日本語の網羅性では弱い場合がある。

## 既定エンジン一覧

- `toolkit/components/search/SearchEngineSelector.sys.mjs` で、検索設定
  （同梱 dump / Remote Settings 更新の両方）を受け取るたびに
  `bing` / `bing-*` / `yahoo` / `yahoo-*` のエンジンを除外し、
  既定・順序の参照からも取り除く。同梱 dump だけ直しても、同意後に
  Remote Settings から再取得されれば復活するため、ここで止める。
- Brave Search / Mojeek / Onion Search Engine を全ロケール向けに
  注入する。アイコンは Remote Settings のアイコン一覧に無いため
  既定アイコン表示になる。
- ユーザーが自分で追加したエンジン（OpenSearch 等）は除外対象外。
  ウェルカム経由の選択は上記5件の許可リストで制限する。

## Torウィンドウの検索

- 初回起動時に1回だけ選択を聞く（DuckDuckGo / Ahmia / Torch /
  Haystak / Onion Search Engine）。キャンセルしたら開かず、次回また聞く。
- 後から `about:tiefox-settings#tor` の「Tor内の検索エンジン」で変更可。
- どれも .onion 経由で検索する。アドレスは各運営者の公開情報で確認。
  Haystak の検索 URL 形式（`/?q=`）は実機未確認。
- 適用はプライベート既定エンジンの保存・差し替え・復元。Torウィンドウ
  開放中に開いた通常のプライベートウィンドウの検索も同じエンジンに
  なる制限がある。追加エンジン（例:「Ahmia (Tor)」）は通常の
  エンジン一覧にも残るが、通常ウィンドウでは .onion がブロックされる。

## Widevine 同意制ダウンロード

- 専用同意 `tiefox.consent.widevine`（既定オフ）。ウェルカムの同意
  ステップと `about:tiefox-settings` の Widevine セクションで切り替える。
  拡張機能更新の同意とは分離した。
- 実コード確認で見つけた穴: `media.gmp-provider.enabled=false` だけでは
  取得を止められない（AddonManager から隠れるだけ）。サイトが EME を
  要求すると `EMEVideo:CDMMissing` → `checkForUpdates` →
  `simpleCheckAndInstall` で同意なしにダウンロードが走る経路があった。
- 対策は三重:
  1. `GMPInstallManager.checkForAddons()` の入口で同意必須
     （同意なしでは更新確認の通信自体もしない）。
  2. 既定で `media.eme.enabled=false`、`media.gmp-provider.enabled=false`、
     `media.gmp-manager.updateEnabled=false`。同意オンで全部オン、
     オフで EME を切り、取得済み CDM は GMPProvider が削除する。
  3. DRM 設定（`media.eme.enabled`）の明示的なオン/オフを同意/撤回として
     記録し、起動時に同意 pref を正として EME/GMP 系 pref を寄せる
     （移行プロファイル等での食い違い対策）。
- 取得経路: Mozilla の GMP 更新サービス（aus5.mozilla.org の
  `media.gmp-manager.url`）で一覧を取得し、Widevine は Chromium
  コンポーネント更新（update.googleapis.com）経由の URL が優先される
  場合がある（`media.gmp-widevinecdm.allow-chromium-update`）。
  同意文にはこの送信先を明記した。
- 未確認: 実機での Netflix 等の再生、CDM 取得・削除の実挙動、
  フォーク配布で Widevine のライセンス/再生品質がどこまで通るか
  （PLAN §7.3(c) の未決事項のまま）。
