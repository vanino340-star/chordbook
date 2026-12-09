/**
 * Chord transposition & SVG guitar fretboard diagram engine.
 */

const SHARP_NOTES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const FLAT_NOTES  = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"];

const NOTE_TO_INDEX = {
  C: 0, "B#": 0,
  "C#": 1, Db: 1,
  D: 2,
  "D#": 3, Eb: 3,
  E: 4, Fb: 4,
  F: 5, "E#": 5,
  "F#": 6, Gb: 6,
  G: 7,
  "G#": 8, Ab: 8,
  A: 9,
  "A#": 10, Bb: 10,
  B: 11, Cb: 11,
  H: 11, // European / Ukrainian notation (H = B natural)
};

// Matches guitar chords including slash bass notes like G/B, F#m7/E, Cmaj7, Dsus4, Hm, Cadd9
const CHORD_TOKEN_RE =
  /(?<![A-Za-z0-9#b])([A-GH][#b]?(?:maj7|maj9|maj|min7|min|m7b5|m7|m9|m6|m11|m|dim7|dim|aug|sus2|sus4|sus|add9|add11|add2|7sus4|6\/9|5|6|7|9|11|13)?(?:\([^)]+\))?(?:\/[A-GH][#b]?)?)(?![A-Za-z0-9#b])/g;

export function normalizeNoteIndex(note, useEuropeanH = false) {
  if (useEuropeanH && note === "B") return 10; // In H/B mode, B means Bb
  return NOTE_TO_INDEX[note] ?? null;
}

export function transposeNote(note, semitones, { preferFlats = false, useEuropeanH = false } = {}) {
  const idx = normalizeNoteIndex(note, useEuropeanH);
  if (idx === null) return note;
  const next = ((idx + semitones) % 12 + 12) % 12;
  const table = preferFlats ? FLAT_NOTES : SHARP_NOTES;
  let result = table[next];
  if (useEuropeanH) {
    if (result === "B") result = "H";
    else if (result === "Bb" || result === "A#") result = "B";
  }
  return result;
}

export function transposeChord(chord, semitones, opts = {}) {
  if (!chord) return chord;
  if (semitones === 0 && !opts.useEuropeanH) return chord;

  const m = chord.match(/^([A-GH][#b]?)(.*?)(?:\/([A-GH][#b]?))?$/);
  if (!m) return chord;

  const [, root, quality, bass] = m;
  const newRoot = transposeNote(root, semitones, opts);
  const newBass = bass ? "/" + transposeNote(bass, semitones, opts) : "";
  return `${newRoot}${quality}${newBass}`;
}

/**
 * Transposes a monospace chord line while preserving column alignment
 * as closely as possible so chords stay right over the lyrics below.
 */
export function transposeChordLine(line, semitones, opts = {}) {
  if (!line) return line;
  if (semitones === 0 && !opts.useEuropeanH) return line;

  let out = "";
  let lastIdx = 0;
  let drift = 0;

  for (const match of line.matchAll(CHORD_TOKEN_RE)) {
    const start = match.index;
    const orig = match[0];
    const transposed = transposeChord(orig, semitones, opts);

    let gap = line.slice(lastIdx, start);
    if (drift !== 0 && /^\s+$/.test(gap)) {
      if (drift > 0) {
        // Previous chord got longer; trim spaces to keep next chord aligned
        const trim = Math.min(drift, Math.max(0, gap.length - 1));
        gap = gap.slice(trim);
        drift -= trim;
      } else {
        // Previous chord got shorter; pad spaces
        gap += " ".repeat(-drift);
        drift = 0;
      }
    } else if (drift !== 0) {
      drift = 0;
    }

    out += gap + transposed;
    drift += transposed.length - orig.length;
    lastIdx = start + orig.length;
  }

  out += line.slice(lastIdx);
  return out;
}

/**
 * Renders HTML for a chord line where each chord token is clickable
 * to preview its guitar fretboard diagram.
 */
export function renderClickableChordLine(line) {
  const esc = (s) =>
    s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

  let html = "";
  let lastIdx = 0;
  for (const m of line.matchAll(CHORD_TOKEN_RE)) {
    html += esc(line.slice(lastIdx, m.index));
    const chord = m[0];
    html += `<button type="button" class="chord-token" data-chord="${esc(chord)}">${esc(chord)}</button>`;
    lastIdx = m.index + chord.length;
  }
  html += esc(line.slice(lastIdx));
  return html;
}

// ============================================================================
// Guitar Chord Fingerings (6 strings: Low E A D G B High E; -1 = muted, 0 = open)
// ============================================================================
const BASE_SHAPES = {
  C:     [-1, 3, 2, 0, 1, 0],
  Cm:    [-1, 3, 5, 5, 4, 3],
  C7:    [-1, 3, 2, 3, 1, 0],
  Cmaj7: [-1, 3, 2, 0, 0, 0],
  Cadd9: [-1, 3, 2, 0, 3, 3],
  "C#m": [-1, 4, 6, 6, 5, 4],

  D:     [-1, -1, 0, 2, 3, 2],
  Dm:    [-1, -1, 0, 2, 3, 1],
  D7:    [-1, -1, 0, 2, 1, 2],
  Dmaj7: [-1, -1, 0, 2, 2, 2],
  Dsus2: [-1, -1, 0, 2, 3, 0],
  Dsus4: [-1, -1, 0, 2, 3, 3],
  Dm7:   [-1, -1, 0, 2, 1, 1],

  E:     [0, 2, 2, 1, 0, 0],
  Em:    [0, 2, 2, 0, 0, 0],
  E7:    [0, 2, 0, 1, 0, 0],
  Em7:   [0, 2, 2, 0, 3, 0],
  Esus4: [0, 2, 2, 2, 0, 0],

  F:     [1, 3, 3, 2, 1, 1],
  Fm:    [1, 3, 3, 1, 1, 1],
  Fmaj7: [-1, -1, 3, 2, 1, 0],
  F7:    [1, 3, 1, 2, 1, 1],
  "F#":  [2, 4, 4, 3, 2, 2],
  "F#m": [2, 4, 4, 2, 2, 2],
  "F#7": [2, 4, 2, 3, 2, 2],

  G:     [3, 2, 0, 0, 0, 3],
  Gm:    [3, 5, 5, 3, 3, 3],
  G7:    [3, 2, 0, 0, 0, 1],
  Gmaj7: [3, 2, 0, 0, 0, 2],
  "G#":  [4, 6, 6, 5, 4, 4],
  "G#m": [4, 6, 6, 4, 4, 4],

  A:     [-1, 0, 2, 2, 2, 0],
  Am:    [-1, 0, 2, 2, 1, 0],
  A7:    [-1, 0, 2, 0, 2, 0],
  Am7:   [-1, 0, 2, 0, 1, 0],
  Amaj7: [-1, 0, 2, 1, 2, 0],
  Asus2: [-1, 0, 2, 2, 0, 0],
  Asus4: [-1, 0, 2, 2, 3, 0],

  "A#":  [-1, 1, 3, 3, 3, 1],
  Bb:    [-1, 1, 3, 3, 3, 1],
  "A#m": [-1, 1, 3, 3, 2, 1],
  Bbm:   [-1, 1, 3, 3, 2, 1],

  B:     [-1, 2, 4, 4, 4, 2],
  Bm:    [-1, 2, 4, 4, 3, 2],
  B7:    [-1, 2, 1, 2, 0, 2],
  Bm7:   [-1, 2, 4, 2, 3, 2],
  H:     [-1, 2, 4, 4, 4, 2],
  Hm:    [-1, 2, 4, 4, 3, 2],
  H7:    [-1, 2, 1, 2, 0, 2],
};

// Moveable E-shape and A-shape barre templates (offset from E=4 or A=9)
const E_BARRE = {
  "":     [0, 2, 2, 1, 0, 0],
  m:      [0, 2, 2, 0, 0, 0],
  "7":    [0, 2, 0, 1, 0, 0],
  m7:     [0, 2, 0, 0, 0, 0],
  maj7:   [0, 2, 1, 1, 0, 0],
  sus4:   [0, 2, 2, 2, 0, 0],
};

const A_BARRE = {
  "":     [-1, 0, 2, 2, 2, 0],
  m:      [-1, 0, 2, 2, 1, 0],
  "7":    [-1, 0, 2, 0, 2, 0],
  m7:     [-1, 0, 2, 0, 1, 0],
  maj7:   [-1, 0, 2, 1, 2, 0],
  sus2:   [-1, 0, 2, 2, 0, 0],
  sus4:   [-1, 0, 2, 2, 3, 0],
};

export function getChordFrets(chordName) {
  if (!chordName) return null;
  const base = chordName.split("/")[0].trim();
  if (BASE_SHAPES[base]) return BASE_SHAPES[base];

  const m = base.match(/^([A-GH][#b]?)(.*)$/);
  if (!m) return null;
  const [, root, rawQual] = m;
  const idx = NOTE_TO_INDEX[root];
  if (idx === undefined) return null;

  // Try enharmonic match in BASE_SHAPES
  const sharpRoot = SHARP_NOTES[idx];
  if (BASE_SHAPES[sharpRoot + rawQual]) return BASE_SHAPES[sharpRoot + rawQual];

  const qual =
    rawQual === "" || rawQual === "m" || rawQual === "7" || rawQual === "m7" || rawQual === "maj7" || rawQual === "sus2" || rawQual === "sus4"
      ? rawQual
      : rawQual.startsWith("m") && !rawQual.startsWith("maj")
      ? "m"
      : "";

  const eShift = (idx - 4 + 12) % 12;
  const aShift = (idx - 9 + 12) % 12;

  if (aShift > 0 && aShift <= 7 && A_BARRE[qual]) {
    return A_BARRE[qual].map((f) => (f < 0 ? -1 : f + aShift));
  }
  if (E_BARRE[qual]) {
    return E_BARRE[qual].map((f) => (f < 0 ? -1 : f + eShift));
  }
  return null;
}

/**
 * Generates a crisp inline SVG diagram for a 6-string guitar chord.
 */
export function buildChordSvg(chordName) {
  const frets = getChordFrets(chordName);
  if (!frets) {
    return `<div class="diagram-missing">Схема для <strong>${chordName}</strong> недоступна</div>`;
  }

  const played = frets.filter((f) => f > 0);
  const maxFret = played.length ? Math.max(...played) : 3;
  const minFret = played.length ? Math.min(...played) : 1;
  const startFret = maxFret > 4 ? minFret : 1;
  const numFrets = 4;

  const w = 184;
  const h = 196;
  const left = 36;
  const top = 36;
  const strGap = 24;
  const fretGap = 32;
  const gridW = strGap * 5;
  const gridH = fretGap * numFrets;

  let svg = `<svg viewBox="0 0 ${w} ${h}" class="chord-svg" role="img" aria-label="Аплікатура ${chordName}">`;

  // Nut or fret offset label
  if (startFret === 1) {
    svg += `<rect x="${left - 1}" y="${top - 4}" width="${gridW + 2}" height="5" rx="2" fill="currentColor" opacity="0.88"/>`;
  } else {
    svg += `<text x="${left - 12}" y="${top + fretGap * 0.65}" text-anchor="end" font-size="13" font-weight="700" fill="var(--accent)">${startFret}fr</text>`;
  }

  // Horizontal fret wires
  for (let f = 0; f <= numFrets; f++) {
    const y = top + f * fretGap;
    svg += `<line x1="${left}" y1="${y}" x2="${left + gridW}" y2="${y}" stroke="currentColor" stroke-opacity="0.24" stroke-width="1.5"/>`;
  }

  // Vertical strings
  const labels = ["E", "A", "D", "G", "B", "e"];
  for (let s = 0; s < 6; s++) {
    const x = left + s * strGap;
    const sw = 2.1 - s * 0.2;
    svg += `<line x1="${x}" y1="${top}" x2="${x}" y2="${top + gridH}" stroke="currentColor" stroke-opacity="0.4" stroke-width="${sw.toFixed(2)}"/>`;
    svg += `<text x="${x}" y="${top + gridH + 18}" text-anchor="middle" font-size="11" fill="currentColor" opacity="0.5">${labels[s]}</text>`;
  }

  // Detect simple barre across minFret if >= 3 strings share startFret
  const barreStrings = [];
  frets.forEach((f, idx) => {
    if (f === startFret && startFret > 0) barreStrings.push(idx);
  });
  let drewBarre = false;
  if (barreStrings.length >= 3 && !frets.slice(barreStrings[0], barreStrings[barreStrings.length - 1] + 1).some((f) => f === 0 || (f > 0 && f < startFret))) {
    const x1 = left + barreStrings[0] * strGap;
    const x2 = left + barreStrings[barreStrings.length - 1] * strGap;
    const y = top + fretGap * 0.5;
    svg += `<rect x="${x1 - 8}" y="${y - 8}" width="${x2 - x1 + 16}" height="16" rx="8" fill="var(--accent)"/>`;
    drewBarre = true;
  }

  // Dots, open (O), muted (X)
  for (let s = 0; s < 6; s++) {
    const x = left + s * strGap;
    const f = frets[s];
    if (f < 0) {
      svg += `<text x="${x}" y="${top - 12}" text-anchor="middle" font-size="13" font-weight="600" fill="currentColor" opacity="0.5">×</text>`;
    } else if (f === 0) {
      svg += `<circle cx="${x}" cy="${top - 16}" r="5" fill="none" stroke="currentColor" stroke-opacity="0.65" stroke-width="1.6"/>`;
    } else {
      if (drewBarre && f === startFret) continue;
      const rel = f - startFret;
      if (rel >= 0 && rel < numFrets) {
        const y = top + (rel + 0.5) * fretGap;
        svg += `<circle cx="${x}" cy="${y}" r="8.5" fill="var(--accent)"/>`;
      }
    }
  }

  svg += `</svg>`;
  return svg;
}
