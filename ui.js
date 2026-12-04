/**
 * UI layer: wires the recorder, the scoring functions and the coaching calls
 * into two practice screens (speaking, singing).
 *
 * Kept separate from scoring so `app.js` stays testable in Node with no DOM.
 */

const el = (id) => document.getElementById(id);

const state = {
    key: null,
    language: "en",
    line: null,
    note: NOTES[1],
    recorder: new Recorder(),
    mode: "speak",
    taking: false,
    raf: 0,
    held: [],
    referenceUrl: null,
};

// ── small helpers ───────────────────────────────────────────────────────────

function setStatus(text, tone = "") {
    const node = el("status");
    node.textContent = text;
    node.dataset.tone = tone;
}

function show(view) {
    state.mode = view;
    for (const name of ["speak", "sing"]) {
        el(`panel-${name}`).hidden = name !== view;
    }
    for (const tab of document.querySelectorAll("[data-view]")) {
        tab.setAttribute("aria-selected", tab.dataset.view === view ? "true" : "false");
    }
    if (view === "sing") startMeter();
    else stopMeter();
}

// ── speaking ────────────────────────────────────────────────────────────────

function renderLine() {
    const bank = LINES[state.language];
    state.line = bank[Math.floor(Math.random() * bank.length)];
    el("line-text").textContent = state.line.text;
    el("line-focus").textContent = state.line.focus;
    el("diff").innerHTML = "";
    el("coach").textContent = "";
    el("speak-score").textContent = "—";
    el("speak-score").dataset.tone = "";
    if (state.referenceUrl) URL.revokeObjectURL(state.referenceUrl);
    state.referenceUrl = null;
    el("hear").disabled = false;
}

function renderDiff(report) {
    const target = el("line-text").textContent;
    const box = el("diff");
    box.innerHTML = "";

    // Colour every target token by outcome, walking the ops in order so the
    // line reads as the original sentence with marks on it.
    const marks = new Map();
    let index = 0;
    for (const op of report.ops) {
        if (op.type === "match") marks.set(index, "ok");
        if (op.type === "swap") marks.set(index, "swap");
        if (op.type === "missed") marks.set(index, "missed");
        if (op.type !== "extra") index += 1;
    }

    const targetTokens = tokens(target);
    const words = target.split(/(\s+)/);
    let tokenIndex = 0;
    for (const chunk of words) {
        if (/^\s+$/.test(chunk) || chunk === "") {
            box.append(document.createTextNode(chunk));
            continue;
        }
        const cleaned = tokens(chunk);
        const count = Math.max(1, cleaned.length);
        const kinds = [];
        for (let k = 0; k < count; k += 1) kinds.push(marks.get(tokenIndex + k) ?? "ok");
        const worst = kinds.includes("missed") ? "missed" : kinds.includes("swap") ? "swap" : "ok";

        const mark = document.createElement("mark");
        mark.className = `w-${worst}`;
        mark.textContent = chunk;
        mark.title =
            worst === "missed" ? "not heard" : worst === "swap" ? "heard as something else" : "heard";
        box.append(mark);
        tokenIndex += count;
    }

    // Additions have no place in the target line, so they are listed apart.
    const extras = document.createElement("p");
    extras.className = "extras";
    extras.textContent = report.extra.length
        ? `Words the model heard that are not in the line: ${report.extra.join(", ")}`
        : "Nothing extra was heard.";
    box.append(extras);

    el("speak-score").textContent = `${report.score}`;
    el("speak-score").dataset.tone = report.score >= 90 ? "good" : report.score >= 70 ? "ok" : "bad";
    el("speak-detail").textContent = `${report.ops.filter((o) => o.type === "match").length} of ${targetTokens.length} words matched · ${
        report.missed.length
    } missed · ${report.swapped.length} swapped`;
}

