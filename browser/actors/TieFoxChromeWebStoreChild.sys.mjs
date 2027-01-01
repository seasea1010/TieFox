/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/*
 * Injects a "TieFoxに追加" (Add to TieFox) button into Chrome Web
 * Store detail pages. The button is TieFox UI drawn over the page by
 * a privileged actor; clicking it asks the parent actor to download,
 * convert, and install the extension through the normal add-on
 * permission prompt. The page itself cannot trigger installation:
 * the parent re-derives the extension ID from the document URL and
 * ignores any ID supplied by content.
 */

const BUTTON_ID = "tiefox-add-to-tiefox";

export class TieFoxChromeWebStoreChild extends JSWindowActorChild {
  actorCreated() {
    this._observer = null;
  }

  handleEvent(event) {
    if (event.type === "DOMContentLoaded" || event.type === "pageshow") {
      this._injectButton();
      this._watchForSpaNavigation();
    }
  }

  _extensionIdFromUrl() {
    const segments = this.contentWindow.location.pathname
      .split("/")
      .filter(Boolean);
    const id = segments[segments.length - 1];
    return /^[a-p]{32}$/.test(id) ? id : null;
  }

  _watchForSpaNavigation() {
    // The store is a SPA: detail pages change without a document
    // load. Watch for URL changes and re-inject as needed.
    if (this._observer) {
      return;
    }
    let lastHref = this.contentWindow.location.href;
    this._observer = new this.contentWindow.MutationObserver(() => {
      const href = this.contentWindow.location.href;
      if (href !== lastHref) {
        lastHref = href;
        this._injectButton();
      }
    });
    this._observer.observe(this.contentWindow.document.documentElement, {
      childList: true,
      subtree: true,
    });
  }

  _injectButton() {
    const document = this.contentWindow.document;
    if (!document.body || document.getElementById(BUTTON_ID)) {
      return;
    }
    if (!this._extensionIdFromUrl()) {
      return;
    }
    const button = document.createElement("button");
    button.id = BUTTON_ID;
    button.type = "button";
    button.textContent = "TieFoxに追加";
    button.setAttribute(
      "style",
      [
        "position:fixed",
        "right:20px",
        "bottom:20px",
        "z-index:2147483647",
        "padding:12px 22px",
        "border:none",
        "border-radius:24px",
        "background:#1a73e8",
        "color:#fff",
        "font-size:15px",
        "font-weight:600",
        "cursor:pointer",
        "box-shadow:0 2px 10px rgba(0,0,0,.35)",
      ].join(";")
    );
    button.addEventListener("click", async () => {
      button.disabled = true;
      button.textContent = "TieFoxにダウンロード中…";
      try {
        const result = await this.sendQuery("TieFox:InstallChromeExtension");
        button.textContent = result?.ok
          ? "TieFoxで確認してください"
          : `失敗しました: ${result?.error || "不明なエラー"}`;
      } catch (e) {
        button.textContent = `失敗しました: ${e.message || e}`;
      } finally {
        button.disabled = false;
        setTimeout(() => {
          button.textContent = "TieFoxに追加";
        }, 6000);
      }
    });
    document.body.appendChild(button);
  }

  didDestroy() {
    this._observer?.disconnect();
    this._observer = null;
  }
}
