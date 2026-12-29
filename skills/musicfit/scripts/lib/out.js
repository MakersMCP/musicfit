"use strict";

// The out folder. A run makes its files in a hidden folder and puts them in
// place only once it has ended well. The hidden folder is made when the run
// writes its first file, after the track is read: inside the out folder when
// that is there, else next to it, so it is on the same disk and gets the
// same mode and default ACL. A run that fails, is refused or is stopped
// leaves the out folder as it was and adds nothing to it. A run that ends
// well moves the earlier run's files aside, moves its own in, then removes
// the earlier ones, so at no moment are both gone. The earlier run's files
// are the ones its cues.json lists, while they are as it wrote them; any
// other file under one of musicfit's names is someone else's, and stops a
// run that would write over it before any work.

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { oneLine, toJson, RAW_BEFORE } = require("./report");
const { cut, oneFile } = require("./params");
const { allAsGiven, quoted, stopChildren } = require("./audio");
const { ownLines } = require("./unread");
const { holdWay } = require("./links");
const { homeOf, ofFile } = require("./given");

// The names musicfit writes in its folder.
const OUTPUTS = ["fitted.wav", "mix.wav", "cues.json", "seams.png", "FIT.md"];
const VIDEO = "video.mp4";
const NAMES = [...OUTPUTS, VIDEO];
// A run's hidden folder, .musicfit-part-<pid>-<8 hex digits>.
const PART = /^\.musicfit-part-(\d+)-[0-9a-f]{8}$/;
// A run killed outright cannot remove its hidden folder. A later run that
// ends well in that place removes it once its process is gone and nothing
// in it has changed for this long, so a run on another machine sharing the
// folder keeps its own while it works.
const STALE = 15 * 60 * 1000;
// Held in the out folder while a run puts its files there, so two runs that
// end at the same moment take turns. A commit holds it for a few renames;
// one older than LOCK_STALE was left by a run killed while it held it.
const LOCK = ".musicfit-commit";
const LOCK_STALE = 60 * 1000;
const LOCK_WAIT = 90 * 1000;
// A lock that names no process was left by a run killed in the moment it
// made it, before it wrote its line.
const LOCK_BARE = 5 * 1000;

const lstat = (at) => fs.lstatSync(at, { throwIfNoEntry: false });

// How a run writes a file into its hidden folder: as a new one, never over a
// file that is there, nor through a link.
const NEW = { flag: "wx" };

const WHY = { EACCES: "permission denied", EPERM: "permission denied", EROFS: "the disk is read-only", ENOTDIR: "a file is in the way", ENOSPC: "the disk is full", EDQUOT: "the disk quota is used up", ENAMETOOLONG: "its name is too long" };

// Whether what `s`, an lstat, tells of is this user's own. Windows names no
// user of a file.
const mine = (s) => typeof process.getuid !== "function" || s.uid === process.getuid();

// Whether it was put in the folder `home` by one whose place that is: this
// user, the system's own (root), or the user the folder belongs to, as a
// service that lays out an earlier run's folder for the next one. Another
// user who may write in the folder, as in a shared one, is none of these.
function rightful(s, home) {
  const folder = fs.statSync(home, { throwIfNoEntry: false });
  return mine(s) || s.uid === 0 || (Boolean(folder) && s.uid === folder.uid);
}

// The folder of `dir` as the refusals name it: "it" for the out folder, and
// one on the way as the user named the out folder.
const named = (dir, folder) => (folder === path.resolve(dir) ? "it" : path.isAbsolute(dir) ? folder : path.relative(process.cwd(), folder) || folder);

// The way to the out folder `dir` for a run that reads `files`, held from the
// moment it is made (links.js). Its wrong() is asked before each step that
// makes, moves or removes something in that folder or around it: it says why
// musicfit writes nothing there, over a link or as the folder is no longer the
// one it was, in the words that follow the folder's name in a refusal, or null.
// Until the run has made its hidden folder it is asked with `made` false: a
// folder above the out folder that another run made for its own, and took away
// again as it failed, is then made anew.
const wayTo = (dir, files = []) => holdWay(dir, { kit: "musicfit", files: files.filter(Boolean), homeOf });

// Whether the folder to write to can be made, checked before any work so a
// run does not fail at its end over it (and so a recursive mkdir is never
// tried where it does not return, such as /proc): the nearest folder that
// exists has to be one, and one this user may write in and enter. A link to
// a folder that is not there on the way is refused, and so is a drive or a
// share that is not there, and a folder on the way that may not be entered,
// and the folder where a link leads to it that musicfit does not follow, or
// where it is not the one it was as the run began (`way`, see wayTo()). A name
// too long for its disk is refused before this (pastDisk()).
function writable(dir, way = wayTo(dir)) {
  const wrong = way.wrong({ made: false });
  if (wrong) throw new Error(`Cannot write to ${dir}: ${wrong}`);
  let at = path.resolve(dir);
  while (!fs.existsSync(at)) {
    let s = null;
    try {
      s = fs.lstatSync(at);
    } catch (err) {
      // Not there, or a file on the way, or a link on the way to a name too
      // long for its disk, which are told below. Anything else would fail
      // the run just the same once it has done its work.
      if (!["ENOENT", "ENOTDIR", "ENAMETOOLONG"].includes(err.code)) throw new Error(`Cannot write to ${dir}: ${plainly(err)}`);
    }
    if (s && s.isSymbolicLink()) throw new Error(`Cannot write to ${dir}: ${named(dir, at)} is a link to ${fs.readlinkSync(at)}, which is not there`);
    const up = path.dirname(at);
    if (up === at) throw new Error(`Cannot write to ${dir}: ${at} is not there`);
    at = up;
  }
  try {
    if (!fs.statSync(at).isDirectory()) throw Object.assign(new Error(`${at} is a file`), { code: "ENOTDIR" });
    fs.accessSync(at, fs.constants.W_OK | fs.constants.X_OK);
  } catch (err) {
    throw new Error(`Cannot write to ${dir}: ${WHY[err.code] || err.message}`);
  }
}

const isFile = (at) => {
  const s = lstat(at);
  return Boolean(s) && !s.isDirectory();
};

// A folder itself, not a link to one.
const isFolder = (at) => {
  const s = lstat(at);
  return Boolean(s) && s.isDirectory();
};

// The text of a small file of its own, or null for anything else: a link
// is not followed out of its folder, and a pipe or a device is never opened
// to wait on, which would hold the run where no stop is heard (ofFile() in
// given.js).
function readSmall(at, most = 16 << 20) {
  const s = lstat(at);
  if (!s || !s.isFile() || s.size > most) return null;
  try {
    return ofFile(
      at,
      (fd, { size }) => {
        if (size > most) return null;
        const bytes = Buffer.alloc(size);
        let got = 0;
        for (let n; got < bytes.length && (n = fs.readSync(fd, bytes, got, bytes.length - got, got)); ) got += n;
        return bytes.toString("utf8", 0, got);
      },
      { follow: false },
    );
  } catch {
    return null;
  }
}

// Whether JSON nests its lists and objects more than 64 deep, where musicfit's
// nests them a few deep: JSON.parse takes one nested thousands deep, and
// JSON.stringify of it ends in "Maximum call stack size exceeded".
function nestsDeep(text) {
  let depth = 0;
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (quoted) {
      if (c === 0x5c) i++;
      else if (c === 0x22) quoted = false;
    } else if (c === 0x22) quoted = true;
    else if (c === 0x5b || c === 0x7b) {
      if (++depth > 64) return true;
    } else if (c === 0x5d || c === 0x7d) depth--;
  }
  return false;
}

// The musicfit cues.json at `at`, or null.
function cuesAt(at) {
  try {
    const text = readSmall(at);
    if (nestsDeep(text)) return null;
    const c = JSON.parse(text);
    return c && typeof c === "object" && c.musicfit ? c : null;
  } catch {
    return null;
  }
}

