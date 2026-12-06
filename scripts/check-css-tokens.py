#!/usr/bin/env python3
"""Measure how far the web styles follow design-system/MASTER.md.

Counts hard-coded design values in apps/web CSS (colours, font sizes, radii,
shadows, breakpoints, long override selectors) and checks the contrast of the
text/background token pairs defined in tokens.css.

Usage:
  python3 scripts/check-css-tokens.py              # report
  python3 scripts/check-css-tokens.py --json       # machine-readable report
  python3 scripts/check-css-tokens.py --max hex=1243 --max deep=552
                                                   # fail when a count grows

Standard library only (Python 3.9+).
"""
import argparse
import collections
import json
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "apps", "web", "src")
TOKENS = os.path.join(SRC, "app", "tokens.css")

# Text/background pairs that must stay readable (MASTER.md section 3.1).
CONTRAST_PAIRS = [
    ("--color-ink-900", "--color-surface", 4.5),
    ("--color-ink-900", "--color-canvas", 4.5),
    ("--color-ink-700", "--color-surface", 4.5),
    ("--color-ink-600", "--color-surface", 4.5),
    ("--color-ink-600", "--color-surface-subtle", 4.5),
    ("--color-ink-500", "--color-surface", 4.5),
    ("--color-ink-500", "--color-canvas", 4.5),
    ("--color-ink-500", "--color-surface-subtle", 4.5),
    ("--color-border-control", "--color-surface", 3.0),
    ("--color-primary-600", "--color-surface", 4.5),
    ("--color-on-primary", "--color-primary-600", 4.5),
    ("--color-on-primary", "--color-primary-700", 4.5),
    ("--color-primary-700", "--color-primary-50", 4.5),
    ("--color-success-fg", "--color-success-bg", 4.5),
    ("--color-warning-fg", "--color-warning-bg", 4.5),
    ("--color-danger-fg", "--color-danger-bg", 4.5),
    ("--color-info-fg", "--color-info-bg", 4.5),
    ("--color-neutral-fg", "--color-neutral-bg", 4.5),
    ("--color-on-primary", "--color-danger-solid", 4.5),
    ("--color-on-primary", "--color-navy-900", 4.5),
    ("--color-sidebar-text", "--color-navy-900", 4.5),
    ("--color-sidebar-muted", "--color-navy-900", 4.5),
    ("--color-on-dark", "--color-navy-800", 4.5),
    ("--color-on-dark-muted", "--color-navy-800", 4.5),
    ("--color-on-dark", "--color-navy-700", 4.5),
    ("--color-warning-fg", "--color-surface", 4.5),
    ("--color-danger-fg", "--color-surface", 4.5),
]

FONT_SCALE = {"12px", "13px", "14px", "16px", "18px", "22px", "26px", "32px"}


def css_files():
    for directory, _, names in os.walk(SRC):
        if "node_modules" in directory:
            continue
        for name in names:
            if name.endswith(".css"):
                yield os.path.join(directory, name)


def strip_comments(text):
    return re.sub(r"/\*.*?\*/", "", text, flags=re.S)


def luminance(hex_value):
    value = hex_value.lstrip("#")
    if len(value) == 3:
        value = "".join(c * 2 for c in value)
    channels = [int(value[i : i + 2], 16) / 255 for i in (0, 2, 4)]
    linear = [c / 12.92 if c <= 0.03928 else ((c + 0.055) / 1.055) ** 2.4 for c in channels]
    return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2]


def contrast(a, b):
    high, low = sorted((luminance(a), luminance(b)), reverse=True)
    return (high + 0.05) / (low + 0.05)


def token_values():
    if not os.path.exists(TOKENS):
        return {}
    text = strip_comments(open(TOKENS, encoding="utf-8").read())
    raw = dict(re.findall(r"(--[\w-]+)\s*:\s*([^;]+);", text))

    def resolve(name, depth=0):
        value = raw.get(name, "").strip()
        match = re.fullmatch(r"var\((--[\w-]+)\)", value)
        if match and depth < 10:
            return resolve(match.group(1), depth + 1)
        return value

    return {name: resolve(name) for name in raw}


