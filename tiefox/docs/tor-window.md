# TieFox Torウィンドウ設計（Phase 1 土台）

作成: 2026-12-27（Phase 1 担当J）。状態: **土台のみ。まだ使える機能ではない。**
Torバイナリは同梱も取得もしていない。メニュー／ショートカットへの配線も未了。
この文書と `browser/modules/TieFoxTor.sys.mjs` が Phase 1 の成果物。

## 1. Brave の Tor ウィンドウ仕様（調査結果）

- 「New Private Window with Tor」（Alt+Shift+N）で開く、デスクトップ専用。
  同梱 Tor クライアントをバックグラウンド起動し、そのウィンドウの通信だけを
  3ホップの Tor 回路へ流す。接続中は紫の Tor インジケーターが出る。
- `.onion` アドレスが開ける。Onion-Location による自動リダイレクト設定、
  Tor ウィンドウ自体の有効／無効トグル、ブリッジ（obfs4 / Snowflake / meek）
  設定がある。
- プライベートウィンドウなので履歴は残らず、閉じると Cookie は消える。
  ただしブックマーク・全体設定の変更は通常ウィンドウと共有され、
  ダウンロードしたファイルは閉じても残る。
- Tor ウィンドウでは WebRTC・位置情報が既定オフ、HTTPS へ常時アップグレード。
- **Brave 自身が明言**: Tor ウィンドウは「Tor をプロキシに使う通常の
  プライベートウィンドウ」であり、Tor Browser のプライバシー保護の大半は
  実装していない。身の安全が匿名性にかかるなら Tor Browser を使うこと。
  拡張機能の通信は Tor を通らない。farbling は「全員を同じに見せる」方式
  ではなくランダム化なので、Tor Browser 利用者集団に紛れ込めない。
- 過去に `.onion` の DNS 照会が通常リゾルバへ漏れるバグ（2021、修正済み）等、
  漏れ系バグの実績がある。通常ブラウザに Tor を後付けすると漏れ経路が増える。

出典: Brave 公式ヘルプ／プライバシー文書（要旨は上記）、
https://onionbox.es/tools/tor-mode-in-other-browsers/ 、
https://theonionguide.com/brave-vs-tor-browser.html （二次資料、2026-12-27確認）。
Brave コードはコピーせず、挙動仕様だけを Gecko 向けに再実装する（MPL範囲・出典明記）。

## 2. Firefox/Gecko 側で再利用できる部品（実物確認）

| 部品 | 状態 | 使い方 |
|---|---|---|
| `nsIProtocolProxyService.registerChannelFilter`（`nsIProtocolProxyChannelFilter.applyFilter(service, channel, proxy, callback)`） | 実在確認（拡張機能の ProxyChannelFilter が同経路を使用） | チャンネル単位でプロキシを差し替える。`channel.loadInfo.originAttributes` でコンテナ／プライベート判定ができるので、**全体の `network.proxy.*` を書き換えずに Tor ウィンドウだけ SOCKS へ**流せる |
| `newProxyInfo("socks5", host, port, ..., TRANSPARENT_PROXY_RESOLVES_HOST, ...)` | 実在確認 | SOCKS5＋リモートDNS（DNSも Tor 側で解決）。`network.proxy.socks_remote_dns` 相当をチャンネル単位で指定 |
| Contextual Identities（コンテナ、`privacy.userContext.enabled`） | 本体実装済み | Tor 専用コンテナで Cookie／ストレージを通常閲覧と分離 |
| プライベートウィンドウ | 本体実装済み | 履歴・セッションを残さない土台 |
| RFP（`privacy.resistFingerprinting`、Tor由来）／FPP（`privacy.fingerprintingProtection`） | 本体実装済み（全体 pref） | 指紋対策の土台。ただし**全体に効く pref なので Tor ウィンドウだけに絞るには本体改造が要る**（Phase 2〜3） |
| `privacy.firstparty.isolate` | 本体実装済み（全体 pref） | 同上。全体有効化はサイト破壊と相談 |
| `network.dns.blockDotOnion` | 本体実装済み、既定で .onion をブロック | 通常ウィンドウでの .onion DNS 漏れ防止として**全体では有効のまま**。Tor コンテナだけ例外にする経路は Phase 2 で要調査（安易に全体オフにしない＝Brave 2021年バグの再演防止） |
| `media.peerconnection.ice.proxy_only_when_behind_proxy` 等 WebRTC 系 pref | 本体実装済み（全体 pref） | Tor ウィンドウだけ WebRTC 無効化は Phase 2（per-window 制御） |
| Tor バイナリ同梱／取得・制御ポート（回路表示、新規回路） | **無し** | 自前実装。取得は明示同意制（§4） |