// The musicfit cues.json in `dir`, put there by one whose place it is (see
// rightful()), or null. Another user's says which files in a shared folder a
// run may replace, and they are not that user's to give away.
function cuesIn(dir) {
  const at = path.join(dir, "cues.json");
  const s = lstat(at);
  return s && rightful(s, dir) ? cuesAt(at) : null;
}

// The record cues.json, `c`, keeps of the files beside it, or null for one
// that has none, as musicfit 0.1 wrote it.
const recordOf = (c) => (c && c.sha256 && typeof c.sha256 === "object" ? c.sha256 : null);

// The files a musicfit run wrote in `dir`, as its cues.json lists them:
// cues.json, seams.png and FIT.md always, fitted.wav for a fit, mix.wav
// with a voice and video.mp4 with a video. None when no cues.json there is
// musicfit's.
function listed(dir, c = cuesIn(dir)) {
  if (!c) return [];
  const names = ["cues.json", "seams.png", "FIT.md"];
  if (c.file === "fitted.wav") names.push("fitted.wav");
  if (c.mix === "mix.wav") names.push("mix.wav");
  if (c.video && c.video.file === VIDEO) names.push(VIDEO);
  return names;
}

// The earlier run's files in `dir`: those its cues.json lists that are
// still as that run wrote them. cues.json gives the size in bytes and the
// SHA-256 of each of the others (`sizes`, `sha256`), and its own SHA-256,
// of its text without that one, so a cues.json copied next to someone
// else's files, or a file changed since, cues.json itself included, never
// makes them musicfit's. FIT.md may have had its line ends turned into CR
// LF, as git does on Windows. A cues.json with no SHA-256s, as musicfit 0.1
// wrote it, vouches for nothing, itself included: anyone can write one that
// lists the files of another. A folder or a link under one of those names is
// not the earlier run's, and neither is a file of another user than the one
// cues.json belongs to.
function earlier(dir) {
  const c = cuesIn(dir);
  const sha = recordOf(c);
  const own = lstat(path.join(dir, "cues.json"));
  if (!sha || !own) return [];
  const names = listed(dir, c);
  const sizes = c.sizes && typeof c.sizes === "object" ? c.sizes : {};
  const kept = (name) => {
    const at = path.join(dir, name);
    const s = lstat(at);
    if (!s || !s.isFile() || s.uid !== own.uid) return false;
    if (name === "cues.json") return sealed(c);
    if (typeof sha[name] !== "string") return false;
    if (s.size === sizes[name]) return digest(at) === sha[name];
    // FIT.md, its line ends turned into CR LF.
    if (name !== "FIT.md") return false;
    const text = readSmall(at, 1 << 20);
    return text !== null && text.includes("\r\n") && hash(text.replace(/\r\n/g, "\n")) === sha[name];
  };
  return NAMES.filter((name) => names.includes(name) && kept(name));
}

const hash = (text) => crypto.createHash("sha256").update(text).digest("hex");

// cues.json as musicfit writes it: each character of a name or a warning
// that acts on a terminal or that no screen shows written as its escape (see
// toJson in report.js), as a person may cat the file and an assistant
// reads it, and JSON.stringify writes DEL, the C1 controls and the
// characters that turn text around as they are.
const cuesText = (c, raw) => toJson(c, 2, raw) + "\n";

// Whether a cues.json is as musicfit wrote it: its SHA-256 is of the text
// it had before that entry was added, which reading it and writing it again
// gives back, whatever line ends it has now. musicfit 0.2 wrote the
// characters toJson escapes as they are, and 0.3.0 to 0.3.5 some of them, as
// the selector that stands after a heart (RAW_BEFORE), so a cues.json of theirs
// whose names hold one is its own by that text.
function sealed(c) {
  const own = c.sha256["cues.json"];
  if (typeof own !== "string") return false;
  const copy = JSON.parse(JSON.stringify(c));
  delete copy.sha256["cues.json"];
  return [cuesText(copy), cuesText(copy, RAW_BEFORE), JSON.stringify(copy, null, 2) + "\n"].some((text) => hash(text) === own);
}

// A file's SHA-256, read a block at a time without following a link or
// waiting on a pipe; null when it is not a file. A file is read once: a
// later look finds it by what tells it from one that came in its place.
const digests = new Map();
function digest(at) {
  const id = identity(at);
  // By its full path: a run looks at its out folder as the user named it
  // and as the absolute path, and a long file takes a second to read.
  const key = path.resolve(at);
  const known = digests.get(key);
  if (id !== null && known && known.id === id) return known.hex;
  try {
    const hex = ofFile(
      at,
      (fd) => {
        const sum = crypto.createHash("sha256");
        const block = Buffer.allocUnsafe(1 << 20);
        for (let n; (n = fs.readSync(fd, block, 0, block.length, null)); ) sum.update(block.subarray(0, n));
        return sum.digest("hex");
      },
      { follow: false },
    );
    if (hex !== null) digests.set(key, { id, hex });
    return hex;
  } catch {
    return null;
  }
}

// The same, read without holding the main thread, which has to stay free
// to hear a stop: for the files a run has just written.
async function digestOf(at) {
  const sum = crypto.createHash("sha256");
  const handle = await fs.promises.open(at, "r");
  try {
    const block = Buffer.allocUnsafe(1 << 20);
    for (let n; (n = (await handle.read(block, 0, block.length, null)).bytesRead); ) sum.update(block.subarray(0, n));
  } finally {
    await handle.close();
  }
  return sum.digest("hex");
}

// Writes cues.json, last of the run's files: with the size in bytes and the
// SHA-256 of each file the run wrote beside it, and its own SHA-256, so a
// later run knows them for this run's only while they are as it wrote them
// (see earlier()).
async function record(run, c) {
  c.sizes = {};
  c.sha256 = {};
  for (const name of [c.file, c.mix, c.video && c.video.file, "seams.png", "FIT.md"].filter(Boolean)) {
    c.sizes[name] = fs.statSync(run.file(name)).size;
    c.sha256[name] = await digestOf(run.file(name));
  }
  c.sha256["cues.json"] = hash(cuesText(c));
  fs.writeFileSync(run.file("cues.json"), cuesText(c), NEW);
}

// Whether two paths name one file, however each is reached.
function sameFile(a, b) {
  try {
    const x = fs.statSync(a, { bigint: true });
    const y = fs.statSync(b, { bigint: true });
    // A disk that keeps no file numbers gives 0; the real paths stand in.
    if (!x.ino || !y.ino) return fs.realpathSync.native(a) === fs.realpathSync.native(b);
    return oneFile(x, y);
  } catch {
    return false;
  }
}

