import {
  addCustomSong,
  fetchArtistPage,
  getFavorites,
  getProxyUrl,
  getRecent,
  getSettings,
  isFavorite,
  loadFullSong,
  loadStarterCatalog,
  saveSettings,
  searchLocalSongs,
  searchRemote,
  setProxyUrl,
  testProxyConnection,
  toggleFavorite,
} from "./api.js";
import {
  buildChordSvg,
  renderClickableChordLine,
  transposeChord,
  transposeChordLine,
} from "./chords.js";

// ==================== STATE ====================
const state = {
  settings: getSettings(),
  starterSongs: [],
  liveOnline: false,
  searchQuery: "",
  searchTimer: null,
  searchSeq: 0,
  artistBrowse: null, // { name, slug, page, hasNext, songs }
  currentSong: null,
  transpose: 0,
  scrolling: false,
  scrollSpeed: 1.5, // 0.5 .. 5.0
  scrollRaf: null,
  scrollLastTs: 0,
  scrollRemainder: 0,
  wakeLock: null,
};

// ==================== DOM REFS ====================
const $ = (id) => document.getElementById(id);

const els = {
  statusPill: $("status-pill"),
  searchInput: $("search-input"),
  searchClear: $("search-clear"),
  quickChips: $("quick-chips"),
  artistBanner: $("artist-banner"),
  artistBannerTitle: $("artist-banner-title"),
  artistBackBtn: $("artist-back-btn"),
  resultsContainer: $("results-container"),

  savedContainer: $("saved-container"),
  openCustomBtn: $("open-custom-btn"),

  proxyUrlInput: $("proxy-url-input"),
  saveProxyBtn: $("save-proxy-btn"),
  proxyTestStatus: $("proxy-test-status"),
  themeToggle: $("theme-toggle"),
  toggleEuropeanH: $("toggle-european-h"),
  toggleFlats: $("toggle-flats"),

  songReader: $("song-reader"),
  readerBack: $("reader-back"),
  readerTitle: $("reader-title"),
  readerArtist: $("reader-artist"),
  readerFav: $("reader-fav"),
  readerScroll: $("reader-scroll"),
  chordsStrip: $("chords-strip"),
  songSheet: $("song-sheet"),
  readerFooter: $("reader-footer"),

  transposeDown: $("transpose-down"),
  transposeValue: $("transpose-value"),
  transposeUp: $("transpose-up"),
  scrollToggle: $("scroll-toggle"),
  scrollSlower: $("scroll-slower"),
  scrollFaster: $("scroll-faster"),
  scrollSpeedVal: $("scroll-speed-val"),
  fontDown: $("font-down"),
  fontUp: $("font-up"),

  chordModal: $("chord-modal"),
  chordModalTitle: $("chord-modal-title"),
  chordModalClose: $("chord-modal-close"),
  chordDiagramBox: $("chord-diagram-box"),

  customModal: $("custom-modal"),
  customModalClose: $("custom-modal-close"),
  customSongForm: $("custom-song-form"),
  customArtist: $("custom-artist"),
  customTitle: $("custom-title"),
  customBody: $("custom-body"),

  toast: $("toast"),
};

// ==================== HELPERS ====================
function esc(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

let toastTimer = null;
function showToast(msg) {
  els.toast.textContent = msg;
  els.toast.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.add("hidden"), 2300);
}

function applySettings() {
  const { theme, fontSize, useEuropeanH, preferFlats } = state.settings;
  document.documentElement.setAttribute("data-theme", theme);
  const metaColor = document.getElementById("meta-theme-color");
  if (metaColor) metaColor.setAttribute("content", theme === "light" ? "#F8F6F1" : "#111214");
  document.documentElement.style.setProperty("--song-font-size", `${fontSize}px`);

  els.toggleEuropeanH.checked = Boolean(useEuropeanH);
  els.toggleFlats.checked = Boolean(preferFlats);
  els.themeToggle.querySelectorAll("button").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.theme === theme);
  });
}

