# TieShields (Phase 1 foundation)

TieShields is TieFox's reimplementation of the Brave Shields concept
on Gecko. No Brave code is copied; behaviour is reimplemented on
Firefox mechanisms. Brave and adblock-rust are MPL-2.0; see the
repository NOTICE.md for attribution.

## What is verified in this tree (Firefox ESR 153.9.0)

Checked against the actual `main` tree, not assumed:

- `third_party/rust/adblock` **is** vendored in ESR 153:
  adblock crate **0.12.1** (MPL-2.0, flatbuffers dependency present).
- `toolkit/components/content-classifier/` exists:
  `ContentClassifierService` (C++), a Rust FFI crate
  `content_classifier_engine` wrapping `adblock::Engine`, and a
  Remote Settings client for the `content-classifier-lists`
  collection.
- The FFI surface is **network classification only**:
  `content_classifier_engine_from_rules`,
  `content_classifier_engine_check_network_request_preparsed`,
  destroy, domain-resolver init/teardown. There is **no cosmetic
  filtering, scriptlet, or redirect-resource FFI** in ESR 153, so
  those layers stay with Tieblock Origin until FFI is added.
- Feature table (`kFeatures` in ContentClassifierService.cpp):
  `trackers`, `trackers-content`, `social-trackers`,
  `fingerprinters`, `email-trackers`, `cryptominers`,
  `minor-exceptions`, `major-exceptions`, plus test-only
  `test_block` / `test_annotate`. Lists are Disconnect/Mozilla
  lists delivered by Remote Settings, not EasyList.
- Prefs: `privacy.trackingprotection.content.protection.enabled`
  (default false), `.protection.engines` / `.engines.pbmode`
  (default `test_block` / empty), annotation equivalents,
  `.test_list_urls`. There is no `mirror.mode` pref in ESR 153
  (that is a later Release/Nightly shape); ETP prefs are not
  mirrored into the classifier here.
- Runtime toggling: `OnPrefChange` handles enable/disable and
  engine-selection changes, but only if the service instance was
  created. If protection was off at startup the instance may not
  exist yet, so flipping the pref can require a restart to take
  effect. The panel toggle sets the pref either way.

## Role split (no double blocking)

Default mode is Tieblock-primary, per PLAN.md section 10.4:
Tieblock Origin owns network/cosmetic/scriptlet blocking;
TieShields owns the layers an extension cannot do (site state,
cookie/HTTPS/referrer/GPC/query-stripping defaults, panel).
The native adblock-rust engine therefore ships **off** by default
with its engine selection pre-filled, and can be turned on from
the panel/settings as the Shields-primary alternative. Turning it
on while Tieblock also blocks means double filtering; the UI
labels it as the native engine so the choice is explicit.

## Pieces

- `TieShieldsStore.sys.mjs` — single source of truth for per-site
  state (JSON pref `tiefox.tieshields.siteSettings`, keyed by
  eTLD+1). Applies state to real Gecko mechanisms: content
  blocking allow list, `cookie` permission,
  `https-only-load-insecure` permission. Observer topic
  `tiefox-tieshields-changed`.
- `TieShieldsStats.sys.mjs` — blocked counts from
  `browser.getContentBlockingLog()` (written by both ETP and the
  ContentClassifier), plus a validated sink for Tieblock-reported
  counts. No counts are estimated.
- `TieShieldsPanel.sys.mjs` — customizable toolbar widget
  (`tieshields-button`, default in nav-bar) and panel: per-site
  on/off, preset, cookie mode, HTTPS mode, 10-minute pause,
  blocked count, global toggles (GPC, query stripping,
  HTTPS-Only strict, referrer cap, native engine).
- Privacy settings (`about:preferences#privacy`) get a TieShields
  group with the same global toggles plus cookie behaviour.
- Defaults in `browser/app/profile/firefox.js`: GPC on, query
  stripping on with the Brave query-filter parameter list
  (utm_* intentionally kept; list data MPL-2.0, from
  brave/adblock-lists), HTTPS-First on, referrer relaxing capped
  including top navigation, ETP strict category, native engine
  off with engines pre-selected.

## Tieblock wire schema (browser side implemented, Tieblock side pending)

Firefox does not enforce `externally_connectable` ids, so the
companion/bridge must check `sender.id` against the Tieblock
extension id before forwarding anything to these entry points.

State snapshot (browser -> Tieblock), `TieShieldsStore.exportForTieblock()`:

```json
{ "type": "tiefox.tieshields.state", "version": 1,
  "globalEnabled": true,
  "sites": [{ "site": "example.com", "enabled": true,
              "preset": "standard", "cookies": "default",
              "https": "default", "pausedUntil": 0 }] }
```

Site update (Tieblock -> browser), `TieShieldsStore.applyExternalUpdate()`:

```json
{ "type": "tiefox.tieshields.update", "version": 1,
  "site": "example.com", "enabled": false, "preset": "off" }
```

Stats report (Tieblock -> browser), `TieShieldsStats.recordExternal()`:

```json
{ "type": "tiefox.tieblock.stats", "blocked": 12,
  "cosmetic": 3, "scriptlets": 1 }
```

## Known limitations (honest list)

- No cosmetic/scriptlet/redirect FFI in ESR 153 (see above);
  adding it means extending `content_classifier_engine` and a
  JSWindowActor, a separate Phase 1/2 task.
- Filter lists for the native engine are Mozilla's Remote
  Settings Disconnect lists. EasyList/EasyPrivacy delivery,
  custom lists and custom filters are not wired yet; the
  `test_list_urls` pref is a test hook, not a product path.
