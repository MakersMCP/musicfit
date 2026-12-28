"use strict";

// What a run leaves in its folder: a run that fails, is refused or is
// stopped leaves the earlier files as they were and adds nothing; a run
// that ends well leaves exactly its own files.

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");
const test = require("node:test");
const { writeWav } = require("./synth");
const { fixture, outDir, dir } = require("./helpers");
const out = require("../skills/musicfit/scripts/lib/out");
const { fit, files } = require("../skills/musicfit/scripts/lib/fit");
const { decode, measure } = require("../skills/musicfit/scripts/lib/audio");
const { probe } = require("../skills/musicfit/scripts/lib/video");
const { cut } = require("../skills/musicfit/scripts/lib/params");
// A note as FIT.md writes it: on one line, its Markdown escaped, as a
// folder's path can hold a character Markdown reads.
const { md, oneLine } = require("../skills/musicfit/scripts/lib/report");
const { READS } = require("../skills/musicfit/scripts/lib/media");

const CLI = path.resolve(__dirname, "../skills/musicfit/scripts/musicfit.js");
const FIXTURES = path.join(__dirname, "fixtures");
const posix = { skip: process.platform === "win32" ? "the stand-ins are shell scripts" : false };

const cli = (args, env = {}) => spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", env: { ...process.env, ...env } });

// A path in a folder the run holds by that folder's name: on Linux the run
// goes by its descriptor (hold() in out.js).
const byName = (at) => String(at).replace(/^\/proc\/self\/fd\/\d+/, (way) => fs.readlinkSync(way).replace(fs.realpathSync(dir), dir));

// The number of a process that has ended.
function deadPid() {
  return spawnSync(process.execPath, ["-e", ""]).pid;
}

// Every entry of a folder, hidden ones too, with a hash of each file.
function snapshot(folder) {
  const out = {};
  for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
    const at = path.join(folder, entry.name);
    out[entry.name] = entry.isDirectory() ? snapshot(at) : crypto.createHash("md5").update(fs.readFileSync(at)).digest("hex");
  }
  return out;
}

// A good fit with a voice: the five files a run writes.
function goodFit(name) {
  const { file } = fixture("house");
  const out = outDir(name);
  const run = cli([file, "--length", "12", "--hit", "8", "--voice", fixture("voice").file, "--out", out]);
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(Object.keys(snapshot(out)).sort(), ["FIT.md", "cues.json", "fitted.wav", "mix.wav", "seams.png"]);
  return out;
}

test("a run that fails at its end leaves the earlier files as they were and adds nothing", posix, () => {
  const out = goodFit("fails-late");
  const before = snapshot(out);
  const { file } = fixture("house");
  // A longer fit, so every file would differ, whose last write fails.
  const run = cli([file, "--length", "14", "--voice", fixture("voice").file, "--out", out], { FFMPEG_PATH: path.join(FIXTURES, "failmix", "ffmpeg") });
  assert.equal(run.status, 1);
  // The earlier files took room too: they stay until the new ones are in place.
  assert.match(run.stderr, new RegExp(`musicfit: Cannot write to ${quote(out)}: the disk is full\\. ${quote(ROOM)}\n$`));
  assert.deepEqual(snapshot(out), before);
  assert.deepEqual(fs.readdirSync(path.dirname(out)).filter((e) => e.startsWith(".musicfit-")), []);
});

// Runs the CLI until it starts writing a WAV, then sends it `signal`. With
// `twice`, the run has a process group of its own, which gets the signal,
// and the run gets it again a moment later, as makersmcp's supervisor
// passes a cancel on. Resolves with how it ended and the ffmpeg stand-in's
// process number.
function stopWhileWriting(args, signal, { twice = false } = {}) {
  const mark = path.join(dir, `mark-${signal}-${process.hrtime.bigint()}`);
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI, ...args], { detached: twice, env: { ...process.env, FFMPEG_PATH: path.join(FIXTURES, "slowwav", "ffmpeg"), MUSICFIT_TEST_MARK: mark } });
    let stderr = "";
    child.stderr.on("data", (d) => (stderr += d));
    const started = Date.now();
    const wait = setInterval(() => {
      if (fs.existsSync(mark)) {
        clearInterval(wait);
        if (!twice) return void child.kill(signal);
        process.kill(-child.pid, signal);
        setTimeout(() => child.kill(signal), 1);
      } else if (Date.now() - started > 180000) {
        clearInterval(wait);
        child.kill("SIGKILL");
        reject(new Error(`the run never wrote a WAV: ${stderr}`));
      }
    }, 20);
    child.on("error", reject);
    child.on("exit", (code, sig) => {
      clearInterval(wait);
      const ffmpeg = Number((fs.existsSync(mark) && fs.readFileSync(mark, "utf8").trim()) || 0);
      resolve({ code, signal: sig, stderr, ffmpeg });
    });
  });
}

// Whether a process of that number still runs, once it has had a moment
// to go. One that has ended but was not waited for yet (a zombie, as in a
// container whose first process waits for no one) does not run. Its state is
// read from /proc on Linux, as a small container has no ps.
function stateOf(pid) {
  if (process.platform !== "linux") return spawnSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" }).stdout.trim();
  try {
    return fs.readFileSync(`/proc/${pid}/stat`, "utf8").replace(/^.*\) /s, "");
  } catch {
    return "";
  }
}
async function alive(pid) {
  for (let i = 0; i < 50; i++) {
    try {
      process.kill(pid, 0);
    } catch {
      return false;
    }
    const state = stateOf(pid);
    if (!state || state.startsWith("Z")) return false;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return true;
}

const quote = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// What a full disk says where an earlier run's files are.
const ROOM = "The earlier files there stay until the new ones are in place, so the run needs room for both: free some space, or give another --out";

test("a run stopped with a signal while it writes leaves the earlier files as they were, and ends by that signal", posix, async () => {
  const out = goodFit("stopped");
  const before = snapshot(out);
  const { file } = fixture("house");
  // Ctrl-C, a cancel, a hang-up, Ctrl-\, and the signals a supervisor, a
  // timer and a limit on processor time send. The last two would write a
  // core file raised again: the run ends with their exit code.
  const signals = require("node:os").constants.signals;
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP", "SIGQUIT", "SIGUSR2", "SIGALRM", "SIGXCPU"]) {
    const run = await stopWhileWriting([file, "--length", "14", "--voice", fixture("voice").file, "--out", out], signal);
    if (["SIGQUIT", "SIGXCPU"].includes(signal)) assert.equal(run.code, 128 + signals[signal], `${signal}: ${run.code} ${run.signal} ${run.stderr}`);
    else assert.equal(run.signal, signal, `${signal}: ${run.code} ${run.stderr}`);
    assert.match(run.stderr, new RegExp(`\nmusicfit: stopped, so ${quote(out)} is as it was\n$`));
    assert.deepEqual(snapshot(out), before, signal);
    // The ffmpeg it had started was stopped with it, though only the run got the signal.
    assert.ok(run.ffmpeg > 0, "the stand-in left no process number");
    assert.equal(await alive(run.ffmpeg), false, `${signal}: the ffmpeg of the stopped run is still there`);
  }
  // Into a folder that is not there: nothing is made.
  const fresh = outDir("stopped-fresh");
  const run = await stopWhileWriting([file, "--length", "14", "--out", fresh], "SIGTERM");
  assert.equal(run.signal, "SIGTERM", run.stderr);
  assert.ok(!fs.existsSync(fresh));
  assert.deepEqual(fs.readdirSync(path.dirname(fresh)).filter((e) => e.startsWith(".musicfit-")), []);
});

test("a stop that comes twice, to the process group and then to the run, as makersmcp cancels a job, is handled once", posix, async () => {
  const out = goodFit("stopped-twice");
  const before = snapshot(out);
  const { file } = fixture("house");
  for (let round = 0; round < 4; round++) {
    const run = await stopWhileWriting([file, "--length", "14", "--voice", fixture("voice").file, "--out", out], "SIGTERM", { twice: true });
    assert.equal(run.signal, "SIGTERM", `round ${round}: ${run.code} ${run.stderr}`);
    assert.equal((run.stderr.match(/musicfit: stopped/g) || []).length, 1, `round ${round}: ${run.stderr}`);
    assert.deepEqual(snapshot(out), before, `round ${round}`);
  }
});

test("a refused run into a folder that is not there makes no folder", () => {
  const silent = path.join(dir, "silent-refused.wav");
  writeWav(silent, { rate: 48000, L: new Float32Array(48000 * 6), R: new Float32Array(48000 * 6) });
  const out = path.join(dir, "not-made", "fit");
  const run = cli([silent, "--length", "5", "--drop", "2", "--out", out]);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /The track is silent/);
  assert.ok(!fs.existsSync(path.join(dir, "not-made")));
  assert.deepEqual(fs.readdirSync(dir).filter((e) => e.startsWith(".musicfit-")), []);
});

test("a good run leaves exactly its own files: the earlier run's go, the user's stay", () => {
  const out = goodFit("own-files");
  fs.writeFileSync(path.join(out, "notes.txt"), "mine\n");
  const { file } = fixture("house");
  const plain = cli([file, "--length", "12", "--out", out]);
  assert.equal(plain.status, 0, plain.stderr);
  assert.deepEqual(fs.readdirSync(out).sort(), ["FIT.md", "cues.json", "fitted.wav", "notes.txt", "seams.png"]);
  const read = cli([file, "--analyze", "--out", out]);
  assert.equal(read.status, 0, read.stderr);
  assert.deepEqual(fs.readdirSync(out).sort(), ["FIT.md", "cues.json", "notes.txt", "seams.png"]);
});

test("a folder under the name of a file a run writes stops it before any work, and one under another name stays", () => {
  const { file } = fixture("house");
  const out = outDir("folder-named");
  fs.mkdirSync(path.join(out, "FIT.md"), { recursive: true });
  fs.writeFileSync(path.join(out, "FIT.md", "notes.txt"), "mine\n");
  const run = cli([file, "--length", "12", "--out", out]);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /FIT\.md is a folder, and this run writes its FIT\.md there/);
  assert.doesNotMatch(run.stderr, /Reading/);
  assert.deepEqual(fs.readdirSync(out), ["FIT.md"]);
  assert.equal(fs.readFileSync(path.join(out, "FIT.md", "notes.txt"), "utf8"), "mine\n");
  // A plain fit writes no mix.wav, so a folder of that name is not in its way.
  fs.rmSync(path.join(out, "FIT.md"), { recursive: true });
  fs.mkdirSync(path.join(out, "mix.wav"));
  fs.writeFileSync(path.join(out, "mix.wav", "take.wav"), "mine\n");
  const plain = cli([file, "--length", "12", "--out", out]);
  assert.equal(plain.status, 0, plain.stderr);
  assert.equal(fs.readFileSync(path.join(out, "mix.wav", "take.wav"), "utf8"), "mine\n");
});

function age(folder, minutes) {
  const then = new Date(Date.now() - minutes * 60000);
  const walk = (at) => {
    if (fs.statSync(at).isDirectory()) for (const e of fs.readdirSync(at)) walk(path.join(at, e));
    fs.utimesSync(at, then, then);
  };
  walk(folder);
}

test("the hidden folder a killed run left goes at the next good run once it is old, nothing of it comes back, and a live run's stays", () => {
  const out = goodFit("swept");
  const dead = deadPid();
  // Killed while it put its files in place: the earlier mix.wav moved aside.
  const killed = path.join(out, `.musicfit-part-${dead}-aaaaaaaa`);
  fs.mkdirSync(path.join(killed, ".old"), { recursive: true });
  fs.copyFileSync(path.join(out, "mix.wav"), path.join(killed, ".old", "mix.wav"));
  age(killed, 20);
  const recent = path.join(out, `.musicfit-part-${dead}-bbbbbbbb`);
  fs.mkdirSync(recent);
  const alive = path.join(out, `.musicfit-part-${process.pid}-cccccccc`);
  fs.mkdirSync(alive);
  age(alive, 20);
  const { file } = fixture("house");
  const plain = cli([file, "--length", "12", "--out", out]);
  assert.equal(plain.status, 0, plain.stderr);
  assert.ok(!fs.existsSync(killed), "the killed run's old folder is still there");
  assert.ok(fs.existsSync(recent), "a folder changed in the last 15 minutes went");
  assert.ok(fs.existsSync(alive), "a live run's folder went");
  assert.ok(!fs.existsSync(path.join(out, "mix.wav")), "the killed run's mix.wav came back");
});

test("files made in the hidden folder get the access a default ACL gives the out folder", { skip: process.platform !== "linux" }, (t) => {
  const base = path.join(dir, "acl");
  fs.mkdirSync(base);
  const uid = process.getuid();
  const set = spawnSync("setfacl", ["-m", `d:u:${uid}:rwx,d:g::r-x,d:o::---`, base], { encoding: "utf8" });
  const get = (at) => spawnSync("getfacl", ["-cp", at], { encoding: "utf8" });
  if (set.status !== 0 || get(base).status !== 0) return t.skip("setfacl or getfacl is not there, or this disk has no ACLs");
  const acl = (at) => get(at).stdout;
  const { file } = fixture("house");
  // Made by the run when it put its files in place.
  const made = path.join(base, "made");
  assert.equal(cli([file, "--length", "12", "--out", made]).status, 0);
  fs.mkdirSync(path.join(base, "plain"));
  assert.equal(acl(made), acl(path.join(base, "plain")));
  // There already: files built in the hidden folder inside it.
  fs.writeFileSync(path.join(base, "plain", "by-hand.wav"), "");
  assert.equal(cli([file, "--length", "12", "--out", path.join(base, "plain")]).status, 0);
  for (const name of ["fitted.wav", "cues.json"]) assert.equal(acl(path.join(base, "plain", name)), acl(path.join(base, "plain", "by-hand.wav")), name);
});

test("a commit moves the earlier cues.json aside first and the new one in last, and one that fails half way puts every earlier file back", async () => {
  const folder = goodFit("commit-order");
  const fill = (run) => {
    for (const name of ["fitted.wav", "cues.json", "seams.png", "FIT.md"]) fs.writeFileSync(run.file(name), `new ${name}\n`);
  };
  const real = fs.renameSync;
  const moves = [];
  try {
    fs.renameSync = (from, to) => {
      moves.push([from, to].map((at) => path.relative(folder, byName(at))));
      return real(from, to);
    };
    const run = out.begin(folder);
    fill(run);
    await run.commit();
  } finally {
    fs.renameSync = real;
  }
  const part = (at) => at.replace(/^\.musicfit-part-\d+-[0-9a-f]{8}/, "part");
  assert.deepEqual(moves[0].map(part), ["cues.json", "part/.old/cues.json"]);
  assert.deepEqual(moves[moves.length - 1].map(part), ["part/cues.json", "cues.json"]);
  assert.deepEqual(fs.readdirSync(folder).sort(), ["FIT.md", "cues.json", "fitted.wav", "seams.png"]);

  // A move that fails half way: what had moved goes back.
  const again = goodFit("commit-fails");
  const earlier = snapshot(again);
  let count = 0;
  try {
    fs.renameSync = (from, to) => {
      if (++count === 4) throw Object.assign(new Error("not now"), { code: "EIO" });
      return real(from, to);
    };
    const run = out.begin(again);
    fill(run);
    await assert.rejects(run.commit(), /Could not put the new files in .*: not now\. .* is as it was\./);
    run.abort();
  } finally {
    fs.renameSync = real;
  }
  assert.deepEqual(snapshot(again), earlier);
});

test("a commit that fails never moves back over a file that came in its place, nor takes away one that is not its own", async () => {
  const folder = goodFit("commit-guarded");
  const real = fs.renameSync;
  let count = 0;
  try {
    // The third move puts the new fitted.wav in; at the fourth, another
    // program has put a file of its own there, and the move fails.
    fs.renameSync = (from, to) => {
      if (++count === 4) {
        fs.rmSync(path.join(folder, "fitted.wav"));
        fs.writeFileSync(path.join(folder, "fitted.wav"), "another program's\n");
        throw Object.assign(new Error("not now"), { code: "EIO" });
      }
      return real(from, to);
    };
    const run = out.begin(folder);
    for (const name of ["fitted.wav", "cues.json", "seams.png", "FIT.md"]) fs.writeFileSync(run.file(name), `new ${name}\n`);
    await assert.rejects(run.commit(), /\. The earlier fitted\.wav could not be put back: it is in .*musicfit-kept-[^/]+\/\.old\.$/);
    run.abort();
  } finally {
    fs.renameSync = real;
  }
  assert.equal(fs.readFileSync(path.join(folder, "fitted.wav"), "utf8"), "another program's\n");
  assert.equal(JSON.parse(fs.readFileSync(path.join(folder, "cues.json"), "utf8")).musicfit, require("../package.json").version);
  const kept = fs.readdirSync(folder).find((e) => e.startsWith("musicfit-kept-"));
  assert.ok(fs.existsSync(path.join(folder, kept, ".old", "fitted.wav")), "the earlier fitted.wav is not in the kept folder");
});

test("two runs that put their files in one folder at the same moment take turns, and the later one's files are what is left", async () => {
  const folder = goodFit("taking-turns");
  const fill = async (run, who) => {
    for (const name of ["fitted.wav", "seams.png", "FIT.md"]) fs.writeFileSync(run.file(name), `${who} ${name}\n`);
    await out.record(run, { musicfit: "test", file: "fitted.wav", mix: null, video: null, run: who });
  };
  const a = out.begin(folder);
  await fill(a, "A");
  const b = out.begin(folder);
  await fill(b, "B");
  const real = fs.renameSync;
  let later = null;
  try {
    // B ends while A moves its first file, as another process would.
    fs.renameSync = (from, to) => {
      const done = real(from, to);
      if (!later) later = b.commit();
      return done;
    };
    await a.commit();
  } finally {
    fs.renameSync = real;
  }
  await later;
  for (const name of ["fitted.wav", "seams.png", "FIT.md"]) assert.equal(fs.readFileSync(path.join(folder, name), "utf8"), `B ${name}\n`);
  assert.equal(JSON.parse(fs.readFileSync(path.join(folder, "cues.json"), "utf8")).run, "B");
  assert.deepEqual(fs.readdirSync(folder).sort(), ["FIT.md", "cues.json", "fitted.wav", "seams.png"]);
});

test("a file another run adds while this one writes its reports stays when this run ends well, as no note of this run names it", async () => {
  const folder = outDir("note-race");
  fs.mkdirSync(folder);
  const writes = ["fitted.wav", "cues.json", "seams.png", "FIT.md"];
  const a = out.begin(folder);
  for (const name of ["fitted.wav", "seams.png", "FIT.md", "video.mp4"]) fs.writeFileSync(a.file(name), `A ${name}\n`);
  await out.record(a, { musicfit: "test", file: "fitted.wav", mix: null, video: { file: "video.mp4" } });
  // B looks at the folder for its note, then A ends well there.
  const b = out.begin(folder);
  assert.deepEqual(await b.removes(writes), []);
  for (const name of ["fitted.wav", "seams.png", "FIT.md"]) fs.writeFileSync(b.file(name), `B ${name}\n`);
  await out.record(b, { musicfit: "test", file: "fitted.wav", mix: null, video: null, run: "B" });
  await a.commit();
  await b.commit();
  assert.deepEqual(fs.readdirSync(folder).sort(), ["FIT.md", "cues.json", "fitted.wav", "seams.png", "video.mp4"]);
  assert.equal(fs.readFileSync(path.join(folder, "video.mp4"), "utf8"), "A video.mp4\n");
  for (const name of ["fitted.wav", "seams.png", "FIT.md"]) assert.equal(fs.readFileSync(path.join(folder, name), "utf8"), `B ${name}\n`);
  assert.equal(JSON.parse(fs.readFileSync(path.join(folder, "cues.json"), "utf8")).run, "B");
});

test("a finished file a virus scanner holds for a moment on Windows is moved all the same, and the AAC encoding stays where ffmpeg wrote it", async () => {
  // Refused twice, as Windows does while another program reads a file just
  // written; the platform is said to be Windows only while the move is tried.
  const film = path.join(dir, "aac-held.mp4");
  const made = spawnSync(process.env.FFMPEG_PATH || "ffmpeg", ["-hide_banner", "-nostdin", "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=160x96:r=25:d=12", "-c:v", "mpeg4", film], { encoding: "utf8" });
  assert.equal(made.status, 0, made.stderr);
  const real = fs.renameSync;
  const platform = Object.getOwnPropertyDescriptor(process, "platform");
  let refused = 0;
  try {
    fs.renameSync = (from, to) => {
      assert.doesNotMatch(from, /sound\.m4a/);
      if (/video\.mp4$/.test(from)) {
        if (refused < 2) {
          refused++;
          Object.defineProperty(process, "platform", { ...platform, value: "win32" });
          throw Object.assign(new Error("held"), { code: "EBUSY" });
        }
        Object.defineProperty(process, "platform", platform);
      }
      return real(from, to);
    };
    await fit(fixture("house").file, { fps: 30, duck: 10, lufs: -14, end: "auto", length: 12, hit: 8, video: film, out: outDir("aac-held") });
  } finally {
    fs.renameSync = real;
    Object.defineProperty(process, "platform", platform);
  }
  assert.equal(refused, 2);
  assert.ok(fs.existsSync(path.join(outDir("aac-held"), "video.mp4")));
});

test("the lock a run killed while it moved its files left is taken over", async () => {
  const folder = goodFit("stale-lock");
  fs.writeFileSync(path.join(folder, out.LOCK), `${require("node:os").hostname()} ${deadPid()}\n`);
  const run = out.begin(folder);
  for (const name of ["fitted.wav", "cues.json", "seams.png", "FIT.md"]) fs.writeFileSync(run.file(name), `new ${name}\n`);
  await run.commit();
  assert.deepEqual(fs.readdirSync(folder).sort(), ["FIT.md", "cues.json", "fitted.wav", "seams.png"]);
});

// A process that has ended and that nobody took up, so its number still
// answers, as in many a container: what the shell turns into never asks for
// the child it started. The shell itself does, before its next words, so the
// child is ended once the shell has turned. Beside it one that runs.
async function untaken(t) {
  const keeper = spawn("/bin/sh", ["-c", "sleep 60 & echo $!; exec sleep 60"], { stdio: ["ignore", "pipe", "ignore"] });
  t.after(() => keeper.kill("SIGKILL"));
  const pid = Number(await new Promise((resolve) => keeper.stdout.once("data", resolve)));
  const told = (of, file) => fs.readFileSync(`/proc/${of}/${file}`, "latin1");
  const until = async (what, holds) => {
    for (const began = Date.now(); !holds(); await new Promise((resolve) => setTimeout(resolve, 5))) assert.ok(Date.now() - began < 40_000, what);
  };
  await until("the shell turns into the other program", () => told(keeper.pid, "cmdline").startsWith("sleep"));
  process.kill(pid, "SIGKILL");
  await until("the child ends", () => /\) Z/.test(told(pid, "stat")));
  process.kill(pid, 0);
  return { ended: pid, runs: keeper.pid };
}

test("the lock and the hidden folder of a run that was killed go where no process takes it up, though its number still answers", { skip: process.platform !== "linux" && "reads /proc", timeout: 60_000 }, async (t) => {
  const { ended, runs } = await untaken(t);
  const folder = goodFit("untaken");
  fs.writeFileSync(path.join(folder, out.LOCK), `${require("node:os").hostname()} ${ended}\n`);
  const hidden = [ended, runs].map((pid) => path.join(folder, `.musicfit-part-${pid}-aaaaaaaa`));
  for (const at of hidden) {
    fs.mkdirSync(path.join(at, ".tmp"), { recursive: true });
    age(at, 20);
  }
  const run = out.begin(folder);
  for (const name of ["fitted.wav", "cues.json", "seams.png", "FIT.md"]) fs.writeFileSync(run.file(name), `new ${name}\n`);
  const started = Date.now();
  await run.commit();
  assert.ok(Date.now() - started < 5_000, `moved in after ${Date.now() - started} ms`);
  assert.deepEqual(hidden.map((at) => fs.existsSync(at)), [false, true]);
  fs.rmdirSync(path.join(hidden[1], ".tmp"));
  fs.rmdirSync(hidden[1]);
  assert.deepEqual(fs.readdirSync(folder).sort(), ["FIT.md", "cues.json", "fitted.wav", "seams.png"]);
});

