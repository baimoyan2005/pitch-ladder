# Pitch Ladder

Practise speaking or singing, and see exactly what the machine heard — which
word it missed, or how many cents you drifted from the note.

**Live app:** https://card-cngames.pollinations.ai · **Quest:** [#20022 — Practise speaking or singing with feedback](https://github.com/pollinations/pollinations/issues/20022)

[![Made with pollinations.ai](https://raw.githubusercontent.com/pollinations/pollinations/main/packages/ui/src/brand/badge-made-with.svg)](https://pollinations.ai/?ref=badge)

## The idea

Most "pronunciation coach" apps give you a happy number and a paragraph of
praise. Pitch Ladder takes the opposite stance: **one honest correction beats a
paragraph of encouragement**, so everything is measured mechanically and
explainably — you can point at the exact word that cost you the point, or the
exact cent offset that cost you the note.

Two skills, two different measurement strategies, chosen per skill:

| | Speaking | Singing |
|---|---|---|
| Input | a recorded take | a held note, live |
| Measured by | Pollinations transcription + word-level Levenshtein alignment | autocorrelation pitch detection, no model |
| Output | which words matched / were missed / swapped / invented | cents off target, note name, 12 s drift average |
| Model role | transcribe once, then one coaching sentence per attempt | none — the needle does not lag |

## How the speaking score is made

1. The take goes to `POST /v1/audio/transcriptions` with `openai/gpt-transcribe`.
2. Target line and transcript are both normalised (lowercase, punctuation
   stripped, **apostrophes removed without splitting** so `didn't` vs `didn t`
   costs nothing; every CJK character is its own token).
3. Word-level Levenshtein alignment produces the operation list — `match`,
   `swap`, `missed`, `extra`.
4. The score is the share of **target** words that matched: invented filler
   words are reported but do not reduce the score of what you were asked to say.
5. The coaching model (`openai/gpt-5.4-nano`) receives only the mechanical diff
   and is instructed to give one mouth-level fix — never praise, never a score,
   and it may only talk about words that are actually in the diff.

Material: English tongue twisters grouped by trap (th/th, r/l, v/w, short i,
sentence stress) and Chinese ones grouped the same way (s/sh, n/l, tones, h/f).

## How the singing needle works

A 2048-sample window from an `AnalyserNode` runs through a time-domain
autocorrelation detector:

- RMS gate at 0.01 — silence and room noise read as "waiting", never as a note.
- Silence trimming, first-dip period detection (avoids the classic octave-up
  error), parabolic interpolation for sub-sample accuracy, 60–1600 Hz clamp.
- Cents are `1200·log₂(f/target)`. The green band is ±20 cents; ±50 cents maps
  to the full dial.
- A rolling 12-second average of |cents| shows whether you are *holding* the
  note or merely passing through it.

## Billing — Pollinations Pay

The page ships `<polli-connect budget="3" expiry="7">`. Connecting creates a
scoped `sk_...` key in your own session, so transcription and coaching spend
from **your** balance, not the app's. Without connecting, the singing track and
the reference tone still work — only transcription and coaching need a key.

| Call | Endpoint | Model |
|---|---|---|
| Transcription | `POST /v1/audio/transcriptions` | `openai/gpt-transcribe` |
| Coaching sentence | `POST /v1/chat/completions` | `openai/gpt-5.4-nano` |
| Reference audio | `POST /v1/audio/speech` | `openai/tts-1` |

## Files

```
index.html      two-mode layout, polli-connect, official badge
styles.css      stage-light theme (amber on deep plum), word-mark colours,
                dial, needle, data-tone / data-lock states
app.js          tokens / align / centsOff / nearestNote / detectPitch,
                transcribe + coach + referenceAudio, Recorder class
ui.js           DOM wiring: tabs, diff rendering, level meter, needle loop
test/app.test.mjs   28 headless checks (node test/app.test.mjs)
```

## Verification

```
$ node test/app.test.mjs
  ok  tokens: english sentence splits on spaces and lowercases
  ok  tokens: apostrophes is stripped, contractions stay whole
  ok  tokens: every CJK character is its own token
  ok  tokens: mixed script and numbers
  ok  tokens: empty and whitespace-only input
  ok  align: identical text scores 100
  ok  align: case and punctuation are ignored
  ok  align: contractions survive both sides of the comparison
  ok  align: one missed word loses its share of the score
  ok  align: two adjacent wrong words read as swaps at half credit
  ok  align: invented words do not reduce the target-word score
  ok  align: empty heard text scores 0 with every word missed
  ok  align: CJK line, one character dropped
  ok  align: CJK swapped pair (the tongue twister trap)
  ok  centsOff: exact match is zero
  ok  centsOff: an octave up is +1200 cents
  ok  centsOff: a quarter semitone flat is about -25 cents
  ok  centsOff: sharp reads positive, flat reads negative
  ok  centsOff: zero or negative input returns null (no signal)
  ok  nearestNote: middle C resolves to C4
  ok  nearestNote: A4 concert pitch resolves to A4
  ok  nearestNote: zero frequency returns null
  ok  NOTES: table carries the five chips the UI offers
  ok  detectPitch: digital silence reports zero frequency and zero clarity
  ok  detectPitch: a pure 220 Hz tone is found within a few cents
  ok  detectPitch: a 440 Hz tone at 44100 Hz sample rate also reads true
  ok  detectPitch: low-level noise below the gate is not a note
  ok  LINES: bank has English and Chinese tongue twisters

28 passed, 0 failed
```

The detector is checked against synthesised tones at two sample rates (220 Hz
@ 48 kHz, 440 Hz @ 44.1 kHz) and must stay within 5 cents; pure silence and
low-level noise must report no note at all.

## Privacy

Audio never leaves your browser except to transcribe a take you chose to
submit. The live singing analysis runs entirely in the page.

## Built with

- [pollinations.ai](https://pollinations.ai) — transcription, coaching and reference speech
- Web Audio API — autocorrelation pitch detection and the level meter
- No frameworks, no build step, no tracking