- `aggressive` preset and per-site HTTPS `strict` are recorded
  in the store for Tieblock/native consumption; Gecko has no
  per-site switch for either today, so the browser alone does
  not enforce them.
- Query stripping `strip_list` default can be overwritten by
  Remote Settings sync with Mozilla's smaller list; the enabled
  flags are the durable part.
- Panel/settings strings are en-US Fluent only so far; ja comes
  from the l10n pipeline like the rest of the UI.
- Not build-verified in this change (no build run); JS syntax
  and static wiring were checked, runtime behaviour was not.

## Phase 2 (farbling / cosmetic / scriptlets / CNAME / debounce / de-AMP)

Implemented in this tree, all state still through TieShieldsStore
(single source of truth, exported to Tieblock with the new fields
`fpMethods`, `cosmetic`, `scriptlets`, `blockedElements`):

- `TieShieldsFilters.sys.mjs` — pure logic: cosmetic/scriptlet
  parsing and matching (##, #@#, procedural `:has-text`/`:has`/
  `:upward`/`:style`/`:remove`/`:remove-attr`/`:remove-class`/
  `:min-text-length`/`:matches-media`), a 14-entry scriptlet
  registry reimplemented from documented behaviour, debounce
  (param/base64/generic redirect shapes, sign-in redirectors
  excluded), de-AMP (cache, suffix, subdomain, parameters, plus
  canonical-link in the content child), copy-clean-link stripping,
  CNAME-cloaked tracker suffix matching, farbling seed derivation
  (session x eTLD+1 x surface x partition) and noise, element-picker
  selector generation. Unit-tested in
  `test/xpcshell/test_tieshields_filters.js`.
- `TieShieldsPhase2.sys.mjs` — parent half: in-memory session seed
  (never persisted), the `TieShields` JSWindowActor pair, filter
  subscriptions (https only, update-consent gated, 5-hour refresh;
  cosmetic/scriptlet rules enforced natively, network rules left to
  Tieblock/native engine so nothing double-blocks), custom filters
  and developer-mode custom scriptlets (`user-*.js`) from prefs,
  social-embed selectors, adblock-only mode, and CNAME uncloaking
  (suspend channel, resolve canonical name, cancel if cloaked;
  skipped behind any proxy/Tor; 3s cap, fail-open, 10-minute cache).
- `TieShieldsContentChild.sys.mjs` — content half, all frames:
  farbling wrappers via `Cu.exportFunction` on the page's own
  prototypes (canvas readback + toDataURL/toBlob on a copy, WebGL
  readPixels/vendor/renderer/parameter buckets/extension order,
  OfflineAudioContext + Analyser, font-check subset, hardware
  concurrency/device memory, screen depth, languages, media-device
  order, speech-voice subset, battery fixed values, pdfViewerEnabled),
  cosmetic style + procedural evaluation with mutation re-apply,
  scriptlet injection, de-AMP canonical, element picker.
- Panel: farbling per-method toggles in the fingerprinting details
  view, block-element picker, clear blocked elements, shred
  (clear site data + close tab), copy clean link.
- Settings: global toggles for farbling (now its own pref, not
  resistFingerprinting), cosmetic, scriptlets, CNAME, debounce,
  de-AMP, social embeds, adblock-only mode.
- Channel layer: debounce/de-AMP now use the full Filters logic
  with global toggles; Accept-Language reports only the top
  language when farbling is on; CNAME uncloaking runs for
  cloaked-looking first-party hosts (Standard) and all third-party
  hosts (Aggressive).

### Phase 2 honest limitations

- Farbling timing: the actor applies on DOMDocElementInserted plus
  an async config query, so a first-task fingerprint read can beat
  it. Native Fingerprinting Protection (on by default) covers
  canvas/font/hardware from the first read; farbling adds per-site
  variation after that. Closing the race needs a native
  (C++/StaticPrefs) seed path, which is not in this change.
- Screen size, timezone and user-agent are not farbled: size is
  layout-visible (FPP rounds the available area), and Brave's
  current standard mode does not farble UA/timezone either
  (PLAN.md section 1.9 left this unconfirmed; we match the
  documented standard surface).
- Font farbling covers `document.fonts.check()` enumeration;
  canvas-measureText font probing is only blunted by canvas noise
  and FPP font visibility, not eliminated.
- The scriptlet registry is the 14 most common scriptlets, not the
  full uBO/Brave library; unknown names are logged and counted as
  not applied, never faked. Tieblock still provides the full set.
- CNAME suffix list is a conservative seed set; subscription lists
  do not yet contribute CNAME suffixes (adblock-rust list format
  has no such section), and DNS-over-HTTPS resolver differences
  can change canonical-name results.
- Filter subscriptions are fetched and parsed but not yet cached
  to disk across restarts (re-fetched at startup, consent-gated),
  and there is no subscription management UI beyond the
  `tiefox.tieshields.filterSubscriptions` pref.
- Permission lifetime (expiring site permissions), ephemeral
  storage timing, unlinkable-bouncing/1PES and Request-OTR are
  not implemented: Gecko has no per-site storage-partition switch
  or permission-expiry UI hook reachable from this layer, and
  faking them in the panel would be a shell. Forgetful browsing
  (per-site, on tab close) and shred (immediate) are implemented.
- Not build-verified in this change (no build run, per task);
  JS syntax and the pure-logic unit tests were run, runtime
  behaviour in a built TieFox was not.
