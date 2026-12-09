/**
 * ChordBook Live Multi-Source Proxy Worker (Cloudflare Workers)
 * Aggregates open, non-Cloudflare-blocked chord catalogs in real time:
 *   1. pisennyk.com.ua  (huge Ukrainian + international songbook, inline chords)
 *   2. akkords.org.ua   (modern Ukrainian & rock catalog)
 *   3. guitaretab.com   (massive English / global catalog)
 *
 * Endpoints:
 *   GET /health
 *   GET /search?q=<query>
 *   GET /artist?slug=<pisennyk:/artist-slug>
 *   GET /song?slug=<source:/path>
 */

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
    .replace(/&rsquo;/g, "'")
    .replace(/&lsquo;/g, "'")
    .replace(/&ndash;/g, "–")
    .replace(/&mdash;/g, "—")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(parseInt(dec, 10)));
}

function stripTags(str) {
  return decodeHtml((str || "").replace(/<[^>]+>/g, ""));
}

async function fetchHtml(url, timeoutMs = 9000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        "User-Agent": UA,
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "uk-UA,uk;q=0.9,en-US;q=0.8,en;q=0.7",
      },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

function makeId(prefix, path) {
  let h = 2166136261;
  for (let i = 0; i < path.length; i++) {
    h ^= path.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `${prefix}-${(h >>> 0).toString(36)}`;
}

function extractDivByClass(html, className) {
  const openRe = new RegExp(`<div[^>]*class="[^"]*\\b${className}\\b[^"]*"[^>]*>`, "i");
  const startMatch = openRe.exec(html);
  if (!startMatch) return "";
  const contentStart = startMatch.index + startMatch[0].length;
  let depth = 1;
  const tagRe = /<\/?div\b[^>]*>/gi;
  tagRe.lastIndex = contentStart;
  let m;
  while ((m = tagRe.exec(html)) !== null) {
    if (m[0].startsWith("</")) {
      depth--;
      if (depth === 0) return html.slice(contentStart, m.index);
    } else if (!m[0].endsWith("/>")) {
      depth++;
    }
  }
  return html.slice(contentStart);
}

// ============================================================================
// SOURCE 1: pisennyk.com.ua (Ukrainian + international catalog)
// ============================================================================
const PISENNYK_BLOCKED_FIRST = new Set([
  "top",
  "language",
  "content",
  "korystuvachi",
  "pravyla",
  "formatuvannya",
  "decisions",
  "feedback",
  "search",
  "login",
  "register",
  "about",
  "contact",
  "tag",
  "genre",
  "assets",
  "storage",
]);

async function searchPisennyk(query) {
  const html = await fetchHtml(`https://pisennyk.com.ua/search?q=${encodeURIComponent(query)}`);
  const artists = [];
  const songs = [];
  const seenArtists = new Set();
  const seenSongs = new Set();

  // Artists grid
  for (const m of html.matchAll(
    /<li class="list-group-item">\s*<a[^>]+href="https:\/\/pisennyk\.com\.ua(\/[a-z0-9-]+)"[^>]*>([\s\S]*?)<\/a>/gi
  )) {
    const path = m[1];
    const first = path.slice(1).split("/")[0];
    if (PISENNYK_BLOCKED_FIRST.has(first) || seenArtists.has(path)) continue;
    const h4 = m[2].match(/<h4[^>]*>([\s\S]*?)<\/h4>/i);
    const name = stripTags(h4 ? h4[1] : m[2]).replace(/\s+/g, " ").trim();
    if (!name) continue;
    seenArtists.add(path);
    artists.push({
      name,
      slug: `pisennyk:${path}`,
      source: "pisennyk.com.ua",
    });
    if (artists.length >= 6) break;
  }

  // Songs list
  for (const m of html.matchAll(
    /<a[^>]+href="https:\/\/pisennyk\.com\.ua(\/[a-z0-9-]+\/[a-z0-9-]+)"[^>]*>([\s\S]*?)<\/a>/gi
  )) {
    const path = m[1];
    const first = path.slice(1).split("/")[0];
    if (PISENNYK_BLOCKED_FIRST.has(first) || path.endsWith("/teksty") || seenSongs.has(path)) continue;
    const raw = stripTags(m[2]).replace(/\s+/g, " ").trim();
    if (!raw || raw.length < 2) continue;
    seenSongs.add(path);

    let title = raw;
    let artist = "";
    const dashIdx = raw.lastIndexOf(" - ");
    if (dashIdx > 0) {
      title = raw.slice(0, dashIdx).trim();
      artist = raw.slice(dashIdx + 3).trim();
    } else {
      artist = first.replace(/-/g, " ");
    }

    songs.push({
      id: makeId("pis", path),
      slug: `pisennyk:${path}`,
      artist,
      title,
      url: `https://pisennyk.com.ua${path}`,
      source: "pisennyk.com.ua",
    });
    if (songs.length >= 20) break;
  }

  return { artists, songs };
}

async function fetchPisennykArtist(path) {
  const html = await fetchHtml(`https://pisennyk.com.ua${path}`);
  const h1 = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  const artistName = stripTags(h1 ? h1[1] : path.slice(1)).replace(/\s+/g, " ").trim();

  const songs = [];
  const seen = new Set();
  const ulMatch = html.match(/<ul[^>]*song-list-group[^>]*>([\s\S]*?)<\/ul>/i);
  const scope = ulMatch ? ulMatch[1] : html;
  const prefix = path.endsWith("/") ? path : `${path}/`;

  for (const m of scope.matchAll(/<a[^>]+href="https:\/\/pisennyk\.com\.ua(\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)) {
    const spath = m[1];
    if (!spath.startsWith(prefix) || spath.endsWith("/teksty") || seen.has(spath)) continue;
    seen.add(spath);
    const title = stripTags(m[2]).replace(/\s+/g, " ").trim();
    if (!title) continue;
    songs.push({
      id: makeId("pis", spath),
      slug: `pisennyk:${spath}`,
      artist: artistName,
      title,
      url: `https://pisennyk.com.ua${spath}`,
      source: "pisennyk.com.ua",
    });
  }

  return {
    artist: artistName,
    slug: `pisennyk:${path}`,
    page: 1,
    hasNext: false,
    songs,
  };
}

async function fetchPisennykSong(path) {
  const url = `https://pisennyk.com.ua${path}`;
  const html = await fetchHtml(url);

  let title = "";
  let artist = "";
  const pageRes = html.match(/'page_resource'\s*:\s*(\{[^\n]+\})/);
  if (pageRes) {
    try {
      const obj = JSON.parse(pageRes[1]);
      title = obj.title || "";
      artist = obj.artist || "";
    } catch {
      // fallback below
    }
  }
  if (!title) {
    const h1 = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
    if (h1) {
      const parts = stripTags(h1[1])
        .split(/\n+/)
        .map((s) => s.trim())
        .filter(Boolean);
      title = parts[0] || "";
      artist = parts[1] || artist;
    }
  }

  const block = extractDivByClass(html, "interpretation-content");
  if (!block) return null;

  const chordsSet = new Set();
  const chordsSeen = [];
  const recordChord = (c) => {
    const t = (c || "").trim();
    if (t && !chordsSet.has(t)) {
      chordsSet.add(t);
      chordsSeen.push(t);
    }
  };

  const lines = [];
  const rawLines = block.split(/<br\s*\/?>/i);

  for (const rawLine of rawLines) {
    // Parse inline <code ...>CHORD</code> interleaved with lyric text
    const tokenRe = /<code[^>]*>([\s\S]*?)<\/code>/gi;
    let chordsLine = "";
    let lyricsLine = "";
    let lastIdx = 0;
    let chordCount = 0;
    let m;

    while ((m = tokenRe.exec(rawLine)) !== null) {
      const before = stripTags(rawLine.slice(lastIdx, m.index)).replace(/[\r\n]+/g, "");
      lyricsLine += before;

      const chordAttr = m[0].match(/data-local=['"]([^'"]+)['"]/i);
      const chord = (chordAttr ? decodeHtml(chordAttr[1]) : stripTags(m[1])).trim();
      if (chord) {
        recordChord(chord);
        chordCount++;
        const targetCol = lyricsLine.length;
        if (chordsLine.length > 0 && chordsLine.length >= targetCol) {
          chordsLine += " ";
        } else if (targetCol > chordsLine.length) {
          chordsLine += " ".repeat(targetCol - chordsLine.length);
        }
        chordsLine += chord;
      }
      lastIdx = m.index + m[0].length;
    }

    const tail = stripTags(rawLine.slice(lastIdx)).replace(/[\r\n]+/g, "");
    lyricsLine += tail;

    const cleanChords = chordsLine.replace(/\s+$/, "");
    const cleanLyrics = lyricsLine.replace(/\s+$/, "");

    if (!cleanChords.trim() && !cleanLyrics.trim()) {
      lines.push({ type: "blank" });
    } else if (chordCount > 0 && cleanLyrics.trim()) {
      lines.push({ type: "pair", chords: cleanChords, lyrics: cleanLyrics });
    } else if (chordCount > 0) {
      lines.push({ type: "chords", text: cleanChords });
    } else {
      const trimmed = cleanLyrics.trim();
      if (/^(\[.*\]|\|.*\||(?:Куплет|Приспів|Вступ|Брідж|Програш|Соло|Кінцівка|Intro|Verse|Chorus|Bridge|Outro)[\s\d:.-]*)$/i.test(trimmed)) {
        lines.push({ type: "section", text: trimmed.replace(/^[\[\|]+|[\]\|]+$/g, "").trim() });
      } else {
        lines.push({ type: "lyrics", text: trimmed });
      }
    }
  }

  while (lines.length && lines[0].type === "blank") lines.shift();
  while (lines.length && lines[lines.length - 1].type === "blank") lines.pop();
  if (!lines.length) return null;

  return {
    id: makeId("pis", path),
    slug: `pisennyk:${path}`,
    artist: artist || "Невідомий виконавець",
    title: title || "Без назви",
    url,
    source: "pisennyk.com.ua",
    chords: chordsSeen,
    lines,
  };
}

// ============================================================================
// SOURCE 2: akkords.org.ua (Ukrainian rock, pop, folk catalog)
// ============================================================================
async function searchAkkords(query) {
  const html = await fetchHtml(
    `https://akkords.org.ua/?s=${encodeURIComponent(query)}&post_type=song`
  );
  const songs = [];
  const seen = new Set();

  for (const m of html.matchAll(
    /<a[^>]*class="[^"]*reference-song-row[^"]*"[^>]*href="https:\/\/akkords\.org\.ua(\/song\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi
  )) {
    const path = m[1];
    if (seen.has(path)) continue;
    seen.add(path);
    const body = m[2];
    const nameBlock = body.match(/<span class="reference-song-name">([\s\S]*?)<\/span>\s*<\/span>/i);
    const strong = (nameBlock ? nameBlock[1] : body).match(/<strong>([\s\S]*?)<\/strong>/i);
    const small = (nameBlock ? nameBlock[1] : body).match(/<small>([\s\S]*?)<\/small>/i);
    const title = stripTags(strong ? strong[1] : "").trim();
    const artist = stripTags(small ? small[1] : "").trim();
    if (!title) continue;

    songs.push({
      id: makeId("akk", path),
      slug: `akkords:${path}`,
      artist: artist || "Українські пісні",
      title,
      url: `https://akkords.org.ua${path}`,
      source: "akkords.org.ua",
    });
    if (songs.length >= 16) break;
  }

  return { artists: [], songs };
}

async function fetchAkkordsSong(path) {
  const url = `https://akkords.org.ua${path}`;
  const html = await fetchHtml(url);

  const h1 = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  const title = stripTags(h1 ? h1[1] : "").trim();

  let artist = "";
  const breadcrumbArtist = html.match(/<a[^>]+href="https:\/\/akkords\.org\.ua\/artist\/[^"]+"[^>]*>([\s\S]*?)<\/a>/i) ||
    html.match(/<a[^>]+href="https:\/\/akkords\.org\.ua\/performer\/[^"]+"[^>]*>([\s\S]*?)<\/a>/i) ||
    html.match(/class="[^"]*(?:artist|author|performer)[^"]*"[^>]*>([\s\S]*?)<\/(?:a|span|div|p)>/i);
  if (breadcrumbArtist) {
    artist = stripTags(breadcrumbArtist[1]).replace(/\s+/g, " ").trim();
  }
  if (!artist || artist.toLowerCase() === title.toLowerCase()) {
    const slugParts = path.replace(/^\/song\/|\/$/g, "").split("-");
    artist = slugParts.slice(0, 2).join(" ").replace(/\b\w/g, (c) => c.toUpperCase());
  }

  const block = extractDivByClass(html, "material-chords") || extractDivByClass(html, "lyrics");
  if (!block) return null;

  const chordsSet = new Set();
  const chordsSeen = [];
  const recordChord = (c) => {
    const t = (c || "").trim();
    if (t && !chordsSet.has(t)) {
      chordsSet.add(t);
      chordsSeen.push(t);
    }
  };

  const lines = [];
  const itemRe = /<h3[^>]*class="[^"]*song-section-label[^"]*"[^>]*>([\s\S]*?)<\/h3>|<div[^>]*class="[^"]*imported-song-line[^"]*"[^>]*>([\s\S]*?)<\/div>\s*(?=<div[^>]*class="[^"]*imported-song-line|<h3|$)/gi;

  // Simpler robust walk of h3 and imported-song-line blocks
  const blockRe = /<h3[^>]*>([\s\S]*?)<\/h3>|<div class="imported-song-line">([\s\S]*?)<\/div>\s*<\/div>/gi;
  // Walk manually to handle nested divs inside imported-song-line
  let pos = 0;
  while (pos < block.length) {
    const nextH3 = block.indexOf("<h3", pos);
    const nextLine = block.indexOf('class="imported-song-line"', pos);
    if (nextH3 === -1 && nextLine === -1) break;

    if (nextH3 !== -1 && (nextLine === -1 || nextH3 < nextLine)) {
      const endH3 = block.indexOf("</h3>", nextH3);
      if (endH3 === -1) break;
      const sec = stripTags(block.slice(nextH3, endH3)).trim();
      if (sec) {
        if (lines.length && lines[lines.length - 1].type !== "blank") lines.push({ type: "blank" });
        lines.push({ type: "section", text: sec });
      }
      pos = endH3 + 5;
    } else {
      const divStart = block.lastIndexOf("<div", nextLine);
      const tagEnd = block.indexOf(">", divStart);
      let depth = 1;
      const dRe = /<\/?div\b[^>]*>/gi;
      dRe.lastIndex = tagEnd + 1;
      let dm;
      let closeStart = block.length;
      let closeEnd = block.length;
      while ((dm = dRe.exec(block)) !== null) {
        if (dm[0].startsWith("</")) {
          depth--;
          if (depth === 0) {
            closeStart = dm.index;
            closeEnd = dm.index + dm[0].length;
            break;
          }
        } else if (!dm[0].endsWith("/>")) {
          depth++;
        }
      }
      const inner = block.slice(tagEnd + 1, closeStart);
      pos = closeEnd;

      const chordRow = inner.match(/<div class="imported-chord-row">([\s\S]*?)<\/div>/i);
      const lyricRow = inner.match(/<div class="imported-lyric-row">([\s\S]*?)<\/div>/i);

      let chordsStr = "";
      if (chordRow) {
        for (const cm of chordRow[1].matchAll(/<span[^>]*class="[^"]*chord[^"]*"[^>]*>([\s\S]*?)<\/span>/gi)) {
          const chord = stripTags(cm[1]).trim();
          if (!chord) continue;
          recordChord(chord);
          const leftM = cm[0].match(/left\s*:\s*(\d+)\s*ch/i);
          const col = leftM ? parseInt(leftM[1], 10) : chordsStr.length + (chordsStr ? 2 : 0);
          if (chordsStr.length > 0 && chordsStr.length >= col) {
            chordsStr += " ";
          } else if (col > chordsStr.length) {
            chordsStr += " ".repeat(col - chordsStr.length);
          }
          chordsStr += chord;
        }
      }

      const lyricStr = lyricRow ? stripTags(lyricRow[1]).replace(/\s+$/, "") : "";
      if (!chordsStr.trim() && !lyricStr.trim()) {
        lines.push({ type: "blank" });
      } else if (chordsStr.trim() && lyricStr.trim()) {
        lines.push({ type: "pair", chords: chordsStr.replace(/\s+$/, ""), lyrics: lyricStr });
      } else if (chordsStr.trim()) {
        lines.push({ type: "chords", text: chordsStr.replace(/\s+$/, "") });
      } else {
        lines.push({ type: "lyrics", text: lyricStr.trim() });
      }
    }
  }

  while (lines.length && lines[0].type === "blank") lines.shift();
  while (lines.length && lines[lines.length - 1].type === "blank") lines.pop();
  if (!lines.length) return null;

  return {
    id: makeId("akk", path),
    slug: `akkords:${path}`,
    artist: artist || "akkords.org.ua",
    title: title || "Без назви",
    url,
    source: "akkords.org.ua",
    chords: chordsSeen,
    lines,
  };
}

// ============================================================================
// SOURCE 3: guitaretab.com (Massive English / international catalog)
// ============================================================================
const CHORD_LINE_RE =
  /^[\s|()\[\]\-–/x0-9]*([A-GH][#b]?(?:maj7|maj9|maj|min7|min|m7b5|m7|m9|m6|m11|m|dim7|dim|aug|sus2|sus4|sus|add9|add11|add2|7sus4|5|6|7|9|11|13)?(?:\/[A-GH][#b]?)?[\s|()\[\]\-–/x0-9]*)+$/;
const CHORD_TOK_RE =
  /(?<![A-Za-z0-9#b])([A-GH][#b]?(?:maj7|maj9|maj|min7|min|m7b5|m7|m9|m6|m11|m|dim7|dim|aug|sus2|sus4|sus|add9|add11|add2|7sus4|5|6|7|9|11|13)?(?:\/[A-GH][#b]?)?)(?![A-Za-z0-9#b])/g;

async function searchGuitaretab(query) {
  const html = await fetchHtml(
    `https://www.guitaretab.com/fetch/?type=tab&query=${encodeURIComponent(query)}`
  );
  const songs = [];
  const seen = new Set();

  // Prefer chord sheets over drum/bass tabs
  const allHits = [];
  for (const m of html.matchAll(
    /<a[^>]+href="(\/[a-z0-9]\/([^/"]+)\/\d+\.html)"[^>]*>([\s\S]*?)<\/a>/gi
  )) {
    const path = m[1];
    if (seen.has(path)) continue;
    seen.add(path);
    const label = stripTags(m[3]).replace(/\s+/g, " ").trim();
    if (!label || /\b(drum|bass|guitar pro|gp\d)\b/i.test(label)) continue;
    const artist = m[2]
      .replace(/-/g, " ")
      .replace(/\b\w/g, (c) => c.toUpperCase());
    const isChords = /\bchords?\b/i.test(label);
    allHits.push({
      score: isChords ? 2 : 1,
      item: {
        id: makeId("gt", path),
        slug: `guitaretab:${path}`,
        artist,
        title: label.replace(/\s*\(ver \d+\)/i, "").trim(),
        url: `https://www.guitaretab.com${path}`,
        source: "guitaretab.com",
      },
    });
  }

  allHits.sort((a, b) => b.score - a.score);
  for (const h of allHits.slice(0, 12)) songs.push(h.item);
  return { artists: [], songs };
}

async function fetchGuitaretabSong(path) {
  const url = `https://www.guitaretab.com${path}`;
  const html = await fetchHtml(url);

  const h1 = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  const fullTitle = stripTags(h1 ? h1[1] : "").replace(/\s+/g, " ").replace(/\s+(Chords|Tab)(\s+ver\.?\s*\d+)?\s*$/i, "").trim();
  let artist = "";
  let title = fullTitle;
  const parts = path.split("/").filter(Boolean);
  if (parts.length >= 2) {
    artist = parts[1].replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
  }
  if (fullTitle.includes(" – ")) {
    const idx = fullTitle.indexOf(" – ");
    artist = fullTitle.slice(0, idx).trim();
    title = fullTitle.slice(idx + 3).trim();
  } else if (fullTitle.includes(" - ")) {
    const idx = fullTitle.indexOf(" - ");
    artist = fullTitle.slice(0, idx).trim();
    title = fullTitle.slice(idx + 3).trim();
  }

  const preM = html.match(/<pre[^>]*>([\s\S]*?)<\/pre>/i);
  if (!preM) return null;

  const rawText = stripTags(preM[1]).replace(/\r\n/g, "\n");
  const rawLines = rawText.split("\n");
  const chordsSet = new Set();
  const chordsSeen = [];
  const lines = [];

  for (let i = 0; i < rawLines.length; i++) {
    const cur = rawLines[i].replace(/\s+$/, "");
    const trimmed = cur.trim();
    if (!trimmed) {
      lines.push({ type: "blank" });
      continue;
    }
    if (/^#-+/.test(trimmed) || /^#This file is the author/.test(trimmed)) continue;

    if (/^\[.+\]$/.test(trimmed)) {
      lines.push({ type: "section", text: trimmed.slice(1, -1).trim() });
      continue;
    }

    const isChordLine = CHORD_LINE_RE.test(trimmed) && /[A-GH]/.test(trimmed) && !/^[eBGDAE]\|/.test(trimmed);
    if (isChordLine) {
      for (const cm of trimmed.matchAll(CHORD_TOK_RE)) {
        if (!chordsSet.has(cm[1])) {
          chordsSet.add(cm[1]);
          chordsSeen.push(cm[1]);
        }
      }
      const next = rawLines[i + 1]?.replace(/\s+$/, "") || "";
      const nextTrim = next.trim();
      const nextIsChord = nextTrim && CHORD_LINE_RE.test(nextTrim) && /[A-GH]/.test(nextTrim);
      if (nextTrim && !nextIsChord && !/^\[.+\]$/.test(nextTrim)) {
        lines.push({ type: "pair", chords: cur, lyrics: next });
        i++;
      } else {
        lines.push({ type: "chords", text: cur });
      }
    } else {
      lines.push({ type: "lyrics", text: cur });
    }
  }

  while (lines.length && lines[0].type === "blank") lines.shift();
  while (lines.length && lines[lines.length - 1].type === "blank") lines.pop();
  if (!lines.length) return null;

  return {
    id: makeId("gt", path),
    slug: `guitaretab:${path}`,
    artist: artist || "guitaretab.com",
    title: title || "Untitled",
    url,
    source: "guitaretab.com",
    chords: chordsSeen,
    lines,
  };
}

// ============================================================================
// SOURCE 4: guitarsongs.club (Huge Russian + Ukrainian + English catalog)
// ============================================================================
async function searchGuitarsongs(query) {
  const html = await fetchHtml(
    `https://guitarsongs.club/search?q=${encodeURIComponent(query)}`
  );
  const songs = [];
  const artists = [];
  const seenSongs = new Set();
  const seenArtists = new Set();

  const songsIdx = html.indexOf("<h3>Songs:</h3>");
  const artistsIdx = html.indexOf("<h3>Authors:</h3>");

  // Parse authors if present
  if (artistsIdx !== -1) {
    const artistSlice = songsIdx > artistsIdx ? html.slice(artistsIdx, songsIdx) : html.slice(artistsIdx);
    for (const m of artistSlice.matchAll(
      /<div class="well well-sm[^"]*">\s*<div class="pull-left">\s*<a[^>]+href="(\/author\/\d+[^"]*)"[^>]*>([\s\S]*?)<\/a>/gi
    )) {
      const path = m[1];
      if (seenArtists.has(path)) continue;
      seenArtists.add(path);
      const name = stripTags(m[2]).replace(/\s+/g, " ").trim();
      if (name) {
        artists.push({
          name,
          slug: `guitarsongs:${path}`,
          source: "guitarsongs.club",
        });
      }
      if (artists.length >= 6) break;
    }
  }

  // Parse songs inside <h3>Songs:</h3>
  if (songsIdx !== -1) {
    const songSlice = html.slice(songsIdx);
    for (const m of songSlice.matchAll(
      /<div class="well well-sm[^"]*">\s*<div class="pull-left">\s*<a[^>]+href="(\/song\/\d+)"[^>]*>([\s\S]*?)<\/a>/gi
    )) {
      const path = m[1];
      if (seenSongs.has(path)) continue;
      seenSongs.add(path);
      const raw = stripTags(m[2]).replace(/\s+/g, " ").trim();
      if (!raw) continue;

      let artist = "guitarsongs.club";
      let title = raw;
      const sep = raw.includes(" — ") ? " — " : raw.includes(" - ") ? " - " : null;
      if (sep) {
        const idx = raw.indexOf(sep);
        artist = raw.slice(0, idx).trim();
        title = raw.slice(idx + sep.length).trim();
      }

      songs.push({
        id: makeId("gs", path),
        slug: `guitarsongs:${path}`,
        artist,
        title,
        url: `https://guitarsongs.club${path}`,
        source: "guitarsongs.club",
      });
      if (songs.length >= 20) break;
    }
  }

  return { artists, songs };
}

async function fetchGuitarsongsArtist(path) {
  const html = await fetchHtml(`https://guitarsongs.club${path}`);
  const h = html.match(/<h[123][^>]*>([\s\S]*?)<\/h[123]>/i);
  const artistName = stripTags(h ? h[1] : "").replace(/\s+/g, " ").trim() || "Виконавець";

  const songs = [];
  const seen = new Set();
  const containerIdx = html.indexOf('<div class="container">');
  const scope = containerIdx !== -1 ? html.slice(containerIdx) : html;
  for (const m of scope.matchAll(
    /<div class="well well-sm[^"]*">\s*<div class="pull-left">\s*<a[^>]+href="(\/song\/\d+)"[^>]*>([\s\S]*?)<\/a>/gi
  )) {
    const spath = m[1];
    if (seen.has(spath)) continue;
    seen.add(spath);
    const raw = stripTags(m[2]).replace(/\s+/g, " ").trim();
    if (!raw) continue;
    let title = raw;
    const sep = raw.includes(" — ") ? " — " : raw.includes(" - ") ? " - " : null;
    if (sep) title = raw.slice(raw.indexOf(sep) + sep.length).trim();
    songs.push({
      id: makeId("gs", spath),
      slug: `guitarsongs:${spath}`,
      artist: artistName,
      title,
      url: `https://guitarsongs.club${spath}`,
      source: "guitarsongs.club",
    });
  }
  return {
    artist: artistName,
    slug: `guitarsongs:${path}`,
    page: 1,
    hasNext: false,
    songs,
  };
}

async function fetchGuitarsongsSong(path) {
  const url = `https://guitarsongs.club${path}`;
  const html = await fetchHtml(url);

  let artist = "";
  let title = "";
  const titleTag = html.match(/<title>([\s\S]*?)<\/title>/i);
  if (titleTag) {
    // e.g. "Guitar Songs Club - Муцураев Тимур — Аккорды — Твоя нежная походка"
    const clean = stripTags(titleTag[1]).replace(/^Guitar Songs Club\s*-\s*/i, "").trim();
    const parts = clean.split(/\s*—\s*/);
    if (parts.length >= 3) {
      artist = parts[0].trim();
      title = parts.slice(2).join(" — ").trim();
    } else if (parts.length === 2) {
      artist = parts[0].trim();
      title = parts[1].trim();
    }
  }
  if (!title) {
    const h2 = html.match(/<h2[^>]*>([\s\S]*?)<\/h2>/i);
    title = stripTags(h2 ? h2[1] : "").trim();
  }

  const ttMatch = html.match(/<tt>([\s\S]*?)<\/tt>/i);
  if (!ttMatch) return null;

  let tt = ttMatch[1];
  // Extract chord names from <a ... title="...">CHORD</a> BEFORE stripping/splitting <br>
  const chordsSet = new Set();
  const chordsSeen = [];
  tt = tt.replace(/<a\b[^>]*title="[^"]*"[^>]*>([\s\S]*?)<\/a>/gi, (_, inner) => {
    const c = stripTags(inner).trim();
    if (c && !chordsSet.has(c)) {
      chordsSet.add(c);
      chordsSeen.push(c);
    }
    return inner;
  });
  tt = tt.replace(/<a\b[^>]*>([\s\S]*?)<\/a>/gi, "$1");

  const rawLines = tt.split(/<br\s*\/?>/i).map((l) =>
    stripTags(l).replace(/\r/g, "").replace(/\s+$/, "")
  );

  const lines = [];
  for (let i = 0; i < rawLines.length; i++) {
    const cur = rawLines[i];
    const trimmed = cur.trim();
    if (!trimmed) {
      lines.push({ type: "blank" });
      continue;
    }
    if (
      /^(\[.*\]|\|.*\||(?:Куплет|Припев|Приспів|Вступление|Вступ|Бридж|Брідж|Проигрыш|Програш|Соло|Концовка|Intro|Verse|Chorus|Bridge|Outro)[\s\d:.-]*)$/i.test(
        trimmed
      )
    ) {
      lines.push({ type: "section", text: trimmed.replace(/^[\[\|]+|[\]\|]+$/g, "").trim() });
      continue;
    }

    const isChordLine = CHORD_LINE_RE.test(trimmed) && /[A-GH]/.test(trimmed);
    if (isChordLine) {
      for (const cm of trimmed.matchAll(CHORD_TOK_RE)) {
        if (!chordsSet.has(cm[1])) {
          chordsSet.add(cm[1]);
          chordsSeen.push(cm[1]);
        }
      }
      const next = rawLines[i + 1] || "";
      const nextTrim = next.trim();
      const nextIsChord = nextTrim && CHORD_LINE_RE.test(nextTrim) && /[A-GH]/.test(nextTrim);
      if (nextTrim && !nextIsChord) {
        lines.push({ type: "pair", chords: cur, lyrics: next });
        i++;
      } else {
        lines.push({ type: "chords", text: cur });
      }
    } else {
      lines.push({ type: "lyrics", text: cur });
    }
  }

  while (lines.length && lines[0].type === "blank") lines.shift();
  while (lines.length && lines[lines.length - 1].type === "blank") lines.pop();
  if (!lines.length) return null;

  return {
    id: makeId("gs", path),
    slug: `guitarsongs:${path}`,
    artist: artist || "guitarsongs.club",
    title: title || "Без назви",
    url,
    source: "guitarsongs.club",
    chords: chordsSeen,
    lines,
  };
}

