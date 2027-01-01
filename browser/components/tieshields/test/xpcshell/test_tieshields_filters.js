/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

"use strict";

const {
  parseFilterList,
  cosmeticForHost,
  scriptletsForHost,
  scriptletCodeFor,
  debounceURL,
  deAmpURL,
  cleanLinkURL,
  isCloakedTracker,
  farblingRng,
  farblePixels,
  selectorForDescriptor,
} = ChromeUtils.importESModule(
  "moz-src:///browser/components/tieshields/TieShieldsFilters.sys.mjs"
);

add_task(async function test_cosmetic_parsing_and_matching() {
  let parsed = parseFilterList(
    [
      "! comment",
      "##.generic-ad",
      "example.com##.site-ad",
      "example.com#@#.site-ad",
      "news.example.org,~sub.example.org##.banner",
      "example.com##div:has-text(Sponsored)",
      "||tracker.example^",
      "example.com##+js(set-constant, adblock, false)",
      "example.com##+js(no-such-scriptlet, x)",
    ].join("\n")
  );
  Assert.equal(parsed.network, 1, "network rule counted, not enforced here");
  Assert.equal(parsed.scriptlets.length, 2);

  let forExample = cosmeticForHost(parsed.cosmetic, "www.example.com");
  Assert.ok(forExample.plain.includes(".generic-ad"), "generic applies");
  Assert.ok(
    !forExample.plain.includes(".site-ad"),
    "#@# exception removes the rule"
  );
  Assert.equal(forExample.procedural.length, 1, "procedural separated");

  let noGeneric = cosmeticForHost(parsed.cosmetic, "www.example.com", {
    includeGeneric: false,
  });
  Assert.ok(!noGeneric.plain.includes(".generic-ad"));

  let excluded = cosmeticForHost(parsed.cosmetic, "sub.example.org");
  Assert.ok(!excluded.plain.includes(".banner"), "~domain exclusion wins");
  let included = cosmeticForHost(parsed.cosmetic, "news.example.org");
  Assert.ok(included.plain.includes(".banner"));

  let scriptlets = scriptletsForHost(parsed.scriptlets, "example.com");
  Assert.equal(scriptlets.length, 2);
  Assert.ok(scriptletCodeFor(scriptlets[0]).includes('"adblock"'));
  Assert.equal(
    scriptletCodeFor(scriptlets[1]),
    null,
    "unknown scriptlet reported as null, never faked"
  );
});

add_task(async function test_scriptlet_arg_escaping() {
  let parsed = parseFilterList(
    'example.com##+js(set-constant, x, ");evil();//)'
  );
  let code = scriptletCodeFor(parsed.scriptlets[0]);
  Assert.ok(code.includes('\\"'), "quotes are JSON-escaped in args");
  Assert.ok(
    code.includes('\\");evil'),
    "arg stays inside the JSON string, no breakout"
  );
});

add_task(async function test_debounce() {
  Assert.equal(
    debounceURL("https://l.facebook.com/l.php?u=https%3A%2F%2Fexample.com%2Fa"),
    "https://example.com/a"
  );
  Assert.equal(
    debounceURL("https://www.google.com/url?q=https://example.org/"),
    "https://example.org/"
  );
  Assert.equal(
    debounceURL("https://duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.net%2F"),
    "https://example.net/"
  );
  Assert.equal(debounceURL("https://example.com/regular"), null);
  Assert.equal(
    debounceURL(
      "https://accounts.google.com/oauth2/auth?redirect_uri=https://example.com"
    ),
    null,
    "sign-in redirectors are never debounced"
  );
  Assert.equal(debounceURL("https://t.co/abc123"), null, "opaque shortener");
});

add_task(async function test_deamp() {
  Assert.equal(
    deAmpURL("https://www.google.com/amp/s/example.com/story"),
    "https://example.com/story"
  );
  Assert.equal(
    deAmpURL("https://example-com.cdn.ampproject.org/c/s/example.com/story"),
    "https://example.com/story"
  );
  Assert.equal(deAmpURL("https://example.com/story/amp"), "https://example.com/story/");
  Assert.equal(deAmpURL("https://amp.example.com/story"), "https://example.com/story");
  Assert.equal(deAmpURL("https://example.com/story?amp=1"), "https://example.com/story");
  Assert.equal(deAmpURL("https://example.com/story"), null);
});

add_task(async function test_clean_link() {
  Assert.equal(
    cleanLinkURL("https://example.com/a?utm_source=x&id=42&fbclid=zzz"),
    "https://example.com/a?id=42"
  );
  Assert.equal(
    cleanLinkURL("https://www.youtube.com/watch?v=abc&si=share&t=30"),
    "https://www.youtube.com/watch?v=abc"
  );
  Assert.equal(
    cleanLinkURL("https://example.com/search?t=query"),
    "https://example.com/search?t=query",
    "functional t= kept off share hosts"
  );
});

add_task(async function test_cname_uncloaking() {
  Assert.ok(isCloakedTracker("metrics.example.com.criteo.com"));
  Assert.ok(isCloakedTracker("doubleclick.net"));
  Assert.ok(!isCloakedTracker("cdn.example.com"));
  Assert.ok(!isCloakedTracker(""));
  Assert.ok(isCloakedTracker("x.custom-tracker.example", ["custom-tracker.example"]));
});

add_task(async function test_farbling_determinism() {
  let a = farblingRng("seed1", "example.com", "canvas", "pb0/uc0");
  let b = farblingRng("seed1", "example.com", "canvas", "pb0/uc0");
  Assert.equal(a(), b(), "same site+session+partition is stable");
  let c = farblingRng("seed1", "other.example", "canvas", "pb0/uc0");
  let d = farblingRng("seed1", "example.com", "canvas", "pb0/uc0");
  Assert.notEqual(c(), d(), "different site farbles differently");
  let e = farblingRng("seed2", "example.com", "canvas", "pb0/uc0");
  let f = farblingRng("seed1", "example.com", "canvas", "pb0/uc0");
  Assert.notEqual(e(), f(), "new session seed farbles differently");
  let g = farblingRng("seed1", "example.com", "canvas", "pb1/uc0");
  let h = farblingRng("seed1", "example.com", "canvas", "pb0/uc0");
  Assert.notEqual(g(), h(), "private partition farbles differently");

  let pixels = new Uint8ClampedArray([100, 150, 200, 255, 0, 0, 0, 0]);
  farblePixels("seed1", "example.com", "", pixels);
  Assert.ok(Math.abs(pixels[0] - 100) <= 1, "noise is imperceptible");
  Assert.equal(pixels[3], 255, "alpha untouched");
  Assert.deepEqual(
    [...pixels.slice(4)],
    [0, 0, 0, 0],
    "transparent pixels stay transparent"
  );
});

add_task(async function test_selector_generation() {
  Assert.equal(
    selectorForDescriptor({ tag: "DIV", id: "ad-banner", classes: [] }),
    "#ad-banner"
  );
  Assert.equal(
    selectorForDescriptor({
      tag: "DIV",
      id: "",
      classes: ["promo", "wide"],
      nthOfType: 2,
      parent: { tag: "MAIN", id: "content", classes: [] },
    }),
    "#content > div.promo.wide:nth-of-type(2)"
  );
});
