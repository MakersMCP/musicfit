#!/usr/bin/env node
"use strict";

const os = require("node:os");
const path = require("node:path");
const { fit, files, startFolder, fromStart, outDir, ADDRESS } = require("./lib/fit");
const { underVideo, oneLine, toJson } = require("./lib/report");
const { probe, fpsText } = require("./lib/video");
const { quoted, stopChildren } = require("./lib/audio");
const { stopAll, PATH_MOST, NAME_MOST, ROOM, OUT_MOST } = require("./lib/out");
const version = require("./lib/version");

const USAGE = `Usage: musicfit <track> --length <time> [options]
       musicfit --params - | --params-once <file> | --params <file>

Fits a music track to a video cut: makes it exactly --length long by
cutting or looping whole bars, lands its drop on --hit, ends it on a beat,
ducks it under a voice and sets its loudness. Writes fitted.wav, cues.json
(every beat, bar, seam and the hit, in seconds and frames), seams.png and
FIT.md (what was done and where to listen), and with --video the video with
the result under it, video.mp4.

Options:
  --length <time>   how long the result is, e.g. 32, 32s, 960f or 1:05
  --hit <time>      where the drop lands in the result
  --drop <time>     where the drop is in the track (default: found)
  --fps <n>         frame rate for frame numbers, e.g. 30, 25, 29.97
                    (default: the video's with --video, else 30)
  --voice <file>    a voice track on the video's timeline; the music dips under it
  --duck <dB>       how far the music dips under the voice (default: 10), and
                    the most it dips under the video's own sound with keep
  --video <file>    a video to lay the result under: also writes video.mp4,
                    the video's picture as it was with this sound under it.
                    The video has to be --length long, to a frame
  --video-sound <how>
                    what becomes of the video's own sound: keep (sound
                    effects: each place it plays set 3 dB louder than the
                    music there, between --lufs and 6 dB over it, and no
                    louder than keeps its true peaks, with the music's,
                    under -1 dBTP; where that leaves it less than 3 dB over
                    the music, the music dips under that place alone by as
                    much, --duck at most. With --voice the places are set
                    over the music as it dips under the voice, and where
                    one meets the voice a limiter holds the two under
                    -1 dBTP), voice (speech: set to --lufs where it plays,
                    and the music dips --duck under it) or drop (music of
                    its own: left out). A faint room tone, or a voice with
                    no speech found, is only turned down to --lufs if it is
                    louder. Without it, a video with more than a faint room
                    tone of its own is refused until you choose
  --sound-tracks <n>
                    which of the video's sound tracks to use, such as 2, or
                    1,2 for two as one (default: those a player plays
                    together). Without --video, which of the --voice file's,
                    and without either, which of the track's
  --lufs <n>        loudness target in LUFS (default: -14)
  --end <kind>      auto, natural (the track's own ending) or fade (default: auto)
  --fade <s>        length of the closing fade, in whole beats (default: a bar)
  --bpm <n>         the tempo, when the one found is half or double the real one
  --meter <n>       beats to a bar, 3 or 4 (default: found)
  --out <dir>       where to save (default: ./musicfit-<track name>, or
                    ./musicfit-<track name>.analysis with --analyze)
  --analyze         only read the track: its beats, bars, drop and ending
  --json            print cues.json instead of a summary
  -h, --help        show this help
  -v, --version     show the version

The options can come as one JSON object instead, alone on the command
line: --params - reads it from stdin, --params-once <file> reads it from
a file and removes the file before any other work, and --params <file>
reads it and keeps the file. Such a file is read only as a regular file,
not a link, owned by the user who runs musicfit, which is not checked on
Windows. Its members are track (the track's path) and each option by its
flag's name without the two dashes, as {"track": "track.mp3", "length":
"960f", "fps": 30, "json": true}: a time or a number as text, read as its
flag reads it, or as a JSON number, which is seconds for a time,
sound-tracks as a text, a number or a list of numbers, and a switch as true
or false. On the command line -- ends the options: the word after it is the
track, also one whose name starts with a dash.

Times are seconds unless they end in f: frames at --fps, or with --video and
no --fps at the video's frame rate. The track, the voice and
the video are files, not addresses, of one of the kinds the README lists,
WAV, MP3, M4A, FLAC, MP4, MOV and WebM among them, whatever their names
end in; a video's sound can be the track. Needs Node 22 or newer and
ffmpeg 4.4 or newer; set FFMPEG_PATH to an ffmpeg's whole path, or to its
name on PATH, to pick it.`;

