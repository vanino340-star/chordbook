#!/usr/bin/env python3
"""
mychords.net parser for ChordBook PWA.
Zero external dependencies (uses Python stdlib only).

Examples:
  python scraper/parse_mychords.py --starter
  python scraper/parse_mychords.py --top 50
  python scraper/parse_mychords.py --query "Океан Ельзи" --limit 15
  python scraper/parse_mychords.py --url "https://mychords.net/uk/skriabin/21414-skryabin-spi-sobi-sama.html"
"""

import argparse
import html as html_lib
import json
import os
import re
import sys
import time
import urllib.parse
import urllib.request
from html.parser import HTMLParser
from pathlib import Path

BASE_URL = "https://mychords.net"
USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36"
)

STARTER_QUERIES = [
    "Океан Ельзи",
    "Скрябін",
    "Бумбокс",
    "Антитіла",
    "Один в каное",
    "Христина Соловій",
    "Kalush",
    "Wellboy",
    "Nirvana",
    "Ed Sheeran",
    "Radiohead",
    "Metallica",
]


def fetch_text(url: str, ajax: bool = False, timeout: int = 15) -> str:
    headers = {
        "User-Agent": USER_AGENT,
        "Accept-Language": "uk-UA,uk;q=0.9,en-US;q=0.8,en;q=0.7",
    }
    if ajax:
        headers["X-Requested-With"] = "XMLHttpRequest"
        headers["Accept"] = "application/json, text/javascript, */*"
    req = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read().decode("utf-8", errors="ignore")


def normalize_url(path_or_url: str) -> str:
    if path_or_url.startswith("http://") or path_or_url.startswith("https://"):
        return path_or_url
    if not path_or_url.startswith("/"):
        path_or_url = "/" + path_or_url
    return BASE_URL + path_or_url


def extract_song_id(slug: str) -> str:
    m = re.search(r"/(\d+)-[^/]+\.html", slug)
    if m:
        return m.group(1)
    return re.sub(r"[^a-zA-Z0-9_-]", "", slug)[-24:]


def split_artist_title(full_title: str) -> tuple[str, str]:
    clean = re.sub(r"\s+", " ", html_lib.unescape(full_title)).strip()
    clean = re.sub(r"\s*\(\d+\s*варіант[а-яіїє]*\)\s*$", "", clean, flags=re.I)
    if " - " in clean:
        artist, title = clean.split(" - ", 1)
        return artist.strip(), title.strip()
    if " — " in clean:
        artist, title = clean.split(" — ", 1)
        return artist.strip(), title.strip()
    return "Невідомий виконавець", clean


