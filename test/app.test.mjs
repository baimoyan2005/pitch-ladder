// Headless checks for the deterministic parts of Pitch Ladder.
// Run: node test/app.test.mjs
// These cover the algorithms that must be right for the app to be honest:
// tokenisation, alignment scoring, cents math, note lookup and the silence
// behaviour of the pitch detector. The browser-only paths (getUserMedia,
// MediaRecorder, fetch) are exercised by hand in the live page.

import assert from "node:assert/strict";

const { tokens, align, centsOff, nearestNote, detectPitch, LINES, NOTES } = await import("../app.js");

let passed = 0;
let failed = 0;

function check(name, fn) {
    try {
        fn();
        passed += 1;
        console.log(`  ok  ${name}`);
    } catch (error) {
        failed += 1;
        console.error(`FAIL  ${name}`);
        console.error(`      ${error.message}`);
    }
}

// ── tokens ──────────────────────────────────────────────────────────────────

check("tokens: english sentence splits on spaces and lowercases", () => {
    assert.deepEqual(tokens("The Quick brown FOX"), ["the", "quick", "brown", "fox"]);
});

check("tokens: apostrophes are stripped, contractions stay whole", () => {
    // it's → its: the apostrophe vanishes rather than splitting the word,
    // so a transcript of "didn t" still aligns against "didn't" for free.
    assert.deepEqual(tokens("Hello, world! It's fine."), ["hello", "world", "its", "fine"]);
    assert.deepEqual(tokens("didn't"), ["didnt"]);
});

check("tokens: every CJK character is its own token", () => {
    assert.deepEqual(tokens("妈妈骑马"), ["妈", "妈", "骑", "马"]);
});

check("tokens: mixed script and numbers", () => {
    assert.deepEqual(tokens("C4 the 4th"), ["c4", "the", "4th"]);
});

check("tokens: empty and whitespace-only input", () => {
    assert.deepEqual(tokens(""), []);
    assert.deepEqual(tokens("   "), []);
});

// ── align ───────────────────────────────────────────────────────────────────

check("align: identical text scores 100", () => {
    const r = align("the quick brown fox", "the quick brown fox");
    assert.equal(r.score, 100);
    assert.equal(r.missed.length, 0);
    assert.equal(r.swapped.length, 0);
    assert.equal(r.extra.length, 0);
});

check("align: case and punctuation are ignored", () => {
    const r = align("The quick brown fox.", "the quick brown fox");
    assert.equal(r.score, 100);
});

check("align: contractions survive both sides of the comparison", () => {
    const r = align("I did not say he stole my red umbrella.", "i did not say he stole my red umbrella");
    assert.equal(r.score, 100);
});

check("align: one missed word loses its share of the score", () => {
    // 4 target words, one unheard -> 3 of 4 matched.
    const r = align("the quick brown fox", "the quick fox");
    assert.equal(r.score, 75);
    assert.deepEqual(r.missed, ["brown"]);
    assert.equal(r.swapped.length, 0);
});

check("align: two adjacent wrong words read as swaps at half credit", () => {
    // The Levenshtein walk pairs brown→quick and quick→brown as substitutions:
    // 2 of 4 target words matched, so 50 — substitutions cost their share.
    const r = align("the quick brown fox", "the brown quick fox");
    assert.equal(r.score, 50);
    assert.deepEqual(r.swapped, ["quick→brown", "brown→quick"]);
});

check("align: invented words do not reduce the target-word score", () => {
    // The score is the share of TARGET words that matched. "very" and "fast"
    // are insertions against the target; both target words still landed.
    const r = align("the fox", "the very fast fox");
    assert.equal(r.score, 100);
    assert.deepEqual(r.extra, ["very", "fast"]);
});

check("align: empty heard text scores 0 with every word missed", () => {
    const r = align("sing a song", "");
    assert.equal(r.score, 0);
    assert.deepEqual(r.missed, ["sing", "a", "song"]);
});

check("align: CJK line, one character dropped", () => {
    // 5 target chars, 4 heard -> 4/5 = 80.
    const r = align("妈妈骑马慢", "妈妈骑马");
    assert.equal(r.score, 80);
    assert.deepEqual(r.missed, ["慢"]);
});

check("align: CJK swapped pair (the tongue twister trap)", () => {
    const r = align("妈妈骑马", "妈妈马骑");
    assert.equal(r.score, 50);
    assert.deepEqual(r.swapped, ["骑→马", "马→骑"]);
});