async function recordSpeaking() {
    const button = el("record");
    if (state.taking) {
        state.taking = false;
        button.dataset.state = "idle";
        button.textContent = "record";
        const blob = await state.recorder.stop();
        stopLevel();
        if (!blob || blob.size < 1200) {
            setStatus("That take was too short to score. Hold the button a little longer.", "warn");
            return;
        }
        await scoreTake(blob);
        return;
    }

    try {
        await state.recorder.open();
    } catch {
        setStatus("Microphone blocked. Allow microphone access for this page and try again.", "bad");
        return;
    }
    state.taking = true;
    button.dataset.state = "recording";
    button.textContent = "stop";
    setStatus("Recording. Read the line, then press stop.");
    state.recorder.start();
    startLevel();
}

async function scoreTake(blob) {
    setStatus("Transcribing your take…");
    try {
        const heard = await transcribe(blob, state.key, state.language);
        if (!heard) {
            setStatus("The model heard nothing in that take. Try a little louder.", "warn");
            return;
        }
        const report = align(state.line.text, heard);
        renderDiff(report);
        el("heard").textContent = `heard: “${heard}”`;
        setStatus(`Scored ${report.score} — ${report.score >= 90 ? "that line is yours." : "see the marked words."}`, report.score >= 90 ? "ok" : "");
        if (state.key) {
            const note = await coach({ line: state.line, report, language: state.language, key: state.key }).catch(() => "");
            el("coach").textContent = note;
        }
    } catch (error) {
        if (error instanceof KeyMissingError) {
            setStatus("Scoring a take needs a Pollinations key. Connect in the header — the singing track works without one.", "warn");
        } else {
            setStatus(`Could not score that take: ${error.message}`, "bad");
        }
    }
}

async function hearReference() {
    const button = el("hear");
    button.disabled = true;
    setStatus("Generating the reference reading…");
    try {
        const url = await referenceAudio(state.line.text, state.key, state.language);
        if (!url) {
            setStatus("Reference audio needs a Pollinations key. Connect in the header.", "warn");
            button.disabled = false;
            return;
        }
        state.referenceUrl = url;
        const audio = el("reference");
        audio.src = url;
        await audio.play();
        setStatus("Reference playing. Listen to the rhythm, then record yours.", "ok");
    } catch {
        setStatus("Could not play the reference.", "bad");
        button.disabled = false;
    }
}

// ── level meter ─────────────────────────────────────────────────────────────

function startLevel() {
    cancelAnimationFrame(state.raf);
    const tick = () => {
        if (!state.taking) return;
        const level = state.recorder.level();
        el("level-fill").style.transform = `scaleX(${level.toFixed(3)})`;
        state.raf = requestAnimationFrame(tick);
    };
    tick();
}

function stopLevel() {
    cancelAnimationFrame(state.raf);
    el("level-fill").style.transform = "scaleX(0)";
}

// ── singing ─────────────────────────────────────────────────────────────────

function renderNote() {
    el("note-name").textContent = state.note.name;
    el("note-hint").textContent = state.note.hint;
    for (const chip of document.querySelectorAll("[data-note]")) {
        chip.setAttribute("aria-pressed", chip.dataset.note === state.note.name ? "true" : "false");
    }
    el("note-hz").textContent = `${state.note.hz.toFixed(2)} Hz`;
}

/** Map cents to a horizontal position: ±50 cents spans the dial. */
function centsToPercent(cents) {
    const clamped = Math.max(-50, Math.min(50, cents));
    return 50 + (clamped / 50) * 50;
}

