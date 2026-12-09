import { APP_CONFIG } from "./config.js";

const KEYS = {
  PROXY_URL: "chordbook_proxy_url",
  FAVORITES: "chordbook_favorites_v1",
  CACHE: "chordbook_song_cache_v1",
  RECENT: "chordbook_recent_v1",
  SETTINGS: "chordbook_settings_v1",
};

let starterSongsCache = null;

function readJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key, val) {
  try {
    localStorage.setItem(key, JSON.stringify(val));
  } catch {
    // Storage quota guard: trim recent cache if full
    if (key === KEYS.CACHE) {
      const entries = Object.entries(val).slice(-35);
      try {
        localStorage.setItem(key, JSON.stringify(Object.fromEntries(entries)));
      } catch {
        // ignore
      }
    }
  }
}

export function getSettings() {
  return {
    theme: "dark",
    fontSize: 15,
    useEuropeanH: false,
    preferFlats: false,
    ...readJson(KEYS.SETTINGS, {}),
  };
}

export function saveSettings(patch) {
  const merged = { ...getSettings(), ...patch };
  writeJson(KEYS.SETTINGS, merged);
  return merged;
}

export function getProxyUrl() {
  const saved = (localStorage.getItem(KEYS.PROXY_URL) || "").trim();
  if (saved) return saved.replace(/\/+$/, "");

  const configured = (APP_CONFIG.proxyUrl || "").trim();
  if (configured) return configured.replace(/\/+$/, "");

  // Local dev server (python server.py) exposes /api/*
  const host = window.location.hostname;
  if (host === "localhost" || host === "127.0.0.1" || host.startsWith("192.168.") || host.startsWith("10.")) {
    return `${window.location.origin}/api`;
  }
  return "";
}

export function setProxyUrl(url) {
  const clean = (url || "").trim().replace(/\/+$/, "");
  if (clean) localStorage.setItem(KEYS.PROXY_URL, clean);
  else localStorage.removeItem(KEYS.PROXY_URL);
}

export async function testProxyConnection(customUrl) {
  const base = (customUrl ?? getProxyUrl()).trim().replace(/\/+$/, "");
  if (!base) return { ok: false, reason: "empty" };
  try {
    const res = await fetch(`${base}/health`, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) return { ok: false, reason: `HTTP ${res.status}` };
    const data = await res.json();
    return { ok: Boolean(data?.ok), service: data?.service || "proxy" };
  } catch (err) {
    return { ok: false, reason: err.message || "Помилка з'єднання" };
  }
}

export async function loadStarterCatalog() {
  if (starterSongsCache) return starterSongsCache;
  try {
    const res = await fetch("./data/songs.json");
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    starterSongsCache = Array.isArray(data.songs) ? data.songs : [];
  } catch {
    starterSongsCache = [];
  }
  return starterSongsCache;
}

export function getCachedSongsMap() {
  return readJson(KEYS.CACHE, {});
}

export function cacheSong(song) {
  if (!song || !song.id) return;
  const map = getCachedSongsMap();
  map[String(song.id)] = song;
  writeJson(KEYS.CACHE, map);
}

export function getFavorites() {
  return readJson(KEYS.FAVORITES, []);
}

export function isFavorite(songId) {
  return getFavorites().some((s) => String(s.id) === String(songId));
}

export function toggleFavorite(song) {
  const favs = getFavorites();
  const idx = favs.findIndex((s) => String(s.id) === String(song.id));
  if (idx >= 0) {
    favs.splice(idx, 1);
    writeJson(KEYS.FAVORITES, favs);
    return false;
  }
  const copy = { ...song, savedAt: Date.now() };
  favs.unshift(copy);
  writeJson(KEYS.FAVORITES, favs);
  cacheSong(song);
  return true;
}