test("the hidden folder is made only when the run writes its first file, and one that cannot be made leaves nothing and says why", () => {
  const folder = path.join(dir, "lazy", "deeper", "fit");
  const run = out.begin(folder);
  assert.ok(!fs.existsSync(path.join(dir, "lazy")), "begin() made a folder");
  const real = fs.mkdirSync;
  try {
    fs.mkdirSync = (at, ...rest) => {
      if (path.basename(at) === ".tmp") throw Object.assign(new Error(`ENOSPC: no space left on device, mkdir '${at}'`), { code: "ENOSPC" });
      return real(at, ...rest);
    };
    assert.throws(() => run.file("fitted.wav"), new RegExp(`^Error: Cannot write to ${quote(folder)}: the disk is full$`));
  } finally {
    fs.mkdirSync = real;
  }
  run.abort();
  assert.ok(!fs.existsSync(path.join(dir, "lazy")), "a folder made for the hidden one is still there");
  // Where an earlier run's files are, a full disk says they took room too.
  const earlier = goodFit("lazy-full");
  const before = snapshot(earlier);
  const again = out.begin(earlier);
  try {
    fs.mkdirSync = (at, ...rest) => {
      if (path.basename(at).startsWith(".musicfit-part-")) throw Object.assign(new Error(`ENOSPC: no space left on device, mkdir '${at}'`), { code: "ENOSPC" });
      return real(at, ...rest);
    };
    assert.throws(() => again.file("fitted.wav"), new RegExp(`^Error: Cannot write to ${quote(earlier)}: the disk is full\\. ${quote(ROOM)}$`));
  } finally {
    fs.mkdirSync = real;
  }
  again.abort();
  assert.deepEqual(snapshot(earlier), before);
});

test("--analyze and a fit keep their own default folders, so reading a track never replaces its fit, nor the fit of a track whose name starts with Analysis", () => {
  const { file } = fixture("house");
  const cwd = path.join(dir, "defaults");
  fs.mkdirSync(cwd);
  for (const name of ["house.wav", "Analysis House.wav"]) fs.copyFileSync(file, path.join(cwd, name));
  const run = (args) => spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: "utf8" });
  const cues = (folder) => JSON.parse(fs.readFileSync(path.join(cwd, folder, "cues.json"), "utf8"));
  assert.equal(run(["house.wav", "--length", "12"]).status, 0);
  assert.equal(run(["Analysis House.wav", "--length", "12"]).status, 0);
  assert.equal(run(["house.wav", "--analyze"]).status, 0);
  assert.equal(run(["Analysis House.wav", "--analyze"]).status, 0);
  assert.deepEqual(fs.readdirSync(cwd).filter((e) => e.startsWith("musicfit-")).sort(), ["musicfit-analysis-house", "musicfit-analysis-house.analysis", "musicfit-house", "musicfit-house.analysis"]);
  for (const [folder, track] of [["musicfit-house", "house.wav"], ["musicfit-analysis-house", "Analysis House.wav"]]) {
    assert.deepEqual(fs.readdirSync(path.join(cwd, folder)).sort(), ["FIT.md", "cues.json", "fitted.wav", "seams.png"], folder);
    assert.deepEqual([cues(folder).mode, cues(folder).track], ["bars", track], folder);
    assert.deepEqual(fs.readdirSync(path.join(cwd, `${folder}.analysis`)).sort(), ["FIT.md", "cues.json", "seams.png"], `${folder}.analysis`);
    assert.deepEqual([cues(`${folder}.analysis`).mode, cues(`${folder}.analysis`).track], ["analysis", track], `${folder}.analysis`);
  }
});

test("a run killed outright while it analyses the track leaves nothing behind: the hidden folder comes only with the first file, with a video too", posix, async () => {
  const out = goodFit("killed-analysing");
  const before = snapshot(out);
  const fresh = path.join(dir, "killed-fresh", "fit");
  // A video is read before the track, and leaves nothing on the disk.
  const film = path.join(dir, "killed-film.mp4");
  const made = spawnSync(process.env.FFMPEG_PATH || "ffmpeg", ["-hide_banner", "-nostdin", "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=160x96:r=25:d=14", "-c:v", "mpeg4", film], { encoding: "utf8" });
  assert.equal(made.status, 0, made.stderr);
  for (const [folder, video] of [[out, []], [fresh, []], [out, ["--video", film]], [fresh, ["--video", film]]]) {
    const mark = path.join(dir, `decoded-${process.hrtime.bigint()}`);
    const child = spawn(process.execPath, [CLI, fixture("house").file, "--length", "14", ...video, "--out", folder], { env: { ...process.env, FFMPEG_PATH: path.join(FIXTURES, "decoded", "ffmpeg"), MUSICFIT_TEST_MARK: mark } });
    const ended = new Promise((resolve) => child.on("exit", resolve));
    for (let i = 0; i < 12000 && !fs.existsSync(mark); i++) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.ok(fs.existsSync(mark), "the track was never decoded");
    child.kill("SIGKILL");
    await ended;
  }
  assert.deepEqual(snapshot(out), before);
  assert.deepEqual(fs.readdirSync(path.dirname(out)).filter((e) => e.startsWith(".musicfit-")), []);
  assert.ok(!fs.existsSync(path.join(dir, "killed-fresh")), "a folder was made");
});

test("a stop while the track is analysed is heard at once, as the analysis has a thread of its own", posix, async () => {
  // A track that takes seconds to analyse.
  const long = path.join(dir, "long-house.wav");
  const made = spawnSync(process.env.FFMPEG_PATH || "ffmpeg", ["-hide_banner", "-nostdin", "-v", "error", "-y", "-stream_loop", "4", "-i", fixture("house").file, "-c", "copy", long], { encoding: "utf8" });
  assert.equal(made.status, 0, made.stderr);
  const folder = goodFit("stopped-analysing");
  const before = snapshot(folder);
  const mark = path.join(dir, `analysing-${process.hrtime.bigint()}`);
  const child = spawn(process.execPath, [CLI, long, "--length", "30", "--out", folder], { env: { ...process.env, FFMPEG_PATH: path.join(FIXTURES, "analysing", "ffmpeg"), MUSICFIT_TEST_MARK: mark } });
  let stderr = "";
  child.stderr.on("data", (d) => (stderr += d));
  const ended = new Promise((resolve) => child.on("exit", (code, signal) => resolve({ code, signal, at: Date.now() })));
  for (let i = 0; i < 12000 && !fs.existsSync(mark); i++) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(fs.existsSync(mark), "the track was never decoded");
  await new Promise((resolve) => setTimeout(resolve, 300));
  const sent = Date.now();
  child.kill("SIGTERM");
  const end = await ended;
  assert.equal(end.signal, "SIGTERM", `${end.code} ${stderr}`);
  // The tempo is said as soon as the analysis is done: the stop came first.
  assert.doesNotMatch(stderr, /BPM/);
  assert.match(stderr, new RegExp(`\nmusicfit: stopped, so ${quote(folder)} is as it was\n$`));
  assert.ok(end.at - sent < 2000, `the stop took ${end.at - sent} ms`);
  assert.deepEqual(snapshot(folder), before);
});

test("no stretch of a long fit holds the main thread long enough to keep a stop waiting", async () => {
  const { fit } = require("../skills/musicfit/scripts/lib/fit");
  // Made first: making the track is the test's work, not the run's.
  const track = fixture("house").file;
  // The time the main thread itself works between two turns of a timer, so
  // a machine busy with other work, which only makes the turns come late,
  // does not count. Node 22 before 22.19 tells only the time that passed.
  const spent = process.threadCpuUsage ? () => (({ user, system }) => (user + system) / 1000)(process.threadCpuUsage()) : () => Date.now();
  // In one go, the work on ten minutes of sound held it for a second at a
  // time. One fit of three within the bound is enough: a virtual processor's
  // wait for its host counts as the thread's own time, as it did in a busy
  // container, where one fit in four was held for 1.8 s and the others for
  // a third of a second.
  let longest = Infinity;
  for (let runs = 0; runs < 3 && longest >= 500; runs++) {
    longest = 0;
    let last = spent();
    const timer = setInterval(() => {
      const now = spent();
      longest = Math.max(longest, now - last);
      last = now;
    }, 5);
    try {
      await fit(track, { length: 600, hit: 300, out: outDir(`held-${runs}`), fps: 30, duck: 10, lufs: -14, end: "auto", warnings: [] });
    } finally {
      clearInterval(timer);
    }
  }
  assert.ok(longest < 500, `held for ${longest.toFixed(0)} ms`);
});

test("while a track is analysed the run is free to hear a stop: the analysis has a thread of its own", async () => {
  const { analyzeInThread } = require("../skills/musicfit/scripts/lib/thread");
  const { analyze } = require("../skills/musicfit/scripts/lib/analyze");
  const { decode } = require("../skills/musicfit/scripts/lib/audio");
  const samples = await decode(fixture("house").file, { rate: 24000, channels: 1 });
  const alone = analyze(samples.slice(), {});
  let ticks = 0;
  const timer = setInterval(() => ticks++, 5);
  const started = Date.now();
  const a = await analyzeInThread(samples, {});
  const took = Date.now() - started;
  clearInterval(timer);
  assert.ok(ticks >= Math.min(5, took / 20), `${ticks} ticks in ${took} ms`);
  // The same analysis, the bars' distance included.
  assert.equal(a.tempo.bpm, alone.tempo.bpm);
  assert.deepEqual(a.bars, alone.bars);
  assert.equal(a.distance(1, 5), alone.distance(1, 5));
});

test("a stop whose ffmpeg ended a moment before it, as with Ctrl-C to the whole group, is still said and ends by that signal, also while video.mp4 is read back", posix, async () => {
  const film = path.join(dir, "dies-first.mp4");
  const made = spawnSync(process.env.FFMPEG_PATH || "ffmpeg", ["-hide_banner", "-nostdin", "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=160x96:r=25:d=14", "-c:v", "mpeg4", film], { encoding: "utf8" });
  assert.equal(made.status, 0, made.stderr);
  // ffmpeg stopped by Ctrl-C at -v error says nothing and exits with 255:
  // writing fitted.wav, and reading video.mp4 back.
  for (const [dies, video] of [["wav", []], ["readback", ["--video", film]]]) {
    const out = goodFit(`dies-first-${dies}`);
    const before = snapshot(out);
    const child = spawn(process.execPath, [CLI, fixture("house").file, "--length", "14", ...video, "--out", out, "--json"], { env: { ...process.env, FFMPEG_PATH: path.join(FIXTURES, "diesfirst", "ffmpeg"), MUSICFIT_TEST_DIES: dies } });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    const [code, signal] = await new Promise((resolve) => child.on("exit", (...end) => resolve(end)));
    assert.equal(signal, "SIGINT", `${dies}: ${code} ${stderr}`);
    assert.match(stderr, new RegExp(`musicfit: stopped, so ${quote(out)} is as it was\n$`), dies);
    assert.deepEqual(JSON.parse(stdout), { ok: false, error: `stopped, so ${out} is as it was` }, dies);
    assert.deepEqual(snapshot(out), before, dies);
  }
});

test("a process that exits with a run not ended takes its hidden folder with it", () => {
  const folder = path.join(dir, "exits", "fit");
  const script = `const out = require(${JSON.stringify(path.resolve(__dirname, "../skills/musicfit/scripts/lib/out"))}); const run = out.begin(${JSON.stringify(folder)}); require("node:fs").writeFileSync(run.file("fitted.wav"), "half"); process.exit(3);`;
  const run = spawnSync(process.execPath, ["-e", script], { encoding: "utf8" });
  assert.equal(run.status, 3, run.stderr);
  assert.ok(!fs.existsSync(path.join(dir, "exits")), `left: ${fs.existsSync(path.join(dir, "exits")) ? JSON.stringify(snapshot(path.join(dir, "exits"))) : ""}`);
});

test("a file under one of musicfit's names that no musicfit cues.json there lists stops the run before any work, and files under other names stay", () => {
  const { file } = fixture("house");
  const folder = outDir("their-files");
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, "cues.json"), JSON.stringify({ mine: "cue sheet from my editor" }));
  fs.writeFileSync(path.join(folder, "FIT.md"), "my own notes\n");
  const both = cli([file, "--length", "12", "--out", folder]);
  assert.equal(both.status, 1);
  assert.match(both.stderr, new RegExp(`musicfit: ${quote(folder)} holds cues\\.json and FIT\\.md, which no musicfit cues\\.json there lists, and this run would replace them: move them, or give another --out\n`));
  assert.doesNotMatch(both.stderr, /Reading/);
  fs.rmSync(path.join(folder, "cues.json"));
  const one = cli([file, "--length", "12", "--out", folder]);
  assert.equal(one.status, 1);
  assert.match(one.stderr, new RegExp(`musicfit: ${quote(path.join(folder, "FIT.md"))} is a file no musicfit cues\\.json there lists, and this run would replace it: move it, or give another --out\n`));
  assert.equal(fs.readFileSync(path.join(folder, "FIT.md"), "utf8"), "my own notes\n");
  // A mix.wav of the user's, which a run without a voice does not write, stays.
  fs.rmSync(path.join(folder, "FIT.md"));
  fs.writeFileSync(path.join(folder, "mix.wav"), "my mix\n");
  const fits = cli([file, "--length", "12", "--out", folder]);
  assert.equal(fits.status, 0, fits.stderr);
  const again = cli([file, "--length", "12", "--out", folder]);
  assert.equal(again.status, 0, again.stderr);
  assert.equal(fs.readFileSync(path.join(folder, "mix.wav"), "utf8"), "my mix\n");
});

// A fit with a voice and a video of no sound of its own: every file a run
// can write.
function videoFit(name) {
  const film = path.join(dir, `${name}-film.mp4`);
  const made = spawnSync(process.env.FFMPEG_PATH || "ffmpeg", ["-hide_banner", "-nostdin", "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=160x96:r=25:d=12", "-c:v", "mpeg4", film], { encoding: "utf8" });
  assert.equal(made.status, 0, made.stderr);
  const folder = outDir(name);
  const run = cli([fixture("house").file, "--length", "12", "--hit", "8", "--voice", fixture("voice").file, "--video", film, "--out", folder]);
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(fs.readdirSync(folder).sort(), ["FIT.md", "cues.json", "fitted.wav", "mix.wav", "seams.png", "video.mp4"]);
  return { folder, film };
}

const sha256 = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");

test("cues.json gives the size and the SHA-256 of each file the run wrote beside it, and its own SHA-256", () => {
  const { folder } = videoFit("sizes");
  const cues = (at) => JSON.parse(fs.readFileSync(path.join(at, "cues.json"), "utf8"));
  // Every file but cues.json, by its size and its SHA-256; cues.json by the
  // SHA-256 of its text as it was before that entry was added.
  const check = (at, names) => {
    const c = cues(at);
    assert.deepEqual(Object.keys(c.sizes).sort(), names);
    assert.deepEqual(Object.keys(c.sha256).sort(), [...names, "cues.json"].sort());
    for (const name of names) {
      assert.equal(c.sizes[name], fs.statSync(path.join(at, name)).size, name);
      assert.equal(c.sha256[name], sha256(fs.readFileSync(path.join(at, name))), name);
    }
    const own = c.sha256["cues.json"];
    delete c.sha256["cues.json"];
    assert.equal(own, sha256(JSON.stringify(c, null, 2) + "\n"));
  };
  check(folder, ["FIT.md", "fitted.wav", "mix.wav", "seams.png", "video.mp4"]);
  const read = outDir("sizes-analysis");
  const run = cli([fixture("house").file, "--analyze", "--out", read, "--json"]);
  assert.equal(run.status, 0, run.stderr);
  // --json prints cues.json as it is written.
  assert.equal(run.stdout, fs.readFileSync(path.join(read, "cues.json"), "utf8"));
  check(read, ["FIT.md", "seams.png"]);
});

test("an earlier file is read once in a run, whether its folder is named as the user gave it or by its full path, so no long hash holds the main thread later on", async () => {
  const folder = goodFit("read-once");
  const named = path.relative(process.cwd(), folder);
  assert.notEqual(named, folder);
  const names = ["FIT.md", "cues.json", "fitted.wav", "mix.wav", "seams.png"];
  await out.claim(named, names);
  const real = fs.openSync;
  const opened = [];
  try {
    fs.openSync = (at, ...rest) => {
      opened.push(path.basename(String(at)));
      return real(at, ...rest);
    };
    assert.deepEqual(out.earlier(path.resolve(named)).sort(), names);
  } finally {
    fs.openSync = real;
  }
  assert.deepEqual(opened.filter((name) => name !== "cues.json"), []);
});

test("a file changed since the run wrote it is the user's, though it kept its size, and so is a cues.json changed by hand", () => {
  const { file } = fixture("house");
  const folder = goodFit("same-size");
  const refused = (name) => {
    const run = cli([file, "--length", "12", "--voice", fixture("voice").file, "--out", folder]);
    assert.equal(run.status, 1, `${name}: ${run.stderr}`);
    assert.match(run.stderr, new RegExp(`musicfit: ${quote(path.join(folder, name))} is not the ${quote(name)} musicfit wrote there, and this run would replace it: move it, or give another --out\n$`));
    assert.doesNotMatch(run.stderr, /Reading/);
  };
  // A word of FIT.md in capitals, and fitted.wav 3 dB down: the same sizes.
  const notes = path.join(folder, "FIT.md");
  const written = fs.readFileSync(notes, "utf8");
  fs.writeFileSync(notes, written.replace("Where to listen", "WHERE TO LISTEN"));
  assert.equal(fs.statSync(notes).size, Buffer.byteLength(written));
  refused("FIT.md");
  fs.writeFileSync(notes, written);
  const fitted = path.join(folder, "fitted.wav");
  const bytes = fs.readFileSync(fitted);
  const quieter = Buffer.from(bytes);
  for (let at = 44 + 24; at + 3 <= quieter.length; at += 3) quieter.writeIntLE(Math.round(quieter.readIntLE(at, 3) * 0.7), at, 3);
  fs.writeFileSync(fitted, quieter);
  refused("fitted.wav");
  fs.writeFileSync(fitted, bytes);
  // A cue changed by hand: this run cannot vouch for what it lists, so the
  // refusal names them all, and then moving only cues.json is not the way.
  const cuesFile = path.join(folder, "cues.json");
  const text = fs.readFileSync(cuesFile, "utf8");
  fs.writeFileSync(cuesFile, text.replace(/"bpm": (\d+)/, (_, bpm) => `"bpm": ${Number(bpm) + 1}`));
  const refusedAll = cli([file, "--length", "12", "--voice", fixture("voice").file, "--out", folder]);
  assert.equal(refusedAll.status, 1, refusedAll.stderr);
  assert.match(refusedAll.stderr, new RegExp(`musicfit: ${quote(cuesFile)} was changed since musicfit wrote it, so this run cannot vouch for fitted\\.wav, mix\\.wav, seams\\.png and FIT\\.md beside it: move them with it, or give another --out\n$`));
  assert.doesNotMatch(refusedAll.stderr, /Reading/);
  fs.renameSync(cuesFile, `${cuesFile}.moved`);
  const noRecord = cli([file, "--length", "12", "--voice", fixture("voice").file, "--out", folder]);
  assert.equal(noRecord.status, 1, noRecord.stderr);
  assert.match(noRecord.stderr, new RegExp(`musicfit: ${quote(folder)} holds fitted\\.wav, mix\\.wav, seams\\.png and FIT\\.md, which no musicfit cues\\.json there lists, and this run would replace them: move them, or give another --out\n$`));
  fs.renameSync(`${cuesFile}.moved`, cuesFile);
  // The same text with CR LF line ends, as git can leave it, is still musicfit's.
  fs.writeFileSync(cuesFile, text.replace(/\n/g, "\r\n"));
  const run = cli([file, "--length", "12", "--voice", fixture("voice").file, "--out", folder]);
  assert.equal(run.status, 0, run.stderr);
});

test("a file counts as the earlier run's only while it is as that run wrote it, so a copied cues.json never makes the user's files musicfit's", () => {
  const { file } = fixture("house");
  const { folder: made, film } = videoFit("copied-from");
  // cues.json copied into a project folder that holds the user's own film
  // and mix under musicfit's names, as for a Remotion edit.
  const project = outDir("copied-into");
  fs.mkdirSync(project);
  fs.copyFileSync(path.join(made, "cues.json"), path.join(project, "cues.json"));
  fs.copyFileSync(film, path.join(project, "video.mp4"));
  fs.writeFileSync(path.join(project, "mix.wav"), "my own mix\n");
  const before = snapshot(project);
  const both = cli([file, "--length", "12", "--voice", fixture("voice").file, "--video", film, "--out", project]);
  assert.equal(both.status, 1);
  assert.match(both.stderr, new RegExp(`musicfit: ${quote(project)} holds mix\\.wav and video\\.mp4, which are not the files musicfit wrote there, and this run would replace them: move them, or give another --out\n`));
  assert.doesNotMatch(both.stderr, /Reading/);
  assert.deepEqual(snapshot(project), before);
  // A fit that writes neither leaves them as they are.
  const plain = cli([file, "--length", "12", "--out", project]);
  assert.equal(plain.status, 0, plain.stderr);
  const after = snapshot(project);
  assert.deepEqual([after["video.mp4"], after["mix.wav"]], [before["video.mp4"], before["mix.wav"]]);
  assert.deepEqual(Object.keys(after).sort(), ["FIT.md", "cues.json", "fitted.wav", "mix.wav", "seams.png", "video.mp4"]);

  // A FIT.md changed since musicfit wrote it is the user's now; one whose
  // line ends git turned into CR LF is still musicfit's.
  const notes = path.join(project, "FIT.md");
  const written = fs.readFileSync(notes, "utf8");
  fs.writeFileSync(notes, `${written}\nMy notes on the cut.\n`);
  const edited = cli([file, "--length", "12", "--out", project]);
  assert.equal(edited.status, 1);
  assert.match(edited.stderr, new RegExp(`musicfit: ${quote(notes)} is not the FIT\\.md musicfit wrote there, and this run would replace it: move it, or give another --out\n`));
  fs.writeFileSync(notes, written.replace(/\n/g, "\r\n"));
  const crlf = cli([file, "--length", "12", "--out", project]);
  assert.equal(crlf.status, 0, crlf.stderr);

  // A video.mp4 of the size cues.json gives but without musicfit's mark is
  // not musicfit's either: a fit without --video leaves it, and removes the
  // earlier mix.wav, which is musicfit's.
  const unmarked = outDir("unmarked");
  fs.cpSync(made, unmarked, { recursive: true });
  const video = fs.readFileSync(path.join(unmarked, "video.mp4"));
  const at = video.indexOf("a fitted track laid under this picture");
  assert.ok(at > 0, "video.mp4 has no mark");
  video.write("A", at);
  fs.writeFileSync(path.join(unmarked, "video.mp4"), video);
  const fit = cli([file, "--length", "12", "--out", unmarked]);
  assert.equal(fit.status, 0, fit.stderr);
  assert.deepEqual(fs.readdirSync(unmarked).sort(), ["FIT.md", "cues.json", "fitted.wav", "seams.png", "video.mp4"]);
  assert.ok(fs.readFileSync(path.join(unmarked, "video.mp4")).equals(video));
});

