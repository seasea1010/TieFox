/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  TieFoxChromeExt:
    "moz-src:///browser/components/tiefox/TieFoxChromeExt.sys.mjs",
  parseWebStoreUrl:
    "moz-src:///browser/components/tiefox/TieFoxChromeExt.sys.mjs",
});

export class TieFoxChromeWebStoreParent extends JSWindowActorParent {
  async receiveMessage(message) {
    if (message.name !== "TieFox:InstallChromeExtension") {
      return null;
    }
    // Never trust an ID from content: derive it from the document
    // URL the actor is attached to, and require a store origin.
    const documentURI = this.manager.documentURI;
    const chromeId = lazy.parseWebStoreUrl(documentURI?.spec || "");
    if (!chromeId) {
      return { ok: false, error: "not a Chrome Web Store detail page" };
    }
    const browser = this.manager.browsingContext.top.embedderElement;
    if (!browser) {
      return { ok: false, error: "tab is gone" };
    }
    try {
      const converted = await lazy.TieFoxChromeExt.installFromWebStoreId(
        chromeId,
        { browser }
      );
      return { ok: true, name: converted.name, version: converted.version };
    } catch (e) {
      Cu.reportError(e);
      return { ok: false, error: String(e.message || e) };
    }
  }
}
