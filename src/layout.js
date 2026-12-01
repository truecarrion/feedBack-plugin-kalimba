// kalimba_highway: tine layout + shared constants.
//
// A 21-tine kalimba spanning F3 (MIDI 53, 175 Hz) to E6 (MIDI 88, 1319 Hz),
// laid out in the AUTHENTIC alternating physical arrangement: the lowest note
// (F3) is the centre, longest tine, and pitch rises OUTWARD to both edges as
// the right and left thumbs alternate. Left thumb plays G3, B3, D4, F4, A4,
// C5, E5, G5, B5, D6; right thumb plays A3, C4, E4, G4, B4, D5, F5, A5, C6, E6.

export const MIDI_F3 = 53;
export const MIDI_E6 = 88;
export const TINE_COUNT = 21;

// Left -> right physical tine order (index 0 = leftmost, 10 = centre/lowest).
export const TINE_MIDI = [
  86, 83, 79, 76, 72, 69, 65, 62, 59, 55, // left  thumb: D6 B5 G5 E5 C5 A4 F4 D4 B3 G3
  53,                                     // centre: F3
  57, 60, 64, 67, 71, 74, 77, 81, 84, 88, // right thumb: A3 C4 E4 G4 B4 D5 F5 A5 C6 E6
];

export const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

export function midiToName(midi) {
  return NOTE_NAMES[midi % 12] + (Math.floor(midi / 12) - 1);
}

// ---------------------------------------------------------------------------
// Neon colour per pitch class (Openthesia-style rainbow), scaled to a softer
// kalimba-friendly palette. Kept cheap: an array index, no allocation in draw.
// ---------------------------------------------------------------------------
const NEON = [
  [1.0, 0.30, 0.42], // C  red-pink
  [1.0, 0.55, 0.25], // C# orange
  [1.0, 0.78, 0.18], // D  gold
  [1.0, 0.92, 0.45], // D# soft yellow
  [0.38, 0.86, 0.40], // E  green
  [0.26, 0.82, 0.86], // F  cyan
  [0.30, 0.60, 1.00], // F# blue
  [0.45, 0.45, 1.00], // G  indigo
  [0.62, 0.40, 1.00], // G# violet
  [0.80, 0.42, 0.95], // A  magenta
  [1.00, 0.45, 0.72], // A# pink
  [0.00, 0.85, 0.68], // B  teal (was amber — too close to D gold)
];

export function neonRGB(midi) {
  return NEON[midi % 12];
}

export function rgbStr(r, g, b, a) {
  return a !== undefined
    ? `rgba(${(r * 255) | 0},${(g * 255) | 0},${(b * 255) | 0},${a})`
    : `rgb(${(r * 255) | 0},${(g * 255) | 0},${(b * 255) | 0})`;
}

// The four bass tines (F3, G3, A3, B3) that make a 21-key distinct from a 17-key.
export function isBassTine(midi) {
  return midi >= MIDI_F3 && midi <= 59;
}

// Landmark C tines — helpful visual anchors on the tine bar.
export function pitchClass(midi) { return midi % 12; }

// Auto-detect a kalimba arrangement from the track / arrangement name.
export const KALIMBA_PATTERN = /\b(?:kalimba|mbira|sanza|thumb\s*piano|accompaniment)\b/i;
