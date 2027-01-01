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
       [--strict-all] [--fail-untranslated]
Run AFTER apply.py so "add" overrides are present in the ja checkout.

--strict-all makes every mapped tree blocking (release gate; the
default only blocks the browser tree so pre-existing upstream gaps
elsewhere stay visible as warnings). Possibly-untranslated messages
(ja value identical to en-US and containing letters) are always
counted and sampled; --fail-untranslated makes them blocking too.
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
    """Return ({message_id: {attribute, ...}}, [duplicate_ids], values).

    values maps message_id (and message_id.attribute) to the first
    line of its value, for possibly-untranslated detection.

    Attributes matter: a ja message that exists but lacks the
    .label/.title attribute the UI asks for renders just as empty
    as a missing message, and a duplicated id makes Fluent reject
    the whole file. Raises OSError/UnicodeDecodeError so an
    unreadable reference file cannot silently pass as "no keys".
    """
    messages = {}
    duplicates = []
    values = {}
    current = None
    with open(path, encoding="utf-8") as fh:
        for line in fh:
            m = MESSAGE_RE.match(line)
            if m:
                current = m.group(1)
                if current in messages:
                    duplicates.append(current)
                messages.setdefault(current, set())
                values.setdefault(current, line.split("=", 1)[1].strip())
                continue
            a = ATTRIBUTE_RE.match(line)
            if a and current is not None:
                messages[current].add(a.group(1))
                values.setdefault(
                    current + "." + a.group(1),
                    line.split("=", 1)[1].strip())
    return messages, duplicates, values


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
    flags = [a for a in sys.argv[1:] if a.startswith("--")]
    positional = [a for a in sys.argv[1:] if not a.startswith("--")]
    unknown = [f for f in flags
               if f not in ("--strict-all", "--fail-untranslated")]
    if unknown or not positional:
        print(__doc__)
        return 2
    strict_all = "--strict-all" in flags
    fail_untranslated = "--fail-untranslated" in flags
    l10n_base = positional[0]
    repo = positional[1] if len(positional) > 1 else "."
    ja_base = os.path.join(l10n_base, "ja")
    errors = []
    warnings = []
    untranslated = []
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
                sink = errors if (strict or strict_all) else warnings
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
                    ref_msgs, _, ref_values = parse_fluent(ref_path)
                    ja_msgs, ja_dups, ja_values = parse_fluent(ja_path)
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
                for key in sorted(set(ref_values) & set(ja_values)):
                    en_value = ref_values[key]
                    # Identical value with real letters is almost
                    # certainly untranslated; pure placeholders,
                    # numbers and brand names are not flagged.
                    if (en_value and en_value == ja_values[key]
                            and re.search(r"[A-Za-z]{3,}", en_value)
                            and "{" not in en_value):
                        untranslated.append(
                            f"possibly untranslated: {ja_rel}/{rel} :: {key}")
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
                ref_msgs, _, _ = parse_fluent(brand_en)
                ja_msgs, ja_dups, _ = parse_fluent(brand_ja)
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
    print(f"ja l10n missing check: {checked} en-US .ftl files checked, "
          f"{len(errors)} errors, {len(warnings)} warnings, "
          f"{len(untranslated)} possibly untranslated")
    if checked == 0:
        print("ERROR: no en-US .ftl files were checked; refusing to pass")
        return 1
    for warning in warnings[:50]:
        print("WARNING", warning)
    if len(warnings) > 50:
        print(f"WARNING ... and {len(warnings) - 50} more (non-browser trees)")
    for item in untranslated[:20]:
        print("UNTRANSLATED?", item)
    if len(untranslated) > 20:
        print(f"UNTRANSLATED? ... and {len(untranslated) - 20} more")
    if fail_untranslated and untranslated:
        errors.extend(untranslated)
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