const VALUED = new Set(["--length", "--hit", "--drop", "--fps", "--voice", "--duck", "--video", "--video-sound", "--sound-tracks", "--lufs", "--end", "--fade", "--bpm", "--meter", "--out"]);
const SWITCHES = { "--analyze": "analyze", "--json": "json" };
// The options that take a time or a number, which the parameters may give
// as a JSON number too.
const NUMBERS = new Set(["length", "hit", "drop", "fade", "fps", "duck", "lufs", "bpm", "meter"]);
// PATH_MOST and OUT_MOST (lib/out.js) bound a path and an out folder's path,
// in bytes, and NAME_MOST a name in one, in characters.
// No time, number or word an option takes is longer, and one past it is
// refused in that option's own words before any pattern reads it: the
// pattern of a number took 14 s on 128 KiB of digits, the longest word of
// a command line on Linux, as its time grows with the square of the
// length, and would have held a run given 64 MiB of them in the parameters
// for weeks.
const WORD_MOST = 100;
const { cut, cutJson, writeAll } = require("./lib/params");
const { tracksAsked } = require("./lib/tracks");

// A value as an option's pattern reads it, or null past WORD_MOST.
const word = (value) => {
  const text = String(value);
  return text.length <= WORD_MOST ? text : null;
};

// A number as people write it. Number() also reads a blank as 0, and takes
// hex and exponents, none of which anyone means here: those read as no number,
// and each flag refuses it in its own words. A JSON number in the parameters
// is that number, so a duck under a millionth, which JSON writes as 1e-7, is
// taken.
const number = (value) => {
  if (typeof value === "number") return value;
  const text = word(value);
  return text !== null && /^[-+]?(?:\d+\.?\d*|\.\d+)$/.test(text.trim()) ? Number(text) : NaN;
};

// A frame rate as people write it: a JSON number between 1 and 240 reads
// as the same number written out.
function parseFps(value) {
  const text = word(value);
  const m = text === null ? null : /^(\d+(?:\.\d+)?)(?:\/(\d+(?:\.\d+)?))?$/.exec(text);
  const fps = m ? Number(m[1]) / (m[2] ? Number(m[2]) : 1) : NaN;
  if (!(fps >= 1 && fps <= 240)) throw new Error(`--fps takes a frame rate such as 30, 29.97 or 30000/1001, not ${cut(value)}`);
  return fps;
}

// Seconds from "32", "32.5s", "960f" (frames) or "1:05.5", or from a JSON
// number of seconds, which is never under 0, as no time written so is.
function parseTime(name, value, fps) {
  let t = NaN;
  if (typeof value === "number") t = value >= 0 ? value : NaN;
  else {
    const text = (word(value) || "").trim();
    let m;
    if ((m = /^(\d+(?:\.\d+)?)f$/i.exec(text))) t = Number(m[1]) / fps;
    else if ((m = /^(\d+(?:\.\d+)?)s?$/i.exec(text))) t = Number(m[1]);
    else if ((m = /^(\d+):(\d{1,2}(?:\.\d+)?)$/.exec(text))) t = Number(m[1]) * 60 + Number(m[2]);
  }
  if (!Number.isFinite(t)) throw new Error(`${name} takes a time such as 32, 32.5s, 960f or 1:05, not ${cut(value)}`);
  return t;
}

// A time given in frames, as text: a JSON number is seconds.
const inFrames = (value) => word(value) !== null && /^\s*\d+(?:\.\d+)?f\s*$/i.test(value);

// The fewest bytes a path takes once it is made whole, from whatever folder
// a run starts in, and the words that say so of a relative one: a whole
// path as it is once its . and .. are read, a relative one after the root
// at the least, the .. it starts with climbing there. A slash at its end
// counts for nothing.
function whole(value) {
  let plain = path.normalize(String(value));
  if (plain.endsWith(path.sep) && path.dirname(plain) !== plain) plain = plain.slice(0, -1);
  if (path.isAbsolute(plain)) return [Buffer.byteLength(plain), ""];
  const parts = plain.split(path.sep);
  let up = 0;
  while (parts[up] === "..") up++;
  return [1 + Buffer.byteLength(parts.slice(up).join(path.sep)), " at the least from any folder"];
}

// A name of a file or a folder in a path past NAME_MOST characters, more
// than NTFS or ext4 takes, or undefined.
const longName = (value) =>
  String(value)
    .split(process.platform === "win32" ? /[\\/]/ : "/")
    .find((name) => name.length > NAME_MOST);

// A word an option takes in any case, or "" past WORD_MOST, which none is.
const lower = (value) => (word(value) || "").toLowerCase();

// The two readers of options, the command line's words (readArgv) and the
// parameters' JSON object (readObject), fill one record: the raw values by
// option name, the switches, the track and the flags given, in order.
// build() checks that record and makes the options from it, so each value
// meets the same checks and the same words, and none goes back through a
// reader of words.
const record = (from) => ({ from, raw: new Map(), switches: new Set(), inputs: [], given: [], help: false, version: false });

