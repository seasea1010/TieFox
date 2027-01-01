# TieFox Phase 4（カスタマイズ本格化＋Helium残り＋全部盛り残り）

## 既存実装の棚卸し結果

ESR 153標準で既にあるもの（再実装せず、コマンドパレット／設定から露出）:
縦タブ、分割表示（2タブ）、タブグループ、サイドバー、PiP、コンテナ、
DoH、プロキシ、ローカル翻訳、リーダーモード、スクリーンショット、
PDF閲覧・編集、PWA（Windows）、ダウンロード管理、他ブラウザからの
インポート、about:keyboard（ショートカット変更）、テーマ、
userChrome.css公式エディタ（Phase 1）、ftp/ftps（再実装済み）。

殻・未実装だったもの（今回実装）:
- ワークスペース（名前付き、タブ出し入れ＋URLスナップショット、コンテナ紐付け）
- タブ自動休止タイマー（分指定、ピン留め・再生中・共有中は除外）
- 一時コンテナ（Ctrl+Alt+T、閉じたらデータごと削除）
- cookie自動削除（サイト単位、保持リスト、遅延＋再確認）
- DoH UI / プロキシUI（TieFox設定内）
- コマンドパレット（Ctrl+Alt+P、全コマンド＋ワークスペース）
- !bangs（組み込み約35件＋カスタムJSON、ローカル処理）
- userChromeテーマプリセット
- 標準搭載Materialテーマ（UI全部・内部ページ全部・自作SVGアイコン・ダイナミックカラー回転。詳細は MATERIAL-THEME.md）
- レイアウト切替（Classic/Compact/Vertical/Vertical Compact/Frameless）
- マウスジェスチャー（右ドラッグ、既定オフ）
- ダウンロード＋Tidespeed連携（手動委譲＋条件付き自動委譲、REST
  POST /api/v1/tasks/batch、X-Api-Token、プライベートは委譲しない）
- プロトコル残り: gemini（TLSソケット＋gemtextリンク）、gopher、
  telnet（ターミナル）、vnc（RFB Raw描画＋ポインタ/キー転送。
  DESパスワード認証はブラウザ内で安全に実装できないため明示エラー）、
  webdav/webdavs（PROPFIND）、feed/webcal（取得＋解析）、
  ipfs/ipns（ゲートウェイ設定可）、magnet（Tidespeed委譲）、
  ssh/sftp/smb/rdp/irc/ircs/matrix（外部アプリへ明示的に渡す。
  ブラウザ内クライアントを偽らない）
- EasterEgg残り: ダウンロード完了/100件、遮断1000件、深夜0時、
  タブ100個、季節の帽子、4月1日、5分放置、開発者クレジット、
  1周年、タブ10連続クローズ、フルスクリーン、ズーム200%、
  リーダー眼鏡、about:config、開発者ツール、朝6時、10000クリック、
  全実績、虹色ネクタイ、Tie Gameボス撃破
- Tie Game: ステージ制、3ステージごとのボス戦、盾で弾を跳ね返して
  当てる、セーブ（ステージ/ハイスコア/ネクタイ総数）、ゲームパッド対応

未実装のまま正直に残すもの:
- クラッシュ画面のTai、TieShieldsウインク、履歴1000件、
  コンソール tiefox()（カタログ上 planned のまま）
- VNCのDES認証、SSH/SFTP/SMB/RDP/IRC/Matrixのブラウザ内クライアント
- 4分割Split View、多段タブ（Gecko本体改造が要る）
- !bangsの13,000件リスト同梱（Kagi MITデータの取り込みは別途。
  現在は組み込み約35件＋カスタム）

## 配線

- `browser/modules/TieFoxPhase4.sys.mjs` — 本体。TieFoxInit の
  INIT_STEPS（phase4）と initWindow から呼ばれる。失敗は既存の
  初期化失敗プロンプトに出る。
- `browser/components/tiefox/TieFoxProtocols.sys.mjs` +
  `content/protocol.html/js` — プロトコルハンドラとビューア。
  components.conf / jar.mn / moz.build に登録済み。
- 設定UIは about:tiefox-settings の「カスタマイズと全部盛り」。
- テスト: `test_tiefox_phase4.js`（!bangs/ジェスチャー/委譲条件/
  cookie自動削除/ワークスペース/プロトコル分類の純粋ロジック）。
