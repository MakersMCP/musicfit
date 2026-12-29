"use strict";

// The path rule of the MakersMCP kits: a path musicfit takes is held so that
// the longest path it then makes in it or beside it stays within 4095 bytes,
// Linux's bound less the NUL at its end; a name given is held to 255
// characters of UTF-16, the most NTFS takes, and then to what its own disk
// takes, which is asked. A value past a bound by itself is refused
// as the parameters are taken, a --params-once file left as it was, and one
// that the folder a run starts in makes too long, or that its disk does not
// take, before any work, each in musicfit's own words. Nothing reaches the
// user as Node's ENAMETOOLONG, or as ffmpeg's words over a path musicfit
// made. And a path a program is handed is whole, whatever folder it runs in.

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { spawnSync } = require("node:child_process");
const { fixture, dir } = require("./helpers");
const { readArgv, readObject, build } = require("../skills/musicfit/scripts/musicfit");
const { slug, outDir } = require("../skills/musicfit/scripts/lib/fit");
const { PATH_MOST, NAME_MOST, ROOM, OUT_MOST } = require("../skills/musicfit/scripts/lib/out");
const { cut } = require("../skills/musicfit/scripts/lib/params");
const { quoted } = require("../skills/musicfit/scripts/lib/audio");

const CLI = path.resolve(__dirname, "../skills/musicfit/scripts/musicfit.js");
const kit = (argv, options = {}) => spawnSync(process.execPath, [CLI, ...argv], { cwd: dir, encoding: "utf8", timeout: 300000, ...options });
const bytes = (text) => Buffer.byteLength(text);
const posix = process.platform === "win32" ? "the paths here are POSIX paths" : false;
// Some tests make folders whose paths are near Linux's bound of 4095 bytes.
const long = process.platform === "darwin" ? "a path has at most 1023 bytes on macOS" : posix;

// A path of exactly `size` bytes below `root`: folders of at most 250 bytes,
// then a last name of `letter` (é takes 2 bytes, 🎵 4), filled to the byte
// with a's.
function sized(root, size, letter = "a") {
  let at = root;
  while (size - bytes(at) - 1 > NAME_MOST) at = path.join(at, "d".repeat(Math.min(250, size - bytes(at) - 12)));
  const room = size - bytes(at) - 1;
  const name = letter.repeat(Math.floor(room / bytes(letter)));
  return path.join(at, name + "a".repeat(room - bytes(name)));
}

// build's refusal of a call through both readers, the flags and the
// parameters, or undefined where it takes it.
function judged(object) {
  const said = [];
  for (const record of [() => readObject(object), () => readArgv(Object.entries(object).flatMap(([name, value]) => (name === "track" ? [value] : [`--${name}`, String(value)])))]) {
    try {
      build(record());
      said.push(undefined);
    } catch (err) {
      said.push(err.message);
    }
  }
  assert.equal(said[0], said[1], JSON.stringify(object).slice(0, 200));
  return said[0];
}

// An environment where a run that goes on past its checks finds no ffmpeg,
// and says so.
const NOWHERE = { ...process.env, FFMPEG_PATH: path.join(dir, "no-ffmpeg-here") };

// A run with --params-once in a folder of its own, and whether its file is
// there after it.
const ONCE = path.join(dir, "once");
function once(object, options = {}) {
  const cwd = options.cwd || ONCE;
  fs.mkdirSync(cwd, { recursive: true });
  const job = path.join(cwd, "job.json");
  const text = JSON.stringify(object);
  fs.writeFileSync(job, text);
  const r = kit(["--params-once", "job.json"], { ...options, cwd });
  const left = fs.existsSync(job);
  if (left) assert.equal(fs.readFileSync(job, "utf8"), text);
  fs.rmSync(job, { force: true });
  return { ...r, left };
}

// Whether the disk of the tests' folder takes a name.
function takes(name) {
  try {
    fs.mkdirSync(path.join(dir, name));
    fs.rmdirSync(path.join(dir, name));
    return true;
  } catch {
    return false;
  }
}

// Plays, for what files() asks a disk by, a system whose disk takes the names
// `name` says and whose paths take `most` bytes: each name longer than 100
// bytes below `root` stands on the real disk under a short one. As a system
// does, it looks at one name of a path after the other and stops at the
// first folder that is not there. `run` is given put(), which makes a file.
function playing({ root, name: taken, most = Infinity }, run) {
  const real = { lstatSync: fs.lstatSync, statSync: fs.statSync, accessSync: fs.accessSync, openSync: fs.openSync, existsSync: fs.existsSync };
  const cwd = process.cwd;
  const short = (name) => (bytes(name) > 100 ? `long-${crypto.createHash("sha1").update(name).digest("hex")}` : name);
  const stand = (file) => path.join(root, ...path.relative(root, file).split("/").map(short));
  const played = (file) => {
    const tooLong = () => Object.assign(new Error(`ENAMETOOLONG: name too long, '${file}'`), { code: "ENAMETOOLONG" });
    if (bytes(file) > most) throw tooLong();
    const whole = path.isAbsolute(file) ? file : `${process.cwd()}/${file}`;
    if (!whole.startsWith(`${root}/`)) return whole;
    let at = root;
    for (const name of whole.slice(root.length + 1).split("/")) {
      if (!real.existsSync(at)) break;
      if (!taken(name)) throw tooLong();
      at = path.join(at, short(name));
    }
    return stand(whole);
  };
  for (const name of ["lstatSync", "statSync", "accessSync", "openSync"]) fs[name] = (file, ...rest) => real[name](played(file), ...rest);
  fs.existsSync = (file) => {
    try {
      return real.existsSync(played(file));
    } catch {
      return false;
    }
  };
  // A file of a kind musicfit reads, by its first bytes.
  const put = (file) => {
    fs.mkdirSync(path.dirname(stand(file)), { recursive: true });
    fs.writeFileSync(stand(file), "fLaC");
  };
  try {
    run(put);
  } finally {
    Object.assign(fs, real);
    process.cwd = cwd;
  }
}

