/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Blocked-count foundation for the TieShields panel.
 *
 * Native counts come from the same source the protections panel
 * uses: browser.getContentBlockingLog(), a JSON map of
 * origin -> [[state, ...], ...] where state is an
 * nsIWebProgressListener STATE_* bitmask. That log is written by
 * the url-classifier (ETP) and by the ContentClassifier service
 * (the vendored adblock-rust engine) alike, so enabling the native
 * engine later needs no change here.
 *
 * Tieblock Origin counts are not visible to the browser today;
 * `recordExternal` is the sink for the Tieblock -> browser stats
 * message (schema in README.md), kept per browser element and
 * reset on top-level navigation by the panel's progress listener.
 * Until Tieblock reports in, external counts are simply absent,
 * never estimated.
 */

const CATEGORIES = [
  ["tracking", "STATE_BLOCKED_TRACKING_CONTENT"],
  ["social", "STATE_BLOCKED_SOCIALTRACKING_CONTENT"],
  ["fingerprinting", "STATE_BLOCKED_FINGERPRINTING_CONTENT"],
  ["cryptomining", "STATE_BLOCKED_CRYPTOMINING_CONTENT"],
  ["emailTracking", "STATE_BLOCKED_EMAILTRACKING_CONTENT"],
];

const externalCounts = new WeakMap();

export const TieShieldsStats = {
  /** Native (ETP + ContentClassifier) counts for one browser. */
  nativeCountsForBrowser(browser) {
    let counts = { total: 0, origins: 0 };
    for (let [name] of CATEGORIES) {
      counts[name] = 0;
    }
    let log = null;
    try {
      log = JSON.parse(browser.getContentBlockingLog());
    } catch (e) {
      return counts;
    }
    let flags = CATEGORIES.map(([name, constant]) => [
      name,
      Ci.nsIWebProgressListener[constant] || 0,
    ]);
    for (let actions of Object.values(log || {})) {
      let originBlocked = false;
      for (let action of actions || []) {
        let state = Array.isArray(action) ? action[0] : 0;
        let actionBlocked = false;
        for (let [name, flag] of flags) {
          if (flag && state & flag) {
            counts[name]++;
            actionBlocked = true;
          }
        }
        // One blocked request counts once in the total, however
        // many category flags it carries.
        if (actionBlocked) {
          counts.total++;
          originBlocked = true;
        }
      }
      if (originBlocked) {
        counts.origins++;
      }
    }
    return counts;
  },

  /**
   * Record a Tieblock-reported count for a browser. Only plain
   * non-negative integers inside the documented schema are kept.
   */
  recordExternal(browser, report) {
    if (!browser || !report || report.type != "tiefox.tieblock.stats") {
      return false;
    }
    let clean = {};
    for (let key of ["blocked", "cosmetic", "scriptlets"]) {
      let value = report[key];
      clean[key] =
        Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;
    }
    externalCounts.set(browser, clean);
    return true;
  },

  externalCountsForBrowser(browser) {
    return externalCounts.get(browser) || null;
  },

  resetExternal(browser) {
    externalCounts.delete(browser);
  },

  /** Combined view for the panel; external is null until reported. */
  countsForBrowser(browser) {
    let native = this.nativeCountsForBrowser(browser);
    let external = this.externalCountsForBrowser(browser);
    return {
      native,
      external,
      total: native.total + (external?.blocked || 0),
    };
  },
};