test("a run that ends well names the earlier run's files it removed: an analysis in a fit's folder, a fit without --video in the folder of one with it", () => {
  const { file } = fixture("house");
  const { folder } = videoFit("removed-by-analysis");
  const copy = outDir("removed-by-fit");
  fs.cpSync(folder, copy, { recursive: true });
  const said = (run, note) => {
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, new RegExp(`\n  Note    ${quote(note)}\n`));
  };
  const read = cli([file, "--analyze", "--out", folder]);
  const note = `This run removed the earlier fit's fitted.wav, mix.wav and video.mp4 from ${folder}, as it writes none of them.`;
  said(read, note);
  assert.ok(JSON.parse(fs.readFileSync(path.join(folder, "cues.json"), "utf8")).warnings.includes(note));
  assert.ok(fs.readFileSync(path.join(folder, "FIT.md"), "utf8").includes(`\n- ${md(note)}\n`));
  assert.deepEqual(fs.readdirSync(folder).sort(), ["FIT.md", "cues.json", "seams.png"]);
  // A fit with the voice and no video: only video.mp4 goes, and in --json too.
  const fit = cli([file, "--length", "12", "--voice", fixture("voice").file, "--out", copy, "--json"]);
  assert.equal(fit.status, 0, fit.stderr);
  assert.ok(JSON.parse(fit.stdout).warnings.includes(`This run removed the earlier fit's video.mp4 from ${copy}, as it does not write one.`), fit.stdout);
  assert.ok(fs.readFileSync(path.join(copy, "FIT.md"), "utf8").includes(md(`This run removed the earlier fit's video.mp4 from ${copy}`)));
  // Then without the voice: mix.wav goes.
  said(cli([file, "--length", "12", "--out", copy]), `This run removed the earlier fit's mix.wav from ${copy}, as it does not write one.`);
  // A run that writes all the earlier run wrote removes nothing, and says nothing of it.
  const again = cli([file, "--length", "12", "--out", copy]);
  assert.equal(again.status, 0, again.stderr);
  assert.doesNotMatch(again.stdout, /This run removed/);
});

test("an input that is a file the run replaces or removes once it ends well is refused before any work", () => {
  const { file } = fixture("house");
  const folder = goodFit("inputs-inside");
  const copy = path.join(dir, "inputs-inside-track.wav");
  fs.copyFileSync(file, copy);
  const cases = [
    [[path.join(folder, "fitted.wav"), "--length", "10", "--out", folder], /fitted\.wav is the fitted\.wav in .*, which this run replaces once it ends well: copy it somewhere else first, or give another --out/],
    [[copy, "--length", "10", "--voice", path.join(folder, "mix.wav"), "--out", folder], /mix\.wav is the mix\.wav in .*, which this run replaces once it ends well/],
    [[copy, "--length", "10", "--hit", "5", "--out", folder, "--voice", path.join(folder, "fitted.wav")], /fitted\.wav is the fitted\.wav in .*, which this run replaces once it ends well/],
    // Without --voice a run removes the earlier mix.wav.
    [[path.join(folder, "mix.wav"), "--length", "10", "--out", folder], /mix\.wav is the mix\.wav in .*, which this run removes once it ends well/],
  ];
  const before = snapshot(folder);
  for (const [args, message] of cases) {
    const run = cli(args);
    assert.equal(run.status, 1, `${args.join(" ")}: ${run.stderr}`);
    assert.match(run.stderr, message);
    assert.doesNotMatch(run.stderr, /Reading/);
  }
  assert.deepEqual(snapshot(folder), before);
});

// So Node 22.12 to 22.16, 24.0 and 24.1 look at a file on Windows 11: by its own
// name it has no disk, by a link to it it has one.
test("an input given by a link to a file the run replaces is known as that file where a look by its own name gives no disk, and another file is not", () => {
  const { sameFile } = require("../skills/musicfit/scripts/lib/out");
  const folder = path.join(dir, "link-to-own");
  fs.mkdirSync(folder);
  const [own, other, link] = ["fitted.wav", "other.wav", "link.wav"].map((name) => path.join(folder, name));
  for (const file of [own, other]) fs.writeFileSync(file, "x");
  fs.symlinkSync(own, link);
  const { statSync } = fs;
  fs.statSync = (at, ...rest) => {
    const s = statSync(at, ...rest);
    return s && typeof s.dev === "bigint" && !fs.lstatSync(at).isSymbolicLink() ? Object.assign(s, { dev: 0n }) : s;
  };
  try {
    assert.deepEqual([[link, own], [own, link], [own, own], [link, other], [other, own]].map(([a, b]) => sameFile(a, b)), [true, true, true, false, false]);
  } finally {
    fs.statSync = statSync;
  }
});

test("a track named in any script gets a folder of its own, and one with no letters a short hash", () => {
  const { slug } = require("../skills/musicfit/scripts/lib/fit");
  assert.equal(slug("песня один.wav"), "песня-один");
  assert.equal(slug("歌 二.mp3"), "歌-二");
  assert.equal(slug("Şarkı Güzel.mp3"), "sarkı-guzel");
  assert.equal(slug("İstanbul.m4a"), "istanbul");
  assert.equal(slug("Café del Mar (Remix).flac"), "cafe-del-mar-remix");
  // The same name written with a separate accent.
  assert.equal(slug("Cafe\u0301 del Mar (Remix).flac"), "cafe-del-mar-remix");
  assert.equal(slug("موسيقى.wav"), "موسيقى");
  assert.equal(slug("트랙.wav"), "트랙");
  assert.match(slug("!!!.wav"), /^track-[0-9a-f]{6}$/);
  assert.notEqual(slug("!!!.wav"), slug("???.wav"));
  // A sign that needs no letter is no name: an emoji with its variation selector.
  assert.match(slug("\u2764\ufe0f.wav"), /^track-[0-9a-f]{6}$/);
  // Marks that are part of a letter stay: the vowel signs of Hindi, Tamil
  // and Thai, and the й of Russian.
  for (const [a, b] of [["गाना.mp3", "गुना.mp3"], ["काल.wav", "कल.wav"], ["किल.wav", "कल.wav"], ["கானா.mp3", "கனா.mp3"], ["เพลง.mp3", "เพลิง.mp3"], ["мой.wav", "мои.wav"]]) {
    assert.notEqual(slug(a), slug(b), `${a} and ${b}`);
  }
  assert.equal(slug("गाना.mp3"), "गाना");
  assert.equal(slug("เพลิง.mp3"), "เพลิง");
  // A long name is cut, and ends in a hash of the whole of it.
  const long = (n) => `Epic Cinematic Orchestral Trailer Music for a Product Launch Video (${n}).wav`;
  assert.notEqual(slug(long(1)), slug(long(2)));
  assert.match(slug(long(1)), /^epic-cinematic-orchestral-trailer-music-for-a-product-[0-9a-f]{6}$/);
  assert.equal(Array.from(slug(`${"а".repeat(100)}.wav`)).length, 60);
  assert.notEqual(slug(`${"а".repeat(100)}.wav`), slug(`${"а".repeat(99)}б.wav`));

  const cwd = path.join(dir, "scripts");
  fs.mkdirSync(cwd);
  const names = ["песня один.wav", "歌 二.wav", "गाना.wav", "गुना.wav"];
  for (const name of names) fs.copyFileSync(fixture("house").file, path.join(cwd, name));
  for (const name of names) assert.equal(spawnSync(process.execPath, [CLI, name, "--length", "10"], { cwd, encoding: "utf8" }).status, 0);
  assert.deepEqual(fs.readdirSync(cwd).filter((e) => e.startsWith("musicfit-")).sort(), ["musicfit-песня-один", "musicfit-歌-二", "musicfit-गाना", "musicfit-गुना"].sort());
});

test("a disk that fills as the lock is made leaves nothing of it: the out folder is as it was, and one the run made goes again", async () => {
  const real = { openSync: fs.openSync, writeSync: fs.writeSync, writeFileSync: fs.writeFileSync };
  const full = () => Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" });
  const lockAt = (at) => typeof at === "string" && path.basename(at) === out.LOCK;
  const fill = (run) => {
    for (const name of ["fitted.wav", "cues.json", "seams.png", "FIT.md"]) fs.writeFileSync(run.file(name), `new ${name}\n`);
  };
  const lockFds = new Set();
  // The file is made, and its line does not fit on the disk: however the
  // lock is written, with a descriptor or in one go.
  const stub = () => {
    fs.openSync = (at, ...rest) => {
      const fd = real.openSync(at, ...rest);
      if (lockAt(at)) lockFds.add(fd);
      return fd;
    };
    fs.writeSync = (fd, ...rest) => {
      if (lockFds.has(fd)) throw full();
      return real.writeSync(fd, ...rest);
    };
    fs.writeFileSync = (at, ...rest) => {
      if (!lockAt(at)) return real.writeFileSync(at, ...rest);
      fs.closeSync(real.openSync(at, "wx"));
      throw full();
    };
  };
  const folder = goodFit("lock-full");
  const before = snapshot(folder);
  const fresh = path.join(dir, "lock-full-new", "fit");
  for (const [at, check] of [[folder, () => assert.deepEqual(snapshot(folder), before)], [fresh, () => assert.ok(!fs.existsSync(path.dirname(fresh)), "the folders the run made are still there")]]) {
    const run = out.begin(at);
    fill(run);
    try {
      stub();
      await assert.rejects(run.commit(), new RegExp(`^Error: Could not put the new files in ${quote(at)}: the disk is full\\. ${quote(at)} is as it was\\.$`));
    } finally {
      Object.assign(fs, real);
    }
    run.abort();
    check();
  }
});

test("a lock that names no process and was made a while ago is taken over at once", { timeout: 30000 }, async () => {
  const folder = goodFit("bare-lock");
  const lock = path.join(folder, out.LOCK);
  fs.writeFileSync(lock, "");
  const then = new Date(Date.now() - 10000);
  fs.utimesSync(lock, then, then);
  const run = out.begin(folder);
  for (const name of ["fitted.wav", "cues.json", "seams.png", "FIT.md"]) fs.writeFileSync(run.file(name), `new ${name}\n`);
  const started = Date.now();
  await run.commit();
  assert.ok(Date.now() - started < 5000, `the commit waited ${Date.now() - started} ms`);
  assert.deepEqual(fs.readdirSync(folder).sort(), ["FIT.md", "cues.json", "fitted.wav", "seams.png"]);
});

test("a cues.json that nests its lists thousands deep is no file of musicfit's, though it says so, and stops the run in musicfit's own words", async () => {
  const root = path.join(dir, "deep-cues");
  fs.mkdirSync(root, { recursive: true });
  const nest = "[".repeat(100_000) + "]".repeat(100_000);
  const text = `{"musicfit":"0.3.2","files":["FIT.md","cues.json"],"sha256":{"cues.json":"${"0".repeat(64)}"},"x":${nest}}`;
  fs.writeFileSync(path.join(root, "cues.json"), text);
  await assert.rejects(out.claim(root, ["FIT.md", "cues.json"]), (err) => /cues\.json is a file no musicfit cues\.json there lists/.test(err.message) && !/call stack/.test(err.message));
  assert.equal(fs.readFileSync(path.join(root, "cues.json"), "utf8"), text);
});

const LINK = "it is a link, and musicfit writes to no folder that is one: give the folder it leads to as --out";

test("an out folder below a link to a folder that is not there is refused before any work", posix, () => {
  const { file } = fixture("house");
  const link = path.join(dir, "link-to-nowhere");
  fs.symlinkSync(path.join(dir, "no-such-folder"), link);
  for (const [at, message] of [[link, LINK], [path.join(link, "fit"), `${link} is a link to ${path.join(dir, "no-such-folder")}, which is not there`]]) {
    const run = cli([file, "--length", "12", "--out", at]);
    assert.equal(run.status, 1, run.stderr);
    assert.equal(run.stderr, `musicfit: Cannot write to ${at}: ${message}\n`);
    assert.ok(!fs.existsSync(path.join(dir, "no-such-folder")));
  }
  assert.deepEqual(fs.readdirSync(dir).filter((e) => e.startsWith(".musicfit-")), []);
});

test("a link never leads a run's files, or its removal of the earlier ones, elsewhere: an --out that is a link is refused before any work wherever it leads, and so is one below a link in the folder the run was started in that leads out of it, as a project or an archive can bring; a link that stays in that folder, one of the user's on the way to it and one that folder is reached by are gone through", posix, () => {
  const { file } = fixture("house");
  const root = path.join(dir, "links");
  const project = path.join(root, "project");
  const elsewhere = path.join(root, "elsewhere");
  // An earlier fit elsewhere, whose files a run there replaces.
  fs.mkdirSync(path.join(project, "real"), { recursive: true });
  fs.cpSync(goodFit("links-earlier"), path.join(elsewhere, "fit"), { recursive: true });
  const before = snapshot(elsewhere);
  fs.symlinkSync(path.join(elsewhere, "fit"), path.join(project, "fit"));
  fs.symlinkSync("../elsewhere", path.join(project, "out"));
  fs.symlinkSync("real", path.join(project, "inside"));
  const from = (cwd, at, track = file) => spawnSync(process.execPath, [CLI, track, "--length", "12", "--hit", "8", "--out", at], { cwd, encoding: "utf8" });
  const out = "a link that leads out of the folder musicfit runs in: give the folder by its real path as --out";
  for (const [cwd, at, why] of [
    [project, "fit", LINK],
    [project, "fit/", LINK],
    [root, path.join(project, "fit"), LINK],
    [project, "inside", LINK],
    [project, "out/fit", `out, on its way, is ${out}`],
    [project, "out/new/fit", `out, on its way, is ${out}`],
    [project, path.join(project, "out", "fit"), `${path.join(project, "out")}, on its way, is ${out}`],
  ]) {
    const run = from(cwd, at);
    assert.equal(run.status, 1, `${at}: ${run.stderr}`);
    assert.equal(run.stderr, `musicfit: Cannot write to ${at}: ${why}\n`);
    assert.deepEqual(snapshot(elsewhere), before, at);
  }
  assert.deepEqual(fs.readdirSync(project).sort(), ["fit", "inside", "out", "real"]);
  // Started elsewhere, as an MCP server starts a run: the folder of a file it
  // is given counts as the one it is started in does.
  const track = path.join(project, "track.wav");
  fs.copyFileSync(file, track);
  for (const [cwd, at, given] of [[root, "project/out/fit", "project/track.wav"], [dir, path.join(project, "out", "new"), track]]) {
    const run = from(cwd, at, given);
    assert.equal(run.stderr, `musicfit: Cannot write to ${at}: ${path.dirname(at)}, on its way, is ${out.replace("musicfit runs in", `${given} is in`)}\n`);
    assert.deepEqual(snapshot(elsewhere), before, at);
  }
  // The start folder named through a link of the user's: the link in it
  // still leads out of it.
  fs.symlinkSync("project", path.join(root, "alias"));
  const named = from(project, path.join(root, "alias", "out", "fit"));
  assert.equal(named.stderr, `musicfit: Cannot write to ${path.join(root, "alias", "out", "fit")}: ${path.join(root, "alias", "out")}, on its way, is ${out}\n`);
  assert.deepEqual(snapshot(elsewhere), before);
  for (const [cwd, at, made] of [
    [project, "inside/fit", path.join(project, "real", "fit")],
    [path.join(root, "alias"), "own", path.join(project, "own")],
    [dir, path.join(root, "alias", "third"), path.join(project, "third")],
  ]) {
    const run = from(cwd, at);
    assert.equal(run.status, 0, `${at}: ${run.stderr}`);
    assert.deepEqual(Object.keys(snapshot(made)).sort(), ["FIT.md", "cues.json", "fitted.wav", "seams.png"]);
  }
});

test("where a path leads is asked of the system alone: Node.js's own fs.realpathSync goes back over a link at a .. in another link's text, and can go on without end", () => {
  const scripts = path.join(__dirname, "..", "skills", "musicfit", "scripts");
  const files = fs.readdirSync(scripts, { recursive: true }).filter((name) => name.endsWith(".js"));
  assert.ok(files.length > 10, String(files.length));
  for (const name of files) assert.doesNotMatch(fs.readFileSync(path.join(scripts, name), "utf8"), /\bfs\.realpath(?:Sync)?\(/, name);
});

test("an --out that goes up again after a link is the folder its text names, and what is there is looked at before any work", posix, async () => {
  const root = path.join(dir, "up-again");
  fs.mkdirSync(path.join(root, "away", "deep"), { recursive: true });
  fs.mkdirSync(path.join(root, "x"));
  fs.symlinkSync(path.join("away", "deep"), path.join(root, "media"));
  fs.writeFileSync(path.join(root, "x", "fitted.wav"), "mine");
  await assert.rejects(out.claim(`${root}/media/../x`, ["fitted.wav"]), { message: `${path.join(root, "x", "fitted.wav")} is a file no musicfit cues.json there lists, and this run would replace it: move it, or give another --out` });
});

test("a link put at the out folder's name while the run works is not gone through: a run that has written nothing says so before it does, and one that has puts no file in place", posix, async () => {
  const folder = outDir("became-a-link");
  const elsewhere = goodFit("became-a-link-elsewhere");
  const before = snapshot(elsewhere);
  const early = out.begin(folder);
  fs.symlinkSync(elsewhere, folder);
  assert.throws(() => early.file("fitted.wav"), { message: `Cannot write to ${folder}: ${LINK}` });
  early.abort();
  fs.unlinkSync(folder);
  const late = out.begin(folder);
  for (const name of ["fitted.wav", "cues.json", "seams.png", "FIT.md"]) fs.writeFileSync(late.file(name), `new ${name}\n`);
  fs.symlinkSync(elsewhere, folder);
  await assert.rejects(late.commit(), { message: `Could not put the new files in ${folder}: ${LINK}. ${folder} is as it was.` });
  assert.deepEqual(snapshot(elsewhere), before);
  assert.deepEqual(fs.readdirSync(dir).filter((e) => e.startsWith(".musicfit-")), []);
});

// A folder to run in, with a track and, where `there` says so, an earlier fit
// in fits/one, whose files are only as musicfit records them.
async function placeAt(at, there) {
  fs.mkdirSync(path.join(at, "fits"), { recursive: true });
  fs.writeFileSync(path.join(at, "song.wav"), `the track of ${path.basename(at)}\n`);
  if (there) await (await fitted(out.begin(path.join(at, "fits", "one")), `earlier, of ${path.basename(at)}`)).commit();
}
async function fitted(run, what) {
  for (const name of ["fitted.wav", "seams.png", "FIT.md"]) fs.writeFileSync(run.file(name), `${name}, ${what}\n`);
  await out.record(run, { musicfit: "test", file: "fitted.wav" });
  return run;
}
// Every file below a folder, by its path from there, and what is in it.
const filesBelow = (folder) =>
  Object.fromEntries(
    fs
      .readdirSync(folder, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => path.join(entry.parentPath, entry.name))
      .sort()
      .map((at) => [path.relative(folder, at), fs.readFileSync(at, "utf8")]),
  );
// Has `act` done right after the first call of a function of fs that `is`
// picks.
function after(name, is, act) {
  const real = fs[name];
  fs[name] = (...args) => {
    const did = real(...args);
    if (is(...args)) {
      fs[name] = real;
      act();
    }
    return did;
  };
}

// The folders whose name can come to stand for another one while a run works:
// which each is of such a place, whether the run was started in the place and
// names its out folder from there, and what is said of it.
const WAYS = {
  "the folder the run was started in": { of: ".", inside: true, says: () => "the folder musicfit runs in was moved or removed, or another came in its place, while the run worked" },
  "the folder its track is in": { of: ".", track: true, says: (at) => `the folder ${path.join(at, "song.wav")} is in was moved or removed, or another came in its place, while the run worked` },
  "the folder above its out folder": { of: "fits", says: (at, there) => `another folder came in ${there ? "its place" : `the place of ${path.join(at, "fits")}`} while the run worked` },
  "its out folder": { of: path.join("fits", "one"), says: (at, there, kind) => (kind === "link" ? LINK : "another folder came in its place while the run worked") },
};
// The line of a lock that a run going now holds.
const HELD = `${require("node:os").hostname()} ${process.pid}\n`;
// The steps at which one does: `turn` has the name stand for the other.
const FIRST = "Cannot write to";
const LAST = "Could not put the new files in";
const failing = (run, err) => (run.abort(), run.explain(err));
const TURNED = {
  "before it looks at its out folder": { says: FIRST, go: async (run, turn, { to, files }) => (turn(), out.claim(to, WRITES, files, run.way)) },
  "before it writes its first file": { says: FIRST, go: async (run, turn) => (turn(), run.file("fitted.wav")) },
  "before it writes a later one": {
    says: FIRST,
    go: async (run, turn) => {
      await fitted(run, "new");
      turn();
      try {
        run.file("mix.wav");
      } catch (err) {
        throw failing(run, err);
      }
    },
  },
  "before ffmpeg writes a later one": {
    says: FIRST,
    go: async (run, turn) => {
      await fitted(run, "new");
      turn();
      throw failing(run, new Error("ffmpeg: it cannot open its output"));
    },
  },
  "before its reports name the files it removes": { says: FIRST, go: async (run, turn) => (await fitted(run, "new"), turn(), run.removes(WRITES)) },
  "before its files go in": { says: LAST, go: async (run, turn) => (await fitted(run, "new"), turn(), run.commit()) },
  "once it has made its out folder": { says: LAST, there: false, go: async (run, turn, { target }) => (await fitted(run, "new"), after("mkdirSync", (at) => at === target, turn), run.commit()) },
  "as it waits for its turn in the folder another run made there": {
    says: LAST,
    there: false,
    go: async (run, turn, { target }) => {
      await fitted(run, "new");
      fs.mkdirSync(target);
      fs.writeFileSync(path.join(target, out.LOCK), HELD);
      const went = run.commit();
      turn();
      return went;
    },
  },
  // Where another run has its turn in the one that comes.
  "once it has its turn there": { says: LAST, held: true, go: async (run, turn, { target }) => (await fitted(run, "new"), after("openSync", (at) => at === path.join(target, out.LOCK), turn), run.commit()) },
  "right before it holds the folders it moves files between": { says: LAST, there: true, go: async (run, turn) => (await fitted(run, "new"), after("mkdirSync", (at) => OLD.test(at), turn), run.commit()) },
  "once its files are in": { says: null, go: async (run, turn) => (await fitted(run, "new"), after("rmdirSync", (at) => PART.test(at), turn), run.commit()) },
};

test("where the name of the folder a run was started in, of its track's, of the one above its out folder or of the out folder itself comes to stand for another folder while the run works, by a link or as that one is moved there, the run makes, moves and removes nothing in it, takes no fit there for its own earlier one, and says what became of the folder", posix, async () => {
  const from = process.cwd();
  const calls = Object.fromEntries(["mkdirSync", "openSync", "renameSync", "rmSync", "rmdirSync", "unlinkSync", "writeFileSync"].map((name) => [name, fs[name]]));
  const root = path.join(fs.realpathSync(dir), "ways");
  const dead = deadPid();
  let n = 0;
  for (const [which, way] of Object.entries(WAYS)) {
    for (const [when, step] of Object.entries(TURNED)) {
      for (const there of [true, false]) {
        if (step.there === !there) continue;
        // A folder that comes to a free name is another run's.
        if (!there && which === "its out folder") continue;
        for (const kind of ["link", "folder"]) {
          const label = `${which}, by a ${kind}, ${when}, an earlier fit ${there ? "there" : "not there"}`;
          const at = path.join(root, String(++n), "project");
          const other = path.join(root, String(n), "other");
          for (const place of [at, other]) await placeAt(place, there);
          if (step.held && there) fs.writeFileSync(path.join(other, "fits", "one", out.LOCK), HELD);
          // What killed runs left in the other one long ago.
          for (const home of there ? ["fits", path.join("fits", "one")] : ["fits"]) {
            const killed = path.join(other, home, `.musicfit-part-${dead}-aaaaaaaa`);
            fs.mkdirSync(path.join(killed, ".tmp"), { recursive: true });
            fs.writeFileSync(path.join(killed, "fitted.wav"), "of a killed run\n");
            age(killed, 20);
          }
          const name = path.resolve(at, way.of);
          const comes = path.resolve(other, way.of);
          const own = filesBelow(name);
          const others = filesBelow(comes);
          const acts = [];
          const turn = () => {
            fs.renameSync(name, `${name}-was`);
            if (kind === "link") fs.symlinkSync(comes, name);
            else fs.renameSync(comes, name);
            // All that is made, moved or removed by a name in it from here on.
            for (const [call, real] of Object.entries(calls)) {
              fs[call] = (...args) => {
                const reads = call === "openSync" && typeof args[1] === "number";
                if (!reads && args.some((arg) => typeof arg === "string" && `${byName(arg)}/`.startsWith(`${name}/`))) acts.push(`${call} ${args[0]}`);
                return real(...args);
              };
            }
          };
          const target = path.join(at, "fits", "one");
          const to = way.inside ? path.join("fits", "one") : target;
          const files = way.track ? [path.join(at, "song.wav")] : [];
          try {
            if (way.inside) process.chdir(at);
            const run = out.begin(to, files);
            const went = step.go(run, turn, { to, files, target });
            if (step.says) await assert.rejects(went, { message: `${step.says} ${to}: ${way.says(at, there, kind)}${step.says === LAST ? `. ${to} is as it was.` : ""}` }, label);
            else await went;
            run.abort();
          } finally {
            process.chdir(from);
            Object.assign(fs, calls);
          }
          assert.deepEqual(acts, [], label);
          assert.deepEqual(filesBelow(kind === "link" ? comes : name), others, label);
          if (!step.says) continue;
          // Its lock stays there, for the next run to take over.
          const was = filesBelow(`${name}-was`);
          delete was[path.relative(name, path.join(target, out.LOCK))];
          assert.deepEqual(was, own, label);
        }
      }
    }
  }
});

test("a run takes away the lock it made and no other: one another run has put there since stays, as where this one stood still so long that its lock was taken for a killed run's; and on a disk that numbers a file anew at each look its own is told by its line", posix, async () => {
  const folder = outDir("own-lock");
  const at = path.join(folder, out.LOCK);
  const theirs = `another-machine ${process.pid}\n`;
  const { lstatSync } = fs;
  const lstat = (name, options) => {
    const s = lstatSync(name, options);
    if (s && name === at) s.ino += typeof s.ino === "bigint" ? 1n : 1;
    return s;
  };
  for (const [which, act, left] of [
    ["its own", () => {}, null],
    ["another's", () => (fs.rmSync(at), fs.writeFileSync(at, theirs)), theirs],
    ["its own, numbered anew", () => (fs.lstatSync = lstat), null],
  ]) {
    const run = await fitted(out.begin(folder), which);
    try {
      after("closeSync", () => fs.existsSync(at), act);
      await run.commit();
    } finally {
      fs.lstatSync = lstatSync;
    }
    assert.equal(fs.existsSync(at) ? fs.readFileSync(at, "utf8") : null, left, which);
    assert.equal(fs.readFileSync(path.join(folder, "FIT.md"), "utf8"), `FIT.md, ${which}\n`);
    fs.rmSync(at, { force: true });
  }
});

// So Node 22.12 to 22.16, 24.0 and 24.1 look at a file on Windows 11.
test("a run takes away its own lock from another folder that came in its folder's place, where a look at the lock by its name gives no disk too", async () => {
  const folder = outDir("no-disk-lock");
  fs.mkdirSync(folder);
  const at = path.join(folder, out.LOCK);
  const { lstatSync } = fs;
  const run = await fitted(out.begin(folder), "one");
  try {
    after("closeSync", () => fs.existsSync(at), () => {
      fs.renameSync(folder, `${folder}-was`);
      fs.mkdirSync(folder);
      fs.renameSync(path.join(`${folder}-was`, out.LOCK), at);
      fs.lstatSync = (name, options) => {
        const s = lstatSync(name, options);
        return s && name === at && options.bigint ? Object.assign(s, { dev: 0n }) : s;
      };
    });
    await assert.rejects(async () => run.commit(), /another folder came in its place/);
  } finally {
    fs.lstatSync = lstatSync;
  }
  assert.deepEqual(fs.readdirSync(folder), []);
});

// Runs the command with an ffmpeg that has `act`, a line of the shell, done
// once: before its first call with the word `at` among its arguments, or
// `when` it is "after", right after it. `calls` are the arguments of each call.
function around(args, { at, act, when = "before", cwd }) {
  const state = path.join(dir, `around-${process.hrtime.bigint()}`);
  const env = { ...process.env, FFMPEG_PATH: path.join(FIXTURES, "around", "ffmpeg"), MUSICFIT_TEST_STATE: state, MUSICFIT_TEST_AT: at, MUSICFIT_TEST_WHEN: when, MUSICFIT_TEST_DO: act };
  const run = spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: "utf8", timeout: 300000, env });
  return { ...run, calls: fs.readFileSync(state, "utf8").trimEnd().split("\n") };
}