test("the bounds are the system's and the room is what musicfit makes below an out folder: 4095 bytes a path, 255 characters a name, and 53 bytes below an out folder, so an out folder takes 4042", () => {
  assert.deepEqual([PATH_MOST, NAME_MOST, ROOM, OUT_MOST], [4095, 255, 53, 4042]);
});

test("an out folder's whole path is held to 4042 bytes, as musicfit makes paths up to 53 bytes longer in it: build takes one of 4042 bytes, in ASCII, é and emoji, and refuses one byte more, through the flags and the parameters, and a --params-once run so refused leaves its file as it was", { skip: posix }, () => {
  for (const letter of ["a", "é", "\u{1F3B5}"]) {
    for (const size of [OUT_MOST - 1, OUT_MOST]) {
      // One byte or two short of the edge, as é and 🎵 take more than one.
      const at = sized("/abs", size - (bytes(letter) > 1 ? size % bytes(letter) : 0), letter);
      assert.equal(judged({ track: "/abs/song.mp3", length: "30", out: at }), undefined, `${letter} ${bytes(at)}`);
    }
    const past = sized("/abs", OUT_MOST + 1, letter);
    assert.equal(judged({ track: "/abs/song.mp3", length: "30", out: past }), `--out takes a folder of at most 4042 bytes, as musicfit makes paths up to 53 bytes longer in it, and was given ${OUT_MOST + 1} bytes: ${cut(past)}`, letter);
  }
  // At the edge to the byte, in each letter.
  assert.equal(bytes(sized("/abs", OUT_MOST, "é")), OUT_MOST);
  assert.equal(bytes(sized("/abs", OUT_MOST, "\u{1F3B5}")), OUT_MOST);
  const job = path.join(dir, "paths-once.json");
  const past = sized(path.join(dir, "deep"), OUT_MOST + 1, "é");
  fs.writeFileSync(job, JSON.stringify({ track: fixture("house").file, analyze: true, out: past }));
  const before = fs.readFileSync(job);
  const r = kit(["--params-once", job]);
  assert.equal(r.status, 2, r.stderr);
  assert.equal(r.stderr, `musicfit: --out takes a folder of at most 4042 bytes, as musicfit makes paths up to 53 bytes longer in it, and was given ${OUT_MOST + 1} bytes: ${cut(past)}, and ${cut(job)} was left as it was\n`);
  assert.deepEqual(fs.readFileSync(job), before);
});

test("a name in a path is held in build to 255 characters, as UTF-16 counts them: in --out, the track, --voice and --video one of 255 is taken, of 255 to 765 bytes, and one of 256 refused, through the flags and the parameters, and a --params-once run so refused leaves its file as it was", () => {
  const emoji = "\u{1F3B5}";
  for (const [letter, size] of [["a", 255], ["é", 510], ["日", 765], [emoji, 509]]) {
    const fill = letter.repeat(Math.floor(NAME_MOST / letter.length));
    const at = fill.padEnd(NAME_MOST, "a");
    const past = fill.padEnd(NAME_MOST + 1, "a");
    assert.deepEqual([at.length, bytes(at), past.length], [255, size, 256]);
    for (const [member, label] of [["out", "--out"], ["track", "The track's path"], ["voice", "--voice"], ["video", "--video"]]) {
      const call = (name) => ({ track: "/abs/song.mp3", length: "30", ...(member === "video" ? { "video-sound": "drop" } : {}), [member]: `/abs/${name}/x` });
      assert.equal(judged(call(at)), undefined, `${member} ${letter}`);
      assert.equal(judged(call(past)), `${label} holds a name of 256 characters, longer than the 255 a disk takes in one name: ${cut(past)}`, `${member} ${letter}`);
    }
  }
  // Two characters of UTF-16 an emoji: 127 are taken and 128 refused.
  assert.equal(judged({ track: `${emoji.repeat(127)}/a.wav`, length: "30" }), undefined);
  assert.equal(judged({ track: `${emoji.repeat(128)}/a.wav`, length: "30" }), `The track's path holds a name of 256 characters, longer than the 255 a disk takes in one name: ${cut(emoji.repeat(128))}`);
  const past = "é".repeat(256);
  const r = once({ track: fixture("house").file, analyze: true, out: path.join("fits", past) });
  assert.equal(r.status, 2, r.stderr);
  assert.equal(r.stderr, `musicfit: --out holds a name of 256 characters, longer than the 255 a disk takes in one name: ${cut(past)}, and job.json was left as it was\n`);
  assert.ok(r.left);
});