const and = (names) => (names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`);

// Waits while another run is moving its files in `target`, in short steps
// that leave a stop free to be heard: until the moves are done, cues.json is
// not there to say whose files the others are. A lock a killed run left is
// undone first, and one that goes stale meanwhile too, so the folder is read
// only when it holds one run's files. A folder or a pipe under the lock's
// name is no lock a run made, and place() says so. What came to the folder's
// place, or to its way, since the run began, a link or another folder, is not
// gone through: what a killed run left there is another folder's (`way`).
// `made` says that this run has made its hidden folder (wayTo()).
async function commitDone(dir, way, made = false) {
  const target = path.resolve(dir);
  const at = path.join(target, LOCK);
  const started = Date.now();
  for (;;) {
    const wrong = way.wrong({ made });
    if (wrong) throw new Error(`Cannot write to ${dir}: ${wrong}`);
    const left = undoKilled(target, way);
    if (left) throw new Error(`Cannot write to ${dir}: ${halfDoneBy(dir, left)}, or give another --out`);
    const s = lstat(at);
    if (!s || !s.isFile() || Date.now() - started > LOCK_WAIT) return;
    await pause(25);
  }
}

// Checked before any work, for the names this run writes and the files it
// reads: the folder can be written, none of those names is a folder there
// or a file that is not the earlier run's as it wrote it, and no input is
// a file this run replaces or removes once it ends well. `way` is the run's
// own, held since it began.
async function claim(dir, writes, inputs = [], way = wayTo(dir, inputs)) {
  writable(dir, way);
  if (!fs.existsSync(path.resolve(dir))) return;
  await commitDone(dir, way);
  for (const name of writes) {
    const s = lstat(path.join(dir, name));
    if (s && s.isDirectory()) throw new Error(`${path.join(dir, name)} is a folder, and this run writes its ${name} there: move it, or give another --out`);
  }
  const ours = earlier(dir);
  const theirs = writes.filter((name) => isFile(path.join(dir, name)) && !ours.includes(name));
  const them = theirs.length === 1 ? "it" : "them";
  // A musicfit cues.json there that vouches for nothing.
  if (theirs.length && cuesAt(path.join(dir, "cues.json"))) {
    const c = cuesIn(dir);
    const why = !c ? "belongs to another user" : !recordOf(c) ? "keeps no record of the files beside it, as musicfit 0.1 wrote it" : null;
    if (why) throw new Error(`The cues.json in ${dir} ${why}, so this run does not take ${and(theirs)} there for an earlier run's, and it would replace ${them}: move ${them}, or give another --out`);
  }
  // A file the cues.json there lists that is not as that run wrote it.
  const list = listed(dir);
  const changed = theirs.some((name) => list.includes(name));
  // A cues.json changed by hand vouches for nothing, and moved alone it
  // leaves the files it lists with no record: they go with it.
  if (theirs.includes("cues.json") && list.includes("cues.json")) {
    const beside = NAMES.filter((name) => name !== "cues.json" && list.includes(name) && isFile(path.join(dir, name)));
    if (beside.length) throw new Error(`${path.join(dir, "cues.json")} was changed since musicfit wrote it, so this run cannot vouch for ${and(beside)} beside it: move them with it, or give another --out`);
  }
  if (theirs.length === 1) throw new Error(`${path.join(dir, theirs[0])} is ${changed ? `not the ${theirs[0]} musicfit wrote there` : "a file no musicfit cues.json there lists"}, and this run would replace it: move it, or give another --out`);
  if (theirs.length) throw new Error(`${dir} holds ${and(theirs)}, which ${changed ? "are not the files musicfit wrote there" : "no musicfit cues.json there lists"}, and this run would replace them: move them, or give another --out`);
  for (const input of inputs.filter(Boolean)) {
    for (const name of earlier(dir)) {
      const at = path.join(dir, name);
      // A link there is replaced, not the file it leads to.
      if (lstat(at).isSymbolicLink() || !sameFile(input, at)) continue;
      throw new Error(`${input} is the ${name} in ${dir}, which this run ${writes.includes(name) ? "replaces" : "removes"} once it ends well: copy it somewhere else first, or give another --out`);
    }
  }
}