// ==================== PROXY HEALTH ====================
async function refreshProxyStatus() {
  const url = getProxyUrl();
  els.proxyUrlInput.value = localStorage.getItem("chordbook_proxy_url") || (url.endsWith("/api") ? "" : url);

  if (!url) {
    state.liveOnline = false;
    els.statusPill.className = "status-pill offline";
    els.statusPill.querySelector(".status-label").textContent = "Офлайн-база";
    els.proxyTestStatus.className = "proxy-status";
    els.proxyTestStatus.textContent = "Проксі ще не підключено — працює вбудована офлайн-база.";
    return;
  }

  const res = await testProxyConnection(url);
  state.liveOnline = res.ok;
  if (res.ok) {
    els.statusPill.className = "status-pill online";
    els.statusPill.querySelector(".status-label").textContent = "Онлайн • mychords";
    els.proxyTestStatus.className = "proxy-status ok";
    els.proxyTestStatus.textContent = `Підключено до живого парсера (${url})`;
  } else {
    els.statusPill.className = "status-pill offline";
    els.statusPill.querySelector(".status-label").textContent = "Офлайн-база";
    els.proxyTestStatus.className = "proxy-status err";
    els.proxyTestStatus.textContent = `Немає зв'язку з проксі (${res.reason}). Працює локальна база.`;
  }
}

// ==================== TABS ====================
function switchTab(tabName) {
  document.querySelectorAll(".tab-view").forEach((v) => v.classList.remove("active"));
  document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
  $(`view-${tabName}`)?.classList.add("active");
  document.querySelector(`.tab-btn[data-tab="${tabName}"]`)?.classList.add("active");

  if (tabName === "saved") renderSavedTab();
}

// ==================== SEARCH & CATALOG ====================
function renderSongRows(songs, { badgeText } = {}) {
  return `<div class="song-list">${songs
    .map((s) => {
      const chordsCount = Array.isArray(s.chords) && s.chords.length ? `${s.chords.length} ак.` : badgeText || "mychords";
      const muted = !(Array.isArray(s.chords) && s.chords.length);
      return `
        <button type="button" class="song-row" data-song-id="${esc(s.id)}" data-song-slug="${esc(s.slug || "")}" data-song-artist="${esc(s.artist || "")}" data-song-title="${esc(s.title || "")}">
          <div class="song-row-main">
            <div class="song-row-title">${esc(s.title)}</div>
            <div class="song-row-artist">${esc(s.artist)}</div>
          </div>
          <span class="row-badge ${muted ? "muted" : ""}">${esc(chordsCount)}</span>
        </button>`;
    })
    .join("")}</div>`;
}

function renderArtistRows(artists) {
  return `<div class="song-list">${artists
    .map(
      (a) => `
      <button type="button" class="song-row" data-artist-slug="${esc(a.slug)}" data-artist-name="${esc(a.name)}">
        <div class="song-row-main">
          <div class="song-row-title">${esc(a.name)}</div>
          <div class="song-row-artist">Усі пісні виконавця на mychords.net</div>
        </div>
        <span class="row-badge">Каталог →</span>
      </button>`
    )
    .join("")}</div>`;
}

function renderStarterHome() {
  els.artistBanner.classList.add("hidden");
  const recent = getRecent();
  let html = "";

  if (recent.length) {
    html += `<div class="section-heading"><span>Нещодавно відкриті</span><span>${recent.length}</span></div>`;
    html += renderSongRows(recent.slice(0, 5));
  }

  html += `<div class="section-heading"><span>Популярні пісні (Офлайн-база)</span><span>${state.starterSongs.length}</span></div>`;
  if (state.starterSongs.length) {
    html += renderSongRows(state.starterSongs);
  } else {
    html += `<div class="empty-state"><strong>Каталог порожній</strong>Запустіть пошук або додайте пісні.</div>`;
  }
  els.resultsContainer.innerHTML = html;
}

