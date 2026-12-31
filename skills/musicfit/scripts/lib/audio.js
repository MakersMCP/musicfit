"use strict";

// ffmpeg does the decoding, the encoding and the loudness measurement.
// Samples travel through pipes as raw 32-bit floats, so nothing is written
// to disk but the final files. Every call here works with ffmpeg 4.4 (the
// one Ubuntu 22.04 has) and newer. A sound goes to ffmpeg as interleaved
// floats, or as stereo { L, R }, which is interleaved a block at a time on
// its way, so no interleaved copy of a long sound is ever held whole.

const fs = require("node:fs");
const path = require("node:path");
const { getSystemErrorMap } = require("node:util");
const { spawn, spawnSync } = require("node:child_process");
const { CHUNK, breathe } = require("./breathe");
const { programPath, placesOf, isBare, wholePath, findProgram } = require("./program");
const { damaged, boxes, inColor, plain, failure, ownLines, noStream, noIndex, indexError, refusedByBoxes, noData, unopened, unnamed } = require("./unread");
const { tell } = require("./media");
const { ofFile, keepGiven, changedGiven } = require("./given");
const { UNSHOWN, unneeded } = require("./unseen");
const { cut } = require("./params");
const { SHORT } = require("./errors");
const { Clock, filling, placed } = require("./tracks");

const RATE = 48000;

// A name made whole from the folder musicfit was started in. path.resolve
// works out a .. by its letters, while the system goes up from wherever a
// link on the way leads, so a name with a .. in it keeps it. Windows goes by
// the letters too.
function whole(name) {
  if (process.platform === "win32" || !name.split("/").includes("..")) return path.resolve(name);
  return path.isAbsolute(name) ? name : `${process.cwd()}/${name}`;
}

// The program FFMPEG_PATH names, a whole path or a name on PATH, else
// ffmpeg (see places()).
const ffmpegPath = () => process.env.FFMPEG_PATH || "ffmpeg";

// PATH as the system holds it, its variable named in any case on Windows,
// or null where there is no PATH at all.
function pathSetting() {
  const key = process.platform === "win32" ? Object.keys(process.env).find((name) => name.toUpperCase() === "PATH") : "PATH";
  return key && process.env[key] !== undefined ? process.env[key] : null;
}

// The environment ffmpeg is started with, when asked its version and in
// every call: PATH holds its whole folders alone (wholePath in
// lib/program.js), so a program ffmpeg starts by a bare name, as a wrapper
// in its place starts the real one, finds none through an empty entry, "."
// or another relative one, which would name the folder it runs in. A TMPDIR
// named from the folder musicfit was started in, as ./tmp, is whole too, as
// some calls run in the run's hidden folder, where such a wrapper would make
// its files; ffmpeg reads none. Windows names its temp folder otherwise.
function handedOn() {
  const env = wholePath(process.env);
  if (process.platform !== "win32" && env.TMPDIR) env.TMPDIR = path.resolve(env.TMPDIR);
  return env;
}

// A file as ffmpeg is given it: by its full path, since ffmpeg takes a name
// whose part before a colon is all letters and digits (9:16.mp4) for a
// protocol, and never a full path.
const where = (file) => whole(file);

// Refuses a file of the user's that is no longer the one the run first looked
// at, asked before the run opens it (given.js). A track is read twice, for its
// sound and for its beat, and a video again and again until the fit is laid
// under its picture: where another program wrote its next mix or its next
// render to that name in between, the fit was neither file's, with exit code 0.
function asGiven(file) {
  const why = keepGiven(file);
  if (why) throw notAsGiven(file, why);
}
// The same of every file the run was given: before each call of ffmpeg and
// after it, so that what ffmpeg says of a file that was written over as it read
// it is not told as damage of the file's own, and as the run's files go in.
function allAsGiven() {
  const changed = changedGiven();
  if (changed) throw notAsGiven(changed.file, changed.why);
}
const notAsGiven = (file, why) => unusable(`Cannot read ${cut(file)}: ${why}`);

// How every call opens a file of the user's: `format`, the format its own
// first bytes tell now (see tell() in media.js), which refuses a file of no
// kind musicfit reads, `skip`, how many bytes stand before it, and `input`,
// ffmpeg's arguments for it: past those, as that format, by its full path. The
// run's own files are opened by their names, from their own folder, as the MP4
// they are.
function opening(file) {
  asGiven(file);
  const { format, skip } = tell(file, where(file));
  return { format, skip, input: [...(skip ? ["-skip_initial_bytes", String(skip)] : []), "-f", format, "-i", where(file)] };
}

// Whether a file the run looked at before any work is not there now, as
// when it was taken away since: only then is a "No such file" that ffmpeg
// says while it reads it about that file. ffmpeg 7 and newer say it on a
// line that does not name the file.
function gone(file) {
  try {
    fs.statSync(where(file));
    return false;
  } catch (err) {
    return err.code === "ENOENT" || err.code === "ENOTDIR";
  }
}