function startMeter() {
    cancelAnimationFrame(state.raf);
    const tick = () => {
        if (state.mode !== "sing") return;
        const { frequency, clarity, rms } = state.recorder.pitch();
        const needle = el("needle");
        const readout = el("pitch-readout");

        if (clarity > 0.55 && frequency > 0) {
            const cents = centsOff(frequency, state.note.hz);
            needle.style.left = `${centsToPercent(cents)}%`;
            needle.dataset.lock = Math.abs(cents) <= 20 ? "in" : "out";
            readout.textContent = `${frequency.toFixed(1)} Hz · ${nearestNote(frequency)} · ${
                cents > 0 ? "+" : ""
            }${cents.toFixed(0)} cents`;
            state.held.push({ cents, at: performance.now() });
            // Keep only the last 12 seconds.
            const cutoff = performance.now() - 12000;
            state.held = state.held.filter((sample) => sample.at >= cutoff);
        } else {
            needle.dataset.lock = "idle";
            readout.textContent = rms > 0.008 ? "listening…" : "waiting for a note";
        }

        const sum = state.held.reduce((acc, sample) => acc + Math.abs(sample.cents), 0);
        const stability = state.held.length ? sum / state.held.length : null;
        el("stability").textContent =
            stability === null ? "—" : `${stability > 35 ? ">" : ""}${Math.round(stability)} cents average drift`;
        el("stability").dataset.tone =
            stability === null ? "" : stability <= 15 ? "good" : stability <= 35 ? "ok" : "bad";

        state.raf = requestAnimationFrame(tick);
    };
    tick();
}

function stopMeter() {
    cancelAnimationFrame(state.raf);
    state.held = [];
}

async function toggleMic() {
    const button = el("mic");
    if (state.recorder.stream) {
        state.recorder.close();
        button.dataset.state = "idle";
        button.textContent = "start listening";
        setStatus("Microphone released.");
        stopMeter();
        return;
    }
    try {
        await state.recorder.open();
    } catch {
        setStatus("Microphone blocked. Allow microphone access for this page and try again.", "bad");
        return;
    }
    button.dataset.state = "on";
    button.textContent = "stop listening";
    setStatus("Listening. Sing the note and watch the needle settle in the green band.", "ok");
    startMeter();
}

// ── boot ────────────────────────────────────────────────────────────────────

function boot() {
    for (const tab of document.querySelectorAll("[data-view]")) {
        tab.addEventListener("click", () => show(tab.dataset.view));
    }

    for (const chip of document.querySelectorAll("[data-lang]")) {
        chip.addEventListener("click", () => {
            state.language = chip.dataset.lang;
            for (const other of document.querySelectorAll("[data-lang]")) {
                other.setAttribute("aria-pressed", other.dataset.lang === state.language ? "true" : "false");
            }
            renderLine();
        });
    }

    for (const chip of document.querySelectorAll("[data-note]")) {
        chip.addEventListener("click", () => {
            state.note = NOTES.find((note) => note.name === chip.dataset.note) ?? NOTES[1];
            state.held = [];
            renderNote();
        });
    }

    el("record").addEventListener("click", recordSpeaking);
    el("new-line").addEventListener("click", renderLine);
    el("hear").addEventListener("click", hearReference);
    el("mic").addEventListener("click", toggleMic);
    el("play-note").addEventListener("click", playReferenceTone);

    const connect = document.querySelector("polli-connect");
    if (connect) {
        connect.addEventListener("change", () => {
            state.key = connect.apiKey || null;
            setStatus(
                state.key
                    ? "Connected. Scoring and coaching now use your Pollinations balance."
                    : "Disconnected. The singing track still works; scoring needs a key.",
                state.key ? "ok" : "",
            );
        });
    }

    renderLine();
    renderNote();
    show("speak");
}

/** A plain sine reference tone, so the target note is audible with no key. */
function playReferenceTone() {
    const context = new (window.AudioContext || window.webkitAudioContext)();
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.type = "sine";
    oscillator.frequency.value = state.note.hz;
    gain.gain.setValueAtTime(0, context.currentTime);
    gain.gain.linearRampToValueAtTime(0.18, context.currentTime + 0.05);
    gain.gain.linearRampToValueAtTime(0, context.currentTime + 1.6);
    oscillator.connect(gain).connect(context.destination);
    oscillator.start();
    oscillator.stop(context.currentTime + 1.7);
    oscillator.addEventListener("ended", () => context.close());
}

boot();