function readArgv(argv) {
  const r = record("argv");
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    // Everything after -- is the track, also a name that starts with a
    // dash, as a glob of such names gives.
    if (arg === "--") {
      r.inputs.push(...argv.slice(i + 1));
      break;
    }
    const eq = arg.indexOf("=");
    const name = arg.startsWith("--") && eq > 0 ? arg.slice(0, eq) : arg;
    if (arg === "-h" || arg === "--help") r.help = true;
    else if (arg === "-v" || arg === "--version") r.version = true;
    // Its own names only: a file called constructor or __proto__ is a file.
    else if (Object.hasOwn(SWITCHES, arg)) {
      r.switches.add(SWITCHES[arg]);
      r.given.push(arg);
    } else if (VALUED.has(name)) {
      const value = name !== arg ? arg.slice(eq + 1) : argv[++i];
      if (value === undefined || value === "" || (name === arg && /^--[a-z]/.test(value))) throw new Error(`${name} needs a value`);
      r.raw.set(name.slice(2), value);
      r.given.push(name);
    } else if (arg.startsWith("-") && arg.length > 1 && !/^-\d/.test(arg)) throw new Error(`Unknown option: ${cut(eq > 0 ? arg.slice(0, eq) : arg)}`);
    else r.inputs.push(arg);
  }
  return r;
}

// What each member of the parameters takes: the track, a time or a number
// (as text, read as its flag reads it, or as a JSON number), a text, a
// switch, or what build() reads as it is given. A Map, so __proto__,
// constructor and toString are no members (kit lessons 3.5).
const MEMBERS = new Map([["track", "track"], ...[...VALUED].map((flag) => [flag.slice(2), flag === "--sound-tracks" ? "given" : NUMBERS.has(flag.slice(2)) ? "number" : "text"]), ...Object.values(SWITCHES).map((n) => [n, "switch"])]);

// A value of the parameters as a message shows it: as JSON writes it, a
// number as JavaScript writes it, cut.
const shown = (value) => (typeof value === "number" ? cut(String(value), 60) : cutJson(value, 60));

function readObject(object) {
  const r = record("params");
  for (const [name, value] of Object.entries(object)) {
    if (name === "help" || name === "version") throw new Error(`--${name} is not an option of the parameters; see musicfit --${name}`);
    const kind = MEMBERS.get(name);
    if (!kind) throw new Error(name.startsWith("-") ? `Unknown option: ${cut(name)}; the parameters name each option by its flag without the two dashes` : `Unknown option: --${cut(name)}`);
    const label = kind === "track" ? name : `--${name}`;
    // A NUL ends a name for the system and is in no option's value.
    if (typeof value === "string" && value.includes("\0")) throw new Error(`${label} holds a NUL character, which no file's name and no option's value holds`);
    if (kind === "track") {
      if (typeof value !== "string") throw new Error(`track takes a file's path, not ${shown(value)}`);
      r.inputs = [value];
    } else if (kind === "switch") {
      if (typeof value !== "boolean") throw new Error(`${label} takes true or false, not ${shown(value)}`);
      if (value) {
        r.switches.add(name);
        r.given.push(label);
      }
    } else {
      if (value === "") throw new Error(`${label} needs a value`);
      // A time or a number as text or as a finite JSON number, which stays
      // that number; a path or a word as text.
      const finite = kind === "given" || (kind === "number" && typeof value === "number" && Number.isFinite(value));
      if (typeof value !== "string" && !finite) throw new Error(`${label} takes ${kind === "number" ? "a text or a finite number" : "a text"}, not ${shown(value)}`);
      r.raw.set(name, value);
      r.given.push(label);
    }
  }
  return r;
}