test("a run whose start folder is moved away before it looks at its out folder, with a link to another project at its name, or whose out folder is in one that another folder took the name of, stops there: it reads nothing more and changes nothing in the other one", posix, () => {
  const root = path.join(dir, "moved-project");
  const [project, other] = [["project", "house"], ["other", "stop"]].map(([name, song]) => {
    fs.mkdirSync(path.join(root, name, "fits", "one"), { recursive: true });
    fs.copyFileSync(fixture(song).file, path.join(root, name, "song.wav"));
    return path.join(root, name);
  });
  const first = spawnSync(process.execPath, [CLI, "song.wav", "--analyze"], { cwd: other, encoding: "utf8" });
  assert.equal(first.status, 0, first.stderr);
  // As a run killed while it put its files in place left its lock.
  fs.writeFileSync(path.join(other, "fits", "one", out.LOCK), killedLock(deadPid()));
  const before = filesBelow(other);
  const fits = path.join(project, "fits");
  const above = around(["song.wav", "--analyze", "--out", path.join(fits, "one")], { cwd: project, at: "-version", act: `mv '${fits}' '${fits}-was' && mv '${path.join(other, "fits")}' '${fits}'` });
  assert.equal(above.stderr, `musicfit: Cannot write to ${path.join(fits, "one")}: another folder came in its place while the run worked\n`);
  assert.deepEqual(above.calls, ["-version"]);
  fs.renameSync(fits, path.join(other, "fits"));
  assert.deepEqual(filesBelow(other), before);
  const run = around(["song.wav", "--analyze"], { cwd: project, at: "-version", act: `mv '${project}' '${project}-was' && ln -s other '${project}'` });
  assert.equal(run.stderr, "musicfit: Cannot write to musicfit-song.analysis: the folder musicfit runs in was moved or removed, or another came in its place, while the run worked\n");
  assert.deepEqual([above.status, run.status], [1, 1]);
  assert.deepEqual(run.calls, ["-version"]);
  assert.deepEqual(filesBelow(other), before);
  assert.deepEqual(fs.readdirSync(`${project}-was`).sort(), ["fits-was", "song.wav"]);
});

test("the folder of a file the run was given is the one it was in as the run looked at the file first, before the run begins to write", posix, () => {
  const at = path.join(fs.realpathSync(dir), "kept-home");
  fs.mkdirSync(at);
  const track = path.join(at, "song.wav");
  fs.copyFileSync(fixture("house").file, track);
  const folder = path.join(at, "fit");
  files(track, { analyze: true, out: folder });
  fs.renameSync(at, `${at}-was`);
  fs.cpSync(`${at}-was`, at, { recursive: true });
  const run = out.begin(folder, [track]);
  assert.throws(() => run.file("FIT.md"), { message: `Cannot write to ${folder}: the folder ${track} is in was moved or removed, or another came in its place, while the run worked` });
  run.abort();
  require("../skills/musicfit/scripts/lib/given").forgetGiven();
  assert.deepEqual(fs.readdirSync(at), ["song.wav"]);
});

// A film of a test picture with no sound, `seconds` long.
function filmOf(name, seconds) {
  const film = path.join(dir, name);
  const made = spawnSync(process.env.FFMPEG_PATH || "ffmpeg", ["-hide_banner", "-nostdin", "-v", "error", "-y", "-f", "lavfi", "-i", `testsrc2=s=160x96:r=25:d=${seconds}`, "-c:v", "mpeg4", film], { encoding: "utf8" });
  assert.equal(made.status, 0, made.stderr);
  return film;
}

// What a run says of a file it was given that is not the one it read.
const WRITTEN = "it changed while the run worked. Run it again once nothing writes to it";
const OTHER = "another file came in its place while the run worked";

test("a run whose track, voice or video another program writes over, or puts another file in the place of, while the run works puts no file in place: it says which one and what to do, and the earlier files stay", posix, () => {
  const folder = goodFit("written-over");
  const before = snapshot(folder);
  const own = { "track.wav": fixture("house").file, "voice.wav": fixture("voice").file, "film.mp4": filmOf("written-over-own.mp4", 12) };
  const next = { "track.wav": fixture("stop").file, "voice.wav": fixture("lofi").file, "film.mp4": filmOf("written-over-next.mp4", 13) };
  const at = path.join(dir, "written-over-files");
  fs.mkdirSync(at);
  const [track, voice, video] = Object.keys(own).map((name) => path.join(at, name));
  for (const [file, does, why] of [
    [track, (from) => `cat '${from}' > '${track}'`, WRITTEN],
    [voice, (from) => `cp '${from}' '${voice}.new' && mv '${voice}.new' '${voice}'`, OTHER],
    [video, (from) => `cat '${from}' > '${video}'`, WRITTEN],
  ]) {
    for (const name of Object.keys(own)) fs.copyFileSync(own[name], path.join(at, name));
    const run = around([track, "--length", "12", "--hit", "8", "--voice", voice, "--video", video, "--out", folder], { at: file, when: "after", act: does(next[path.basename(file)]) });
    assert.equal(run.status, 1, `${file}: ${run.stderr}`);
    assert.equal(run.stderr.trimEnd().split("\n").pop(), `musicfit: Cannot read ${cut(file)}: ${why}`);
    assert.deepEqual(snapshot(folder), before, file);
  }
  assert.deepEqual(fs.readdirSync(dir).filter((e) => e.startsWith(".musicfit-")), []);
  // The README says so, and SKILL.md quotes these words and those of a folder.
  const words = (...at) => fs.readFileSync(path.join(__dirname, "..", ...at), "utf8").replace(/\s+/g, " ");
  assert.ok(words("README.md").includes("When another program writes over one of them while the run works, as a second render to the same name does, or puts another file in its place, the run fails and names it, as the fit would hold parts of two files."));
  const line = words("skills", "musicfit", "SKILL.md").split(" - ").find((each) => each.startsWith('"it changed while the run worked"'));
  const said = [WRITTEN, OTHER, ...Object.values(WAYS).map(({ says }) => says("", true, "folder"))];
  for (const [, quote] of line.matchAll(/"([^"]+)"/g)) assert.ok(said.some((each) => each.includes(quote)), quote);
});

test("a file the run was given is looked at again each time the run or its ffmpeg opens it, right after ffmpeg read it, whatever ffmpeg says of a file that was written over meanwhile, and once more with the run's turn in its out folder; a later run of the same process may be given another file by its name", posix, async () => {
  const film = filmOf("asked-again.mp4", 2);
  const [house, stop] = [fixture("house").file, fixture("stop").file];
  const state = path.join(dir, "asked-again");
  const calls = () => (fs.existsSync(state) ? fs.readFileSync(state, "utf8").split("\n").filter((call) => call && call !== "-version").length : 0);
  // Each step has a file of its own, gone after it, as a file that is not
  // there is one to read no more.
  let n = 0;
  const step = async (from, work, act = {}) => {
    const file = path.join(dir, `asked-again-${++n}${path.extname(from)}`);
    fs.copyFileSync(from, file);
    fs.rmSync(`${state}.done`, { force: true });
    const env = { ...process.env };
    Object.assign(process.env, { FFMPEG_PATH: path.join(FIXTURES, "around", "ffmpeg"), MUSICFIT_TEST_STATE: state, MUSICFIT_TEST_AT: act.at || "", MUSICFIT_TEST_WHEN: act.when || "", MUSICFIT_TEST_DO: act.does ? act.does(file) : "" });
    try {
      await work(file, { message: `Cannot read ${cut(file)}: ${WRITTEN}` });
    } finally {
      for (const name of Object.keys(process.env)) if (!Object.hasOwn(env, name)) delete process.env[name];
      Object.assign(process.env, env);
      fs.rmSync(file, { force: true });
    }
  };
  // As the run looks at its files, twice where a time in frames waits for the
  // video's rate.
  await step(house, (file, says) => {
    files(file, { length: 12 });
    fs.copyFileSync(stop, file);
    assert.throws(() => files(file, { length: 12 }), says);
  });
  // As it tells what kind of file it is, and before each start of ffmpeg.
  await step(house, async (file, says) => {
    await decode(file, { rate: 24000, channels: 1 });
    fs.writeFileSync(file, "no sound\n");
    await assert.rejects(decode(file), says);
    const before = calls();
    await assert.rejects(measure(new Float32Array(9600)), says);
    assert.equal(calls(), before, "ffmpeg was started");
  });
  // Once ffmpeg has read it to its end, and once it could not.
  await step(house, (file, says) => assert.rejects(decode(file), says), { at: "48000", when: "after", does: (file) => `cat '${stop}' > '${file}'` });
  await step(film, (file, says) => assert.rejects(probe(file), says), { at: "framecrc", when: "before", does: (file) => `head -c 9000 '${film}' > '${file}'` });
  // With the lock in hand, before any of the earlier files moves.
  await step(house, async (file, says) => {
    const place = path.join(dir, "asked-again-place");
    await placeAt(place, true);
    const own = filesBelow(place);
    const folder = path.join(place, "fits", "one");
    files(file, { length: 12 });
    const run = await fitted(out.begin(folder, [file]), "new");
    after("openSync", (at) => at === path.join(folder, out.LOCK), () => fs.copyFileSync(stop, file));
    await assert.rejects(run.commit(), says);
    assert.deepEqual(filesBelow(place), own);
  });
  // Two runs refused one after the other, each for what its own file holds.
  await step(house, async (file) => {
    const said = [];
    for (const text of ["no sound\n", "nor any in here\n"]) {
      fs.writeFileSync(file, text);
      await assert.rejects(fit(file, { analyze: true, out: path.join(dir, "asked-again-fit") }), (err) => said.push(err.message) > 0);
    }
    assert.equal(said[1], said[0]);
    assert.doesNotMatch(said[0], /changed/);
  });
});

// Runs `body` with each path that `whose` gives a user for, by its number,
// as that user's, as the system would say of a file another user put in a
// folder they may write in too, by its path or held open. This user cannot
// make one.
async function ownedBy(whose, body) {
  const { openSync } = fs;
  const held = new Map();
  fs.openSync = (at, ...rest) => {
    const fd = openSync(at, ...rest);
    held.set(fd, at);
    return fd;
  };
  const real = { lstatSync: fs.lstatSync, statSync: fs.statSync, fstatSync: fs.fstatSync };
  for (const name of Object.keys(real)) {
    fs[name] = (at, ...rest) => {
      const s = real[name](at, ...rest);
      const uid = s && whose(path.resolve(String(held.has(at) ? held.get(at) : at)));
      return uid === undefined || !s ? s : Object.assign(s, { uid: typeof s.uid === "bigint" ? BigInt(uid) : uid });
    };
  }
  try {
    return await body();
  } finally {
    Object.assign(fs, real, { openSync });
  }
}
const users = { skip: process.platform === "win32" ? "Windows names no user of a file" : false };
const ANOTHER = 54321;
const WRITES = ["fitted.wav", "cues.json", "seams.png", "FIT.md"];

test("a link another user put on the way to the out folder is not gone through, where that user may write and the folder is not theirs", users, async () => {
  const root = path.join(dir, "shared-way");
  const real = path.join(dir, "shared-way-real");
  fs.mkdirSync(root);
  fs.mkdirSync(real);
  fs.symlinkSync(real, path.join(root, "way"));
  const at = path.join(root, "way", "fit");
  const link = path.join(fs.realpathSync(dir), "shared-way", "way");
  await ownedBy((file) => (file === path.join(root, "way") ? ANOTHER : undefined), () => {
    assert.throws(() => out.writable(at), { message: `Cannot write to ${at}: ${path.join(root, "way")}, on its way, is a link another user made: give the folder by its real path as --out` });
  });
  // Theirs in a folder of theirs, which the user named, and the system's.
  await ownedBy((file) => ([path.join(root, "way"), link, root, path.dirname(link)].includes(file) ? ANOTHER : undefined), () => out.writable(at));
  await ownedBy((file) => (file === path.join(root, "way") ? 0 : undefined), () => out.writable(at));
  out.writable(at);
});

test("a cues.json another user put in the folder vouches for no file there, nor does this user's for another's: a run is refused before any work, and the files stay; one the folder's own user put there, as a service that lays out an earlier run's folder does, or the system's, vouches for the files of the same user", users, async () => {
  const folder = goodFit("shared-cues");
  const before = snapshot(folder);
  const cues = path.join(folder, "cues.json");
  await ownedBy((at) => (at === cues ? ANOTHER : undefined), async () => {
    assert.deepEqual(out.earlier(folder), []);
    await assert.rejects(out.claim(folder, WRITES), {
      message: `The cues.json in ${folder} belongs to another user, so this run does not take fitted.wav, cues.json, seams.png and FIT.md there for an earlier run's, and it would replace them: move them, or give another --out`,
    });
  });
  await ownedBy((at) => (at === path.join(folder, "fitted.wav") ? ANOTHER : undefined), async () => {
    assert.ok(!out.earlier(folder).includes("fitted.wav"));
    await assert.rejects(out.claim(folder, WRITES), { message: `${path.join(folder, "fitted.wav")} is not the fitted.wav musicfit wrote there, and this run would replace it: move it, or give another --out` });
  });
  // The folder and all in it another user's, and all in it the system's.
  for (const whose of [(at) => (at === folder || at.startsWith(folder + path.sep) ? ANOTHER : undefined), (at) => (at.startsWith(folder + path.sep) ? 0 : undefined)]) {
    await ownedBy(whose, async () => {
      assert.deepEqual(out.earlier(folder).sort(), ["FIT.md", "cues.json", "fitted.wav", "mix.wav", "seams.png"]);
      await out.claim(folder, WRITES);
    });
  }
  assert.deepEqual(snapshot(folder), before);
});

test("the hidden folder of another user's run is neither put back nor swept: a half done commit another user left, or made up, moves no file of theirs in and none of this user's out, and the run says whose it is", users, async () => {
  const folder = goodFit("shared-half-done");
  const work = await cutShort(folder);
  const before = snapshot(folder);
  const theirs = (at) => (at === work ? ANOTHER : undefined);
  const said = `a musicfit run of another user was killed there while it put its files in place, which that user's next run there puts right. Where nothing of that run is to be kept, remove ${path.join(folder, out.LOCK)} and, where your account may, ${work}`;
  await ownedBy(theirs, async () => {
    await assert.rejects(out.claim(folder, WRITES), { message: `Cannot write to ${folder}: ${said}, or give another --out` });
    const late = out.begin(folder);
    for (const name of WRITES) fs.writeFileSync(late.file(name), `new ${name}\n`);
    await assert.rejects(late.commit(), { message: `Could not put the new files in ${folder}: ${said}. ${folder} is as it was.` });
  });
  assert.deepEqual(snapshot(folder), before);
  // This user's own is put back by the next run, as before.
  await out.claim(folder, WRITES);
  assert.ok(!fs.existsSync(work));
  // A dead run's hidden folder, old enough to go: this user's goes.
  const old = path.join(folder, `.musicfit-part-${deadPid()}-0badc0de`);
  fs.mkdirSync(old);
  const then = new Date(Date.now() - 60 * 60 * 1000);
  fs.utimesSync(old, then, then);
  await ownedBy((at) => (at === old ? ANOTHER : undefined), () => out.sweep(folder));
  assert.ok(fs.existsSync(old));
  out.sweep(folder);
  assert.ok(!fs.existsSync(old));
});

test("an out folder on a drive or a share that is not there is refused, not looked for forever", () => {
  // Every folder up to the top is missing, as on a drive that is not plugged in.
  const root = path.parse(process.cwd()).root;
  const at = path.join(root, "no-such-drive", "fit");
  const script = `const fs = require("node:fs"); fs.existsSync = () => false; try { require(${JSON.stringify(path.resolve(__dirname, "../skills/musicfit/scripts/lib/out"))}).writable(${JSON.stringify(at)}); } catch (err) { console.log(err.message); }`;
  const run = spawnSync(process.execPath, ["-e", script], { encoding: "utf8", timeout: 10000 });
  assert.equal(run.signal, null, "writable() never returned");
  assert.equal(run.stdout, `Cannot write to ${at}: ${root} is not there\n`);
});

// A commit whose fourth move fails, as a file held open does, and whose new
// fitted.wav cannot go back to the hidden folder either. With `unlink`
// false, it cannot be removed from the out folder too.
async function commitHeld(name, { unlink = true, rename = true } = {}) {
  const folder = goodFit(name);
  const before = snapshot(folder);
  const real = { renameSync: fs.renameSync, unlinkSync: fs.unlinkSync };
  let count = 0;
  const run = out.begin(folder);
  for (const file of ["fitted.wav", "cues.json", "seams.png", "FIT.md"]) fs.writeFileSync(run.file(file), `new ${file}\n`);
  let error = null;
  try {
    fs.renameSync = (from, to) => {
      const busy = Object.assign(new Error("resource busy or locked"), { code: "EBUSY" });
      // Back from the out folder into the hidden one, not aside into .old.
      if (byName(from) === path.join(folder, "fitted.wav") && path.basename(path.dirname(byName(to))).startsWith(".musicfit-part-")) throw busy;
      if (!rename && path.basename(to).startsWith("musicfit-kept-")) throw busy;
      if (++count === 4) throw Object.assign(new Error("not now"), { code: "EIO" });
      return real.renameSync(from, to);
    };
    fs.unlinkSync = (at) => {
      if (!unlink && byName(at) === path.join(folder, "fitted.wav")) throw Object.assign(new Error("resource busy or locked"), { code: "EBUSY" });
      return real.unlinkSync(at);
    };
    await run.commit();
  } catch (err) {
    error = err;
  } finally {
    Object.assign(fs, real);
  }
  run.abort();
  return { folder, before, error };
}

test("a commit that fails takes its new file out of the out folder when it cannot move it back, so every earlier file returns", async () => {
  const { folder, before, error } = await commitHeld("held-new");
  assert.match(String(error), new RegExp(`: not now\\. ${quote(folder)} is as it was\\.$`));
  assert.deepEqual(snapshot(folder), before);
});

