# TieFox Japanese l10n overrides

Mozilla's Japanese translation (mozilla-l10n/firefox-l10n, `ja`) is fetched at
build time. This directory holds TieFox's corrections on top of it:
mistranslations, unnatural literal translations, untranslated NSS error
strings, and hard-coded "Firefox" mentions that must follow the brand.

- `overrides.json` — list of `{file, key, ja, reason, before}`.
  `file` is relative to the l10n checkout's `ja/` directory;
  `key` is a Fluent message id (or `message.attribute`) or a
  `.properties` key.
- `apply.py` — run by the build workflows right after fetching l10n:
  `python3 tiefox/l10n-ja-overrides/apply.py l10n`
  It fails the build if a key disappears upstream or a replacement drops a
  placeable, so l10n revision bumps cannot silently break strings.
- `check_missing.py` — run right after `apply.py`:
  `python3 tiefox/l10n-ja-overrides/check_missing.py l10n .`
  The direct ja build packages no en-US fallback, so a browser message
  without a ja counterpart renders as an empty label; this fails the
  build for the browser tree and warns for other trees. The workflows
  also assert the ja locale is inside the built `omni.ja`.

Audit report: see the project notes (JA-L10N-AUDIT.md). When bumping the
pinned firefox-l10n revision in the workflows, re-run apply.py against the
new checkout first and fix any reported keys.