## 3. Phase 割り当て

- **Phase 1（今回）**: 本設計書、`TieFoxTor.sys.mjs` 土台
  （同意ゲート判定、Tor専用コンテナ確保、チャンネルフィルタによる
  SOCKS5＋リモートDNS 振り分け＝fail-closed、Torウィンドウ開閉コマンドの
  関数、状態取得）。既定オフ、Tor バイナリ取得コードなし、UI 配線なし。
- **Phase 2**: Tor バイナリの同意制取得（§4）＋起動／終了管理、メニュー・
  ショートカット（Alt+Shift+N 相当）・インジケーター配線、プライベート
  ウィンドウ内タブへの Tor コンテナ適用の実機検証（適用できない場合は
  ウィンドウを開かず失敗表示＝fail-closed を維持）、.onion の
  コンテナ限定許可、WebRTC／位置情報の Tor ウィンドウ限定無効化、
  Onion-Location 対応、設定UI（有効化トグル、ブリッジ入力の土台）。
- **Phase 3**: 制御ポート接続（回路表示、新規回路＝NEWNYM 相当、接続状態）、
  ブリッジ実働（obfs4 / Snowflake 等の pluggable transport 同梱判断）、
  RFP/FPP の Tor ウィンドウ限定適用、セキュリティレベル（JS無効等）検討。
- **Phase G（最終ゲート）**: 漏れ検査を強めに実施（DNS、WebRTC、.onion、
  拡張機能通信、ダウンロード、外部アプリ起動、通常ウィンドウとの分離）。

## 4. 同意ゲートとの整合（Tor バイナリ取得）

- 既定では Tor 機能は無効（`tiefox.tor.enabled=false`）、同意なし
  （`tiefox.tor.consent=false`）。ウェルカム／設定で明示同意するまで
  **Tor バイナリのダウンロードも Tor ネットワークへの接続もしない**。
  同意画面では「Tor を使うこと自体が ISP 等から見える場合がある」ことと
  §5 の留保を提示する（文言は Phase 2 の UI 実装時）。
- 取得経路は Phase 2 で決める: Tor Project 公式配布物（署名／ハッシュ検証
  必須）か、インストーラー同梱か。検証できないバイナリは実行しない。
  更新も同意制（自動更新の既定は全体方針に従う）。
- ユーザーが既に持っている Tor（127.0.0.1:9050 等）を指す手動設定も
  Phase 2 の設定UIで選べるようにする（既定ポートは pref 化済み）。

## 5. セキュリティ留保（正直に）

- **Tor Browser 同等の匿名性は保証できない。** TieFox の Tor ウィンドウは
  Brave と同じく「Tor をプロキシに使うプライベートウィンドウ」であり、
  Tor Browser の均一化（letterboxing、フォント・UA・タイムゾーン統一等）を
  持たない。指紋で個人を特定・リンクされる可能性が残る。
  身の安全が匿名性にかかる用途では Tor Browser を使うこと。
