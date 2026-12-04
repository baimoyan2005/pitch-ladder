/**
 * Pitch Ladder — practise speaking or singing, and see what the machine heard.
 *
 * Two different skills, measured two different ways, both entirely in the
 * browser:
 *
 *   Speaking  → the user reads a line. Pollinations transcribes it
 *               (`/v1/audio/transcriptions`), and the app aligns the transcript
 *               against the target to score which words landed, which were
 *               missed, and which were invented.
 *   Singing   → the user sings a note. Web Audio's autocorrelator measures the
 *               fundamental in cents against the target note, live while they
 *               hold it. No model is involved, so the needle does not lag.
 *
 * The design constraint that shapes everything: a language learner gets more
 * from *one* honest correction than from a paragraph of praise. So the scoring
 * is mechanical and explainable — you can point at the exact word or the exact
 * cent offset that cost you the point — and the text model is only asked for
 * one coaching sentence per attempt, never for the score.
 */

const API = "https://gen.pollinations.ai";
const TRANSCRIBE_MODEL = "openai/gpt-transcribe";
const COACH_MODEL = "openai/gpt-5.4-nano";
const TTS_MODEL = "openai/tts-1";

// ── practice material ───────────────────────────────────────────────────────

const LINES = {
    en: [
        { id: "th", text: "The thirty-three thieves thought that they thrilled the throne throughout Thursday.", focus: "the two th sounds: soft in thought, voiced in they" },
        { id: "r-l", text: "Really rural readers rarely read the library labels aloud.", focus: "r and l in the same word: really, rural, rarely, library" },
        { id: "v-w", text: "We were very wary of the vivid winter waves.", focus: "v versus w: very/wary, vivid/winter, waves" },
        { id: "short-i", text: "This little fish still sits in the chilled milk.", focus: "short i: this, little, fish, still, chilled, milk" },
        { id: "stress", text: "I did not say he stole my red umbrella.", focus: "move the stress: not, say, he, stole, my, red" },
    ],
    zh: [
        { id: "s-sh", text: "四是四，十是十，十四是十四，四十是四十。", focus: "s 与 sh：四 sì 与 十 shí" },
        { id: "n-l", text: "牛郎年年恋刘娘，刘娘连连念牛郎。", focus: "n 与 l：牛 niú 与 刘 liú" },
        { id: "tone", text: "妈妈骑马，马慢，妈妈骂马。", focus: "声调：mā 妈 / mǎ 马 / mà 骂" },
        { id: "h-f", text: "红凤凰粉凤凰，红粉凤凰花凤凰。", focus: "h 与 f：红 hóng 与 凤 fèng" },
    ],
};

/** Target notes for the singing track: name, frequency, and what it trains. */
const NOTES = [
    { name: "A3", hz: 220.0, hint: "comfortable low note for most voices" },
    { name: "C4", hz: 261.63, hint: "middle C, the usual starting point" },
    { name: "E4", hz: 329.63, hint: "a third above middle C" },
    { name: "G4", hz: 392.0, hint: "needs a little more support" },
    { name: "A4", hz: 440.0, hint: "concert pitch, the reference A" },
];

// ── text alignment (speaking score) ─────────────────────────────────────────

