# Chrome拡張対応（Phase 3）

TieFoxはChrome Web Storeの拡張をそのまま入れられる。変換は
`browser/components/tiefox/TieFoxChromeExt.sys.mjs`、互換シムは
`browser/components/tiefox/content/tiefox-chrome-shim.js`。

## 入れ方

1. **Chrome Web Store直入れ**: 拡張の詳細ページ
   （`chromewebstore.google.com/detail/...`）に「TieFoxに追加」
   ボタンが出る。押すとCRXをダウンロード（Cookieなし）→署名検証→
   manifest変換→通常のアドオン権限プロンプト、の順で入る。
2. **.crxファイル**: `application/x-chrome-extension` /
   `application/x-crx` として開かれたCRXは同じ経路で変換・
   インストールされる。
3. **更新**: ストアから入れた拡張はレジストリ
   （`tiefox.chromeExtensions.registry`）に記録され、1日1回
   ストアを確認して自動更新される。権限が増える更新は確認を挟む。
   `tiefox.chromeExtensions.updateCheck.enabled` で止められる。

変換後の拡張は通常のアドオンなので、無効化・削除・権限の付け外しは
about:addonsからできる。Gecko IDは
`<Chrome拡張ID>@chrome.tiefox.invalid` で決定的に決まるため、
更新してもstorageと権限が引き継がれる。

## 変換でやること

- CRX3署名検証（`crx_id` と一致する鍵の証明を検証。ストア経由は
  期待IDとの一致も必須）。未署名ZIPはローカルファイル経由のみ許可。
- ZIPの安全検査（zip-slip、symlink、暗号化、重複、解凍爆弾）。
- `background.service_worker` → イベントページ
  （config → シム → 元のworkerスクリプトの順。`type: "module"` 対応）。
  シムが `importScripts`（パッケージ内のみ）、install/activate
  イベント、`clients` / `registration` / `skipWaiting` を補う。
  service workerの `fetch` 横取りは再現できない（警告を出す）。
  ネットワーク制御はDNR / webRequestを使うこと。
- `side_panel` → `sidebar_action`。コンテンツスクリプトと拡張ページ
  （ポップアップ、オプション、サイドパネル、offscreen文書等）には
  シムを先頭注入する。`scripting.executeScript({files})` も同様。
- Geckoに無い権限（sidePanel、offscreen等）はmanifestから外して
  「仮想権限」として記録し、`chrome.permissions.*` が一貫した答えを
  返すようシムが仲介する。
- `key` / `update_url` / `minimum_chrome_version` 等は除去。
  `oauth2` と `externally_connectable` は保持（下記）。

## API対応表

Geckoに元からあるもの（tabs、storage、scripting、webRequest、
declarativeNetRequest、cookies、downloads、contextMenus、alarms、
notifications、history、bookmarks、omnibox、devtoolsパネル等）は
そのままネイティブで動く。DNRの動的/セッションルール上限は
Chromeと同じ30,000に引き上げ済み（`extensions.dnr.*` pref）、
`getMatchedRules` / `onRuleMatchedDebug` も有効化済み。

シム／自前実装で埋めたもの:

| API | 実装 |
|---|---|
| `sidePanel` | `sidebarAction` へ翻訳。open/close/setOptions/getOptions/setPanelBehavior（actionクリックで開く含む）/onOpened/onClosed |
| `offscreen` | バックグラウンドページ内の非表示iframeとして実文書を生成。createDocument/closeDocument/hasDocument |
| `declarativeContent` | tabs.onUpdatedでPageStateMatcher（pageUrl条件、css、isBookmarked）を評価しShowAction/SetIconを適用。RequestContentScriptは権限モデルを迂回するため明示的に非対応 |
| `readingList` | storage.local保存＋追加/削除/更新イベント |
| `tts` | speechSynthesisへ翻訳（拡張ページ内）。`ttsEngine` はエンジン登録機構がGeckoに無く非対応を明示 |
| `proxy.settings` | Chrome式設定をGeckoの `proxy.onRequest` へ翻訳（fixed_servers、bypassList、direct/system）。PACは未対応（下記） |
| `search.query` | Geckoネイティブ（既定エンジン検索） |
| `identity.getAuthToken` 他 | `launchWebAuthFlow` でGoogle OAuth（implicit）へ翻訳、トークンはキャッシュ。リダイレクトURIは `https://<拡張ID>.chromiumapp.org/` で、Google側のクライアント登録次第で拒否される拡張は残る（エラーとして表面化する） |
| `debugger` | ネイティブ実装（`ext-debugger.js`）。Runtime.evaluate、DOM検査/変更、Page遷移/リロード/レイアウト、Networkイベント、Input（合成イベント、isTrusted=false）、Emulation.setUserAgentOverride、Target/Browser照会。それ以外のCDPドメイン（Debugger、Profiler、HeapProfiler、captureScreenshot、デバイスメトリクス等）は明示エラー |
| `favicon`（`_favicon/`） | `runtime.getURL` を書き換え、サイト自身の `/favicon.ico` を返す（第三者への問い合わせなし） |
| `fontSettings` / `power` / `system.*` / `accessibilityFeatures` | 取得・設定・永続化は実働。OSレベルの実効（フォント適用、スリープ抑止のsystem級等）はGeckoの拡張APIに無い範囲で限定的 |
| `contentSettings` | ルールの保存と照会は実働。サイト別JS/画像等の強制はGeckoの拡張APIに無く、TieFox Shields側の仕事（変換レポートに明記） |
| `pageCapture.saveAsMHTML` | DOMシリアライズでMHTML生成。クロスオリジン資源は絶対URL参照のまま |
| `management` / `privacy` | Geckoネイティブ（項目はFirefox流でChromeと1対1ではない） |

明示的に非対応（理由付きでエラーを返す。黙って成功したふりはしない）:

| API | 理由 |
|---|---|
| `gcm` / `instanceID.getToken` | FCM登録・受信はGoogle基盤前提で、送信サーバー側もFCM宛のため受信側だけ替えても届かない。Chrome側でも廃止方向 |
| `tabCapture` / `desktopCapture` の無言キャプチャ | Geckoにタブキャプチャ機構が無い。代替は拡張ページからの `getDisplayMedia`（ピッカー付き） |
| `externally_connectable.matches` | Webページからのメッセージ橋渡しは未実装。拡張間（ids）は `runtime.onMessageExternal` で動く |
| ChromeOS専用群（enterprise、vpnProvider、platformKeys、input.ime等） | デスクトップGeckoに相当機構が無い。存在チェックで落ちないよう定義だけし、呼ぶと明示エラー |
| `webAuthenticationProxy` / `mimeHandler` | WebAuthn横取り／MIMEハンドラ登録の自前実装は未着手 |
| PACスクリプトプロキシ | GeckoのPAC評価はネットワークスタック側設定で、拡張からの注入経路が無い |

## 検証

- `browser/components/tiefox/test/xpcshell/test_tiefox_chrome_ext.js`:
  代表形（DNRブロッカー、module worker＋content script、
  sidePanel+offscreen+identity、userScripts）の署名付きCRX3を
  生成して変換し、manifest・注入・署名改ざん拒否・未署名ポリシー・
  zip-slip拒否を検証する。
- 実機（ビルド後）で確認すること: ストアページのボタン、
  uBlock Origin Lite / Dark Reader / Tampermonkey の実インストールと
  主機能、再起動後の永続、更新、無効化・削除。