test("the check of names passes over a web address given as the track, --voice or --video, a part of which can be longer than any name, as a signed one's is: build takes it, and the run refuses it in the words an address has, before any work, saying its file was removed; an --out is a folder whatever it reads like", () => {
  const address = `https://example.com/takes/track.mp3?X-Signature=${"0123456789abcdef".repeat(16)}`;
  assert.ok(address.split("/").some((part) => part.length > NAME_MOST));
  const track = fixture("house").file;
  for (const member of ["track", "voice", "video"]) {
    const call = { track, length: "12", ...(member === "video" ? { "video-sound": "drop" } : {}), [member]: address };
    assert.equal(judged(call), undefined, member);
    const r = once(call, { env: NOWHERE });
    assert.equal(r.status, 1, r.stderr);
    assert.equal(r.stderr, `musicfit: Cannot read ${quoted(address)}: musicfit reads files, not addresses, so give it the file saved from that address, and job.json was removed\n`, member);
    assert.ok(!r.left);
  }
  const part = address.split("/").at(-1);
  assert.equal(judged({ track, length: "12", out: address }), `--out holds a name of ${part.length} characters, longer than the 255 a disk takes in one name: ${cut(part)}`);
});

// Names of 256 to 400 bytes and under 255 characters, which ext4 does not
// take and NTFS does.
const BETWEEN = ["é".repeat(128), "日".repeat(99), "é".repeat(200), "\u{1F3B5}".repeat(100)];

test("a name within 255 characters that its disk does not take is told by the disk before any work, in musicfit's words, for the track, --voice, --video and --out, itself, below a folder and, for --out, below one not made yet, where a track below a folder that is not there is one that is not there, whatever its name, as that folder's disk may take it once mounted, before ffmpeg is looked for and before the video is read for the rate of times in frames, and leaves no folder, the words saying the --params-once file was removed", { skip: takes(BETWEEN[0]) && "the disk of the temp folder takes a name of 256 bytes" }, () => {
  const { file } = fixture("house");
  fs.mkdirSync(path.join(ONCE, "there"), { recursive: true });
  const past = (name) => `it holds a name of ${bytes(name)} bytes, ${cut(name)}, longer than its disk takes`;
  const refused = (object, words) => {
    assert.equal(judged(object), undefined, words);
    const r = once(object, { env: NOWHERE });
    assert.equal(r.status, 1, r.stderr);
    assert.equal(r.stderr, `musicfit: ${words}, and job.json was removed\n`);
    assert.ok(!r.left);
    assert.deepEqual(fs.readdirSync(ONCE), ["there"]);
    assert.deepEqual(fs.readdirSync(path.join(ONCE, "there")), []);
  };
  assert.deepEqual(BETWEEN.map(bytes), [256, 297, 400, 400]);
  for (const name of BETWEEN) {
    assert.ok(name.length <= NAME_MOST);
    for (const track of [name, path.join("there", name, "song.wav")]) refused({ track, length: "12", out: "o" }, `Cannot read ${cut(track)}: ${past(name)}`);
    for (const track of [path.join("not-there", name), path.join(ONCE, "not-there", name, "song.wav")]) refused({ track, length: "12", out: "o" }, `Cannot read ${cut(track)}: no such file`);
    for (const out of [name, path.join("there", name), path.join("not-there", "nor-this", name, "fit")]) refused({ track: file, length: "12", out }, `Cannot write to ${cut(out)}: ${past(name)}: give another --out`);
  }
  const [name] = BETWEEN;
  refused({ track: file, length: "12", voice: name, out: "o" }, `Cannot read ${cut(name)}: ${past(name)}`);
  // Times in frames wait for the video's rate, which is read before the run
  // begins: both are looked at first.
  refused({ track: file, length: "300f", video: name, out: "o" }, `Cannot read ${cut(name)}: ${past(name)}`);
  refused({ track: file, length: "300f", video: file, out: name }, `Cannot write to ${cut(name)}: ${past(name)}: give another --out`);
  // By the flags too, with no file to speak of.
  const flags = kit([file, "--length", "12", "--out", name], { cwd: ONCE, env: NOWHERE });
  assert.equal(flags.status, 1);
  assert.equal(flags.stderr, `musicfit: Cannot write to ${cut(name)}: ${past(name)}: give another --out\n`);
  // A name of 255 bytes is taken, and the run goes on to look for ffmpeg.
  const at = `${"é".repeat(127)}a`;
  assert.match(once({ track: file, length: "12", out: path.join("not-there", at) }, { env: NOWHERE }).stderr, /^musicfit: musicfit needs ffmpeg, /);
});

