"use strict";

// What build() decides from a call's values alone, before any work, and
// that it stays pure. makersmcp and MakersMCP-Api judge a call with the
// installed kit's own readObject and build before a hosted job, loaded
// from this script's exports and not as main, so a call musicfit refuses
// for its values alone is never counted and then refused. With --video and
// no --fps a time in frames waits for the video's rate, and every rule
// that needs no rate is checked beside it.

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { spawnSync } = require("node:child_process");
const { fixture, dir, paramsOf } = require("./helpers");
const { REFUSALS, NOT_NUMBERS, NUMBER_FLAGS, BOUNDS } = require("./cases");
const { parse, readArgv, readObject, build } = require("../skills/musicfit/scripts/musicfit");
const { cut } = require("../skills/musicfit/scripts/lib/params");

const CLI = path.resolve(__dirname, "../skills/musicfit/scripts/musicfit.js");
const FFMPEG = process.env.FFMPEG_PATH || "ffmpeg";

const kit = (argv, options = {}) => spawnSync(process.execPath, [CLI, ...argv], { cwd: dir, encoding: "utf8", timeout: 300000, ...options });
const write = (name, value) => {
  const file = path.join(dir, name);
  fs.writeFileSync(file, JSON.stringify(value));
  return file;
};

// The command line a call's object stands for: the track, then each
// option as its flag and its value as text, a switch as its flag alone.
const argvOf = (object) => Object.entries(object).flatMap(([name, value]) => (name === "track" ? [value] : value === true ? [`--${name}`] : [`--${name}`, String(value)]));

// A call whose times in frames wait for the video's rate: a video and no
// --fps.
const WAITS = { track: "/abs/song.mp3", video: "/abs/film.mp4" };

// Holds that build refuses the call in these words through both readers,
// the parameters' object and the flags it stands for.
function refuses(object, words) {
  assert.throws(() => build(readObject(object)), { message: words }, `the parameters ${JSON.stringify(object)}`);
  assert.throws(() => build(readArgv(argvOf(object))), { message: words }, `the flags ${argvOf(object).join(" ")}`);
}

test("a --length under a second, given in seconds beside a --hit in frames that waits for the video's rate, is refused by build, as it is at any rate", () => {
  refuses({ ...WAITS, length: "0.5", hit: "10f" }, "--length takes 1 second to an hour");
  refuses({ ...WAITS, length: 0.5, hit: "10f" }, "--length takes 1 second to an hour");
});

test("a --length past the hour, given in seconds beside a --drop in frames that waits for the video's rate, is refused by build, as it is at any rate", () => {
  refuses({ ...WAITS, length: "3601", drop: "10f" }, "--length takes 1 second to an hour");
  refuses({ ...WAITS, length: "60:01", drop: "10f" }, "--length takes 1 second to an hour");
  refuses({ ...WAITS, length: 3601, drop: "10f" }, "--length takes 1 second to an hour");
});

test("a --hit past the --length, both given in seconds beside a --drop in frames that waits for the video's rate, is refused by build, as it is at any rate", () => {
  refuses({ ...WAITS, length: "30", hit: "31", drop: "10f" }, "--hit has to fall inside --length (0 to 30 s)");
});

test("a --length of no frames with a video and no --fps is refused by build, as it is 0 s at any rate", () => {
  for (const length of ["0f", "0.0f", "000f", " 0F "]) refuses({ ...WAITS, length }, "--length takes 1 second to an hour");
  refuses({ ...WAITS, length: "0f", hit: "10f", drop: "20f" }, "--length takes 1 second to an hour");
});

test("a --hit in seconds that leaves less than half a second of a --length in seconds, beside a time in frames that waits for the video's rate, is refused by build, as it is at any rate", () => {
  refuses({ ...WAITS, length: "30", hit: "29.6", drop: "10f" }, "--hit has to leave at least half a second after it, or the drop is not heard");
  refuses({ ...WAITS, length: "30", hit: "29.6", fade: "30f" }, "--hit has to leave at least half a second after it, or the drop is not heard");
});

test("a --fade in seconds outside 0.1 to 30 s, beside a time in frames that waits for the video's rate, is refused by build, as it is at any rate", () => {
  refuses({ ...WAITS, length: "300f", fade: "31" }, "--fade takes 0.1 to 30 seconds");
  refuses({ ...WAITS, length: "30", hit: "10f", fade: 0.05 }, "--fade takes 0.1 to 30 seconds");
});

test("a --fade of no frames with a video and no --fps is refused by build, as it is 0 s at any rate", () => {
  refuses({ ...WAITS, length: "30", fade: "0f" }, "--fade takes 0.1 to 30 seconds");
  refuses({ ...WAITS, length: "300f", fade: "0.0f" }, "--fade takes 0.1 to 30 seconds");
});

