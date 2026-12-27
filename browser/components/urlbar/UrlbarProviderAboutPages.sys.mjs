/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * This module exports a provider that offers about pages.
 */

import {
  UrlbarProvider,
  UrlbarUtils,
} from "moz-src:///browser/components/urlbar/UrlbarUtils.sys.mjs";

const lazy = {};

ChromeUtils.defineESModuleGetters(lazy, {
  AboutPagesUtils: "resource://gre/modules/AboutPagesUtils.sys.mjs",
  TieFoxSchemes: "moz-src:///browser/components/tiefox/TieFoxSchemes.sys.mjs",
  UrlbarResult: "chrome://browser/content/urlbar/UrlbarResult.mjs",
});

// Prefixes that offer internal-page completion. The scheme the user
// typed is the scheme offered back, so tiefox://set completes to
// tiefox://settings rather than rewriting to about:settings.
const INTERNAL_PREFIXES = ["about:", "tiefox://", "tide://", "firefox://"];

/**
 * Class used to create the provider.
 */
export class UrlbarProviderAboutPages extends UrlbarProvider {
  /**
   * @returns {Values<typeof UrlbarUtils.PROVIDER_TYPE>}
   */
  get type() {
    return UrlbarUtils.PROVIDER_TYPE.PROFILE;
  }

  /**
   * Whether this provider should be invoked for the given context.
   * If this method returns false, the providers manager won't start a query
   * with this provider, to save on resources.
   *
   * @param {UrlbarQueryContext} queryContext The query context object
   */
  async isActive(queryContext) {
    return INTERNAL_PREFIXES.some(prefix =>
      queryContext.trimmedLowerCaseSearchString.startsWith(prefix)
    );
  }

  /**
   * Starts querying.
   *
   * @param {UrlbarQueryContext} queryContext
   * @param {(provider: UrlbarProvider, result: UrlbarResult) => void} addCallback
   *   Callback invoked by the provider to add a new result.
   */
  startQuery(queryContext, addCallback) {
    let searchString = queryContext.trimmedLowerCaseSearchString;
    let prefix = INTERNAL_PREFIXES.find(p => searchString.startsWith(p));
    if (!prefix) {
      return;
    }
    let typedName = searchString.substring(prefix.length);
    let names = new Set(
      lazy.AboutPagesUtils.visibleAboutUrls.map(url =>
        url.substring("about:".length)
      )
    );
    if (prefix != "about:") {
      // Friendly aliases and TieFox's own pages are only spelled
      // with the internal schemes.
      for (let alias of Object.keys(lazy.TieFoxSchemes.INTERNAL_ALIASES)) {
        names.add(alias);
      }
      names.add("about");
      names.add("si");
    }
    for (const name of [...names].sort()) {
      if (!name.startsWith(typedName)) {
        continue;
      }
      let url = prefix + name;
      let result = new lazy.UrlbarResult({
        type: UrlbarUtils.RESULT_TYPE.URL,
        source: UrlbarUtils.RESULT_SOURCE.OTHER_LOCAL,
        payload: {
          title: url,
          url,
          icon: UrlbarUtils.getIconForUrl(url),
        },
        highlights: {
          title: UrlbarUtils.HIGHLIGHT.TYPED,
          url: UrlbarUtils.HIGHLIGHT.TYPED,
        },
      });
      addCallback(this, result);
    }
  }
}