test("a disk is taken at its word: names of 256 to 765 bytes within 255 characters are taken where lstat answers as on NTFS, the folder a run starts in among them, a longer name is told where a disk takes less, and a whole path past what its system takes, as on macOS, is told as that, with room for what a run makes in an out folder, and never as the name in it", { skip: posix }, () => {
  const { files } = require("../skills/musicfit/scripts/lib/fit");
  const root = path.join(fs.realpathSync(dir), "played");
  fs.mkdirSync(root);
  const said = (track, options) => {
    try {
      files(track, options);
      return undefined;
    } catch (err) {
      return err.message;
    }
  };
  // NTFS: 255 characters of UTF-16 a name.
  playing({ root, name: (name) => name.length <= 255 }, (put) => {
    const start = path.join(root, "日".repeat(99));
    const song = `${"é".repeat(200)}.wav`;
    const film = path.join("\u{1F3B5}".repeat(100), `${"日".repeat(251)}.mp4`);
    put(path.join(start, song));
    put(path.join(start, film));
    process.cwd = () => start;
    for (const track of [song, path.join(start, song)]) {
      assert.equal(said(track, { voice: song, video: film, out: "日".repeat(255) }), undefined);
      assert.equal(said(track, { out: path.join("not-there", "é".repeat(255), "fit") }), undefined);
      assert.equal(said(track, { analyze: true }), undefined);
    }
    // What such a disk does not take is told too.
    assert.equal(said(song, { out: "é".repeat(256) }), `Cannot write to ${cut("é".repeat(256))}: it holds a name of 512 bytes, ${cut("é".repeat(256))}, longer than its disk takes: give another --out`);
  });
  // eCryptfs: 143 bytes a name, so the folder named after a track of 45
  // letters of 3 bytes is told, not made.
  playing({ root, name: (name) => bytes(name) <= 143 }, (put) => {
    const start = path.join(root, "short");
    const song = `${"日".repeat(45)}.wav`;
    put(path.join(start, song));
    process.cwd = () => start;
    const named = outDir(song, {});
    assert.equal(bytes(named), 144);
    assert.equal(said(song, {}), `Cannot write to ${named}: it holds a name of 144 bytes, ${named}, longer than its disk takes: give another --out`);
    assert.equal(said(song, { out: "fit" }), undefined);
  });
  // macOS: 255 bytes a name and 1023 a whole path.
  playing({ root, name: (name) => bytes(name) <= 255, most: 1023 }, (put) => {
    const at = sized(path.join(root, "mac"), 1023);
    const past = sized(path.join(root, "mac"), 1024);
    put(path.join(root, "mac", "song.wav"));
    put(at);
    process.cwd = () => root;
    assert.equal(said(at, { out: "fit" }), undefined);
    for (const track of [past, path.relative(root, past)]) assert.equal(said(track, { out: "fit" }), `Cannot read ${cut(track)}: its whole path is 1024 bytes, longer than the system takes`);
    // Below a folder of an even and one of an odd number of bytes.
    const song = path.join("mac", "song.wav");
    for (const folder of ["o", "oo"]) {
      put(path.join(root, folder, "there"));
      assert.equal(said(song, { out: sized(path.join(root, folder, "new"), 1023 - ROOM) }), undefined, folder);
      const deep = sized(path.join(root, folder, "new"), 1024 - ROOM);
      assert.equal(said(song, { out: deep }), `Cannot write to ${cut(deep)}: its whole path is 971 bytes, 1024 with what musicfit makes in it, longer than the system takes: give another --out`, folder);
    }
    // A name of 250 bytes, which the disk takes, below a folder so deep that
    // the whole path is past what the system takes.
    const folder = sized(path.join(root, "deep"), 800);
    put(path.join(folder, "there"));
    const out = path.join(folder, "n".repeat(250));
    assert.equal(said(song, { out }), `Cannot write to ${cut(out)}: its whole path is 1051 bytes, 1104 with what musicfit makes in it, longer than the system takes: give another --out`);
    assert.equal(said(song, { out: BETWEEN[0] }), `Cannot write to ${cut(BETWEEN[0])}: it holds a name of 256 bytes, ${cut(BETWEEN[0])}, longer than its disk takes: give another --out`);
    // Through a link that leads nowhere, as to a disk that is not mounted,
    // which was told as a link to a name too long for its disk.
    fs.symlinkSync("nowhere", path.join(root, "disk"));
    const away = sized(path.join(root, "disk"), 1024);
    assert.equal(said(away, { out: "fit" }), `Cannot read ${cut(away)}: its whole path is 1024 bytes, longer than the system takes`);
    assert.equal(said(sized(path.join(root, "disk"), 1023), { out: "fit" }), `Cannot read ${cut(sized(path.join(root, "disk"), 1023))}: no such file`);
    const kept = sized(path.join(root, "disk"), 1024 - ROOM);
    assert.equal(said(song, { out: kept }), `Cannot write to ${cut(kept)}: its whole path is 971 bytes, 1024 with what musicfit makes in it, longer than the system takes: give another --out`);
  });
});

// Windows says of such a name only that nothing is there, and mkdir refused it
// (EINVAL) once the run's work was done.
test("on Windows an --out with a name that holds one of < > : \" | ? * or a control character, which Windows takes in none, is refused before any work, itself or a folder on the way not made yet, and one that ends in a dot or a blank, NUL and a file to read are not", () => {
  const { files } = require("../skills/musicfit/scripts/lib/fit");
  const { file } = fixture("house");
  const said = (track, out) => {
    try {
      files(track, { out });
      return undefined;
    } catch (err) {
      return err.message;
    }
  };
  const platform = Object.getOwnPropertyDescriptor(process, "platform");
  try {
    Object.defineProperty(process, "platform", { ...platform, value: "win32" });
    for (const [sign, words] of [...[...'<>:"|?*'].map((sign) => [sign, `a ${sign}`]), ["\n", "a control character"], ["\x1f", "a control character"]]) {
      for (const out of [`take ${sign} one`, path.join(dir, "made", `take ${sign}`, "fit")]) assert.equal(said(file, out), `Cannot write to ${cut(out)}: it holds a name with ${words} in it, which Windows takes in no name: give another --out`);
    }
    for (const out of ["fit", path.join(dir, "ends. ", "NUL"), "aux.txt", "a&b (1)%;'", "\u7f16\u66f2"]) assert.equal(said(file, out), undefined, out);
    assert.equal(said("take: one.wav", "fit"), "Cannot read take: one.wav: no such file");
  } finally {
    Object.defineProperty(process, "platform", platform);
  }
  if (process.platform !== "win32") assert.equal(said(file, "take: one?"), undefined);
});