function build(r) {
  const flags = { help: r.help, version: r.version, analyze: r.switches.has("analyze"), json: r.switches.has("json") };
  if (flags.help || flags.version) return { ...flags };
  const rest = r.inputs;
  // An object of the options' own names, as both readers take no other:
  // makersmcp reads its fact analyze_fps from the line that reads raw.fps.
  const raw = Object.fromEntries(r.raw);
  // Bounded before any work: a path past PATH_MOST as it is given, or as a
  // whole path from any folder a run starts in, names no file (whole()), and
  // an out folder past OUT_MOST leaves no room for what musicfit makes in it.
  // Only the parameters carry values this long, and one past PATH_MOST is not
  // read for its folders. A name past NAME_MOST characters is refused;
  // one its own disk does not take is told once the parameters are taken,
  // before any work (files() in lib/fit.js), as is an address, a part of
  // which can be longer than any name.
  const sizes = (value) => (Buffer.byteLength(String(value)) > PATH_MOST ? [Buffer.byteLength(String(value)), ""] : whole(value));
  for (const input of rest) {
    const [size, from] = sizes(input);
    if (size > PATH_MOST) throw new Error(`The track's name is ${size} bytes${from}, longer than any file's path: ${cut(input)}`);
  }
  for (const key of ["voice", "video", "out"]) {
    if (raw[key] === undefined) continue;
    const [size, from] = sizes(raw[key]);
    if (size > PATH_MOST) throw new Error(`--${key} takes a path, and was given ${size} bytes${from}, longer than any file's path: ${cut(raw[key])}`);
    if (key === "out" && size > OUT_MOST) throw new Error(`--out takes a folder of at most ${OUT_MOST} bytes, as musicfit makes paths up to ${ROOM} bytes longer in it, and was given ${size} bytes${from}: ${cut(raw[key])}`);
  }
  for (const [label, value] of [["The track's path", rest[0]], ["--voice", raw.voice], ["--video", raw.video], ["--out", raw.out]]) {
    if (value === undefined || (label !== "--out" && ADDRESS.test(value))) continue;
    const name = longName(value);
    if (name !== undefined) throw new Error(`${label} holds a name of ${name.length} characters, longer than the ${NAME_MOST} a disk takes in one name: ${cut(name)}`);
  }
  // An example run as the run itself came: a command line after flags, the
  // parameters' object after the parameters, which a reader writes to a file.
  const example = (argv, object) => (r.from === "params" ? object : argv);
  // An empty name, as a script gives for a variable never set, is no track.
  if (rest.length !== 1 || !rest[0]) throw new Error(`Give one track, for example: ${example("musicfit track.mp3 --length 30", '{"track": "track.mp3", "length": 30}')}`);
  const fps = raw.fps !== undefined ? parseFps(raw.fps) : 30;
  // With --video and no --fps, frames count at the video's frame rate: a
  // time given in frames waits in `frames` until main() has read it.
  const later = raw.video !== undefined && raw.fps === undefined && !flags.analyze;
  const options = { ...flags, track: rest[0], fps: later ? undefined : fps, duck: 10, lufs: -14, end: "auto" };
  for (const name of ["length", "hit", "drop", "fade"]) {
    const value = raw[name];
    if (value === undefined) continue;
    if (later && inFrames(value)) options.frames = { ...options.frames, [name]: value };
    else options[name] = parseTime(`--${name}`, value, fps);
  }
  if (raw.voice !== undefined) options.voice = raw.voice;
  if (raw["video-sound"] !== undefined) {
    options.videoSound = lower(raw["video-sound"]);
    if (!["keep", "voice", "drop"].includes(options.videoSound)) throw new Error("--video-sound takes keep, voice or drop");
    if (raw.video === undefined) throw new Error("--video-sound goes with --video");
  }
  if (raw.video !== undefined) {
    if (flags.analyze) throw new Error("--video lays a fit under a video and --analyze only reads the track: give one of them");
    options.video = raw.video;
  }
  if (raw.out !== undefined) options.out = raw.out;
  if (raw.duck !== undefined) {
    options.duck = Math.abs(number(raw.duck));
    if (!(options.duck >= 0 && options.duck <= 40)) throw new Error("--duck takes 0 to 40 dB");
  }
  if (raw["sound-tracks"] !== undefined) {
    const given = raw["sound-tracks"];
    options.soundTracks = typeof given === "string" && word(given) === null ? null : tracksAsked(given);
    if (!options.soundTracks) throw new Error("--sound-tracks takes the numbers of the video's sound tracks, counted from 1, such as 2 or 1,2");
  }
  if (raw.lufs !== undefined) {
    options.lufs = number(raw.lufs);
    if (!(options.lufs >= -40 && options.lufs <= -5)) throw new Error("--lufs takes -40 to -5, for example -14 or -16");
  }
  if (raw.end !== undefined) {
    options.end = lower(raw.end);
    if (!["auto", "natural", "fade"].includes(options.end)) throw new Error("--end takes auto, natural or fade");
  }
  if (raw.bpm !== undefined) {
    options.bpm = number(raw.bpm);
    if (!(options.bpm >= 40 && options.bpm <= 250)) throw new Error("--bpm takes 40 to 250");
  }
  if (raw.meter !== undefined) {
    // A number of beats, or that over a note value: 3 or 3/4.
    const text = word(raw.meter);
    const beats = text === null ? null : /^([^/]*?)(?:\/\d+\s*)?$/.exec(text);
    options.meter = beats ? number(beats[1]) : NaN;
    if (![2, 3, 4, 6].includes(options.meter)) throw new Error("--meter takes 3 or 4 (also 2 or 6)");
  }
  if (!options.analyze && raw.length === undefined) throw new Error("Give --length, the length of your cut, or --analyze to only read the track");
  // A call whose times in frames wait for the video's rate is judged at
  // every rate a video can have (someRate()), and any other as it is.
  if (options.frames) someRate(options, raw);
  else check(options);
  return options;
}