// How each message that asks for an ffmpeg says to get one.
const INSTALL = "brew install ffmpeg, sudo apt install ffmpeg or winget install ffmpeg";

// Where the system looks for a program when there is no PATH: glibc in
// /bin, then /usr/bin, musl in /usr/local/bin first, and Node on macOS, as
// the BSDs do, in /usr/bin, then /bin.
function defaultFolders() {
  if (process.platform !== "linux") return ["/usr/bin", "/bin"];
  return process.report.getReport().header.glibcVersionRuntime ? ["/bin", "/usr/bin"] : ["/usr/local/bin", "/bin", "/usr/bin"];
}

// What lib/program.js reads to find ffmpeg: PATH, or where there is none the
// system's own folders.
const lookedIn = () => ({ PATH: pathSetting() ?? defaultFolders().join(path.delimiter) });

// The files the system would be asked to start, in order, for the program
// FFMPEG_PATH names, or ffmpeg, as lib/program.js finds a program (the
// MakersMCP kits' rule): a whole path as whole() leaves it, so one with a ..
// in it is found where the system finds it, on Windows the first that is
// there of its names, the path where it has an extension and then the path
// with .com and with .exe after it, on the drive of the folder musicfit runs
// in where the path starts at the root of a drive left unnamed; and a bare
// name in each of PATH's whole folders, in their order, on Windows by the
// same names. An empty entry of PATH, ".", any other relative one and, on
// Windows, the folder a program starts in are never looked in, as a program
// of that name put there would run in ffmpeg's place. A path with a folder
// in it that is not whole names no file of its own, and find() refuses it.
function places(program) {
  const env = lookedIn();
  if (isBare(program)) return placesOf(program, { env });
  return [process.platform === "win32" ? programPath(program, { env }).file : whole(program)];
}

// The system's words for an error, such as "permission denied", else its code.
const worded = (err) => (getSystemErrorMap().get(err.errno) || [])[1] || err.code;

// The file a path goes through as if it were a folder, as notes.txt in
// notes.txt/ffmpeg, or null.
function fileOnTheWay(file) {
  const parts = file.split(path.sep);
  for (let i = 2; i < parts.length; i++) {
    const part = parts.slice(0, i).join(path.sep);
    try {
      if (!fs.statSync(part).isDirectory()) return part;
    } catch {
      return null;
    }
  }
  return null;
}

// What keeps the system from running the file at a place, as far as can be
// told for certain before it runs: null when nothing does, else the words
// for it, and in `on` what the system does with it when it looks for a
// program on PATH. It "passes" over a folder, a file this user may not run
// and a link to nothing, and looks in the next folder; it passes over
// nothing there and a folder this user may not enter "quietly", as these
// may hold no such program at all; and it "stops" at a path it cannot
// follow, as a loop of links. Windows passes over a file whose name has no
// extension too, as it tries that name with .com and .exe added (see
// places()).
function barred(file) {
  let stat;
  try {
    stat = fs.statSync(file);
  } catch (err) {
    if (err.code === "ENOENT" || err.code === "ENOTDIR") {
      let link = false;
      try {
        link = fs.lstatSync(file).isSymbolicLink();
      } catch {
        // Nothing there at all.
      }
      if (link) return { on: "passes", words: "is a link to a file that is not there" };
      const through = err.code === "ENOTDIR" && fileOnTheWay(file);
      return { on: "quietly", words: through ? `where there is none, as ${through} is a file, not a folder` : "where there is none" };
    }
    if (err.code === "EACCES" || err.code === "EPERM") return { on: "quietly", words: "may not be run: permission denied" };
    if (err.code === "ELOOP") return { on: "stops", words: "goes through a loop of links" };
    return { on: "stops", words: `cannot be looked at: ${worded(err)}` };
  }
  if (stat.isDirectory()) return { on: "passes", words: "is a folder" };
  if (process.platform === "win32" && !path.extname(file)) return { on: "passes", words: "has no .exe in its name, so Windows does not run it" };
  try {
    fs.accessSync(file, fs.constants.X_OK);
  } catch {
    return { on: "passes", words: (stat.mode & 0o111) === 0 ? "is not executable" : "may not be run: permission denied" };
  }
  return null;
}

// The errors a start fails with that the system passes over, as glibc's
// execvp does, to try the next folder of PATH: a file that is not there or
// may not be run, or one whose interpreter or loader is not there.
const PASSED = new Set(["ENOENT", "EACCES", "ENOTDIR", "ESTALE", "ENODEV", "ETIMEDOUT"]);

// How long ffmpeg -version may take, in milliseconds: on a machine short
// of memory, with its swap full, ffmpeg 4.4 took more than 30 seconds.
const LIMIT = 120000;