class MyChordsContentParser(HTMLParser):
    """Parses the inside of <div class="w-words__text"> into structured lines."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.in_words = False
        self.words_depth = 0

        self.in_pline = False
        self.in_c_subline = False
        self.subline_index = -1
        self.current_sublines: list[tuple[str, bool]] = []  # (text, has_chords)

        self.in_single = False
        self.single_buf: list[str] = []
        self.single_has_section = False
        self.single_has_chord = False

        self.in_empty_div = False
        self.empty_div_buf: list[str] = []

        self.in_chord_span = False
        self.current_chord_buf: list[str] = []

        self.lines: list[dict] = []
        self.chords_seen: list[str] = []
        self._chords_set: set[str] = set()

    def _record_chord(self, chord: str):
        c = chord.strip()
        if c and c not in self._chords_set:
            self._chords_set.add(c)
            self.chords_seen.append(c)

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]):
        attr_map = dict(attrs)
        cls = attr_map.get("class") or ""
        classes = cls.split()

        if not self.in_words:
            if tag == "div" and "w-words__text" in classes:
                self.in_words = True
                self.words_depth = 1
            return

        if tag == "div":
            self.words_depth += 1
            if "pline" in classes:
                self.in_pline = True
            elif "c-subline" in classes and self.in_pline:
                self.in_c_subline = True
                self.current_sublines = []
                self.subline_index = -1
            elif "single-line" in classes:
                self.in_single = True
                self.single_buf = []
                self.single_has_section = False
                self.single_has_chord = False
            elif self.words_depth == 2 and not self.in_pline and not self.in_single:
                self.in_empty_div = True
                self.empty_div_buf = []

        elif tag == "span":
            if "subline" in classes and self.in_c_subline:
                self.subline_index += 1
                self.current_sublines.append(("", False))
            if "b-accord__symbol" in classes:
                self.in_chord_span = True
                self.current_chord_buf = []
                if self.in_single:
                    self.single_has_chord = True
                elif self.in_c_subline and self.subline_index >= 0:
                    txt, _ = self.current_sublines[self.subline_index]
                    self.current_sublines[self.subline_index] = (txt, True)
            if "b-lr-section" in classes and self.in_single:
                self.single_has_section = True

        elif tag == "br" and self.in_words and not self.in_pline and not self.in_single:
            self.lines.append({"type": "blank"})

    def handle_endtag(self, tag: str):
        if not self.in_words:
            return

        if tag == "span":
            if self.in_chord_span:
                chord_txt = "".join(self.current_chord_buf).strip()
                self._record_chord(chord_txt)
                self.in_chord_span = False
                self.current_chord_buf = []
            return

        if tag == "div":
            if self.in_c_subline:
                self._flush_c_subline()
                self.in_c_subline = False
                self.current_sublines = []
                self.subline_index = -1
            elif self.in_pline and self.words_depth == 2:
                self.in_pline = False
            elif self.in_single and self.words_depth == 2:
                self._flush_single_line()
                self.in_single = False
                self.single_buf = []
            elif self.in_empty_div and self.words_depth == 2:
                raw = "".join(self.empty_div_buf).replace("\xa0", " ").strip()
                if not raw:
                    self.lines.append({"type": "blank"})
                else:
                    self.lines.append({"type": "lyrics", "text": raw})
                self.in_empty_div = False
                self.empty_div_buf = []

            self.words_depth -= 1
            if self.words_depth <= 0:
                self.in_words = False

    def handle_data(self, data: str):
        if not self.in_words:
            return
        if self.in_chord_span:
            self.current_chord_buf.append(data)
        if self.in_c_subline and self.subline_index >= 0:
            txt, has_c = self.current_sublines[self.subline_index]
            self.current_sublines[self.subline_index] = (txt + data, has_c)
        elif self.in_single:
            self.single_buf.append(data)
        elif self.in_empty_div:
            self.empty_div_buf.append(data)

    def _flush_c_subline(self):
        if len(self.current_sublines) >= 2:
            chords_line = self.current_sublines[0][0].replace("\xa0", " ").rstrip()
            lyrics_line = self.current_sublines[1][0].replace("\xa0", " ").rstrip()
            if chords_line.strip() or lyrics_line.strip():
                self.lines.append({
                    "type": "pair",
                    "chords": chords_line,
                    "lyrics": lyrics_line,
                })
        elif len(self.current_sublines) == 1:
            txt, has_c = self.current_sublines[0]
            clean = txt.replace("\xa0", " ").rstrip()
            if clean.strip():
                self.lines.append({
                    "type": "chords" if has_c else "lyrics",
                    "text": clean,
                })

    def _flush_single_line(self):
        raw = "".join(self.single_buf).replace("\xa0", " ").rstrip()
        stripped = raw.strip()
        if not stripped:
            self.lines.append({"type": "blank"})
            return
        if self.single_has_section:
            sec = stripped.strip("|").strip()
            self.lines.append({"type": "section", "text": sec})
            return
        if self.single_has_chord:
            # Check if line is mostly chords or mixed with text
            self.lines.append({"type": "chords", "text": raw})
            return
        self.lines.append({"type": "lyrics", "text": stripped})


def parse_song_html(html_text: str, slug: str) -> dict | None:
    h1_m = re.search(r"<h1[^>]*>(.*?)</h1>", html_text, re.S)
    full_title = re.sub(r"<[^>]+>", "", h1_m.group(1)).strip() if h1_m else ""
    artist, title = split_artist_title(full_title)

    parser = MyChordsContentParser()
    parser.feed(html_text)

    # Collapse excessive leading/trailing blank lines
    lines = parser.lines
    while lines and lines[0].get("type") == "blank":
        lines.pop(0)
    while lines and lines[-1].get("type") == "blank":
        lines.pop()

    if not lines:
        return None

    return {
        "id": extract_song_id(slug),
        "slug": slug,
        "artist": artist,
        "title": title,
        "url": normalize_url(slug),
        "chords": parser.chords_seen,
        "lines": lines,
    }


def search_autocomplete(query: str) -> list[dict]:
    url = f"{BASE_URL}/uk/ajax/autocomplete?q={urllib.parse.quote(query)}"
    raw = fetch_text(url, ajax=True)
    data = json.loads(raw)
    results = []
    for item in data.get("suggestions", []):
        d = item.get("data", {})
        slug = d.get("url", "")
        group = d.get("group", "")
        value = item.get("value", "")
        is_song = slug.endswith(".html")
        results.append({
            "type": "song" if is_song else "artist",
            "group": group,
            "label": value,
            "slug": slug,
        })
    return results


def fetch_top_song_slugs(limit: int = 40) -> list[str]:
    html_text = fetch_text(f"{BASE_URL}/uk/top/")
    m = re.search(r'<div id="topnews-page">(.*?)</main>', html_text, re.S)
    blk = m.group(1) if m else html_text
    links = re.findall(r'href="(/uk/[^"]+/\d+-[^"]+\.html)"', blk)
    seen = []
    for l in links:
        if l not in seen:
            seen.append(l)
        if len(seen) >= limit:
            break
    return seen


def fetch_artist_song_slugs(artist_slug: str, limit: int = 10) -> list[str]:
    html_text = fetch_text(normalize_url(artist_slug))
    m = re.search(r"<main[^>]*>(.*?)</main>", html_text, re.S)
    blk = m.group(1) if m else html_text
    links = re.findall(r'href="(/uk/[^"]+/\d+-[^"]+\.html)"', blk)
    seen = []
    for l in links:
        if l not in seen:
            seen.append(l)
        if len(seen) >= limit:
            break
    return seen


def load_existing(path: Path) -> dict[str, dict]:
    if not path.exists():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        songs = data.get("songs", data) if isinstance(data, dict) else data
        return {str(s["id"]): s for s in songs if "id" in s}
    except Exception:
        return {}


def save_catalog(path: Path, songs_by_id: dict[str, dict]):
    path.parent.mkdir(parents=True, exist_ok=True)
    songs_list = list(songs_by_id.values())
    payload = {
        "updatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "source": "mychords.net",
        "count": len(songs_list),
        "songs": songs_list,
    }
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")


def main():
    ap = argparse.ArgumentParser(description="Parse guitar chords from mychords.net")
    ap.add_argument("--out", default="data/songs.json", help="Output JSON catalog path")
    ap.add_argument("--starter", action="store_true", help="Build curated Ukrainian + world starter pack")
    ap.add_argument("--top", type=int, default=0, help="Fetch N songs from /uk/top/")
    ap.add_argument("--query", action="append", default=[], help="Search query to fetch matching songs")
    ap.add_argument("--limit", type=int, default=5, help="Max songs per query")
    ap.add_argument("--url", action="append", default=[], help="Specific mychords.net song or artist URL")
    ap.add_argument("--delay", type=float, default=0.3, help="Delay between requests (seconds)")
    args = ap.parse_args()

    out_path = Path(args.out)
    songs_by_id = load_existing(out_path)
    target_slugs: list[str] = []

    if args.starter:
        print("Collecting curated starter catalog...")
        for q in STARTER_QUERIES:
            try:
                res = search_autocomplete(q)
                song_hits = [r["slug"] for r in res if r["type"] == "song"][:4]
                target_slugs.extend(song_hits)
                print(f"  [{q}] -> {len(song_hits)} songs")
                time.sleep(args.delay)
            except Exception as e:
                print(f"  [{q}] error: {e}", file=sys.stderr)
        try:
            top_hits = fetch_top_song_slugs(limit=18)
            target_slugs.extend(top_hits)
            print(f"  [/uk/top/] -> {len(top_hits)} songs")
        except Exception as e:
            print(f"  [/uk/top/] error: {e}", file=sys.stderr)

    if args.top > 0:
        target_slugs.extend(fetch_top_song_slugs(limit=args.top))

    for q in args.query:
        res = search_autocomplete(q)
        song_hits = [r["slug"] for r in res if r["type"] == "song"][: args.limit]
        if not song_hits:
            artists = [r["slug"] for r in res if r["type"] == "artist"][:1]
            for a_slug in artists:
                song_hits.extend(fetch_artist_song_slugs(a_slug, limit=args.limit))
        target_slugs.extend(song_hits)
        time.sleep(args.delay)

    for u in args.url:
        parsed = urllib.parse.urlparse(u)
        slug = parsed.path if parsed.scheme else u
        if slug.endswith(".html"):
            target_slugs.append(slug)
        else:
            target_slugs.extend(fetch_artist_song_slugs(slug, limit=args.limit))

    # Deduplicate slugs while preserving order
    unique_slugs = list(dict.fromkeys(target_slugs))
    print(f"Parsing {len(unique_slugs)} unique song pages...")

    added = 0
    for idx, slug in enumerate(unique_slugs, 1):
        sid = extract_song_id(slug)
        if sid in songs_by_id:
            continue
        try:
            html_text = fetch_text(normalize_url(slug))
            song = parse_song_html(html_text, slug)
            if song:
                songs_by_id[song["id"]] = song
                added += 1
                print(f"  [{idx}/{len(unique_slugs)}] OK: {song['artist']} - {song['title']} ({len(song['chords'])} chords)")
            else:
                print(f"  [{idx}/{len(unique_slugs)}] SKIP (no chords parsed): {slug}")
        except Exception as e:
            print(f"  [{idx}/{len(unique_slugs)}] ERR {slug}: {e}", file=sys.stderr)
        time.sleep(args.delay)

    save_catalog(out_path, songs_by_id)
    print(f"Done! Added {added} new songs. Total in {out_path}: {len(songs_by_id)}")


if __name__ == "__main__":
    main()
