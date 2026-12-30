"use strict";

// Fixture tracks made by test/synth.js, written once per test file into a
// temporary folder, and small helpers to read results back.

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { song, ambient, voice, writeWav } = require("./synth");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "musicfit-test-"));
process.on("exit", () => fs.rmSync(dir, { recursive: true, force: true }));

// A file musicfit takes for a WAV by its first bytes, as ffmpeg does, and
// that holds no sound either reads: which ffmpeg a run used shows in what it
// says of this one, and a file of another kind is refused before ffmpeg
// opens it.
function garbled() {
  const file = path.join(dir, "garbled.wav");
  if (!fs.existsSync(file)) fs.writeFileSync(file, Buffer.concat([Buffer.from("RIFF\xff\xff\0\0WAVE", "latin1"), Buffer.from("no sound in here, ".repeat(40), "latin1")]));
  return file;
}

// Shorter cousins of the demo styles, so the tests run in seconds.
const SPECS = {
  house: {
    bpm: 124, key: 57, seed: 3, ending: "hit",
    sections: [
      { bars: 4, parts: ["padDark", "hats8", "kick4"] },
      { bars: 4, parts: ["padDark", "hats16", "snareRoll", "riser", "bassLong"] },
      { bars: 8, parts: ["kick4", "clap", "hats16", "openhat", "bassOff", "pad", "stabs", "lead", "crash"], drop: true },
      { bars: 4, parts: ["pad", "arp", "hats8"] },
      { bars: 4, parts: ["kick4", "clap", "hats16", "openhat", "bassOff", "pad", "stabs", "crash"] },
    ],
  },
  lofi: {
    bpm: 86, key: 50, seed: 5, swing: 0.16, humanize: 0.006, ending: "fade",
    chords: [[0, "min"], [5, "min"], [-2, "maj"], [3, "maj"]],
    sections: [
      { bars: 4, parts: ["rhodes", "vinyl", "hats8"] },
      { bars: 8, parts: ["rhodes", "kickBoom", "snare", "hats8", "bassLong", "vinyl"], drop: true },
      { bars: 8, parts: ["rhodes", "kickBoom", "snare", "hats16", "bass8", "lead", "vinyl"] },
    ],
  },
  cinematic: {
    bpm: 72, key: 50, seed: 7, ending: "hit",
    chords: [[0, "min"], [-4, "maj"], [-7, "maj"], [-2, "maj"]],
    sections: [
      { bars: 4, parts: ["piano8", "padDark"] },
      { bars: 4, parts: ["piano8", "padDark", "toms", "riser"] },
      { bars: 8, parts: ["piano8", "pad", "kickPop", "snare", "toms", "bassLong", "boom", "crash"], drop: true },
    ],
  },
  waltz: {
    bpm: 150, meter: 3, seed: 24, ending: "hit",
    sections: [{ bars: 8, parts: ["pianoChords"] }, { bars: 16, parts: ["kickWaltz", "snareWaltz", "pianoChords", "bassLong"], drop: true }],
  },
  // Eight bars of pads that swell in, no drums, then a groove.
  padIntro: {
    bpm: 118, seed: 31, ending: "hit",
    sections: [{ bars: 8, parts: ["padDark"] }, { bars: 12, parts: ["kickPop", "snare", "hats8", "bass8", "pad"], drop: true }],
  },
  drift: {
    bpm: 104, seed: 27, drift: 0.012, humanize: 0.008, ending: "fade",
    sections: [{ bars: 4, parts: ["pad", "hats8"] }, { bars: 12, parts: ["kickPop", "snare", "hats8", "bass8", "pad"], drop: true }],
  },
  // A kick on every beat and a clap on every off-beat, louder than it.
  offbeat: {
    bpm: 120, seed: 45, ending: "hit",
    sections: [{ bars: 4, parts: ["pad", "clapOff"] }, { bars: 12, parts: ["kick4", "clapOff", "pad", "bassLong"], drop: true }],
  },
  // A steady 104 whose middle claps three, three and two sixteenths with no
  // kick, which pulls a few tracked beats off the grid.
  tresillo: {
    bpm: 104, seed: 63, ending: "hit",
    sections: [{ bars: 4, parts: ["pad", "tresillo"] }, { bars: 8, parts: ["kickPop", "snare", "hats8", "pad"], drop: true }, { bars: 6, parts: ["tresillo", "hats16", "pad", "bass8"] }, { bars: 4, parts: ["kickPop", "snare", "hats8", "pad"] }],
  },
  // Boom bap at 90: piano chords on 1 and 3, a kick off the beat and a
  // bright snare on 2 and 4 that shows above 4 kHz more than below.
  boomBap: {
    bpm: 90, seed: 75, ending: "hit", swing: 0.1,
    sections: [{ bars: 2, parts: ["pianoChords", "vinyl"] }, { bars: 12, parts: ["kickBoom", "snareBright", "pianoChords", "rhodes", "bassLong", "vinyl"], drop: true }],
  },
  // The last downbeat, a fill to the end of its beat, then the ring-out.
  stop: {
    bpm: 100, seed: 47, ending: "stop",
    sections: [{ bars: 4, parts: ["pad", "hats8"] }, { bars: 8, parts: ["kickPop", "snare", "hats8", "bass8", "pad"], drop: true }],
  },
  offbeat118: {
    bpm: 118, seed: 46, ending: "hit",
    sections: [{ bars: 4, parts: ["padDark", "hats8"] }, { bars: 12, parts: ["kick4", "clapOff", "hats8", "pad", "bassLong"], drop: true }],
  },
};

