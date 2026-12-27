#!/usr/bin/env python3
# TieFox Phase 1-A: Phase 0.1 branding hardening + Mozilla URL replacement
# + Firefox-compatible UA. Idempotent: safe to re-run on latest main.
# Does NOT touch MOZ_APP_ID (unique TieFox ID stays; built-in extension
# compat relaxation is a separate task).
import pathlib, re, struct, sys

ROOT = pathlib.Path.cwd()
changed = []

def read(p):
    return (ROOT / p).read_text(encoding="utf-8")

def write(p, t):
    fp = ROOT / p
    if fp.exists() and fp.read_text(encoding="utf-8", errors="ignore") == t:
        return
    fp.parent.mkdir(parents=True, exist_ok=True)
    fp.write_text(t, encoding="utf-8")
    changed.append(p)

def write_bytes(p, b):
    fp = ROOT / p
    if fp.exists() and fp.read_bytes() == b:
        return
    fp.parent.mkdir(parents=True, exist_ok=True)
    fp.write_bytes(b)
    changed.append(p)

# --- 1. confvars.sh: MOZ_APP_NAME=tiefox (line was absent in ESR153 tree) ---
p = "browser/confvars.sh"; t = read(p)
assert "MOZ_APP_ID" not in t
if re.search(r"^MOZ_APP_NAME=", t, re.M):
    t = re.sub(r"^MOZ_APP_NAME=.*$", "MOZ_APP_NAME=tiefox", t, flags=re.M)
else:
    t = t.rstrip("\n") + "\nMOZ_APP_NAME=tiefox\n"
write(p, t)

# --- 2. browser/moz.configure: Firefox-compatible UA name ---
# nsHttpHandler builds UA from MOZ_APP_UA_NAME; "Firefox" yields exactly
# "... Gecko/20100101 Firefox/<ver>" (no TieFox token), so sites such as
# Google serve the normal layout instead of the simplified one.
p = "browser/moz.configure"; t = read(p)
if "MOZ_APP_UA_NAME" not in t:
    anchor = 'imply_option("MOZ_APP_ID"'
    i = t.index(anchor); j = t.index("\n", i) + 1
    t = (t[:j]
         + '# TieFox: present a Firefox-compatible UA token for web compat\n'
         + 'imply_option("MOZ_APP_UA_NAME", "Firefox")\n'
         + t[j:])
write(p, t)

# --- 3. branding configure.sh ---
write("browser/branding/tiefox/configure.sh",
      "MOZ_APP_DISPLAYNAME=TieFox\n"
      "MOZ_APP_REMOTINGNAME=tiefox\n"
      "MOZ_MACBUNDLE_ID=org.seasea.tiefox\n"
      "MOZ_DISTRIBUTION_ID=org.seasea\n")

# --- 4. branding.nsi: fix broken https://www.seasea1010 URLs ---
p = "browser/branding/tiefox/branding.nsi"; t = read(p)
t = t.replace("http://seasea1010/MPL/2.0/", "http://mozilla.org/MPL/2.0/")
subs = {
    "BrandFullNameInternal": "TieFox",
    "BrandFullName": "TieFox",
    "CompanyName": "seasea1010",
    "URLInfoAbout": "https://tiefox.pages.dev",
    "URLUpdateInfo": "https://tiefox.pages.dev/download/",
    "HelpLink": "https://tiefox.pages.dev/support/",
    "URLStubDownloadX86": "https://tiefox.pages.dev/download/",
    "URLStubDownloadAMD64": "https://tiefox.pages.dev/download/",
    "URLStubDownloadAArch64": "https://tiefox.pages.dev/download/",
    "URLManualDownload": "https://tiefox.pages.dev/download/",
    "URLSystemRequirements": "https://tiefox.pages.dev/system-requirements/",
}
for k, v in subs.items():
    t, n = re.subn(r'(!define\s+' + k + r'\s+)"[^"]*"', r'\1"' + v + '"', t)
    if n == 0 and k in ("URLUpdateInfo",):
        t = re.sub(r'(!define\s+HelpLink\s+"[^"]*"\n)',
                   r'\1!define URLUpdateInfo         "' + v + '"\n', t, count=1)