// Windows can refuse a rename for a moment while a virus scanner or a sync
// client reads a file that was just written, so it is tried again for up to
// two seconds there. Synchronous, like the swap it is part of.
function rename(from, to) {
  for (let waited = 0; ; waited += 50) {
    try {
      return fs.renameSync(from, to);
    } catch (err) {
      if (process.platform !== "win32" || !["EPERM", "EACCES", "EBUSY"].includes(err.code) || waited >= 2000) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
}

// A folder's number on its disk, null where no folder is at `at`, as where a
// link is.
const folderId = (at) => {
  try {
    const s = fs.lstatSync(at, { bigint: true });
    return s.isDirectory() ? `${s.dev}:${s.ino}` : null;
  } catch {
    return null;
  }
};

// Holds a folder open: a run's hidden folder from when it is made, or a later
// run finds it, until it is gone, and those a run moves files between. Another
// user who may write in the folder one stands in can move it away and put a
// link, or another folder, at its name, where a step by that name would write
// over, move or remove files of the user's own. So right before each step the
// run looks whether the name still is the folder held (sure()), and it moves
// and removes through the folder itself where it can (wayIn()). A folder held
// keeps its number, which Linux draws anew for one of a FAT disk that it reads
// again. No link is held. Windows opens no folder, and one that may not be read
// is not opened: there its number alone tells it. `own` is whether it is this
// user's, and `name` what a refusal calls it.
const HIDDEN = "the run's hidden folder";
function hold(at, name = HIDDEN) {
  const { O_RDONLY, O_DIRECTORY = 0, O_NOFOLLOW = 0 } = fs.constants;
  let fd = null;
  try {
    if (process.platform !== "win32") fd = fs.openSync(at, O_RDONLY | O_DIRECTORY | O_NOFOLLOW);
  } catch (err) {
    if (["ELOOP", "ENOTDIR"].includes(err.code)) throw taken(name);
    if (!["EACCES", "EPERM"].includes(err.code)) throw err;
  }
  const s = fd === null ? null : fs.fstatSync(fd, { bigint: true });
  return { at, name, fd, id: s ? `${s.dev}:${s.ino}` : folderId(at), own: !s || mine({ uid: Number(s.uid) }) };
}
function letGo(held) {
  if (held.fd === null) return;
  try {
    fs.closeSync(held.fd);
  } catch {
    // Closed already.
  }
  held.fd = null;
}

const still = ({ at, id }) => id !== null && folderId(at) === id;
const taken = (name, there = true) => Object.assign(new Error(there ? `something else took the place of ${name}` : `${name} is not there any more`), { code: "TAKEN" });
function sure(held) {
  if (!still(held)) throw taken(held.name, Boolean(lstat(held.at)));
}

// The way into a folder held: by its descriptor on Linux, where no name stands
// between a look and the step after it, else by its name, as where /proc is
// not mounted.
function wayIn({ at, fd, id }) {
  const way = `/proc/self/fd/${fd}`;
  return process.platform === "linux" && fd !== null && folderId(`${way}/.`) === id ? way : at;
}
// The look before a step that puts a file back: through the folder itself it is
// made in that very one, whatever has its name by then, so only where the name
// is the way in.
function sureOfName(held) {
  if (wayIn(held) === held.at) sure(held);
}

// Shuts a hidden folder held to others' writing where it is open to it all the
// same: it is made shut to them (open()), but an ACL a network disk hands down
// can open it, and a folder of this user's that a team may write in, moved to
// its name before it was held, is no less open. What the run writes and reads
// back there has names that can be told beforehand. Others may still look into
// it, as another user's run does into one a killed run left (halfDone()).
// Windows has no such modes.
function shut(held) {
  if (held.fd === null) return;
  const { mode } = fs.fstatSync(held.fd);
  if (mode & 0o022) setMode(held.fd, mode & 0o7755);
}
// Gives a folder held a mode, or the same without its setgid bit where that
// one is refused: a systemd service with RestrictSUIDSGID=yes may give no mode
// that has the bit, and the folder kept the mode it had, one to shut open to
// others' writing and one kept for people shut to them (kit lessons 3.37).
function setMode(fd, mode) {
  for (const each of [mode, mode & 0o777]) {
    try {
      return fs.fchmodSync(fd, each);
    } catch {
      // Its disk keeps no modes, or lets nobody change one.
    }
  }
}
// Opens one that stays, for people to take files out of, and .old in it (`old`)
// to those a folder made in it now is open to, as the umask or the out folder's
// default ACL has it.
function reopen(hidden, old) {
  const open = path.join(wayIn(hidden), ".open");
  try {
    fs.mkdirSync(open);
    const { mode } = fs.lstatSync(open);
    fs.rmdirSync(open);
    for (const { fd } of [old, hidden]) if (fd !== null) setMode(fd, mode & 0o7777);
  } catch {
    // They stay shut to others.
  }
}

// Whether a folder held that has another user's number is of this process's
// making all the same: an NFS or an SMB disk gives whatever is made on it to one
// number, so a file made there now has that one too. The file has the name of
// the folder made after it, by which a later run knows a hidden one
// (madeByRun()).
function sameHand(held, way) {
  const file = path.join(way, ".tmp");
  sureOfName(held);
  const made = fs.openSync(file, "wx", 0o600);
  try {
    return fs.fstatSync(made).uid === (held.fd === null ? fs.lstatSync(held.at) : fs.fstatSync(held.fd)).uid;
  } finally {
    fs.closeSync(made);
    sureOfName(held);
    fs.unlinkSync(file);
  }
}

// Makes a hidden folder held ready for the run that just made it, and returns
// whether it is that one: with nothing in it, and of this process's making. One
// that is not keeps the access it has. In its .tmp are the files the run reads
// back, which nobody else may even look for there: what came to one's name
// would be laid under the user's video.
function readied(hidden) {
  const way = wayIn(hidden);
  const bare = () => !fs.readdirSync(way).length;
  if (!bare() || !(hidden.own || sameHand(hidden, way))) return false;
  shut(hidden);
  if (!bare()) return false;
  sureOfName(hidden);
  fs.mkdirSync(path.join(way, ".tmp"), { mode: 0o700 });
  return true;
}

// Removes what a folder held holds, but for the entry `keep`. A folder in it
// is held and emptied the same way: rmSync() of a whole tree follows a link
// that comes to a folder's name between its look at it and its reading of it.
// .tmp goes last, as a later run knows a hidden folder by it (madeByRun()).
function empty(held, keep = null) {
  const way = wayIn(held);
  const names = fs.readdirSync(way).filter((name) => name !== keep);
  for (const name of names.sort((a, b) => (a === ".tmp") - (b === ".tmp"))) {
    const at = path.join(way, name);
    const inner = isFolder(at) ? hold(at) : null;
    try {
      if (way === held.at) sure(held);
      if (inner) empty(inner);
      else fs.rmSync(at, { force: true });
    } finally {
      if (inner) letGo(inner);
    }
    if (inner) fs.rmdirSync(at);
  }
}

// Removes a hidden folder held with all it holds. Returns whether it is gone:
// a file held open (on Windows), or a folder that may not be changed, keeps
// it, and the run says so, and what else has its name by now stays. After an
// error that may pass it is removed again, up to five times over 1.5 s: as
// when another run removes the same one, or on a disk mounted through FUSE, as
// Linux mounts an NTFS one, which gives ENOTEMPTY while a program still holds
// a file that was removed from the folder.
const AGAIN = new Set(["EBUSY", "EMFILE", "ENFILE", "ENOENT", "ENOTEMPTY", "EPERM"]);
function remove(held) {
  for (let tries = 1; ; tries++) {
    let final = false;
    try {
      empty(held);
      sure(held);
      fs.rmdirSync(held.at);
    } catch (err) {
      final = Boolean(err.code) && !AGAIN.has(err.code);
    }
    try {
      if (!lstat(held.at)) return true;
    } catch {
      return false;
    }
    if (final || tries > 5) return false;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100 * tries);
  }
}

// Takes a run's own hidden folder away. One that stays is `left`, and `taken`
// where something else has its name (asWas()), and one that went before the run
// did, as a clean-up of the disk takes it, is `lost` (explain()). One the run
// made and never got to hold is empty.
function clearAway(state) {
  const { work, hidden } = state;
  if (!work) return;
  let gone = false;
  state.lost = Boolean(hidden) && folderId(work) === null;
  if (state.room) letGo(state.room);
  if (hidden) gone = remove(hidden);
  else {
    try {
      fs.rmdirSync(work);
      gone = true;
    } catch {
      // Something else, which is told.
    }
  }
  if (!gone) Object.assign(state, { left: work, taken: !hidden || !still(hidden) });
  if (hidden) letGo(hidden);
}

// A path in the out folder or next to it, written from the out folder as
// the user named it.
function shown(state, at) {
  return path.join(path.dirname(at) === state.target ? state.dir : path.dirname(state.dir), path.basename(at));
}

// What a run that did not end well says of its out folder once it has
// taken its own files away: as it was, or as it was but for its hidden
// folder, when that could not be removed, or for what has its name now.
function asWas(state) {
  if (!state.left) return `${state.dir} is as it was`;
  const at = shown(state, state.left);
  if (state.taken) return `${state.dir} is as it was but for ${at}, which is no longer the hidden folder this run made: the run moved and removed nothing there`;
  return `${state.dir} is as it was but for the hidden folder ${at}, which could not be removed; ${sweeps(state)}`;
}

const sweeps = (state) => `a later run that ends well in ${state.dir} removes it once it is ${STALE / 60000} minutes old`;

// An error whose message is the one to give the user as it is.
const told = (err) => Object.assign(err, { told: true });

// A folder the run has made at `at`, with its number on its disk, null where
// there is none.
const madeAt = (at) => ({ at, id: folderId(at) });

// The empty folders the run made, deepest first; one that holds anything
// stays, and so do the folders above it. So does one that is not the folder
// the run made, as where a link came to its way since. One that is not there,
// as a mkdir that failed partway did not get to it, is passed over.
function unmake(folders) {
  for (const { at, id } of folders) {
    const now = folderId(at);
    if (now === null) continue;
    if (now !== id) break;
    try {
      fs.rmdirSync(at);
    } catch {
      break;
    }
  }
}

// The runs that have begun and not ended, for a stop to undo, and the out
// folders of runs that began and did not end well, for a stop to name.
const live = new Set();
const unfinished = new Set();
let hooked = false;

// begin(dir, inputs): a run that writes in `dir`, with the files it reads,
// and the way to that folder held from now on (wayTo()). file(name) is where it
// writes an output, scratch(name) where it keeps what is not one; the hidden
// folder both are in is made by the first of them. removes(writes) names the
// earlier run's files in `dir` that a run writing `writes` does not make
// again, for its reports to say, and those are the ones it removes: commit()
// puts the outputs in place and removes them, abort() leaves no trace. A run
// killed in that folder's commit since this run's claim() is undone first,
// and one in the middle of its commit waited for, so removes() never reads a
// folder left half moved.
function begin(dir, inputs = []) {
  const state = {
    dir,
    way: wayTo(dir, inputs),
    target: path.resolve(dir),
    work: null,
    hidden: null,
    room: null,
    made: [],
    ended: false,
    removing: null,
    file: (name) => path.join(open(state), name),
    scratch: (name) => path.join(room(state), name),
    removes: async (writes) => {
      await commitDone(state.dir, state.way, Boolean(state.work));
      return (state.removing = earlier(state.target).filter((name) => !writes.includes(name)));
    },
    commit: () => commit(state),
    abort: () => abort(state),
    explain: (err) => explain(state, err),
  };
  live.add(state);
  unfinished.add(state);
  if (!hooked) {
    hooked = true;
    // However the process ends, no hidden folder of a run that has not
    // ended is left behind, and no ffmpeg of it runs on.
    process.on("exit", stopAll);
  }
  return state;
}

// The hidden folder, made the first time the run writes: inside the out
// folder when that is there, else next to it, with the folders above it
// that are not there yet. Made with mode 0755, it gets the access the out
// folder gives under a default ACL but the right to write, which nobody else
// has there for a moment, and keeps a team's group (setgid), which a change of
// mode after it could take off or be refused. It is held from then on, and its name
// looked at each time the run asks for a file in it (hold()). One that is not
// empty as it is held, or is another user's, is not the one just made
// (readied()).
function open(state) {
  if (state.work) {
    sure(state.hidden);
    return state.work;
  }
  const wrong = state.way.wrong({ made: false });
  if (wrong) throw told(new Error(`Cannot write to ${state.dir}: ${wrong}`));
  const home = fs.existsSync(state.target) ? state.target : path.dirname(state.target);
  const missing = [];
  for (let at = home; !fs.existsSync(at) && path.dirname(at) !== at; at = path.dirname(at)) missing.push(at);
  const work = path.join(home, `.musicfit-part-${process.pid}-${crypto.randomBytes(4).toString("hex")}`);
  try {
    try {
      fs.mkdirSync(home, { recursive: true });
    } finally {
      state.made = missing.map(madeAt);
    }
    fs.mkdirSync(work, { mode: 0o755 });
    state.work = work;
    const hidden = hold(work);
    let made = false;
    try {
      made = readied(hidden);
    } finally {
      if (!made) letGo(hidden);
    }
    if (!made) throw taken(HIDDEN);
    state.hidden = hidden;
    sure(hidden);
    state.room = hold(path.join(wayIn(hidden), ".tmp"), `.tmp in ${HIDDEN}`);
  } catch (err) {
    clearAway(state);
    state.work = null;
    unmake(state.made);
    state.made = [];
    const why = ["ENOSPC", "EDQUOT"].includes(err.code) ? full(state, err.code) : `Cannot write to ${state.dir}: ${plainly(err)}`;
    throw told(new Error(`${why}${state.left ? `. ${asWas(state)}` : ""}`));
  }
  sure(state.hidden);
  return work;
}

// The folder in the hidden one for what the run reads back, by the way in that
// a program started in it takes too: every call of ffmpeg on a file of it runs
// there and is given the file's name alone.
function room(state) {
  open(state);
  sureOfName(state.room);
  return wayIn(state.room);
}

// Lets go of the folders of a run held.
function letAllGo(state) {
  if (state.room) letGo(state.room);
  if (state.hidden) letGo(state.hidden);
}

function ended(state, well) {
  state.ended = true;
  live.delete(state);
  if (well) unfinished.delete(state);
}

// What a failed move says: the file it was, or the folder; a full disk in
// plain words; and Node's words without the paths it adds, which name the
// hidden folder.
function moveError(state, err) {
  const name = err.file ? path.join(state.dir, err.file) : state.dir;
  const held = ["EBUSY", "EPERM", "EACCES"].includes(err.code);
  if (held) return { held, why: `${name} is held open by another program, or may not be changed (${err.code})` };
  if (WHY[err.code]) return { held, why: WHY[err.code] };
  return { held, why: err.file ? `${name}: ${plainly(err)}` : plainly(err) };
}

// An error in plain words: a full disk and the like as WHY says them, and
// Node's own words without the paths it adds.
function plainly(err) {
  if (WHY[err.code]) return WHY[err.code];
  return err.syscall ? err.message.replace(new RegExp(`, ${err.syscall} '[\\s\\S]*$`), "") : err.message;
}

// The lock: a file made only if it is not there, naming the machine and the
// process that holds it. Returns what unlock() knows it by, or null where
// another run holds one. When its line cannot be written, as when the disk
// fills in between, it goes again, so the folder is as it was.
const holder = () => `${os.hostname()} ${process.pid}\n`;
function lock(at, way) {
  let fd;
  try {
    fd = fs.openSync(at, "wx");
  } catch (err) {
    if (err.code === "EEXIST") return null;
    throw err;
  }
  const made = { at, look: null };
  let open = true;
  try {
    made.look = fs.fstatSync(fd, { bigint: true });
    fs.writeSync(fd, holder());
    open = false;
    fs.closeSync(fd);
    return made;
  } catch (err) {
    if (open) {
      try {
        fs.closeSync(fd);
      } catch {
        // Closed already.
      }
    }
    unlock(made, way);
    throw err;
  }
}

// Takes away the lock this run made, told by its line, which names this
// process, and by its number on its disk, whatever folder has the out folder's
// name by then: made where another one had come there a moment before, it is no
// less the run's own, and was left in a folder of the user's. What else has the
// lock's name stays: another run's lock has a line of its own, also where it got
// the number of this one. A disk can give a file another number at a later look,
// as a FAT one does, so in the folder the run began with (`way`, see wayTo())
// the line alone tells it.
function unlock({ at, look }, way) {
  try {
    const text = readSmall(at, 4096);
    if (text === null || !holder().startsWith(text)) return;
    const now = fs.lstatSync(at, { bigint: true, throwIfNoEntry: false });
    const same = Boolean(look && now && look.ino) && oneFile(now, look);
    if (same || !way.wrong()) fs.unlinkSync(at);
  } catch {
    // Gone already.
  }
}

// Whether a lock is one a killed run left: its process is gone from this
// machine, it names none and was made a while ago, or it has been held far
// longer than any commit takes.
function staleLock(at) {
  const s = lstat(at);
  const text = readSmall(at, 4096);
  if (!s || text === null) return null;
  const [host, pid] = text.trim().split(" ");
  const named = Boolean(host) && Number(pid) > 0;
  const gone = named && host === os.hostname() && !running(Number(pid));
  const age = Date.now() - s.mtimeMs;
  return gone || age > LOCK_STALE || (!named && age > LOCK_BARE) ? text : null;
}

// Undoes what a run killed while it put its files in `target` left there.
// Returns the hidden folder of one it leaves (see takeOver()), else null.
function undoKilled(target, way) {
  const stale = staleLock(path.join(target, LOCK));
  return stale === null ? null : takeOver(target, stale, way);
}

// A lock a killed run left is taken away, only while it is still the one
// found stale. A run killed in the moment it moved its files in (kill -9,
// or the system when memory runs out) left some of its new files in the out
// folder, and the earlier cues.json, with some earlier files, in its hidden
// folder's .old; its own cues.json, which goes in last, is still in that
// hidden folder. Under the lock, taken over, the out folder is put back as
// it was before that run: its new files go back to its hidden folder, which
// then goes, and the earlier files come back, cues.json last. A hidden folder
// of another user is left with its lock, and returned: one made up by
// another who may write there would put files of theirs in place, and take
// this user's away. Else null is returned.
function takeOver(target, stale, way) {
  const at = path.join(target, LOCK);
  if (staleLock(at) !== stale) return null;
  const work = halfDone(target, Number(stale.trim().split(" ")[1]));
  if (work && !mine(fs.lstatSync(work))) return work;
  fs.rmSync(at, { force: true });
  if (!work) return null;
  let held = null;
  try {
    held = lock(at, way);
  } catch {
    return null;
  }
  if (!held) return null;
  try {
    putBack(target, work);
  } finally {
    unlock(held, way);
  }
  return null;
}

// What a run says of an out folder, `dir` as the user gave it, that holds
// the half done commit of another user's run, with that run's hidden folder
// `work`, in it or next to it.
const halfDoneBy = (dir, work) =>
  `a musicfit run of another user was killed there while it put its files in place, which that user's next run there puts right. Where nothing of that run is to be kept, remove ${path.join(dir, LOCK)} and, where your account may, ${path.join(path.dirname(work) === path.resolve(dir) ? dir : path.dirname(dir), path.basename(work))}`;

// The hidden folder of the run `pid`, in the out folder or next to it, that
// still holds its cues.json: one killed before it had put all its files in.
// A link under such a name is no run's folder, and is never followed.
function halfDone(target, pid) {
  if (!(pid > 0)) return null;
  for (const home of [target, path.dirname(target)]) {
    let entries = [];
    try {
      entries = fs.readdirSync(home, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const m = PART.exec(entry.name);
      if (m && entry.isDirectory() && Number(m[1]) === pid && cuesAt(path.join(home, entry.name, "cues.json"))) return path.join(home, entry.name);
    }
  }
  return null;
}

// The moves that undo a commit cut short, between the folders held, whatever
// has their names by then, and by those only while they are theirs. A file in
// the out folder goes back only when it is that run's, as its cues.json records
// it, and an earlier file only to a place that is free; whatever cannot move
// stays where it is. Nothing moves where the hidden folder held is not one a
// run of this user made.
function putBack(target, work) {
  const held = [];
  const into = (at) => {
    held.push(hold(at));
    return wayIn(held[held.length - 1]);
  };
  const move = (from, to) => {
    held.forEach(sureOfName);
    rename(from, to);
  };
  try {
    const home = into(target);
    const hidden = into(work);
    const fresh = cuesAt(path.join(hidden, "cues.json"));
    if (!fresh || !held[1].own || !madeByRun(hidden)) return;
    const sha = fresh.sha256 && typeof fresh.sha256 === "object" ? fresh.sha256 : {};
    for (const name of NAMES.filter((n) => n !== "cues.json")) {
      const there = path.join(home, name);
      const s = lstat(there);
      if (s && s.isFile() && !lstat(path.join(hidden, name)) && typeof sha[name] === "string" && digest(there) === sha[name]) move(there, path.join(hidden, name));
    }
    const old = isFolder(path.join(hidden, ".old")) ? into(path.join(hidden, ".old")) : null;
    const names = old ? fs.readdirSync(old) : [];
    let all = true;
    for (const name of [...names.filter((n) => n !== "cues.json"), ...names.filter((n) => n === "cues.json")]) {
      if (NAMES.includes(name) && !lstat(path.join(home, name))) move(path.join(old, name), path.join(home, name));
      else all = false;
    }
    if (all) remove(held[1]);
  } catch {
    // Left as far as it got; the run then refuses what is not musicfit's.
  } finally {
    held.forEach(letGo);
  }
}

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Puts the run's files in place. A commit that fails says so once the run's
// own files are gone again, so its message can say what is left.
async function commit(state) {
  try {
    await place(state);
  } catch (err) {
    throw settled(state, err);
  }
  // The earlier files, and the hidden folder with them. The run has ended
  // well by now, and nothing from here on may say otherwise. What killed runs
  // left goes only from the folders this run began with.
  clearAway(state);
  for (const folder of [state.target, path.dirname(state.target)]) if (!state.way.wrong()) sweep(folder);
}

// Why a commit could not put the files in place, as `reason` to go after
// "Could not put the new files in <dir>: ", and what to do about it.
const failed = (reason, advice = null) => Object.assign(new Error(reason), { reason, advice });

// Stops a commit where a link or another folder came to the out folder's place,
// or to its way, while the run worked (wayTo()).
function sureOfWay({ way }) {
  const wrong = way.wrong();
  if (wrong) throw failed(wrong);
}

// The message of a commit that failed. One that left files where they do
// not belong has said so itself; any other has put every earlier file
// back, and the run's own files go now. A step that failed as a folder's name
// leads elsewhere is told as that.
function settled(state, err) {
  if (err.told) return err;
  abort(state);
  if (err.stopped) return told(new Error(`stopped, so ${asWas(state)}`));
  // A file the run was given that is no longer the one it read.
  if (err.unstarted) return told(explain(state, err));
  const reason = err.reason || state.way.wrong() || plainly(err);
  return told(new Error(`Could not put the new files in ${state.dir}: ${reason}. ${asWas(state)}${err.advice ? `; ${err.advice}` : ""}.`));
}

// Two runs that share an out folder take turns: each holds the lock while
// it moves its files, and waits while another holds it. The moves
// themselves are synchronous, so no signal handler runs in the middle of
// them.
async function place(state) {
  const { target } = state;
  open(state);
  const at = path.join(target, LOCK);
  const started = Date.now();
  for (;;) {
    if (state.ended) throw Object.assign(new Error("stopped"), { stopped: true });
    sureOfWay(state);
    // The out folder, made now when the run is the first to write there.
    if (!fs.existsSync(target)) {
      try {
        fs.mkdirSync(target);
        state.made.unshift(madeAt(target));
      } catch (err) {
        if (err.code !== "EEXIST") throw failed(plainly(err));
      }
    }
    // What came there in place of the folder made.
    sureOfWay(state);
    let held = null;
    try {
      held = lock(at, state.way);
    } catch (err) {
      if (err.code !== "ENOENT") throw failed(plainly(err));
      // The folder went again in the meantime: it is made again.
    }
    if (held) {
      try {
        // Asked last, as what the run's files say is of the files it read.
        allAsGiven();
        swap(state);
      } finally {
        unlock(held, state.way);
      }
      return;
    }
    const stale = staleLock(at);
    if (stale !== null) {
      const left = takeOver(target, stale, state.way);
      if (left) throw failed(halfDoneBy(state.dir, left));
      continue;
    }
    // A folder or a pipe under the lock's name is no lock a run made, and
    // waiting does not make it one.
    const s = lstat(at);
    if (s && !s.isFile()) throw failed(`${path.join(state.dir, LOCK)} is not a file musicfit made, so this run cannot take its turn there: move it`);
    if (Date.now() - started > LOCK_WAIT) throw failed(`another musicfit run has been putting its files there for ${LOCK_WAIT / 1000} s`);
    await pause(25);
  }
}

// What tells a file from one that came in its place: a new file can get
// the number of one just removed, but not its times too.
function identity(at) {
  const s = fs.lstatSync(at, { bigint: true, throwIfNoEntry: false });
  return s ? `${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}` : null;
}

// The moves, with the lock held. cues.json is moved aside first and in
// last, so a commit cut short never leaves a cues.json that speaks for
// files it does not describe. A move that fails puts back what was moved,
// each file only while it is still the one this run moved: a new file goes
// back to the hidden folder, or is removed when it cannot go, and an
// earlier file goes back to its place when that is free. An earlier file
// that cannot go back waits in a folder no later run removes, and the
// message says where each file is. Of the earlier files only those this run
// writes again, or said it removes, are moved: a file another run has added
// since the reports were written is no file of this run's to remove. The files
// go between the folders held, and none moves once one of those has lost its
// name to something else.
function swap(state) {
  const { hidden } = state;
  const work = wayIn(hidden);
  sure(hidden);
  // Shut to others' writing as the hidden folder is (open()): in an out folder
  // where each may only change files of their own (its sticky bit), what is in
  // here is no less this user's.
  fs.mkdirSync(path.join(work, ".old"), { mode: 0o755 });
  // Held before the earlier files are looked for, and in the order they are
  // looked at before a move: .old last, whose own path goes by the hidden
  // folder's name.
  const held = [hold(state.target, state.dir), hidden, hold(path.join(work, ".old"), `.old in ${HIDDEN}`)];
  const target = wayIn(held[0]);
  const old = wayIn(held[2]);
  const fresh = NAMES.filter((name) => fs.existsSync(path.join(work, name)));
  const before = earlier(state.target).filter((name) => fresh.includes(name) || !state.removing || state.removing.includes(name));
  const moved = [];
  const move = (from, to, name, fresh) => {
    held.forEach(sure);
    try {
      rename(from, to);
    } catch (err) {
      throw Object.assign(err, { file: name });
    }
    moved.push({ from, to, name, fresh, id: identity(to) });
  };
  const aside = (name) => {
    if (before.includes(name)) move(path.join(target, name), path.join(old, name), name, false);
  };
  const into = (name) => {
    if (!fresh.includes(name)) return;
    if (lstat(path.join(target, name))) throw Object.assign(new Error("a file came there while the run worked"), { file: name });
    move(path.join(work, name), path.join(target, name), name, true);
  };
  try {
    // The files to move were looked for in these very folders, and the out
    // folder held is the one the run began with.
    sureOfWay(state);
    held.forEach(sure);
    aside("cues.json");
    for (const name of NAMES.filter((n) => n !== "cues.json")) {
      aside(name);
      into(name);
    }
    into("cues.json");
  } catch (err) {
    // The earlier files that stay in the hidden folder, and the new ones
    // that stay in the out folder.
    const earlierStuck = [];
    const newStuck = [];
    for (const m of moved.reverse()) {
      // A file that is no longer the one this run moved is not its own. An
      // earlier one is kept with the hidden folder.
      if (m.id === null || identity(m.to) !== m.id) {
        if (!m.fresh) earlierStuck.push(m.name);
        continue;
      }
      try {
        if (lstat(m.from)) throw new Error("its place is taken");
        held.forEach(sureOfName);
        rename(m.to, m.from);
      } catch {
        if (!m.fresh) earlierStuck.push(m.name);
        else {
          try {
            sureOfName(held[0]);
            fs.unlinkSync(m.to);
          } catch {
            newStuck.push(m.name);
          }
        }
      }
    }
    const { held: busy, why } = moveError(state, err);
    if (earlierStuck.length || newStuck.length) {
      ended(state, false);
      const it = (names) => (names.length === 1 ? "it is" : "they are");
      let rest = "";
      // Only a folder that keeps earlier files stays: with none, the hidden
      // folder goes, and the new files moved back into it.
      if (earlierStuck.length) {
        rest += ` The earlier ${and(earlierStuck)} could not be put back: ${it(earlierStuck)} in ${keep(state, held[2], earlierStuck, newStuck)}.`;
        letAllGo(state);
      } else clearAway(state);
      unmake(state.made);
      if (newStuck.length) rest += ` The new ${and(newStuck)} could not be taken out again, so in ${still(held[0]) ? "" : "the folder that was at "}${state.dir} ${it(newStuck)} this run's.`;
      if (state.left && !state.taken) rest += ` The hidden folder ${shown(state, state.left)} could not be removed; ${sweeps(state)}.`;
      throw told(new Error(`Could not put the new files in ${state.dir}: ${why}.${rest}`));
    }
    throw failed(why, busy ? "close the file and run again" : null);
  } finally {
    for (const one of held) if (one !== hidden) letGo(one);
  }
  ended(state, true);
}

// The hidden folder of a commit that could not put every earlier file
// back, under a name that is not hidden, with a note of what is in it and
// where each file belongs. The note also tells sweep() to leave the folder
// alone when it could not be renamed. Returns where the files are, in words
// where something else has that folder's name, or that of .old in it (`old`).
const KEPT = "musicfit-kept.txt";

// No file's path is longer, in bytes: Linux's bound of 4096 counts the NUL
// at its end.
const PATH_MOST = 4095;
// The longest name of a file or a folder. NTFS counts it in characters of
// UTF-16, on Linux too, and ext4 in bytes, of which a name has as many as
// characters at the least. So a name given is held to it in characters, and
// asked of its own disk after that (pastDisk()), and a name musicfit makes is
// held to it in bytes, which both take.
const NAME_MOST = 255;
// The most a run makes below its out folder's own path, in bytes: its hidden
// folder, of a pid of up to 7 digits, Linux's most, with the longest path it
// holds (a round of a video's sound in .tmp, as fit.js names it, the
// note of a kept folder, an earlier file in .old), the kept folder with its
// note, and the lock. An out folder is held to PATH_MOST less this, so that
// no path of the run's passes it. Windows has longer pids, and no such bound.
const PID = "9".repeat(7);
const ROOM = Math.max(
  ...[`.musicfit-part-${PID}-00000000/.tmp/sound.m4a.0.m4a`, `.musicfit-part-${PID}-00000000/${KEPT}`, `.musicfit-part-${PID}-00000000/.old/${NAMES.reduce((a, b) => (a.length >= b.length ? a : b))}`, `musicfit-kept-${PID}-00000000/${KEPT}`, LOCK].map(
    (inside) => Buffer.byteLength(`/${inside}`),
  ),
);
const OUT_MOST = PATH_MOST - ROOM;

// Why nothing can be at `target`, a whole path, on the disk it is on or
// would be made on, in the words that follow its name in a refusal, or null.
// The disk is asked, by lstat, which answers ENAMETOOLONG where an open or a
// mkdir would and makes nothing. The system answers the same where a whole
// path is longer than it takes, 1023 bytes on macOS, so a path as long, but
// of names of one letter, is asked first, `room` bytes longer for what a run
// makes in an out folder. A path through a link that leads nowhere is asked
// for beside that link, as the system follows the link to a name of its own,
// which can be too long as well. lstat stops at the first folder that is not
// there, so a name after it is asked for right under the last that is: each
// one of an out folder's, as a run makes them all on that folder's disk, and
// the first alone of a file to read, as a folder that is not there can be a
// disk's that is not mounted, which may take a name that this one does not.
// Such a file is one that is not there.
function pastDisk(target, room = 0) {
  const asked = (at) => {
    try {
      fs.lstatSync(at);
      return "there";
    } catch (err) {
      return err.code;
    }
  };
  let at = target;
  while (asked(at) !== "there" && path.dirname(at) !== at) at = path.dirname(at);
  // A link that leads nowhere, or a drive that is not there.
  const nowhere = !fs.existsSync(at);
  const from = nowhere ? path.dirname(at) : at;
  const size = Buffer.byteLength(target);
  const rest = size + room - Buffer.byteLength(from);
  if (asked(`${from}${`${path.sep}a`.repeat(rest >> 1)}${"a".repeat(rest % 2)}`) === "ENAMETOOLONG") return `its whole path is ${size} bytes${room ? `, ${size + room} with what musicfit makes in it` : ""}, longer than the system takes`;
  // Whatever looks at the path next says where it leads.
  if (nowhere) return null;
  const names = target.slice(at.length).split(path.sep).filter(Boolean);
  // Of a name with a sign Windows takes in none, lstat says only that nothing is
  // there, and mkdir would refuse it once the run's work is done.
  const odd = room && process.platform === "win32" ? /[<>:"|?*\x00-\x1f]/.exec(names.join("")) : null;
  if (odd) return `it holds a name with ${odd[0] < " " ? "a control character" : `a ${odd[0]}`} in it, which Windows takes in no name`;
  const name = (room ? names : names.slice(0, 1)).find((each) => asked(`${at}${path.sep}${each}`) === "ENAMETOOLONG");
  return name === undefined ? null : `it holds a name of ${Buffer.byteLength(name)} bytes, ${cut(name)}, longer than its disk takes`;
}

function keep(state, old, earlierStuck, newStuck) {
  const { work, hidden } = state;
  const way = wayIn(hidden);
  const away = `.old in the hidden folder this run made, which is no longer at ${shown(state, work)}`;
  // Only the earlier files are kept: the new ones moved back go.
  try {
    empty(hidden, ".old");
  } catch {
    // Kept along with them.
  }
  if (way === work && !still(hidden)) return away;
  if (!still(old)) return `the folder .old this run made in ${shown(state, work)}, which is no longer there`;
  const note = path.join(way, KEPT);
  // The folder on one line, each character of its name that would act on a
  // terminal as ?, as a person may cat the note (see oneLine in report.js).
  const dir = oneLine(state.dir);
  const lines = [
    `A musicfit run could not put its new files in ${dir}, nor every earlier file back. These earlier files are in .old here:`,
    ...earlierStuck.map((name) => `  .old/${name}, which belongs in ${dir} as ${name}`),
    ...(newStuck.length ? [`In ${dir}, ${and(newStuck)} ${newStuck.length === 1 ? "is" : "are"} that run's new ${newStuck.length === 1 ? "file" : "files"}: remove ${newStuck.length === 1 ? "it" : "them"} first.`] : []),
    `Move the earlier files back into ${dir}, then remove this folder. musicfit leaves it alone.`,
  ];
  try {
    fs.writeFileSync(note, lines.join("\n") + "\n", NEW);
  } catch {
    // A full disk: the note is there even when its words are not.
    try {
      fs.closeSync(fs.openSync(note, "a"));
    } catch {
      // Nothing more can be done here.
    }
  }
  if (!still(hidden)) return away;
  reopen(hidden, old);
  const to = path.join(path.dirname(work), path.basename(work).replace(/^\.musicfit-part-/, "musicfit-kept-"));
  try {
    rename(work, to);
    if (still({ at: to, id: hidden.id })) return path.join(to, ".old");
    // What took its name since the look gets it back.
    rename(to, work);
  } catch {
    // It keeps the name it has.
  }
  return still(hidden) ? path.join(work, ".old") : away;
}

// A full disk, in plain words. Where an earlier run's files are, they took
// room too: they stay until the new ones are in place.
function full(state, code) {
  const room = earlier(state.target).length ? ". The earlier files there stay until the new ones are in place, so the run needs room for both: free some space, or give another --out" : "";
  return `Cannot write to ${state.dir}: ${WHY[code]}${room}`;
}

// What a failure while the run made its files says, once abort() has taken
// them away: a full disk in plain words, a file by the name it would have
// in the out folder, not in the hidden folder, which goes with the run, and
// that hidden folder when it could not be removed. A message commit() wrote
// is given as it is. What was there before the run wrote its own file, behind
// the name of its hidden folder or in it, is told so, as no file of the out
// folder's is meant. Where that name is gone with a folder on the way to it, as
// where the user gives the project another name while the run works, the run
// says that.
function explain(state, err) {
  if (err.told) return err;
  // All that ffmpeg writes goes to the hidden folder, whose path is taken out of
  // its lines: a line break in the out folder's name would end one early.
  const own = ownLines(err.said || "", state.work || "");
  const code = ["ENOSPC", "EDQUOT"].includes(err.code) ? err.code : fullDisk(own);
  const found = / already exists\. Exiting\.$/m.test(own);
  const inside = Boolean(state.work) && (found || [err.path, err.said].some((text) => String(text).includes(state.work + path.sep)));
  const there = err.code === "EEXIST" || found;
  let said = err;
  if (code) said = new Error(full(state, code));
  else if (err.code === "TAKEN") said = new Error(`Cannot write to ${state.dir}: ${state.way.wrong() || err.message}`);
  else if (state.lost && !state.left) said = new Error(`Cannot write to ${state.dir}: ${state.way.wrong() || taken(HIDDEN, false).message}`);
  else if (inside && (state.taken || there)) said = new Error(`Cannot write to ${state.dir}: ${state.taken ? taken(HIDDEN).message : "a file that is not this run's came to its hidden folder"}`);
  else if (state.work && WHY[err.code] && typeof err.path === "string" && err.path.startsWith(state.work + path.sep)) said = new Error(`Cannot write to ${state.dir}: ${WHY[err.code]}`);
  else if (state.work) {
    const swapped = (text) => text.split(path.join(state.work, ".tmp") + path.sep).join(state.dir + path.sep).split(state.work + path.sep).join(state.dir + path.sep);
    // ffmpeg's line stands in the message quoted, and cut where it is long
    // (see quoted() in audio.js), so the path goes from the line itself.
    if (err.line) err.message = err.message.split(quoted(err.line)).join(quoted(swapped(err.line)));
    err.message = swapped(err.message);
  }
  if (state.left) said.message = `${said.message.replace(/\.$/, "")}. ${asWas(state)}.`;
  return said;
}

// A full disk as ffmpeg says it: one of its own lines (see ownLines() in
// unread.js) ending in the system's words for it. A file's name in a message
// is never read for them.
function fullDisk(own) {
  for (const line of own.split(/\r?\n/)) {
    if (/: No space left on device\s*$/.test(line)) return "ENOSPC";
    if (/: Disk quota exceeded\s*$/.test(line)) return "EDQUOT";
  }
  return null;
}

// Takes away what a run that has not ended made: its hidden folder and the
// folders it made for it. Returns the hidden folder when it could not be
// removed, and asWas() says so.
function abort(state) {
  if (!state.ended) {
    ended(state, false);
    clearAway(state);
    unmake(state.made);
  }
  return state.left || null;
}

// Stops every run of this process that has not ended: their ffmpeg, then
// their hidden folders. Returns what each run that began and did not end
// well, these and any that failed a moment before, says of its out folder.
function stopAll() {
  stopChildren();
  for (const state of [...live]) abort(state);
  return [...unfinished].map(asWas);
}

// Whether a process has ended and only its number is left, as nobody took it
// up: the first process of many a container never does, so a run killed there
// answered for good, and its lock and its part folder stood.
function onlyNumber(pid) {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, "latin1");
    return "ZX".includes(stat[stat.lastIndexOf(")") + 2]);
  } catch {
    return false;
  }
}

// Whether a process of that number runs on this machine.
function running(pid) {
  try {
    process.kill(pid, 0);
    return !onlyNumber(pid);
  } catch (err) {
    return err.code === "EPERM";
  }
}

// The newest time anything in a folder was changed, two levels down.
function touched(folder) {
  let newest = 0;
  const look = (at, depth) => {
    const s = lstat(at);
    if (!s) return;
    newest = Math.max(newest, s.mtimeMs);
    if (depth > 0 && s.isDirectory()) {
      let entries = [];
      try {
        entries = fs.readdirSync(at);
      } catch {
        return;
      }
      for (const entry of entries) look(path.join(at, entry), depth - 1);
    }
  };
  look(folder, 2);
  return newest;
}

// Whether a hidden folder is that of a run killed while it moved its files
// in: its commit had begun, as .old is made first, and had not ended, as its
// cues.json goes in last. The earlier files wait there, and only the next
// run in its own out folder knows where they belong (takeOver()).
const cutShort = (work) => isFolder(path.join(work, ".old")) && Boolean(lstat(path.join(work, "cues.json")));

// Whether a folder holds what a run makes in its hidden folder and nothing
// else, .tmp or .old among it: .tmp is there from first to last, and up to
// musicfit 0.3.3 it went before .old came. Another folder of the user's that
// was given such a name does not, nor does an earlier run's out folder. macOS
// keeps what a disk has no place for in a file beside the one it is of, named
// with ._ first.
function madeByRun(work) {
  const names = fs.readdirSync(work).filter((name) => !name.startsWith("._"));
  return names.every((name) => [...NAMES, ".tmp", ".old"].includes(name)) && (!names.length || names.includes(".tmp") || names.includes(".old"));
}

// Removes the hidden folders of runs killed outright: their process is
// gone and nothing in them has changed for STALE. Nothing in one is put
// back: the run that ends well here has made the folder what it should be.
// One whose earlier files a message sent the user to keeps them, and so does
// one cut short while it moved its files in, which this run may not be the
// one to put back. A folder this user may not look into stays too: a run
// that has ended well does not fail over another run's leftovers. So does
// another user's, as its name and its files are all that say what it is, and
// one that holds anything a run does not make.
function sweep(folder) {
  let entries = [];
  try {
    entries = fs.readdirSync(folder, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const m = PART.exec(entry.name);
    if (!m || !entry.isDirectory()) continue;
    const at = path.join(folder, entry.name);
    let hidden = null;
    try {
      hidden = hold(at);
      const way = wayIn(hidden);
      if (!hidden.own || running(Number(m[1])) || Date.now() - touched(at) < STALE || lstat(path.join(way, KEPT)) || cutShort(way) || !madeByRun(way)) continue;
      remove(hidden);
    } catch {
      // Left where it is.
    } finally {
      if (hidden) letGo(hidden);
    }
  }
}

module.exports = { OUTPUTS, NAMES, LOCK, PATH_MOST, NAME_MOST, ROOM, OUT_MOST, pastDisk, writable, claim, begin, stopAll, sweep, earlier, listed, sameFile, cuesAt, record, NEW };
