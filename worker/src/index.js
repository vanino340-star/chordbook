/**
 * ChordBook Live Proxy Worker (Cloudflare Workers)
 * Proxies & parses mychords.net with CORS headers for the GitHub Pages PWA.
 *
 * Endpoints:
 *   GET /search?q=<query>
 *   GET /artist?slug=<artist_slug>&page=<1>
 *   GET /song?slug=<song_slug>
 *   GET /top
 */

const BASE_URL = "https://mychords.net";
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

function jsonResponse(data, status = 200, maxAge = 1800) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": `public, max-age=${maxAge}`,
      ...CORS_HEADERS,
    },
  });
}

function decodeHtml(str) {
  if (!str) return "";
  return str
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#0*39;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(parseInt(dec, 10)));
}

function stripTags(str) {
  return decodeHtml(str.replace(/<[^>]+>/g, ""));
}

function splitArtistTitle(raw) {
  const clean = stripTags(raw)
    .replace(/\s+/g, " ")
    .replace(/\s*\(\d+\s*варіант[а-яіїє]*\)\s*$/i, "")
    .trim();
  const sep = clean.includes(" - ") ? " - " : clean.includes(" — ") ? " — " : null;
  if (sep) {
    const idx = clean.indexOf(sep);
    return {
      artist: clean.slice(0, idx).trim(),
      title: clean.slice(idx + sep.length).trim(),
    };
  }
  return { artist: "Невідомий виконавець", title: clean };
}

function safeSlug(slug) {
  if (!slug || typeof slug !== "string") return null;
  let s = slug.trim();
  if (s.startsWith("https://mychords.net/")) {
    s = s.slice("https://mychords.net".length);
  }
  if (!s.startsWith("/") || s.includes("..")) return null;
  return s;
}

function extractWordsBlock(html) {
  const startMatch = html.match(/<div[^>]*class="[^"]*w-words__text[^"]*"[^>]*>/i);
  if (!startMatch) return "";
  let pos = startMatch.index + startMatch[0].length;
  let depth = 1;
  const tagRe = /<\/?div\b[^>]*>/gi;
  tagRe.lastIndex = pos;
  let m;
  while ((m = tagRe.exec(html)) !== null) {
    if (m[0].startsWith("</")) {
      depth--;
      if (depth === 0) {
        return html.slice(pos, m.index);
      }
    } else if (!m[0].endsWith("/>")) {
      depth++;
    }
  }
  return html.slice(pos);
}

function extractTopLevelSpans(html, className) {
  const results = [];
  const openRe = new RegExp(`<span[^>]*class="[^"]*\\b${className}\\b[^"]*"[^>]*>`, "gi");
  let pos = 0;
  while (pos < html.length) {
    openRe.lastIndex = pos;
    const m = openRe.exec(html);
    if (!m) break;
    const contentStart = m.index + m[0].length;
    let depth = 1;
    const tagRe = /<\/?span\b[^>]*>/gi;
    tagRe.lastIndex = contentStart;
    let tm;
    let closeStart = html.length;
    let closeEnd = html.length;
    while ((tm = tagRe.exec(html)) !== null) {
      if (tm[0].startsWith("</")) {
        depth--;
        if (depth === 0) {
          closeStart = tm.index;
          closeEnd = tm.index + tm[0].length;
          break;
        }
      } else if (!tm[0].endsWith("/>")) {
        depth++;
      }
    }
    results.push(html.slice(contentStart, closeStart));
    pos = closeEnd;
  }
  return results;
}