assert "seasea1010/" not in t.replace("CompanyName", ""), "broken host left in branding.nsi"
assert "www.seasea1010" not in t and "support.seasea1010" not in t
assert "tiefox.pages.dev" in t
write(p, t)

# --- 5. Japanese brand strings + jar.mn locale parameterisation ---
ja = "browser/branding/tiefox/locales/ja"
write(ja + "/brand.ftl",
      "-brand-shorter-name = TieFox\n-brand-short-name = TieFox\n"
      "-brand-shortcut-name = TieFox\n-brand-full-name = TieFox\n"
      "-brand-product-name = TieFox\n-vendor-short-name = seasea1010\n"
      'trademarkInfo = { "TieFoxはMozillaとは関係ありません。'
      'Mozillaのオープンソースコードを基にしています。" }\n')
write(ja + "/brand.properties",
      "brandShorterName=TieFox\nbrandShortName=TieFox\nbrandFullName=TieFox\n")
p = "browser/branding/tiefox/locales/jar.mn"; t = read(p)
t = t.replace("(en-US/**/*.ftl)", "(@AB_CD@/**/*.ftl)")
t = t.replace("(en-US/brand.properties)", "(@AB_CD@/brand.properties)")
t = t.replace("# Unofficial branding only exists in en-US\n",
              "# TieFox branding exists in en-US and ja\n")
write(p, t)

# --- 6. Default prefs (branding pref file) ---
write("browser/branding/tiefox/pref/firefox-branding.js", '''/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// TieFox default prefs (Phase 0.1 + Phase 1-A): no Mozilla phone-home,
// support/update URLs point at the TieFox site, Firefox-compatible UA.
pref("startup.homepage_override_url", "");
pref("startup.homepage_welcome_url", "");
pref("startup.homepage_welcome_url.additional", "");
pref("browser.startup.homepage", "about:home");
pref("app.update.url", "https://tiefox.pages.dev/update.xml");
pref("app.update.url.manual", "https://tiefox.pages.dev/download/");
pref("app.update.url.details", "https://tiefox.pages.dev/download/");
pref("app.update.auto", false);
pref("app.update.interval", 86400);
pref("app.support.baseURL", "https://tiefox.pages.dev/support/");
pref("app.feedback.baseURL", "https://tiefox.pages.dev/feedback/");
pref("general.useragent.compatMode.firefox", true);
pref("datareporting.healthreport.uploadEnabled", false);
pref("datareporting.policy.dataSubmissionEnabled", false);
pref("datareporting.policy.firstRunURL", "https://tiefox.pages.dev/privacy/");
pref("datareporting.healthreport.infoURL", "https://tiefox.pages.dev/privacy/");
pref("toolkit.telemetry.enabled", false);
pref("toolkit.telemetry.unified", false);
pref("toolkit.telemetry.archive.enabled", false);
pref("toolkit.telemetry.server", "");
pref("browser.ping-centre.telemetry", false);
pref("app.normandy.enabled", false);
pref("app.normandy.api_url", "");
pref("app.shield.optoutstudies.enabled", false);
pref("extensions.pocket.enabled", false);
pref("extensions.systemAddon.update.enabled", false);
pref("browser.newtabpage.activity-stream.showSponsored", false);
pref("browser.newtabpage.activity-stream.showSponsoredTopSites", false);
pref("browser.newtabpage.activity-stream.feeds.section.topstories", false);
pref("browser.urlbar.suggest.quicksuggest.sponsored", false);
pref("browser.topsites.contile.endpoint", "");
pref("browser.partnerlink.attributionURL", "");
pref("browser.newtabpage.activity-stream.unifiedAds.endpoint", "");
pref("browser.search.update", false);
pref("browser.region.update.enabled", false);
pref("extensions.getAddons.cache.enabled", false);
pref("extensions.htmlaboutaddons.recommendations.enabled", false);
pref("browser.discovery.enabled", false);
pref("browser.uitour.enabled", false);
pref("browser.messaging-system.whatsNewPanel.enabled", false);
pref("network.captive-portal-service.enabled", false);
pref("network.connectivity-service.enabled", false);
pref("signon.rememberSignons", false);
pref("toolkit.legacyUserProfileCustomizations.stylesheets", true);
pref("devtools.selfxss.count", 5);
''')