// A line a program printed, or a name a user gave, in quotes, as it is,
// on one line: its control characters, line and paragraph separators and
// the characters that turn text around or that no screen shows written out, as
// \n, \x1b, \u202e or \u{e0041} (kit lessons 3.18), but for one that a language
// or an emoji needs where it stands (unseen.js), as a line can quote a word of
// a file's own, its DocType or a tag. One longer than 200 characters keeps
// its first 120 and its last 80, as the end of a line most often says why
// and the end of a name holds its extension.
const HIDDEN = unneeded(String.raw`\x00-\x1f\x7f-\x9f\u2028\u2029${UNSHOWN}`);
const WRITTEN = { "\t": "\\t", "\r": "\\r", "\n": "\\n" };
function written(c) {
  const hex = c.codePointAt(0).toString(16);
  return WRITTEN[c] || (hex.length > 4 ? `\\u{${hex}}` : hex.length > 2 ? `\\u${hex.padStart(4, "0")}` : `\\x${hex.padStart(2, "0")}`);
}
function quoted(line) {
  const text = String(line);
  const hidden = new Set(Array.from(text.matchAll(HIDDEN), (found) => found.index));
  let at = 0;
  const chars = Array.from(text, (c) => {
    at += c.length;
    return hidden.has(at - c.length) ? written(c) : c;
  });
  const shown = chars.length > 200 ? [...chars.slice(0, 120), "...", ...chars.slice(-80)] : chars;
  return `"${shown.join("")}"`;
}

// The first line with anything in it of what a program printed, or null.
function firstLine(text) {
  return (
    String(text || "")
      .split(/\r?\n/)
      .find((l) => l.trim()) || null
  );
}

// The first line of a file that starts with #!, as the system reads it to
// find the program that runs the file, or null. A named pipe that may be run,
// at ffmpeg's name on PATH or in FFMPEG_PATH, is not started, and read here it
// held the run for good, where no stop is heard (ofFile() in given.js).
function bangLine(file) {
  try {
    return ofFile(file, (fd) => {
      const bytes = Buffer.alloc(256);
      const got = bytes.subarray(0, fs.readSync(fd, bytes, 0, bytes.length, 0));
      if (got.indexOf("#!") !== 0) return null;
      const end = got.indexOf(10);
      return got.subarray(0, end < 0 ? got.length : end).toString("utf8");
    });
  } catch {
    return null;
  }
}

// What happened to a file the system did not start with `err`, after the
// certain checks found nothing wrong with the file itself. The system says
// ENOENT of a file that is there when an interpreter or a loader it needs
// is not, so a script's first line, which names its interpreter, is shown.
function unstartable(file, err) {
  if (["ENOEXEC", "EFTYPE", "EBADARCH"].includes(err.code)) return "it is not a program this system can run";
  const line = bangLine(file);
  const first = line === null ? "" : `; its first line is ${quoted(line)}`;
  if (err.code === "ENOENT") return `the system could not start it, as an interpreter or a loader it needs is not there${first}`;
  return `the system could not start it: ${worded(err)}${first}`;
}

// What a file that ran with -version and did not answer as ffmpeg did:
// the first line it printed, on its error output, where a program says
// what is wrong, else on its output, then how it ended. ffmpeg prints its
// version on its output, so a program that ended well printing only on its
// error output is said to.
function answered(r) {
  const ended = r.signal ? `was stopped by ${r.signal}` : `exited with ${r.code}`;
  const line = firstLine(r.stderr);
  if (line && r.code === 0 && !firstLine(r.stdout)) return `it printed ${quoted(line)} on its error output, nothing on its output, and exited with 0`;
  if (line || firstLine(r.stdout)) return `it printed ${quoted(line || firstLine(r.stdout))} and ${ended}`;
  return r.signal ? `it was stopped by ${r.signal}` : `it printed nothing and exited with ${r.code}`;
}

// An error for an ffmpeg that could not be used, or was not started as a file
// it was to read is not the one given any more, marked, so what reads ffmpeg's
// words of a failure leaves it as it is.
const unusable = (message, more) => Object.assign(new Error(message), { unstarted: true }, more);

// The error for the ffmpeg at `file`, with `words` that say what happened
// there: by FFMPEG_PATH when it gives a path, else as the one on PATH, and
// how to get an ffmpeg or point to one.
function needs(file, words) {
  const program = ffmpegPath();
  const how = process.env.FFMPEG_PATH ? `Set FFMPEG_PATH to an ffmpeg, or unset it and install one (${INSTALL}).` : `Install ffmpeg (${INSTALL}) or set FFMPEG_PATH to one.`;
  if (!isBare(program)) return `musicfit needs ffmpeg, and FFMPEG_PATH points to ${file}, ${words.startsWith("where ") ? words : `which ${words}`}. ${how}`;
  return `musicfit needs ffmpeg, and the ${program} on PATH, ${file}, ${words}. ${how}`;
}