async function performSearch(query) {
  const q = query.trim();
  state.searchQuery = q;
  state.artistBrowse = null;
  els.artistBanner.classList.add("hidden");
  els.searchClear.classList.toggle("hidden", !q);

  // Highlight active chip
  els.quickChips.querySelectorAll(".chip").forEach((c) => {
    c.classList.toggle("active", c.dataset.query.toLowerCase() === q.toLowerCase());
  });

  if (!q) {
    renderStarterHome();
    return;
  }

  const seq = ++state.searchSeq;
  const localMatches = searchLocalSongs(q, state.starterSongs);

  // Render local matches immediately + loading indicator if live proxy is configured
  const hasProxy = Boolean(getProxyUrl());
  let initialHtml = "";
  if (hasProxy) {
    initialHtml += `<div class="loading-bar"><span class="spinner"></span><span>Шукаємо «${esc(q)}» на mychords.net...</span></div>`;
  }
  if (localMatches.length) {
    initialHtml += `<div class="section-heading"><span>У локальній базі</span><span>${localMatches.length}</span></div>`;
    initialHtml += renderSongRows(localMatches);
  }
  if (!hasProxy && !localMatches.length) {
    initialHtml = `
      <div class="empty-state">
        <strong>У локальній базі нічого не знайдено</strong>
        Щоб шукати будь-яку з 280 000+ пісень на mychords.net, підключіть безкоштовний Cloudflare Worker у вкладці «Налаштування».
      </div>`;
  }
  els.resultsContainer.innerHTML = initialHtml;

  if (!hasProxy) return;

  try {
    const remote = await searchRemote(q);
    if (seq !== state.searchSeq) return; // Stale search

    let html = "";
    if (remote.artists.length) {
      html += `<div class="section-heading"><span>Виконавці на mychords.net</span><span>${remote.artists.length}</span></div>`;
      html += renderArtistRows(remote.artists);
    }

    // Deduplicate remote songs against local matches
    const seenIds = new Set(localMatches.map((s) => String(s.id)));
    const uniqueRemoteSongs = remote.songs.filter((s) => !seenIds.has(String(s.id)));

    if (remote.songs.length) {
      html += `<div class="section-heading"><span>Пісні на mychords.net</span><span>${remote.songs.length}</span></div>`;
      html += renderSongRows(remote.songs, { badgeText: "Онлайн" });
    }

    if (localMatches.length) {
      const remainingLocal = localMatches.filter((s) => !remote.songs.some((r) => String(r.id) === String(s.id)));
      if (remainingLocal.length) {
        html += `<div class="section-heading"><span>Збережено офлайн</span><span>${remainingLocal.length}</span></div>`;
        html += renderSongRows(remainingLocal);
      }
    }

    if (!remote.artists.length && !remote.songs.length && !localMatches.length) {
      html = `<div class="empty-state"><strong>Нічого не знайдено</strong>Спробуйте інше написання назви або виконавця.</div>`;
    }

    els.resultsContainer.innerHTML = html;
  } catch (err) {
    if (seq !== state.searchSeq) return;
    let fallback = `<div class="loading-bar" style="color:var(--danger)">Живий пошук тимчасово недоступний: ${esc(err.message)}</div>`;
    if (localMatches.length) {
      fallback += `<div class="section-heading"><span>У локальній базі</span><span>${localMatches.length}</span></div>`;
      fallback += renderSongRows(localMatches);
    }
    els.resultsContainer.innerHTML = fallback;
  }
}

async function openArtistCatalog(slug, name, page = 1, append = false) {
  els.artistBanner.classList.remove("hidden");
  els.artistBannerTitle.textContent = name || "Виконавець";

  if (!append) {
    els.resultsContainer.innerHTML = `<div class="loading-bar"><span class="spinner"></span><span>Завантажуємо пісні ${esc(name)}...</span></div>`;
  }

  try {
    const data = await fetchArtistPage(slug, page);
    const prevSongs = append && state.artistBrowse ? state.artistBrowse.songs : [];
    const combined = [...prevSongs, ...data.songs];
    state.artistBrowse = {
      name: data.artist || name,
      slug: data.slug || slug,
      page: data.page || page,
      hasNext: Boolean(data.hasNext),
      songs: combined,
    };

    els.artistBannerTitle.textContent = state.artistBrowse.name;
    let html = `<div class="section-heading"><span>Пісні виконавця</span><span>${combined.length}</span></div>`;
    html += renderSongRows(combined, { badgeText: "Онлайн" });
    if (state.artistBrowse.hasNext) {
      html += `<button type="button" id="artist-load-more" class="load-more-btn">Завантажити ще пісні...</button>`;
    }
    els.resultsContainer.innerHTML = html;
  } catch (err) {
    els.resultsContainer.innerHTML = `<div class="empty-state"><strong>Помилка завантаження</strong>${esc(err.message)}</div>`;
  }
}

