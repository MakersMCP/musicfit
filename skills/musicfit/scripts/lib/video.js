"use strict";

// --video: what the video holds, read before any work; its own sound on its
// timeline; and the fitted sound laid under its picture, which is copied
// packet for packet and never encoded again. Every call goes through the
// same ffmpeg (FFMPEG_PATH), and none needs ffprobe.
//
// The video is read on its own timestamps (-copyts), the same in every
// call: ffmpeg would otherwise start each call's streams at 0 by its own
// rule, which in an MPEG-TS or a fragmented MP4 moves the picture against
// the sound. Everything here counts from the picture's first frame, and in
// video.mp4 that frame and the sound both start at 0.

const fs = require("node:fs");
const path = require("node:path");
const { RATE, run, gone, where, opening, reason, quoted } = require("./audio");
const { damaged, boxes, ownLines, noStream, noIndex, indexError, refusedByBoxes, noData, unopened, unnamed } = require("./unread");
const { writerOf } = require("./matroska");
const { statedEnd, lastStands } = require("./tracks");
const { playersOf, commandOf, ownName } = require("./players");

const num = (x, digits) => String(Number(x.toFixed(digits)));

// A frame rate as people write it: 25, 29.97, 23.976.
const fpsText = (fps) => num(fps, 3);

// The usual frame rates. A steady rate read from a timebase in whole
// milliseconds comes out a hair off (29.969 for 29.97, 29.999 for 30):
// within a tenth of a percent of one of these, it is the nearest of them.
const RATES = [24000 / 1001, 24, 25, 30000 / 1001, 30, 48000 / 1001, 48, 50, 60000 / 1001, 60, 100, 120000 / 1001, 120, 144, 240];
function nominal(fps) {
  const near = RATES.filter((rate) => Math.abs(fps - rate) < rate * 0.001).sort((a, b) => Math.abs(fps - a) - Math.abs(fps - b));
  return near.length ? near[0] : fps;
}

// The comment musicfit writes in video.mp4, so a video it made is known
// when it is given back as --video. It names no file: the video goes out
// to people, and the names of the files it was made from are the user's.
const mark = (version) => `musicfit ${version}: a fitted track laid under this picture`;
const MARK = /^musicfit \S+: a fitted track laid under this picture$/;