test("on an NTFS disk, by ntfs-3g, runs from a folder named in 99 Japanese letters, 297 bytes, with a track, a --params-once file and an out folder of names of up to 765 bytes, given whole or from that folder, end well, as nothing there is past what the disk takes", { skip: ["mkntfs", "ntfs-3g", "fusermount"].some((tool) => spawnSync("sh", ["-c", `command -v ${tool}`]).status !== 0) && "mkntfs, ntfs-3g or fusermount is not on this system" }, (t) => {
  const image = path.join(dir, "paths-ntfs.img");
  const mount = path.join(dir, "paths-ntfs");
  fs.mkdirSync(mount);
  fs.writeFileSync(image, "");
  fs.truncateSync(image, 64 * 1048576);
  const made = spawnSync("mkntfs", ["-F", "-f", "-Q", image], { encoding: "utf8" });
  assert.equal(made.status, 0, made.stderr);
  const mounted = spawnSync("ntfs-3g", ["-o", `uid=${process.getuid()},gid=${process.getgid()}`, image, mount], { encoding: "utf8" });
  if (mounted.status !== 0) {
    t.skip(`ntfs-3g could not mount the image here: ${mounted.stderr.trim()}`);
    return;
  }
  try {
    const start = path.join(mount, "日".repeat(99));
    fs.mkdirSync(start);
    const song = `${"é".repeat(200)}.wav`;
    fs.copyFileSync(fixture("house").file, path.join(start, song));
    const deep = "日".repeat(255);
    for (const [object, out, files] of [
      [{ track: song, analyze: true }, outDir(song, { analyze: true }), ["FIT.md", "cues.json", "seams.png"]],
      [{ track: song, analyze: true, out: path.join(deep, "read") }, path.join(deep, "read"), ["FIT.md", "cues.json", "seams.png"]],
      [{ track: path.join(start, song), length: 12, out: path.join(start, deep, "fit") }, path.join(deep, "fit"), ["FIT.md", "cues.json", "fitted.wav", "seams.png"]],
    ]) {
      const r = once(object, { cwd: start });
      assert.equal(r.status, 0, r.stderr);
      assert.ok(!r.left);
      assert.deepEqual(fs.readdirSync(path.join(start, out)).sort(), files);
      assert.deepEqual(fs.readdirSync(path.dirname(path.join(start, out))).filter((name) => name.startsWith(".")), []);
    }
    // What this disk does not take, build has refused.
    assert.equal(once({ track: song, analyze: true, out: `${deep}a` }, { cwd: start }).status, 2);
  } finally {
    const off = spawnSync("fusermount", ["-u", mount], { encoding: "utf8" });
    assert.equal(off.status, 0, `the NTFS image is still mounted at ${mount}: ${off.stderr}`);
  }
});

test("a link to a name its disk does not take is told as that for a track, itself or a folder on the way, and for an --out on the way as a link to a folder that is not there, and itself as a link, which no run writes through", { skip: posix || (takes(BETWEEN[0]) && "the disk of the temp folder takes a name of 256 bytes") }, () => {
  const { file } = fixture("house");
  const cwd = path.join(dir, "links");
  fs.mkdirSync(cwd);
  const [name] = BETWEEN;
  fs.symlinkSync(name, path.join(cwd, "link"));
  for (const track of ["link", "link/song.wav"]) {
    const r = once({ track, analyze: true, out: "o" }, { cwd, env: NOWHERE });
    assert.equal(r.status, 1);
    assert.equal(r.stderr, `musicfit: Cannot read ${track}: it goes through a link to a name too long for its disk, and job.json was removed\n`);
  }
  for (const [out, why] of [["link", "it is a link, and musicfit writes to no folder that is one: give the folder it leads to as --out"], ["link/fit", `link is a link to ${name}, which is not there`]]) {
    const r = once({ track: file, analyze: true, out }, { cwd });
    assert.equal(r.status, 1);
    assert.equal(r.stderr, `musicfit: Cannot write to ${out}: ${why}, and job.json was removed\n`);
  }
  assert.deepEqual(fs.readdirSync(cwd), ["link"]);
});

test("a run started in a folder whose own path the system does not name, past 4095 bytes, is refused before any work in words that say so, and not that the folder is gone", { skip: posix }, () => {
  const { file } = fixture("house");
  const root = path.join(dir, "past");
  fs.mkdirSync(root);
  // Made and entered one folder at a time, as no path names the last one, and
  // removed by rm, which walks down the same way.
  const here = process.cwd();
  const into = (letters) => {
    fs.mkdirSync("d".repeat(letters));
    process.chdir("d".repeat(letters));
  };
  try {
    process.chdir(root);
    // The first of 4096 bytes, of which the system says ENOBUFS, and one
    // past it.
    for (let rest = 4096 - Buffer.byteLength(process.cwd()); rest; ) {
      const letters = rest <= 251 ? rest - 1 : rest < 260 ? 200 : 250;
      into(letters);
      rest -= letters + 1;
    }
    for (const size of [4096, 4096 + 251]) {
      if (size > 4096) into(250);
      const r = spawnSync(process.execPath, [CLI, file, "--analyze", "--out", path.join(dir, "from-past")], { encoding: "utf8", env: NOWHERE });
      assert.equal(r.stderr, "musicfit: The folder musicfit was started in has a path longer than the system takes: run it from a folder nearer the root\n", `${size}`);
      assert.equal(r.status, 1);
      assert.ok(!fs.existsSync(path.join(dir, "from-past")));
    }
  } finally {
    process.chdir(here);
    spawnSync("rm", ["-rf", root]);
  }
});

