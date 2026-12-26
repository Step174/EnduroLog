#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
EnduroLog Dev-Studio local server (standard library only).

Model:
  * "/"              -> the Studio shell (dev-studio/shell.html) with its editor chrome.
  * "/app.html"      -> assets/index.html with ONLY the mock bridge injected (runs the
                        real app UI in an iframe, no editor code inside it).
  * "/assets/*", "/images/*", "/style.css", "/app.js" ... -> served from assets/.
  * "/dev-studio/*"  -> served from dev-studio/.

Write-back endpoints (used by the Studio "Save to sources" button):
  POST /api/save-css      -> merges rules into assets/style.css inside the
                            STUDIO OVERRIDES block (never rewrites existing CSS)
  POST /api/save-html     -> applies attribute edits (control morphs, img src,
                            svg swaps, auto-assigned ids) into assets/index.html
  POST /api/upload-asset  -> writes an uploaded image into assets/ or assets/images/
  GET  /api/read-css      -> returns the current overrides block (for prefill)
  GET  /api/health        -> ok

Nothing here modifies files until you press "Save to sources".
"""
import os
import re
import sys
import json
import base64
import posixpath
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
ASSETS = os.path.join(ROOT, "assets")
IMAGES = os.path.join(ASSETS, "images")
DEV = HERE

CSS_MARK_START = "/* === STUDIO OVERRIDES START === */"
CSS_MARK_END = "/* === STUDIO OVERRIDES END === */"
MOCK_INJECT = "<!-- STUDIO:MOCK -->"

CONTENT_TYPES = {
    ".html": "text/html; charset=utf-8", ".htm": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8", ".js": "application/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8", ".png": "image/png", ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif", ".svg": "image/svg+xml",
    ".ico": "image/x-icon", ".woff": "font/woff", ".woff2": "font/woff2", ".gpx": "application/gpx+xml",
}


def read_text(path):
    with open(path, "r", encoding="utf-8") as f:
        return f.read()


def write_text(path, text):
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write(text)


def build_app_index(html):
    """Inject only the mock bridge into <head> so app.js finds window.AndroidBridge."""
    if MOCK_INJECT in html:
        return html
    inject = MOCK_INJECT + '\n  <script src="/dev-studio/mock-bridge.js"></script>\n  ' + MOCK_INJECT + "-END\n"
    if "</head>" in html:
        html = html.replace("</head>", inject + "</head>", 1)
    else:
        html = inject + html
    return html


def strip_injected(html):
    html = re.sub(r"\s*" + re.escape(MOCK_INJECT) + r".*?" + re.escape(MOCK_INJECT) + r"-END", "", html, flags=re.S)
    return html


def merge_into_tag(tag, attrs):
    if tag.endswith("/>"):
        inner, tail = tag[:-2], "/>"
    elif tag.endswith(">"):
        inner, tail = tag[:-1], ">"
    else:
        return tag
    for key, value in attrs.items():
        value = str(value)
        m = re.search(r"(?<![\w-])" + re.escape(key) + r"\s*=\s*([\"'])", inner)
        if m:
            q = m.group(1)
            s = m.end()
            e = inner.find(q, s)
            if e != -1:
                inner = inner[:m.start()] + key + "=" + q + value + q + inner[e + 1:]
                continue
        m2 = re.search(r"(?<![\w-])" + re.escape(key) + r"(?=\s|/|$)", inner)
        if m2:
            inner = inner[:m2.start()] + key + '="' + value + '"' + inner[m2.end():]
        else:
            inner = inner.rstrip()
            if inner.endswith("/"):
                inner = inner[:-1].rstrip()
            inner = inner + " " + key + '="' + value + '"'
    return inner + tail


def find_tag_by_id(html, eid):
    m = re.search(r"<[a-zA-Z][a-zA-Z0-9-]*\b[^>]*?\bid=\"" + re.escape(str(eid)) + r"\"[^>]*?/?>", html, re.S)
    return m.group(0) if m else None


def apply_html_edit(html, edit):
    attrs = edit.get("attrs") or {}
    if not attrs:
        return html, "noop"
    tag = None
    if edit.get("id"):
        tag = find_tag_by_id(html, edit["id"])
    if tag is None and edit.get("tagSignature"):
        idx = html.find(edit["tagSignature"])
        if idx != -1:
            tag = edit["tagSignature"]
    if tag is None:
        return html, "not_found:" + (str(edit.get("id")) if edit.get("id") else str(edit.get("tagSignature", ""))[:48])
    new_tag = merge_into_tag(tag, attrs)
    if new_tag == tag:
        return html, "noop"
    return html.replace(tag, new_tag, 1), "ok"


def save_css(css_text):
    css_text = (css_text or "").strip()
    path = os.path.join(ASSETS, "style.css")
    html = read_text(path)
    block = (CSS_MARK_START + "\n" + css_text + "\n" + CSS_MARK_END) if css_text else (CSS_MARK_START + "\n" + CSS_MARK_END)
    if CSS_MARK_START in html and CSS_MARK_END in html:
        html = re.sub(re.escape(CSS_MARK_START) + r".*?" + re.escape(CSS_MARK_END), lambda _: block, html, count=1, flags=re.S)
    else:
        html = html.rstrip() + "\n\n" + block + "\n"
    write_text(path, html)
    return len(css_text)


def read_css_block():
    html = read_text(os.path.join(ASSETS, "style.css"))
    m = re.search(re.escape(CSS_MARK_START) + r"(.*?)" + re.escape(CSS_MARK_END), html, re.S)
    return m.group(1).strip() if m else ""


def save_html_edits(edits):
    path = os.path.join(ASSETS, "index.html")
    html = strip_injected(read_text(path))
    results = []
    for edit in edits or []:
        html, status = apply_html_edit(html, edit)
        results.append({"id": edit.get("id"), "status": status})
    write_text(path, html)
    return results


def safe_name(name):
    name = posixpath.basename(str(name).replace("\\", "/"))
    name = re.sub(r"[^A-Za-z0-9._-]", "_", name)
    if not name or name in (".", ".."):
        name = "asset.png"
    return name


def upload_asset(name, data_b64, directory):
    directory = str(directory or "assets").lower()
    base = IMAGES if directory in ("images", "assets/images") else ASSETS
    os.makedirs(base, exist_ok=True)
    fname = safe_name(name)
    if isinstance(data_b64, str) and data_b64.startswith("data:"):
        data_b64 = data_b64.split(",", 1)[1] if "," in data_b64 else ""
    raw = base64.b64decode(data_b64)
    with open(os.path.join(base, fname), "wb") as f:
        f.write(raw)
    url = ("/images/" if base == IMAGES else "/") + fname
    return {"ok": True, "url": url, "name": fname, "bytes": len(raw)}


def resolve_static(url_path):
    p = urllib.parse.unquote(url_path.split("?", 1)[0])
    if p in ("/dev-studio/", "/dev-studio"):
        return os.path.join(DEV, "shell.html"), False
    if p.startswith("/dev-studio/"):
        full = os.path.normpath(os.path.join(DEV, p[len("/dev-studio/"):]))
        return (full, False) if full.startswith(DEV) else (None, False)
    rel = p.lstrip("/")
    full = os.path.normpath(os.path.join(ASSETS, rel))
    if full.startswith(ASSETS) or full.startswith(IMAGES):
        return full, False
    return None, False


class Handler(BaseHTTPRequestHandler):
    server_version = "EnduroLogStudio/1.0"

    def log_message(self, fmt, *args):
        sys.stdout.write("[studio] " + (fmt % args) + "\n")

    def _bytes(self, code, data, ctype):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store, no-cache, must-revalidate")
        self.end_headers()
        try:
            self.wfile.write(data)
        except BrokenPipeError:
            pass

    def _json(self, code, obj):
        self._bytes(code, json.dumps(obj).encode("utf-8"), "application/json; charset=utf-8")

    def do_GET(self):
        route = self.path.split("?")[0]
        if route in ("/api/health", "/api/read-css"):
            if route == "/api/health":
                return self._json(200, {"ok": True, "service": "endurolog-dev-studio"})
            return self._json(200, {"ok": True, "css": read_css_block()})
        if route in ("/", "/index.htm", "/shell.html", "/dev-studio", "/dev-studio/"):
            shell = os.path.join(DEV, "shell.html")
            if os.path.isfile(shell):
                return self._bytes(200, read_text(shell).encode("utf-8"), "text/html; charset=utf-8")
        if route in ("/app.html", "/app"):
            html = build_app_index(read_text(os.path.join(ASSETS, "index.html")))
            if "pristine=1" in self.path:
                html = strip_injected(read_text(os.path.join(ASSETS, "index.html")))
            return self._bytes(200, html.encode("utf-8"), "text/html; charset=utf-8")
        if route == "/index.html":
            # raw app index (pristine) unless ?app=1 requests the mock-injected version
            if "app=1" in self.path:
                return self._bytes(200, build_app_index(read_text(os.path.join(ASSETS, "index.html"))).encode("utf-8"), "text/html; charset=utf-8")
            return self._bytes(200, read_text(os.path.join(ASSETS, "index.html")).encode("utf-8"), "text/html; charset=utf-8")
        path, _ = resolve_static(self.path)
        if path is None or not os.path.isfile(path):
            return self._json(404, {"ok": False, "error": "not found: " + route})
        ext = os.path.splitext(path)[1].lower()
        with open(path, "rb") as f:
            data = f.read()
        self._bytes(200, data, CONTENT_TYPES.get(ext, "application/octet-stream"))

    def _read_body(self):
        length = int(self.headers.get("Content-Length", 0) or 0)
        raw = self.rfile.read(length) if length else b""
        if not raw:
            return {}
        try:
            return json.loads(raw.decode("utf-8"))
        except Exception:
            return {"_raw": raw.decode("utf-8", "replace")}

    def do_POST(self):
        route = self.path.split("?")[0]
        body = self._read_body()
        try:
            if route == "/api/save-css":
                n = save_css(body.get("css", ""))
                return self._json(200, {"ok": True, "bytes": n})
            if route == "/api/save-html":
                return self._json(200, {"ok": True, "edits": save_html_edits(body.get("edits", []))})
            if route == "/api/upload-asset":
                return self._json(200, upload_asset(body.get("name", "asset.png"), body.get("dataBase64", ""), body.get("dir", "assets")))
            return self._json(404, {"ok": False, "error": "unknown api"})
        except Exception as e:
            return self._json(500, {"ok": False, "error": str(e)})


def main():
    port = 8777
    if len(sys.argv) > 1:
        try:
            port = int(sys.argv[1])
        except ValueError:
            pass
    if not os.path.isdir(ASSETS):
        print("ERROR: assets/ not found:", ASSETS)
        sys.exit(1)
    httpd = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    print("=" * 58)
    print(" EnduroLog Dev-Studio")
    print(" Project root :", ROOT)
    print(" Open in browser:", "http://127.0.0.1:%d/" % port)
    print(" Stop with Ctrl+C.")
    print("=" * 58)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nStopped.")
        httpd.server_close()


if __name__ == "__main__":
    main()