// ==================== SAVED TAB ====================
function renderSavedTab() {
  const favs = getFavorites();
  const recent = getRecent();
  let html = "";

  html += `<div class="section-heading"><span>Обрані пісні</span><span>${favs.length}</span></div>`;
  if (favs.length) {
    html += renderSongRows(favs);
  } else {
    html += `<div class="empty-state"><strong>Ще немає обраних пісень</strong>Відкрийте будь-яку пісню і натисніть іконку закладки зверху, щоб зберегти її офлайн.</div>`;
  }

  if (recent.length) {
    html += `<div class="section-heading"><span>Кешовані (нещодавні)</span><span>${recent.length}</span></div>`;
    html += renderSongRows(recent);
  }

  els.savedContainer.innerHTML = html;
}

// ==================== SONG READER ====================
async function openSong(songRef) {
  stopAutoScroll();
  state.transpose = 0;

  els.readerTitle.textContent = songRef.title || "Завантаження...";
  els.readerArtist.textContent = songRef.artist || "mychords.net";
  els.chordsStrip.innerHTML = "";
  els.songSheet.innerHTML = `<div class="loading-bar"><span class="spinner"></span><span>Парсимо акорди пісні...</span></div>`;
  els.readerFooter.innerHTML = "";
  els.songReader.classList.remove("hidden");
  els.readerScroll.scrollTop = 0;

  try {
    const fullSong = await loadFullSong(songRef);
    state.currentSong = fullSong;
    renderCurrentSong();
  } catch (err) {
    els.songSheet.innerHTML = `<div class="empty-state"><strong>Не вдалося відкрити пісню</strong>${esc(err.message)}</div>`;
  }
}

function renderCurrentSong() {
  const song = state.currentSong;
  if (!song) return;

  const t = state.transpose;
  const opts = {
    preferFlats: state.settings.preferFlats,
    useEuropeanH: state.settings.useEuropeanH,
  };

  els.readerTitle.textContent = song.title;
  els.readerArtist.textContent = song.artist;
  els.readerFav.classList.toggle("saved", isFavorite(song.id));
  els.transposeValue.textContent = t > 0 ? `+${t}` : String(t);

  // Chords summary strip
  const uniqueChords = (song.chords || []).map((c) => transposeChord(c, t, opts));
  const deduped = [...new Set(uniqueChords)];
  if (deduped.length) {
    els.chordsStrip.classList.remove("hidden");
    els.chordsStrip.innerHTML = deduped
      .map((c) => `<button type="button" class="chord-pill" data-chord="${esc(c)}">${esc(c)}</button>`)
      .join("");
  } else {
    els.chordsStrip.classList.add("hidden");
  }

  // Render song lines
  const htmlParts = [];
  for (const line of song.lines || []) {
    if (line.type === "blank") {
      htmlParts.push(`<div class="line-blank"></div>`);
    } else if (line.type === "section") {
      htmlParts.push(`<div class="line-section">${esc(line.text)}</div>`);
    } else if (line.type === "pair") {
      const trChords = transposeChordLine(line.chords || "", t, opts);
      htmlParts.push(
        `<div class="line-pair">` +
          `<div class="line-chords">${renderClickableChordLine(trChords)}</div>` +
          `<div class="line-lyrics">${esc(line.lyrics || "")}</div>` +
        `</div>`
      );
    } else if (line.type === "chords") {
      const trChords = transposeChordLine(line.text || "", t, opts);
      htmlParts.push(`<div class="line-chords">${renderClickableChordLine(trChords)}</div>`);
    } else {
      htmlParts.push(`<div class="line-lyrics">${esc(line.text || "")}</div>`);
    }
  }

  els.songSheet.innerHTML = htmlParts.join("");

  if (song.url) {
    els.readerFooter.innerHTML = `<span>Джерело: mychords.net</span><a href="${esc(song.url)}" target="_blank" rel="noopener">Відкрити оригінал ↗</a>`;
  } else {
    els.readerFooter.innerHTML = `<span>Власна пісня • Збережено офлайн</span>`;
  }
}

function closeSongReader() {
  stopAutoScroll();
  els.songReader.classList.add("hidden");
  state.currentSong = null;
}

// ==================== AUTO-SCROLL + WAKE LOCK ====================
async function requestWakeLock() {
  try {
    if ("wakeLock" in navigator && !state.wakeLock) {
      state.wakeLock = await navigator.wakeLock.request("screen");
    }
  } catch {
    // Ignore on unsupported browsers
  }
}

function releaseWakeLock() {
  try {
    if (state.wakeLock) {
      state.wakeLock.release();
      state.wakeLock = null;
    }
  } catch {
    // ignore
  }
}