test("a run started in a folder that was removed is refused before any work in words that say so, whatever its paths", { skip: posix }, () => {
  const { file } = fixture("house");
  const out = path.join(dir, "from-removed");
  for (const args of [["song.wav", "--analyze"], [file, "--analyze"], [file, "--analyze", "--out", out]]) {
    const gone = fs.mkdtempSync(path.join(dir, "gone-"));
    const r = spawnSync("sh", ["-c", 'cd "$1" && rmdir "$1" && shift && exec "$@"', "sh", gone, process.execPath, CLI, ...args], { encoding: "utf8", env: NOWHERE });
    assert.equal(r.status, 1, r.stderr);
    assert.equal(r.stderr, "musicfit: The folder musicfit was started in is not there any more: run it from one that is there\n");
  }
  assert.ok(!fs.existsSync(out));
});

test("a --params-once file is left as it was, as the refusal says, where the folder the run was started in refuses it: one that was removed, one whose path the system does not name or does not give, as macOS one the terminal has no permission for, and one that makes the whole path of a track or of an out folder longer than its bound; and a run by the flags says the same with no usage after it", { skip: posix }, () => {
  const { file } = fixture("house");
  const root = path.join(dir, "start");
  const from = (object, flags, words, before = []) => {
    const job = path.join(dir, "start.json");
    const text = JSON.stringify(object);
    fs.writeFileSync(job, text);
    const r = spawnSync(process.execPath, [...before, CLI, "--params-once", job], { encoding: "utf8", env: NOWHERE });
    assert.equal(r.stderr, `musicfit: ${words}, and ${cut(job)} was left as it was\n`);
    assert.equal(r.status, 1);
    // The file by its name there: no link on its way can be told, for which
    // lib/params.js asks for a whole path, and no run works there with one.
    if (before.length) {
      const near = spawnSync(process.execPath, [...before, CLI, "--params-once", "start.json"], { cwd: dir, encoding: "utf8", env: NOWHERE });
      assert.equal(near.stderr, `musicfit: ${words}, and start.json was left as it was\n`);
      assert.equal(near.status, 1);
    }
    assert.equal(fs.readFileSync(job, "utf8"), text);
    fs.rmSync(job);
    const byFlags = spawnSync(process.execPath, [...before, CLI, ...flags], { encoding: "utf8", env: NOWHERE });
    assert.equal(byFlags.stderr, `musicfit: ${words}\n`);
    assert.equal(byFlags.status, 1);
  };
  const whole = [{ track: file, analyze: true, out: path.join(dir, "never"), json: false }, [file, "--analyze", "--out", path.join(dir, "never")]];
  const relative = [{ track: "song.wav", analyze: true }, ["song.wav", "--analyze"]];
  // The system's answers, stood in for: ENOENT of a folder that was removed,
  // ENOBUFS, ERANGE and ENAMETOOLONG of one past 4095 bytes, and EPERM.
  const stand = path.join(dir, "start-cwd.js");
  for (const [code, words] of [
    ["ENOENT", "The folder musicfit was started in is not there any more: run it from one that is there"],
    ...["ENOBUFS", "ERANGE", "ENAMETOOLONG"].map((code) => [code, "The folder musicfit was started in has a path longer than the system takes: run it from a folder nearer the root"]),
    ["EPERM", "The system does not give the path of the folder musicfit was started in (EPERM): run it from another folder"],
  ]) {
    fs.writeFileSync(stand, `process.cwd = () => {
  throw Object.assign(new Error("${code}: uv_cwd"), { code: "${code}", syscall: "uv_cwd" });
};
`);
    for (const [object, flags] of [whole, relative]) from(object, flags, words, ["--require", stand]);
  }
  if (long) return;
  // A folder of 4030 bytes to start in, and names given from it.
  const start = sized(root, 4030);
  fs.mkdirSync(start, { recursive: true });
  const here = process.cwd();
  try {
    process.chdir(start);
    const far = `${"t".repeat(70)}.wav`;
    from({ track: far, analyze: true, out: path.join(dir, "never") }, [far, "--analyze", "--out", path.join(dir, "never")], `Cannot read ${far}: from the folder musicfit runs in its whole path is ${4031 + far.length} bytes, longer than any file's path: give it from a folder nearer the root`);
    from({ track: file, analyze: true, out: "o".repeat(60) }, [file, "--analyze", "--out", "o".repeat(60)], `Cannot write to ${"o".repeat(60)}: from the folder musicfit runs in its whole path is 4091 bytes, and an out folder takes at most 4042, as musicfit makes paths up to 53 bytes longer in it: give a shorter --out, or run musicfit from a folder nearer the root`);
    // An address is told as one, however long.
    const address = `https://example.com/${"s".repeat(100)}.mp3`;
    const r = spawnSync(process.execPath, [CLI, address, "--analyze", "--out", path.join(dir, "never")], { encoding: "utf8", env: NOWHERE });
    assert.equal(r.stderr, `musicfit: Cannot read ${quoted(address)}: musicfit reads files, not addresses, so give it the file saved from that address\n`);
  } finally {
    process.chdir(here);
  }
  assert.deepEqual(fs.readdirSync(start), []);
  assert.ok(!fs.existsSync(path.join(dir, "never")));
});

