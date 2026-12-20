#!/usr/bin/env python3
"""Packs the Quill compiler (front end + standard library) into assets/engine/compiler.json,
which the browser loads into Pyodide.   usage: tools/bundle-compiler.py [path/to/quill]"""
import json, os, subprocess, sys

src = os.path.abspath(sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(__file__), "..", "..", "quill"))
files = {}
for name in ("quill.py", "quillpkg.py"):
    with open(os.path.join(src, name), encoding="utf-8") as f:
        files[name] = f.read()
for name in sorted(os.listdir(os.path.join(src, "std"))):
    if name.endswith(".ql"):
        with open(os.path.join(src, "std", name), encoding="utf-8") as f:
            files["std/" + name] = f.read()
try:
    rev = subprocess.run(["git", "-C", src, "rev-parse", "--short", "HEAD"], capture_output=True, text=True).stdout.strip()
except OSError:
    rev = ""
out = os.path.join(os.path.dirname(__file__), "..", "assets", "engine", "compiler.json")
with open(out, "w", encoding="utf-8") as f:
    json.dump({"rev": rev, "files": files}, f, separators=(",", ":"))
print(f"wrote {os.path.relpath(out)}: {len(files)} files, {os.path.getsize(out) // 1024} KB, quill {rev}")