const made = new Map();

// Writes the named fixture (once) and returns { file, truth, seconds }.
function fixture(name) {
  if (made.has(name)) return made.get(name);
  const file = path.join(dir, `${name}.wav`);
  let result;
  if (name === "ambient") result = ambient(30, { seed: 11 });
  else if (name === "voice") result = voice(32, [[2, 6.5], [7.2, 11], [16, 22.5], [24, 27]]);
  else result = song(SPECS[name]);
  writeWav(file, result);
  const entry = { file, truth: result.truth, seconds: result.seconds };
  made.set(name, entry);
  return entry;
}

function outDir(name) {
  return path.join(dir, name);
}

// The share of `expected` times that have one of `found` within `within`
// seconds.
function matched(expected, found, within) {
  if (!expected.length) return 1;
  let hits = 0;
  for (const t of expected) if (found.some((f) => Math.abs(f - t) <= within)) hits++;
  return hits / expected.length;
}

// The options that take the word after them, and the switches, as the
// kit's table has them.
const VALUED = new Set(["--length", "--hit", "--drop", "--fps", "--voice", "--duck", "--video", "--video-sound", "--sound-tracks", "--lufs", "--end", "--fade", "--bpm", "--meter", "--out"]);
const SWITCHES = new Set(["--analyze", "--json"]);

// The parameters a command line gives, as the one JSON object --params
// takes: the track, each option by its flag's name without the dashes, a
// switch as true, and an option with no value as "", which the kit refuses
// in the same words. A second name for the track makes a list, which the
// parameters refuse.
function paramsOf(args) {
  const p = {};
  const tracks = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    const eq = a.indexOf("=");
    if (a === "--") {
      tracks.push(...args.slice(i + 1));
      break;
    } else if (a === "-h" || a === "--help") p.help = true;
    else if (a === "-v" || a === "--version") p.version = true;
    else if (SWITCHES.has(a)) p[a.slice(2)] = true;
    else if (a.startsWith("--") && eq > 0) p[a.slice(2, eq)] = a.slice(eq + 1);
    else if (VALUED.has(a)) p[a.slice(2)] = args[++i] === undefined ? "" : args[i];
    else if (a.startsWith("--")) p[a.slice(2)] = true;
    else tracks.push(a);
  }
  if (tracks.length) p.track = tracks.length === 1 ? tracks[0] : tracks;
  return p;
}

// Runs a program with stdout or stderr on a pipe of one page that is full
// before it starts, sends it SIGTERM once a file is there when one is
// named, and reads that pipe only a second later, or the seconds FULL_WAIT
// gives, slowly: what came after the filler, and how the program ended.
const FULL = `
import fcntl, json, os, signal, subprocess, sys, time
which, mark = sys.argv[1], sys.argv[2]
r, w = os.pipe()
fcntl.fcntl(w, fcntl.F_SETPIPE_SZ, 4096)
size = fcntl.fcntl(w, fcntl.F_GETPIPE_SZ)
os.write(w, b"f" * size)
child = subprocess.Popen(sys.argv[3:], stdin=subprocess.DEVNULL, stdout=w if which == "stdout" else subprocess.DEVNULL, stderr=w if which == "stderr" else subprocess.DEVNULL)
os.close(w)
if mark != "-":
    for _ in range(18000):
        if os.path.exists(mark):
            break
        time.sleep(0.01)
    child.send_signal(signal.SIGTERM)
time.sleep(float(os.environ.get("FULL_WAIT", "1")))
out = b""
while True:
    chunk = os.read(r, 256)
    if not chunk:
        break
    out += chunk
    time.sleep(0.002)
child.wait()
sys.stdout.write(json.dumps({"code": child.returncode, "filler": out[:size] == b"f" * size, "after": out[size:].decode("utf8", "replace")}))
`;

module.exports = { garbled, fixture, outDir, matched, dir, paramsOf, FULL };