function scrollStep(ts) {
  if (!state.scrolling) return;
  if (!state.scrollLastTs) state.scrollLastTs = ts;
  const dt = Math.min(100, ts - state.scrollLastTs) / 1000;
  state.scrollLastTs = ts;

  // Pixels per second calibrated for comfortable guitar playing
  const pxPerSec = state.scrollSpeed * 22;
  state.scrollRemainder += pxPerSec * dt;
  const wholePx = Math.floor(state.scrollRemainder);

  if (wholePx >= 1) {
    state.scrollRemainder -= wholePx;
    const el = els.readerScroll;
    el.scrollTop += wholePx;

    if (el.scrollTop + el.clientHeight >= el.scrollHeight - 2) {
      stopAutoScroll();
      showToast("Кінець пісні");
      return;
    }
  }

  state.scrollRaf = requestAnimationFrame(scrollStep);
}

function startAutoScroll() {
  if (state.scrolling) return;
  state.scrolling = true;
  state.scrollLastTs = 0;
  state.scrollRemainder = 0;
  els.scrollToggle.textContent = "⏸";
  els.scrollToggle.classList.add("playing");
  requestWakeLock();
  state.scrollRaf = requestAnimationFrame(scrollStep);
}

function stopAutoScroll() {
  if (!state.scrolling) return;
  state.scrolling = false;
  if (state.scrollRaf) cancelAnimationFrame(state.scrollRaf);
  state.scrollRaf = null;
  els.scrollToggle.textContent = "▶";
  els.scrollToggle.classList.remove("playing");
  releaseWakeLock();
}

function updateScrollSpeed(delta) {
  state.scrollSpeed = Math.round(Math.min(5.0, Math.max(0.5, state.scrollSpeed + delta)) * 10) / 10;
  els.scrollSpeedVal.textContent = `${state.scrollSpeed.toFixed(1)}×`;
}

// ==================== CHORD DIAGRAM MODAL ====================
function openChordDiagram(chordName) {
  els.chordModalTitle.textContent = chordName;
  els.chordDiagramBox.innerHTML = buildChordSvg(chordName);
  els.chordModal.classList.remove("hidden");
}

function closeChordDiagram() {
  els.chordModal.classList.add("hidden");
}