test("a time in frames that is malformed or negative is refused by build in its flag's words at any rate, with a video and no --fps as without, and never waits for the video's rate", () => {
  for (const hit of ["-10f", "10.f", ".5f", "1e3f", "f", "10 f", "10ff", "+10f"]) {
    for (const call of [{ ...WAITS, length: "30", hit }, { track: "/abs/song.mp3", length: "30", hit }]) refuses(call, `--hit takes a time such as 32, 32.5s, 960f or 1:05, not ${hit}`);
  }
});

test("the times a video's own rate decides are taken by build and wait for it, with each rule over them: a --length, a --hit or a --fade of some frames, a part of one frame too, and a --hit in seconds beside a --length in frames; a time of no frames, which build checks as 0 s, waits as well, as every time in frames does", () => {
  for (const [more, frames] of [
    [{ length: "1000f", hit: "10" }, { length: "1000f" }],
    [{ length: "72000f", hit: "3600" }, { length: "72000f" }],
    [{ length: "1000f", hit: "999f" }, { length: "1000f", hit: "999f" }],
    [{ length: "30", hit: "29f", fade: "900f" }, { hit: "29f", fade: "900f" }],
    [{ length: "0.5f", fade: "0.05f" }, { length: "0.5f", fade: "0.05f" }],
    [{ length: "30", hit: "0f", drop: "0f" }, { hit: "0f", drop: "0f" }],
  ]) {
    const options = build(readObject({ ...WAITS, ...more }));
    assert.deepEqual(options.frames, frames, JSON.stringify(more));
    for (const name of Object.keys(frames)) assert.equal(options[name], undefined, `${name} ${JSON.stringify(more)}`);
    assert.deepEqual(parse(argvOf({ ...WAITS, ...more })), options, JSON.stringify(more));
  }
});