// ── centsOff ────────────────────────────────────────────────────────────────

check("centsOff: exact match is zero", () => {
    assert.equal(centsOff(440, 440), 0);
});

check("centsOff: an octave up is +1200 cents", () => {
    const c = centsOff(880, 440);
    assert.ok(Math.abs(c - 1200) < 0.001, `got ${c}`);
});

check("centsOff: a quarter semitone flat is about -25 cents", () => {
    const c = centsOff(440 * Math.pow(2, -25 / 1200), 440);
    assert.ok(Math.abs(c + 25) < 0.001, `got ${c}`);
});

check("centsOff: sharp reads positive, flat reads negative", () => {
    assert.ok(centsOff(450, 440) > 0);
    assert.ok(centsOff(430, 440) < 0);
});

check("centsOff: zero or negative input returns null (no signal)", () => {
    assert.equal(centsOff(0, 440), null);
    assert.equal(centsOff(-3, 440), null);
    assert.equal(centsOff(440, 0), null);
});

// ── nearestNote ─────────────────────────────────────────────────────────────

check("nearestNote: middle C resolves to C4", () => {
    assert.equal(nearestNote(261.63), "C4");
});

check("nearestNote: A4 concert pitch resolves to A4", () => {
    assert.equal(nearestNote(440), "A4");
});

check("nearestNote: zero frequency returns null", () => {
    assert.equal(nearestNote(0), null);
});

check("NOTES: table carries the five chips the UI offers", () => {
    assert.deepEqual(
        NOTES.map((n) => n.name).sort(),
        ["A3", "A4", "C4", "E4", "G4"],
    );
    for (const note of NOTES) {
        assert.ok(note.hz > 0 && note.hint.length > 0, `${note.name} incomplete`);
    }
});

// ── detectPitch ─────────────────────────────────────────────────────────────

check("detectPitch: digital silence reports zero frequency and zero clarity", () => {
    const buf = new Float32Array(2048);
    const r = detectPitch(buf, 48000);
    assert.equal(r.frequency, 0);
    assert.equal(r.clarity, 0);
    assert.ok(r.rms < 0.001);
});

check("detectPitch: a pure 220 Hz tone is found within a few cents", () => {
    const rate = 48000;
    const buf = new Float32Array(2048);
    for (let i = 0; i < buf.length; i++) {
        buf[i] = 0.4 * Math.sin((2 * Math.PI * 220 * i) / rate);
    }
    const r = detectPitch(buf, rate);
    assert.ok(r.clarity > 0.9, `clarity ${r.clarity}`);
    const cents = centsOff(r.frequency, 220);
    assert.ok(Math.abs(cents) < 5, `off by ${cents} cents (f=${r.frequency})`);
    assert.ok(r.rms > 0.2);
});

check("detectPitch: a 440 Hz tone at 44100 Hz sample rate also reads true", () => {
    const rate = 44100;
    const buf = new Float32Array(2048);
    for (let i = 0; i < buf.length; i++) {
        buf[i] = 0.35 * Math.sin((2 * Math.PI * 440 * i) / rate);
    }
    const r = detectPitch(buf, rate);
    assert.ok(r.clarity > 0.9);
    assert.ok(Math.abs(centsOff(r.frequency, 440)) < 5);
});

check("detectPitch: low-level noise below the gate is not a note", () => {
    const rate = 48000;
    const buf = new Float32Array(2048);
    let seed = 42;
    const rand = () => {
        seed = (seed * 1103515245 + 12345) & 0x7fffffff;
        return (seed / 0x7fffffff) * 2 - 1;
    };
    for (let i = 0; i < buf.length; i++) buf[i] = 0.004 * rand(); // rms ~0.0023
    const r = detectPitch(buf, rate);
    assert.equal(r.frequency, 0);
    assert.equal(r.clarity, 0);
});

// ── material bank ───────────────────────────────────────────────────────────

check("LINES: bank has English and Chinese tongue twisters", () => {
    assert.ok(Array.isArray(LINES.en) && LINES.en.length >= 5);
    assert.ok(Array.isArray(LINES.zh) && LINES.zh.length >= 4);
    for (const line of [...LINES.en, ...LINES.zh]) {
        assert.ok(line.id && line.text && line.focus, `incomplete line ${line.id}`);
    }
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