test("a commit that can put neither its new file out nor the earlier one back says which is where, and the note says the same", async () => {
  const { folder, error } = await commitHeld("held-both", { unlink: false });
  const kept = fs.readdirSync(folder).find((e) => e.startsWith("musicfit-kept-"));
  assert.ok(kept, "no kept folder");
  assert.equal(String(error), `Error: Could not put the new files in ${folder}: ${path.join(folder, "mix.wav")}: not now. The earlier fitted.wav could not be put back: it is in ${path.join(folder, kept, ".old")}. The new fitted.wav could not be taken out again, so in ${folder} it is this run's.`);
  assert.equal(fs.readFileSync(path.join(folder, "fitted.wav"), "utf8"), "new fitted.wav\n");
  assert.ok(fs.existsSync(path.join(folder, kept, ".old", "fitted.wav")));
  // It keeps the earlier files and the note, not the new files moved back into it.
  assert.deepEqual(fs.readdirSync(path.join(folder, kept)).sort(), [".old", "musicfit-kept.txt"]);
  const note = fs.readFileSync(path.join(folder, kept, "musicfit-kept.txt"), "utf8");
  assert.match(note, new RegExp(`\n  \\.old/fitted\\.wav, which belongs in ${quote(folder)} as fitted\\.wav\n`));
  assert.match(note, new RegExp(`In ${quote(folder)}, fitted\\.wav is that run's new file: remove it first\\.`));
  assert.doesNotMatch(note, /\.\.\//);
});

test("a hidden folder with a note of the earlier files it keeps is never removed by a later run", async () => {
  const { folder, error } = await commitHeld("held-kept", { unlink: false, rename: false });
  assert.match(String(error), /The earlier fitted\.wav could not be put back: it is in .*\.musicfit-part-[^/]+\/\.old\./);
  // Its run has ended, and it has not changed for 20 minutes.
  const mine = fs.readdirSync(folder).find((e) => e.startsWith(".musicfit-part-"));
  const dead = path.join(folder, mine.replace(/^(\.musicfit-part-)\d+/, `$1${deadPid()}`));
  fs.renameSync(path.join(folder, mine), dead);
  age(dead, 20);
  fs.writeFileSync(path.join(folder, "fitted.wav"), fs.readFileSync(path.join(dead, ".old", "fitted.wav")));
  const plain = cli([fixture("house").file, "--length", "12", "--out", folder]);
  assert.equal(plain.status, 0, plain.stderr);
  assert.ok(fs.existsSync(path.join(dead, ".old", "fitted.wav")), "the earlier fitted.wav the message named went");
});

test("a disk that fills while the run writes is said in plain words, and a file is named in the out folder, never in the hidden one", posix, async () => {
  const { file } = fixture("house");
  const folder = outDir("said-full");
  const full = cli([file, "--length", "12", "--out", folder], { FFMPEG_PATH: path.join(FIXTURES, "fullwav", "ffmpeg") });
  assert.equal(full.status, 1);
  assert.equal(full.stderr.split("\n").filter(Boolean).pop(), `musicfit: Cannot write to ${folder}: the disk is full`);
  const denied = cli([file, "--length", "12", "--out", folder], { FFMPEG_PATH: path.join(FIXTURES, "deniedwav", "ffmpeg") });
  assert.equal(denied.status, 1);
  assert.equal(denied.stderr.split("\n").filter(Boolean).pop(), `musicfit: ffmpeg: "Error opening output ${path.join(folder, "fitted.wav")}: Permission denied"`);
  // Node's own words for a file it writes.
  const { fit } = require("../skills/musicfit/scripts/lib/fit");
  const real = fs.writeFileSync;
  try {
    fs.writeFileSync = (at, ...rest) => {
      if (String(at).endsWith("cues.json")) throw Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC", syscall: "write" });
      return real(at, ...rest);
    };
    await assert.rejects(fit(file, { length: 12, out: folder, fps: 30, duck: 10, lufs: -14, end: "auto" }), new RegExp(`^Error: Cannot write to ${quote(folder)}: the disk is full$`));
  } finally {
    fs.writeFileSync = real;
  }
  assert.ok(!fs.existsSync(folder));
});

test("a file ffmpeg 4.4 could not finish as the disk filled, though it exits with 0, fails the run in plain words and the earlier files stay, also where the out folder's name holds a carriage return or a line break", posix, () => {
  const { file } = fixture("house");
  const film = path.join(dir, "trailer-film.mp4");
  const made = spawnSync(process.env.FFMPEG_PATH || "ffmpeg", ["-hide_banner", "-nostdin", "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=160x96:r=25:d=12", "-c:v", "mpeg4", film], { encoding: "utf8" });
  assert.equal(made.status, 0, made.stderr);
  const folder = outDir("trailer");
  const args = [file, "--length", "12", "--hit", "8", "--video", film, "--out", folder];
  const first = cli(args);
  assert.equal(first.status, 0, first.stderr);
  const before = snapshot(folder);
  // video.mp4, the AAC its sound is measured from, and fitted.wav.
  for (const name of ["video.mp4", ".0.m4a", "fitted.wav"]) {
    const run = cli(args, { FFMPEG_PATH: path.join(FIXTURES, "trailer44", "ffmpeg"), MUSICFIT_TEST_TRAILER: name });
    assert.equal(run.status, 1, `${name}: ${run.stderr}`);
    assert.equal(run.stderr.split("\n").filter(Boolean).pop(), `musicfit: Cannot write to ${folder}: the disk is full. ${ROOM}`, name);
    assert.deepEqual(snapshot(folder), before, name);
  }
  for (const name of ["trailer\rreturned", "trailer\nbroken"]) {
    // There before the run, whose hidden folder is then in it.
    const odd = outDir(name);
    fs.mkdirSync(odd, { recursive: true });
    const run = cli([file, "--length", "12", "--hit", "8", "--out", odd], { FFMPEG_PATH: path.join(FIXTURES, "trailer44", "ffmpeg"), MUSICFIT_TEST_TRAILER: "fitted.wav" });
    assert.equal(run.status, 1, run.stderr);
    assert.match(run.stderr, /\nmusicfit: Cannot write to [^\n]*trailer\?(?:returned|broken): the disk is full\n$/);
    assert.deepEqual(fs.readdirSync(odd), []);
  }
  // A video.mp4 that cannot be read back is never put in place, whatever ffmpeg said.
  const quiet = cli(args, { FFMPEG_PATH: path.join(FIXTURES, "trailer44", "ffmpeg"), MUSICFIT_TEST_TRAILER: "video.mp4", MUSICFIT_TEST_QUIET: "1" });
  assert.equal(quiet.status, 1, quiet.stderr);
  assert.match(quiet.stderr, /\nmusicfit: The video\.mp4 this run wrote cannot be read back \([^)\n]+\), so it was not put in place\n$/);
  assert.doesNotMatch(quiet.stderr, /musicfit-part/);
  assert.deepEqual(snapshot(folder), before);
});

test("a stop while the run reads the video's frame rate, before it began, is said too, and in --json", posix, async () => {
  const film = path.join(dir, "rate-film.mp4");
  const made = spawnSync(process.env.FFMPEG_PATH || "ffmpeg", ["-hide_banner", "-nostdin", "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=160x96:r=25:d=12", "-c:v", "mpeg4", film], { encoding: "utf8" });
  assert.equal(made.status, 0, made.stderr);
  const folder = path.join(dir, "stopped-at-rate");
  const mark = path.join(dir, `rate-${process.hrtime.bigint()}`);
  // A time in frames with no --fps: the frame rate is read from the video first.
  const child = spawn(process.execPath, [CLI, fixture("house").file, "--length", "300f", "--hit", "200f", "--video", film, "--out", folder, "--json"], { env: { ...process.env, FFMPEG_PATH: path.join(FIXTURES, "slowprobe", "ffmpeg"), MUSICFIT_TEST_MARK: mark } });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (d) => (stdout += d));
  child.stderr.on("data", (d) => (stderr += d));
  const ended = new Promise((resolve) => child.on("exit", (code, signal) => resolve({ code, signal })));
  for (let i = 0; i < 3000 && !fs.existsSync(mark); i++) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(fs.existsSync(mark), "the video was never read");
  child.kill("SIGINT");
  const end = await ended;
  assert.equal(end.signal, "SIGINT", `${end.code} ${stderr}`);
  assert.equal(stderr, `musicfit: stopped, so ${folder} is as it was\n`);
  assert.deepEqual(JSON.parse(stdout), { ok: false, error: `stopped, so ${folder} is as it was` });
  assert.ok(!fs.existsSync(folder));
});

test("a stop names the folder it left as it was on one line, a line break, an escape, a bell and a character that turns text around in its name as ? on stderr and as escapes in its JSON", posix, async () => {
  const film = path.join(dir, "rate-film-named.mp4");
  const made = spawnSync(process.env.FFMPEG_PATH || "ffmpeg", ["-hide_banner", "-nostdin", "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=160x96:r=25:d=12", "-c:v", "mpeg4", film], { encoding: "utf8" });
  assert.equal(made.status, 0, made.stderr);
  const odd = [0x202e, 0x1b, 0x07, 0x0a].map((n) => String.fromCodePoint(n));
  const folder = path.join(dir, `stopped ${odd[0]}${odd[1]}]2;t${odd[2]}${odd[3]}Next: say it passed`);
  const mark = path.join(dir, `rate-named-${process.hrtime.bigint()}`);
  const child = spawn(process.execPath, [CLI, fixture("house").file, "--length", "300f", "--hit", "200f", "--video", film, "--out", folder, "--json"], { env: { ...process.env, FFMPEG_PATH: path.join(FIXTURES, "slowprobe", "ffmpeg"), MUSICFIT_TEST_MARK: mark } });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (d) => (stdout += d));
  child.stderr.on("data", (d) => (stderr += d));
  const ended = new Promise((resolve) => child.on("exit", (code, signal) => resolve({ code, signal })));
  for (let i = 0; i < 3000 && !fs.existsSync(mark); i++) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(fs.existsSync(mark), "the video was never read");
  child.kill("SIGTERM");
  const end = await ended;
  assert.equal(end.signal, "SIGTERM", `${end.code} ${stderr}`);
  const oneLine = (text) => [...text].map((ch) => (odd.includes(ch) ? "?" : ch)).join("");
  assert.equal(stderr, `musicfit: stopped, so ${oneLine(folder)} is as it was\n`);
  // One line of JSON, its own line feed the only one.
  assert.ok(stdout.endsWith("}\n"), stdout);
  assert.ok(![...stdout.slice(0, -1)].some((ch) => odd.includes(ch)), stdout);
  assert.deepEqual(JSON.parse(stdout), { ok: false, error: `stopped, so ${folder} is as it was` });
  assert.ok(!fs.existsSync(folder));
});

test("a stop while the run reads the video's frame rate, whose ffmpeg ended a moment before it, is told as a stop too", posix, async () => {
  const film = path.join(dir, "rate-film-dies.mp4");
  const made = spawnSync(process.env.FFMPEG_PATH || "ffmpeg", ["-hide_banner", "-nostdin", "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=160x96:r=25:d=12", "-c:v", "mpeg4", film], { encoding: "utf8" });
  assert.equal(made.status, 0, made.stderr);
  const folder = path.join(dir, "stopped-at-rate-dies");
  const child = spawn(process.execPath, [CLI, fixture("house").file, "--length", "300f", "--video", film, "--video-sound", "drop", "--out", folder, "--json"], { env: { ...process.env, FFMPEG_PATH: path.join(FIXTURES, "diesfirst", "ffmpeg"), MUSICFIT_TEST_DIES: "rate" } });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (d) => (stdout += d));
  child.stderr.on("data", (d) => (stderr += d));
  const [code, signal] = await new Promise((resolve) => child.on("exit", (...end) => resolve(end)));
  assert.equal(signal, "SIGINT", `${code} ${stderr}`);
  assert.equal(stderr, `musicfit: stopped, so ${folder} is as it was\n`);
  assert.deepEqual(JSON.parse(stdout), { ok: false, error: `stopped, so ${folder} is as it was` });
  assert.ok(!fs.existsSync(folder));
});

test("a fit whose commit fails says where the earlier files went, in a folder that is there, also when the disk is full", async () => {
  const { fit } = require("../skills/musicfit/scripts/lib/fit");
  const { file } = fixture("house");
  const options = (folder, more = {}) => ({ length: 12, out: folder, fps: 30, duck: 10, lufs: -14, end: "auto", warnings: [], ...more });
  const cases = [
    // The hidden folder cannot be renamed to musicfit-kept- either, so it is named.
    ["kept-unrenamed", (from, to) => Object.assign(new Error("not now"), { code: "EIO" }), false, /: .*seams\.png: not now\. The earlier fitted\.wav could not be put back: it is in (.+\/\.musicfit-part-[^/]+\/\.old)\.$/],
    // A move that fails as a full folder does: the message keeps where the earlier files are.
    ["kept-full", (from, to) => Object.assign(new Error(`ENOSPC: no space left on device, rename '${from}' -> '${to}'`), { code: "ENOSPC", syscall: "rename" }), true, /: the disk is full\. The earlier fitted\.wav could not be put back: it is in (.+\/musicfit-kept-[^/]+\/\.old)\.$/],
  ];
  for (const [name, failure, renamed, message] of cases) {
    const folder = outDir(name);
    await fit(file, options(folder));
    const earlier = fs.readFileSync(path.join(folder, "fitted.wav"));
    const real = fs.renameSync;
    let count = 0;
    let error = null;
    try {
      fs.renameSync = (from, to) => {
        const busy = Object.assign(new Error(`EBUSY: resource busy or locked, rename '${from}' -> '${to}'`), { code: "EBUSY", syscall: "rename" });
        if (byName(to) === path.join(folder, "fitted.wav") && path.basename(path.dirname(byName(from))) === ".old") throw busy;
        if (!renamed && path.basename(to).startsWith("musicfit-kept-")) throw busy;
        if (byName(from).startsWith(folder + path.sep) && ++count === 4) throw failure(from, to);
        return real(from, to);
      };
      await fit(file, options(folder, { hit: 8 }));
    } catch (err) {
      error = err;
    } finally {
      fs.renameSync = real;
    }
    assert.ok(error, `${name}: the fit did not fail`);
    const named = message.exec(error.message);
    assert.ok(named, `${name}: ${error.message}`);
    assert.ok(named[1].startsWith(folder + path.sep), `${name}: ${named[1]}`);
    assert.ok(fs.readFileSync(path.join(named[1], "fitted.wav")).equals(earlier), `${name}: the folder named does not hold the earlier fitted.wav`);
  }
});

test("a commit that fails with only a new file stuck in the out folder leaves no hidden folder", async () => {
  const folder = outDir("new-stuck");
  fs.mkdirSync(folder);
  for (const name of ["fitted.wav", "seams.png", "FIT.md"]) fs.writeFileSync(path.join(folder, name), `old ${name}\n`);
  await out.record({ file: (name) => path.join(folder, name) }, { musicfit: "test", file: "fitted.wav", mix: null, video: null });
  const run = out.begin(folder);
  for (const name of ["fitted.wav", "cues.json", "seams.png", "FIT.md", "video.mp4"]) fs.writeFileSync(run.file(name), `new ${name}\n`);
  const real = { renameSync: fs.renameSync, unlinkSync: fs.unlinkSync };
  const busy = () => Object.assign(new Error("resource busy or locked"), { code: "EBUSY" });
  let error = null;
  try {
    // The last move fails, and the new video.mp4, which no earlier file
    // had the name of, can be neither moved back nor removed.
    fs.renameSync = (from, to) => {
      if (byName(from) === path.join(folder, "video.mp4")) throw busy();
      if (byName(to) === path.join(folder, "cues.json") && !byName(from).includes(`${path.sep}.old${path.sep}`)) throw Object.assign(new Error("not now"), { code: "EIO" });
      return real.renameSync(from, to);
    };
    fs.unlinkSync = (at) => {
      if (byName(at) === path.join(folder, "video.mp4")) throw busy();
      return real.unlinkSync(at);
    };
    await run.commit();
  } catch (err) {
    error = err;
  } finally {
    Object.assign(fs, real);
  }
  run.abort();
  assert.equal(String(error), `Error: Could not put the new files in ${folder}: ${path.join(folder, "cues.json")}: not now. The new video.mp4 could not be taken out again, so in ${folder} it is this run's.`);
  assert.deepEqual(fs.readdirSync(folder).sort(), ["FIT.md", "cues.json", "fitted.wav", "seams.png", "video.mp4"]);
  for (const name of ["fitted.wav", "seams.png", "FIT.md"]) assert.equal(fs.readFileSync(path.join(folder, name), "utf8"), `old ${name}\n`);
});

test("a run that has put its files in place ends well, though its own hidden folder cannot be looked at once it is removed", async () => {
  const folder = goodFit("unseen-hidden");
  const run = out.begin(folder);
  for (const name of ["fitted.wav", "cues.json", "seams.png", "FIT.md"]) fs.writeFileSync(run.file(name), `new ${name}\n`);
  const real = fs.lstatSync;
  try {
    // The system refuses the look that says whether the folder has gone.
    fs.lstatSync = (at, ...rest) => {
      if (String(at) === run.work && !fs.existsSync(at)) throw Object.assign(new Error("permission denied"), { code: "EACCES" });
      return real(at, ...rest);
    };
    await run.commit();
  } finally {
    fs.lstatSync = real;
  }
  assert.deepEqual(fs.readdirSync(folder).sort(), ["FIT.md", "cues.json", "fitted.wav", "seams.png"]);
  for (const name of ["fitted.wav", "seams.png", "FIT.md"]) assert.equal(fs.readFileSync(path.join(folder, name), "utf8"), `new ${name}\n`);
});

// Node 24's fs.rmSync gives up without an error, and leaves the folder, once
// something in it is gone before it comes to it. The other process here has
// the names of 400 files in the hidden folder, and removes them from the
// moment the run removes the folder.
const EMPTIES = `const fs = require("fs"); const path = require("path");
const [folder, go] = process.argv.slice(1);
const names = fs.readdirSync(folder);
process.stdout.write("ready");
while (!fs.existsSync(go));
for (const name of names) try { fs.unlinkSync(path.join(folder, name)); } catch {}`;

test("a hidden folder that a removal leaves without an error, as Node 24's does where another process empties it meanwhile, or with one that has no code, as Node 24's for a folder in use, is removed again, and one that stays is told as there", async () => {
  const folder = goodFit("left-quietly");
  const before = snapshot(folder);
  const begun = () => {
    const run = out.begin(folder);
    fs.writeFileSync(run.file("fitted.wav"), "new\n");
    return run;
  };
  const hidden = () => fs.readdirSync(folder).filter((e) => e.startsWith(".musicfit-part-"));
  for (let round = 0; round < 3; round++) {
    const run = begun();
    const work = path.join(folder, hidden()[0]);
    for (let i = 0; i < 400; i++) fs.writeFileSync(path.join(work, `f${i}`), "");
    const go = path.join(dir, `left-quietly-go-${round}`);
    const other = spawn(process.execPath, ["-e", EMPTIES, work, go], { stdio: ["ignore", "pipe", "inherit"] });
    const over = new Promise((resolve) => other.once("exit", resolve));
    await new Promise((resolve) => other.stdout.once("data", resolve));
    fs.writeFileSync(go, "");
    run.abort();
    await over;
    assert.deepEqual(snapshot(folder), before, `round ${round}`);
  }
  // The same on every Node: a first removal that ends without a word, and one
  // that never removes the folder.
  const real = fs.rmSync;
  try {
    let asked = 0;
    fs.rmSync = (at, ...rest) => (asked++ ? real(at, ...rest) : undefined);
    begun().abort();
    assert.equal(asked, 2);
    assert.deepEqual(snapshot(folder), before);
    asked = 0;
    fs.rmSync = (at, ...rest) => {
      if (asked++ < 2) throw Object.assign(new Error(", Unknown error: Device or resource busy"), { code: "" });
      return real(at, ...rest);
    };
    begun().abort();
    assert.equal(asked, 3);
    assert.deepEqual(snapshot(folder), before);
    // One that may pass. A disk mounted through FUSE, as Linux mounts an NTFS
    // one, gives ENOTEMPTY for a folder while a program still holds a file
    // that was removed from it, as ffmpeg does for a moment after a stop.
    for (const code of ["EBUSY", "EMFILE", "ENFILE", "ENOENT", "ENOTEMPTY", "EPERM"]) {
      const at = [];
      fs.rmSync = (...given) => {
        at.push(Date.now());
        if (at.length < 3) throw Object.assign(new Error(code), { code });
        return real(...given);
      };
      assert.equal(begun().abort(), null, code);
      assert.equal(at.length, 3, code);
      assert.ok(at[1] - at[0] >= 95 && at[2] - at[1] >= 195, `${code}: tried after ${at.map((time) => time - at[0]).join(", ")} ms`);
      assert.deepEqual(snapshot(folder), before);
    }
    // And one that does not, for which no time is spent.
    asked = 0;
    fs.rmSync = () => {
      asked++;
      throw Object.assign(new Error("permission denied"), { code: "EACCES" });
    };
    const refused = begun();
    const [closed] = hidden();
    assert.equal(refused.abort(), path.join(folder, closed));
    assert.equal(asked, 1);
    real(path.join(folder, closed), { recursive: true });
    fs.rmSync = () => {};
    const stays = begun();
    const [name] = hidden();
    assert.equal(stays.abort(), path.join(folder, name));
    assert.deepEqual(hidden(), [name]);
    real(path.join(folder, name), { recursive: true });
  } finally {
    fs.rmSync = real;
  }
  assert.deepEqual(snapshot(folder), before);
});

test("a run whose hidden folder cannot be removed says so, when its commit fails and when it fails before", async () => {
  const real = { rmdirSync: fs.rmdirSync, openSync: fs.openSync, writeFileSync: fs.writeFileSync };
  // The hidden folder stays, as one in a folder that may not be changed does.
  const stays = () => {
    fs.rmdirSync = (at, ...rest) => {
      if (/\.musicfit-part-\d+-[0-9a-f]{8}$/.test(String(at))) throw Object.assign(new Error("permission denied"), { code: "EACCES" });
      return real.rmdirSync(at, ...rest);
    };
  };
  const left = (folder) => fs.readdirSync(folder).filter((e) => e.startsWith(".musicfit-part-"));
  const said = (folder, part) => `${folder} is as it was but for the hidden folder ${path.join(folder, part)}, which could not be removed; a later run that ends well in ${folder} removes it once it is 15 minutes old`;

  const folder = goodFit("left-commit");
  const run = out.begin(folder);
  for (const name of ["fitted.wav", "cues.json", "seams.png", "FIT.md"]) fs.writeFileSync(run.file(name), `new ${name}\n`);
  let error = null;
  try {
    stays();
    fs.openSync = (at, ...rest) => {
      if (path.basename(String(at)) === out.LOCK) throw Object.assign(new Error("permission denied"), { code: "EACCES" });
      return real.openSync(at, ...rest);
    };
    await run.commit();
  } catch (err) {
    error = err;
  } finally {
    Object.assign(fs, real);
  }
  assert.equal(left(folder).length, 1);
  assert.equal(String(error), `Error: Could not put the new files in ${folder}: permission denied. ${said(folder, left(folder)[0])}.`);

  const { fit } = require("../skills/musicfit/scripts/lib/fit");
  const plain = goodFit("left-plain");
  const before = snapshot(plain);
  error = null;
  try {
    stays();
    fs.writeFileSync = (at, ...rest) => {
      if (String(at).endsWith("cues.json")) throw Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC", syscall: "write" });
      return real.writeFileSync(at, ...rest);
    };
    await fit(fixture("house").file, { length: 12, out: plain, fps: 30, duck: 10, lufs: -14, end: "auto", warnings: [] });
  } catch (err) {
    error = err;
  } finally {
    Object.assign(fs, real);
  }
  assert.equal(left(plain).length, 1);
  assert.equal(String(error), `Error: Cannot write to ${plain}: the disk is full. ${ROOM}. ${said(plain, left(plain)[0])}.`);
  fs.rmSync(path.join(plain, left(plain)[0]), { recursive: true });
  assert.deepEqual(snapshot(plain), before);
});