function parseSongHtml(html, slug) {
  const h1Match = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  const { artist, title } = splitArtistTitle(h1Match ? h1Match[1] : "");
  const inner = extractWordsBlock(html);
  if (!inner) return null;

  const chordsSet = new Set();
  const chordsSeen = [];
  const recordChord = (c) => {
    const t = c.trim();
    if (t && !chordsSet.has(t)) {
      chordsSet.add(t);
      chordsSeen.push(t);
    }
  };

  // Extract all chord symbols in order
  for (const cm of inner.matchAll(/<span[^>]*class="[^"]*b-accord__symbol[^"]*"[^>]*>([\s\S]*?)<\/span>/gi)) {
    recordChord(stripTags(cm[1]));
  }

  // Walk top-level child <div> blocks inside w-words__text
  const lines = [];
  let i = 0;
  while (i < inner.length) {
    const openIdx = inner.indexOf("<div", i);
    if (openIdx === -1) break;
    const tagEnd = inner.indexOf(">", openIdx);
    if (tagEnd === -1) break;
    const openTag = inner.slice(openIdx, tagEnd + 1);

    // Find matching </div>
    let depth = 1;
    const re = /<\/?div\b[^>]*>/gi;
    re.lastIndex = tagEnd + 1;
    let m;
    let closeStart = inner.length;
    let closeEnd = inner.length;
    while ((m = re.exec(inner)) !== null) {
      if (m[0].startsWith("</")) {
        depth--;
        if (depth === 0) {
          closeStart = m.index;
          closeEnd = m.index + m[0].length;
          break;
        }
      } else if (!m[0].endsWith("/>")) {
        depth++;
      }
    }

    const body = inner.slice(tagEnd + 1, closeStart);
    i = closeEnd;

    if (/class="[^"]*pline[^"]*"/i.test(openTag)) {
      const sublines = [...body.matchAll(/<div[^>]*class="[^"]*c-subline[^"]*"[^>]*>([\s\S]*?)<\/div>/gi)];
      for (const cs of sublines) {
        const spans = extractTopLevelSpans(cs[1], "subline");
        if (spans.length >= 2) {
          const ch = stripTags(spans[0]).replace(/\s+$/, "");
          const ly = stripTags(spans[1]).replace(/\s+$/, "");
          if (ch.trim() || ly.trim()) {
            lines.push({ type: "pair", chords: ch, lyrics: ly });
          }
        } else if (spans.length === 1) {
          const txt = stripTags(spans[0]).replace(/\s+$/, "");
          const hasCh = /b-accord__symbol/i.test(spans[0]);
          if (txt.trim()) {
            lines.push({ type: hasCh ? "chords" : "lyrics", text: txt });
          }
        }
      }
    } else if (/class="[^"]*single-line[^"]*"/i.test(openTag)) {
      const hasSection = /b-lr-section/i.test(body);
      const hasChord = /b-accord__symbol/i.test(body);
      const raw = stripTags(body).replace(/\s+$/, "");
      const trimmed = raw.trim();
      if (!trimmed) {
        lines.push({ type: "blank" });
      } else if (hasSection) {
        lines.push({ type: "section", text: trimmed.replace(/^\|+|\|+$/g, "").trim() });
      } else if (hasChord) {
        lines.push({ type: "chords", text: raw });
      } else {
        lines.push({ type: "lyrics", text: trimmed });
      }
    } else {
      const trimmed = stripTags(body).trim();
      if (!trimmed) {
        lines.push({ type: "blank" });
      } else {
        lines.push({ type: "lyrics", text: trimmed });
      }
    }
  }

  while (lines.length && lines[0].type === "blank") lines.shift();
  while (lines.length && lines[lines.length - 1].type === "blank") lines.pop();

  const idMatch = slug.match(/\/(\d+)-[^/]+\.html/);
  const id = idMatch ? idMatch[1] : slug.replace(/[^a-zA-Z0-9_-]/g, "").slice(-24);

  return {
    id,
    slug,
    artist,
    title,
    url: `${BASE_URL}${slug}`,
    chords: chordsSeen,
    lines,
  };
}

function parseSongListFromMain(html) {
  const mainMatch = html.match(/<main[^>]*>([\s\S]*?)<\/main>/i);
  const block = mainMatch ? mainMatch[1] : html;
  const seen = new Set();
  const songs = [];
  for (const m of block.matchAll(/<a[^>]+href="(\/uk\/[^"]+\/\d+-[^"]+\.html)"[^>]*>([\s\S]*?)<\/a>/gi)) {
    const slug = m[1];
    if (seen.has(slug)) continue;
    seen.add(slug);
    const { artist, title } = splitArtistTitle(m[2]);
    const idMatch = slug.match(/\/(\d+)-[^/]+\.html/);
    songs.push({
      id: idMatch ? idMatch[1] : slug,
      slug,
      artist,
      title,
      url: `${BASE_URL}${slug}`,
    });
  }
  return songs;
}