test("every path ffmpeg is handed is whole, or a name in the hidden folder the call runs in, with a relative track, --voice, --video and --out and with TMPDIR=./tmp, which each call is handed whole too, so what a wrapper in ffmpeg's place makes there is made where it was meant, whatever folder the call runs in, and musicfit itself makes nothing there; the longest path of them is the room an out folder's path leaves", { skip: process.platform === "win32" ? "the wrapper is a shell script" : false }, () => {
  const real = process.env.FFMPEG_PATH ? path.resolve(process.env.FFMPEG_PATH) : spawnSync("sh", ["-c", "command -v ffmpeg"], { encoding: "utf8" }).stdout.trim();
  const root = path.join(fs.realpathSync(dir), "temp");
  const start = path.join(root, "start");
  const temp = path.join(start, "tmp");
  fs.mkdirSync(temp, { recursive: true });
  for (const name of ["song.wav", "voice.wav"]) fs.copyFileSync(fixture(name === "song.wav" ? "house" : "voice").file, path.join(start, name));
  const drawn = spawnSync(real, ["-hide_banner", "-nostdin", "-v", "error", "-f", "lavfi", "-i", "color=c=gray:s=64x36:r=25:d=12", "-c:v", "mpeg4", path.join(start, "film.mp4")], { encoding: "utf8" });
  assert.equal(drawn.status, 0, drawn.stderr);
  // The wrapper notes the folder a call runs in, the TMPDIR it was handed and
  // its arguments, in one write, as two calls can run at once, and makes a file
  // of its own in TMPDIR first, as mktemp does, which it takes away again.
  const seen = path.join(root, "seen");
  const wrapper = path.join(root, "ffmpeg");
  fs.writeFileSync(wrapper, `#!/bin/sh\nkept=$(mktemp "$TMPDIR/wrapped-XXXXXX") || exit 9\nrm -f "$kept"\nsaid=$(printf '%s\\t' "$(pwd -P)" "$TMPDIR" "$@")\nprintf '%s\\n' "$said" >> '${seen}'\nexec '${real}' "$@"\n`, { mode: 0o755 });
  const r = once({ track: "song.wav", voice: "voice.wav", video: "film.mp4", "video-sound": "drop", length: "300f", out: "fits/new" }, { cwd: start, env: { ...process.env, TMPDIR: "./tmp", FFMPEG_PATH: wrapper } });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(fs.existsSync(path.join(start, "fits/new/video.mp4")));
  assert.deepEqual(fs.readdirSync(temp), []);
  const calls = fs.readFileSync(seen, "utf8").trim().split("\n").map((line) => line.replace(/\t$/, "").split("\t"));
  const given = ["song.wav", "voice.wav", "film.mp4"].map((name) => path.join(start, name));
  const hidden = new RegExp(`^${path.join(start, "fits").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/\\.musicfit-part-\\d+-[0-9a-f]{8}/`);
  const ran = new Set();
  let files = 0;
  let longest = 0;
  for (const [cwd, tmpdir, ...args] of calls) {
    ran.add(cwd === start ? "start" : hidden.test(`${cwd}/`) ? "hidden" : cwd);
    assert.equal(tmpdir, temp, cwd);
    // What a call reads, after each -i, and what it writes, its last word.
    for (const file of [...args.flatMap((arg, i) => (args[i - 1] === "-i" ? [arg] : [])), args.at(-1)]) {
      if (/^(?:-|pipe:\d|-version)$/.test(file)) continue;
      files++;
      if (path.isAbsolute(file)) assert.ok(given.includes(file) || hidden.test(file), `${cwd}: ${file}`);
      else assert.ok(!file.includes("/") && hidden.test(`${cwd}/`), `${cwd}: ${file}`);
      const whole = path.resolve(cwd, file);
      if (hidden.test(whole)) longest = Math.max(longest, bytes(whole.slice(path.join(start, "fits").length).replace(/part-\d+-/, "part-9999999-")));
    }
  }
  assert.deepEqual([...ran].sort(), ["hidden", "start"]);
  // The longest of them, for a pid of 7 digits, Linux's most, is the room an
  // out folder's path leaves.
  assert.equal(longest, ROOM);
  assert.ok(files >= 8, `${files} files in ${calls.length} calls`);
});

test("a track, a voice or a video is held to a whole path of 4095 bytes: build takes 4095 bytes in é and emoji and refuses 4096, and a relative one at the least one byte more than it reads, from the root", { skip: posix }, () => {
  for (const letter of ["é", "\u{1F3B5}"]) {
    const at = sized("/abs", PATH_MOST - (PATH_MOST % bytes(letter)), letter);
    const past = sized("/abs", PATH_MOST + 1, letter);
    assert.equal(judged({ track: at, length: "30", voice: at, video: at, "video-sound": "drop" }), undefined, letter);
    assert.equal(judged({ track: past, length: "30" }), `The track's name is 4096 bytes, longer than any file's path: ${cut(past)}`, letter);
    assert.equal(judged({ track: "/abs/song.mp3", length: "30", voice: past }), `--voice takes a path, and was given 4096 bytes, longer than any file's path: ${cut(past)}`, letter);
  }
  // A relative path is a byte longer at the least once whole, from the root;
  // the .. it starts with climb no higher. The system takes no path of more
  // than 4095 bytes as it is given, whatever its .. make of it.
  const relative = sized("", PATH_MOST, "a").slice(1);
  assert.equal(bytes(relative), PATH_MOST - 1);
  assert.equal(judged({ track: relative, length: "30" }), undefined);
  assert.equal(judged({ track: `${relative}a`, length: "30" }), `The track's name is 4096 bytes at the least from any folder, longer than any file's path: ${cut(`${relative}a`)}`);
  const climbs = `../../${relative.slice(6)}a`;
  assert.equal(bytes(climbs), PATH_MOST);
  assert.equal(judged({ track: climbs, length: "30" }), undefined);
  assert.equal(judged({ track: `${climbs}a`, length: "30" }), `The track's name is 4096 bytes, longer than any file's path: ${cut(`${climbs}a`)}`);
});