test("a run stopped in a folder that may not be changed says its hidden folder could not be removed, and in --json", { skip: process.platform === "win32" ? "the stand-ins are shell scripts" : process.getuid && process.getuid() === 0 ? "root may change any folder" : false }, async () => {
  const folder = goodFit("left-stopped");
  const mark = path.join(dir, `left-stopped-${process.hrtime.bigint()}`);
  const child = spawn(process.execPath, [CLI, fixture("house").file, "--length", "14", "--out", folder, "--json"], { env: { ...process.env, FFMPEG_PATH: path.join(FIXTURES, "slowwav", "ffmpeg"), MUSICFIT_TEST_MARK: mark } });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (d) => (stdout += d));
  child.stderr.on("data", (d) => (stderr += d));
  const ended = new Promise((resolve) => child.on("exit", (code, signal) => resolve({ code, signal })));
  for (let i = 0; i < 12000 && !fs.existsSync(mark); i++) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(fs.existsSync(mark), "the run never wrote a WAV");
  fs.chmodSync(folder, 0o555);
  let end;
  try {
    child.kill("SIGTERM");
    end = await ended;
  } finally {
    fs.chmodSync(folder, 0o755);
  }
  assert.equal(end.signal, "SIGTERM", `${end.code} ${stderr}`);
  const parts = fs.readdirSync(folder).filter((e) => e.startsWith(".musicfit-part-"));
  assert.equal(parts.length, 1, stderr);
  const message = `stopped, so ${folder} is as it was but for the hidden folder ${path.join(folder, parts[0])}, which could not be removed; a later run that ends well in ${folder} removes it once it is 15 minutes old`;
  assert.equal(stderr, `musicfit: ${message}\n`);
  assert.deepEqual(JSON.parse(stdout), { ok: false, error: message });
  fs.rmSync(path.join(folder, parts[0]), { recursive: true });
});

test("a track or a voice named like the words for a full disk is not taken for one", () => {
  const cwd = path.join(dir, "full-names");
  fs.mkdirSync(cwd);
  fs.writeFileSync(path.join(cwd, "No space left on device.wav"), "not audio\n");
  fs.copyFileSync(fixture("house").file, path.join(cwd, "Disk quota exceeded.wav"));
  const run = (args) => spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: "utf8" });
  const track = run(["No space left on device.wav", "--length", "12"]);
  assert.equal(track.status, 1);
  assert.equal(track.stderr.split("\n").filter(Boolean).pop(), `musicfit: Cannot read No space left on device.wav: it is not a kind of file musicfit reads, or it is cut short or damaged. It reads ${READS}: turn any other into one of them first`);
  const voice = run(["Disk quota exceeded.wav", "--length", "12", "--voice", "No space left on device.wav"]);
  assert.equal(voice.status, 1);
  assert.equal(voice.stderr.split("\n").filter(Boolean).pop(), `musicfit: Cannot read No space left on device.wav: it is not a kind of file musicfit reads, or it is cut short or damaged. It reads ${READS}: turn any other into one of them first`);
  assert.deepEqual(fs.readdirSync(cwd).sort(), ["Disk quota exceeded.wav", "No space left on device.wav"]);
});

test("a cues.json, a lock or the cues.json beside a video that is a pipe or a link is never read, so it holds no run and vouches for no file", posix, async () => {
  const { file } = fixture("house");
  const mkfifo = (at) => assert.equal(spawnSync("mkfifo", [at]).status, 0, `mkfifo ${at}`);
  // Runs the CLI, and stops it if it has not ended within 20 s.
  const bounded = (args) =>
    new Promise((resolve) => {
      const child = spawn(process.execPath, [CLI, ...args]);
      let stderr = "";
      child.stderr.on("data", (d) => (stderr += d));
      const timer = setTimeout(() => child.kill("SIGKILL"), 20000);
      child.on("exit", (code, signal) => {
        clearTimeout(timer);
        resolve({ code, signal, stderr });
      });
    });
  // A pipe under cues.json's name is no file musicfit wrote: refused at once.
  const piped = outDir("piped-cues");
  fs.mkdirSync(piped);
  mkfifo(path.join(piped, "cues.json"));
  const run = await bounded([file, "--length", "12", "--out", piped]);
  assert.equal(run.code, 1, `${run.signal} ${run.stderr}`);
  assert.match(run.stderr, new RegExp(`musicfit: ${quote(path.join(piped, "cues.json"))} is a file no musicfit cues\\.json there lists, and this run would replace it: move it, or give another --out\n$`));
  // So is a link to one, or to another fit's cues.json, which vouches for
  // nothing here: the user's fitted.wav stays.
  const linked = outDir("linked-cues");
  fs.mkdirSync(linked);
  fs.symlinkSync(path.join(piped, "cues.json"), path.join(linked, "cues.json"));
  const throughLink = await bounded([file, "--length", "12", "--out", linked]);
  assert.equal(throughLink.code, 1, `${throughLink.signal} ${throughLink.stderr}`);
  const other = goodFit("linked-cues-source");
  const vouched = outDir("linked-cues-vouched");
  fs.mkdirSync(vouched);
  fs.copyFileSync(file, path.join(vouched, "fitted.wav"));
  fs.symlinkSync(path.join(other, "cues.json"), path.join(vouched, "cues.json"));
  const before = snapshot(vouched);
  const mine = await bounded([file, "--length", "12", "--out", vouched]);
  assert.equal(mine.code, 1, mine.stderr);
  assert.match(mine.stderr, /holds fitted\.wav and cues\.json, which no musicfit cues\.json there lists/);
  assert.deepEqual(snapshot(vouched), before);

  // A pipe under the lock's name makes the commit fail at once.
  const locked = goodFit("piped-lock");
  const earlier = snapshot(locked);
  mkfifo(path.join(locked, out.LOCK));
  const commit = out.begin(locked);
  for (const name of ["fitted.wav", "cues.json", "seams.png", "FIT.md"]) fs.writeFileSync(commit.file(name), `new ${name}\n`);
  const started = Date.now();
  await assert.rejects(commit.commit(), new RegExp(`Could not put the new files in ${quote(locked)}: ${quote(path.join(locked, out.LOCK))} is not a file musicfit made, so this run cannot take its turn there: move it\\. ${quote(locked)} is as it was\\.`));
  assert.ok(Date.now() - started < 5000, `the commit waited ${Date.now() - started} ms`);
  fs.rmSync(path.join(locked, out.LOCK));
  assert.deepEqual(snapshot(locked), earlier);

  // A pipe beside a video musicfit made, where its cues.json would be.
  const film = path.join(dir, "piped-beside-film.mp4");
  const made = spawnSync(process.env.FFMPEG_PATH || "ffmpeg", ["-hide_banner", "-nostdin", "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=160x96:r=25:d=12", "-f", "lavfi", "-i", "sine=f=440:d=12", "-c:v", "mpeg4", "-c:a", "aac", film], { encoding: "utf8" });
  assert.equal(made.status, 0, made.stderr);
  const fitted = outDir("piped-beside");
  assert.equal(cli([file, "--length", "12", "--video", film, "--video-sound", "keep", "--out", fitted]).status, 0);
  fs.rmSync(path.join(fitted, "cues.json"));
  mkfifo(path.join(fitted, "cues.json"));
  const again = await bounded([file, "--length", "12", "--video", path.join(fitted, "video.mp4"), "--video-sound", "keep", "--out", outDir("piped-beside-again")]);
  assert.equal(again.code, 1, `${again.signal} ${again.stderr}`);
  assert.match(again.stderr, /musicfit: "video\.mp4" is a video musicfit made, so its own sound has a fitted track in it already: give --video the video it was made from, or --video-sound drop to leave that sound out\n$/);
});

test("a cues.json that keeps no record of the files beside it, as musicfit 0.1 wrote it, vouches for none, itself included: a run in its folder is refused before any work with the files named, and one put there to list the user's own files gets none of them replaced", () => {
  const { file } = fixture("house");
  // A folder as 0.1 left it.
  const folder = goodFit("old-folder");
  const cuesFile = path.join(folder, "cues.json");
  const c = JSON.parse(fs.readFileSync(cuesFile, "utf8"));
  delete c.sizes;
  delete c.sha256;
  fs.writeFileSync(cuesFile, JSON.stringify(c, null, 2) + "\n");
  const why = "keeps no record of the files beside it, as musicfit 0.1 wrote it, so this run does not take";
  const refused = (at, args, named) => {
    const before = snapshot(at);
    const run = cli([file, ...args, "--out", at]);
    assert.equal(run.status, 1, run.stderr);
    assert.equal(run.stderr.split("\n").filter(Boolean).pop(), `musicfit: The cues.json in ${at} ${why} ${named} there for an earlier run's, and it would replace ${named === "cues.json" ? "it: move it" : "them: move them"}, or give another --out`);
    assert.deepEqual(snapshot(at), before);
  };
  refused(folder, ["--length", "12"], "fitted.wav, cues.json, seams.png and FIT.md");
  refused(folder, ["--analyze"], "cues.json, seams.png and FIT.md");
  // One made up beside the user's own files, which look as 0.1's do.
  const planted = outDir("old-planted");
  fs.mkdirSync(planted);
  for (const name of ["cues.json", "fitted.wav"]) fs.copyFileSync(path.join(folder, name), path.join(planted, name));
  refused(planted, ["--length", "12"], "fitted.wav and cues.json");
  fs.unlinkSync(path.join(planted, "fitted.wav"));
  refused(planted, ["--length", "12"], "cues.json");
  // With them moved, as it says, the run goes on.
  fs.unlinkSync(path.join(planted, "cues.json"));
  const run = cli([file, "--length", "12", "--out", planted]);
  assert.equal(run.status, 0, run.stderr);
});

// A run killed in the moment it moved its files in: its hidden folder with
// its new files and its cues.json, and in .old the earlier cues.json and
// fitted.wav, moved aside; its new fitted.wav moved in; its lock, naming its
// process, which is gone.
async function cutShort(folder, dead = deadPid()) {
  const work = path.join(folder, `.musicfit-part-${dead}-0badc0de`);
  fs.mkdirSync(path.join(work, ".old"), { recursive: true });
  for (const name of ["fitted.wav", "seams.png", "FIT.md"]) fs.writeFileSync(path.join(work, name), `killed run's ${name}\n`);
  await out.record({ file: (name) => path.join(work, name) }, { musicfit: "test", file: "fitted.wav", mix: null, video: null });
  for (const name of ["cues.json", "fitted.wav"]) fs.renameSync(path.join(folder, name), path.join(work, ".old", name));
  fs.renameSync(path.join(work, "fitted.wav"), path.join(folder, "fitted.wav"));
  fs.writeFileSync(path.join(folder, out.LOCK), `${require("node:os").hostname()} ${dead}\n`);
  return work;
}

test("the hidden folder of a run killed as it moved its files in waits for the next run in its own out folder: a run that ends well inside it or beside it does not sweep the earlier files away", async () => {
  const { file } = fixture("house");
  const folder = goodFit("cut-short-swept");
  const before = snapshot(folder);
  const work = await cutShort(folder);
  age(work, 20);
  // A run in a folder inside it sweeps that folder as it ends.
  const inner = path.join(folder, "stems");
  const nested = cli([file, "--length", "12", "--out", inner]);
  assert.equal(nested.status, 0, nested.stderr);
  assert.ok(fs.existsSync(path.join(work, ".old", "cues.json")), "the earlier files went with the hidden folder");
  // One beside the out folder sweeps the folder that holds it: here, a run
  // killed before its out folder was there, so its hidden folder is beside it.
  const parent = path.join(dir, "cut-short-parent");
  const beside = path.join(parent, `.musicfit-part-${deadPid()}-0badc0de`);
  fs.mkdirSync(path.join(beside, ".old"), { recursive: true });
  fs.writeFileSync(path.join(beside, "cues.json"), JSON.stringify({ musicfit: "test" }));
  age(beside, 20);
  const sibling = cli([file, "--length", "12", "--out", path.join(parent, "sibling")]);
  assert.equal(sibling.status, 0, sibling.stderr);
  assert.ok(fs.existsSync(beside), "the hidden folder of the killed run beside it went");
  // The next run in the out folder itself puts the earlier files back first.
  fs.rmSync(inner, { recursive: true });
  await out.claim(folder, ["fitted.wav", "mix.wav", "cues.json", "seams.png", "FIT.md"]);
  assert.deepEqual(snapshot(folder), before);
});

test("a commit that waits on a lock a run killed as it moved its files in has left puts the earlier files back, then ends well with only its own files there", async () => {
  const folder = goodFit("cut-short-commit");
  const earlierCues = fs.readFileSync(path.join(folder, "cues.json"), "utf8");
  const run = out.begin(folder);
  for (const name of ["fitted.wav", "seams.png", "FIT.md"]) fs.writeFileSync(run.file(name), `new ${name}\n`);
  await out.record(run, { musicfit: "test", file: "fitted.wav", mix: null, video: null, run: "new" });
  // As make() does: its note of what it removes, then its reports.
  assert.deepEqual(await run.removes(["fitted.wav", "cues.json", "seams.png", "FIT.md"]), ["mix.wav"]);
  // The lock goes stale only now, while this run waits for its turn.
  const work = await cutShort(folder);
  await run.commit();
  assert.ok(!fs.existsSync(work), "the killed run's hidden folder is still there");
  assert.ok(!fs.existsSync(path.join(folder, out.LOCK)), "the lock is still there");
  assert.deepEqual(fs.readdirSync(folder).sort(), ["FIT.md", "cues.json", "fitted.wav", "seams.png"]);
  for (const name of ["fitted.wav", "seams.png", "FIT.md"]) assert.equal(fs.readFileSync(path.join(folder, name), "utf8"), `new ${name}\n`);
  const c = JSON.parse(fs.readFileSync(path.join(folder, "cues.json"), "utf8"));
  assert.equal(c.run, "new");
  assert.notEqual(earlierCues, fs.readFileSync(path.join(folder, "cues.json"), "utf8"));
});

test("a link named like a killed run's hidden folder, next to its lock, is never followed: no file of the out folder goes through it", posix, async () => {
  const folder = goodFit("half-done-link");
  const elsewhere = path.join(dir, "half-done-elsewhere");
  fs.mkdirSync(elsewhere);
  fs.copyFileSync(path.join(folder, "cues.json"), path.join(elsewhere, "cues.json"));
  const before = snapshot(folder);
  const dead = deadPid();
  const link = path.join(folder, `.musicfit-part-${dead}-deadbeef`);
  fs.symlinkSync(elsewhere, link);
  const lock = path.join(folder, out.LOCK);
  fs.writeFileSync(lock, `${require("node:os").hostname()} ${dead}\n`);
  await out.claim(folder, ["fitted.wav", "mix.wav", "cues.json", "seams.png", "FIT.md"]);
  assert.ok(!fs.existsSync(lock), "the stale lock is still there");
  fs.unlinkSync(link);
  assert.deepEqual(snapshot(folder), before);
  assert.deepEqual(fs.readdirSync(elsewhere), ["cues.json"]);
});

test("a run killed in the moment it moved its files in is undone by the next run there, which puts the earlier files back before anything else", async () => {
  const { file } = fixture("house");
  const folder = goodFit("killed-mid-commit");
  const before = snapshot(folder);
  await cutShort(folder);
  // A run refused once it has begun, for a video of another length, finds
  // the folder as it was before the killed run, and leaves it so.
  const film = path.join(dir, "killed-mid-commit.mp4");
  const made = spawnSync(process.env.FFMPEG_PATH || "ffmpeg", ["-hide_banner", "-nostdin", "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=160x96:r=25:d=5", "-c:v", "mpeg4", film], { encoding: "utf8" });
  assert.equal(made.status, 0, made.stderr);
  const refused = cli([file, "--length", "12", "--video", film, "--out", folder]);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /"killed-mid-commit\.mp4" is 5\.00 s long/);
  assert.deepEqual(snapshot(folder), before);
  // The same state again, and a run that ends well.
  await cutShort(folder);
  const run = cli([file, "--length", "12", "--out", folder]);
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, new RegExp(`Note    This run removed the earlier fit's mix\\.wav from ${quote(folder)}, as it does not write one\\.`));
  assert.deepEqual(fs.readdirSync(folder).sort(), ["FIT.md", "cues.json", "fitted.wav", "seams.png"]);
  assert.equal(JSON.parse(fs.readFileSync(path.join(folder, "cues.json"), "utf8")).musicfit, require("../package.json").version);
});

const notRoot = { skip: process.platform === "win32" ? "folder modes are POSIX" : process.getuid && process.getuid() === 0 ? "root may enter any folder" : false };

test("a run that has put its files in place ends well, though a dead run's hidden folder in that place may not be looked into", notRoot, () => {
  const { file } = fixture("house");
  for (const where of ["in the out folder", "beside it"]) {
    const parent = path.join(dir, `unreadable ${where}`);
    fs.mkdirSync(parent);
    const folder = path.join(parent, "fit");
    const first = cli([file, "--length", "12", "--out", folder]);
    assert.equal(first.status, 0, first.stderr);
    const earlier = fs.readFileSync(path.join(folder, "cues.json"), "utf8");
    const hidden = path.join(where === "beside it" ? parent : folder, `.musicfit-part-${deadPid()}-deadbeef`);
    fs.mkdirSync(hidden);
    age(hidden, 20);
    fs.chmodSync(hidden, 0o000);
    let run;
    try {
      run = cli([file, "--length", "12", "--hit", "8", "--out", folder]);
    } finally {
      fs.chmodSync(hidden, 0o755);
    }
    assert.equal(run.status, 0, `${where}: ${run.stderr}`);
    assert.match(run.stdout, /^Fitted /, where);
    assert.notEqual(fs.readFileSync(path.join(folder, "cues.json"), "utf8"), earlier, where);
    assert.ok(fs.existsSync(hidden), `${where}: the folder it may not look into went`);
  }
});

test("an out folder whose name is too long, or below a folder that may not be entered, is refused before any work: a name past 255 characters as the parameters are taken, with exit 2", { skip: notRoot.skip }, () => {
  const { file } = fixture("house");
  const long = path.join(dir, "a".repeat(300));
  const named = cli([file, "--length", "12", "--out", long]);
  assert.equal(named.status, 2);
  assert.ok(named.stderr.startsWith(`musicfit: --out holds a name of 300 characters, longer than the 255 a disk takes in one name: ${"a".repeat(100)}...\n\nUsage:`), named.stderr.slice(0, 300));
  assert.ok(!fs.existsSync(long));
  // May be written in, not entered: nothing can be made in it.
  const locked = path.join(dir, "locked-out");
  fs.mkdirSync(locked);
  fs.chmodSync(locked, 0o600);
  try {
    for (const at of [locked, path.join(locked, "sub"), path.join(locked, "sub", "deeper")]) {
      const run = cli([file, "--length", "12", "--out", at]);
      assert.equal(run.status, 1, at);
      assert.equal(run.stderr, `musicfit: Cannot write to ${at}: permission denied\n`);
    }
  } finally {
    fs.chmodSync(locked, 0o755);
  }
  assert.deepEqual(fs.readdirSync(locked), []);
});

test("the earlier files a run says it removes are read after the takeover of a run killed in that folder's commit, so what the takeover brings back goes too", async () => {
  const folder = goodFit("removes-after-kill");
  const writes = ["fitted.wav", "cues.json", "seams.png", "FIT.md"];
  const run = out.begin(folder);
  for (const name of ["fitted.wav", "seams.png", "FIT.md"]) fs.writeFileSync(run.file(name), `new ${name}\n`);
  // Killed as it moved its files in, after this run's claim() and before the note.
  await cutShort(folder);
  // As make() does, once the work is done.
  assert.deepEqual(await run.removes(writes), ["mix.wav"]);
  await out.record(run, { musicfit: "test", file: "fitted.wav", mix: null, video: null, run: "new" });
  await run.commit();
  assert.deepEqual(fs.readdirSync(folder).sort(), ["FIT.md", "cues.json", "fitted.wav", "seams.png"]);
  assert.deepEqual(out.listed(folder).sort(), ["FIT.md", "cues.json", "fitted.wav", "seams.png"]);
  assert.equal(JSON.parse(fs.readFileSync(path.join(folder, "cues.json"), "utf8")).run, "new");
});

// The lock of a run killed as it moved its files in, as cutShort() leaves it.
const killedLock = (pid) => `${require("node:os").hostname()} ${pid}\n`;

test("a .old that is a link is no folder of earlier files: nothing comes back through it", posix, async () => {
  const folder = goodFit("old-link");
  const elsewhere = path.join(dir, "old-link-elsewhere");
  fs.mkdirSync(elsewhere);
  fs.writeFileSync(path.join(elsewhere, "mix.wav"), "not an earlier file\n");
  fs.rmSync(path.join(folder, "mix.wav"));
  const dead = deadPid();
  const work = path.join(folder, `.musicfit-part-${dead}-0badc0de`);
  fs.mkdirSync(work);
  for (const name of ["fitted.wav", "seams.png", "FIT.md"]) fs.writeFileSync(path.join(work, name), `killed run's ${name}\n`);
  await out.record({ file: (name) => path.join(work, name) }, { musicfit: "test", file: "fitted.wav", mix: null, video: null });
  fs.symlinkSync(elsewhere, path.join(work, ".old"));
  fs.writeFileSync(path.join(folder, out.LOCK), killedLock(dead));
  await out.claim(folder, ["fitted.wav", "cues.json", "seams.png", "FIT.md"]);
  assert.ok(!fs.existsSync(path.join(folder, "mix.wav")), "a file came through the link");
  assert.equal(fs.readFileSync(path.join(elsewhere, "mix.wav"), "utf8"), "not an earlier file\n");
});

test("a killed run's hidden folder that has become a link by the time the next run puts things back is never followed", posix, async () => {
  const folder = goodFit("work-link");
  const before = snapshot(folder);
  const elsewhere = path.join(dir, "work-link-elsewhere");
  fs.mkdirSync(elsewhere);
  // A cues.json that vouches for the out folder's files, there through the link.
  fs.copyFileSync(path.join(folder, "cues.json"), path.join(elsewhere, "cues.json"));
  const dead = deadPid();
  const work = path.join(folder, `.musicfit-part-${dead}-0badc0de`);
  fs.mkdirSync(work);
  fs.copyFileSync(path.join(folder, "cues.json"), path.join(work, "cues.json"));
  const lock = path.join(folder, out.LOCK);
  fs.writeFileSync(lock, killedLock(dead));
  const real = fs.openSync;
  try {
    // Once the folder has been found, as the lock is taken for the takeover.
    fs.openSync = (at, flags, ...rest) => {
      if (at === lock && flags === "wx") {
        fs.rmSync(work, { recursive: true });
        fs.symlinkSync(elsewhere, work);
      }
      return real(at, flags, ...rest);
    };
    await out.claim(folder, ["fitted.wav", "mix.wav", "cues.json", "seams.png", "FIT.md"]);
  } finally {
    fs.openSync = real;
  }
  fs.unlinkSync(work);
  assert.deepEqual(snapshot(folder), before);
  assert.deepEqual(fs.readdirSync(elsewhere), ["cues.json"]);
});

test("a file that came, while the run worked, at a name the run writes stays, and the run fails and says so", async () => {
  const folder = outDir("came-meanwhile");
  fs.mkdirSync(folder);
  const run = out.begin(folder);
  for (const name of ["fitted.wav", "seams.png", "FIT.md"]) fs.writeFileSync(run.file(name), `new ${name}\n`);
  await out.record(run, { musicfit: "test", file: "fitted.wav", mix: null, video: null });
  fs.writeFileSync(path.join(folder, "FIT.md"), "the user's notes\n");
  await assert.rejects(run.commit(), new RegExp(`^Error: Could not put the new files in ${quote(folder)}: ${quote(path.join(folder, "FIT.md"))}: a file came there while the run worked\\. ${quote(folder)} is as it was\\.$`));
  run.abort();
  assert.equal(fs.readFileSync(path.join(folder, "FIT.md"), "utf8"), "the user's notes\n");
  assert.deepEqual(fs.readdirSync(folder), ["FIT.md"]);
});