// What `file` did when run with -version, as { code, signal, stdout,
// stderr }; { late: true } when it gave no answer in `limit` milliseconds
// and was stopped; { err } when the system did not start it.
function version(file, limit) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(file, ["-version"], { env: handedOn(), stdio: ["ignore", "pipe", "pipe"] });
    } catch (err) {
      resolve({ err });
      return;
    }
    running.add(child);
    let timer = null;
    const end = (result) => {
      clearTimeout(timer);
      running.delete(child);
      resolve(result);
    };
    child.on("error", (err) => end({ err }));
    // With no file descriptor left Node makes no pipes, and says so a moment
    // later.
    if (!child.stdout || !child.stderr) return;
    const said = { stdout: [], stderr: [] };
    let size = 0;
    for (const name of ["stdout", "stderr"]) {
      child[name].on("data", (chunk) => {
        if (size >= 1 << 16) return;
        said[name].push(chunk);
        size += chunk.length;
      });
      // The program's own error says why (see call()).
      child[name].on("error", () => {});
    }
    // A program that hands its output on to one that goes on running may
    // never close it, so the answer is not waited for past the limit.
    timer = setTimeout(() => {
      kill(child);
      child.stdout.destroy();
      child.stderr.destroy();
      end({ late: true });
    }, limit);
    child.on("close", (code, signal) => end({ code, signal, stdout: Buffer.concat(said.stdout).toString("utf8"), stderr: Buffer.concat(said.stderr).toString("utf8") }));
  });
}

// The ffmpeg every call runs, as a whole path, found before any work: the
// path FFMPEG_PATH gives, or the first file in PATH's whole folders the
// system would start (see places()), past what it passes over (see
// barred() and PASSED), and run once with -version. It is taken only when
// it exits with 0 and prints a line that starts with "ffmpeg version";
// else the run stops, with what the system said or the first line the
// program printed (see needs()). When the system finds none after a file
// it passed over, the first such file is named. One that gives no answer
// in time may be ffmpeg on a machine short of memory as well as a program
// that is not, so nothing more is said of it.
async function find(limit) {
  const program = ffmpegPath();
  // A path with a folder in it that is not whole would be read from the
  // folder each call runs in.
  if (!isBare(program) && programPath(program).relative) throw unusable(`musicfit needs ffmpeg, and FFMPEG_PATH is ${program}, a path from no folder in particular, as the folder a program starts in would read it: set FFMPEG_PATH to its whole path, or to a name on your PATH.`);
  let passed = null;
  let none = null;
  for (const file of places(program)) {
    let seen = barred(file);
    if (!seen) {
      const r = await version(file, limit);
      if (r.err && Object.hasOwn(SHORT, r.err.code)) throw unusable(`musicfit could not start ffmpeg: ${SHORT[r.err.code]}.`);
      if (r.late) throw unusable(`musicfit could not check ffmpeg, ${file}: it gave no answer in ${limit / 1000} s when asked its version, as on a machine short of memory. Run it again.`);
      if (!r.err && r.code === 0 && /^ffmpeg version\b/m.test(r.stdout)) return file;
      seen = { on: r.err && PASSED.has(r.err.code) ? "passes" : "stops", words: `did not run as ffmpeg: ${r.err ? unstartable(file, r.err) : answered(r)}`, signal: r.signal };
    }
    if (seen.on === "stops") throw unusable(needs(file, seen.words), { stopped: Boolean(seen.signal) });
    if (seen.on === "quietly") none = none || seen;
    else passed = passed || { file, words: seen.words };
  }
  if (passed) throw unusable(needs(passed.file, passed.words));
  if (!isBare(program)) throw unusable(needs(places(program)[0], none ? none.words : "where there is none"));
  if (process.env.FFMPEG_PATH) throw unusable(`musicfit needs ffmpeg, and FFMPEG_PATH names ${program}, which is in no folder your PATH gives as a whole path. Set FFMPEG_PATH to an ffmpeg, or unset it and install one (${INSTALL}).`);
  throw unusable(`musicfit needs ffmpeg. Install it (${INSTALL}) or set FFMPEG_PATH to it.`);
}

// The ffmpeg found for the FFMPEG_PATH, the PATH and the folder musicfit
// runs with now, found once for them (see find()). A failure is not kept,
// so a later call looks again.
let found = null;

function ready(limit = LIMIT) {
  let here = "";
  try {
    here = process.cwd();
  } catch {
    // A folder taken away since. Only on Windows is anything read from it:
    // the drive of a folder of PATH, or of FFMPEG_PATH, written from the
    // root of a drive left unnamed (lib/program.js).
  }
  const key = JSON.stringify([process.env.FFMPEG_PATH, pathSetting(), here]);
  if (found && found.key === key) return found.file;
  const file = find(limit);
  found = { key, file };
  file.catch(() => {
    if (found && found.file === file) found = null;
  });
  return file;
}

// Whether a call can run in a folder: a start that fails there for want of
// the folder is no fault of ffmpeg's.
function enterable(folder) {
  try {
    fs.accessSync(folder, fs.constants.X_OK);
    return fs.statSync(folder).isDirectory();
  } catch {
    return false;
  }
}