// ==================== EVENT WIRING ====================
function bindEvents() {
  // Tabs
  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab));
  });

  // Status pill jumps to settings
  els.statusPill.addEventListener("click", () => switchTab("settings"));

  // Search input with debounce
  els.searchInput.addEventListener("input", () => {
    clearTimeout(state.searchTimer);
    const val = els.searchInput.value;
    els.searchClear.classList.toggle("hidden", !val);
    state.searchTimer = setTimeout(() => performSearch(val), 320);
  });

  els.searchInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      clearTimeout(state.searchTimer);
      els.searchInput.blur();
      performSearch(els.searchInput.value);
    }
  });

  els.searchClear.addEventListener("click", () => {
    els.searchInput.value = "";
    els.searchInput.focus();
    performSearch("");
  });

  // Quick chips
  els.quickChips.addEventListener("click", (e) => {
    const chip = e.target.closest(".chip");
    if (!chip) return;
    const q = chip.dataset.query;
    els.searchInput.value = q;
    performSearch(q);
  });

  // Delegated clicks in search & saved lists
  const handleListClick = (e) => {
    const loadMore = e.target.closest("#artist-load-more");
    if (loadMore && state.artistBrowse) {
      openArtistCatalog(
        state.artistBrowse.slug,
        state.artistBrowse.name,
        state.artistBrowse.page + 1,
        true
      );
      return;
    }

    const row = e.target.closest(".song-row");
    if (!row) return;
    if (row.dataset.artistSlug) {
      openArtistCatalog(row.dataset.artistSlug, row.dataset.artistName, 1, false);
    } else if (row.dataset.songId) {
      openSong({
        id: row.dataset.songId,
        slug: row.dataset.songSlug,
        artist: row.dataset.songArtist,
        title: row.dataset.songTitle,
      });
    }
  };

  els.resultsContainer.addEventListener("click", handleListClick);
  els.savedContainer.addEventListener("click", handleListClick);

  els.artistBackBtn.addEventListener("click", () => {
    state.artistBrowse = null;
    els.artistBanner.classList.add("hidden");
    performSearch(els.searchInput.value);
  });

  // Song Reader controls
  els.readerBack.addEventListener("click", closeSongReader);

  els.readerFav.addEventListener("click", () => {
    if (!state.currentSong) return;
    const saved = toggleFavorite(state.currentSong);
    els.readerFav.classList.toggle("saved", saved);
    showToast(saved ? "Збережено офлайн в Обране" : "Видалено з Обраного");
  });

  els.transposeDown.addEventListener("click", () => {
    state.transpose = state.transpose <= -11 ? 0 : state.transpose - 1;
    renderCurrentSong();
  });

  els.transposeUp.addEventListener("click", () => {
    state.transpose = state.transpose >= 11 ? 0 : state.transpose + 1;
    renderCurrentSong();
  });

  els.transposeValue.addEventListener("click", () => {
    if (state.transpose !== 0) {
      state.transpose = 0;
      renderCurrentSong();
      showToast("Тональність скинуто (0)");
    }
  });

  els.scrollToggle.addEventListener("click", () => {
    if (state.scrolling) stopAutoScroll();
    else startAutoScroll();
  });

  els.scrollSlower.addEventListener("click", () => updateScrollSpeed(-0.5));
  els.scrollFaster.addEventListener("click", () => updateScrollSpeed(0.5));

  // Pause auto-scroll if user touches screen to manually drag
  els.readerScroll.addEventListener(
    "touchstart",
    () => {
      if (state.scrolling) stopAutoScroll();
    },
    { passive: true }
  );

  els.fontDown.addEventListener("click", () => {
    const next = Math.max(11, state.settings.fontSize - 1);
    state.settings = saveSettings({ fontSize: next });
    applySettings();
  });

  els.fontUp.addEventListener("click", () => {
    const next = Math.min(22, state.settings.fontSize + 1);
    state.settings = saveSettings({ fontSize: next });
    applySettings();
  });

  // Chord taps inside strip & song sheet
  const handleChordClick = (e) => {
    const target = e.target.closest("[data-chord]");
    if (!target) return;
    openChordDiagram(target.dataset.chord);
  };
  els.chordsStrip.addEventListener("click", handleChordClick);
  els.songSheet.addEventListener("click", handleChordClick);

  els.chordModalClose.addEventListener("click", closeChordDiagram);
  els.chordModal.addEventListener("click", (e) => {
    if (e.target === els.chordModal) closeChordDiagram();
  });

  // Custom song modal
  els.openCustomBtn.addEventListener("click", () => els.customModal.classList.remove("hidden"));
  els.customModalClose.addEventListener("click", () => els.customModal.classList.add("hidden"));
  els.customModal.addEventListener("click", (e) => {
    if (e.target === els.customModal) els.customModal.classList.add("hidden");
  });

  els.customSongForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const song = addCustomSong({
      artist: els.customArtist.value,
      title: els.customTitle.value,
      rawText: els.customBody.value,
    });
    els.customSongForm.reset();
    els.customModal.classList.add("hidden");
    renderSavedTab();
    showToast("Пісню додано в бібліотеку");
    openSong(song);
  });

  // Settings
  els.saveProxyBtn.addEventListener("click", async () => {
    setProxyUrl(els.proxyUrlInput.value);
    els.proxyTestStatus.textContent = "Перевіряємо з'єднання...";
    els.proxyTestStatus.className = "proxy-status";
    await refreshProxyStatus();
    showToast(state.liveOnline ? "Проксі підключено!" : "Збережено");
  });

  els.themeToggle.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-theme]");
    if (!btn) return;
    state.settings = saveSettings({ theme: btn.dataset.theme });
    applySettings();
  });

  els.toggleEuropeanH.addEventListener("change", () => {
    state.settings = saveSettings({ useEuropeanH: els.toggleEuropeanH.checked });
    if (state.currentSong) renderCurrentSong();
  });

  els.toggleFlats.addEventListener("change", () => {
    state.settings = saveSettings({ preferFlats: els.toggleFlats.checked });
    if (state.currentSong) renderCurrentSong();
  });
}

// ==================== INIT ====================
async function init() {
  applySettings();
  bindEvents();

  // Register Service Worker for offline PWA support
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  }

  state.starterSongs = await loadStarterCatalog();
  renderStarterHome();
  refreshProxyStatus();
}

init();