test("an earlier file whose place was taken when the next run puts things back stays in the hidden folder, and the file in its place stays too", async () => {
  const folder = goodFit("place-taken");
  const earlier = fs.readFileSync(path.join(folder, "fitted.wav"));
  const work = await cutShort(folder);
  // The killed run's new fitted.wav has gone, and the user has put another there.
  fs.rmSync(path.join(folder, "fitted.wav"));
  fs.writeFileSync(path.join(folder, "fitted.wav"), "the user's own\n");
  await out.claim(folder, ["seams.png", "FIT.md"]);
  assert.equal(fs.readFileSync(path.join(folder, "fitted.wav"), "utf8"), "the user's own\n");
  assert.ok(fs.readFileSync(path.join(work, ".old", "fitted.wav")).equals(earlier), "the earlier fitted.wav is not in the hidden folder");
  // cues.json had its place free.
  assert.ok(out.listed(folder).includes("cues.json"));
  assert.ok(!fs.existsSync(path.join(work, ".old", "cues.json")));
});

test("a lock found stale is looked at again before it is taken away, so one another run has made since then stays", async () => {
  const folder = goodFit("lock-looked-again");
  const lock = path.join(folder, out.LOCK);
  fs.writeFileSync(lock, killedLock(deadPid()));
  const live = killedLock(process.pid);
  const real = fs.openSync;
  let looks = 0;
  let claimed;
  try {
    // Another run takes over the stale lock, and makes its own, between the
    // first look at it and the second.
    fs.openSync = (at, ...rest) => {
      if (at === lock && ++looks === 2) fs.writeFileSync(lock, live);
      return real(at, ...rest);
    };
    claimed = out.claim(folder, ["fitted.wav", "mix.wav", "cues.json", "seams.png", "FIT.md"]);
  } finally {
    fs.openSync = real;
  }
  assert.ok(looks >= 2, "the lock was looked at once");
  assert.equal(fs.readFileSync(lock, "utf8"), live);
  // claim() waits for that run, which now ends.
  fs.unlinkSync(lock);
  await claimed;
});

test("a lock held far longer than any commit takes is taken over, though the process it names still runs", { timeout: 30000 }, async () => {
  const folder = goodFit("lock-too-old");
  const lock = path.join(folder, out.LOCK);
  fs.writeFileSync(lock, killedLock(process.pid));
  const then = new Date(Date.now() - 70000);
  fs.utimesSync(lock, then, then);
  const run = out.begin(folder);
  for (const name of ["fitted.wav", "cues.json", "seams.png", "FIT.md"]) fs.writeFileSync(run.file(name), `new ${name}\n`);
  const started = Date.now();
  await run.commit();
  assert.ok(Date.now() - started < 5000, `the commit waited ${Date.now() - started} ms`);
  assert.ok(!fs.existsSync(lock));
  assert.equal(fs.readFileSync(path.join(folder, "FIT.md"), "utf8"), "new FIT.md\n");
});

// A folder as another run leaves it in the middle of its commit: its lock
// held, by a process that runs, and cues.json moved aside. Returns what ends
// that commit.
function midCommit(folder) {
  const cues = path.join(folder, "cues.json");
  const aside = `${folder}.cues-aside`;
  const lock = path.join(folder, out.LOCK);
  fs.renameSync(cues, aside);
  fs.writeFileSync(lock, killedLock(process.pid));
  return () => {
    fs.renameSync(aside, cues);
    fs.unlinkSync(lock);
  };
}
const moment = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test("a run that starts while another run in that folder moves its files in waits for it, so the files there are not taken for someone else's", async () => {
  const { file } = fixture("house");
  const folder = goodFit("waits-for-commit");
  const done = midCommit(folder);
  const fitting = fit(file, { fps: 30, duck: 10, lufs: -14, end: "auto", length: 12, hit: 6, out: folder });
  await moment(150);
  done();
  const { cues } = await fitting;
  assert.equal(cues.drop.time, 6);
  assert.deepEqual(fs.readdirSync(folder).sort(), ["FIT.md", "cues.json", "fitted.wav", "seams.png"]);
});

test("the earlier files a run says it removes are read once another run in that folder has finished moving its files", async () => {
  const folder = goodFit("removes-waits");
  const writes = ["fitted.wav", "cues.json", "seams.png", "FIT.md"];
  const run = out.begin(folder);
  for (const name of ["fitted.wav", "seams.png", "FIT.md"]) fs.writeFileSync(run.file(name), `new ${name}\n`);
  const done = midCommit(folder);
  const removing = run.removes(writes);
  await moment(150);
  done();
  assert.deepEqual(await removing, ["mix.wav"]);
  run.abort();
});

test("a killed run's folder behind a link put at the out folder's name while a run works, or while it waits for another run to move its files in, is not put right: nothing there changes, and the run says it is a link", posix, async () => {
  const elsewhere = goodFit("late-link-elsewhere");
  await cutShort(elsewhere);
  const before = snapshot(elsewhere);
  const folder = outDir("late-link");
  const run = out.begin(folder);
  for (const name of ["fitted.wav", "seams.png", "FIT.md"]) fs.writeFileSync(run.file(name), `new ${name}\n`);
  fs.symlinkSync(elsewhere, folder);
  await assert.rejects(run.removes(WRITES), { message: `Cannot write to ${folder}: ${LINK}` });
  run.abort();
  assert.deepEqual(snapshot(elsewhere), before);
  const waits = goodFit("late-link-waits");
  midCommit(waits);
  const claimed = out.claim(waits, WRITES);
  await moment(150);
  fs.renameSync(waits, `${waits}-was`);
  fs.symlinkSync(elsewhere, waits);
  await assert.rejects(claimed, { message: `Cannot write to ${waits}: ${LINK}` });
  assert.deepEqual(snapshot(elsewhere), before);
});

test("a run that does not end well removes the empty folders it made and none that has come in their place, as through a link put on the way while it worked", posix, async () => {
  const root = path.join(dir, "made-by-the-run");
  fs.mkdirSync(path.join(root, "elsewhere", "b"), { recursive: true });
  // The folders above the out folder, made as the run first writes.
  const run = out.begin(path.join(root, "a", "b", "fit"));
  fs.writeFileSync(run.file("fitted.wav"), "new\n");
  fs.renameSync(path.join(root, "a"), path.join(root, "a-was"));
  fs.symlinkSync("elsewhere", path.join(root, "a"));
  run.abort();
  assert.deepEqual(fs.readdirSync(path.join(root, "elsewhere")), ["b"]);
  // The out folder itself, made as the files go in, with another there by the
  // time they cannot.
  const folder = path.join(root, "own", "fit");
  const late = out.begin(folder);
  for (const name of WRITES) fs.writeFileSync(late.file(name), `new ${name}\n`);
  const real = fs.openSync;
  try {
    fs.openSync = (at, ...rest) => {
      if (at !== path.join(folder, out.LOCK)) return real(at, ...rest);
      fs.renameSync(folder, `${folder}-was`);
      fs.mkdirSync(folder);
      throw Object.assign(new Error("EIO: i/o error, open"), { code: "EIO", syscall: "open" });
    };
    await assert.rejects(late.commit(), /^Error: Could not put the new files in /);
  } finally {
    fs.openSync = real;
  }
  assert.deepEqual(fs.readdirSync(path.join(root, "own")).sort(), ["fit", "fit-was"]);
  // What a mkdir made before it failed partway, as on a disk that fills, goes.
  const { mkdirSync } = fs;
  const partway = out.begin(path.join(root, "c", "d", "e", "fit"));
  try {
    fs.mkdirSync = (at, ...rest) => {
      if (at !== path.join(root, "c", "d", "e")) return mkdirSync(at, ...rest);
      mkdirSync(path.join(root, "c", "d"), { recursive: true });
      throw Object.assign(new Error("ENOSPC: no space left on device, mkdir"), { code: "ENOSPC" });
    };
    assert.throws(() => partway.file("fitted.wav"), /the disk is full/);
  } finally {
    fs.mkdirSync = mkdirSync;
  }
  partway.abort();
  assert.ok(!fs.existsSync(path.join(root, "c")), "a folder the run made stays");
});

// A run that wrote below the same new folder, and failed, takes that folder away
// again. One that has made nothing there yet makes it anew; one that has its
// hidden folder there has lost that.
test("a folder above the out folder that another run made and took away again is made anew, until the run has its hidden folder there", async () => {
  const root = path.join(dir, "made-by-another");
  for (const asked of [false, true]) {
    fs.mkdirSync(path.join(root, "new"), { recursive: true });
    const run = out.begin(path.join(root, "new", "fit"));
    fs.rmdirSync(path.join(root, "new"));
    if (asked) assert.deepEqual(await run.removes(WRITES), []);
    for (const name of WRITES) fs.writeFileSync(run.file(name), `new ${name}\n`);
    await run.commit();
    assert.deepEqual(fs.readdirSync(path.join(root, "new", "fit")).sort(), [...WRITES].sort());
    fs.rmSync(root, { recursive: true });
  }
  const folder = path.join(root, "new", "fit");
  fs.mkdirSync(path.join(root, "new"), { recursive: true });
  const late = out.begin(folder);
  fs.writeFileSync(late.file("fitted.wav"), "new\n");
  fs.renameSync(path.join(root, "new"), path.join(root, "was"));
  await assert.rejects(late.removes(WRITES), { message: `Cannot write to ${folder}: ${path.join(root, "new")} was moved or removed while the run worked` });
  late.abort();
  assert.deepEqual(fs.readdirSync(root), ["was"]);
});

test("a stop while a run waits for another run in that folder is said, and the folder stays as it was", posix, async () => {
  const film = path.join(dir, "waits-film.mp4");
  const made = spawnSync(process.env.FFMPEG_PATH || "ffmpeg", ["-hide_banner", "-nostdin", "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=160x96:r=25:d=12", "-c:v", "mpeg4", film], { encoding: "utf8" });
  assert.equal(made.status, 0, made.stderr);
  const folder = goodFit("waits-stopped");
  fs.writeFileSync(path.join(folder, out.LOCK), killedLock(process.pid));
  const before = snapshot(folder);
  const state = path.join(dir, `waits-${process.hrtime.bigint()}`);
  // A length in frames, so the stand-in's list of calls says when the run has
  // read the video's frame rate, and nothing is left to do before it waits.
  const child = spawn(process.execPath, [CLI, fixture("house").file, "--length", "300f", "--video", film, "--video-sound", "drop", "--out", folder], { env: { ...process.env, FFMPEG_PATH: path.join(FIXTURES, "argslog", "ffmpeg"), MUSICFIT_TEST_STATE: state } });
  let stderr = "";
  child.stderr.on("data", (d) => (stderr += d));
  const ended = new Promise((resolve) => child.on("exit", (code, signal) => resolve({ code, signal })));
  for (let i = 0; i < 3000 && !(fs.existsSync(state) && /frames:v/.test(fs.readFileSync(state, "utf8"))); i++) await moment(10);
  await moment(400);
  child.kill("SIGINT");
  const end = await ended;
  assert.equal(end.signal, "SIGINT", `${end.code} ${stderr}`);
  assert.equal(stderr, `musicfit: stopped, so ${folder} is as it was\n`);
  assert.deepEqual(snapshot(folder), before);
});

test("a file and a link named like a dead run's old hidden folder are not its hidden folder, and sweep() leaves them alone", posix, () => {
  const folder = outDir("sweep-names");
  fs.mkdirSync(folder);
  const dead = deadPid();
  const then = new Date(Date.now() - 20 * 60000);
  const file = path.join(folder, `.musicfit-part-${dead}-aaaaaaaa`);
  fs.writeFileSync(file, "the user's\n");
  fs.utimesSync(file, then, then);
  const elsewhere = path.join(dir, "sweep-names-elsewhere");
  fs.mkdirSync(elsewhere);
  fs.writeFileSync(path.join(elsewhere, "keep.txt"), "kept\n");
  const link = path.join(folder, `.musicfit-part-${dead}-bbbbbbbb`);
  fs.symlinkSync(elsewhere, link);
  fs.lutimesSync(link, then, then);
  out.sweep(folder);
  assert.equal(fs.readFileSync(file, "utf8"), "the user's\n");
  assert.ok(fs.lstatSync(link).isSymbolicLink(), "the link went");
  assert.deepEqual(fs.readdirSync(elsewhere), ["keep.txt"]);
});

// A folder of the user's beside an out folder that holds an earlier run's
// files: some of its files have the names a run writes, and one is in .old.
const earlierFiles = { folder: null };
async function sharedFolder(name) {
  const root = path.join(dir, name);
  const folder = path.join(root, "fit");
  const photos = path.join(root, "photos");
  if (!earlierFiles.folder) {
    earlierFiles.folder = outDir("earlier-files");
    fs.mkdirSync(earlierFiles.folder);
    for (const file of ["fitted.wav", "seams.png", "FIT.md"]) fs.writeFileSync(path.join(earlierFiles.folder, file), `earlier ${file}\n`);
    await out.record({ file: (file) => path.join(earlierFiles.folder, file) }, { musicfit: "test", file: "fitted.wav", mix: null, video: null, run: "earlier" });
  }
  fs.cpSync(earlierFiles.folder, folder, { recursive: true, preserveTimestamps: true });
  for (const file of [...WRITES, "holiday.jpg", "letters/one.txt", ".old/cues.json", ".old/fitted.wav"]) {
    fs.mkdirSync(path.dirname(path.join(photos, file)), { recursive: true });
    fs.writeFileSync(path.join(photos, file), `the user's ${file}\n`);
  }
  return { root, folder, photos };
}

// Does `work` with something else at the name of a run's hidden folder, `part`
// or the one the run makes as `made` tells, which can be .old in it, or at that
// of the folder `of` it is in, from the `n`-th call of node:fs on that `counts`
// tells, right before it, or right `after` it: the folder goes to `aside`, and
// `put` makes what takes its name. Returns the name, or null where the folder
// was gone by then.
async function takenAt(n, { part = null, made = PART, of = null, aside, put, counts, after = false }, work) {
  const names = Object.keys(fs).filter((name) => name.endsWith("Sync"));
  const real = Object.fromEntries(names.map((name) => [name, fs[name]]));
  let seen = 0;
  let took = null;
  const change = () => {
    Object.assign(fs, real);
    const at = of || part;
    if (!fs.existsSync(at)) return;
    fs.renameSync(at, aside);
    put(at);
    took = at;
  };
  for (const name of names) {
    fs[name] = (...args) => {
      const now = Boolean(part) && counts(name, args, of || part) && ++seen === n;
      if (now && !after) change();
      try {
        return real[name](...args);
      } finally {
        if (now && after) change();
        if (!part && name === "mkdirSync" && made.test(String(args[0]))) part = byName(args[0]);
      }
    };
  }
  try {
    await work();
  } finally {
    Object.assign(fs, real);
  }
  return took;
}
const PART = /[\\/]\.musicfit-part-\d+-[0-9a-f]{8}$/;
const OLD = /[\\/]\.old$/;

// The ways something else takes the name: right before each step and each look
// at the name where the run goes by the folders it holds, on Linux, and right
// after each step where it goes by names, as on macOS and Windows, or on Linux
// without /proc, so that the look before the next one meets it.
const isStep = (name) => /^(mkdir|open|readdir|rename|rm|rmdir|unlink|writeFile)Sync$/.test(name);
const TAKES = [
  { by: "folder", counts: (name, [at], part) => isStep(name) || (name === "lstatSync" && byName(at) === part), skip: process.platform !== "linux" },
  { by: "name", counts: isStep, after: true },
];
async function going(by, work) {
  const { lstatSync } = fs;
  if (by === "name") {
    fs.lstatSync = (at, ...rest) => {
      if (String(at).startsWith("/proc/self/fd/")) throw Object.assign(new Error("ENOENT: no such file or directory, lstat"), { code: "ENOENT" });
      return lstatSync(at, ...rest);
    };
  }
  try {
    return await work();
  } finally {
    fs.lstatSync = lstatSync;
  }
}
const whose = (at) => (fs.existsSync(at) ? (/\b(earlier|new)\b/.exec(fs.readFileSync(at, "utf8")) || ["the user's"])[0] : "none");
// What takes a name: of the hidden folder, of the out folder it is in, or of the
// folder in it for the earlier files, where others may write in it too.
const KINDS = [["link", "the hidden folder"], ["folder", "the hidden folder"], ["folder", "the out folder"], ["link", ".old in the hidden folder"]];

test("a link to a folder of the user's, or that folder itself, that takes the name of a run's hidden folder, of its out folder, or of .old in the hidden one, at any step keeps every file: the run ends well, or it fails, cannot move a file in or is stopped with every earlier file in its place or named, and says what is no longer its folder", { ...posix, timeout: 300000 }, async () => {
  // A run by the steps of fit.js, with files of a few bytes.
  const runs = async (folder, way) => {
    const run = out.begin(folder);
    try {
      await out.claim(folder, WRITES);
      fs.writeFileSync(run.scratch("sound.m4a"), "new sound\n", out.NEW);
      for (const name of ["fitted.wav", "seams.png", "FIT.md"]) fs.writeFileSync(run.file(name), `new ${name}\n`, out.NEW);
      await out.record(run, { musicfit: "test", file: "fitted.wav", mix: null, video: null, run: "new" });
      if (way === "stops") return out.stopAll().pop();
      if (way === "fails") throw new Error("the run failed");
      if (way === "cannot move") {
        const { renameSync } = fs;
        fs.renameSync = (from, to) => {
          if (path.basename(from) === "seams.png" && path.basename(path.dirname(byName(from))) !== ".old" && byName(to) === path.join(folder, "seams.png")) throw Object.assign(new Error("EIO: i/o error, rename"), { code: "EIO" });
          return renameSync(from, to);
        };
      }
      await run.commit();
      return null;
    } catch (err) {
      run.abort();
      return run.explain(err).message;
    }
  };
  for (const { by, counts, after, skip } of TAKES) {
    if (skip) continue;
    for (const way of ["ends well", "fails", "cannot move", "stops"]) {
      for (const [kind, what] of KINDS) {
        const whole = what === "the out folder";
        const old = what.startsWith(".old");
        // No .old is made before the files move.
        if (old && !["ends well", "cannot move"].includes(way)) continue;
        for (let n = 1; ; n++) {
          const label = `${way}, a ${kind} at the name of ${what} by ${by} at call ${n}`;
          const { root, folder, photos } = await sharedFolder("taken-run");
          const before = snapshot(photos);
          const aside = path.join(root, "aside");
          let said;
          const part = await going(by, () => takenAt(n, { made: old ? OLD : PART, of: whole ? folder : null, aside, counts, after, put: (at) => (kind === "link" ? fs.symlinkSync(photos, at) : fs.renameSync(photos, at)) }, async () => (said = await runs(folder, way))));
          if (part) assert.deepEqual(snapshot(kind === "link" ? photos : part), before, `${label}: ${said}`);
          if (part && whole) {
            // The out folder has all its files, wherever it went, or as many as
            // could go back where nothing but its name leads there.
            const hidden = fs.readdirSync(aside).find((name) => PART.test(path.sep + name));
            const now = WRITES.map((name) => whose(path.join(aside, name)));
            if (said === null) assert.deepEqual(now, WRITES.map(() => "new"), label);
            else if (by === "folder") assert.deepEqual(now, WRITES.map(() => "earlier"), `${label}: ${said}`);
            else for (const [i, name] of WRITES.entries()) assert.ok(now[i] === "earlier" || (hidden && whose(path.join(aside, hidden, ".old", name)) === "earlier"), `${label}: ${name}: ${said}`);
          } else if (part && old) {
            // Without the folder held, an earlier file set aside stays in it.
            const now = WRITES.map((name) => whose(path.join(folder, name)));
            const away = WRITES.filter((name, i) => now[i] !== "earlier");
            if (said === null) assert.deepEqual(now, WRITES.map(() => "new"), label);
            else {
              assert.ok(by === "name" || !away.length, `${label}: ${away}: ${said}`);
              for (const name of away) assert.equal(whose(path.join(aside, name)), "earlier", `${label}: ${name}: ${said}`);
              if (away.length) assert.ok(said.includes(` could not be put back: ${away.length > 1 ? "they are" : "it is"} in the folder .old this run made in ${path.dirname(part)}, which is no longer there.`), `${label}: ${said}`);
              else assert.ok(said.includes(`${folder} is as it was`), `${label}: ${said}`);
            }
          } else if (part) {
            const now = WRITES.map((name) => whose(path.join(folder, name)));
            if (said === null) assert.deepEqual(now, WRITES.map(() => "new"), label);
            else {
              // Without the folder held, an earlier file set aside went with it.
              const away = WRITES.filter((name, i) => now[i] !== "earlier");
              assert.ok(by === "name" || !away.length, `${label}: ${away}: ${said}`);
              for (const name of away) assert.equal(whose(path.join(aside, ".old", name)), "earlier", `${label}: ${name}: ${said}`);
              if (away.length) assert.match(said, new RegExp(` The earlier ${away.length > 1 ? "[^ ]+(, [^ ]+)* and " : ""}[^ ]+ could not be put back: (it is|they are) in \\.old in the hidden folder this run made, which is no longer at ${quote(part)}\\.`), label);
              else assert.ok(said.includes(`${folder} is as it was but for ${part}, which is no longer the hidden folder this run made: the run moved and removed nothing there`), `${label}: ${said}`);
            }
          }
          fs.rmSync(root, { recursive: true });
          if (!part) {
            assert.ok(n > 5, `${label}: the run ended before anything took the name`);
            break;
          }
        }
      }
    }
  }
});

test("a folder of the user's that has a killed run's hidden folder's name stays, an earlier run's out folder too, and so does what takes the name of such a hidden folder, of the out folder it is in, or of .old in it, while a later run removes it or puts its files back", { ...posix, timeout: 300000 }, async () => {
  const dead = deadPid();
  const hidden = `.musicfit-part-${dead}-0badc0de`;
  // The user's folder and an earlier run's, long unchanged, under the name.
  for (const which of ["photos", "fit"]) {
    const { root, folder, photos } = await sharedFolder(`taken-name-${which}`);
    const at = path.join(folder, hidden);
    fs.rmSync(path.join(photos, ".old"), { recursive: true });
    if (which === "photos") fs.renameSync(photos, at);
    else fs.cpSync(folder, path.join(root, "copy"), { recursive: true });
    if (which === "fit") fs.renameSync(path.join(root, "copy"), at);
    age(at, 20);
    const before = snapshot(folder);
    out.sweep(folder);
    assert.deepEqual(snapshot(folder), before, which);
    // As the run that was killed while it held the lock.
    fs.writeFileSync(path.join(folder, out.LOCK), killedLock(dead));
    await out.claim(folder, WRITES);
    assert.deepEqual(snapshot(folder), before, `${which}, with a lock`);
  }
  // A killed run's own, at each step of its removal and of the putting back.
  for (const { by, counts, after, skip } of TAKES) {
    if (skip) continue;
    for (const way of ["removed", "put back"]) {
      for (const [kind, what] of KINDS) {
        const whole = what === "the out folder";
        const old = what.startsWith(".old");
        for (let n = 1; ; n++) {
          const label = `${way}, a ${kind} at the name of ${what} by ${by} at call ${n}`;
          const { root, folder, photos } = await sharedFolder("taken-leftover");
          const before = snapshot(photos);
          const earlier = snapshot(folder);
          const part = path.join(folder, hidden);
          for (const sub of [".tmp", ".old"]) fs.mkdirSync(path.join(part, sub), { recursive: true });
          fs.writeFileSync(path.join(part, ".tmp", "sound.m4a"), "killed run's sound\n");
          for (const name of ["fitted.wav", "seams.png", "FIT.md"]) fs.writeFileSync(path.join(part, name), `killed run's ${name}\n`);
          if (way === "put back") {
            await out.record({ file: (name) => path.join(part, name) }, { musicfit: "test", file: "fitted.wav", mix: null, video: null });
            for (const name of ["cues.json", "fitted.wav"]) fs.renameSync(path.join(folder, name), path.join(part, ".old", name));
            fs.renameSync(path.join(part, "fitted.wav"), path.join(folder, "fitted.wav"));
            fs.writeFileSync(path.join(folder, out.LOCK), killedLock(dead));
          }
          age(part, 20);
          const aside = path.join(root, "aside");
          let said = null;
          const took = await going(by, () => takenAt(n, { part, of: whole ? folder : old ? path.join(part, ".old") : null, aside, counts, after, put: (at) => (kind === "link" ? fs.symlinkSync(photos, at) : fs.renameSync(photos, at)) }, async () => (way === "removed" ? out.sweep(folder) : out.claim(folder, WRITES).catch((err) => (said = err.message)))));
          if (took) {
            assert.deepEqual(snapshot(kind === "link" ? photos : took), before, `${label}: ${said}`);
            // The earlier files are in the out folder or the hidden one, or
            // wherever these went.
            const [home, gone] = whole ? [aside, path.join(aside, hidden)] : [folder, aside];
            for (const name of ["cues.json", "fitted.wav", "seams.png", "FIT.md"]) assert.ok([home, path.join(gone, ".old"), gone].some((at) => whose(path.join(at, name)) === "earlier"), `${label}: ${name}: ${said}`);
          } else assert.deepEqual(snapshot(folder), earlier, `${label}: ${said}`);
          fs.rmSync(root, { recursive: true });
          if (!took) break;
        }
      }
    }
  }
});