export function addCustomSong({ artist, title, rawText }) {
  const lines = [];
  const chordsSet = new Set();
  const chordLineRe = /^[\s|()\-–/]*([A-GH][#b]?(?:maj|min|m|dim|aug|sus|add|\d)*(?:\/[A-GH][#b]?)?[\s|()\-–/]*)+$/;

  const rawLines = rawText.replace(/\r\n/g, "\n").split("\n");
  for (let i = 0; i < rawLines.length; i++) {
    const cur = rawLines[i];
    const trimmed = cur.trim();
    if (!trimmed) {
      lines.push({ type: "blank" });
      continue;
    }
    if (/^\[.+\]$/.test(trimmed) || /^\|.+\|$/.test(trimmed)) {
      lines.push({ type: "section", text: trimmed.replace(/^[\[\|]+|[\]\|]+$/g, "").trim() });
      continue;
    }
    if (chordLineRe.test(trimmed)) {
      for (const tok of trimmed.split(/\s+/)) {
        if (/^[A-GH]/.test(tok)) chordsSet.add(tok.replace(/[^A-Za-z0-9#b/]/g, ""));
      }
      const next = rawLines[i + 1];
      if (next && next.trim() && !chordLineRe.test(next.trim()) && !/^\[.+\]$/.test(next.trim())) {
        lines.push({ type: "pair", chords: cur.trimEnd(), lyrics: next.trimEnd() });
        i++;
      } else {
        lines.push({ type: "chords", text: cur.trimEnd() });
      }
    } else {
      lines.push({ type: "lyrics", text: trimmed });
    }
  }

  const song = {
    id: `custom-${Date.now()}`,
    slug: "",
    artist: artist.trim() || "Мої пісні",
    title: title.trim() || "Без назви",
    url: "",
    isCustom: true,
    chords: [...chordsSet],
    lines,
    savedAt: Date.now(),
  };

  const favs = getFavorites();
  favs.unshift(song);
  writeJson(KEYS.FAVORITES, favs);
  cacheSong(song);
  return song;
}

export function recordRecent(song) {
  if (!song || !song.id) return;
  const recent = readJson(KEYS.RECENT, []).filter((s) => String(s.id) !== String(song.id));
  recent.unshift({
    id: song.id,
    slug: song.slug,
    artist: song.artist,
    title: song.title,
    url: song.url,
    chords: song.chords || [],
  });
  writeJson(KEYS.RECENT, recent.slice(0, 20));
}

export function getRecent() {
  return readJson(KEYS.RECENT, []);
}

export function searchLocalSongs(query, starterSongs) {
  const q = query.trim().toLowerCase();
  const favs = getFavorites();
  const cached = Object.values(getCachedSongsMap());

  const byId = new Map();
  for (const s of [...favs, ...cached, ...(starterSongs || [])]) {
    if (s && s.id && !byId.has(String(s.id))) {
      byId.set(String(s.id), s);
    }
  }
  const all = [...byId.values()];
  if (!q) return all;

  const tokens = q.split(/\s+/).filter(Boolean);
  return all.filter((s) => {
    const hay = `${s.artist || ""} ${s.title || ""}`.toLowerCase();
    return tokens.every((t) => hay.includes(t));
  });
}

export async function searchRemote(query) {
  const base = getProxyUrl();
  if (!base) return { liveAvailable: false, artists: [], songs: [] };

  const res = await fetch(`${base}/search?q=${encodeURIComponent(query)}`, {
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new Error(`Помилка сервера (${res.status})`);
  const data = await res.json();
  return {
    liveAvailable: true,
    artists: data.artists || [],
    songs: data.songs || [],
  };
}

export async function fetchArtistPage(slug, page = 1) {
  const base = getProxyUrl();
  if (!base) throw new Error("Живий пошук не підключено (перевірте URL проксі в Налаштуваннях).");

  const res = await fetch(
    `${base}/artist?slug=${encodeURIComponent(slug)}&page=${page}`,
    { signal: AbortSignal.timeout(12000) }
  );
  if (!res.ok) throw new Error(`Не вдалося завантажити виконавця (${res.status})`);
  return res.json();
}

export async function loadFullSong(songRef) {
  const id = String(songRef.id || "");
  // 1. Check favorites (always full)
  const fav = getFavorites().find((s) => String(s.id) === id);
  if (fav && Array.isArray(fav.lines) && fav.lines.length) {
    recordRecent(fav);
    return fav;
  }
  // 2. Check offline song cache
  const cached = getCachedSongsMap()[id];
  if (cached && Array.isArray(cached.lines) && cached.lines.length) {
    recordRecent(cached);
    return cached;
  }
  // 3. Check starter catalog
  const starter = await loadStarterCatalog();
  const inStarter = starter.find((s) => String(s.id) === id || (songRef.slug && s.slug === songRef.slug));
  if (inStarter && Array.isArray(inStarter.lines) && inStarter.lines.length) {
    cacheSong(inStarter);
    recordRecent(inStarter);
    return inStarter;
  }
  // 4. Live fetch from proxy
  const base = getProxyUrl();
  if (!base) {
    throw new Error("Ця пісня ще не збережена офлайн. Підключіть Cloudflare Worker у Налаштуваннях.");
  }
  if (!songRef.slug) {
    throw new Error("Немає посилання на пісню.");
  }
  const res = await fetch(`${base}/song?slug=${encodeURIComponent(songRef.slug)}`, {
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error(errBody.error || `Не вдалося завантажити акорди (${res.status})`);
  }
  const fullSong = await res.json();
  cacheSong(fullSong);
  recordRecent(fullSong);
  return fullSong;
}