// The options a command line gives.
const parse = (argv) => build(readArgv(argv));

// The rules for the times, once each is known in seconds, in the order
// they are checked, each with the times it reads, the times its words
// name, whether it holds for a fit alone, and its words. --length's 1 and
// 3600 stay written out on their line: makersmcp reads its facts
// length_min and length_max from it, and hit_tail from the half second's.
// video.js keeps the two as LENGTH_LEAST and LENGTH_MOST, and a test
// holds them alike.
// Seconds as musicfit writes a length it offers (video.js fits()): to the
// thousandth, with no zero after the last digit, as 30, 29.333 or 2402.402.
const lengthText = (seconds) => String(Number(seconds.toFixed(3)));

const RULES = [
  { times: ["length"], fit: true, holds: (options) => options.length >= 1 && options.length <= 3600, words: () => "--length takes 1 second to an hour" },
  { times: ["length", "hit"], says: ["length"], fit: true, holds: (options) => options.hit === undefined || (options.hit >= 0 && options.hit <= options.length), words: (options) => `--hit has to fall inside --length (0 to ${lengthText(options.length)} s)` },
  { times: ["length", "hit"], fit: true, holds: (options) => options.hit === undefined || !(options.hit > options.length - 0.5), words: () => "--hit has to leave at least half a second after it, or the drop is not heard" },
  { times: ["fade"], holds: (options) => options.fade === undefined || (options.fade >= 0.1 && options.fade <= 30), words: () => "--fade takes 0.1 to 30 seconds" },
];

function check(options) {
  for (const rule of RULES) if (!(rule.fit && options.analyze) && !rule.holds(options)) throw new Error(rule.words(options));
}

// The options with each time in frames that waits for the video's rate
// read at `fps`, as main() reads them once it has read that rate.
function atRate(options, fps) {
  const known = { ...options, fps };
  delete known.frames;
  for (const [name, value] of Object.entries(options.frames)) known[name] = parseTime(`--${name}`, value, fps);
  return known;
}

// The least frame rate a video can have as musicfit reads one, to the
// thousandth (atVideoRate(), fpsText()).
const LEAST_RATE = 0.001;

// The rates at which a rule over the times starts to hold as the rate
// rises, each where a time in frames meets the seconds a rule holds it to,
// n frames at n / s fps: a --length's 3600 s, a --fade's 30 s, and a --hit
// in frames half a second before a --length in seconds. A span of rates at
// which a rule holds, or the rules over some of the times all hold, starts
// at one of them or below the least rate, or, for the first rule of a
// --hit in frames, holds the half second's: so the least rate and each of
// them read to the thousandth as atVideoRate() reads a rate, with the
// thousandth after that, hold a rate of every such span a video can have, at
// most 7 rates. The one after is counted from the rate as read: from the
// start itself it was read past it, 4.0225 fps as 4.022 and 4.0235 as 4.024,
// so a --length of 14481f with a --hit of 3599 s, which 4.023 fps alone
// takes, was refused.
function ratesToTry(options) {
  const frames = options.frames;
  const count = (name) => (frames[name] === undefined ? NaN : parseTime(`--${name}`, frames[name], 1));
  const starts = [count("length") / 3600, count("fade") / 30];
  if (frames.length === undefined) starts.push(count("hit") / (options.length - 0.5));
  const rates = new Set([LEAST_RATE]);
  for (const start of starts) {
    const first = Number(fpsText(start));
    for (const rate of [first, Number(fpsText(first + 0.001))]) {
      if (rate >= LEAST_RATE && Number.isFinite(rate)) rates.add(rate);
    }
  }
  return [...rates];
}