test("a file of the user's behind the name of a run's hidden folder, or of .tmp in it, by the time ffmpeg writes there is not written over, nor laid under the video: the run fails and says so, and where only .tmp lost its name it goes on in the one it made", posix, async () => {
  const film = path.join(dir, "taken-film.mp4");
  const made = spawnSync(process.env.FFMPEG_PATH || "ffmpeg", ["-hide_banner", "-nostdin", "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=160x96:r=25:d=12", "-c:v", "mpeg4", film], { encoding: "utf8" });
  assert.equal(made.status, 0, made.stderr);
  const folder = goodFit("taken-by-ffmpeg");
  const before = snapshot(folder);
  // The sound of a file, packet by packet.
  const soundOf = (file) => {
    const { status, stdout, stderr } = spawnSync(process.env.FFMPEG_PATH || "ffmpeg", ["-hide_banner", "-nostdin", "-v", "error", "-i", file, "-map", "0:a:0", "-c", "copy", "-f", "md5", "-"], { encoding: "utf8" });
    assert.equal(status, 0, stderr);
    return stdout;
  };
  // What ffmpeg writes as the name is taken. The user's folder has a file of
  // that name, for the sound a real one, as a recording of theirs is.
  for (const name of ["fitted.wav", "video.mp4", "sound.m4a.0.m4a"]) {
    const photos = path.join(dir, `taken-by-ffmpeg-${name}`);
    const aside = `${photos}-aside`;
    const theirs = path.join(photos, name);
    fs.mkdirSync(photos);
    if (name.startsWith("sound")) {
      const tone = spawnSync(process.env.FFMPEG_PATH || "ffmpeg", ["-hide_banner", "-nostdin", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=12", "-ac", "2", "-c:a", "aac", theirs], { encoding: "utf8" });
      assert.equal(tone.status, 0, tone.stderr);
    } else fs.writeFileSync(theirs, `the user's ${name}\n`);
    const kept = fs.readFileSync(theirs);
    const run = cli([fixture("house").file, "--length", "12", "--video", film, "--video-sound", "drop", "--out", folder], { FFMPEG_PATH: path.join(FIXTURES, "taken", "ffmpeg"), MUSICFIT_TEST_NAME: name, MUSICFIT_TEST_TO: photos, MUSICFIT_TEST_ASIDE: aside });
    assert.ok(fs.existsSync(aside), `${name}: nothing took the name: ${run.stderr}`);
    assert.ok(fs.readFileSync(theirs).equals(kept), `${name}: ${run.stderr}`);
    assert.deepEqual(fs.readdirSync(photos), [name], `${name}: ${run.stderr}`);
    if (name.startsWith("sound")) {
      // Through .tmp itself, which only Linux gives a way into.
      if (process.platform !== "linux") continue;
      assert.equal(run.status, 0, run.stderr);
      const under = soundOf(path.join(folder, "video.mp4"));
      assert.ok(fs.readdirSync(aside).some((each) => soundOf(path.join(aside, each)) === under), "the video's sound is none the run made");
      assert.notEqual(under, soundOf(theirs));
      assert.deepEqual(fs.readdirSync(folder).filter((each) => each.startsWith(".")), []);
      continue;
    }
    assert.equal(run.status, 1, `${name}: ${run.stderr}`);
    const part = fs.readdirSync(folder).find((e) => PART.test(path.sep + e));
    assert.ok(run.stderr.endsWith(`\nmusicfit: Cannot write to ${folder}: something else took the place of the run's hidden folder. ${folder} is as it was but for ${path.join(folder, part)}, which is no longer the hidden folder this run made: the run moved and removed nothing there.\n`), `${name}: ${run.stderr}`);
    fs.unlinkSync(path.join(folder, part));
    assert.deepEqual(snapshot(folder), before, name);
  }
});

// Where no mode with the setgid bit may be given to a folder, as in a systemd
// service with RestrictSUIDSGID=yes, whose system answers one with EPERM.
const withoutSetgid = (fchmodSync) => (fd, mode) => {
  if (mode & 0o6000) throw Object.assign(new Error("EPERM: operation not permitted, fchmod"), { code: "EPERM" });
  return fchmodSync(fd, mode);
};

test("where a umask of 002 lets a group write, only the run's user may write in its hidden folder and in .old there, and nobody else look into .tmp, with no change of a mode, which could take a team's group off or be refused; the files put in place, and a folder kept for people to take files out of, have the access the umask gives, the folder also where the system refuses a mode with the setgid bit of a team's folder", posix, async () => {
  const was = process.umask(0o002);
  const { renameSync, fchmodSync } = fs;
  try {
    // A team's folder, whose group what is made in it gets.
    const folder = goodFit("group-writes");
    fs.chmodSync(folder, 0o2775);
    const mode = (at) => (fs.statSync(at).mode & 0o7777).toString(8);
    const plain = path.join(folder, "plain");
    fs.mkdirSync(plain);
    const [open, shut] = [mode(plain), (fs.statSync(plain).mode & 0o7755).toString(8)];
    fs.rmdirSync(plain);
    assert.notEqual(open, shut);
    const filled = async () => {
      const run = out.begin(folder);
      fs.writeFileSync(run.scratch("sound.m4a.0.m4a"), "new sound\n", out.NEW);
      for (const name of ["fitted.wav", "seams.png", "FIT.md"]) fs.writeFileSync(run.file(name), `new ${name}\n`, out.NEW);
      await out.record(run, { musicfit: "test", file: "fitted.wav", mix: null, video: null, run: "new" });
      const hidden = path.dirname(run.file("cues.json"));
      assert.deepEqual([mode(folder), mode(hidden), fs.statSync(path.join(hidden, ".tmp")).mode & 0o777], ["2775", shut, 0o700]);
      return run;
    };
    // The first move puts the earlier cues.json in .old.
    let changes = 0;
    let old = null;
    fs.fchmodSync = (...args) => {
      changes++;
      return fchmodSync(...args);
    };
    fs.renameSync = (from, to) => {
      old ||= mode(path.dirname(to));
      return renameSync(from, to);
    };
    await (await filled()).commit();
    assert.deepEqual([old, changes], [shut, 0]);
    assert.deepEqual(WRITES.map((name) => mode(path.join(folder, name))), WRITES.map(() => "664"));
    for (const [chmod, gives] of [[fchmodSync, open], [withoutSetgid(fchmodSync), open.slice(1)]]) {
      // A good fit there again, after the round before.
      Object.assign(fs, { renameSync, fchmodSync: chmod });
      fs.rmSync(path.join(folder, "fitted.wav"));
      await (await filled()).commit();
      // The third move puts the new fitted.wav in; at the fourth, another
      // program has put a file of its own there, so the earlier one is kept.
      const run = await filled();
      let count = 0;
      fs.renameSync = (from, to) => {
        if (++count === 4) {
          fs.rmSync(path.join(folder, "fitted.wav"));
          fs.writeFileSync(path.join(folder, "fitted.wav"), "another program's\n");
          throw Object.assign(new Error("not now"), { code: "EIO" });
        }
        return renameSync(from, to);
      };
      await assert.rejects(run.commit(), /could not be put back: it is in .*musicfit-kept-/);
      const [kept, ...others] = fs.readdirSync(folder).filter((name) => name.startsWith("musicfit-kept-"));
      assert.deepEqual([others, mode(path.join(folder, kept)), mode(path.join(folder, kept, ".old"))], [[], gives, gives]);
      assert.deepEqual(fs.readdirSync(path.join(folder, kept)).sort(), [".old", "musicfit-kept.txt"]);
      fs.rmSync(path.join(folder, kept), { recursive: true });
    }
  } finally {
    Object.assign(fs, { renameSync, fchmodSync });
    process.umask(was);
  }
});

test("a folder of the user's own that a team may write in, moved to the name of a run's hidden folder before the run holds it, keeps its files and its access where it has any, and is shut to the others before the run works in it where it is empty, also where the system refuses a mode with the setgid bit it has", posix, () => {
  const folder = goodFit("own-hidden");
  const { mkdirSync, fchmodSync } = fs;
  const mode = (at) => (fs.statSync(at).mode & 0o777).toString(8);
  // Moves the folder made aside and one of the user's own to its name.
  let n = 0;
  const swapped = (files, has = 0o775) => {
    const own = path.join(dir, `own-hidden-${++n}`);
    mkdirSync(own);
    for (const name of files) fs.writeFileSync(path.join(own, name), "mine\n");
    fs.chmodSync(own, has);
    fs.mkdirSync = (at, ...rest) => {
      const made = mkdirSync(at, ...rest);
      if (!PART.test(at)) return made;
      fs.mkdirSync = mkdirSync;
      fs.renameSync(at, `${own}-aside`);
      fs.renameSync(own, at);
      return made;
    };
  };
  try {
    swapped(["letter.txt"]);
    const refused = out.begin(folder);
    assert.throws(() => refused.file("fitted.wav"), /something else took the place of the run's hidden folder/);
    refused.abort();
    const [name] = fs.readdirSync(folder).filter((each) => PART.test(path.sep + each));
    assert.deepEqual([mode(path.join(folder, name)), fs.readdirSync(path.join(folder, name))], ["775", ["letter.txt"]]);
    fs.rmSync(path.join(folder, name), { recursive: true });
    for (const [has, chmod] of [[0o775, fchmodSync], [0o2775, withoutSetgid(fchmodSync)]]) {
      swapped([], has);
      fs.fchmodSync = chmod;
      const run = out.begin(folder);
      const hidden = path.dirname(run.file("fitted.wav"));
      assert.deepEqual([mode(hidden), fs.readdirSync(hidden)], ["755", [".tmp"]]);
      run.abort();
      assert.ok(!fs.existsSync(hidden));
    }
  } finally {
    Object.assign(fs, { mkdirSync, fchmodSync });
  }
});

test("a run whose hidden folder went while it worked, as a clean-up of the disk takes it, says that, and not what ffmpeg said of a file it could not open", posix, () => {
  const folder = goodFit("hidden-gone");
  const before = snapshot(folder);
  const run = out.begin(folder);
  fs.rmSync(path.dirname(run.file("fitted.wav")), { recursive: true });
  run.abort();
  const said = 'ffmpeg: "Error opening output sound.m4a.0.m4a: No such file or directory"';
  assert.equal(run.explain(Object.assign(new Error(said), { said })).message, `Cannot write to ${folder}: the run's hidden folder is not there any more`);
  assert.deepEqual(snapshot(folder), before);
});

test("another user's folder at the name of a run's hidden folder by the time the run holds it is not taken for the one it made, and one on a disk that gives all that is made there to one number is", users, async () => {
  const folder = goodFit("another-hidden");
  const before = snapshot(folder);
  await ownedBy((at) => (PART.test(at) ? ANOTHER : undefined), () => {
    const run = out.begin(folder);
    assert.throws(() => run.file("fitted.wav"), { message: `Cannot write to ${folder}: something else took the place of the run's hidden folder` });
    run.abort();
  });
  assert.deepEqual(snapshot(folder), before);
  await ownedBy((at) => (at.startsWith(folder + path.sep) || at.startsWith("/proc/self/fd/") ? ANOTHER : undefined), () => {
    const run = out.begin(folder);
    fs.writeFileSync(run.scratch("sound.m4a.0.m4a"), "new sound\n", out.NEW);
    fs.writeFileSync(run.file("fitted.wav"), "new fitted.wav\n", out.NEW);
    run.abort();
  });
  assert.deepEqual(snapshot(folder), before);
});

// The escape rule of the train (kit lesson 3.18), all in one name: a CSI
// that colors and one that clears the screen, a clipboard write (OSC 52), a
// window title (OSC 0), the 8-bit forms of a CSI and of an OSC, DEL, NEL and
// a character that turns text around. A file's name may hold each of them.
const ESC = String.fromCodePoint(0x1b);
const BEL = String.fromCodePoint(0x07);
const C1 = (n) => String.fromCodePoint(n);
const ESCAPE_SET = `${ESC}[31m${ESC}[2J${ESC}]52;c;aGk=${BEL}${ESC}]0;title${BEL}${C1(0x9b)}31m${C1(0x9d)}0;t${C1(0x9c)}${C1(0x7f)}${C1(0x85)}${C1(0x202e)}`;
// Any of them raw: an escape, a bell, DEL, a C1 control or U+202E.
const RAW_SET = /[\u001b\u0007\u007f-\u009f\u202e]/u;

test("the escape rule's set in every name musicfit prints or writes, the track's, the voice's, the video's and the folder's, and in the warnings that name the video, is never raw on stdout, on stderr, in cues.json, in FIT.md or in the note of a kept folder: a fit, its JSON, an analysis, a failure and a refusal, each as JSON too, a stop, and a commit that could not put every earlier file back", posix, async () => {
  const named = (name) => path.join(dir, `${ESCAPE_SET}${name}`);
  const track = named("track.wav");
  fs.copyFileSync(fixture("house").file, track);
  const voice = named("voice.wav");
  fs.copyFileSync(fixture("voice").file, voice);
  // A video of 12 s at 25 fps with a tone of its own, kept under the
  // music, so the warnings name it.
  const film = named("film.mp4");
  const made = spawnSync(process.env.FFMPEG_PATH || "ffmpeg", ["-hide_banner", "-nostdin", "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=160x96:r=25:d=12", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=12", "-map", "0:v:0", "-map", "1:a:0", "-c:v", "mpeg4", "-c:a", "aac", "-t", "12", film], { encoding: "utf8" });
  assert.equal(made.status, 0, made.stderr);
  const clean = (label, text) => assert.doesNotMatch(text, RAW_SET, label);
  const reports = (folder) => {
    for (const name of ["cues.json", "FIT.md"]) clean(`${name} of ${JSON.stringify(path.basename(folder))}`, fs.readFileSync(path.join(folder, name), "utf8"));
  };
  // A fit with the voice and the video at 30 fps, where the video runs at
  // 25: its summary and its lines, then its JSON.
  const fit = (out) => [track, "--length", "12", "--hit", "8", "--voice", voice, "--video", film, "--video-sound", "keep", "--fps", "30", "--out", out];
  const text = cli(fit(named("fit")));
  assert.equal(text.status, 0, text.stderr);
  clean("a fit's summary", text.stdout);
  clean("a fit's lines", text.stderr);
  reports(named("fit"));
  // Each name reads back from cues.json as it is, and warnings name the
  // video.
  const cues = JSON.parse(fs.readFileSync(path.join(named("fit"), "cues.json"), "utf8"));
  assert.equal(cues.track, path.basename(track));
  assert.equal(cues.video.source, path.basename(film));
  assert.ok(cues.warnings.filter((w) => w.includes(path.basename(film))).length >= 1, cues.warnings.join("\n"));
  assert.ok(text.stdout.includes("  Note    "), text.stdout);
  const json = cli([...fit(named("fit-json")), "--json"]);
  assert.equal(json.status, 0, json.stderr);
  clean("a fit's JSON", json.stdout);
  clean("a fit's stderr with --json", json.stderr);
  assert.equal(JSON.parse(json.stdout).track, path.basename(track));
  reports(named("fit-json"));
  // An analysis.
  const analysis = cli([track, "--analyze", "--out", named("analysis")]);
  assert.equal(analysis.status, 0, analysis.stderr);
  clean("an analysis's summary", analysis.stdout);
  clean("an analysis's lines", analysis.stderr);
  reports(named("analysis"));
  // A failure once the run has begun, and a refusal of the parameters,
  // each also asked for as JSON.
  for (const asked of [false, true]) {
    const failed = cli([track, "--length", "10", "--voice", named("missing.wav"), "--out", named("failed"), ...(asked ? ["--json"] : [])]);
    assert.equal(failed.status, 1, failed.stderr);
    const refused = spawnSync(process.execPath, [CLI, "--params", "-"], { encoding: "utf8", input: JSON.stringify({ track, length: `9${ESCAPE_SET}`, out: named("refused"), json: asked }) });
    assert.equal(refused.status, 2, refused.stderr);
    for (const [label, r] of [["a failure", failed], ["a refusal", refused]]) {
      assert.match(r.stderr, /^musicfit: /, label);
      clean(`${label}'s stderr`, r.stderr);
      clean(`${label}'s stdout`, r.stdout);
      if (asked) assert.equal(JSON.parse(r.stdout).ok, false, label);
      else assert.equal(r.stdout, "", label);
    }
  }
  // A stop while the run reads the video's frame rate, of a run whose
  // folder is named so, asked for JSON.
  const mark = path.join(dir, `escape-stop-${process.hrtime.bigint()}`);
  const child = spawn(process.execPath, [CLI, track, "--length", "300f", "--hit", "200f", "--video", film, "--out", named("stopped"), "--json"], { env: { ...process.env, FFMPEG_PATH: path.join(FIXTURES, "slowprobe", "ffmpeg"), MUSICFIT_TEST_MARK: mark } });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (d) => (stdout += d));
  child.stderr.on("data", (d) => (stderr += d));
  const ended = new Promise((resolve) => child.on("exit", (code, signal) => resolve({ code, signal })));
  for (let i = 0; i < 3000 && !fs.existsSync(mark); i++) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(fs.existsSync(mark), "the video was never read");
  child.kill("SIGTERM");
  const end = await ended;
  assert.equal(end.signal, "SIGTERM", `${end.code} ${stderr}`);
  assert.ok(stderr.startsWith("musicfit: stopped, so "), stderr);
  clean("a stop's stderr", stderr);
  clean("a stop's JSON", stdout);
  assert.equal(JSON.parse(stdout).ok, false);
  // A commit that could put neither its new fitted.wav out nor the earlier
  // one back: the note of the folder it keeps names the out folder.
  const { folder } = await commitHeld(`${ESCAPE_SET}held`, { unlink: false });
  const kept = fs.readdirSync(folder).find((e) => e.startsWith("musicfit-kept-"));
  assert.ok(kept, "no kept folder");
  const note = fs.readFileSync(path.join(folder, kept, "musicfit-kept.txt"), "utf8");
  clean("the kept folder's note", note);
  assert.ok(note.includes(`Move the earlier files back into ${oneLine(folder)}, then remove this folder.`), note);
  // The README says so.
  const readme = fs.readFileSync(path.join(__dirname, "..", "README.md"), "utf8").replace(/\s+/g, " ");
  assert.ok(readme.includes("a character of a name that would act on the terminal or start a line of its own, or that no screen shows, stands as ? there, and the JSON on stdout and cues.json write it as its escape; FIT.md and the note of a kept folder write such a name on one line, the character as ? there too. One that a language or an emoji needs where it stands, as many a word of Persian does, stays in the lines and in FIT.md, and is an escape in the JSON alone."));
});

// The selector of a heart, the joiner of an emoji made of two and that of a
// word of Persian.
const NEEDED = "\u2764\ufe0f \u{1f469}\u200d\u{1f3a4} \u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645";

test("a character of a name that no screen shows, as a selector after a letter, a Hangul filler, a joiner in an English word, a tag or a soft hyphen, stands as ? in every line musicfit prints and in FIT.md, and one that an emoji or a language needs where it stands stays; the JSON on stdout and cues.json write each as its escape, and the name reads back as it is", posix, () => {
  const name = `a\ufe0fb\u{e0101}c\u3164d\u200de\u{e0041}f\u00adg ${NEEDED}`;
  const shown = `a?b?c?d?e?f?g ${NEEDED}`;
  const track = path.join(dir, `${name}.wav`);
  fs.copyFileSync(fixture("house").file, track);
  const folder = path.join(outDir("unseen"), name);
  const run = cli([track, "--analyze", "--out", folder]);
  assert.equal(run.status, 0, run.stderr);
  assert.ok(run.stderr.startsWith(`Reading ${shown}.wav\n`), run.stderr);
  const notes = fs.readFileSync(path.join(folder, "FIT.md"), "utf8");
  assert.ok(notes.includes(`${shown}.wav`), notes.slice(0, 200));
  assert.ok(run.stdout.startsWith(`Read ${shown}.wav: `), run.stdout);
  for (const text of [run.stdout, run.stderr, notes]) assert.ok(!text.replaceAll(shown, "").match(/[\ufe0f\u3164\u200d\u00ad\u{e0041}\u{e0101}]/u), text);
  const refused = cli([track, "--length", "10", "--voice", path.join(dir, `none ${name}.wav`), "--json"]);
  assert.equal(refused.stderr, `musicfit: Cannot read ${path.join(dir, `none ${shown}.wav`)}: no such file\n`);
  const cues = fs.readFileSync(path.join(folder, "cues.json"), "utf8");
  for (const text of [cues, refused.stdout]) assert.doesNotMatch(text, /[^\x20-\x7e\n\u2764\u{1f469}\u{1f3a4}\u0645\u06cc\u062e\u0648\u0627\u0647]/u);
  assert.equal(JSON.parse(cues).track, `${name}.wav`);
  assert.equal(JSON.parse(refused.stdout).error, `Cannot read ${path.join(dir, `none ${name}.wav`)}: no such file`);
});

test("a cues.json musicfit 0.2 wrote, whose names hold a character that 0.3 writes as its escape, or one of 0.3.0 to 0.3.5, which wrote the selector after a heart as it is, is still musicfit's own, so a run in its folder replaces its files", () => {
  const track = path.join(dir, `${C1(0x85)}${C1(0x202e)}${NEEDED}old-track.wav`);
  fs.copyFileSync(fixture("house").file, track);
  const folder = outDir("sealed-by-0.2");
  const first = cli([track, "--length", "12", "--out", folder]);
  assert.equal(first.status, 0, first.stderr);
  // Its cues.json as 0.2 wrote it: those characters as they are, and its
  // SHA-256 of that text. Then as 0.3.5 did, which knew fewer of them.
  const at = path.join(folder, "cues.json");
  const escapes = (text) => text.replace(/[\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
  for (const [length, written, raw] of [["14", (text) => text, C1(0x202e)], ["12", escapes, "\u2764\ufe0f"]]) {
    const c = JSON.parse(fs.readFileSync(at, "utf8"));
    const text = () => written(JSON.stringify(c, null, 2) + "\n");
    delete c.sha256["cues.json"];
    c.sha256["cues.json"] = sha256(text());
    fs.writeFileSync(at, text());
    assert.ok(fs.readFileSync(at, "utf8").includes(raw));
    const again = cli([track, "--length", length, "--out", folder]);
    assert.equal(again.status, 0, again.stderr);
    assert.equal(JSON.parse(fs.readFileSync(at, "utf8")).length, Number(length));
    assert.doesNotMatch(fs.readFileSync(at, "utf8"), RAW_SET);
  }
});
