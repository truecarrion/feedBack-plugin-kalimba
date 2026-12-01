# Kalimba Highway

A Canvas 2D, 3D-look note highway for a 21-tine kalimba (F3–E6). Falling neon
notes land on a rendered tine bar laid out in the authentic alternating
left/right-thumb arrangement.

Imported from `chartDebut`/arrangement data via the Host's visualization
contract. Detection/scoring is delegated to `feedBack-plugin-notedetect`
(mic → YIN → chart match); the highway only renders verdicts via
`bundle.getNoteState`.

## Load a test song

The repository feedpak ships as `Kalimba Scale Test.feedpak` under
`Fee[dB]ack/Songs/kalimba/`. It contains a 21-tone ascending tine run plus two
chords, with a matching 14 s audio stem, registered in `web_library.db`.

## Rendering notes

The Highway drives `draw(bundle)` on its own ~60 fps loop; note positions are
derived from the transport clock on the bundle — **`bundle.currentTime`** (NOT
`bundle.time` / `bundle.t`, which the Host does not provide). If notes appear
frozen, verify the renderer is reading `currentTime`; a stale/zero time pins
every note at a fixed depth so it never scrolls.

## Known limitation: same-octave chords

note_detect scores chords through a per-string energy-band scorer that collapses
same-octave tines onto a single string index. A 3-tine triad in one octave is
therefore only ever counted on one band → it scores ≈33% and can miss the
chord's 40% leniency. **Single tines score 100% (verified headlessly and in
game); complex chords score partially.** This is accepted for now — a chroma /
band-independent chord scorer would be needed to fix it, and is out of scope.

## Test commands (headless harness)

```bash
node tools/harness.js \
  --audio kalimba_scale_test_pure.wav \
  --chart <scale-test arrangement, extracted from its feedpak> \
  --out out.json --frame-size 2048 --av-offset-ms 80
```

The headless harness itself ships in the note_detect plugin repo (see
`docs/note-detect-tuning.md`). Use the pure-tone WAV for cleanest YIN lock
while debugging; both variants score 22/23 (all singles 100%).