// A call whose times in frames wait for the video's rate, judged here at
// every rate a video can have, as main() judges it once it has read the
// rate: it waits when some rate takes it, and is refused at once when
// none does, so that no call its values alone refuse goes on. It is
// refused in the words of the first rule that refuses it at every rate
// and names no time that waits for the rate, words that hold whatever the
// video's rate, or else in words of musicfit's own that name its times as
// given, the fewest that no rate fits together.
function someRate(options, raw) {
  const known = ratesToTry(options).map((rate) => atRate(options, rate));
  const fit = (names) => known.some((at) => RULES.every((rule) => !rule.times.every((name) => names.includes(name)) || rule.holds(at)));
  if (fit(["length", "hit", "fade"])) return;
  const ruled = RULES.find((rule) => !known.some((at) => rule.holds(at)) && !(rule.says || []).some((name) => options.frames[name] !== undefined));
  if (ruled) throw new Error(ruled.words(known[0]));
  const given = ["length", "hit", "fade"].filter((name) => raw[name] !== undefined);
  const sets = given.reduce((all, name) => [...all, ...all.map((some) => [...some, name])], [[]]).filter((some) => some.length > 0);
  const fewest = sets.sort((a, b) => a.length - b.length).find((names) => !fit(names));
  const times = fewest.map((name) => `--${name} ${String(raw[name]).trim()}`);
  throw new Error(`No frame rate fits ${times.length > 1 ? `${times.slice(0, -1).join(", ")} and ${times[times.length - 1]}` : times[0]} together`);
}

// Times given in frames with --video and no --fps, read at the video's
// frame rate. A rate that does not hold steady gives a frame no one time.
async function atVideoRate(options) {
  const picture = await probe(options.video);
  const names = Object.keys(options.frames).map((name) => `--${name}`);
  if (!picture.constant) throw new Error(`${quoted(picture.name)} has no steady frame rate, so a time in frames does not name one moment of it: give ${names.join(" and ")} in seconds, or give --fps`);
  Object.assign(options, atRate(options, Number(fpsText(picture.fps))));
  delete options.frames;
}

const sec = (t) => `${t.toFixed(2)} s`;

// `given` is whether the user named the out folder. The last line, which
// an assistant follows, then names FIT.md as the one in it, and no word of
// the folder's name: that is the user's, and could read as more to do.
function summary({ dir, cues: c }, given) {
  const lines = [];
  if (c.mode === "analysis") {
    lines.push(`Read ${c.track}: ${sec(c.length)}, ${c.tempo ? `${c.tempo.bpm} BPM, ${c.tempo.meter} beats to a bar, ${c.bars.length} bars` : "no steady beat"}`);
    if (c.source.drop !== null) lines.push(`  Drop    ${sec(c.source.drop)}${c.source.dropBar ? ` (bar ${c.source.dropBar})` : ""}`);
    lines.push(`  Ending  ${c.source.ending === "hit" ? `a last hit at ${sec(c.source.finalHit)}` : c.source.ending}`);
  } else {
    const tempo = c.tempo ? `${c.tempo.bpm} BPM, ${c.tempo.meter}/4` : "no steady beat";
    lines.push(`Fitted ${c.track} (${sec(c.source.duration)}, ${tempo}) to ${sec(c.length)} in ${dir}`);
    if (c.drop) lines.push(`  Hit     ${sec(c.drop.time)}, frame ${c.drop.frame}: ${c.drop.found === "given" ? "the moment given" : c.drop.found === "drop" ? "the drop" : "the biggest change"} at ${sec(c.drop.source)} in the track`);
    const seams = c.seams.map((s) => `${sec(s.time)} (${s.kind}${s.bars !== null ? ` ${s.bars} ${s.bars === 1 ? "bar" : "bars"}` : ""})`);
    lines.push(`  Seams   ${seams.length ? seams.join(", ") : "none"}`);
    let ending = `the track's own ending, last hit at ${sec(c.end.finalHit ? c.end.finalHit.time : c.end.time)}`;
    if (c.end.kind !== "natural") ending = c.end.fade.onBeat ? `a fade ending on the beat at ${sec(c.end.fade.to)}` : `a fade to the end from ${sec(c.end.fade.from)}`;
    lines.push(`  End     ${ending}`);
    if (c.loudness && c.loudness.integrated !== null) lines.push(`  Level   ${c.loudness.integrated} LUFS, true peak ${c.loudness.truePeak} dBTP${c.voice ? `; mix.wav ${c.loudness.mix.integrated} LUFS` : ""}`);
    else if (c.loudness) lines.push("  Level   silent");
    if (c.video) lines.push(`  Video   video.mp4 is ${c.video.source} with ${underVideo(c)}; ${c.video.loudness.integrated} LUFS, true peak ${c.video.loudness.truePeak} dBTP`);
  }
  for (const w of c.warnings) lines.push(`  Note    ${w}`);
  lines.push("", `Read ${given ? "FIT.md in the out folder" : readPath(path.join(dir, "FIT.md"))} for ${c.mode === "analysis" ? "the details" : "where to listen"}.`);
  // Each line on one line, as it names files the user gave (see oneLine).
  return lines.map(oneLine).join("\n");
}