// A test picture of 12 s at `fps`, with no sound of its own.
function picture(name, fps) {
  const file = path.join(dir, name);
  const run = spawnSync(FFMPEG, ["-hide_banner", "-nostdin", "-v", "error", "-y", "-f", "lavfi", "-i", `testsrc2=s=160x96:r=${fps}:d=12`, "-c:v", "mpeg4", "-q:v", "6", file], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  return file;
}

test("a time in frames judged against the video's own rate is taken by build and judged once the video is read: --hit 290f beside --length 12 is refused under a picture of 25 fps, where it falls 0.4 s before the end, and taken under one of 30 fps, where it falls at 9.67 s", () => {
  const { file } = fixture("house");
  const at25 = picture("rate-25.mp4", 25);
  const at30 = picture("rate-30.mp4", 30);
  const call = (video, out) => ({ track: file, length: "12", hit: "290f", video, out: path.join(dir, out) });
  for (const video of [at25, at30]) {
    const options = build(readObject(call(video, "taken")));
    assert.deepEqual([options.frames, options.hit, options.length], [{ hit: "290f" }, undefined, 12]);
    assert.deepEqual(parse(argvOf(call(video, "taken"))), options);
  }
  // Under 25 fps the run reads the video, then refuses the hit with exit
  // 2, so a --params-once file is gone by then and the refusal says so.
  const said = "--hit has to leave at least half a second after it, or the drop is not heard";
  const job = write("rate-25.json", call(at25, "rate-25"));
  const once = kit(["--params-once", job]);
  assert.equal(once.status, 2, once.stderr);
  assert.equal(once.stderr, `musicfit: ${said}, and ${cut(job)} was removed\n`);
  assert.ok(!fs.existsSync(job));
  const flags = kit(argvOf(call(at25, "rate-25-flags")));
  assert.equal(flags.status, 2, flags.stderr);
  assert.ok(flags.stderr.startsWith(`musicfit: ${said}\n\nUsage: musicfit <track>`), flags.stderr.slice(0, 300));
  // The video is read before the hit is judged: one that is not there is
  // refused as that.
  const missing = path.join(dir, "rate-none.mp4");
  const unread = kit(["--params", "-"], { input: JSON.stringify(call(missing, "rate-none")) });
  assert.equal(unread.status, 1, unread.stderr);
  assert.equal(unread.stderr, `musicfit: Cannot read ${cut(missing)}: no such file\n`);
  // Under 30 fps the same call is a fit whose hit lands on frame 290.
  const taken = kit(["--params", "-"], { input: JSON.stringify({ ...call(at30, "rate-30"), json: true }) });
  assert.equal(taken.status, 0, taken.stderr);
  const cues = JSON.parse(taken.stdout);
  assert.deepEqual([cues.fps, cues.frames, cues.drop.frame, cues.video.fps], [30, 360, 290, 30]);
});

test("a time the call alone decides is refused before any work beside a time in frames that waits for the video's rate: before the track or the video is looked at, in the words and with the exit code it had once the rate was read, and with a --params-once file left as it was", () => {
  const call = { track: path.join(dir, "order-none.wav"), length: "0.5", hit: "10f", video: path.join(dir, "order-none.mp4") };
  const said = "--length takes 1 second to an hour";
  const flags = kit(argvOf(call));
  assert.equal(flags.status, 2, flags.stderr);
  assert.ok(flags.stderr.startsWith(`musicfit: ${said}\n\nUsage: musicfit <track>`), flags.stderr.slice(0, 300));
  const stdin = kit(["--params", "-"], { input: JSON.stringify({ ...call, json: true }) });
  assert.equal(stdin.status, 2, stdin.stderr);
  assert.equal(stdin.stderr, `musicfit: ${said}\n`);
  assert.equal(stdin.stdout, `${JSON.stringify({ ok: false, error: said })}\n`);
  const job = write("order-once.json", call);
  const once = kit(["--params-once", job]);
  assert.equal(once.status, 2, once.stderr);
  assert.equal(once.stderr, `musicfit: ${said}, and ${cut(job)} was left as it was\n`);
  assert.ok(fs.existsSync(job));
});

test("build stays pure: musicfit.js loaded in a process of its own, not as main, adds no listener, handle, exit code or global and reads no environment, and its build over a corpus of calls, through both readers, makes no call of fs, the network, child_process or worker_threads, which throw, and ends each call as it does here", () => {
  const corpus = [];
  const object = (more) => corpus.push({ object: { track: "/abs/song.mp3", ...more } });
  const argv = (args) => corpus.push({ argv: args });
  // Every option alone, the cases of the bounds and the refusals, each as
  // the flags and as the parameters.
  for (const more of [{ length: "30" }, { analyze: true }, { length: 30, json: true }, { length: "960f", fps: 30 }, { length: "29.333", fps: "30000/1001" }, { length: "30", voice: "/abs/vo.wav", duck: -12 }, { length: "12", video: "/abs/film.mp4", "video-sound": "keep" }, { length: "30", lufs: -16, end: "Fade", fade: 2, bpm: 124, meter: "3/4", out: "/abs/out" }]) {
    object(more);
    argv(argvOf({ track: "/abs/song.mp3", ...more }));
  }
  for (const [args] of REFUSALS) {
    argv(args);
    corpus.push({ object: paramsOf(args) });
  }
  for (const [flag, value] of BOUNDS) argv(["song.mp3", "--length", "30", flag, value]);
  for (const [flag] of NUMBER_FLAGS) for (const value of NOT_NUMBERS) argv(["song.mp3", "--length", "30", flag, value]);
  // The times beside a time in frames that waits for the video's rate,
  // refused and taken, and the parameters' own refusals.
  for (const more of [{ length: "0.5", hit: "10f" }, { length: "3601", drop: "10f" }, { length: "30", hit: "31", drop: "10f" }, { length: "0f" }, { length: "30", hit: "29.6", drop: "10f" }, { length: "300f", fade: "31" }, { length: "30", fade: "0f" }, { length: "30", hit: "-10f" }, { length: "1000f", hit: "10" }, { length: "72000f", hit: "3600" }, { length: "1000f", hit: "999f" }, { length: "30", hit: "0f", drop: "0f" }]) {
    object({ video: "/abs/film.mp4", ...more });
    argv(argvOf({ track: "/abs/song.mp3", video: "/abs/film.mp4", ...more }));
  }
  for (const more of [{ help: true }, { wat: 1 }, { length: "30", out: "a\0b" }, { length: [30] }, { length: "30", video: "v".repeat(4097) }, { length: "9".repeat(101) }]) object(more);
  for (const args of [["--help"], ["-v"], ["--", "-1.wav", "--length", "30"], ["song.mp3", "--length=30", "--json"]]) argv(args);
  const file = write("pure-corpus.json", corpus);
  const run = spawnSync(process.execPath, [path.join(__dirname, "fixtures", "pure.js"), CLI, file], { encoding: "utf8", timeout: 60000 });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stderr, "");
  const report = JSON.parse(run.stdout);
  assert.deepEqual(report.exports.filter((name) => ["readArgv", "readObject", "build"].includes(name)).sort(), ["build", "readArgv", "readObject"]);
  for (const phase of ["load", "build"]) {
    assert.deepEqual(report[phase].calls, [], phase);
    assert.deepEqual(report[phase].env, [], phase);
    assert.deepEqual(report[phase].changed, {}, phase);
  }
  // Each call ends there as here, where nothing is stubbed.
  const here = corpus.map(({ object, argv }) => {
    try {
      return { taken: JSON.stringify(build(object !== undefined ? readObject(object) : readArgv(argv))) };
    } catch (err) {
      return { refused: err.message };
    }
  });
  assert.deepEqual(report.build.outcomes, here);
  const refused = here.filter((outcome) => outcome.refused !== undefined).length;
  assert.ok(refused > 40 && here.length - refused > 40, `${refused} refused of ${here.length}`);
});
