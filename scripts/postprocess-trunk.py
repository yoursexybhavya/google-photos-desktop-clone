#!/usr/bin/env python3
"""Rewrites Trunk inline <script type="module"> into dist/trunk-boot.mjs for strict Tauri CSP."""

from __future__ import annotations

import pathlib
import re

dist = pathlib.Path(__file__).resolve().parent.parent / "dist"
index_html = dist / "index.html"
html = index_html.read_text(encoding="utf-8").replace(' crossorigin="anonymous"', "")

m = re.search(r'<script type="module">(.*?)</script>', html, re.S)
if m:
    body = m.group(1).strip().splitlines()
    imports = "\n".join(line for line in body if line.startswith("import "))
    rest = "\n".join(line for line in body if not line.startswith("import ")).replace(
        "throw error;",
        'document.body.innerHTML="<pre style=color:#ff8080;padding:24px>"+(error&&error.stack?error.stack:error)+"</pre>";throw error;',
    )
    (dist / "trunk-boot.mjs").write_text(f"{imports}\n(async () => {{\n{rest}\n}})();\n", encoding="utf-8")
    html = html.replace(m.group(0), '<script type="module" src="./trunk-boot.mjs"></script>')

index_html.write_text(html, encoding="utf-8")