// A file the summary says to read, in a folder the run named itself: by its
// whole path, or from the folder the run was started in after ./ (or ../), so
// no folder's name reads as an option or as words of the sentence.
function readPath(file) {
  const p = path.normalize(file);
  return path.isAbsolute(p) || p === ".." || p.startsWith(`..${path.sep}`) ? p : `.${path.sep}${p}`;
}

// A run stopped with Ctrl-C or a signal stops its ffmpeg and removes what
// it had made, so the out folder is left as it was, says so, and ends by
// that signal. It says so too when its ffmpeg was stopped a moment before
// it, by the same Ctrl-C, and the run has just failed over that, and when
// it is stopped before it began, while it reads the video's frame rate. A
// second signal, like the copy makersmcp's supervisor passes on a moment
// after the one its process group got, changes nothing: the first has by
// then tidied up, without yielding, and ended the process. The signals are
// those that end a process and can be caught: Ctrl-C, Ctrl-\, a hang-up,
// and those a supervisor, a timer or a limit on processor time sends;
// Ctrl-Break on Windows. A signal no process can catch, as kill -9 sends,
// leaves the hidden folder (see out.js).
const SIGNALS = process.platform === "win32" ? ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"] : ["SIGINT", "SIGTERM", "SIGHUP", "SIGQUIT", "SIGUSR2", "SIGALRM", "SIGXCPU"];
// Raised again, these would write the whole process to a core file: the run
// ends with their exit code instead.
const CORE = new Set(["SIGQUIT", "SIGXCPU"]);
let stopping = false;
// The out folder of a run that has not begun yet.
let pending = null;

// Written whole at once, as the process ends next: a pipe that is full,
// as a reader that reads slowly leaves it, answers EAGAIN, and writeAll()
// writes on as the reader takes it, giving up once it has taken nothing for
// 10 s, so a stop is never held without end by a reader that does not read
// (lib/params.js). An error but EAGAIN, as when nobody reads any more, ends
// the writing.
const say = (fd, text) => writeAll(fd, text);

// Whether the command line asks for JSON: --json before a -- that ends the
// options, the words read as readArgv reads them, so a -- that is an
// option's value, as in --out --, ends nothing.
function jsonAsked(argv) {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--") return false;
    if (argv[i] === "--json") return true;
    if (VALUED.has(argv[i]) && argv[i + 1] !== undefined && !/^--[a-z]/.test(argv[i + 1])) i++;
  }
  return false;
}

function stopOnSignals(json) {
  for (const signal of SIGNALS) {
    process.on(signal, () => {
      stopping = true;
      const stopped = stopAll();
      for (const said of stopped.length || !pending ? stopped : [`${pending} is as it was`]) {
        const message = `stopped, so ${said}`;
        if (json) say(1, toJson({ ok: false, error: message }) + "\n");
        say(2, stated(message));
      }
      for (const name of SIGNALS) process.removeAllListeners(name);
      const code = 128 + os.constants.signals[signal];
      if (CORE.has(signal)) process.exit(code);
      try {
        process.kill(process.pid, signal);
      } catch {
        // Windows cannot raise every signal.
        process.exit(code);
      }
      // Only reached where that signal does not end a process.
      setTimeout(() => process.exit(code), 100);
    });
  }
}

// A message as stderr gets it, on one line after the kit's name (see
// oneLine in report.js), as every line musicfit prints goes.
const stated = (message) => `musicfit: ${oneLine(message)}\n`;

// The refusal of a --params-once file named from the folder the run was started
// in, where the system does not give that folder's path, or null. No link on
// the file's way can be told there, so lib/params.js refuses it and asks for
// its whole path, which helps nobody: no run works in such a folder, whatever
// file it takes. That is said here, as it is of a file that was read.
function fromNowhere(file) {
  if (path.isAbsolute(file)) return null;
  try {
    startFolder();
    return null;
  } catch (err) {
    return Object.assign(new Error(`${err.message}, and ${cut(file)} was left as it was`), { exitCode: 1 });
  }
}