// What ffmpeg prints once it has given up, after the line that says why:
// how it stopped, which says nothing of the cause. ffmpeg 4.4 ends with the
// first five, newer ones with the others.
const CLOSING = [
  /^Conversion failed!?$/,
  /^Error while processing the decoded data/,
  /^Failed to inject frame into filter network/,
  /^Error reinitializing filters!?$/,
  /^Exiting normally/,
  /^Error initializing a simple filtergraph$/,
  /^Error opening (input|output) files?\b/,
  /^Error selecting an encoder$/,
  /^Error closing file\b/,
  /^Error muxing a packet$/,
  /^Task finished with error code/,
  /^Terminating thread with return code/,
  // The report of what it wrote, which ffmpeg prints at -v info at the end
  // of a run, a failed one too: "video:0kB audio:0kB ..." in 4.4 and
  // "video:0KiB audio:0KiB ..." in newer ones. Its "muxing overhead:
  // unknown" is no cause.
  /^video:\S+ audio:\S+ /,
];
// The words of a line that says what went wrong.
const WRONG = /error|\b(invalid|unable|cannot|can't|could not|couldn't|failed|not found|no such|unknown|unrecognized|not supported|denied|no space|refused|not opened|is not|does not)\b/i;
// What ffmpeg says of its input and output on the way, for a run that names no error.
const INFO = /^(Input|Output) #\d|^Stream (mapping|#)|^Guessed Channel Layout|^Estimating duration|^Duration:|^Metadata:|^Press \[q\]|^(size|frame)=|^Summary:$/;

// Whether ffmpeg was stopped by a signal: one it did not catch, or one it
// caught, as Ctrl-C. At -v info it then says "Exiting normally, received
// signal N." as its last line, and exits with 255, or, where it was still
// opening its files, with any other code, 0 among them. At -v warning and
// -v error it says nothing of it, and only the 255 tells it. ffmpeg 7 and
// newer also exit with 255 when the system refuses an operation, but they
// say so first, as an error. The words before the last line tell nothing: a
// file's name or a word in it can hold them, and an ffmpeg that cannot read
// one says why after them.
function stopped(said, code, signal) {
  return Boolean(signal) || Boolean(caught(said)) || (code === 255 && !failure(String(said || "")));
}
// The number of the signal in that line, or null. It is read as ffmpeg
// printed it: it is no warning and no error, so it has no color, where one
// of those, whose last words can be a file's, ends with the code that turns
// its color off.
const caught = (said) => (/(?:^|\n|\x1b\[0m)Exiting normally, received signal (\d+)\.\r?\n?$/.exec(said || "") || [])[1] || null;

// The line of what ffmpeg printed that says why it failed: the last that
// names an error once the closing lines and the indented ones (a summary,
// the streams) are left out, without the "[name @ 0x...]" that starts it;
// else the last it printed that says something; "" for none.
function lineOf(stderr) {
  const lines = String(stderr || "")
    .split(/\r?\n|\r/)
    .filter((line) => line.trim() && !/^\s/.test(line))
    .map((line) => line.replace(/^(\[[^\]]*\]\s*)+/, "").trim())
    .filter((line) => line && !CLOSING.some((closing) => closing.test(line)));
  return lines.filter((l) => WRONG.test(l)).pop() || lines.filter((l) => !INFO.test(l)).pop() || "";
}

// Why ffmpeg failed: how it was stopped, or that line of its own lines,
// quoted as ffmpeg's and not musicfit's, whatever it holds, as words of the
// file's own can stand in it: a Matroska file's kind, the name of a stream's
// codec.
function reason(said, code, signal) {
  if (signal) return `ffmpeg was stopped (${signal})`;
  // ffmpeg stopped by a signal it caught, as Ctrl-C.
  if (stopped(said, code, signal)) return caught(said) ? `ffmpeg was stopped (signal ${caught(said)})` : "ffmpeg was stopped";
  const line = lineOf(ownLines(said || ""));
  return line ? `ffmpeg: ${quoted(line)}` : `ffmpeg exited with ${code}`;
}

// ffmpeg 4.4 exits with 0 when it cannot finish a file: when the disk fills
// as it writes an MP4's index or a WAV's sizes, it says "Error writing
// trailer of <file>: No space left on device" and leaves a file no player
// reads. A call that writes `file` and says so, in those words for that
// file or in ffmpeg 7's for its output, whose address has no 0x on Windows,
// has failed, whatever its exit code. So has one that finds a file at that
// name, which no call writes over (-n), as it is not the run's own: ffmpeg 8
// says so and exits with 0. They are read in its own lines alone, so a file's
// name or a word in it, as in what ffmpeg says of a video it reads, is never
// taken for them. `file` is looked for as ffmpeg prints it, with a ? for a
// control character in the name of its folder and over two lines where that
// holds a line break.
function unfinished(said, file) {
  const own = `\n${ownLines(said, file, "\0")}`;
  return own.includes("\nError writing trailer of \0: ") || own.includes("\nFile '\0' already exists. Exiting.") || /\n\[out#\d+\/\w+ @ (?:0x)?[0-9a-f]+\] Error writing trailer\b/.test(own);
}

// The ffmpeg processes running now, so a run that is stopped stops them
// too: a signal sent to node alone does not reach them.
const running = new Set();

function stopChildren() {
  for (const child of running) {
    kill(child);
    // A program it started that holds its pipes open holds this process
    // no longer.
    for (const pipe of [child.stdin, child.stdout, child.stderr]) if (pipe) pipe.destroy();
  }
  running.clear();
}

// Ends a program, and on Windows all it started with it: the ffmpeg.exe that
// Chocolatey puts on PATH starts the real one, which went on writing without
// it. taskkill finds those by the one that started them, so it comes first.
function kill(child) {
  try {
    const taskkill = process.platform === "win32" && child.pid && child.exitCode === null && child.signalCode === null && findProgram("taskkill");
    if (!taskkill || spawnSync(taskkill, ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true, timeout: 5000, env: handedOn() }).status !== 0) child.kill("SIGKILL");
  } catch {
    // Gone already.
  }
}