# --- 7. firefox.js: user-facing Mozilla URLs -> tiefox.pages.dev ---
# (edited directly because defaults/preferences load order would let
#  firefox.js override the branding pref file for the same pref names.
#  Functional Mozilla service endpoints -- AMO, Sync accounts, extension
#  update checks, Monitor/Relay/VPN -- intentionally stay: they are
#  Mozilla services, covered by the "More from" disclaimer.)
p = "browser/app/profile/firefox.js"; t = read(p)
url_prefs = {
    "app.support.baseURL": "https://tiefox.pages.dev/support/",
    "app.feedback.baseURL": "https://tiefox.pages.dev/feedback/",
    "identity.sendtabpromo.url": "https://tiefox.pages.dev/support/send-tab",
    "identity.sendtab.deviceissues.url": "https://tiefox.pages.dev/support/send-tab",
    "identity.mobilepromo.android": "https://tiefox.pages.dev/",
    "identity.mobilepromo.ios": "https://tiefox.pages.dev/",
    "browser.uitour.url": "https://tiefox.pages.dev/tour/",
    "extensions.recommendations.privacyPolicyUrl": "https://tiefox.pages.dev/privacy/",
    "extensions.recommendations.themeRecommendationUrl": "https://tiefox.pages.dev/themes/",
    "browser.geolocation.warning.infoURL": "https://tiefox.pages.dev/support/geolocation/",
    "browser.xr.warning.infoURL": "https://tiefox.pages.dev/support/xr/",
    "browser.lna.warning.infoURL": "https://tiefox.pages.dev/support/local-network-permissions/",
    "app.normandy.shieldLearnMoreUrl": "https://tiefox.pages.dev/support/studies/",
    "browser.smartwindow.firstrun.explainerURL": "https://tiefox.pages.dev/support/smart-window/",
    "browser.contentblocking.report.lockwise.how_it_works.url": "https://tiefox.pages.dev/support/password-manager-report/",
    "browser.contentblocking.report.social.url": "https://tiefox.pages.dev/support/protection-report/",
    "browser.contentblocking.report.cookie.url": "https://tiefox.pages.dev/support/protection-report/",
    "browser.contentblocking.report.tracker.url": "https://tiefox.pages.dev/support/protection-report/",
    "browser.contentblocking.report.fingerprinter.url": "https://tiefox.pages.dev/support/protection-report/",
    "browser.contentblocking.report.cryptominer.url": "https://tiefox.pages.dev/support/protection-report/",
    "breakpad.reportURL": "https://tiefox.pages.dev/crash-report/",
    "extensions.systemAddon.update.url": "https://tiefox.pages.dev/system-addons/update.xml",
}
for name, url in url_prefs.items():
    t, n = re.subn(r'(pref\("' + re.escape(name) + r'",\s*)"[^"]*"',
                   r'\1"' + url + '"', t)
    print("firefox.js", name, "replaced", n)
t, n = re.subn(r'(pref\("browser\.backup\.template\.fallback-download\.[a-z]+",\s*)"[^"]*"',
               r'\1"https://tiefox.pages.dev/download/"', t)
print("firefox.js backup fallback-download replaced", n)
write(p, t)

# --- 8. About dialog terms/privacy links -> TieFox site ---
# (Mozilla community/donate links keep pointing at Mozilla: their link
#  text is about Mozilla itself.)
p = "browser/base/content/aboutDialog.xhtml"; t = read(p)
t = t.replace("https://www.mozilla.org/about/legal/terms/firefox/",
              "https://tiefox.pages.dev/terms/")
t = re.sub(r"https://www\.mozilla\.org/privacy/firefox/\?[^\" ]*",
           "https://tiefox.pages.dev/privacy/", t)
write(p, t)