test("a real run in an out folder of 4042 bytes, there already or not, ends well and leaves no hidden folder; where the folder the run starts in makes an out folder's whole path, the folder named after the track or a relative track longer than the bounds, the run is refused before any work in musicfit's words and makes no folder", { skip: long }, () => {
  const { file } = fixture("house");
  const root = path.join(dir, "edge");
  for (const [kind, there] of [["there", true], ["new", false]]) {
    const out = sized(path.join(root, kind), OUT_MOST);
    fs.mkdirSync(there ? out : path.dirname(out), { recursive: true });
    const r = kit([file, "--analyze", "--out", out]);
    assert.equal(r.status, 0, `${kind}: ${r.stderr.slice(-300)}`);
    assert.deepEqual(fs.readdirSync(out).sort(), ["FIT.md", "cues.json", "seams.png"], kind);
    assert.deepEqual(fs.readdirSync(path.dirname(out)).filter((name) => name.startsWith(".musicfit") || name.startsWith("musicfit-kept")), [], kind);
  }
  // A slash at its end counts for nothing.
  const slashed = kit([file, "--analyze", "--out", `${sized(path.join(root, "new"), OUT_MOST)}/`]);
  assert.equal(slashed.status, 0, slashed.stderr.slice(-300));
  // A folder of 4030 bytes to start in.
  const start = sized(path.join(root, "start"), 4030);
  fs.mkdirSync(start, { recursive: true });
  const near = path.join(start, "o".repeat(30));
  const words = (named, size, give = "a shorter --out") => `musicfit: Cannot write to ${cut(named)}: from the folder musicfit runs in its whole path is ${size} bytes, and an out folder takes at most 4042, as musicfit makes paths up to 53 bytes longer in it: give ${give}, or run musicfit from a folder nearer the root\n`;
  const relativeOut = kit([file, "--analyze", "--out", "o".repeat(60)], { cwd: start });
  assert.equal(relativeOut.status, 1, relativeOut.stderr);
  assert.equal(relativeOut.stderr, words("o".repeat(60), 4091));
  const named = kit([file, "--analyze"], { cwd: start });
  assert.equal(named.status, 1, named.stderr);
  assert.equal(named.stderr, words(outDir(file, { analyze: true }), bytes(path.join(start, outDir(file, { analyze: true }))), "a folder with --out"));
  assert.deepEqual(fs.readdirSync(start), []);
  // A relative track whose whole path is longer than 4095 bytes, put there
  // by its name from its own folder, as its whole path names no file.
  fs.mkdirSync(near);
  const here = process.cwd();
  try {
    process.chdir(near);
    fs.copyFileSync(file, "t".repeat(60) + ".wav");
  } finally {
    process.chdir(here);
  }
  const track = path.join("o".repeat(30), "t".repeat(60) + ".wav");
  const relativeTrack = kit([track, "--analyze", "--out", path.join(root, "never")], { cwd: start });
  // Taken away by its name from its own folder, as the folder helpers.js
  // removes once the tests have run could not take it away whole.
  try {
    process.chdir(near);
    fs.unlinkSync("t".repeat(60) + ".wav");
  } finally {
    process.chdir(here);
  }
  assert.equal(relativeTrack.status, 1, relativeTrack.stderr);
  assert.equal(relativeTrack.stderr, `musicfit: Cannot read ${cut(track)}: from the folder musicfit runs in its whole path is ${bytes(start) + 1 + bytes(track)} bytes, longer than any file's path: give it from a folder nearer the root\n`);
  assert.ok(!fs.existsSync(path.join(root, "never")));
});

test("the folder named after a track takes at most 237 bytes of its name, so musicfit-<name>.analysis is within a name's 255 bytes: 59 letters of 4 bytes and a letter of 1, 237 bytes, are kept whole, a letter of 2 in its place, 238, and 60 of 4, 240 bytes, are cut, with a hash, where 60 letters of fewer bytes were kept", () => {
  const ext = "\u{20000}";
  const analysis = (name) => outDir(`${name}.wav`, { analyze: true });
  assert.equal(slug(`${ext.repeat(59)}a.wav`), `${ext.repeat(59)}a`);
  assert.equal(bytes(analysis(`${ext.repeat(59)}a`)), 255);
  for (const name of [`${ext.repeat(59)}α`, ext.repeat(60)]) {
    const made = slug(`${name}.wav`);
    assert.match(made, /^(\u{20000})+-[0-9a-f]{6}$/u, name);
    assert.ok(bytes(analysis(name)) <= 255, `${bytes(analysis(name))}`);
  }
  assert.equal(slug(`${"α".repeat(60)}.wav`), "α".repeat(60));
  assert.equal(slug(`${"a".repeat(60)}.wav`), "a".repeat(60));
});