// Runs ffmpeg with `args`, and `input` on its stdin. `writes` is the file
// the call writes, if any, and `cwd` the folder to run it in, if not this one.
// The ffmpeg it runs is found and asked its version before the first call
// (see ready()), so one that cannot be used stops the run before any work.
async function run(args, input, options = {}) {
  const file = await ready();
  allAsGiven();
  try {
    const ran = await call(file, args, input, options);
    allAsGiven();
    return ran;
  } catch (err) {
    if (!err.unstarted && !err.stopped) allAsGiven();
    throw err;
  }
}

// Windows starts no program in a folder whose whole path has more characters
// than this, and says of it only that something is not there. A call that runs in
// a folder runs in the run's hidden one or in its .tmp, whose paths are up to
// 43 longer than the out folder's.
const START_MOST = 258;
function call(file, args, input, { writes = null, cwd } = {}) {
  return new Promise((resolve, reject) => {
    // The system short of something to start it with, the folder of the
    // call gone, which is no fault of ffmpeg's, or an ffmpeg that ran when
    // the run began and cannot be started now, as when it was removed or
    // changed since.
    const failed = (error) => {
      if (Object.hasOwn(SHORT, error.code)) reject(unusable(`musicfit could not start ffmpeg: ${SHORT[error.code]}.`));
      else if (cwd && !enterable(cwd)) reject(error);
      else if (process.platform === "win32" && cwd && path.resolve(cwd).length > START_MOST) reject(unusable(`musicfit could not start ffmpeg: Windows starts no program in a folder whose whole path has more than ${START_MOST} characters, as the hidden folder this run works in has. Give an --out whose whole path has at most ${START_MOST - 43} characters.`));
      else reject(unusable(`musicfit could not start ffmpeg, ${file}, again: ${worded(error)}. Check that it is still there and may be run, and run musicfit again.`));
    };
    let child;
    try {
      child = spawn(file, ["-hide_banner", ...(input ? [] : ["-nostdin"]), ...args], { cwd, env: inColor(handedOn()), stdio: [input ? "pipe" : "ignore", "pipe", "pipe"] });
    } catch (err) {
      failed(err);
      return;
    }
    running.add(child);
    child.on("error", (error) => {
      running.delete(child);
      failed(error);
    });
    // With no file descriptor left Node makes no pipes, and says so a moment
    // later.
    if (!child.stdout || !child.stderr) return;
    const out = [];
    const err = [];
    child.stdout.on("data", (chunk) => out.push(chunk));
    child.stderr.on("data", (chunk) => err.push(chunk));
    // Of a program Windows does not start Node.js has an error for each pipe
    // too, which ends the run where nobody listens. The one above says why.
    for (const pipe of [child.stdout, child.stderr]) pipe.on("error", () => {});
    child.on("close", (code, by) => {
      // One that stopChildren() ended is not among those running any more, and
      // taskkill leaves no signal.
      const signal = running.delete(child) ? by : "SIGKILL";
      // What ffmpeg printed, as it did, which ownLines() reads, and without
      // its colors.
      const said = Buffer.concat(err).toString("utf8");
      const stderr = plain(said);
      if (code === 0 && !caught(said) && !(writes && unfinished(said, writes))) resolve({ chunks: out, stderr, said });
      else reject(Object.assign(new Error(reason(said, code, signal)), { stderr, said, line: lineOf(ownLines(said)), exit: code, signal, stopped: stopped(said, code, signal) }));
    });
    if (input) {
      // ffmpeg may stop reading early when it fails; the error that follows
      // tells why, the broken pipe does not.
      child.stdin.on("error", () => {});
      if (input.L) feed(child.stdin, input).catch(() => {});
      else child.stdin.end(Buffer.from(input.buffer, input.byteOffset, input.byteLength));
    }
  });
}

// Stereo { L, R } written to ffmpeg as interleaved floats, a block at a
// time, each written once the one before has gone down the pipe.
async function feed(stdin, { L, R }) {
  const block = 1 << 16;
  const ready = () =>
    new Promise((resolve) => {
      const go = () => {
        stdin.off("drain", go);
        stdin.off("close", go);
        resolve();
      };
      stdin.on("drain", go);
      stdin.on("close", go);
    });
  for (let from = 0; from < L.length && !stdin.destroyed; from += block) {
    const to = Math.min(L.length, from + block);
    const out = new Float32Array(2 * (to - from));
    for (let i = from; i < to; i++) {
      out[2 * (i - from)] = L[i];
      out[2 * (i - from) + 1] = R[i];
    }
    if (!stdin.write(Buffer.from(out.buffer))) await ready();
  }
  stdin.end();
}