# --- 9. "More from Mozilla" disclaimer ---
p = "browser/components/preferences/moreFromMozilla.inc.xhtml"; t = read(p)
if "tiefox-more-from-disclaimer" not in t:
    anchor = '<p class="subtitle description-deemphasized" data-l10n-id="more-from-moz-subtitle"/>'
    assert anchor in t, "moreFromMozilla subtitle anchor not found"
    note = (anchor + '\n'
            '    <p id="tiefox-more-from-disclaimer" class="description-deemphasized">'
            'これらはMozillaのサービスです。TieFox／seasea1010とは関係ありません。'
            ' (These are Mozilla services and are not affiliated with TieFox / seasea1010.)</p>')
    t = t.replace(anchor, note, 1)
write(p, t)

# --- 10. mozconfigs: remoting name, distribution id, UA name, telemetry ---
for p in ("tiefox/mozconfig.windows", "tiefox/mozconfig.macos"):
    t = read(p)
    for line in ("export MOZ_APP_UA_NAME=Firefox",
                 "export MOZ_APP_REMOTINGNAME=tiefox",
                 "ac_add_options --with-distribution-id=org.seasea",
                 "unset MOZ_TELEMETRY_REPORTING"):
        if line not in t:
            t = t.rstrip("\n") + "\n" + line + "\n"
    write(p, t)

# --- 11. macOS icns from shield-fox PNGs (was unofficial icns) ---
b = ROOT / "browser/branding/tiefox"
entries = [(b"icp4", "default16.png"), (b"icp5", "default32.png"),
           (b"ic07", "default128.png"), (b"ic08", "default256.png"),
           (b"ic11", "default32.png"), (b"ic12", "default64.png"),
           (b"ic13", "default256.png")]
body = b""
for typ, name in entries:
    data = (b / name).read_bytes()
    body += typ + struct.pack(">I", len(data) + 8) + data
icns = b"icns" + struct.pack(">I", len(body) + 8) + body
for name in ("firefox.icns", "document.icns", "disk.icns"):
    write_bytes("browser/branding/tiefox/" + name, icns)
if (b / "document.ico").exists() and (b / "firefox.ico").exists():
    write_bytes("browser/branding/tiefox/document.ico",
                (b / "firefox.ico").read_bytes())

# --- 12. README: Tieblock is not built in yet ---
p = "README.md"; t = read(p)
t = t.replace("with TieShields protection and the Tieblock Origin\ncontent blocker built in.",
              "with TieShields protection. The Tieblock Origin content\nblocker will be built in (Phase 1).")
write(p, t)

# --- 13. Build workflows: ja brand not overwritten, installer-only artifact ---
for p, obj, ext, setup in (
        (".github/workflows/build-windows.yml", "obj-tiefox-win64", "exe", "TieFox-Setup-$VER.exe"),
        (".github/workflows/build-macos.yml", "obj-tiefox-macos", "dmg", "TieFox-$VER.dmg")):
    t = read(p)
    # do not clobber in-tree ja brand strings with en-US copies
    if "[ -f browser/branding/tiefox/locales/ja/brand.ftl ]" not in t:
        t = t.replace("cp -r browser/branding/tiefox/locales/en-US browser/branding/tiefox/locales/ja",
                      "[ -f browser/branding/tiefox/locales/ja/brand.ftl ] || cp -r browser/branding/tiefox/locales/en-US browser/branding/tiefox/locales/ja")
    # rename package output to the TieFox installer name
    rename = ('VER=$(cat browser/config/version.txt); '
              f'for f in {obj}/dist/*.{ext}; do [ -e "$f" ] && mv "$f" "{obj}/dist/{setup}"; done; '
              f'ls -lh {obj}/dist/TieFox-*.{ext}')
    if "TieFox-$VER" not in t and "TieFox-Setup-$VER" not in t:
        t = re.sub(r"ls -lh " + re.escape(obj) + r"/dist/\*\.(?:zip|dmg)[^\n]*",
                   rename.replace("\\", "\\\\"), t, count=1)
    # artifact: installer only
    t = t.replace(f"{obj}/dist/*.{ext}\n", f"{obj}/dist/TieFox-*.{ext}\n")
    t = re.sub(r"\s+" + re.escape(obj) + r"/dist/\*\.tar\.\*\n", "\n", t)
    write(p, t)
    print(p, "TieFox-Setup/TieFox-$VER present:", "TieFox-" in read(p))

print("CHANGED:", len(changed))
for c in changed:
    print(" -", c)
