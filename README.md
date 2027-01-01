# TieFox

TieFox is a privacy-first, highly customizable web browser based on
Mozilla Firefox ESR, with TieShields protection and the Tieblock Origin
content blocker built in.

- Homepage: https://tiefox.pages.dev
- License: MPL-2.0 (see LICENSE). The TieFox name and icon are
  protected; see TRADEMARKS.md. Attribution: see NOTICE.md.
- TieFox is not affiliated with Mozilla, Brave, or imput.
  It is based on Mozilla's open source code.

## Credits

TieFox is planned and directed by seasea1010. Most of the
implementation and build work is done with the extensive support of
AI (Muse). We say this up front, including on the welcome page.

## Branches

- `upstream-esr153`: pristine snapshot of Firefox ESR 153.x
  (one commit per point release).
- `main`: TieFox changes on top of the snapshot.

## Building

Windows (Phase 0 gate): run the "Build Windows" GitHub Actions
workflow, or locally with MozillaBuild + Visual Studio 2022:

    cp tiefox/mozconfig.windows .mozconfig
    ./mach bootstrap --application-choice=browser
    ./mach build
    ./mach package

macOS workflow is prepared (`.github/workflows/build-macos.yml`,
manual dispatch only) and will be enabled after the Windows gate.

## Releases and updates

Releases are cut with the **Release** workflow (soft draft, then
hard publish; see `tiefox/release/README.md`). There is no MAR
updater: TieFox checks a signed manifest at
https://tiefox.pages.dev/update-manifest.json (verified against the
pinned TieFox signing key) and links to the new installer.
Background checks only run after the welcome updates consent.
Signing policy: `tiefox/docs/UPDATE-AND-SIGNING.md`.