// The pipe's chunks copied byte for byte into one array of floats, without
// joining them first: a long track would be held twice.
async function floats(chunks) {
  const bytes = chunks.reduce((n, c) => n + c.length, 0);
  const out = new Float32Array(Math.floor(bytes / 4));
  const view = new Uint8Array(out.buffer);
  let at = 0;
  let since = 0;
  for (const chunk of chunks) {
    const take = Math.min(chunk.length, view.length - at);
    if (take <= 0) break;
    view.set(chunk.subarray(0, take), at);
    at += take;
    since += take;
    if (since >= 4 * CHUNK) {
      since = 0;
      await breathe();
    }
  }
  return out;
}

// A file's sound `stream` as its packets tell it before it is read (Clock in tracks.js):
// what its channels are called, and where on its clock they come. All of them are listed
// for that, and the first alone where only the names count (`first`). Each look is taken
// once, and one that fails tells nothing.
const clocks = new Map();
function clockOf(file, stream, first) {
  const key = `${first} ${stream} ${where(file)}`;
  const look = async () => {
    const clock = new Clock();
    try {
      for (const chunk of (await run(["-v", "error", "-copyts", ...opening(file).input, "-map", `0:a:${stream}`, "-c", "copy", "-copyinkf:a", ...(first ? ["-frames:a", "1"] : []), "-f", "framecrc", "pipe:1"])).chunks) clock.read(chunk);
    } catch (err) {
      if (err.unstarted || err.stopped) throw err;
      return new Clock();
    }
    return clock;
  };
  if (!clocks.has(key)) clocks.set(key, look());
  return clocks.get(key);
}

// The first audio stream of a file of a kind in the table of media.js (a
// video's too), or the one numbered `stream` from 0, as interleaved floats
// at the given rate and channel count. With `from` it is read on the file's
// own timeline from that second on, for a video's own sound from its
// picture's first frame: cut where the sound starts before it, silence
// where the sound starts after it or has a gap, so a second into the sound
// is a second into the picture.
// On the timeline it is read only up to `most` seconds past `from`: ffmpeg's
// atrim drops what comes later before aresample fills a gap, as a timestamp
// that jumps hours on, as in a damaged file, had it fill those hours with
// silence, gigabytes of it held by ffmpeg and by musicfit. `from` is made the
// sound's 0 before that, as aresample counts its first_pts at the rate of what it
// is given, 44.1 kHz of many, and not at the one it gives.
// With `jump`, times that jump by more than so many seconds are closed up before all
// that: what comes after them follows what was before.
// A `voice` in a file of its own is read from its first sound on, and where it lacks some
// on the way the rest keeps its time. A song has no such time to keep: a gap in it is
// closed up.
// Refused when it cannot be read, or is cut short or damaged: an MP4, a MOV
// or an M4A whose index stops part way by its own boxes, as ffmpeg may read
// part of one and say nothing, or comes after an ID3v2 tag (see
// refusedByBoxes() in unread.js), and any file ffmpeg says so of as it reads.
async function decode(file, { rate = RATE, channels = 2, from = null, most = Infinity, stream = 0, jump = null, voice = false } = {}) {
  const timeline = from === null ? [] : ["-copyts"];
  const upTo = from !== null && Number.isFinite(most) ? `atrim=end=${(from + most).toFixed(6)},` : "";
  const closed = jump === null ? "" : `asetpts='if(isnan(PREV_INPTS),PTS,PREV_OUTPTS+if(gt(PTS-PREV_INPTS,${jump}/TB),1024,PTS-PREV_INPTS))',`;
  const clock = await clockOf(file, stream, !voice && (from === null || jump !== null));
  const apart = from === null ? clock.apart() : null;
  const laid = from === null ? apart && `aresample=${rate}:async=1${filling({ fill: apart })}` : `${closed}${upTo}asetpts=PTS-round(${from.toFixed(6)}/TB),aresample=${rate}:async=1:first_pts=0${filling({ fill: clock.fill() })}`;
  const chain = [placed(clock), laid].filter(Boolean).join(",");
  const align = chain ? ["-af", chain] : [];
  const at = where(file);
  const { input } = opening(file);
  const layout = boxes(at);
  const early = refusedByBoxes(file, layout);
  if (early) throw early;
  let read;
  try {
    read = await run(["-v", "error", ...timeline, ...input, "-map", `0:a:${stream}`, "-vn", ...align, "-ac", String(channels), "-ar", String(rate), "-f", "f32le", "pipe:1"]);
  } catch (err) {
    if (err.unstarted || err.stopped) throw err;
    // ffmpeg says why early and sums up last, so all it said is searched.
    // Else the line that says why, after the file's name, so a run with a
    // track, a voice and a video says which of them ffmpeg could not read.
    const said = err.said || err.message;
    if (/No such file|does not exist/.test(said) && gone(file)) throw new Error(`Cannot read ${file}: no such file`);
    throw unreadSound(file, said, layout) || new Error(`Cannot read ${file}: ${err.message}`);
  }
  const samples = await floats(read.chunks);
  // ffmpeg reads what it can of a file cut short, the samples of an MP4 up
  // to where its data stops or a Matroska file up to where it ends, says so
  // and ends well.
  if (damaged(ownLines(read.said, at))) throw new Error(`Cannot read ${file}: it is cut short or damaged (ffmpeg could read ${(samples.length / channels / rate).toFixed(2)} s of its sound)`);
  // No sound read: a file with none, or one damaged so that ffmpeg reads
  // none of it, and each version of ffmpeg reads such a file its own way, so
  // the refusal says only what the run read.
  if (!samples.length) throw noAudio(`ffmpeg reads no sound in ${file}`);
  return samples;
}

