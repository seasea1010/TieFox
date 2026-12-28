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

MESSAGE_RE = re.compile(r"^(-?[A-Za-z][A-Za-z0-9_-]*)\s*=")
ATTRIBUTE_RE = re.compile(r"^\s+\.([A-Za-z][A-Za-z0-9_-]*)\s*=")
PROPERTY_RE = re.compile(r"^([^\s=:#!][^=:\s]*)\s*[=:]", re.M)
ENTITY_RE = re.compile(r"<!ENTITY\s+([A-Za-z][A-Za-z0-9_.-]*)\s", re.M)


def parse_fluent(path):
    """Return ({message_id: {attribute, ...}}, [duplicate_ids]).

    Attributes matter: a ja message that exists but lacks the
    .label/.title attribute the UI asks for renders just as empty
    as a missing message, and a duplicated id makes Fluent reject
    the whole file. Raises OSError/UnicodeDecodeError so an
    unreadable reference file cannot silently pass as "no keys".
    """
    messages = {}
    duplicates = []
    current = None
    with open(path, encoding="utf-8") as fh:
        for line in fh:
            m = MESSAGE_RE.match(line)
            if m:
                current = m.group(1)
                if current in messages:
                    duplicates.append(current)
                messages.setdefault(current, set())
                continue
            a = ATTRIBUTE_RE.match(line)
            if a and current is not None:
                messages[current].add(a.group(1))
    return messages, duplicates


def plain_keys(path, pattern):
    try:
        text = open(path, encoding="utf-8", errors="replace").read()
    except OSError:
        return set()
    return set(pattern.findall(text))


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
    # A wrong l10n-base / repo-root must fail, not pass vacuously
    # with zero files checked.
    if not os.path.isdir(ja_base):
        print(f"ERROR: ja l10n checkout not found: {ja_base}")
        return 1
    if not os.path.isdir(os.path.join(repo, MAPPINGS[0][0])):
        print(f"ERROR: en-US reference not found under repo root: {repo}")
        return 1
    for reference, ja_rel, strict in MAPPINGS:
        ref_dir = os.path.join(repo, reference)
        if not os.path.isdir(ref_dir):
            continue
        for root, _dirs, files in os.walk(ref_dir):
            for name in sorted(files):
                ref_path = os.path.join(root, name)
                rel = os.path.relpath(ref_path, ref_dir)
                ja_path = os.path.join(ja_base, ja_rel, rel)
                sink = errors if strict else warnings
                if name.endswith((".properties", ".dtd")):
                    # Not Fluent, but the same no-fallback packaging
                    # applies; report as warnings so pre-existing
                    # upstream gaps stay visible without blocking.
                    pattern = PROPERTY_RE if name.endswith(".properties") else ENTITY_RE
                    if not os.path.exists(ja_path):
                        warnings.append(f"missing ja file: {ja_rel}/{rel}")
                        continue
                    for key in sorted(plain_keys(ref_path, pattern) - plain_keys(ja_path, pattern)):
                        warnings.append(f"missing ja key: {ja_rel}/{rel} :: {key}")
                    continue
                if not name.endswith(".ftl"):
                    continue
                checked += 1
                if not os.path.exists(ja_path):
                    sink.append(f"missing ja file: {ja_rel}/{rel}")
                    continue
                try:
                    ref_msgs, _ = parse_fluent(ref_path)
                    ja_msgs, ja_dups = parse_fluent(ja_path)
                except (OSError, UnicodeDecodeError) as e:
                    sink.append(f"unreadable ftl: {ja_rel}/{rel} :: {e}")
                    continue
                for key in sorted(set(ref_msgs) - set(ja_msgs)):
                    sink.append(f"missing ja message: {ja_rel}/{rel} :: {key}")
                for key in sorted(set(ref_msgs) & set(ja_msgs)):
                    for attr in sorted(ref_msgs[key] - ja_msgs[key]):
                        sink.append(
                            f"missing ja attribute: {ja_rel}/{rel} :: {key}.{attr}"
                        )
                for key in sorted(set(ja_dups)):
                    sink.append(f"duplicate ja message: {ja_rel}/{rel} :: {key}")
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
            try:
                ref_msgs, _ = parse_fluent(brand_en)
                ja_msgs, ja_dups = parse_fluent(brand_ja)
            except (OSError, UnicodeDecodeError) as e:
                errors.append(f"unreadable ftl: branding brand.ftl :: {e}")
            else:
                for key in sorted(set(ref_msgs) - set(ja_msgs)):
                    errors.append(f"missing ja message: branding brand.ftl :: {key}")
                for key in sorted(set(ref_msgs) & set(ja_msgs)):
                    for attr in sorted(ref_msgs[key] - ja_msgs[key]):
                        errors.append(
                            f"missing ja attribute: branding brand.ftl :: {key}.{attr}"
                        )
                for key in sorted(set(ja_dups)):
                    errors.append(f"duplicate ja message: branding brand.ftl :: {key}")
    print(f"ja l10n missing check: {checked} en-US .ftl files checked")
    if checked == 0:
        print("ERROR: no en-US .ftl files were checked; refusing to pass")
        return 1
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
