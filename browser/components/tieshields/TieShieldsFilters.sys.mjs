/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * TieShieldsFilters: pure, dependency-free logic for Phase 2.
 *
 * Everything here is deterministic string/data processing so it can be
 * unit-tested in xpcshell and shared verbatim by the parent process
 * (TieShieldsStore / TieShieldsPhase2) and the content process
 * (TieShieldsContentChild). No Services, no prefs, no I/O.
 *
 * Covered:
 *  - cosmetic filter parsing/matching (##, #@#, procedural operators)
 *  - scriptlet rule parsing + the built-in scriptlet registry
 *  - debounce (bounce-tracker unwrapping) and de-AMP URL rewriting
 *  - copy-clean-link parameter stripping
 *  - CNAME-cloaked tracker suffix matching
 *  - farbling seed derivation (session x site x surface) and noise
 *
 * Filter syntax follows the uBlock Origin / Brave (adblock-rust)
 * cosmetic grammar. Network rules are counted but not enforced here:
 * network blocking stays with Tieblock Origin / the native
 * ContentClassifier engine (see README.md role split), so a list
 * subscribed for cosmetic/scriptlet use never double-blocks.
 */

// ---------------------------------------------------------------------
// Farbling seed derivation
// ---------------------------------------------------------------------

// xmur3 string hash -> 32-bit seed, then sfc32 PRNG. Both are public
// domain algorithms (bryc). Deterministic across processes, which is
// what makes the same site see the same farbled values in every tab,
// frame and worker for the whole session, while a different site or a
// new session seed produces unrelated values.
export function xmur3(str) {
  let h = 1779033703 ^ str.length;
  for (let i = 0; i < str.length; i++) {
    h = Math.imul(h ^ str.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  return function () {
    h = Math.imul(h ^ (h >>> 16), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    return (h ^= h >>> 16) >>> 0;
  };
}

export function sfc32(a, b, c, d) {
  return function () {
    a >>>= 0;
    b >>>= 0;
    c >>>= 0;
    d >>>= 0;
    let t = (((a + b) | 0) + d) | 0;
    d = (d + 1) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = (c << 21) | (c >>> 11);
    c = (c + t) | 0;
    return (t >>> 0) / 4294967296;
  };
}

/**
 * A PRNG stream for one (sessionSeed, site, surface) triple.
 * `sessionSeed` is generated in the parent process at startup, kept
 * in memory only, and never written to disk, prefs or logs.
 * `site` is the top-level registrable domain (eTLD+1) so third-party
 * frames share the top-level seed, matching Brave. `partition` carries
 * the storage partition (private browsing / container id) so those
 * contexts farble differently from the normal one.
 */
export function farblingRng(sessionSeed, site, surface, partition = "") {
  let seedFn = xmur3(
    `${sessionSeed}\n${site || ""}\n${surface}\n${partition}`
  );
  return sfc32(seedFn(), seedFn(), seedFn(), seedFn());
}

/** Pick one element of `choices` deterministically from the stream. */
export function farblingPick(rng, choices) {
  return choices[Math.floor(rng() * choices.length) % choices.length];
}

/**
 * Perturb one byte channel by -1, 0 or +1 (clamped). Canvas/WebGL
 * readback noise must be imperceptible and must not turn a fully
 * transparent pixel visible or vice versa, so alpha is never touched
 * by callers and 0/255 stay reachable only from themselves +/-1.
 */
export function farbleByte(rng, value) {
  let delta = Math.floor(rng() * 3) - 1;
  return Math.min(255, Math.max(0, value + delta));
}

/**
 * Deterministic per-pixel noise for an RGBA buffer. The same buffer
 * content read twice in one session farbles identically (the stream
 * restarts from the same seed), so repeated fingerprint reads are
 * stable; a different site gets a different pattern.
 */
export function farblePixels(sessionSeed, site, partition, data) {
  let rng = farblingRng(sessionSeed, site, "canvas", partition);
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] === 0) {
      continue; // keep transparent pixels transparent
    }
    data[i] = farbleByte(rng, data[i]);
    data[i + 1] = farbleByte(rng, data[i + 1]);
    data[i + 2] = farbleByte(rng, data[i + 2]);
  }
  return data;
}

/** Tiny deterministic float noise for audio readback. */
export function farbleFloats(sessionSeed, site, partition, data, scale = 1e-7) {
  let rng = farblingRng(sessionSeed, site, "audio", partition);
  for (let i = 0; i < data.length; i++) {
    data[i] += (rng() - 0.5) * 2 * scale;
  }
  return data;
}

// ---------------------------------------------------------------------
// Cosmetic / scriptlet filter parsing
// ---------------------------------------------------------------------

const PROCEDURAL_OPS = [
  ":has-text(",
  ":contains(",
  ":has(",
  ":upward(",
  ":style(",
  ":remove()",
  ":remove-attr(",
  ":remove-class(",
  ":matches-css(",
  ":matches-media(",
  ":min-text-length(",
  ":watch-attr(",
];

/**
 * Parse one filter list text.
 * Returns { cosmetic: [...], scriptlets: [...], network: n, errors: [...] }
 * Cosmetic rule: { domains: [..]|null(generic), excludeDomains: [..],
 *                  selector, exception: bool, procedural: bool }
 * Scriptlet rule: { domains, excludeDomains, name, args: [..] }
 * Domain entries may be negated with a leading "~" in the source; those
 * land in excludeDomains. A rule with only negated domains is generic
 * except on the excluded domains.
 */
export function parseFilterList(text) {
  let cosmetic = [];
  let scriptlets = [];
  let network = 0;
  let errors = [];
  for (let rawLine of String(text || "").split(/\r?\n/)) {
    let line = rawLine.trim();
    if (
      !line ||
      line.startsWith("!") ||
      line.startsWith("[") ||
      line.startsWith("# ") ||
      line === "#"
    ) {
      continue;
    }
    // Scriptlet: [domains]##+js(name, arg, ...)
    let scriptletMatch = /^([^#]*)##\+js\((.*)\)$/.exec(line);
    if (scriptletMatch) {
      let { domains, excludeDomains } = parseDomainList(scriptletMatch[1]);
      let args = splitScriptletArgs(scriptletMatch[2]);
      if (!args.length || !/^[a-z0-9][a-z0-9-]*$/i.test(args[0])) {
        errors.push(line);
        continue;
      }
      scriptlets.push({
        domains,
        excludeDomains,
        name: args[0].toLowerCase(),
        args: args.slice(1),
      });
      continue;
    }
    // Cosmetic exception: [domains]#@#selector
    // Cosmetic:           [domains]##selector
    let cosmeticMatch = /^([^#]*)(#@#|##)(.+)$/.exec(line);
    if (cosmeticMatch && !line.startsWith("||")) {
      let selector = cosmeticMatch[3].trim();
      if (!selector || selector.length > 2048) {
        errors.push(line);
        continue;
      }
      let { domains, excludeDomains } = parseDomainList(cosmeticMatch[1]);
      cosmetic.push({
        domains,
        excludeDomains,
        selector,
        exception: cosmeticMatch[2] === "#@#",
        procedural: PROCEDURAL_OPS.some(op => selector.includes(op)),
      });
      continue;
    }
    // Anything else is a network rule (||, @@, /regex/, hosts syntax).
    // Counted for reporting; enforced by Tieblock/native engine only.
    network++;
  }
  return { cosmetic, scriptlets, network, errors };
}

function parseDomainList(text) {
  let domains = [];
  let excludeDomains = [];
  for (let part of String(text || "").split(",")) {
    let domain = part.trim().toLowerCase();
    if (!domain) {
      continue;
    }
    if (domain.startsWith("~")) {
      excludeDomains.push(domain.slice(1));
    } else if (domain !== "*") {
      domains.push(domain);
    }
  }
  return {
    domains: domains.length ? domains : null,
    excludeDomains,
  };
}

/** Split scriptlet arguments on unescaped commas; unescape \, and \\. */
export function splitScriptletArgs(text) {
  let args = [];
  let current = "";
  for (let i = 0; i < text.length; i++) {
    let ch = text[i];
    if (ch === "\\" && i + 1 < text.length) {
      current += text[++i];
    } else if (ch === ",") {
      args.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  args.push(current.trim());
  return args;
}

function hostMatchesDomain(host, domain) {
  return host === domain || host.endsWith("." + domain);
}

function ruleAppliesToHost(rule, host) {
  host = String(host || "").toLowerCase();
  if (!host) {
    return false;
  }
  if (rule.excludeDomains?.some(d => hostMatchesDomain(host, d))) {
    return false;
  }
  if (!rule.domains) {
    return true; // generic
  }
  return rule.domains.some(d => hostMatchesDomain(host, d));
}

/**
 * Cosmetic selectors that apply to `host`, with #@# exceptions removed.
 * Generic (domain-less) rules are only included when `includeGeneric`
 * is set: Brave Standard applies generic cosmetic rules, but they are
 * also the most breakage-prone, so the caller decides by preset.
 */
export function cosmeticForHost(rules, host, { includeGeneric = true } = {}) {
  let exceptions = new Set();
  for (let rule of rules) {
    if (rule.exception && ruleAppliesToHost(rule, host)) {
      exceptions.add(rule.selector);
    }
  }
  let plain = [];
  let procedural = [];
  for (let rule of rules) {
    if (rule.exception || exceptions.has(rule.selector)) {
      continue;
    }
    if (!rule.domains && !includeGeneric) {
      continue;
    }
    if (!ruleAppliesToHost(rule, host)) {
      continue;
    }
    (rule.procedural ? procedural : plain).push(rule.selector);
  }
  return { plain, procedural };
}

export function scriptletsForHost(rules, host) {
  return rules.filter(rule => ruleAppliesToHost(rule, host));
}

// ---------------------------------------------------------------------
// Scriptlet registry
// ---------------------------------------------------------------------

/**
 * Built-in scriptlets, reimplemented from their documented uBlock
 * Origin / Brave behaviour (no upstream code copied). Each entry is a
 * function body string taking `args` (array of strings); it runs in
 * the page world. Unknown names are reported, never silently dropped:
 * see scriptletCodeFor().
 *
 * The set covers the scriptlets real filter lists use most. A list
 * that needs a scriptlet outside this set still gets its cosmetic and
 * network rules from Tieblock; the missing name is surfaced in stats.
 */
export const SCRIPTLETS = {
  "abort-current-inline-script": `
    const target = args[0];
    const orig = window[target];
    try {
      Object.defineProperty(window, target, {
        configurable: true,
        get() { throw new ReferenceError(target + " is not defined"); },
        set(v) {
          Object.defineProperty(window, target, {
            configurable: true, writable: true, value: v,
          });
        },
      });
    } catch (e) {}
    void orig;`,
  "abort-on-property-read": `
    const path = String(args[0] || "").split(".");
    let owner = window;
    for (let i = 0; i < path.length - 1; i++) {
      if (!owner[path[i]] || typeof owner[path[i]] !== "object") {
        try { owner[path[i]] = {}; } catch (e) { return; }
      }
      owner = owner[path[i]];
    }
    const prop = path[path.length - 1];
    let value;
    try {
      Object.defineProperty(owner, prop, {
        configurable: true,
        get() { throw new ReferenceError(prop + " is not defined"); },
        set(v) { value = v; },
      });
    } catch (e) {}
    void value;`,
  "abort-on-property-write": `
    const path = String(args[0] || "").split(".");
    let owner = window;
    for (let i = 0; i < path.length - 1; i++) {
      if (!owner[path[i]] || typeof owner[path[i]] !== "object") {
        try { owner[path[i]] = {}; } catch (e) { return; }
      }
      owner = owner[path[i]];
    }
    const prop = path[path.length - 1];
    let value = owner[prop];
    try {
      Object.defineProperty(owner, prop, {
        configurable: true,
        get() { return value; },
        set() { throw new ReferenceError(prop + " is not defined"); },
      });
    } catch (e) {}`,
  "set-constant": `
    const path = String(args[0] || "").split(".");
    const raw = args[1];
    let value;
    if (raw === "true") value = true;
    else if (raw === "false") value = false;
    else if (raw === "undefined") value = undefined;
    else if (raw === "null") value = null;
    else if (raw === "noopFunc") value = function () {};
    else if (raw === "trueFunc") value = function () { return true; };
    else if (raw === "falseFunc") value = function () { return false; };
    else if (raw === "emptyObj") value = {};
    else if (raw === "emptyArr") value = [];
    else if (/^-?\\d+(\\.\\d+)?$/.test(raw || "")) value = Number(raw);
    else value = raw;
    let owner = window;
    for (let i = 0; i < path.length - 1; i++) {
      if (!owner[path[i]] || typeof owner[path[i]] !== "object") {
        try { owner[path[i]] = {}; } catch (e) { return; }
      }
      owner = owner[path[i]];
    }
    try {
      Object.defineProperty(owner, path[path.length - 1], {
        configurable: true, writable: false, value,
      });
    } catch (e) {
      try { owner[path[path.length - 1]] = value; } catch (e2) {}
    }`,
  noeval: `
    try {
      window.eval = function () { throw new EvalError("eval blocked"); };
    } catch (e) {}`,
  "prevent-fetch": `
    const needle = args[0] || "";
    const origFetch = window.fetch;
    if (typeof origFetch === "function") {
      window.fetch = function (input, init) {
        const url = String((input && input.url) || input || "");
        if (!needle || url.includes(needle)) {
          return Promise.reject(new TypeError("Failed to fetch"));
        }
        return origFetch.apply(this, arguments);
      };
    }`,
  "prevent-xhr": `
    const needle = args[0] || "";
    const origOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (method, url) {
      if (!needle || String(url).includes(needle)) {
        throw new DOMException("Blocked", "SecurityError");
      }
      return origOpen.apply(this, arguments);
    };`,
  "remove-attr": `
    const attr = args[0];
    const selector = args[1] || "*";
    const apply = () => {
      for (const el of document.querySelectorAll(selector)) {
        el.removeAttribute(attr);
      }
    };
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", apply, { once: true });
    } else { apply(); }
    new MutationObserver(apply).observe(document.documentElement, {
      childList: true, subtree: true, attributes: true,
      attributeFilter: [attr],
    });`,
  "remove-class": `
    const cls = args[0];
    const selector = args[1] || "*";
    const apply = () => {
      for (const el of document.querySelectorAll(selector)) {
        el.classList && el.classList.remove(cls);
      }
    };
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", apply, { once: true });
    } else { apply(); }
    new MutationObserver(apply).observe(document.documentElement, {
      childList: true, subtree: true,
    });`,
  "json-prune": `
    const props = String(args[0] || "").split(/\\s+/).filter(Boolean);
    const origParse = JSON.parse;
    JSON.parse = function (text, reviver) {
      const result = origParse.call(this, text, reviver);
      const prune = (obj) => {
        if (!obj || typeof obj !== "object") return;
        for (const key of Object.keys(obj)) {
          if (props.includes(key)) { delete obj[key]; }
          else { prune(obj[key]); }
        }
      };
      prune(result);
      return result;
    };`,
  "disable-newtab-links": `
    document.addEventListener("click", (event) => {
      const link = event.target.closest && event.target.closest("a[target]");
      if (link) { link.removeAttribute("target"); }
    }, true);`,
  "no-window-open-if": `
    const needle = args[0] || "";
    const origOpen = window.open;
    window.open = function (url) {
      if (!needle || String(url || "").includes(needle)) { return null; }
      return origOpen.apply(this, arguments);
    };`,
  "prevent-addEventListener": `
    const type = args[0];
    const orig = EventTarget.prototype.addEventListener;
    EventTarget.prototype.addEventListener = function (t) {
      if (t === type) { return; }
      return orig.apply(this, arguments);
    };`,
  "spoof-css": `
    const selector = args[0];
    const prop = args[1];
    const value = args[2];
    const orig = window.getComputedStyle;
    window.getComputedStyle = function (el, pseudo) {
      const style = orig.apply(this, arguments);
      if (el && el.matches && el.matches(selector)) {
        return new Proxy(style, {
          get(target, key) {
            if (key === prop) { return value; }
            const v = target[key];
            return typeof v === "function" ? v.bind(target) : v;
          },
        });
      }
      return style;
    };`,
};

/**
 * Page-world code for one scriptlet rule, or null when the name is not
 * in the registry (caller reports it; never a silent no-op).
 * Arguments are JSON-encoded, so a hostile list cannot break out of
 * the argument array into arbitrary code beyond the scriptlet itself.
 */
export function scriptletCodeFor(rule) {
  let body = SCRIPTLETS[rule.name];
  if (!body) {
    return null;
  }
  return `(function (args) { "use strict"; ${body} })(${JSON.stringify(
    rule.args || []
  )});`;
}

// ---------------------------------------------------------------------
// Debounce + de-AMP
// ---------------------------------------------------------------------

// Redirectors whose destination is a query parameter. Keyed by host;
// value is the parameter names to try, in order. This is the shape of
// Brave's debounce.json "redirect" rules, reimplemented with a
// conservative, well-known set plus the generic shapes below.
const PARAM_REDIRECTORS = {
  "l.facebook.com": ["u"],
  "lm.facebook.com": ["u"],
  "out.reddit.com": ["url"],
  "out.redditmail.com": ["url"],
  "steamcommunity.com": ["url"], // /linkfilter/?url=
  "www.youtube.com": ["q"], // /redirect?q=
  "youtube.com": ["q"],
  "www.google.com": ["q", "url"], // /url?q=
  "google.com": ["q", "url"],
  "www.linkedin.com": ["url"], // /safety/go?url=
  "away.vk.com": ["to"],
  "vk.com": ["to"],
  "href.li": [],
  "l.instagram.com": ["u"],
  "l.messenger.com": ["u"],
  "outgoing.prod.mozaws.net": ["url"],
  "go.microsoft.com": ["linkid"],
  "click.linksynergy.com": ["murl"],
  "www.awin1.com": ["ued"],
  "ad.doubleclick.net": ["adurl"],
  "www.googleadservices.com": ["adurl"],
  "c.amazon-adsystem.com": ["url"],
  "r.search.yahoo.com": ["RU"],
  "duckduckgo.com": ["uddg"], // /l/?uddg=
  "html.duckduckgo.com": ["uddg"],
  "www.bing.com": ["u"], // /ck/a?u=a1<base64>
  "t.co": [], // opaque shortener: cannot unwrap without fetching
};

// Hosts/paths that must never be debounced: security and sign-in
// redirectors where skipping the hop breaks authentication or the
// anti-phishing interstitial is the point.
const DEBOUNCE_EXCLUDED = [
  /(^|\.)accounts\.google\./,
  /(^|\.)login\.microsoftonline\.com$/,
  /(^|\.)appleid\.apple\.com$/,
  /\/oauth2?\//,
  /\/openid\//,
  /\/saml/,
];

function httpURL(value) {
  if (!value) {
    return null;
  }
  try {
    let url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:"
      ? url.href
      : null;
  } catch {
    return null;
  }
}

function tryBase64URL(value) {
  // Brave "base64,redirect" shape: the parameter is base64 (often
  // URL-safe, sometimes with a short prefix like Bing's "a1").
  for (let candidate of [value, value.slice(2)]) {
    try {
      let normalized = candidate.replace(/-/g, "+").replace(/_/g, "/");
      while (normalized.length % 4) {
        normalized += "=";
      }
      let decoded = atob(normalized);
      let url = httpURL(decoded);
      if (url) {
        return url;
      }
    } catch {}
  }
  return null;
}

/**
 * Debounce one top-level URL. Returns the destination URL string, or
 * null when the URL is not a known bounce-tracker shape. The caller
 * is responsible for loop prevention (never debounce to the same URL,
 * cap consecutive debounces) and for honouring the user's toggle.
 */
export function debounceURL(spec) {
  let url;
  try {
    url = new URL(spec);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return null;
  }
  let host = url.hostname.toLowerCase();
  let haystack = host + url.pathname;
  if (DEBOUNCE_EXCLUDED.some(re => re.test(haystack))) {
    return null;
  }
  let params = PARAM_REDIRECTORS[host];
  if (params) {
    for (let name of params) {
      let value = url.searchParams.get(name);
      let target = httpURL(value) || (value && tryBase64URL(value));
      if (target && target !== spec) {
        return target;
      }
    }
    // href.li carries the target in the fragment: https://href.li/?https://…
    if (host === "href.li") {
      let target = httpURL(url.search.slice(1));
      if (target) {
        return target;
      }
    }
    return null;
  }
  // Generic regex-path shape: /redirect/<encoded-url> style paths on
  // any host, only when the remainder is unambiguously a full URL.
  let pathMatch = /^\/(?:redirect|out|go|link|away)\/(https?%3A%2F%2F.+)$/i.exec(
    url.pathname
  );
  if (pathMatch) {
    try {
      return httpURL(decodeURIComponent(pathMatch[1]));
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * De-AMP one top-level URL: AMP cache URLs, /amp suffixes, ?amp
 * parameters and amp.* subdomains map back to the publisher URL.
 * Returns null when nothing AMP-shaped is present. Canonical-link
 * based de-AMP (reading <link rel=canonical> from the AMP page)
 * happens in the content child, which can see the document.
 */
export function deAmpURL(spec) {
  let url;
  try {
    url = new URL(spec);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return null;
  }
  let host = url.hostname.toLowerCase();
  // Google AMP cache: www.google.com/amp/s/example.com/path
  // AMP Project cache: example-com.cdn.ampproject.org/c/s/example.com/path
  let cacheMatch =
    /^\/amp\/s\/(.+)$/.exec(url.pathname) ||
    (host.endsWith(".cdn.ampproject.org")
      ? /^\/c\/s\/(.+)$/.exec(url.pathname)
      : null) ||
    (host.endsWith(".bing-amp.com")
      ? /^\/c\/s\/(.+)$/.exec(url.pathname)
      : null);
  if (cacheMatch) {
    return "https://" + cacheMatch[1] + url.search + url.hash;
  }
  let changed = false;
  if (host.startsWith("amp.")) {
    url.hostname = host.slice(4);
    changed = true;
  }
  if (/\/amp\/?$/.test(url.pathname)) {
    url.pathname = url.pathname.replace(/\/amp\/?$/, "/");
    changed = true;
  } else if (/\.amp\.html$/.test(url.pathname)) {
    url.pathname = url.pathname.replace(/\.amp\.html$/, ".html");
    changed = true;
  }
  for (let param of ["amp", "outputType", "amp_js_v", "amp_gsa"]) {
    if (url.searchParams.has(param)) {
      url.searchParams.delete(param);
      changed = true;
    }
  }
  return changed ? url.href : null;
}

// ---------------------------------------------------------------------
// Copy clean link
// ---------------------------------------------------------------------

// Tracking parameters removed by copy-clean-link. Unlike navigation
// query stripping (which keeps utm_* campaign parameters), a copied
// link drops them too, matching Brave's clean-urls behaviour.
export const CLEAN_LINK_PARAMS = new Set([
  "utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content",
  "utm_id", "utm_source_platform", "utm_creative_format",
  "utm_marketing_tactic", "fbclid", "gclid", "dclid", "gbraid",
  "wbraid", "msclkid", "twclid", "ttclid", "yclid", "ysclid",
  "igshid", "igsh", "mc_cid", "mc_eid", "_ga", "_gl", "si",
  "feature", "ref", "ref_src", "ref_url", "s", "t",
]);

export function cleanLinkURL(spec) {
  let url;
  try {
    url = new URL(spec);
  } catch {
    return spec;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return spec;
  }
  // Debounce/de-AMP first so a copied redirector link is the real one.
  let unwrapped = debounceURL(spec) || deAmpURL(spec);
  if (unwrapped) {
    return cleanLinkURL(unwrapped);
  }
  let host = url.hostname.toLowerCase();
  for (let name of [...url.searchParams.keys()]) {
    let lower = name.toLowerCase();
    // "s"/"t"/"si"/"feature" are only tracking on known share hosts;
    // elsewhere they are routinely functional parameters.
    let shareOnly = ["s", "t", "si", "feature"].includes(lower);
    if (
      CLEAN_LINK_PARAMS.has(lower) &&
      (!shareOnly ||
        /(^|\.)(youtube\.com|youtu\.be|twitter\.com|x\.com)$/.test(host))
    ) {
      url.searchParams.delete(name);
    }
  }
  return url.href;
}

// ---------------------------------------------------------------------
// CNAME uncloaking
// ---------------------------------------------------------------------

// Known tracker/advertising CNAME targets (registrable-domain
// suffixes). A first-party subdomain whose CNAME chain lands on one of
// these is a cloaked tracker. This is a conservative seed list; the
// full EasyPrivacy-derived set arrives with filter subscriptions and
// is merged by the parent process (see TieShieldsPhase2).
export const CLOAKED_TRACKER_SUFFIXES = [
  "doubleclick.net", "googleadservices.com", "googlesyndication.com",
  "adnxs.com", "criteo.com", "criteo.net", "taboola.com",
  "outbrain.com", "scorecardresearch.com", "quantserve.com",
  "adsrvr.org", "demdex.net", "everesttech.net", "branch.io",
  "adjust.com", "appsflyer.com", "amplitude.com", "mixpanel.com",
  "segment.com", "segment.io", "hotjar.com", "fullstory.com",
  "mouseflow.com", "clarity.ms", "bat.bing.com", "facebook.com",
  "facebook.net", "connect.facebook.net", "analytics.twitter.com",
  "ads-twitter.com", "snap.licdn.com", "px.ads.linkedin.com",
  "tr.snapchat.com", "analytics.tiktok.com", "ads.pinterest.com",
  "ct.pinterest.com", "bat.bing.com", "mathtag.com", "rlcdn.com",
  "bluekai.com", "exelator.com", "turn.com", "media.net",
  "smartadserver.com", "pubmatic.com", "rubiconproject.com",
  "openx.net", "casalemedia.com", "indexww.com", "bidswitch.net",
  "3lift.com", "sharethrough.com", "teads.tv", "yieldmo.com",
  "gumgum.com", "kargo.com", "nativo.com", "revcontent.com",
  "mgid.com", "adroll.com", "perfectaudience.com", "crazyegg.com",
  "mouseflow.com", "inspectlet.com", "luckyorange.com",
  "smartlook.com", "contentsquare.net", "quantummetric.com",
  "newrelic.com", "nr-data.net", "bugsnag.com", "sentry.io",
  "intercom.io", "drift.com", "crisp.chat", "tawk.to",
  "zendesk.com", "freshworks.com", "hubspot.com", "hs-scripts.com",
  "marketo.net", "pardot.com", "eloqua.com", "adobedtm.com",
  "omtrdc.net", "2o7.net", "sc.omtrdc.net", "adform.net",
  "sizmek.com", "flashtalking.com", "innovid.com", "spotxchange.com",
  "springserve.com", "connatix.com", "primis.tech", "aniview.com",
];

/**
 * Is `canonicalName` (the end of a CNAME chain for some first-party
 * subdomain) a known tracker? `extraSuffixes` merges subscription
 * data. The request host itself being a tracker domain is ordinary
 * network blocking, not cloaking, so callers only ask this about
 * hosts that look first-party.
 */
export function isCloakedTracker(canonicalName, extraSuffixes = []) {
  let host = String(canonicalName || "").toLowerCase().replace(/\.$/, "");
  if (!host) {
    return false;
  }
  for (let suffix of CLOAKED_TRACKER_SUFFIXES.concat(extraSuffixes)) {
    if (host === suffix || host.endsWith("." + suffix)) {
      return true;
    }
  }
  return false;
}

// ---------------------------------------------------------------------
// Element-picker selector generation
// ---------------------------------------------------------------------

/**
 * A stable-ish CSS selector for an element picked by the user, in the
 * shape cosmetic rules use. Pure string work over a descriptor so it
 * is testable: { tag, id, classes: [], nthOfType, parent: {...}|null }
 * IDs win; otherwise tag + classes, with :nth-of-type only when the
 * caller says siblings make it ambiguous.
 */
export function selectorForDescriptor(desc) {
  if (!desc || !desc.tag) {
    return null;
  }
  let escapeIdent = value =>
    String(value).replace(/[^a-zA-Z0-9_-]/g, ch => "\\" + ch);
  if (desc.id && /^[a-zA-Z][a-zA-Z0-9_-]*$/.test(desc.id)) {
    return "#" + escapeIdent(desc.id);
  }
  let selector = desc.tag.toLowerCase();
  for (let cls of (desc.classes || []).slice(0, 3)) {
    if (/^[a-zA-Z_-][a-zA-Z0-9_-]*$/.test(cls)) {
      selector += "." + escapeIdent(cls);
    }
  }
  if (desc.nthOfType) {
    selector += `:nth-of-type(${desc.nthOfType})`;
  }
  if (desc.parent && desc.parent.tag && desc.parent.tag !== "body") {
    let parentSelector = selectorForDescriptor({
      ...desc.parent,
      parent: null,
      nthOfType: 0,
    });
    if (parentSelector) {
      selector = parentSelector + " > " + selector;
    }
  }
  return selector;
}