async function main() {
  // First, before any write: when a write to stdout or stderr fails, as
  // when whatever reads it went away (EPIPE: a pipe into head or true), a
  // terminal was closed (EIO) or the disk is full (ENOSPC, /dev/full), the
  // run goes on quietly to its end, and ends with its own exit code,
  // instead of failing half way in Node's trace of an unhandled error.
  // Touching both streams also makes a pipe's descriptor not wait, as
  // writeAll() needs to give up on a reader that never reads
  // (lib/params.js).
  let quiet = false;
  for (const stream of [process.stdout, process.stderr]) {
    stream.on("error", () => {
      quiet = true;
    });
  }
  const argv = process.argv.slice(2);
  const { spellingAt, paramsForm, takeParams, removedWords } = require("./lib/params");
  // A run made with one of the parameters' spellings, which a program or an
  // assistant writes: its refusals come as one line, without the usage of
  // the flags after them.
  const params = spellingAt(argv, VALUED) >= 0;
  // Asked for JSON by --json before any --, or by json in the parameters.
  let json = jsonAsked(argv);
  let options;
  let form = null;
  try {
    // The parameters as one JSON object, read and taken before any other
    // work: a --params-once file goes once they are taken, before any file
    // or folder is looked at and before any program starts, and stays where
    // musicfit refuses them (lib/params.js takeParams()). Every check here
    // is of a value's form, or of the folder the run was started in, which
    // comes before a relative path (fit.js fromStart()); the track, the
    // voice, the video and the folder are looked at once the parameters are
    // taken.
    const startable = (taken) => {
      if (taken.help || taken.version) return taken;
      try {
        fromStart(taken.track, taken);
      } catch (err) {
        throw Object.assign(err, { exitCode: 1 });
      }
      return taken;
    };
    form = paramsForm(argv, VALUED);
    if (form) {
      options = await takeParams(form, (object) => {
        json = object.json === true;
        return startable(build(readObject(object)));
      });
    } else {
      const r = readArgv(argv);
      json = r.switches.has("json");
      options = startable(build(r));
    }
  } catch (failed) {
    const err = (failed.told && fromNowhere(form.value)) || failed;
    // Asked for JSON, a caller reading stdout gets it for a wrong argument
    // too, as for any other failure. The usage of the flags follows on
    // stderr after a run made with flags, for the person who typed them.
    // A refusal of a --params-once run says what became of its file.
    if (json) process.stdout.write(toJson({ ok: false, error: err.message }) + "\n");
    const code = err.exitCode === 1 ? 1 : 2;
    process.stderr.write(params || code === 1 ? stated(err.message) : `${stated(err.message)}\n${USAGE}\n`);
    // The process ends once what it wrote has left it: process.exit() would
    // drop a line still waiting on a pipe that is full.
    process.exitCode = code;
    return;
  }
  if (options.help) return void process.stdout.write(`${USAGE}\n`);
  if (options.version) return void process.stdout.write(`${version}\n`);
  // The signals stop the run from here on, once the parameters are taken:
  // takeParams() holds SIGINT, SIGTERM and SIGHUP across the removal of a
  // --params-once file, and sends the first that came again once it is
  // over, which a listener there before would hear twice.
  stopOnSignals(options.json);
  // With --json, no progress lines: stdout's JSON is what a program reads.
  if (options.json) quiet = true;
  // A run that fails ends once what it wrote has left the process, as a
  // refusal does, with any ffmpeg it left going stopped, so nothing holds
  // the process past its end. A --params-once file was removed once its
  // parameters were taken, and the words say so.
  const fail = (message, code) => {
    const said = removedWords(message, form);
    if (options.json) process.stdout.write(toJson({ ok: false, error: said }) + "\n");
    process.stderr.write(`${stated(said)}${code === 2 && !params ? `\n${USAGE}\n` : ""}`);
    stopChildren();
    process.exitCode = code;
  };
  if (options.frames) {
    pending = outDir(options.track, options);
    try {
      files(options.track, options);
      await atVideoRate(options);
    } catch (err) {
      // As for a run that has begun, below.
      if (err.stopped) await new Promise((resolve) => setTimeout(resolve, 1000));
      if (stopping) return;
      return fail(err.message, 1);
    }
    pending = null;
    try {
      check(options);
    } catch (err) {
      return fail(err.message, 2);
    }
  }
  try {
    const log = (line) => {
      if (!quiet) process.stderr.write(`${oneLine(line)}\n`);
    };
    const result = await fit(options.track, { ...options, log });
    process.stdout.write(options.json ? toJson(result.cues, 2) + "\n" : summary(result, Boolean(options.out)) + "\n");
  } catch (err) {
    // When the whole process group is stopped, as with Ctrl-C, ffmpeg can
    // end before this process hears its own signal: an ffmpeg that a
    // signal stopped gives that signal a moment to come. A stopped run has
    // said so and ends by it.
    if (err.stopped) await new Promise((resolve) => setTimeout(resolve, 1000));
    if (stopping) return;
    fail(err.message, 1);
  }
}

// The process ends once main's last words are written, or 10 s after the
// reader last took any of them (lib/params.js endInTime()).
if (require.main === module) main().finally(() => require("./lib/params").endInTime());

module.exports = { parse, readArgv, readObject, build, check, atRate, parseTime, parseFps, summary };