// What framecrc says of the streams it was given in the head of what it
// wrote, `crc`: by each stream's number there its kind (audio, video or
// subtitle), its codec, a picture's size and a sound's channels. All of it is
// ffmpeg's own words and numbers. The streams and the tags ffmpeg lists of an input on
// stderr are not read: it prints a tag's key and a file's name as they are,
// so one that holds a line break made a line that read as a stream's, as a
// tag's or as the end of the list, and a whole video was refused as damaged,
// or lost its own sound.
function headOf(crc) {
  const head = new Map();
  for (const [, key, number, value] of crc.matchAll(/^#(media_type|codec_id|dimensions|channel_layout_name) (\d+): (.*)$/gm)) head.set(Number(number), { ...head.get(Number(number)), [key]: value });
  return [...head.values()];
}

// How many channels a layout has by ffmpeg's name of it, "mono", "5.1(side)" or
// "4 channels (FL+FR+BL+BR)", or 0 for a name that does not say.
function channelsIn(layout = "") {
  if (layout === "mono" || layout === "stereo") return layout === "mono" ? 1 : 2;
  const [, count, more] = /^(\d+)(?: channels|((?:\.\d+)+))/.exec(layout) || [null, "0"];
  return (more || "").split(".").reduce((sum, n) => sum + Number(n), Number(count));
}

// The sound streams, each with its codec and its channels, and the codecs of the
// subtitle streams of the video that `input` opens (see opening() in audio.js),
// each in the order of its kind, and whether it holds a second picture track
// (`more`). framecrc is given them beside the picture, and no packet of any
// (-fs 1), from past the end of the video (-ss), as ffmpeg 8 else reads on
// to the first line of a subtitle, however late it comes. It takes no sound
// whose sample rate ffmpeg does not know, as one that starts late in an
// MPEG-TS: then each stream is asked for alone, and one it does not take is
// there all the same, its codec and its channels not said.
const STREAMS_MOST = 64;
const PAST_ANY = "1000000";
async function beside(input) {
  const heads = async (...maps) => headOf(await framecrc(["-v", "error", "-ss", PAST_ANY, ...input, ...maps.flatMap((map) => ["-map", map]), "-c", "copy", "-fs", "1"]));
  const failed = (err) => {
    if (err.unstarted || err.stopped) throw err;
    return null;
  };
  const all = await heads("0:V", "0:a?", "0:s?").catch(failed);
  const soundOf = (stream) => ({ codec: stream.codec_id, layout: stream.channel_layout_name, channels: channelsIn(stream.channel_layout_name) });
  const kind = (name) => all.filter((stream) => stream.media_type === name);
  if (all) return { sounds: kind("audio").map(soundOf), subtitles: kind("subtitle").map((stream) => stream.codec_id), more: kind("video").length > 1 };
  const each = async (kind) => {
    const found = [];
    while (found.length < STREAMS_MOST) {
      let stream = { codec_id: "not said" };
      try {
        stream = (await heads(`0:${kind}:${found.length}`))[0] || stream;
      } catch (err) {
        failed(err);
        if (noStream(ownLines(err.said, input[input.length - 1]))) break;
      }
      found.push(stream);
    }
    return found;
  };
  return { sounds: (await each("a")).map(soundOf), subtitles: (await each("s")).map((stream) => stream.codec_id), more: (await each("V")).length > 1 };
}

// Whether any track of sound holds something. A file can mark none of a
// sound's packets as one that playing can start at, and a copy passes over
// such ones but for -copyinkf.
async function heard(input) {
  try {
    return /^\d/m.test(await framecrc(["-v", "error", ...input, "-map", "0:a", "-c", "copy", "-copyinkf:a", "-frames:a", "1"]));
  } catch (err) {
    if (err.unstarted || err.stopped) throw err;
    return true;
  }
}

// What framecrc wrote of the streams `args` give it, as text.
async function framecrc(args) {
  const { chunks } = await run([...args, "-f", "framecrc", "pipe:1"]);
  return Buffer.concat(chunks).toString("utf8");
}

// The comment tag of the video that `input` opens, "" for none, as ffmpeg's
// ffmetadata writes the file's tags: `key=value`, a backslash before each =,
// ;, #, backslash and line break in them, so a tag cannot make another. The
// streams' tags and the chapters come after, each kind under its [line].
async function commentOf(input) {
  const { chunks } = await run(["-v", "error", ...input, "-f", "ffmetadata", "pipe:1"]);
  const dump = Buffer.concat(chunks).toString("utf8");
  for (let from = 0, to = 0; to < dump.length; to++) {
    if (dump[to] === "\\") to++;
    else if (dump[to] === "\n") {
      const tag = dump.slice(from, to);
      if (tag.startsWith("[")) break;
      if (/^comment=/i.test(tag)) return tag.slice("comment=".length).replace(/\\([^])/g, "$1");
      from = to + 1;
    }
  }
  return "";
}

// What ffmpeg lists of the video that `input` opens, "" where it cannot. `bare` are options
// for what it writes, where the video's tags are to stay out of that.
async function listed(input, ...bare) {
  try {
    return (await run(["-v", "info", "-nostats", ...input, "-map", "0:V:0", ...bare, "-c", "copy", "-fs", "1", "-f", "framecrc", "pipe:1"])).stderr;
  } catch (err) {
    if (err.unstarted || err.stopped) throw err;
    return "";
  }
}

// How the picture is stored, by the line ffmpeg gives of the one it copies: { pixFmt,
// transfer, fields }, as ffprobe calls them. HEVC is not asked: nothing is said of it (see
// players.js). A tag of the video's is anybody's words and can hold such a line, so what
// is written gets none of them, and the last list ffmpeg gives is the one of that.
async function storedAs(input, codec) {
  if (codec === "hevc") return {};
  const said = await listed(input, "-map_metadata", "-1", "-map_chapters", "-1");
  const [, line = ""] = /\n +Stream #0:0[^\n]*?: Video: ([^\r\n]*)/.exec(said.slice(said.lastIndexOf("\nOutput #0, "))) || [];
  const [, pixFmt = ""] = /^[^,]*, (\w+)/.exec(line) || [];
  const [transfer = ""] = /\b(?:smpte2084|arib-std-b67)\b/.exec(line) || [];
  const [, field] = /\b(top|bottom) (?:coded )?first\b/.exec(line) || [];
  return { pixFmt, transfer, fields: field ? { top: "tt", bottom: "bb" }[field] : "" };
}

// How long that says the video is, in seconds, or 0: only where one line gives
// it, as a tag's key can hold another.
function lengthIn(text) {
  const lines = text.match(/^ *Duration: .*$/gm) || [];
  const time = lines.length === 1 && /: (\d+):(\d\d):(\d\d(?:\.\d+)?)/.exec(lines[0]);
  return time ? Number(time[1]) * 3600 + Number(time[2]) * 60 + Number(time[3]) : 0;
}
const saysItHolds = async (input) => lengthIn(await listed(input));

// The same of a Matroska or a WebM, or 0 where ffmpeg wrote it into a pipe, as
// what makes a clip on a server may: it leaves the length of the film it read
// in there, however short a part of it the clip is. Such a file says that ffmpeg
// wrote it and gives no length of its picture alone, which ffmpeg writes into
// every file it can go back in.
async function ownLength(file, { input, skip }) {
  const text = await listed(input);
  const [read] = text.split(/^(?:Stream mapping:|Output #0,)/m);
  return !/^ +DURATION *: \d/m.test(read) && writerOf(file, skip).startsWith("Lavf") ? 0 : lengthIn(text);
}

// What ffmpeg's reader of Matroska and WebM says of one whose bytes go wrong
// part way, as a copy that broke off in a file that had its whole size from the
// start: a line of its own, whatever it met. Of a whole one it says nothing.
const AMISS = /^\[(?:in#\d+\/)?matroska,webm @ [^\]\n]+\] /m;

// What ffmpeg says, on a line of its own, of a picture it finds no size of,
// as where a file stops before it says, or where what says it is damaged:
// ffmpeg 4.4 will not even start to copy such a picture, and an MP4 cannot
// take it, so ffmpeg 8 and 9, which copy what packets it has, fail to start
// the MP4 the picture goes into.
const SIZELESS = /^\[[^\]\n]+\] dimensions not set\r?$/m;

// The refusal of a video whose picture ffmpeg lists with no size, as it
// does where the file is cut short or damaged, and also where a whole file's
// picture starts after what ffmpeg reads to learn its streams, so it says
// no more than that.
const noSize = (file) => new Error(`Cannot read ${file}: ffmpeg finds no size for its picture`);

// The refusal of a video ffmpeg finds no frame of, which a file cut short
// can list a picture with.
const noFrames = (file) => new Error(`Cannot read ${file}: it is cut short or damaged, so ffmpeg finds no frames in it`);

// Why `file` cannot be read as a video, from what ffmpeg printed when it
// failed, `said`, and from the file's own boxes, `layout` (see boxes() in
// unread.js): an Error, or null when ffmpeg's lines name none of these.
// Only ffmpeg's own lines are read for them, with the file's name taken
// out.
function unread(file, said, layout) {
  const name = path.basename(file);
  const at = where(file);
  const own = ownLines(said, at);
  const index = noIndex(own, layout);
  if (index === "picture") return new Error(`${name} reads as a still picture, not a video`);
  if (index) return indexError(file);
  // No picture listed: a file of sound alone, or one damaged so that ffmpeg
  // lists none of its streams, so the words say only what ffmpeg found.
  if (noStream(own)) return new Error(`ffmpeg finds no picture in ${name} to lay the music under`);
  if (damaged(own)) return new Error(`Cannot read ${file}: it is cut short or damaged`);
  if (/Invalid data found/.test(own)) return noData(file);
  if (SIZELESS.test(own)) return noSize(file);
  // A file ffmpeg could not open, in ffmpeg's words for it.
  if (unopened(said, at)) return new Error(`Cannot read ${file}: ${reason(unnamed(said, at))}`);
  return null;
}

// What the index of an MP4 or a MOV says of its picture's end (tracks.js statedEnd()),
// or null.
function endOf(at) {
  let fd = null;
  try {
    fd = fs.openSync(at, "r");
    return statedEnd(fd);
  } catch {
    return null;
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
}

// The video's picture as its packets give it: how long it is, its frames,
// its frame rate and whether that holds steady, the codec of its picture,
// its sound streams (see beside()), how many subtitle streams it has,
// and whether musicfit made it. One frame is copied into
// an MP4 too, into a pipe, to see that an MP4 holds the picture as it is.
// Refused with the reason when the video cannot be read, is cut short or
// damaged, has no picture or a still one, or holds a picture an MP4 cannot
// take without encoding it again.
async function probe(file) {
  const name = path.basename(file);
  const at = where(file);
  // How every call here opens it: by the format its own first bytes tell,
  // which refuses a file of no kind musicfit reads.
  const { format, skip, input } = opening(file);
  // An MP4 or a MOV whose index stops part way, as one whose recording or
  // download was cut off inside it: where it stops in the list of where the
  // picture's chunks are, or before the sound's part of it, ffmpeg says
  // nothing of it and reads a shorter video, or one with no sound. And one
  // behind an ID3v2 tag, whose picture ffmpeg can read from the wrong place.
  const layout = boxes(at);
  const early = refusedByBoxes(file, layout);
  if (early) throw early;
  let crc;
  let said;
  try {
    const { chunks, said: words } = await run(["-v", "warning", "-nostats", "-copyts", ...input, "-map", "0:V:0", "-c", "copy", "-f", "framecrc", "pipe:1"]);
    crc = Buffer.concat(chunks).toString("utf8");
    said = words;
  } catch (err) {
    if (err.unstarted || err.stopped) throw err;
    const why = err.said || err.message;
    if (/No such file|does not exist/.test(why) && gone(file)) throw new Error(`Cannot read ${file}: no such file`);
    // Else the line that says why, after the file's name.
    throw unread(file, why, layout) || new Error(`Cannot read ${file}: ${err.message}`);
  }

  const [picture] = headOf(crc);

  // framecrc lists each packet as: stream, dts, pts, duration, size, crc,
  // and its flags when they are more than a key frame's. A packet flagged
  // to be dropped (0x4) is never shown: an MP4 cut without encoding again
  // keeps the frames before the cut that its first shown frame needs, and
  // an edit list hides them.
  const tb = /^#tb 0: (\d+)\/(\d+)/m.exec(crc);
  const unit = tb ? Number(tb[1]) / Number(tb[2]) : 0;
  let frames = 0;
  // All it holds, the hidden ones too.
  let stored = 0;
  const packets = [];
  const hidden = [];
  // Whether the file ends with such a one.
  let ends = false;
  for (const line of crc.split("\n")) {
    if (!/^\d/.test(line)) continue;
    stored++;
    const fields = line.split(",").map((s) => s.trim());
    const flags = fields.map((f) => /^F=0x([0-9a-f]+)$/i.exec(f)).find(Boolean);
    const [, dts, pts, duration] = fields.map(Number);
    ends = Boolean(flags && parseInt(flags[1], 16) & 4);
    if (ends) {
      hidden.push({ at: pts, dts });
      continue;
    }
    frames++;
    const at = pts > -1e15 ? pts : dts > -1e15 ? dts : NaN;
    if (Number.isFinite(at)) packets.push({ at, duration });
  }
  // The step from frame to frame: the middle one of the gaps between their
  // times, else of their durations.
  const times = packets.map((p) => p.at).sort((a, b) => a - b);
  const gaps = times.slice(1).map((t, i) => t - times[i]).filter((d) => d > 0);
  const durations = packets.map((p) => p.duration).filter((d) => d > 0);
  const middle = (xs) => [...xs].sort((a, b) => a - b)[xs.length >> 1];
  const step = gaps.length ? middle(gaps) : durations.length ? middle(durations) : 0;
  // How long the last picture stands an MP4 or a MOV says beside its packet only
  // where tracks.js lastStands() finds it so. Any other file says it of each.
  let first = Infinity;
  let last = -Infinity;
  let final = { at: -Infinity, duration: 0 };
  let before = false;
  for (const p of packets) {
    first = Math.min(first, p.at);
    last = Math.max(last, p.at + (p.duration > 0 ? p.duration : step));
    before = p.at < final.at;
    if (p.at > final.at) final = p;
  }
  if (format === "mov" && packets.length) {
    const its = { at: final.at * unit, own: final.duration * unit, tail: packets[packets.length - 1].duration * unit, before: before && !ends };
    last = final.at + (lastStands(its, endOf(at)) / unit || step);
  }
  // A recorder that says nothing of its rate gives the last one no time to stand, or a
  // thousandth of a second, and no player shows such a one: it gets a step, and where the
  // file says a thousandth, a tenth of a second at most.
  const brief = format !== "mov" && packets.length > 1 && !(final.duration * unit > 0.0015) && step * unit > 0.0015;
  if (brief) last = final.at + (final.duration > 0 ? Math.min(step, 0.1 / unit) : step);
  // Where the picture starts on the video's timeline, and how long it is
  // from its first frame.
  const start = Number.isFinite(first) ? first * unit : 0;
  const seconds = Number.isFinite(last) ? (last - first) * unit : 0;
  // What ffmpeg itself said as it read the packets.
  if (damaged(ownLines(said, at))) {
    const whole = await saysItHolds(input);
    throw new Error(`Cannot read ${file}: it is cut short or damaged (ffmpeg could read ${frames} ${frames === 1 ? "frame" : "frames"}, ${seconds.toFixed(2)} s${whole > seconds + 0.05 ? ` of the ${whole.toFixed(2)} s it says it holds` : ""})`);
  }
  // A still picture has its one frame, or comes in a kind of file that holds
  // pictures, whether or not ffmpeg finds its size, as ffmpeg 9 does not for
  // a PNG behind an ID3v2 tag. A video damaged rather than cut can read as
  // one too, so the words say only how it reads.
  if (frames && (frames <= 1 || /_pipe$/.test(format) || !(seconds > 0) || !step)) throw new Error(`${name} reads as a still picture, not a video`);
  // A file cut short can list a picture with no frame of it, and with no
  // size, which ffmpeg 4.4 fails on before this.
  if (!frames) throw picture && picture.dimensions === "0x0" ? noSize(file) : noFrames(file);
  // The rate holds steady when every gap is a whole number of steps, give
  // or take a tick of the timebase or a millisecond (a 29.97 fps video in a
  // millisecond timebase steps 33 and 34, and keeps those steps when it is
  // copied into a finer one). A gap of two steps or more is frames left
  // out, the one before it shown for longer: a recording that dropped
  // frames, or a cut made without encoding again that keeps a frame from
  // after the cut. Its frames still count at the rate, empty places
  // included. A step is measured as the mean of the gaps of one step.
  const tolerance = Math.max(1, step * 0.01, 0.0011 / unit);
  const single = gaps.filter((g) => Math.abs(g - step) <= tolerance);
  const period = single.length ? single.reduce((sum, g) => sum + g, 0) / single.length : step;
  const steps = gaps.map((g) => Math.round(g / period));
  const constant = gaps.every((g, i) => steps[i] >= 1 && Math.abs(g - steps[i] * period) <= tolerance);
  const places = steps.reduce((sum, k) => sum + k, 0);

  if (format === "avi" && (await reordered(input))) throw await untimed(name, input, picture.codec_id);
  try {
    await run(["-v", "error", ...input, "-map", "0:V:0", "-c", "copy", "-frames:v", "1", "-f", "mp4", "-movflags", "frag_keyframe+empty_moov+delay_moov", "pipe:1"]);
  } catch (err) {
    if (err.stopped || err.unstarted) throw err;
    const own = ownLines(err.said, at);
    const tag = /^\[[^\]\n]+\] Could not find tag for codec (\w+)/m.exec(own);
    if (tag) throw new Error(`${name}'s picture is ${tag[1]}, which an MP4 cannot hold without encoding it again: give --video an H.264 or HEVC copy of it`);
    // A picture of no size, which no MP4 takes: ffmpeg 8 and 9 read its
    // packets above, and fail here.
    if (SIZELESS.test(own)) throw noSize(file);
    // Else the line that says why, after the file's name.
    throw new Error(`Cannot read ${file}: ${err.message}`);
  }
  const [{ sounds, subtitles, more }, comment] = await Promise.all([beside(input), commentOf(input)]).catch((err) => {
    throw err.stopped || err.unstarted ? err : new Error(`Cannot read ${file}: ${err.message}`);
  });

  // A recording of the screen with no sound, as a browser makes it, holds a
  // frame where the screen changed and says of none how long it is shown:
  // the last can have stood until the recording was over, which a web app
  // then writes into the file as its length, counted from the clock's 0.
  // The video runs to there, where it was refused with a --length that cut
  // its last screen off. Not by a length that is an hour more, as a wrong
  // one can state days, nor by that of a file whose bytes go wrong. A recorder
  // can name a track of sound that none ever came to.
  const alone = format === "matroska" && !subtitles.length && !more && !AMISS.test(ownLines(said, at));
  const whole = alone ? (await ownLength(at, { input, skip })) - Math.max(0, start) : 0;
  const stands = whole > seconds + 0.5 && whole <= seconds + 3600 && !(sounds.length && (await heard(input)));

  // A steady rate from the first frame to the last, which a timebase in
  // whole milliseconds rounds no frame of; else frames over the time. At a
  // steady rate the frames are the places from the first to the last.
  const span = (times[times.length - 1] - times[0]) * unit;
  return {
    file,
    name,
    seconds: stands ? whole : seconds,
    // Which of its frames is the last, from 0, and when it comes, where the
    // file's length alone says how long that one stands, else null.
    stands: stands ? { frame: frames - 1, at: (times[times.length - 1] - first) * unit } : null,
    // The last one the file stores, from 0, which mux() has to give the time to the end
    // where the last picture has none of its own, else null; and where that picture comes.
    brief: brief ? stored - 1 : null,
    final: { frame: stored - 1, at: (times[times.length - 1] - first) * unit },
    start,
    // How long the last picture stands, where a packet says that its own does so well
    // past that end, else 0.
    over: packets.some((p) => (p.at + p.duration - last) * unit > 0.05) ? (last - final.at) * unit : 0,
    // When each picture is decoded, from the first one shown, that the file
    // holds past the end an editor cut the video to, and hides.
    past: hidden.filter(({ at, dts }) => at > times[times.length - 1] && dts > -1e15).map(({ dts }) => (dts - first) * unit),
    frames: constant && span > 0 ? places + 1 : frames,
    fps: constant && span > 0 ? nominal(places / span) : frames / seconds,
    constant,
    picture: picture.codec_id,
    stored: await storedAs(input, picture.codec_id),
    sounds,
    subtitles: subtitles.length,
    made: MARK.test(comment.trim()),
  };
}

// An AVI says of none of its frames when it is shown. Where it stores some in another
// order than they are shown in, those that need a later one to be decoded (B), as most
// H.264 does, a copy into an MP4 would show them in the stored one. Whether one of the
// first 250 is such a one.
async function reordered(input) {
  try {
    return /^\d/m.test(await framecrc(["-v", "error", ...input, "-map", "0:V:0", "-vf", "trim=end_frame=250,select='eq(pict_type,B)'", "-frames:v", "1"]));
  } catch (err) {
    if (err.unstarted || err.stopped) throw err;
    return false;
  }
}
// The refusal of such a one, with the command of a copy.
async function untimed(name, input, codec) {
  const [{ sounds }, how] = await Promise.all([beside(input), storedAs(input, codec)]);
  const { copy } = playersOf({ name, format: "avi", codec, sounds: sounds.map((one) => one.codec), channels: sounds.length ? sounds[0].channels : 0, ...how });
  const made = copy ? commandOf(name, copy) : "";
  const called = !made || ownName(name) ? "" : `, with the video's own name in place of ${/ -i (\S+)/.exec(made)[1]}`;
  return new Error(`${name} stores frames in another order than they are shown in, and an AVI says of none when it is shown, so a copy of them would play out of order: give --video a copy in an MP4${made ? `. In its folder, this makes one${called}: ${made}` : ""}`);
}

// What --length takes, in seconds: 1 second to an hour. musicfit.js checks
// it with the numbers written out, and a test holds these to those.
const LENGTH_LEAST = 1;
const LENGTH_MOST = 3600;

// Refuses a video that is not `length` long to a frame of it: the sound
// is cut or padded to the picture only within that frame. `fps` is the
// rate frames count at here. The length it offers is the one --length
// takes nearest the video's, written to 3 places, or to 6 where 3 land
// more than a frame off, as they can past 2000 fps. It is offered only
// when `near` takes it, the very test a run given it meets, so that run
// takes it. When neither is near, the video is more than a frame past the
// hour or under a second, where no length --length takes comes within a
// frame of it, and it is refused for that. The video is named in quotes,
// on one line (see quoted() in audio.js), apart from the length to give.
// `sound` is where its own sound ends, given where the video can run to there
// too (see runsOn() in sounds.js), else 0.
const within = (info, length) => Math.abs(info.seconds - length) <= 1 / info.fps + 1e-6;
function fits(info, length, fps, sound = 0) {
  const near = (seconds) => within(info, seconds);
  if (near(length)) return;
  const counted = info.constant && !info.stands ? ` (${info.frames} frames at ${fpsText(info.fps)} fps)` : "";
  const give = Math.min(Math.max(info.seconds, LENGTH_LEAST), LENGTH_MOST);
  const offer = [num(give, 3), num(give, 6)].find((text) => near(Number(text)));
  if (offer === undefined) {
    const long = `${quoted(info.name)} is ${beyond(info.seconds, give)} s long${counted}`;
    if (info.seconds > LENGTH_MOST) throw new Error(`${long}, longer than the hour --length takes at most: give --video a cut of an hour or less`);
    throw new Error(`${long}, shorter than the 1 second --length takes at least, so musicfit makes no fit under it`);
  }
  throw new Error(`${quoted(info.name)} is ${info.seconds.toFixed(2)} s long${counted} and --length is ${length.toFixed(2)} s: give --length ${offer}${inFrames(info, fps, near)}${sound ? `, or ${num(sound, 3)}, where its own sound ends` : ""}`);
}

// The video's length beside the end of what --length takes that it is
// refused for passing: to 2 places as the other sentences give it, or to 3
// or 6 where fewer would read as that end itself. Past 200 fps a frame is
// under half a hundredth of a second, and past 2000 fps under half a
// thousandth, so 2 or 3 places can round the length to the end; a video
// refused this way passes the end by more than a frame and a millionth of
// a second, which 6 places always show.
function beyond(seconds, end) {
  return [seconds.toFixed(2), seconds.toFixed(3)].find((text) => Number(text) !== end) || seconds.toFixed(6);
}

// The video's own count of frames as a --length as well, ", or 350f": only
// at a steady rate, where a count names one moment, and only when a run
// given it takes it. That run reads the count at the rate this run counts
// frames at, `fps`, as a length --length takes that has to be `near` the
// video. A count is never offered at another rate with an --fps of its
// own: a run given it would read its --hit, --drop and --fade in frames at
// that rate too, and move them; the length in seconds serves a run at any
// rate. With no --fps a run counts at the video's rate as fpsText writes
// it, to three places: at 57000/1001 fps, 56.943, where the video's 204995
// frames read as more than an hour though it is shorter.
function inFrames(info, fps, near) {
  if (!info.constant || info.stands) return "";
  const length = info.frames / fps;
  return length >= LENGTH_LEAST && length <= LENGTH_MOST && near(length) ? `, or ${info.frames}f` : "";
}

// How far past the end of the fit a sound read on the video's timeline is
// read, in seconds: far enough to tell that it runs on past the end, and by
// how much up to more than a second, and no further (see decode() in
// audio.js).
const PAST = 2;

// How far such a sound runs past the end, `over` seconds of it read there,
// in words: as many seconds while they stop short of where the read stops,
// else more than a second.
const pastEnd = (over) => (over < PAST - 0.5 ? `${over.toFixed(2)} s` : "more than a second");

// The sound as AAC in an .m4a of its own, to be measured as a player hears
// it before the picture is copied over it once. At 256 kb/s: at 192 the
// encoder's noise around a sharp sound lifted the true peak by up to 1.1 dB
// in two launch films, and by another amount each time the sound was
// encoded again, up to 2.4 dB, so a sound limited further could come out
// higher; at 256 it lifted it by half a dB at most but once, by 1 dB. With
// ffmpeg's fast coder, the default of ffmpeg 4.4, on every ffmpeg: twoloop,
// the default of ffmpeg 5.0 and newer and there in 4.4 too, lifted the true
// peak of a loud fit held to -1 dBTP to +3.3 dBTP on 4.4 and 8 alike, and
// limiting it again to take that off took loudness with it. Both versions
// know the coder by this name. Without intensity stereo (-aac_is 0), which
// gives both sides one sound over 6.1 kHz, each at its own loudness: a loud
// noise nearly the same on both sides came out up to 2.3 dB over the true peak
// it was held to with it, and under that peak without. 24 fits of eight
// tracks on ffmpeg 8 took 35 encodings without it and 43 with it, one of
// those left at +2.2 dBTP. On the eight tracks the coder's error in the whole
// sound is 8 dB lower without it, and 3 dB higher under 6.1 kHz, where it
// stays 36 dB under the sound. The files keep their size. It is not better on
// every sound: of 24 fits of eight tracks made for the tests, at -8, -9 and
// -11 LUFS, 6 were left over -1 dBTP with intensity stereo and 4 without it,
// two of those 4 at -1.1 and -1.2 dBTP with it.
// Written, as it is read back, by its name from its own folder (room() in
// out.js).
async function encodeAac(samples, file) {
  const name = path.basename(file);
  await run(["-v", "error", "-f", "f32le", "-ar", String(RATE), "-ac", "2", "-i", "pipe:0", "-c:a", "aac", "-aac_coder", "fast", "-aac_is", "0", "-b:a", "256k", "-n", name], samples, { writes: name, cwd: path.dirname(file) });
}

// The video's picture, copied packet for packet, over `sound` (an .m4a),
// copied too, in an MP4 that plays as it downloads. The picture is moved
// by `start`, so its first frame is at 0 with the sound. `comment` replaces
// the video's own comment tag, so a mark another tool left there
// (voiceoverfit marks its files so) is not carried over to a file it did
// not make, and no other tag of the video's, its chapters or its timecode
// go along: they are the user's, or whoever's who made it, and the file goes
// out to people. How its picture is turned to be shown is no tag, and stays;
// a tag that said so turned the picture on ffmpeg 4.4 alone. HEVC is tagged
// hvc1, the tag QuickTime, Safari and iOS play.
// The run's own files are read by their names, from their own folder, as
// the name of the out folder is the user's (see measureFile() in audio.js).
// A last frame that `stands` by the video's length alone (see probe()) ends
// in an MP4 with the time its own packet gives it, so that the picture ended
// before the sound: the copy says there that it stands until `seconds`, with
// the times of every packet named beside it, as setts by itself puts a packet's
// decoding time in the place of the time it is shown at. ffmpeg 4.4's setts sets
// no length: the picture then ends before the sound, and Chrome holds its last
// frame until the sound is over. A last frame that stands for no time at all in the
// video (`brief`, see probe()) is given the time to its end so too. ffmpeg 4.4 writes
// it as one that no player shows, but reads it back from there with a frame's
// length, which a second copy then keeps.
// A packet whose own length goes `over` the video's end (see probe()) is given
// the time to that end the same way, as the file would say that its picture
// stands there for seconds after the sound: `over` is how long the last one stands, and
// the file's last packet, where that is another one, then lasts no longer either, as
// whoever reads the file next takes the last picture's length from it.
// An editor can cut a video to its end without coding it again: the file still
// holds the pictures `past` that end, and hides them. ffmpeg copies all of them,
// and before its version 9 they were shown again, so the copy ends where the
// video does, and its sound. The few that its last pictures are decoded from
// come along. It gives back whether the last picture stands to the end in the file.
async function mux(file, sound, out, { picture, comment, start, stands = null, brief = null, over = 0, seconds, past = [] }) {
  const tag = picture === "hevc" ? ["-tag:v", "hvc1"] : [];
  const cut = past.some((at) => at >= seconds) ? ["-t", seconds.toFixed(6)] : [];
  const copy = (more, from = ["-copyts", "-itsoffset", (-start).toFixed(6), ...opening(file).input]) => run(["-v", "error", ...from, "-f", "mov", "-i", path.basename(sound), "-map", "0:V:0", "-map", "1:a:0", "-c", "copy", ...more, ...cut, ...tag, "-map_metadata", "-1", "-map_metadata:s", "-1", "-map_chapters", "-1", "-metadata", `comment=${comment}`, "-movflags", "+faststart", "-n", where(out)], null, { writes: where(out), cwd: path.dirname(sound) });
  const tail = stands ? stands.frame : brief;
  const which = tail !== null ? `eq(N,${tail})` : over ? `lt(PTS*TB,${seconds})*gt((PTS+DURATION)*TB,${seconds})` : "";
  const rest = over && !stands ? `if(eq(NEXT_DTS,NOPTS),min(DURATION,${over.toFixed(6)}/TB),DURATION)` : "DURATION";
  const holds = which && ["-bsf:v", `setts=pts=PTS:dts=DTS:duration='if(${which},${seconds}/TB-PTS,${rest})'`];
  const held = holds && (await copy(holds).then(() => true, (err) => {
    if (err.stopped || err.unstarted) throw err;
    fs.rmSync(where(out), { force: true });
    return false;
  }));
  if (!held) await copy([]);
  if (!held && brief !== null) {
    const first = path.join(path.dirname(sound), "video.first.mp4");
    fs.renameSync(where(out), first);
    await copy([], ["-f", "mov", "-i", path.basename(first)]);
    fs.rmSync(first);
  }
  // Read back, every packet of it, before the run may put it in place: an
  // MP4 whose index did not get written is no video, whatever ffmpeg said.
  let why = null;
  const name = path.basename(out);
  try {
    const { said } = await run(["-v", "error", "-f", "mov", "-i", name, "-map", "0", "-c", "copy", "-f", "null", "-"], null, { cwd: path.dirname(out) });
    if (damaged(ownLines(said, name))) why = "it is cut short";
  } catch (err) {
    if (err.stopped || err.unstarted) throw err;
    why = reason(unnamed(err.said || "", name), err.exit);
  }
  if (why) throw new Error(`The video.mp4 this run wrote cannot be read back (${why}), so it was not put in place`);
  return Boolean(held) || !stands;
}

module.exports = { probe, beside, channelsIn, lengthIn, unread, fits, within, pastEnd, encodeAac, mux, mark, fpsText, PAST, LENGTH_LEAST, LENGTH_MOST };
