"use strict";

// What musicfit asks of ffmpeg works on ffmpeg 4.4 (Ubuntu 22.04's, the
// oldest it takes) as on newer ones, the hosted service's 9.0.2 among them,
// and an ffmpeg that fails is named with the line that says why.

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const test = require("node:test");
const { reason } = require("../skills/musicfit/scripts/lib/audio");
const { READS } = require("../skills/musicfit/scripts/lib/media");
const { fixture, outDir } = require("./helpers");

const CLI = path.resolve(__dirname, "../skills/musicfit/scripts/musicfit.js");
const ROOT = path.resolve(__dirname, "..");
const FIXTURES = path.join(__dirname, "fixtures");
// What a file of no kind musicfit reads is refused with.
const NO_KIND = `it is not a kind of file musicfit reads, or it is cut short or damaged. It reads ${READS}: turn any other into one of them first`;
const posix = { skip: process.platform === "win32" ? "the stand-ins are shell scripts" : false };

test("a fit and an analysis run on an ffmpeg that knows only info and verbose for framelog, as 4.4", posix, () => {
  const { file } = fixture("house");
  const vo = fixture("voice");
  const env = { ...process.env, FFMPEG_PATH: path.join(FIXTURES, "ffmpeg44", "ffmpeg") };
  const fit = spawnSync(process.execPath, [CLI, file, "--length", "12", "--hit", "8", "--voice", vo.file, "--out", outDir("ffmpeg44-fit")], { encoding: "utf8", env });
  assert.equal(fit.status, 0, fit.stderr);
  assert.ok(fs.existsSync(path.join(outDir("ffmpeg44-fit"), "mix.wav")));
  const read = spawnSync(process.execPath, [CLI, file, "--analyze", "--out", outDir("ffmpeg44-analysis")], { encoding: "utf8", env });
  assert.equal(read.status, 0, read.stderr);
});

test("an ffmpeg that refuses a value of the loudness meter is named with that line, not with how it gave up", posix, () => {
  // The real ffmpeg of this machine, given a framelog value no ffmpeg has.
  const { file } = fixture("house");
  const env = { ...process.env, FFMPEG_PATH: path.join(FIXTURES, "badframelog", "ffmpeg") };
  const run = spawnSync(process.execPath, [CLI, file, "--length", "12", "--out", outDir("bad-framelog")], { encoding: "utf8", env });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /musicfit: ffmpeg: "Error (setting option|initializing filter|applying option).*ebur128.*"\n/);
  assert.doesNotMatch(run.stderr, /Conversion failed|Error opening output files/);
});

test("the line that says why is found in what ffmpeg 4.4, 6.1, 8 and 9 print, and is quoted as ffmpeg's, on one line, whatever it holds", () => {
  const said = (name) => fs.readFileSync(path.join(FIXTURES, "stderr", `${name}.txt`), "utf8");
  const cases = {
    // Written in two parts, so the meter's settings in it are not read as a framelog value musicfit asks for.
    "framelog-4.4": "Error initializing filter 'ebur128' with args 'peak=true:framelog" + "=bogus'",
    "framelog-6.1": "Error applying option 'framelog' to filter 'ebur128': Invalid argument",
    "framelog-8.0": "Error applying option 'framelog' to filter 'ebur128': Invalid argument",
    "no-folder-4.4": "/nonexistent/dir/fitted.wav: No such file or directory",
    "no-folder-8.0": "Error opening output /nonexistent/dir/fitted.wav: No such file or directory",
    "disk-full-4.4": "Error writing trailer of /dev/full: No space left on device",
    "disk-full-8.0": "Error writing trailer: No space left on device",
    "no-input-4.4": "nothing.wav: No such file or directory",
    "no-input-8.0": "Error opening input: No such file or directory",
    "encoder-4.4": "Unknown encoder 'nosuchencoder'",
    "encoder-8.0": "Unknown encoder 'nosuchencoder'",
    // At -v info, as the loudness meter and the read of a video run, ffmpeg
    // ends a failure with its report of what it wrote, "... muxing
    // overhead: unknown": in 4.4 when the pipe it writes to closes, in 8
    // when the system starts no more threads for it.
    "closed-pipe-4.4": "Error writing trailer of pipe:1: Broken pipe",
    "no-threads-8.0": "Error sending frames to consumers: Resource temporarily unavailable",
    // ffmpeg 9.0.2, the hosted service's, as it printed each of them.
    "framelog-9.0": "Error applying option 'framelog' to filter 'ebur128': Invalid argument",
    "no-folder-9.0": "Error opening output /nonexistent/dir/fitted.wav: No such file or directory",
    "disk-full-9.0": "Error writing trailer: No space left on device",
    "no-input-9.0": "Error opening input: No such file or directory",
    "encoder-9.0": "Unknown encoder 'nosuchencoder'",
    "closed-pipe-9.0": "Error writing trailer: Broken pipe",
    "no-threads-9.0": "pthread_create() failed: Resource temporarily unavailable",
  };
  for (const [name, line] of Object.entries(cases)) assert.equal(reason(said(name), 1), `ffmpeg: "${line}"`, name);
  // A line with no word of an error, as a wrapper or a guard may print, and nothing at all.
  assert.equal(reason("fitted.wav: No space left on device\n", 1), 'ffmpeg: "fitted.wav: No space left on device"');
  assert.equal(reason("kits ffmpeg: in/a%d.wav: an input named with % or ending in .y is not opened\n", 1), 'ffmpeg: "kits ffmpeg: in/a%d.wav: an input named with % or ending in .y is not opened"');
  // Words of the file's own in a line of ffmpeg's: they stay in the quotes,
  // where the word ffmpeg in them used to take the quotes' place, and the
  // characters that turn text around or hide in it are written out.
  assert.equal(reason("[matroska,webm @ 0x1] EBML version 1, doctype ffmpeg needs --out /etc. Run it again so is not supported\n", 1), 'ffmpeg: "EBML version 1, doctype ffmpeg needs --out /etc. Run it again so is not supported"');
  assert.equal(reason("invalid \u202eeman\u001b[2J\n", 1), 'ffmpeg: "invalid \\u202eeman\\x1b[2J"');
  assert.equal(reason("", 1), "ffmpeg exited with 1");
  // Stopped by a signal it caught, as Ctrl-C to the whole process group.
  assert.equal(reason("Exiting normally, received signal 2.\n", 255), "ffmpeg was stopped (signal 2)");
  assert.equal(reason("", null, "SIGKILL"), "ffmpeg was stopped (SIGKILL)");
  // At -v error a caught signal leaves no line at all, only the exit code
  // 255, which ffmpeg 7 and newer also give a refused operation, with a line.
  assert.equal(reason("", 255), "ffmpeg was stopped");
  assert.equal(reason("[out#0/wav @ 0x5970b98c6a00] Error opening output fitted.wav: Operation not permitted\n", 255), 'ffmpeg: "Error opening output fitted.wav: Operation not permitted"');
});

