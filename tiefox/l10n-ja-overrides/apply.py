#!/usr/bin/env python3
"""Apply TieFox Japanese l10n overrides onto a firefox-l10n checkout.

Usage: python3 tiefox/l10n-ja-overrides/apply.py <l10n-base-dir>
  e.g. python3 tiefox/l10n-ja-overrides/apply.py l10n
Overrides live in overrides.json next to this script:
  [{"file": "browser/browser/appmenu.ftl", "key": "appmenu-...", "ja": "..."}]
`file` is relative to <l10n-base>/ja/. `key` may be "message" or
"message.attribute" for Fluent files.

Entries with "add": true append a whole new Fluent message (key is
the message id, "ja" is the full block including any indented
attributes). This is for TieFox-only strings that exist in the
en-US tree but not in Mozilla's ja checkout: the direct ja build
packages no en-US fallback locale, so without an added ja message
the label renders empty. An "add" entry whose key already exists
upstream is an error, so it cannot silently shadow a translation.

Fails (exit 1) if any override key is not found, or if the replacement
drops/adds a placeable ({ $var }, { -term }, %S style) compared with the
original string, so upstream l10n updates cannot silently break the build.

Fluent select expressions ({ $var -> ... }) must keep their variants on
separate lines in the "ja" value (embedded newlines + indentation): a
single-line selector is invalid Fluent and parses as junk, silently
dropping the message. Such overrides are rejected here.
"""
import json
import os
import re
import sys


def placeables(s):
    return sorted(
        re.findall(r"\{\s*\$[A-Za-z0-9_-]+", s)
        + re.findall(r"\{\s*-[A-Za-z0-9_-]+", s)
        + re.findall(r"%[0-9]*\$?[Sd]", s)
        + re.findall(r"data-l10n-name=\"[^\"]+\"", s)
    )


def apply_ftl(text, key, ja):
    lines = text.split("\n")
    if "." in key:
        msg, attr = key.split(".", 1)
    else:
        msg, attr = key, None
    start = None
    for i, line in enumerate(lines):
        if re.match(rf"^{re.escape(msg)}\s*=", line):
            start = i
            break
    if start is None:
        return None, None
    # end of message block: blank line or next unindented non-comment line
    end = start + 1
    while end < len(lines):
        line = lines[end]
        if line.strip() == "" or (line and not line[0] in " \t#"):
            break
        end += 1
    if attr is None:
        # value = first line + indented continuation lines that are not attrs
        vend = start + 1
        while vend < end and not re.match(r"^\s+\.[A-Za-z0-9_-]+\s*=", lines[vend]) and not lines[vend].startswith("#"):
            vend += 1
        old = " ".join(l.strip() for l in lines[start:vend])
        old = re.sub(rf"^{re.escape(msg)}\s*=\s?", "", old)
        lines[start:vend] = [f"{msg} = {ja}"]
        return "\n".join(lines), old
    for i in range(start + 1, end):
        if re.match(rf"^\s+\.{re.escape(attr)}\s*=", lines[i]):
            vend = i + 1
            while vend < end and not re.match(r"^\s+\.[A-Za-z0-9_-]+\s*=", lines[vend]) and not lines[vend].startswith("#"):
                vend += 1
            old = " ".join(l.strip() for l in lines[i:vend])
            old = re.sub(rf"^\.{re.escape(attr)}\s*=\s?", "", old)
            lines[i:vend] = [f"    .{attr} = {ja}"]
            return "\n".join(lines), old
    return None, None


def apply_properties(text, key, ja):
    lines = text.split("\n")
    for i, line in enumerate(lines):
        m = re.match(rf"^{re.escape(key)}\s*[=:]\s?(.*)$", line)
        if m:
            old = m.group(1)
            vend = i + 1
            while lines[vend - 1].endswith("\\") and vend < len(lines):
                old += lines[vend].strip()
                vend += 1
            lines[i:vend] = [f"{key} = {ja}"]
            return "\n".join(lines), old
    return None, None


def main():
    if len(sys.argv) != 2:
        print(__doc__)
        return 2
    base = os.path.join(sys.argv[1], "ja")
    here = os.path.dirname(os.path.abspath(__file__))
    overrides = json.load(open(os.path.join(here, "overrides.json"), encoding="utf-8"))
    by_file = {}
    for o in overrides:
        by_file.setdefault(o["file"], []).append(o)
    errors = []
    applied = 0
    for rel, items in sorted(by_file.items()):
        path = os.path.join(base, rel)
        if not os.path.exists(path):
            errors.append(f"missing file: {rel}")
            continue
        text = open(path, encoding="utf-8").read()
        for o in items:
            if o.get("add"):
                if not rel.endswith(".ftl"):
                    errors.append(f"add only supported for .ftl: {rel} :: {o['key']}")
                    continue
                if re.search(rf"^{re.escape(o['key'])}\s*=", text, re.M):
                    # Idempotent re-runs: if the existing block is
                    # exactly what we would add, it is already
                    # applied. A different upstream block is an
                    # error so we never shadow a real translation.
                    block = o["ja"].strip("\n")
                    if not block.startswith(o["key"]):
                        block = f"{o['key']} = {block}"
                    if block in text:
                        applied += 1
                        continue
                    errors.append(
                        f"add key already exists upstream, drop the add entry: {rel} :: {o['key']}"
                    )
                    continue
                if "->" in o["ja"] and "\n" not in o["ja"]:
                    errors.append(
                        f"single-line Fluent selector (invalid, variants need "
                        f"separate lines): {rel} :: {o['key']}"
                    )
                    continue
                block = o["ja"].strip("\n")
                if not block.startswith(o["key"]):
                    block = f"{o['key']} = {block}"
                text = text.rstrip("\n") + "\n\n" + block + "\n"
                applied += 1
                continue
            if rel.endswith(".ftl") and "->" in o["ja"] and "\n" not in o["ja"]:
                errors.append(
                    f"single-line Fluent selector (invalid, variants need "
                    f"separate lines): {rel} :: {o['key']}"
                )
                continue
            if rel.endswith(".ftl"):
                new_text, old = apply_ftl(text, o["key"], o["ja"])
            else:
                new_text, old = apply_properties(text, o["key"], o["ja"])
            if new_text is None:
                errors.append(f"key not found: {rel} :: {o['key']}")
                continue
            if o.get("before") and old is not None and o["before"] not in old and old not in o["before"]:
                # Upstream text moved since the override was written;
                # warn loudly (not fatal: "before" may record the
                # en-US source for untranslated strings).
                print(
                    f"WARNING before-mismatch: {rel} :: {o['key']}"
                )
            if placeables(old) != placeables(o["ja"]):
                # Brand terms may be introduced where upstream hard-coded
                # "Firefox"; anything else is a hard error.
                extra = [p for p in placeables(o["ja"]) if p not in placeables(old)]
                missing = [p for p in placeables(old) if p not in placeables(o["ja"])]
                if missing or any(not p.startswith("{ -") for p in extra):
                    errors.append(
                        f"placeable mismatch: {rel} :: {o['key']} old={placeables(old)} new={placeables(o['ja'])}"
                    )
                    continue
            text = new_text
            applied += 1
        with open(path, "w", encoding="utf-8", newline="\n") as f:
            f.write(text)
    print(f"ja l10n overrides applied: {applied}/{len(overrides)}")
    if errors:
        print("ERRORS:")
        for e in errors:
            print(" -", e)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