/** Normalise for comparison: lowercase, strip punctuation, keep CJK. */
function tokens(text) {
    if (typeof text !== "string") return [];
    return text
        .toLowerCase()
        // Apostrophes must vanish without splitting the word: it's → its,
        // don't → dont. Replacing them with a space would score "didn't"
        // against "didn t" as two wrong words instead of none.
        .replace(/['\u2019`]/g, "")
        .replace(/[.,!?;:"()[\]{}—–-]/g, " ")
        // Every CJK character is its own token; the script has no spaces.
        .replace(/([\u4e00-\u9fff])/g, " $1 ")
        .split(/\s+/)
        .filter(Boolean);
}

/**
 * Word-level alignment with the Levenshtein distance, keeping the operations so
 * the UI can show what happened instead of only a number. Cost 1 per insertion,
 * deletion or substitution; the score is the share of target words that matched.
 */
function align(target, heard) {
    const a = tokens(target);
    const b = tokens(heard);
    const rows = a.length + 1;
    const cols = b.length + 1;
    const cost = Array.from({ length: rows }, () => new Array(cols).fill(0));
    for (let i = 0; i < rows; i += 1) cost[i][0] = i;
    for (let j = 0; j < cols; j += 1) cost[0][j] = j;
    for (let i = 1; i < rows; i += 1) {
        for (let j = 1; j < cols; j += 1) {
            const same = a[i - 1] === b[j - 1];
            cost[i][j] = Math.min(
                cost[i - 1][j] + 1,
                cost[i][j - 1] + 1,
                cost[i - 1][j - 1] + (same ? 0 : 1),
            );
        }
    }

    const ops = [];
    let i = a.length;
    let j = b.length;
    while (i > 0 || j > 0) {
        if (i > 0 && j > 0 && a[i - 1] === b[j - 1]) {
            ops.push({ type: "match", target: a[i - 1], heard: b[j - 1] });
            i -= 1;
            j -= 1;
        } else if (i > 0 && j > 0 && cost[i][j] === cost[i - 1][j - 1] + 1) {
            ops.push({ type: "swap", target: a[i - 1], heard: b[j - 1] });
            i -= 1;
            j -= 1;
        } else if (i > 0 && cost[i][j] === cost[i - 1][j] + 1) {
            ops.push({ type: "missed", target: a[i - 1] });
            i -= 1;
        } else {
            ops.push({ type: "extra", heard: b[j - 1] });
            j -= 1;
        }
    }
    ops.reverse();

    const matched = ops.filter((op) => op.type === "match").length;
    const accuracy = a.length ? matched / a.length : 0;
    return {
        ops,
        accuracy,
        score: Math.round(accuracy * 100),
        missed: ops.filter((op) => op.type === "missed").map((op) => op.target),
        swapped: ops.filter((op) => op.type === "swap").map((op) => `${op.target}→${op.heard}`),
        extra: ops.filter((op) => op.type === "extra").map((op) => op.heard),
    };
}

// ── pitch detection (singing score) ─────────────────────────────────────────

/** Convert a frequency to cents away from a target, so 1 = 1% of a semitone. */
function centsOff(frequency, target) {
    if (!(frequency > 0) || !(target > 0)) return null;
    return 1200 * Math.log2(frequency / target);
}

/** Nearest note name for a frequency, so a learner sees where they actually are. */
function nearestNote(frequency) {
    if (!(frequency > 0)) return null;
    const names = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
    const midi = Math.round(69 + 12 * Math.log2(frequency / 440));
    return `${names[((midi % 12) + 12) % 12]}${Math.floor(midi / 12) - 1}`;
}

/**
 * Autocorrelation pitch detector (the McLeod-style normalised square
 * difference is overkill for one sustained note; this is the classic
 * time-domain ACF with a clarity score). Returns 0 when the signal is not
 * periodic enough — silence and noise must not read as a note.
 */
function detectPitch(buffer, sampleRate) {
    const size = buffer.length;
    let rms = 0;
    for (let i = 0; i < size; i += 1) rms += buffer[i] * buffer[i];
    rms = Math.sqrt(rms / size);
    if (rms < 0.01) return { frequency: 0, clarity: 0, rms };

    // Trim the leading and trailing silence so the window is mostly signal.
    let start = 0;
    let end = size - 1;
    const threshold = 0.2 * Math.max(...buffer.map(Math.abs));
    while (start < size / 2 && Math.abs(buffer[start]) < threshold) start += 1;
    while (end > size / 2 && Math.abs(buffer[end]) < threshold) end -= 1;
    const slice = buffer.subarray(start, end);
    const n = slice.length;
    if (n < 128) return { frequency: 0, clarity: 0, rms };

    const correlations = new Float32Array(n).fill(0);
    for (let lag = 1; lag < n; lag += 1) {
        let sum = 0;
        for (let i = 0; i < n - lag; i += 1) sum += slice[i] * slice[i + lag];
        correlations[lag] = sum;
    }

    // First dip after the initial peak marks the period, not the first peak:
    // taking the peak directly reports the octave above half the time.
    let lag = 1;
    while (lag < n - 1 && correlations[lag] > correlations[lag + 1]) lag += 1;
    let best = lag;
    let bestValue = -Infinity;
    for (; lag < n - 1; lag += 1) {
        if (correlations[lag] > correlations[lag + 1] && correlations[lag] > correlations[lag - 1]) {
            if (correlations[lag] > bestValue) {
                bestValue = correlations[lag];
                best = lag;
            }
            break;
        }
    }
    if (best <= 0 || !Number.isFinite(bestValue)) return { frequency: 0, clarity: 0, rms };

    // Parabolic interpolation around the peak gives sub-sample accuracy.
    const left = correlations[best - 1] ?? correlations[best];
    const centre = correlations[best];
    const right = correlations[best + 1] ?? correlations[best];
    const denominator = 2 * (2 * centre - left - right);
    const shift = denominator === 0 ? 0 : (right - left) / denominator;
    const period = best + shift;
    const frequency = sampleRate / period;
    const clarity = centre / (correlations[0] || 1);

    if (frequency < 60 || frequency > 1600) return { frequency: 0, clarity: 0, rms };
    return { frequency, clarity, rms };
}

// ── Pollinations calls ──────────────────────────────────────────────────────

class KeyMissingError extends Error {}

async function transcribe(blob, key, language) {
    if (!key) throw new KeyMissingError("no key");
    const form = new FormData();
    form.append("file", blob, "take.webm");
    form.append("model", TRANSCRIBE_MODEL);
    if (language) form.append("language", language);

    const response = await fetch(`${API}/v1/audio/transcriptions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${key}` },
        body: form,
    });
    if (response.status === 401 || response.status === 402) throw new KeyMissingError(`status ${response.status}`);
    if (!response.ok) {
        const detail = await response.text().catch(() => "");
        throw new Error(`transcription failed (${response.status}) ${detail.slice(0, 140)}`);
    }
    const payload = await response.json();
    return (payload.text ?? "").trim();
}

/** One sentence of coaching, based on the mechanical diff — never the score itself. */
async function coach({ line, report, language, key }) {
    if (!key) return "";
    const missed = report.missed.slice(0, 6).join(", ") || "none";
    const swapped = report.swapped.slice(0, 6).join(", ") || "none";
    const extra = report.extra.slice(0, 6).join(", ") || "none";

    const response = await fetch(`${API}/v1/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
        body: JSON.stringify({
            model: COACH_MODEL,
            temperature: 0.4,
            max_tokens: 90,
            messages: [
                {
                    role: "system",
                    content:
                        "You coach pronunciation. Given a target line and a word-level diff, name the single most useful thing to fix next and give one concrete mouth-level instruction. Two sentences, no praise, no score, no lists.",
                },
                {
                    role: "user",
                    content: `Target line: ${line.text}\nFocus of this line: ${line.focus}\nWords missed: ${missed}\nWords swapped: ${swapped}\nWords added: ${extra}\nLanguage: ${language}`,
                },
            ],
        }),
    });
    if (!response.ok) return "";
    const payload = await response.json();
    return (payload?.choices?.[0]?.message?.content ?? "").trim();
}

/** Model reference pronunciation, so the learner can hear the target first. */
async function referenceAudio(text, key, language) {
    if (!key) return null;
    const response = await fetch(`${API}/v1/audio/speech`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
        body: JSON.stringify({
            model: TTS_MODEL,
            voice: "nova",
            input: text,
            response_format: "mp3",
        }),
    });
    if (!response.ok) return null;
    const blob = await response.blob();
    return URL.createObjectURL(blob);
}

// ── recorder ────────────────────────────────────────────────────────────────

class Recorder {
    constructor() {
        this.stream = null;
        this.recorder = null;
        this.chunks = [];
        this.analyser = null;
        this.context = null;
        this.buffer = null;
    }

    async open() {
        if (this.stream) return;
        this.stream = await navigator.mediaDevices.getUserMedia({
            audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: false },
        });
        this.context = new (window.AudioContext || window.webkitAudioContext)();
        const source = this.context.createMediaStreamSource(this.stream);
        this.analyser = this.context.createAnalyser();
        this.analyser.fftSize = 2048;
        source.connect(this.analyser);
        this.buffer = new Float32Array(this.analyser.fftSize);
    }

    start() {
        this.chunks = [];
        const type = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
            ? "audio/webm;codecs=opus"
            : "audio/webm";
        this.recorder = new MediaRecorder(this.stream, { mimeType: type });
        this.recorder.addEventListener("dataavailable", (event) => {
            if (event.data.size) this.chunks.push(event.data);
        });
        this.recorder.start();
    }

    stop() {
        return new Promise((resolve) => {
            if (!this.recorder || this.recorder.state === "inactive") {
                resolve(null);
                return;
            }
            this.recorder.addEventListener(
                "stop",
                () => resolve(new Blob(this.chunks, { type: "audio/webm" })),
                { once: true },
            );
            this.recorder.stop();
        });
    }

    pitch() {
        if (!this.analyser) return { frequency: 0, clarity: 0, rms: 0 };
        this.analyser.getFloatTimeDomainData(this.buffer);
        return detectPitch(this.buffer, this.context.sampleRate);
    }

    level() {
        if (!this.analyser) return 0;
        this.analyser.getFloatTimeDomainData(this.buffer);
        let sum = 0;
        for (const sample of this.buffer) sum += sample * sample;
        return Math.min(1, Math.sqrt(sum / this.buffer.length) * 6);
    }

    close() {
        this.stream?.getTracks().forEach((track) => track.stop());
        this.context?.close();
        this.stream = null;
        this.context = null;
        this.analyser = null;
    }
}

// ── exported for tests ──────────────────────────────────────────────────────

if (typeof module !== "undefined" && module.exports) {
    module.exports = { tokens, align, centsOff, nearestNote, detectPitch, LINES, NOTES };
}
