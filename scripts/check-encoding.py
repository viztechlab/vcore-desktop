#!/usr/bin/env python3
"""Text-encoding lint for the VCORE Cowork Desktop repo.

Catches the ways Windows editors corrupt source files:
  * invalid UTF-8 bytes
  * mojibake (UTF-8 mis-decoded as cp1252/latin-1, e.g. "â€”", "Ã©", "â€™")
  * C1 control characters (U+0080..U+009F) and U+FFFD replacement chars
  * UTF-8 BOM
  * CRLF line endings in LF files (and mixed endings anywhere)
  * trailing whitespace (outside Markdown, where two trailing spaces are a hard break)
  * em dash U+2014 / en dash U+2013 in non-vendored files (use ASCII '-' instead) --
    dash classes collapse to '-' so parsers keep stripping them as before

Usage:
  python scripts/check-encoding.py            # report only, exit 1 on errors
  python scripts/check-encoding.py --fix      # auto-fix BOM / CRLF / trailing ws / em+en dash, then report
  python scripts/check-encoding.py <paths..>  # check specific files/dirs instead of the git index

Scope: files tracked by git with a text extension. The vendored snapshot
under resources/remote-workspace-builder/ and skills/builtin/ only gets the
hard checks (invalid UTF-8, mojibake, C1/FFFD) -- cosmetic checks (BOM, CRLF,
trailing whitespace, dash) are skipped there so upstream snapshots stay byte-stable.
"""

from __future__ import annotations

import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

TEXT_EXTS = {
    ".rs", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".json", ".md",
    ".toml", ".sql", ".css", ".html", ".htm", ".xml", ".yml", ".yaml",
    ".ps1", ".bat", ".cmd", ".txt", ".csv", ".cjs", ".mts", ".cts",
    ".gitignore", ".gitattributes", ".editorconfig", ".nvmrc",
}
TEXT_NAMES = {"LICENSE", "NOTICE", "README", "CHANGELOG", "Dockerfile", "Makefile"}
BINARY_EXTS = {
    ".png", ".jpg", ".jpeg", ".gif", ".ico", ".bmp", ".webp", ".svgz",
    ".dll", ".exe", ".so", ".dylib", ".wasm", ".zip", ".gz", ".7z",
    ".woff", ".woff2", ".ttf", ".otf", ".eot", ".pdf", ".mp3", ".mp4",
    ".wav", ".ogg", ".bin", ".dat", ".lock",
}
# Extensions that must stay CRLF on disk (Windows shell scripts).
CRLF_EXTS = {".ps1", ".bat", ".cmd"}
# Vendored snapshots: hard encoding checks only, no cosmetic normalization.
VENDORED_PREFIXES = ("resources/remote-workspace-builder/", "skills/builtin/")

# Classic mojibake shapes: UTF-8 bytes previously decoded as cp1252/latin-1.
MOJIBAKE_PATTERNS = [
    re.compile(r"â€[\u2018\u2019\u201c\u201d\u2013\u2014\u2026\u00a2\u00a3\u00ac\u0153\u015d\u017e\u0192\u02c6\u02dc]"),
    re.compile(r"â[\u0080-\u00bf]"),          # truncated â sequences
    re.compile(r"[ÃÂ][\u0080-\u00bf]"),        # Ã©, Ã¨, Â£, ...
    re.compile(r"\u00c3\u00a2[\u0080-\u00bf]"),  # double-encoded â
    re.compile(r"ï»¿"),                        # BOM rendered as characters
    re.compile("\ufffd"),                      # replacement character
]
C1_RE = re.compile(r"[\u0080-\u009f]")
# Curly dashes are banned repo-wide (non-vendored): use ASCII '-' for separators,
# ranges, and placeholders. Parser character classes also collapse to '-', so a
# name like "Foo - Bar" still strips the same way "Foo <em> Bar" used to.
DASH_RE = re.compile(r"[\u2013\u2014]")


def is_text_path(rel: str) -> bool:
    p = Path(rel)
    if p.suffix.lower() in BINARY_EXTS:
        return False
    if p.suffix.lower() in TEXT_EXTS:
        return True
    if p.name in TEXT_NAMES:
        return True
    return p.suffix == "" and "node_modules" not in rel


def tracked_files() -> list[str]:
    try:
        out = subprocess.check_output(
            ["git", "ls-files"], cwd=ROOT, text=True, stderr=subprocess.DEVNULL
        )
    except Exception:
        out = ""
    if out.strip():
        return [ln for ln in out.splitlines() if ln]
    files: list[str] = []
    for path in ROOT.rglob("*"):
        if path.is_file() and ".git" not in path.parts and "node_modules" not in path.parts:
            files.append(path.relative_to(ROOT).as_posix())
    return files


