#!/usr/bin/env python3
"""Fail if en-US Fluent messages have no ja counterpart.

The direct ja build packages no en-US fallback locale, so a message
that exists in en-US but not in the ja checkout (and is not added by
overrides.json) renders as an empty label. apply.py only checks the
keys it rewrites; this checks the whole browser tree, which is the
surface verified empty-label-free, and reports other trees as
warnings so pre-existing upstream gaps there stay visible without
blocking the build.

Usage: python3 tiefox/l10n-ja-overrides/check_missing.py <l10n-base> [repo-root]
Run AFTER apply.py so "add" overrides are present in the ja checkout.
"""
import os
import re
import sys

# en-US reference dir -> ja checkout dir (relative to <l10n-base>/ja),
# from the l10n.toml path mappings.
MAPPINGS = [
    # (reference, ja, strict)
    ("browser/locales/en-US", "browser", True),
    ("toolkit/locales/en-US", "toolkit", False),
    ("dom/locales/en-US", "dom", False),
    ("netwerk/locales/en-US", "netwerk", False),
    ("security/manager/locales/en-US", "security/manager", False),
    ("devtools/client/locales/en-US", "devtools/client", False),
    ("devtools/startup/locales/en-US", "devtools/startup", False),
    ("devtools/shared/locales/en-US", "devtools/shared", False),
]

MESSAGE_RE = re.compile(r"^(-?[A-Za-z][A-Za-z0-9_-]*)\s*=", re.M)


def message_ids(path):
    try:
        text = open(path, encoding="utf-8").read()
    except (OSError, UnicodeDecodeError):
        return set()
    return set(MESSAGE_RE.findall(text))


def main():
    if len(sys.argv) < 2:
        print(__doc__)
        return 2
    l10n_base = sys.argv[1]
    repo = sys.argv[2] if len(sys.argv) > 2 else "."
    ja_base = os.path.join(l10n_base, "ja")
    errors = []
    warnings = []
    checked = 0
    for reference, ja_rel, strict in MAPPINGS:
        ref_dir = os.path.join(repo, reference)
        if not os.path.isdir(ref_dir):
            continue
        for root, _dirs, files in os.walk(ref_dir):
            for name in sorted(files):
                if not name.endswith(".ftl"):
                    continue
                ref_path = os.path.join(root, name)
                rel = os.path.relpath(ref_path, ref_dir)
                ja_path = os.path.join(ja_base, ja_rel, rel)
                checked += 1
                sink = errors if strict else warnings
                if not os.path.exists(ja_path):
                    sink.append(f"missing ja file: {ja_rel}/{rel}")
                    continue
                missing = message_ids(ref_path) - message_ids(ja_path)
                for key in sorted(missing):
                    sink.append(f"missing ja message: {ja_rel}/{rel} :: {key}")
    # Branding locale lives in this repo, not the l10n checkout.
    brand_en = os.path.join(
        repo, "browser/branding/tiefox/locales/en-US/brand.ftl"
    )
    brand_ja = os.path.join(
        repo, "browser/branding/tiefox/locales/ja/brand.ftl"
    )
    if os.path.exists(brand_en):
        checked += 1
        if not os.path.exists(brand_ja):
            errors.append("missing ja file: branding/tiefox/brand.ftl")
        else:
            for key in sorted(message_ids(brand_en) - message_ids(brand_ja)):
                errors.append(f"missing ja message: branding brand.ftl :: {key}")
    print(f"ja l10n missing check: {checked} en-US .ftl files checked")
    for warning in warnings[:50]:
        print("WARNING", warning)
    if len(warnings) > 50:
        print(f"WARNING ... and {len(warnings) - 50} more (non-browser trees)")
    if errors:
        print("ERRORS (these would render as empty labels):")
        for error in errors:
            print(" -", error)
        print(
            "Add the message to overrides.json with \"add\": true "
            "(see README.md) or translate it upstream."
        )
        return 1
    print("ja l10n missing check: browser tree complete")
    return 0


if __name__ == "__main__":
    sys.exit(main())