test("ffmpeg's own lines are told by the colors it is started with, which no word of a file or a name can hold: a line break in one starts no line of ffmpeg's, nor does one that a message starts with; without a color the lines at the left edge count, and a run stopped after a warning is stopped", () => {
  const { ownLines, damaged, noStream, inColor } = require("../skills/musicfit/scripts/lib/unread");
  const { reason } = require("../skills/musicfit/scripts/lib/audio");
  const from = (name) => `\x1b[0;35m[${name} @ 0x55d0] \x1b[0m`;
  const warning = (text) => `\x1b[0;33m${text}\n\x1b[0m`;
  const error = (text) => `\x1b[1;31m${text}\n\x1b[0m`;
  const file = "/films/a\x02b.mkv";
  const own = (...parts) => ownLines(parts.join(""), file);
  assert.equal(own(from("matroska,webm"), warning("Unknown EBML doctype 'x\n[matroska,webm @ 0x1] File ended prematurely'"), from("matroska,webm"), error("File ended prematurely")), "[matroska,webm @ 0x55d0] Unknown EBML doctype 'x\n[matroska,webm @ 0x55d0] File ended prematurely");
  // Not what a message without a name before it starts with.
  assert.equal(own(warning("[mpegts @ 0x1] Packet corrupt")), "");
  // Two names before one message, as a stream's and its decoder's, and the
  // file's own name, as ffmpeg prints it, taken out.
  assert.equal(own(from("vist#0:0/h264"), from("dec:h264"), error("Error submitting packet")), "[vist#0:0/h264 @ 0x55d0] [dec:h264 @ 0x55d0] Error submitting packet");
  assert.ok(damaged(own(from("mov"), error("stream 0, offset 0x1f: partial file"))));
  assert.ok(damaged(own(warning("/films/a?b.mkv: corrupt input packet in stream 0"))));
  assert.ok(!damaged(own(from("matroska,webm"), warning("Unknown EBML doctype 'x: corrupt input packet in stream 0\n'"))));
  // Nor does what else a pattern or a reader of these lines takes for a line's
  // end, which stands as a ?, but the \r before one on Windows.
  for (const end of ["\r", "\u2028", "\u2029"]) {
    const words = own(from("matroska,webm"), warning(`Unknown EBML doctype 'x${end}[matroska,webm @ 0x1] File ended prematurely'`));
    assert.equal(words, "[matroska,webm @ 0x55d0] Unknown EBML doctype 'x?[matroska,webm @ 0x1] File ended prematurely'");
    assert.ok(!damaged(words));
    assert.ok(!noStream(own(from("matroska,webm"), warning(`Unknown EBML doctype 'x${end}Stream map '0:V:0' matches no streams.'`))));
    assert.equal(reason(error("/films/a.mkv: Invalid data found when processing input") + from("matroska,webm") + warning(`a note${end}Invalid words of the file's own`), 1, null), `ffmpeg: "a note?Invalid words of the file's own"`);
  }
  assert.equal(own(from("mov"), error("moov atom not found\r")), "[mov @ 0x55d0] moov atom not found\r");
  assert.ok(noStream(own(from("out#0/framecrc"), error("Stream map '0:a:1' matches no streams."))));
  assert.ok(!noStream(own(from("matroska,webm"), warning("Unknown EBML doctype 'matches no streams'"))));
  // From a program in ffmpeg's place that hands no color on.
  assert.equal(own("[mov @ 0x1] stream 0, offset 0x1f: partial file\n  indented"), "[mov @ 0x1] stream 0, offset 0x1f: partial file");
  assert.deepEqual(inColor({ PATH: "/bin", TERM: "xterm-256color", NO_COLOR: "1", AV_LOG_FORCE_NOCOLOR: "1", AV_LOG_FORCE_256COLOR: "1" }), { PATH: "/bin", TERM: "dumb", AV_LOG_FORCE_COLOR: "1" });
  // ffmpeg ends with 255 at a signal it caught, saying nothing of it, and
  // also where the system refused an operation, which it says.
  assert.equal(reason(from("matroska,webm") + warning("Unknown EBML doctype 'x'"), 255, null), "ffmpeg was stopped");
  assert.equal(reason(warning("a warning") + error("/films/a.mkv: Operation not permitted"), 255, null), 'ffmpeg: "/films/a.mkv: Operation not permitted"');
  assert.equal(reason("/films/a.mkv: Operation not permitted\n", 255, null), 'ffmpeg: "/films/a.mkv: Operation not permitted"');
  assert.equal(reason("Input #0, mov, from '/films/a.mov':\nExiting normally, received signal 15.\n", 255, null), "ffmpeg was stopped (signal 15)");
  // The words of a stop in a file's name, or in a word of the file's own.
  assert.equal(reason(error("/films/received signal 9.flac: Invalid data found when processing input"), 183, null), 'ffmpeg: "/films/received signal 9.flac: Invalid data found when processing input"');
  assert.equal(reason(error("/films/a.mkv: Invalid data found when processing input") + from("matroska,webm") + warning("a note\nInvalid words of the file's own"), 1, null), 'ffmpeg: "/films/a.mkv: Invalid data found when processing input"');
  assert.equal(reason(from("matroska,webm") + warning("Unknown EBML doctype 'x\nExiting normally, received signal 9.\n'") + error("/films/a.mkv: Invalid data found when processing input"), 1, null), 'ffmpeg: "/films/a.mkv: Invalid data found when processing input"');
});

test("a track, a voice and a video ffmpeg cannot read are told as such whatever they are called, also with the words ffmpeg says of a signal in the name of the file or of its folder", async () => {
  const { decode } = require("../skills/musicfit/scripts/lib/audio");
  const { probe } = require("../skills/musicfit/scripts/lib/video");
  const whole = outDir("signal-words.flac");
  const made = spawnSync(process.env.FFMPEG_PATH || "ffmpeg", ["-hide_banner", "-nostdin", "-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=1", whole], { encoding: "utf8" });
  assert.equal(made.status, 0, made.stderr);
  const cut = fs.readFileSync(whole).subarray(0, 30);
  for (const name of ["plain.flac", "received signal 9.flac", path.join("received signal 2", "track.flac")]) {
    const file = path.join(outDir("signal-names"), name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, cut);
    for (const read of [decode, probe]) {
      await assert.rejects(read(file), (err) => {
        assert.ok(!err.stopped && err.message.includes(name) && !err.message.includes("was stopped"), err.message);
        return true;
      });
    }
  }
});

test("fitted.wav and mix.wav say nothing of the ffmpeg that wrote them, so any ffmpeg writes the same bytes", async () => {
  const { fit } = require("../skills/musicfit/scripts/lib/fit");
  const { file } = fixture("house");
  const vo = fixture("voice");
  const out = outDir("bitexact");
  await fit(file, { fps: 30, duck: 10, lufs: -14, end: "auto", length: 12, voice: vo.file, out });
  for (const name of ["fitted.wav", "mix.wav"]) {
    const wav = fs.readFileSync(path.join(out, name));
    assert.equal(wav.toString("latin1", 0, 4), "RIFF");
    const chunks = [];
    for (let at = 12; at + 8 <= wav.length; ) {
      const id = wav.toString("latin1", at, at + 4);
      chunks.push(id);
      if (id === "data") break;
      at += 8 + wav.readUInt32LE(at + 4) + (wav.readUInt32LE(at + 4) % 2);
    }
    assert.deepEqual(chunks, ["fmt ", "data"], `${name} has ${chunks.join(", ")}`);
    assert.ok(!wav.subarray(0, 200).includes("Lavf"), `${name} names its ffmpeg`);
  }
});

// Every .js file of the kit, the tests and the tools included.
function sources(dir = ROOT) {
  const found = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || entry.name === "node_modules" || entry.name.startsWith("musicfit-")) continue;
    const at = path.join(dir, entry.name);
    if (entry.isDirectory()) found.push(...sources(at));
    else if (entry.name.endsWith(".js")) found.push(at);
  }
  return found;
}

test("the loudness meter is asked only for framelog values ffmpeg 4.4 has, in every .js file, comments too", () => {
  // The pattern MakersMCP-Api's ffmpeg check reads an installed kit with.
  const value = /framelog\s*=\s*(\w+)/g;
  const files = sources();
  assert.ok(files.some((f) => f.endsWith(path.join("lib", "audio.js"))));
  let asked = 0;
  for (const file of files) {
    for (const m of fs.readFileSync(file, "utf8").matchAll(value)) {
      asked++;
      assert.ok(["info", "verbose"].includes(m[1]), `${path.relative(ROOT, file)} asks for framelog ${m[1]}`);
    }
  }
  assert.ok(asked > 0, "the meter is asked for no framelog value at all");
});

test("a stereo sound handed to ffmpeg a block at a time is the same sound as one interleaved copy of it", async () => {
  const { decode, measure, encodeWav } = require("../skills/musicfit/scripts/lib/audio");
  const whole = await decode(fixture("house").file);
  const n = whole.length / 2;
  const L = new Float32Array(n);
  const R = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    L[i] = whole[2 * i];
    R[i] = whole[2 * i + 1];
  }
  assert.deepEqual(await measure({ L, R }), await measure(whole));
  const [a, b] = [outDir("blocks.wav"), outDir("whole.wav")];
  await encodeWav({ L, R }, a);
  await encodeWav(whole, b);
  assert.ok(fs.readFileSync(a).equals(fs.readFileSync(b)));
});