def check_file(abs_path: Path, rel: str, fix: bool) -> list[str]:
    """Return list of problem strings. Applies fixes in-place when fix=True."""
    problems: list[str] = []
    try:
        raw = abs_path.read_bytes()
    except OSError as exc:
        return [f"unreadable: {exc}"]
    if b"\x00" in raw[:8192]:
        return []  # binary sniff, not our problem

    vendored = rel.startswith(VENDORED_PREFIXES)
    ext = abs_path.suffix.lower()
    want_crlf = ext in CRLF_EXTS

    # --- BOM ---
    has_bom = raw.startswith(b"\xef\xbb\xbf")
    body = raw[3:] if has_bom else raw
    if has_bom:
        problems.append("UTF-8 BOM present")
        if fix and not vendored:
            raw = body
            body = raw

    # --- invalid UTF-8 ---
    try:
        text = body.decode("utf-8")
    except UnicodeDecodeError as exc:
        problems.append(f"invalid UTF-8 ({exc})")
        return problems

    # --- mojibake / C1 / replacement char (never auto-fixable) ---
    for pat in MOJIBAKE_PATTERNS:
        m = pat.search(text)
        if m:
            line = text.count("\n", 0, m.start()) + 1
            problems.append(f"possible mojibake at line {line}: {m.group(0)!r}")
            break
    m = C1_RE.search(text)
    if m:
        line = text.count("\n", 0, m.start()) + 1
        problems.append(f"C1 control character U+{ord(m.group(0)):04X} at line {line}")

    # --- curly dashes (em U+2014 / en U+2013): banned in non-vendored, use ASCII '-' ---
    if not vendored:
        dash_hit = DASH_RE.search(text)
        if dash_hit:
            line = text.count("\n", 0, dash_hit.start()) + 1
            banned = "em dash U+2014" if dash_hit.group(0) == "\u2014" else "en dash U+2013"
            problems.append(f"{banned} at line {line} (use ASCII '-' instead)")

    if vendored:
        return problems

    # --- line endings ---
    crlf = text.count("\r\n")
    lone_lf = text.count("\n") - crlf
    lone_cr = text.count("\r") - crlf
    if lone_cr:
        problems.append("lone CR line endings")
    if want_crlf:
        if lone_lf and crlf:
            problems.append("mixed line endings (want CRLF for shell scripts)")
    else:
        if crlf and lone_lf:
            problems.append("mixed line endings (CRLF + LF)")
        elif crlf:
            problems.append("CRLF line endings (repo standard is LF)")

    # --- trailing whitespace (Markdown exempt: 2 trailing spaces = hard break) ---
    if ext != ".md":
        bad_lines = [i + 1 for i, ln in enumerate(text.split("\n")) if ln != ln.rstrip(" \t")]
        if bad_lines:
            shown = ", ".join(str(n) for n in bad_lines[:8])
            suffix = ", ..." if len(bad_lines) > 8 else ""
            problems.append(f"trailing whitespace on line(s) {shown}{suffix}")

    if fix and problems:
        new = text.replace("\r\n", "\n").replace("\r", "\n")
        if ext != ".md":
            new = "\n".join(ln.rstrip(" \t") for ln in new.split("\n"))
        # Curly dashes -> ASCII '-'. Collapse " - " runs and "Foo - - Bar" artifacts.
        new = DASH_RE.sub("-", new)
        if want_crlf:
            new = new.replace("\n", "\r\n")
        abs_path.write_bytes(new.encode("utf-8"))
        # Re-derive fixable problems only; mojibake/C1 remain.
        remaining = [p for p in problems if "mojibake" in p or "C1" in p]
        return remaining
    return problems


def main(argv: list[str]) -> int:
    fix = "--fix" in argv
    args = [a for a in argv if a != "--fix"]
    if args:
        rels: list[str] = []
        for a in args:
            p = (ROOT / a) if not Path(a).is_absolute() else Path(a)
            if p.is_dir():
                rels += [q.relative_to(ROOT).as_posix() for q in p.rglob("*") if q.is_file()]
            elif p.is_file():
                rels.append(p.relative_to(ROOT).as_posix() if p.is_relative_to(ROOT) else a)
    else:
        rels = tracked_files()

    checked = 0
    failures: dict[str, list[str]] = {}
    for rel in rels:
        if not is_text_path(rel):
            continue
        abs_path = ROOT / rel
        if not abs_path.is_file():
            continue
        checked += 1
        problems = check_file(abs_path, rel, fix)
        if problems:
            failures[rel] = problems

    for rel in sorted(failures):
        print(f"{rel}:")
        for prob in failures[rel]:
            print(f"  - {prob}")
    print(f"\nchecked {checked} text files, {len(failures)} with problems")
    if failures:
        print("fixable issues (BOM/CRLF/trailing ws/curly dash): python scripts/check-encoding.py --fix")
        print("mojibake/C1/invalid UTF-8 must be fixed by re-saving the file as UTF-8 from the original text")
        return 1
    print("encoding lint: clean")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