- IP 漏れ経路として想定・対策対象にするもの:
  - DNS 漏れ（SOCKS リモートDNS必須。`.onion` は全体ブロック維持＋
    コンテナ限定例外を Phase 2 で検証するまで開けない）
  - WebRTC（ICE が実IPを出す。Tor ウィンドウ限定無効化は Phase 2。
    それまで Tor ウィンドウ自体を UI に出さない）
  - 拡張機能の通信（Brave 同様、Tor を通らない可能性がある。
    Tieblock 等の同梱拡張も含め Phase G で実測し、必要なら
    Tor コンテナでは拡張を無効化する）
  - ダウンロードしたファイルの外部アプリ起動、外部プロトコルハンドラ
  - 通常ウィンドウとの共有物（ブックマーク、設定、ダウンロードファイル）
  - Tor が起動していない／落ちた場合に直接接続へ落ちる fail-open
    （今回のフィルタは SOCKS 宛て固定で、Tor 不在時は接続失敗になる
    fail-closed 設計。直接接続へのフォールバックは実装しない）
- Tor を使う事実自体はネットワーク観測者から隠れない（ブリッジは Phase 3）。
- 速度は Tor の性質上遅くなる。通常閲覧の速度には影響させない
  （フィルタは Tor コンテナのチャンネル以外を素通しする）。

## 6. Phase 1 実装メモ（TieFoxTor.sys.mjs）

- `getState()`: enabled / consent / socksHost / socksPort / containerId /
  filterRegistered を返す（設定UI土台が読む想定）。
- `ensureContainer()`: Tor 専用コンテナ（名前 "TieFox Tor"）を確保し
  userContextId を pref `tiefox.tor.containerId` に保存。
- `registerProxyFilter()`: チャンネルフィルタを1回だけ登録。
  Tor コンテナのチャンネルだけ SOCKS5＋TRANSPARENT_PROXY_RESOLVES_HOST。
  それ以外は既定プロキシをそのまま返す。
- `openTorWindow(win)`: 同意・有効化が無ければ `{ ok:false, reason }` を
  返して何も開かない。有効ならプライベートウィンドウを開き、Tor コンテナ
  タブの適用を試み、適用を確認できない場合はそのタブを閉じて失敗を返す
  （保護なしで開かせない）。**実機未検証**（ビルド未実行）。
- `closeTorWindows(win)`: Tor ウィンドウとして印を付けたウィンドウを閉じる。
- メニュー等の UI 配線、Tor プロセス管理、回路表示は Phase 2〜3。

## 7. バグチェック第2弾（S7）対応メモ（2026-12-27）

- SOCKS宛先はループバック（127.0.0.1 / ::1 / localhost）と妥当な
  ポートだけを受け付ける。pref書き換えで任意のSOCKS先へ流すことは
  できない（不正値は既定へ戻す）。
- プロキシフィルタは二重エラーでも fail-open しない。Torチャンネルと
  確定した後は、エラー時にデッドエンドSOCKSを返し、それも作れなければ
  例外でチャンネルを失敗させる。直接接続へは落ちない。
- WebRTC: Torウィンドウが開いている間は
  `media.peerconnection.ice.proxy_only` と `...ice.no_host` を有効化し、
  最後のTorウィンドウを閉じたら元の値へ戻す（全体prefのため、Tor使用中は
  通常ウィンドウも制限される。安全側に倒す）。
- `.onion` は全体ブロックのまま（Torウィンドウでもまだ開けない）。
  全体オフは通常ウィンドウのDNS漏れになるため、コンテナ限定例外が
  実装・検証できるまで開けないのが正しい。
- 未対策として残るもの（UIに出す前に必須）: システム系通信
  （OCSP、Safe Browsing、Remote Settings、拡張背景通信、フィルタ更新、
  GMP）はTorを通らず直接接続する。Torで見たサイトのOCSP照会が実IPから
  出うる。farbling等の指紋ランダム化はTorの均一化と逆方向で、Tor
  ウィンドウでは止める設計が要る。**Tor Browser同等ではない**旨は
  UI配線時に必ず明記する。