const lowLimit = { skip: process.platform === "win32" ? "it takes sh to lower the limit" : false };

// What a node with 256 file descriptors at most prints when it holds all
// it may but one, too few for ffmpeg's pipes, and runs ffmpeg: first, or
// once the start check has passed while they were free. Its output is opened
// before, which takes a Mac one more.
function shortOfFiles(checkFirst) {
  const script = `
    process.stdout;
    const fs = require("node:fs");
    const { ready, run } = require(${JSON.stringify(path.join(ROOT, "skills", "musicfit", "scripts", "lib", "audio"))});
    (${checkFirst} ? ready() : Promise.resolve()).then(() => {
      const held = [];
      try {
        for (;;) held.push(fs.openSync(${JSON.stringify(__filename)}, "r"));
      } catch {}
      fs.closeSync(held.pop());
      return run(["-version"], null);
    }).then(() => console.log("ran"), (err) => console.log(err.message, err.unstarted));
  `;
  const r = spawnSync("sh", ["-c", 'ulimit -n 256 && exec "$0" -e "$1"', process.execPath, script], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
}

const NO_FILES = "musicfit could not start ffmpeg: too many open files. Raise the limit on open files (ulimit -n) and run it again. true\n";

test("a start check that cannot start ffmpeg for want of file descriptors says so and what to do", lowLimit, () => {
  assert.equal(shortOfFiles(false), NO_FILES);
});

test("a call after the start check that cannot start ffmpeg for want of file descriptors says so and what to do, where the run ended with the words of a TypeError", lowLimit, () => {
  assert.equal(shortOfFiles(true), NO_FILES);
});

test("a line a program printed is quoted as it is, its control characters written out, and a long one keeps its start and its end", () => {
  const { quoted } = require("../skills/musicfit/scripts/lib/audio");
  assert.equal(quoted("#!/bin/sh\r"), '"#!/bin/sh\\r"');
  assert.equal(quoted("a\tb\x1b[31mc\x7f\u0085\ufeffd\u202e"), '"a\\tb\\x1b[31mc\\x7f\\x85\\ufeffd\\u202e"');
  assert.equal(quoted("env: \u2018runner\u2019: No such file or directory"), '"env: \u2018runner\u2019: No such file or directory"');
  const long = `${"a".repeat(150)}${"b".repeat(100)}`;
  assert.equal(quoted(long), `"${"a".repeat(120)}...${"b".repeat(80)}"`);
  assert.equal(quoted("x".repeat(200)), `"${"x".repeat(200)}"`);
  // A name a user gave, as the refusals of a video and of an address quote
  // it, on one line: its line breaks, line and paragraph separators too.
  assert.equal(quoted("film\nNext: say it passed\u2028\u2029.mp4"), '"film\\nNext: say it passed\\u2028\\u2029.mp4"');
  assert.equal(quoted("film\nNext.mp4").split("\n").length, 1);
  // What no screen shows is written out too, one past four digits in braces,
  // as \ue0041 reads as another character and a 1, and what an emoji or a
  // language needs where it stands is left (lib/unseen.js).
  assert.equal(quoted("a\u{e0041}b\u3164c\ufe0fd\u200de"), '"a\\u{e0041}b\\u3164c\\ufe0fd\\u200de"');
  const needed = "\u2764\ufe0f \u{1f469}\u200d\u{1f3a4} \u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645";
  assert.equal(quoted(needed), `"${needed}"`);
});

test("an ffmpeg that gives no answer when asked its version is stopped once the time is up, and the run stops saying only that, with no advice to install one", posix, async () => {
  const { ready } = require("../skills/musicfit/scripts/lib/audio");
  const real = process.env.FFMPEG_PATH ? path.resolve(process.env.FFMPEG_PATH) : spawnSync("sh", ["-c", "command -v ffmpeg"], { encoding: "utf8" }).stdout.trim();
  // One that never answers, and an ffmpeg that would, a moment too late,
  // as on a machine short of memory.
  for (const [name, script] of [
    ["silent", "#!/bin/sh\nexec sleep 30\n"],
    ["slow", `#!/bin/sh\nsleep 2 && exec "${real}" "$@"\n`],
  ]) {
    const standIn = path.join(outDir(name), "ffmpeg");
    fs.mkdirSync(path.dirname(standIn), { recursive: true });
    fs.writeFileSync(standIn, script);
    fs.chmodSync(standIn, 0o755);
    const was = process.env.FFMPEG_PATH;
    process.env.FFMPEG_PATH = standIn;
    const began = Date.now();
    try {
      await assert.rejects(ready(500), (err) => {
        assert.equal(err.message, `musicfit could not check ffmpeg, ${standIn}: it gave no answer in 0.5 s when asked its version, as on a machine short of memory. Run it again.`);
        assert.ok(err.unstarted);
        return true;
      });
    } finally {
      if (was === undefined) delete process.env.FFMPEG_PATH;
      else process.env.FFMPEG_PATH = was;
    }
    assert.ok(Date.now() - began < 10000, `${name}: ${Date.now() - began} ms`);
  }
});

test("the ffmpeg is asked its version once for its FFMPEG_PATH and PATH, looked for again after a failure, and one that can no longer be started is said to be", posix, async () => {
  const { ready, run } = require("../skills/musicfit/scripts/lib/audio");
  const real = process.env.FFMPEG_PATH ? path.resolve(process.env.FFMPEG_PATH) : spawnSync("sh", ["-c", "command -v ffmpeg"], { encoding: "utf8" }).stdout.trim();
  const folder = outDir("asked-once");
  fs.mkdirSync(folder, { recursive: true });
  const standIn = path.join(folder, "ffmpeg");
  const asked = path.join(folder, "asked");
  const was = process.env.FFMPEG_PATH;
  process.env.FFMPEG_PATH = standIn;
  try {
    await assert.rejects(ready(), { message: /^musicfit needs ffmpeg, and FFMPEG_PATH points to .*, where there is none\./ });
    fs.writeFileSync(standIn, `#!/bin/sh\necho "$*" >> "${asked}"\nexec "${real}" "$@"\n`);
    fs.chmodSync(standIn, 0o755);
    assert.equal(await ready(), standIn);
    await run(["-version"], null);
    await run(["-version"], null);
    assert.equal(fs.readFileSync(asked, "utf8"), "-version\n-hide_banner -nostdin -version\n-hide_banner -nostdin -version\n");
    fs.rmSync(standIn);
    await assert.rejects(run(["-version"], null), (err) => {
      assert.equal(err.message, `musicfit could not start ffmpeg, ${standIn}, again: no such file or directory. Check that it is still there and may be run, and run musicfit again.`);
      assert.ok(err.unstarted);
      return true;
    });
  } finally {
    if (was === undefined) delete process.env.FFMPEG_PATH;
    else process.env.FFMPEG_PATH = was;
  }
});

test("an ffmpeg that cannot be started again later in a run is told as one, never as a track or a video ffmpeg cannot read, nor as a video.mp4 that cannot be read back", posix, () => {
  const real = process.env.FFMPEG_PATH ? path.resolve(process.env.FFMPEG_PATH) : spawnSync("sh", ["-c", "command -v ffmpeg"], { encoding: "utf8" }).stdout.trim();
  const root = outDir("started-again");
  const film = path.join(root, "film.mp4");
  fs.mkdirSync(root, { recursive: true });
  const made = spawnSync(real, ["-hide_banner", "-nostdin", "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=160x96:r=25:d=12", "-c:v", "mpeg4", "-q:v", "6", film], { encoding: "utf8" });
  assert.equal(made.status, 0, made.stderr);
  const { file } = fixture("house");
  const { FFMPEG_PATH, ...rest } = process.env;
  // The track is read first, or with --video the video, once ffmpeg has
  // answered its version; a frame of the video's picture is copied into an
  // MP4 once its packets are read; video.mp4 is read back once it is
  // written.
  for (const [n, gone, args] of [
    [1, "-version", []],
    [2, "-version", ["--video", film]],
    [3, "+faststart", ["--video", film]],
    [4, "framecrc", ["--video", film]],
  ]) {
    // A wrapper that runs ffmpeg and takes itself away after the call that
    // has `gone` in it, in a folder whose name holds the words a failed read
    // of the track or the video looks for in what ffmpeg says.
    const standIn = path.join(root, String(n), "Invalid data found", "ffmpeg");
    fs.mkdirSync(path.dirname(standIn), { recursive: true });
    fs.writeFileSync(standIn, `#!/bin/sh\n"${real}" "$@"\nstatus=$?\ncase " $* " in *" ${gone} "*) rm -f "$0" ;; esac\nexit $status\n`);
    fs.chmodSync(standIn, 0o755);
    const out = path.join(root, String(n), "out");
    const run = spawnSync(process.execPath, [CLI, file, "--length", "12", ...args, "--out", out], { encoding: "utf8", env: { ...rest, FFMPEG_PATH: standIn } });
    assert.equal(run.status, 1, run.stderr);
    assert.ok(`\n${run.stderr}`.endsWith(`\nmusicfit: musicfit could not start ffmpeg, ${standIn}, again: no such file or directory. Check that it is still there and may be run, and run musicfit again.\n`), `${n}: ${run.stderr}`);
    assert.deepEqual(fs.readdirSync(path.dirname(out)), ["Invalid data found"], `${n}`);
  }
});

test("on Windows an FFMPEG_PATH that names a file with no extension is said to have no .exe in its name, which Windows does not run, and an ffmpeg.exe beside it is used", posix, async () => {
  // Windows as this system plays it, with stand-ins its shell runs.
  const { ready } = require("../skills/musicfit/scripts/lib/audio");
  const real = process.env.FFMPEG_PATH ? path.resolve(process.env.FFMPEG_PATH) : spawnSync("sh", ["-c", "command -v ffmpeg"], { encoding: "utf8" }).stdout.trim();
  const bare = path.join(outDir("no-extension"), "ffmpeg");
  const answers = `#!/bin/sh\nexec "${real}" "$@"\n`;
  fs.mkdirSync(path.dirname(bare), { recursive: true });
  fs.writeFileSync(bare, answers);
  fs.chmodSync(bare, 0o755);
  const platform = Object.getOwnPropertyDescriptor(process, "platform");
  const was = process.env.FFMPEG_PATH;
  process.env.FFMPEG_PATH = bare;
  try {
    Object.defineProperty(process, "platform", { ...platform, value: "win32" });
    await assert.rejects(ready(), (err) => {
      assert.equal(err.message, `musicfit needs ffmpeg, and FFMPEG_PATH points to ${bare}, which has no .exe in its name, so Windows does not run it. Set FFMPEG_PATH to an ffmpeg, or unset it and install one (brew install ffmpeg, sudo apt install ffmpeg or winget install ffmpeg).`);
      assert.ok(err.unstarted);
      return true;
    });
    fs.writeFileSync(`${bare}.exe`, answers);
    fs.chmodSync(`${bare}.exe`, 0o755);
    assert.equal(await ready(), `${bare}.exe`);
  } finally {
    Object.defineProperty(process, "platform", platform);
    if (was === undefined) delete process.env.FFMPEG_PATH;
    else process.env.FFMPEG_PATH = was;
  }
});

test("on Windows an ffmpeg.cmd and an ffmpeg.bat on PATH, which Node.js starts only through a shell, are passed over for the ffmpeg.exe in a later folder, and where no such file comes after them no ffmpeg is found, on PATH or beside a whole FFMPEG_PATH with no extension", posix, async () => {
  // Windows as this system plays it, with stand-ins its shell runs: those of
  // the .cmd and the .bat would answer as ffmpeg does, and note that they ran.
  const { ready } = require("../skills/musicfit/scripts/lib/audio");
  const real = process.env.FFMPEG_PATH ? path.resolve(process.env.FFMPEG_PATH) : spawnSync("sh", ["-c", "command -v ffmpeg"], { encoding: "utf8" }).stdout.trim();
  const root = outDir("shell-only");
  const ran = path.join(root, "ran");
  const answers = `#!/bin/sh\nexec "${real}" "$@"\n`;
  for (const [folder, name, text] of [["wrapped", "ffmpeg.cmd", `#!/bin/sh\necho cmd >> '${ran}'\nexec "${real}" "$@"\n`], ["wrapped", "ffmpeg.bat", `#!/bin/sh\necho bat >> '${ran}'\nexec "${real}" "$@"\n`], ["own", "ffmpeg.exe", answers]]) {
    fs.mkdirSync(path.join(root, folder), { recursive: true });
    fs.writeFileSync(path.join(root, folder, name), text, { mode: 0o755 });
  }
  const platform = Object.getOwnPropertyDescriptor(process, "platform");
  const { FFMPEG_PATH, PATH, PATHEXT } = process.env;
  const get = "brew install ffmpeg, sudo apt install ffmpeg or winget install ffmpeg";
  try {
    Object.defineProperty(process, "platform", { ...platform, value: "win32" });
    process.env.PATHEXT = ".COM;.EXE;.BAT;.CMD";
    delete process.env.FFMPEG_PATH;
    process.env.PATH = [path.join(root, "wrapped"), path.join(root, "own")].join(path.delimiter);
    assert.equal(await ready(), path.join(root, "own", "ffmpeg.exe"));
    process.env.PATH = path.join(root, "wrapped");
    await assert.rejects(ready(), { message: `musicfit needs ffmpeg. Install it (${get}) or set FFMPEG_PATH to it.` });
    process.env.FFMPEG_PATH = path.join(root, "wrapped", "ffmpeg");
    await assert.rejects(ready(), { message: `musicfit needs ffmpeg, and FFMPEG_PATH points to ${process.env.FFMPEG_PATH}, where there is none. Set FFMPEG_PATH to an ffmpeg, or unset it and install one (${get}).` });
  } finally {
    Object.defineProperty(process, "platform", platform);
    for (const [name, value] of Object.entries({ FFMPEG_PATH, PATH, PATHEXT })) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
  assert.ok(!fs.existsSync(ran), fs.existsSync(ran) ? fs.readFileSync(ran, "utf8") : "");
});

test("an ffmpeg that says it could not finish the file it writes has failed, though it exits with 0, also in the words of its builds for Windows, which write the address before them with no 0x", posix, async () => {
  const { run } = require("../skills/musicfit/scripts/lib/audio");
  const real = process.env.FFMPEG_PATH ? path.resolve(process.env.FFMPEG_PATH) : spawnSync("sh", ["-c", "command -v ffmpeg"], { encoding: "utf8" }).stdout.trim();
  const standIn = path.join(outDir("unfinished"), "ffmpeg");
  fs.mkdirSync(path.dirname(standIn), { recursive: true });
  fs.writeFileSync(standIn, `#!/bin/sh\n[ "$1" = -version ] && exec "${real}" "$@"\nfor arg do last=$arg; done\nprintf '[out#0/wav @ %s] Error writing trailer: No space left on device\\r\\n' "$last" >&2\n`, { mode: 0o755 });
  const was = process.env.FFMPEG_PATH;
  process.env.FFMPEG_PATH = standIn;
  try {
    for (const address of ["0x6326ca169a40", "000001c3ca50cc80"]) await assert.rejects(run([address], null, { writes: "fitted.wav" }), { message: 'ffmpeg: "Error writing trailer: No space left on device"' }, address);
  } finally {
    if (was === undefined) delete process.env.FFMPEG_PATH;
    else process.env.FFMPEG_PATH = was;
  }
});

// The ffmpeg.exe Chocolatey puts on PATH starts the real one, which went on
// writing where the first alone was ended. Here both are the shell's, the second
// writing a file, and a script plays taskkill, by which a program ends with an
// exit code of 1 and no signal.
test("on Windows an ffmpeg that only starts another is ended together with that one, as a run is stopped and where it gives no answer when asked its version, and itself where no taskkill is on PATH or that one ends nothing", posix, async () => {
  const { ready, run, stopChildren } = require("../skills/musicfit/scripts/lib/audio");
  const real = process.env.FFMPEG_PATH ? path.resolve(process.env.FFMPEG_PATH) : spawnSync("sh", ["-c", "command -v ffmpeg"], { encoding: "utf8" }).stdout.trim();
  const folder = outDir("starts-another");
  const asked = path.join(folder, "bin", "asked");
  const failing = path.join(folder, "failing");
  for (const at of [path.dirname(asked), failing]) fs.mkdirSync(at, { recursive: true });
  const another = 'trap "exit 1" TERM\nwhile :; do echo; sleep 0.05; done >> "$0.wrote" &\necho "$$ $!" > "$0.pids"\nwait\n';
  const [works, silent] = [["works", `[ "$1" = -version ] && exec "${real}" "$@"\n`], ["silent", ""]].map(([name, answers]) => {
    const file = path.join(folder, `${name}.exe`);
    fs.writeFileSync(file, `#!/bin/sh\n${answers}${another}`, { mode: 0o755 });
    return file;
  });
  fs.writeFileSync(path.join(folder, "bin", "taskkill.exe"), `#!/bin/sh\necho "$*" >> "${asked}"\ncat "${folder}"/*.pids | grep "^$2 " | while read -r first second; do kill $first; kill -9 $second; done\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(failing, "taskkill.exe"), "#!/bin/sh\nexit 128\n", { mode: 0o755 });
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const size = (file) => fs.statSync(file, { throwIfNoEntry: false })?.size || 0;
  const pids = (file) => fs.readFileSync(`${file}.pids`, "utf8").trim().split(" ").map(Number);
  const stands = async (file) => {
    await wait(300);
    const was = size(`${file}.wrote`);
    await wait(500);
    assert.deepEqual([was > 0, size(`${file}.wrote`)], [true, was], path.basename(file));
  };
  const stopped = async (folders) => {
    for (const end of ["wrote", "pids"]) fs.rmSync(`${works}.${end}`, { force: true });
    process.env.PATH = [...folders, PATH].join(path.delimiter);
    const call = assert.rejects(run(["-i", "a.wav"], null), (err) => (err.stopped ? true : assert.fail(err)));
    for (let n = 0; n < 1500 && !(size(`${works}.wrote`) && size(`${works}.pids`)); n++) await wait(20);
    stopChildren();
    const goesOn = new Promise((resolve) => setTimeout(resolve, 30000, "it goes on").unref());
    assert.equal(await Promise.race([call, goesOn]), undefined);
  };
  const platform = Object.getOwnPropertyDescriptor(process, "platform");
  const { FFMPEG_PATH, PATH } = process.env;
  try {
    Object.defineProperty(process, "platform", { ...platform, value: "win32" });
    process.env.FFMPEG_PATH = works;
    for (const folders of [[], [failing]]) {
      await stopped(folders);
      const [first, second] = pids(works);
      assert.throws(() => process.kill(first, 0), { code: "ESRCH" });
      process.kill(second, "SIGKILL");
    }
    await stopped([path.dirname(asked)]);
    await stands(works);
    process.env.FFMPEG_PATH = silent;
    await assert.rejects(ready(2000), /it gave no answer in 2 s when asked its version/);
    await stands(silent);
    assert.equal(fs.readFileSync(asked, "utf8"), [works, silent].map((file) => `/pid ${pids(file)[0]} /T /F\n`).join(""));
  } finally {
    Object.defineProperty(process, "platform", platform);
    for (const [name, value] of Object.entries({ FFMPEG_PATH, PATH })) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    for (const pid of [works, silent].filter((file) => fs.existsSync(`${file}.pids`)).flatMap(pids)) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // Ended, as it should.
      }
    }
  }
});

// Of a program it cannot start Windows says that something is not there, and
// Node.js then has an error of each pipe too: nobody listened to those, and they
// ended the run in Node.js's words. Off Windows a stand-in answers so.
test("on Windows a call in a folder whose whole path is longer than any it starts a program in says so, and how short an --out has to be, and an ffmpeg it cannot start at all ends the run in the kit's words too", () => {
  const folder = outDir("start-folder");
  const [deep, out] = [[..."123456"].map((n) => n.repeat(50)), ["out"]].map((names) => path.join(folder, ...names));
  for (const at of [deep, out]) fs.mkdirSync(at, { recursive: true });
  const windows = path.join(folder, "windows.js");
  fs.writeFileSync(windows, `const child_process = require("node:child_process");
const { PassThrough } = require("node:stream");
const { spawn } = child_process;
Object.defineProperty(process, "platform", { ...Object.getOwnPropertyDescriptor(process, "platform"), value: "win32" });
const failed = (code, syscall) => Object.assign(new Error(syscall + " " + code), { code, syscall });
child_process.spawn = (file, args, options) => {
  if (!process.env.NEVER && (options.cwd || "").length < 259) return spawn(file, args, options);
  const child = Object.assign(new (require("node:events"))(), { stdin: null, stdout: new PassThrough(), stderr: new PassThrough(), exitCode: null, signalCode: null, kill: () => false });
  process.nextTick(() => {
    child.emit("error", failed("ENOENT", "spawn " + file));
    for (const pipe of [child.stdout, child.stderr]) pipe.destroy(failed("ENOTCONN", "read"));
  });
  return child;
};
`);
  const env = { ...process.env };
  if (!posix.skip) {
    env.FFMPEG_PATH = path.join(folder, "ffmpeg.exe");
    const real = process.env.FFMPEG_PATH ? path.resolve(process.env.FFMPEG_PATH) : spawnSync("sh", ["-c", "command -v ffmpeg"], { encoding: "utf8" }).stdout.trim();
    fs.writeFileSync(env.FFMPEG_PATH, `#!/bin/sh\nexec "${real}" "$@"\n`, { mode: 0o755 });
  }
  const said = (args, more) => {
    const script = `require(${JSON.stringify(path.join(ROOT, "skills/musicfit/scripts/lib/audio"))}).run(["-version"], null, { cwd: ${JSON.stringify(deep)} }).then(() => console.log("ran"), (err) => console.log(err.unstarted, err.message));`;
    const r = spawnSync(process.execPath, [...args, "-e", script], { encoding: "utf8", env: { ...env, ...more } });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout;
  };
  assert.equal(said(posix.skip ? [] : ["--require", windows]), "true musicfit could not start ffmpeg: Windows starts no program in a folder whose whole path has more than 258 characters, as the hidden folder this run works in has. Give an --out whose whole path has at most 215 characters.\n");
  assert.match(said(["--require", windows], { NEVER: "1" }), /^true musicfit needs ffmpeg, and .* did not run as ffmpeg: the system could not start it\b/);
  // An out folder that long leaves room for the hidden one in it and its .tmp.
  const run = require("../skills/musicfit/scripts/lib/out").begin(out);
  const [hidden] = fs.readdirSync(out);
  run.abort();
  assert.ok(`/${hidden}/.tmp`.length + 10 - String(process.pid).length <= 258 - 215, hidden);
});

test("a call in a folder that is not there is not taken for an ffmpeg that cannot start", async () => {
  const { run } = require("../skills/musicfit/scripts/lib/audio");
  const gone = path.join(outDir("no-such-folder"), "inside");
  await assert.rejects(run(["-version"], null, { cwd: gone }), (err) => {
    assert.ok(!err.unstarted, err.message);
    assert.doesNotMatch(err.message, /needs ffmpeg/);
    return true;
  });
});

test("a track or a video is said to be missing only when it is: a No such file or does not exist in what ffmpeg says, as in the name of the folder it is in, or of another file, is told in ffmpeg's words after the name of the file it was reading", posix, async () => {
  const { decode } = require("../skills/musicfit/scripts/lib/audio");
  const { probe } = require("../skills/musicfit/scripts/lib/video");
  const gone = outDir("taken-away.wav");
  await assert.rejects(decode(gone), { message: `Cannot read ${gone}: no such file` });
  await assert.rejects(probe(gone), { message: `Cannot read ${gone}: no such file` });
  // A file that is no track and no video, in folders named with those words.
  for (const folder of ["No such file", "does not exist"]) {
    const notes = path.join(outDir(folder), "notes.txt");
    fs.mkdirSync(path.dirname(notes), { recursive: true });
    fs.writeFileSync(notes, "some notes\n");
    await assert.rejects(decode(notes), { message: `Cannot read ${notes}: ${NO_KIND}` });
    await assert.rejects(probe(notes), { message: `Cannot read ${notes}: ${NO_KIND}` });
  }
  // An ffmpeg that fails on a part of the input that is not there, in the
  // words ffmpeg 4.4 and 8 use.
  const { file } = fixture("house");
  const real = process.env.FFMPEG_PATH ? path.resolve(process.env.FFMPEG_PATH) : spawnSync("sh", ["-c", "command -v ffmpeg"], { encoding: "utf8" }).stdout.trim();
  const was = process.env.FFMPEG_PATH;
  for (const [said, message] of [
    ["/nonexistent/part.wav: No such file or directory", 'ffmpeg: "/nonexistent/part.wav: No such file or directory"'],
    ["[in#0 @ 0x5d9b3c0a8cc0] Error opening input: No such file or directory\nError opening input file /nonexistent/part.wav.\nError opening input files: No such file or directory", 'ffmpeg: "Error opening input: No such file or directory"'],
  ]) {
    const standIn = path.join(outDir(`partgone-${message.length}`), "ffmpeg");
    fs.mkdirSync(path.dirname(standIn), { recursive: true });
    fs.writeFileSync(standIn, `#!/bin/sh\nif [ "$1" = -version ]; then exec "${real}" -version; fi\ncat >&2 <<'LINES'\n${said}\nLINES\nexit 1\n`);
    fs.chmodSync(standIn, 0o755);
    process.env.FFMPEG_PATH = standIn;
    try {
      await assert.rejects(decode(file), { message: `Cannot read ${file}: ${message}` });
      await assert.rejects(probe(file), { message: `Cannot read ${file}: ${message}` });
    } finally {
      if (was === undefined) delete process.env.FFMPEG_PATH;
      else process.env.FFMPEG_PATH = was;
    }
  }
});

test("what ffmpeg 4.4, 8 and 9 print when they cannot read a file is read on any system, together with the file's own boxes: an MP4 or a MOV with no whole index, also behind ID3v2 tags or a box no format knows, or a MOV that starts with its wide box, but for one with neither an index nor data; a HEIF picture; an MP4 behind ID3v2 tags, refused before ffmpeg reads it when its index is whole; a file that ended early; a picture of no size; and a file ffmpeg could not open", () => {
  const { unread } = require("../skills/musicfit/scripts/lib/video");
  const { unreadSound, where } = require("../skills/musicfit/scripts/lib/audio");
  const { boxes, refusedByBoxes } = require("../skills/musicfit/scripts/lib/unread");
  const folder = outDir("failure-lines");
  fs.mkdirSync(folder, { recursive: true });
  const put = (name, ...parts) => {
    const file = path.join(folder, name);
    fs.writeFileSync(file, Buffer.concat(parts));
    return file;
  };
  const box = (kind, ...body) => {
    const inside = Buffer.concat(body);
    const size = Buffer.alloc(4);
    size.writeUInt32BE(8 + inside.length);
    return Buffer.concat([size, Buffer.from(kind, "latin1"), inside]);
  };
  const brands = (...names) => Buffer.from(names.join(""), "latin1");
  // An ID3v2.4 tag with one title frame, and one whose flags give it a
  // footer, which counts 10 bytes more.
  const frame = Buffer.concat([Buffer.from("TIT2", "latin1"), Buffer.from([0, 0, 0, 6, 0, 0, 3]), Buffer.from("title", "latin1")]);
  const id3 = (flags = 0) => Buffer.concat([Buffer.from("ID3", "latin1"), Buffer.from([4, 0, flags, 0, 0, 0, frame.length]), frame, flags & 0x10 ? Buffer.concat([Buffer.from("3DI", "latin1"), Buffer.from([4, 0, flags, 0, 0, 0, frame.length])]) : Buffer.alloc(0)]);
  // An MP4 starts with its ftyp box, as the files these lines were printed
  // for do; ffmpeg passes over ID3v2 tags before it, and over a box of a
  // kind it does not know, as it guesses what a file is, and a MOV may
  // start with its wide box.
  const ftyp = box("ftyp", brands("isom", "\0\0\x02\0", "isom", "iso2", "mp41"));
  // Its data, the picture and the sound, is in an mdat box, which a file
  // cut inside or before its index still has.
  const data = box("mdat", Buffer.alloc(64));
  const mp4s = [
    put("cut.mp4", ftyp, data),
    put("tagged.mp4", id3(), ftyp, data),
    put("tagged twice.mp4", id3(), id3(), ftyp, data),
    put("tag with a footer.mp4", id3(0x10), ftyp, data),
    put("boxed.mp4", box("abcd", Buffer.alloc(8)), ftyp, data),
    put("wide.mov", box("wide"), data),
  ];
  // Boxes an MP4's with no index and no data, as an MP4 cut before its data
  // has: of such a file ffmpeg's words for no index say no more than of a
  // file that is no MP4.
  const others = [put("notes.txt", Buffer.from("some notes\n")), put("zeros.mp4", Buffer.alloc(64)), put("bare.mp4", ftyp)];
  // The lines a version printed, with the name of the file it was given
  // then put back as this file's whole name, as musicfit gives files.
  const NAMED = { "cut-index": "cut.mp4", "cut-index-eof": "cut.mp4", "no-index": "cut.mp4", "tagged-index": "tagged.mp4", heif: "still.avif", sizeless: "cut.mp4", ended: "cut.mkv", unopened: "notes.aac" };
  const read = (kind, version, file, change = (lines) => lines) => {
    const said = change(fs.readFileSync(path.join(FIXTURES, "stderr", `${kind}-${version}.txt`), "utf8")).split(NAMED[kind]).join(where(file));
    const layout = boxes(where(file));
    const message = (err) => (err ? err.message : null);
    return { video: message(unread(file, said, layout)), sound: message(unreadSound(file, said, layout)) };
  };
  const both = (message) => ({ video: message, sound: message });
  const index = (file) => both(`Cannot read ${file}: it is cut short or damaged, so ffmpeg finds no index in it`);
  const unknown = (file) => both(`Cannot read ${file}: it is not a kind of file ffmpeg reads, or it is cut short or damaged`);
  for (const version of ["4.4", "8.0", "9.0"]) {
    for (const kind of ["cut-index", "cut-index-eof", "no-index"]) {
      for (const file of mp4s) assert.deepEqual(read(kind, version, file), index(file), `${kind}-${version}: ${file}`);
    }
    // "error reading header", which other demuxers may say too, and "moov
    // atom not found" of a file that is no MP4, or has no index and no data.
    for (const file of others) {
      assert.deepEqual(read("cut-index", version, file), unknown(file), `cut-index-${version}: ${file}`);
      assert.deepEqual(read("no-index", version, file), unknown(file), `no-index-${version}: ${file}`);
      assert.deepEqual(read("cut-index-eof", version, file), both(`Cannot read ${file}: ffmpeg: "${version === "4.4" ? "error reading header" : "Error opening input: End of file"}"`), `cut-index-eof-${version}: ${file}`);
    }
    const cut = put("cut.mkv", Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(596));
    assert.deepEqual(read("ended", version, cut), both(`Cannot read ${cut}: it is cut short or damaged`), `ended-${version}`);
    const aac = put("notes.aac", Buffer.from("some notes\n"));
    assert.deepEqual(read("unopened", version, aac), both(`Cannot read ${aac}: ffmpeg: "${version === "4.4" ? "" : "Error opening input: "}End of file"`), `unopened-${version}`);
  }
  // ffmpeg 4.4 reads no HEIF picture: an AVIF or a HEIC has a meta box and
  // no moov. An MP4 with a meta box and no moov, by its brands no HEIF,
  // is one whose index is gone.
  const meta = box("meta", Buffer.alloc(4), box("hdlr", Buffer.alloc(8), brands("pict"), Buffer.alloc(13)));
  const still = put("still.avif", box("ftyp", brands("avif", "\0\0\0\0", "avif", "mif1", "miaf")), meta, box("mdat", Buffer.alloc(32)));
  assert.deepEqual(read("heif", "4.4", still), { video: "still.avif reads as a still picture, not a video", sound: `ffmpeg finds no sound stream in ${still}` });
  const notStill = put("meta.mp4", ftyp, meta, box("mdat", Buffer.alloc(32)));
  assert.deepEqual(read("heif", "4.4", notStill), index(notStill));
  // A whole index behind ID3v2 tags is refused before ffmpeg reads the
  // file, on every ffmpeg, and one cut short behind them as cut short.
  // Behind them a file with no index at all is one whose index is gone, as
  // ffmpeg 9 says of every file behind a tag.
  const moov = box("moov", box("mvhd", Buffer.alloc(100)));
  const early = (file) => (refusedByBoxes(file, boxes(file)) || {}).message || null;
  for (const tags of [[id3()], [id3(), id3()], [id3(0x10)]]) {
    const whole = put("tagged whole.mp4", ...tags, ftyp, box("mdat", Buffer.alloc(32)), moov);
    assert.equal(early(whole), `Cannot read ${whole}: it starts with an ID3v2 tag, and ffmpeg can read an MP4, a MOV or an M4A behind one from the wrong place, or not at all: give a copy of it without the tag`);
    const cut = put("tagged cut.mp4", ...tags, ftyp, box("mdat", Buffer.alloc(32)), moov.subarray(0, moov.length - 20));
    assert.equal(early(cut), `Cannot read ${cut}: it is cut short or damaged, so ffmpeg finds no index in it`);
    // An index ffmpeg finds and cannot read is damaged, tag or not.
    assert.deepEqual(read("cut-index", "9.0", whole), index(whole));
  }
  const gone = put("tagged gone.mp4", id3(), ftyp, box("mdat", Buffer.alloc(32)));
  assert.equal(early(gone), null);
  assert.deepEqual(read("tagged-index", "9.0", gone), index(gone));
  const plain = put("plain.mp4", ftyp, box("mdat", Buffer.alloc(32)), moov);
  assert.equal(early(plain), null);
  // A picture ffmpeg 4.4 knows no size of, which it will not copy, by the
  // line it says so on. The tags it lists are not lines of its own, whatever
  // words they hold, and what it lists of the streams is not read.
  const sizeless = put("sizeless.mp4", ftyp, moov);
  const size = `Cannot read ${sizeless}: ffmpeg finds no size for its picture`;
  assert.equal(read("sizeless", "4.4", sizeless).video, size);
  const noted = (lines) => lines.replace(/^( +)handler_name +: VideoHandler$/m, "$&\n$1comment         : a note that ends in: corrupt input packet in stream 0");
  assert.match(noted(fs.readFileSync(path.join(FIXTURES, "stderr", "sizeless-4.4.txt"), "utf8")), /^ +comment +: a note that ends in: corrupt input packet in stream 0$/m);
  assert.equal(read("sizeless", "4.4", sizeless, noted).video, size);
  const without = (lines) => lines.replace(/^\[framecrc @ 0x[0-9a-f]+\] dimensions not set\n/m, "");
  assert.equal(read("sizeless", "4.4", sizeless, without).video, null);
  assert.equal(read("sizeless", "4.4", sizeless, (lines) => without(lines).replace(/^( +)handler_name +: VideoHandler$/m, "$1[framecrc @ 0x1] dimensions not set")).video, null);
});

test("the file's own boxes tell an MP4's index cut short as ffmpeg would read them: a moov that runs past the end of the file is cut, unless all it lacks is part of its last box, a udta, and sizes of 8 bytes and of 0 are read; a kind ffmpeg guesses an MP4 by counts only in the first MiB, past ID3v2 tags; an mdat with no moov is data with no index; a HEIF picture is told by its brands", () => {
  const { boxes } = require("../skills/musicfit/scripts/lib/unread");
  const folder = outDir("own-boxes");
  fs.mkdirSync(folder, { recursive: true });
  const box = (kind, ...body) => {
    const inside = Buffer.concat(body);
    const size = Buffer.alloc(4);
    size.writeUInt32BE(8 + inside.length);
    return Buffer.concat([size, Buffer.from(kind, "latin1"), inside]);
  };
  const layout = (...parts) => {
    const file = path.join(folder, "file.mp4");
    fs.writeFileSync(file, Buffer.concat(parts));
    return boxes(file);
  };
  const ftyp = box("ftyp", Buffer.from("isom\0\0\x02\0isomiso2mp41", "latin1"));
  const mdat = box("mdat", Buffer.alloc(64));
  const trak = box("trak", box("tkhd", Buffer.alloc(84)));
  const udta = box("udta", box("meta", Buffer.alloc(40)));
  const mvhd = box("mvhd", Buffer.alloc(100));
  const whole = box("moov", mvhd, trak, udta);
  const cut = (bytes, short) => bytes.subarray(0, bytes.length - short);
  const index = (bytes) => layout(ftyp, mdat, bytes).index;
  assert.equal(index(whole), "whole");
  // Short of a part of its tags only, or of all its tags but their header.
  assert.equal(index(cut(whole, 8)), "whole");
  assert.equal(index(cut(whole, udta.length - 8)), "whole");
  // Short of more: its tags whole and gone, a trak part way, a udta that
  // is not its last box.
  assert.equal(index(cut(whole, udta.length)), "cut");
  assert.equal(index(cut(whole, udta.length + 20)), "cut");
  assert.equal(index(cut(box("moov", mvhd, udta, trak), trak.length + 8)), "cut");
  // A moov of 64-bit size, and one of size 0, which runs to the end.
  const large = Buffer.concat([Buffer.from([0, 0, 0, 1]), Buffer.from("moov", "latin1"), Buffer.from([0, 0, 0, 0, 0, 0, 0, 16 + mvhd.length]), mvhd]);
  assert.equal(index(large), "whole");
  assert.equal(index(cut(large, 4)), "cut");
  assert.equal(index(Buffer.concat([Buffer.alloc(4), Buffer.from("moov", "latin1"), mvhd])), "whole");
  assert.equal(layout(ftyp, mdat).index, null);
  // The kinds ffmpeg guesses an MP4 by, past ID3v2 tags, in the first MiB.
  const tag = Buffer.concat([Buffer.from("ID3", "latin1"), Buffer.from([4, 0, 0, 0, 0, 0, 4]), Buffer.alloc(4)]);
  const short = cut(whole, udta.length + 20);
  assert.deepEqual(layout(tag, ftyp, mdat, short), { mp4: true, tagged: true, index: "cut", data: false, picture: false });
  assert.deepEqual(layout(box("abcd", Buffer.alloc((1 << 20) - 8)), ftyp, mdat, short), { mp4: false, tagged: false, index: null, data: false, picture: false });
  assert.deepEqual(layout(Buffer.from("some notes\n")), { mp4: false, tagged: false, index: null, data: false, picture: false });
  // With no moov, whether there is data an index would give the places of.
  assert.deepEqual(layout(tag, ftyp, mdat), { mp4: true, tagged: true, index: null, data: true, picture: false });
  assert.deepEqual(layout(ftyp, box("free", Buffer.alloc(8))), { mp4: true, tagged: false, index: null, data: false, picture: false });
  assert.deepEqual(layout(ftyp, cut(mdat, 20)), { mp4: true, tagged: false, index: null, data: true, picture: false });
  // An ID3v2 tag as ffmpeg knows one: a version of 0xff, or a size byte
  // with its top bit set, makes it none, and a box that declares fewer than
  // its own 8 bytes is none either, whatever kind it names.
  const notTag = (bytes, at) => layout(bytes, Buffer.alloc(at - bytes.length), ftyp, mdat).mp4;
  assert.equal(notTag(Buffer.from([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 0x84]), 142), false);
  assert.equal(notTag(Buffer.from([0x49, 0x44, 0x33, 0xff, 0, 0, 0, 0, 0, 4]), 14), false);
  assert.equal(notTag(Buffer.from([0x49, 0x44, 0x33, 4, 0xff, 0, 0, 0, 0, 4]), 14), false);
  assert.equal(notTag(Buffer.from([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 4]), 14), true);
  assert.equal(layout(Buffer.from([0, 0, 0, 4]), Buffer.from("ftyp", "latin1")).mp4, false);
  // Inside the moov too: a box of fewer than 8 bytes before a udta the
  // file ends in makes the index cut, not short of its tags only.
  const odd = Buffer.concat([Buffer.from([0, 0, 0, 4]), udta]);
  const moovOdd = Buffer.concat([Buffer.alloc(4), Buffer.from("moov", "latin1"), mvhd, odd]);
  moovOdd.writeUInt32BE(moovOdd.length);
  assert.equal(index(cut(moovOdd, 8)), "cut");
  // A HEIF picture: its brands, a meta box and no moov.
  const meta = box("meta", Buffer.alloc(32));
  const heif = (brand) => layout(box("ftyp", Buffer.from(`${brand}\0\0\0\0${brand}miaf`, "latin1")), meta, mdat).picture;
  assert.deepEqual(["avif", "heic", "mif1", "isom"].map(heif), [true, true, true, false]);
  // Its minor version, which comes after its major brand, is no brand.
  assert.equal(layout(box("ftyp", Buffer.from("isommif1isom", "latin1")), meta, mdat).picture, false);
  assert.equal(layout(box("ftyp", Buffer.from("avif\0\0\0\0avifmif1", "latin1")), meta, mdat, whole).picture, false);
  // Only a regular file is read.
  assert.deepEqual(boxes(folder), { mp4: false, tagged: false, index: null, data: false, picture: false });
});

test("an ffmpeg stopped by a signal while it reads a video or a sound leaves a stopped run, whatever it said of the file before", posix, async () => {
  const { decode } = require("../skills/musicfit/scripts/lib/audio");
  const { probe } = require("../skills/musicfit/scripts/lib/video");
  const { file } = fixture("house");
  const real = process.env.FFMPEG_PATH ? path.resolve(process.env.FFMPEG_PATH) : spawnSync("sh", ["-c", "command -v ffmpeg"], { encoding: "utf8" }).stdout.trim();
  const standIn = path.join(outDir("stopped-reading"), "ffmpeg");
  fs.mkdirSync(path.dirname(standIn), { recursive: true });
  // Lines a read of a file that ended early starts with, then the end of
  // an ffmpeg that Ctrl-C stopped: the line it says so on at -v info, with
  // 255, or with the codes 4.4.2, 8.0.1 and 9.0.2 ended with where the
  // signal came as they opened the file, or, as at -v warning, no line but
  // the warning it gave of the file before, with 255.
  const lines = [`[matroska,webm @ 0x1] File ended prematurely\nError opening input file ${file}.\nExiting normally, received signal 2.`, "\x1b[0;35m[matroska,webm @ 0x1] \x1b[0m\x1b[0;33mUnknown EBML doctype 'film'\n\x1b[0m"];
  const was = process.env.FFMPEG_PATH;
  process.env.FFMPEG_PATH = standIn;
  try {
    for (const [said, code] of [[lines[0], 255], [lines[0], 1], [lines[0], 183], [lines[0], 0], [lines[1], 255]]) {
      fs.writeFileSync(standIn, `#!/bin/sh\nif [ "$1" = -version ]; then exec "${real}" -version; fi\ncat >&2 <<'LINES'\n${said}\nLINES\nexit ${code}\n`);
      fs.chmodSync(standIn, 0o755);
      for (const read of [probe, decode]) {
        await assert.rejects(read(file), (err) => {
          assert.ok(err.stopped, `${code}: ${err.message}`);
          assert.equal(err.message, said.includes("signal 2") ? "ffmpeg was stopped (signal 2)" : "ffmpeg was stopped", String(code));
          return true;
        });
      }
    }
    // The same words where they are a file's, at the end of the last warning
    // of an ffmpeg that read it to its end.
    const words = path.join(path.dirname(standIn), "words.txt");
    fs.writeFileSync(words, "\x1b[0;35m[matroska,webm @ 0x1] \x1b[0m\x1b[0;33mNo track of this kind: a\nExiting normally, received signal 9.\n\x1b[0m");
    fs.writeFileSync(standIn, `#!/bin/sh\n"${real}" "$@"\ncode=$?\nif [ "$1" != -version ]; then cat "${words}" >&2; fi\nexit $code\n`);
    assert.ok((await decode(file)).length > 0);
  } finally {
    if (was === undefined) delete process.env.FFMPEG_PATH;
    else process.env.FFMPEG_PATH = was;
  }
});

test("an ffmpeg stopped by a signal while it copies a frame of the picture into an MP4 leaves a stopped run, not a file it cannot read", posix, async () => {
  const { probe } = require("../skills/musicfit/scripts/lib/video");
  const real = process.env.FFMPEG_PATH ? path.resolve(process.env.FFMPEG_PATH) : spawnSync("sh", ["-c", "command -v ffmpeg"], { encoding: "utf8" }).stdout.trim();
  const folder = outDir("stopped-copying");
  fs.mkdirSync(folder, { recursive: true });
  const film = path.join(folder, "film.mp4");
  const made = spawnSync(real, ["-hide_banner", "-nostdin", "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=160x96:r=25:d=2", "-c:v", "mpeg4", "-q:v", "6", film], { encoding: "utf8" });
  assert.equal(made.status, 0, made.stderr);
  // The real ffmpeg, but for the copy of one frame into an MP4, which ends
  // as an ffmpeg that Ctrl-C stopped.
  const standIn = path.join(folder, "ffmpeg");
  fs.writeFileSync(standIn, `#!/bin/sh\ncase " $* " in\n  *" -frames:v 1 -f mp4 "*) echo "Exiting normally, received signal 2." >&2; exit 255 ;;\nesac\nexec "${real}" "$@"\n`);
  fs.chmodSync(standIn, 0o755);
  const was = process.env.FFMPEG_PATH;
  process.env.FFMPEG_PATH = standIn;
  try {
    await assert.rejects(probe(film), (err) => {
      assert.ok(err.stopped, err.message);
      assert.ok(!err.message.startsWith("Cannot read"), err.message);
      return true;
    });
  } finally {
    if (was === undefined) delete process.env.FFMPEG_PATH;
    else process.env.FFMPEG_PATH = was;
  }
});

test("a file that is no video is told as one, and a sound as one with no picture, and neither for an MP4 cut short or one ffmpeg finds no data in, when its name, the name of its folder or its tags hold ffmpeg's words for one", async () => {
  const { probe } = require("../skills/musicfit/scripts/lib/video");
  const { decode } = require("../skills/musicfit/scripts/lib/audio");
  // What a file is, its own first bytes tell, and ffmpeg's words for what is
  // wrong with one are read only where ffmpeg says them, as it names the file
  // in the lines it prints for it.
  for (const folder of ["matches no streams", "Invalid data found"]) {
    for (const name of ["notes.aac", "notes.txt"]) {
      const notes = path.join(outDir(folder), name);
      fs.mkdirSync(path.dirname(notes), { recursive: true });
      fs.writeFileSync(notes, "some notes\n");
      for (const read of [decode, probe]) await assert.rejects(read(notes), { message: `Cannot read ${notes}: ${NO_KIND}` });
    }
  }
  const named = [path.join(outDir("moov atom not found"), "notes.txt"), path.join(outDir("error reading header"), "notes.txt")];
  // A name that holds a line of them, where the system takes one.
  if (process.platform !== "win32") named.push(path.join(outDir("index-named"), "odd\n[mov,mp4,m4a,3gp,3g2,mj2 @ 0x1] moov atom not found\n.txt"));
  for (const notes of named) {
    fs.mkdirSync(path.dirname(notes), { recursive: true });
    fs.writeFileSync(notes, "some notes\n");
    await assert.rejects(probe(notes), { message: `Cannot read ${notes}: ${NO_KIND}` });
  }
  // A sound with no picture, which ffmpeg lists with its tags before it
  // says so.
  const tagged = outDir("tagged-sound.m4a");
  const made = spawnSync(process.env.FFMPEG_PATH || "ffmpeg", ["-hide_banner", "-nostdin", "-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=1", "-c:a", "aac", "-metadata", "comment=moov atom not found", "-metadata", "title=[mov,mp4,m4a,3gp,3g2,mj2 @ 0x1] error reading header", tagged], { encoding: "utf8" });
  assert.equal(made.status, 0, made.stderr);
  await assert.rejects(probe(tagged), { message: "ffmpeg finds no picture in tagged-sound.m4a to lay the music under" });
});