// ============================================================================
// WORKER ROUTER
// ============================================================================
export default {
  async fetch(request) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);
    const path = url.pathname.replace(/^\/api/, "");

    try {
      if (path === "/" || path === "/health") {
        return jsonResponse(
          {
            ok: true,
            service: "chordbook-live-proxy-v2",
            sources: ["guitarsongs.club", "pisennyk.com.ua", "akkords.org.ua", "guitaretab.com"],
          },
          200,
          60
        );
      }

      if (path === "/search") {
        const q = (url.searchParams.get("q") || "").trim();
        if (!q) return jsonResponse({ query: "", artists: [], songs: [] }, 200, 60);

        const hasCyrillic = /[а-яіїєґА-ЯІЇЄҐ]/.test(q);
        const tasks = hasCyrillic
          ? [searchGuitarsongs(q), searchAkkords(q), searchPisennyk(q)]
          : [searchGuitaretab(q), searchGuitarsongs(q), searchPisennyk(q), searchAkkords(q)];

        const settled = await Promise.allSettled(tasks);
        const artists = [];
        const songs = [];
        const seenArtists = new Set();
        const seenSongKeys = new Set();

        for (const res of settled) {
          if (res.status !== "fulfilled" || !res.value) continue;
          for (const a of res.value.artists || []) {
            const ak = (a.name || "").toLowerCase();
            if (seenArtists.has(ak)) continue;
            seenArtists.add(ak);
            artists.push(a);
          }
          for (const s of res.value.songs || []) {
            const key = `${(s.artist || "").toLowerCase()}|${(s.title || "").toLowerCase()}`;
            if (seenSongKeys.has(key)) continue;
            seenSongKeys.add(key);
            songs.push(s);
          }
        }

        // Boost exact/relevant matches to the top
        const qLower = q.toLowerCase();
        const qTokens = qLower.split(/\s+/).filter(Boolean);
        songs.sort((a, b) => {
          const score = (s) => {
            const titleL = (s.title || "").toLowerCase();
            const artistL = (s.artist || "").toLowerCase();
            const hay = `${artistL} ${titleL}`;
            let pts = 0;
            if (titleL.includes(qLower)) pts += 12;
            if (hay.includes(qLower)) pts += 8;
            let matchedAll = true;
            for (const tok of qTokens) {
              if (hay.includes(tok)) pts += 4;
              else matchedAll = false;
            }
            if (matchedAll) pts += 10;
            if (titleL === qLower) pts += 10;
            if (/\bcover\b/i.test(s.title)) pts -= 3;
            return pts;
          };
          return score(b) - score(a);
        });

        // Fallback to guitaretab if Cyrillic query returned nothing
        if (hasCyrillic && !songs.length && !artists.length) {
          try {
            const gt = await searchGuitaretab(q);
            songs.push(...gt.songs);
          } catch {
            // ignore
          }
        }

        return jsonResponse({ query: q, artists: artists.slice(0, 8), songs: songs.slice(0, 35) }, 200, 600);
      }

      if (path === "/artist") {
        const slug = (url.searchParams.get("slug") || "").trim();
        if (slug.includes("..")) return jsonResponse({ error: "Invalid path" }, 400, 0);
        if (slug.startsWith("pisennyk:/")) {
          const data = await fetchPisennykArtist(slug.slice("pisennyk:".length));
          return jsonResponse(data, 200, 1800);
        }
        if (slug.startsWith("guitarsongs:/")) {
          const data = await fetchGuitarsongsArtist(slug.slice("guitarsongs:".length));
          return jsonResponse(data, 200, 1800);
        }
        return jsonResponse({ error: "Unsupported artist slug" }, 400, 0);
      }

      if (path === "/song") {
        const slug = (url.searchParams.get("slug") || "").trim();
        if (!slug || slug.includes("..")) {
          return jsonResponse({ error: "Invalid slug" }, 400, 0);
        }

        let song = null;
        if (slug.startsWith("guitarsongs:/")) {
          song = await fetchGuitarsongsSong(slug.slice("guitarsongs:".length));
        } else if (slug.startsWith("pisennyk:/")) {
          song = await fetchPisennykSong(slug.slice("pisennyk:".length));
        } else if (slug.startsWith("akkords:/")) {
          song = await fetchAkkordsSong(slug.slice("akkords:".length));
        } else if (slug.startsWith("guitaretab:/")) {
          song = await fetchGuitaretabSong(slug.slice("guitaretab:".length));
        } else {
          return jsonResponse({ error: "Unsupported song source" }, 400, 0);
        }

        if (!song) return jsonResponse({ error: "Не вдалося розпарсити акорди пісні" }, 404, 0);
        return jsonResponse(song, 200, 3600);
      }

      return jsonResponse({ error: "Not found" }, 404, 0);
    } catch (err) {
      return jsonResponse({ error: String(err?.message || err) }, 500, 0);
    }
  },
};