// The refusal of a file with no sound to read, marked so: its message holds
// the file's name, which may hold any words.
const noAudio = (message) => Object.assign(new Error(message), { noAudio: true });

// Why `file` cannot be read as a sound, from what ffmpeg printed when it
// failed, `said`, and from the file's own boxes, `layout` (see boxes() in
// unread.js): an Error, or null when ffmpeg's lines name none of these.
// Only ffmpeg's own lines are read for them, with the file's name taken
// out.
function unreadSound(file, said, layout) {
  const at = where(file);
  const own = ownLines(said, at);
  const index = noIndex(own, layout);
  // No sound stream listed: a picture, or a file damaged so that ffmpeg
  // lists none of its streams, so the words say only what ffmpeg found.
  if (index === "picture" || noStream(own)) return noAudio(`ffmpeg finds no sound stream in ${file}`);
  if (index) return indexError(file);
  if (damaged(own)) return new Error(`Cannot read ${file}: it is cut short or damaged`);
  if (/Invalid data found/.test(own)) return noData(file);
  // A file ffmpeg could not open, in ffmpeg's words for it.
  if (unopened(said, at)) return new Error(`Cannot read ${file}: ${reason(unnamed(said, at))}`);
  return null;
}

// Writes a stereo sound as a 24-bit WAV. bitexact leaves out the
// header's note of the ffmpeg that wrote it, so any ffmpeg writes the same
// bytes for the same sound.
async function encodeWav(samples, file, { rate = RATE, channels = 2 } = {}) {
  await run(["-v", "error", "-f", "f32le", "-ar", String(rate), "-ac", String(channels), "-i", "pipe:0", "-c:a", "pcm_s24le", "-fflags", "+bitexact", "-n", where(file)], samples, { writes: where(file) });
}

// EBU R128 loudness as ffmpeg's ebur128 meter reads it: integrated
// loudness (LUFS), true peak (dBTP, oversampled), loudness range (LU).
// Silence reads -Infinity. loudnorm measures the same way but upsamples
// everything to 192 kHz first, which is ten times slower. framelog=verbose
// keeps the meter's line for every 100 ms out of what -v info prints;
// ffmpeg 4.4 has no quieter value, and the summary is the same.
const METER = "ebur128=peak=true:framelog=verbose";

function summary(stderr) {
  const said = stderr.slice(stderr.lastIndexOf("Integrated loudness:"));
  const read = (label) => {
    const m = new RegExp(`${label}:\\s*(-?inf|-?[\\d.]+)`).exec(said);
    if (!m) throw new Error("ffmpeg's ebur128 printed no measurement");
    return /inf/.test(m[1]) ? -Infinity : Number(m[1]);
  };
  const integrated = read("I");
  return { integrated: integrated <= -70 ? -Infinity : integrated, truePeak: read("Peak"), range: read("LRA") };
}

// `before` are the filters it goes through first, as TO_METER in tracks.js.
async function measure(samples, { rate = RATE, channels = 2, before = "" } = {}) {
  const { stderr } = await run(["-v", "info", "-nostats", "-f", "f32le", "-ar", String(rate), "-ac", String(channels), "-i", "pipe:0", "-af", `${before}${METER}`, "-f", "null", "-"], samples);
  return summary(stderr);
}

// The same for the first sound of a file the run made, as a player decodes
// it. Named from its own folder: the hosted service's ffmpeg refuses an input
// with a % in its path, and the name of the out folder is the user's.
async function measureFile(file) {
  const { stderr } = await run(["-v", "info", "-nostats", "-f", "mov", "-i", path.basename(file), "-map", "0:a:0", "-af", METER, "-f", "null", "-"], null, { cwd: path.dirname(file) });
  return summary(stderr);
}

module.exports = { RATE, asGiven, allAsGiven, decode, unreadSound, encodeWav, gone, measure, measureFile, opening, quoted, ready, run, reason, stopChildren, where };