export default {
  async fetch(request) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);
    const path = url.pathname.replace(/^\/api/, "");

    try {
      if (path === "/" || path === "/health") {
        return jsonResponse({ ok: true, service: "chordbook-mychords-proxy" }, 200, 60);
      }

      if (path === "/search") {
        const q = (url.searchParams.get("q") || "").trim();
        if (!q) return jsonResponse({ artists: [], songs: [] }, 200, 60);

        const upstream = await fetch(
          `${BASE_URL}/uk/ajax/autocomplete?q=${encodeURIComponent(q)}`,
          {
            headers: {
              "User-Agent": UA,
              "X-Requested-With": "XMLHttpRequest",
              Accept: "application/json, text/javascript, */*",
            },
          }
        );
        const data = await upstream.json();
        const artists = [];
        const songs = [];
        for (const item of data.suggestions || []) {
          const slug = item?.data?.url || "";
          const label = decodeHtml(item?.value || "");
          if (slug.endsWith(".html")) {
            const { artist, title } = splitArtistTitle(label);
            const idMatch = slug.match(/\/(\d+)-[^/]+\.html/);
            songs.push({
              id: idMatch ? idMatch[1] : slug,
              slug,
              artist,
              title,
              url: `${BASE_URL}${slug}`,
            });
          } else if (slug) {
            artists.push({ name: label, slug });
          }
        }
        return jsonResponse({ query: q, artists, songs }, 200, 600);
      }

      if (path === "/artist") {
        const slug = safeSlug(url.searchParams.get("slug"));
        const page = Math.max(1, parseInt(url.searchParams.get("page") || "1", 10) || 1);
        if (!slug) return jsonResponse({ error: "Invalid slug" }, 400, 0);

        const cleanBase = slug.endsWith("/") ? slug : `${slug}/`;
        const targetUrl = page > 1 ? `${BASE_URL}${cleanBase}page/${page}/` : `${BASE_URL}${cleanBase}`;
        const upstream = await fetch(targetUrl, { headers: { "User-Agent": UA } });
        const html = await upstream.text();
        const h1Match = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
        const artistName = h1Match ? stripTags(h1Match[1]).trim() : slug;
        const songs = parseSongListFromMain(html);
        const hasNext = html.includes(`/page/${page + 1}/`);
        return jsonResponse({ artist: artistName, slug: cleanBase, page, hasNext, songs }, 200, 1800);
      }

      if (path === "/song") {
        const slug = safeSlug(url.searchParams.get("slug"));
        if (!slug) return jsonResponse({ error: "Invalid slug" }, 400, 0);

        const upstream = await fetch(`${BASE_URL}${slug}`, { headers: { "User-Agent": UA } });
        if (!upstream.ok) return jsonResponse({ error: `Upstream ${upstream.status}` }, 502, 0);
        const html = await upstream.text();
        const song = parseSongHtml(html, slug);
        if (!song) return jsonResponse({ error: "Chords not found on page" }, 404, 0);
        return jsonResponse(song, 200, 3600);
      }

      if (path === "/top") {
        const upstream = await fetch(`${BASE_URL}/uk/top/`, { headers: { "User-Agent": UA } });
        const html = await upstream.text();
        const topMatch = html.match(/<div id="topnews-page">([\s\S]*?)<\/main>/i);
        const songs = parseSongListFromMain(topMatch ? topMatch[1] : html);
        return jsonResponse({ songs }, 200, 1800);
      }

      return jsonResponse({ error: "Not found" }, 404, 0);
    } catch (err) {
      return jsonResponse({ error: String(err) }, 500, 0);
    }
  },
};
