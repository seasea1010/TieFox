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