def measure():
    per_file = {}
    totals = collections.Counter()
    distinct = {key: collections.Counter() for key in ("hex", "font", "radius", "shadow", "media")}
    for path in sorted(css_files()):
        rel = os.path.relpath(path, ROOT)
        text = strip_comments(open(path, encoding="utf-8").read())
        is_tokens = os.path.abspath(path) == TOKENS
        hexes = [] if is_tokens else re.findall(r"#[0-9a-fA-F]{3,8}\b", text)
        fonts = [v.strip() for v in re.findall(r"font-size\s*:\s*([^;}]+)", text)]
        off_scale = [v for v in fonts if not v.startswith("var(") and v not in FONT_SCALE and v not in ("inherit", "0", "100%", "1em")]
        radii = [v.strip() for v in re.findall(r"border-radius\s*:\s*([^;}]+)", text)
                 if "var(" not in v and not re.fullmatch(r"\s*(0|50%|inherit)\s*", v)]
        shadows = [v.strip() for v in re.findall(r"box-shadow\s*:\s*([^;}]+)", text) if "var(" not in v and v.strip() != "none"]
        media = [re.sub(r"\s+", " ", v.strip()) for v in re.findall(r"@media([^{]+)", text)]
        deep = len(re.findall(r"body(?:\.refined-workspace)?\s+\.workspace\s+main\.content", text))
        counts = {
            "lines": text.count("\n"),
            "hex": len(hexes),
            "font_off_scale": len(off_scale),
            "radius_literal": len(radii),
            "shadow_literal": len(shadows),
            "important": len(re.findall(r"!important", text)),
            "deep": deep,
        }
        per_file[rel] = counts
        totals.update(counts)
        distinct["hex"].update(h.lower() for h in hexes)
        distinct["font"].update(off_scale)
        distinct["radius"].update(radii)
        distinct["shadow"].update(shadows)
        distinct["media"].update(media)
    return per_file, totals, {k: len(v) for k, v in distinct.items()}


def check_contrast(tokens):
    results = []
    for fg, bg, minimum in CONTRAST_PAIRS:
        a, b = tokens.get(fg), tokens.get(bg)
        if not (a and b and re.fullmatch(r"#[0-9a-fA-F]{6}", a) and re.fullmatch(r"#[0-9a-fA-F]{6}", b)):
            results.append({"pair": f"{fg} on {bg}", "ratio": None, "minimum": minimum, "ok": False, "note": "token missing"})
            continue
        ratio = contrast(a, b)
        results.append({"pair": f"{fg} on {bg}", "ratio": round(ratio, 2), "minimum": minimum, "ok": ratio >= minimum})
    return results


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--json", action="store_true")
    parser.add_argument("--max", action="append", default=[], metavar="KEY=N", help="fail if a total exceeds N (keys: hex, font_off_scale, radius_literal, shadow_literal, important, deep)")
    args = parser.parse_args()

    per_file, totals, distinct = measure()
    tokens = token_values()
    contrast_results = check_contrast(tokens) if tokens else []
    report = {"totals": dict(totals), "distinct": distinct, "files": per_file, "contrast": contrast_results}

    failures = []
    for item in args.max:
        key, _, limit = item.partition("=")
        if totals.get(key, 0) > int(limit):
            failures.append(f"{key}={totals.get(key, 0)} exceeds {limit}")
    failures += [f"contrast {r['pair']} {r['ratio']} < {r['minimum']}" for r in contrast_results if not r["ok"]]

    if args.json:
        print(json.dumps(report, ensure_ascii=False, indent=1))
    else:
        width = max(len(name) for name in per_file)
        keys = ["lines", "hex", "font_off_scale", "radius_literal", "shadow_literal", "important", "deep"]
        print("file".ljust(width), *[k[:9].rjust(9) for k in keys])
        for name, counts in per_file.items():
            print(name.ljust(width), *[str(counts[k]).rjust(9) for k in keys])
        print("TOTAL".ljust(width), *[str(totals[k]).rjust(9) for k in keys])
        print("distinct:", ", ".join(f"{k}={v}" for k, v in distinct.items()))
        if contrast_results:
            print("contrast:")
            for r in contrast_results:
                mark = "ok " if r["ok"] else "LOW"
                print(f"  {mark} {r['pair']}: {r['ratio']} (min {r['minimum']})")
        else:
            print("contrast: tokens.css not found")
    for failure in failures:
        print("FAIL", failure, file=sys.stderr)
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
