#!/usr/bin/env python3
"""
Local development server for ChordBook PWA.
Serves static PWA files AND provides the live /api/* mychords.net proxy
so live search, artist browsing, and song parsing work locally on localhost.

Usage:
  python server.py
  python server.py --port 8080
"""

import argparse
import http.server
import json
import os
import re
import socketserver
import urllib.parse
from pathlib import Path

from scraper.parse_mychords import (
    BASE_URL,
    extract_song_id,
    fetch_text,
    normalize_url,
    parse_song_html,
    search_autocomplete,
    split_artist_title,
)

ROOT_DIR = Path(__file__).resolve().parent


def safe_slug(slug: str | None) -> str | None:
    if not slug:
        return None
    s = slug.strip()
    if s.startswith("https://mychords.net/"):
        s = s[len("https://mychords.net") :]
    if not s.startswith("/") or ".." in s:
        return None
    return s


def parse_song_list(html_text: str) -> list[dict]:
    m = re.search(r"<main[^>]*>(.*?)</main>", html_text, re.S)
    blk = m.group(1) if m else html_text
    seen = set()
    songs = []
    for href, label in re.findall(
        r'<a[^>]+href="(/uk/[^"]+/\d+-[^"]+\.html)"[^>]*>(.*?)</a>', blk, re.S
    ):
        if href in seen:
            continue
        seen.add(href)
        artist, title = split_artist_title(re.sub(r"<[^>]+>", "", label))
        songs.append({
            "id": extract_song_id(href),
            "slug": href,
            "artist": artist,
            "title": title,
            "url": normalize_url(href),
        })
    return songs


class ChordBookHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT_DIR), **kwargs)

    def _send_json(self, payload: dict, status: int = 200):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.end_headers()

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        if not parsed.path.startswith("/api/"):
            return super().do_GET()

        qs = urllib.parse.parse_qs(parsed.query)
        endpoint = parsed.path[len("/api") :]

        try:
            if endpoint == "/health":
                return self._send_json({"ok": True, "service": "chordbook-local-proxy"})

            if endpoint == "/search":
                q = (qs.get("q", [""])[0]).strip()
                if not q:
                    return self._send_json({"query": "", "artists": [], "songs": []})
                raw = search_autocomplete(q)
                artists = []
                songs = []
                for item in raw:
                    if item["type"] == "song":
                        artist, title = split_artist_title(item["label"])
                        songs.append({
                            "id": extract_song_id(item["slug"]),
                            "slug": item["slug"],
                            "artist": artist,
                            "title": title,
                            "url": normalize_url(item["slug"]),
                        })
                    else:
                        artists.append({"name": item["label"], "slug": item["slug"]})
                return self._send_json({"query": q, "artists": artists, "songs": songs})

            if endpoint == "/artist":
                slug = safe_slug(qs.get("slug", [None])[0])
                page = max(1, int(qs.get("page", ["1"])[0] or 1))
                if not slug:
                    return self._send_json({"error": "Invalid slug"}, 400)
                clean_base = slug if slug.endswith("/") else slug + "/"
                target = (
                    f"{BASE_URL}{clean_base}page/{page}/"
                    if page > 1
                    else f"{BASE_URL}{clean_base}"
                )
                html_text = fetch_text(target)
                h1_m = re.search(r"<h1[^>]*>(.*?)</h1>", html_text, re.S)
                artist_name = (
                    re.sub(r"<[^>]+>", "", h1_m.group(1)).strip() if h1_m else slug
                )
                songs = parse_song_list(html_text)
                has_next = f"/page/{page + 1}/" in html_text
                return self._send_json({
                    "artist": artist_name,
                    "slug": clean_base,
                    "page": page,
                    "hasNext": has_next,
                    "songs": songs,
                })

            if endpoint == "/song":
                slug = safe_slug(qs.get("slug", [None])[0])
                if not slug:
                    return self._send_json({"error": "Invalid slug"}, 400)
                html_text = fetch_text(normalize_url(slug))
                song = parse_song_html(html_text, slug)
                if not song:
                    return self._send_json({"error": "Chords not found"}, 404)
                return self._send_json(song)

            if endpoint == "/top":
                html_text = fetch_text(f"{BASE_URL}/uk/top/")
                m = re.search(r'<div id="topnews-page">(.*?)</main>', html_text, re.S)
                songs = parse_song_list(m.group(1) if m else html_text)
                return self._send_json({"songs": songs})

            return self._send_json({"error": "Not found"}, 404)
        except Exception as exc:
            return self._send_json({"error": str(exc)}, 500)


class ReusableTCPServer(socketserver.ThreadingTCPServer):
    allow_reuse_address = True


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8080)
    args = ap.parse_args()
    os.chdir(ROOT_DIR)
    with ReusableTCPServer(("0.0.0.0", args.port), ChordBookHandler) as httpd:
        print(f"ChordBook PWA running at http://localhost:{args.port}")
        httpd.serve_forever()


if __name__ == "__main__":
    main()
