"use strict";

// What tells that ffmpeg could not read a file, or read only part of it,
// shared by the read of a video (probe() in video.js) and of a sound
// (decode() in audio.js): ffmpeg's own lines, never a file's name or its
// tags, and for an MP4, a MOV or one of their kin the file's own boxes,
// which read the same whatever the version of ffmpeg.

const fs = require("node:fs");

// What ffmpeg prints while it reads a file that is cut short or has a
// broken packet: a packet cut off at the end, an MP4's samples past the end
// of the file, a Matroska or WebM file that stops in the middle.
const DAMAGED = [
  /^\[[^\]\n]+\] (?:Packet corrupt\b|File ended prematurely\b|stream \d+, offset 0x[0-9a-f]+: partial file\b|corrupt input packet in stream \d+)/m,
  // ffmpeg 4.4 starts this one with the file's name, which ownLines() takes
  // out.
  /^: corrupt input packet in stream \d+\s*$/m,
];
const damaged = (lines) => DAMAGED.some((line) => line.test(lines));

// What ffmpeg's mov demuxer, which reads MP4, MOV, M4A, 3GP and their kin,
// says of a file with no whole index: none found, or one that stops part
// way. FFmpeg 4.4 to 8 name the demuxer that says them, as
// "[mov,mp4,m4a,3gp,3g2,mj2 @ 0x...]", but FFmpeg 9 names every demuxer
// "[in#0 @ 0x...]" while it opens a file, and other demuxers may say "error
// reading header" too, so they count only for a file whose own boxes are an
// MP4's (see boxes()).
const NO_MOOV = /^\[[^\]\n]+\] moov atom not found\r?$/m;
const NO_HEADER = /^\[[^\]\n]+\] error reading header\r?$/m;

// The kinds of box ffmpeg takes a file for an MP4, a MOV or one of their kin
// by when it guesses what a file is.
const MP4_BOXES = new Set(["ftyp", "moov", "mdat", "pnot", "udta", "wide", "ediw", "free", "junk", "pict", "skip", "uuid", "prfl"]);

// The brands of a HEIF file, which holds pictures, as AVIF and HEIC do.
const HEIF = new Set(["mif1", "msf1", "avif", "avis", "heic", "heix"]);

// The most boxes read at the top of a file or in its moov: an MP4 has a
// handful at its top, and a fragmented one two more for each fragment, all
// after its moov.
const MOST = 10000;

// The top-level boxes of the file at `at`, read as ffmpeg reads them: past
// any ID3v2 tags at its start, which ffmpeg passes over, a run of boxes,
// each its size in 4 bytes, or in 8 more when that is 1, or to the end of
// the file when it is 0, and its kind in 4. They tell whether the file is
// an MP4, a MOV or one of their kin (mp4), by a kind of MP4_BOXES among the
// boxes in its first MiB, as ffmpeg takes a file for one; whether it starts
// with an ID3v2 tag (tagged); whether its moov box, which holds the index,
// is "whole" or "cut" (index), cut when it runs past the end of the file,
// as when a recording or a download stopped inside it, unless all it lacks
// is part of its last box, a udta, which holds the file's tags, and null
// when there is none; whether, with no moov, it has an mdat box, the
// picture and the sound an index would give the places of (data); and
// whether it is a HEIF picture, as AVIF and HEIC are (picture), by the
// brands of its ftyp box, with a meta box and no moov. Only what the
// file's size says it holds is read, and it is opened without waiting, as a
// named pipe would make it: a pipe, a device or a folder, which states no
// size or cannot be read, tells nothing.
function boxes(at) {
  const { O_RDONLY, O_NONBLOCK = 0 } = fs.constants;
  let fd;
  try {
    fd = fs.openSync(at, O_RDONLY | O_NONBLOCK);
  } catch {
    return { ...NO_BOXES };
  }
  try {
    return boxesIn(fd);
  } finally {
    fs.closeSync(fd);
  }
}

// The same of a file open as `fd`.
const NO_BOXES = { mp4: false, tagged: false, index: null, data: false, picture: false };
function boxesIn(fd) {
  const layout = { ...NO_BOXES };
  try {
    const end = fs.fstatSync(fd).size;
    const head = Buffer.alloc(16);
    const read = (from) => fs.readSync(fd, head, 0, head.length, from);
    let pos = 0;
    // An ID3v2 tag: "ID3", its version in 2 bytes, neither of them 0xff,
    // its flags in 1, its size in 4 bytes of 7 bits each, and 10 bytes more
    // when its flags give it a footer.
    while (read(pos) >= 10 && head.toString("latin1", 0, 3) === "ID3" && head[3] !== 0xff && head[4] !== 0xff && [6, 7, 8, 9].every((k) => head[k] < 0x80)) {
      layout.tagged = true;
      pos += 10 + ((head[6] << 21) | (head[7] << 14) | (head[8] << 7) | head[9]) + (head[5] & 0x10 ? 10 : 0);
    }
    let heif = false;
    let meta = false;
    for (let n = 0; n < MOST && pos + 8 <= end; n++) {
      const got = read(pos);
      const kind = head.toString("latin1", 4, 8);
      let size = head.readUInt32BE(0);
      let header = 8;
      if (size === 1) {
        header = 16;
        size = got < 16 ? Infinity : Number(head.readBigUInt64BE(8));
      } else if (size === 0) size = end - pos;
      if (size < header) break;
      if (pos < 1 << 20 && MP4_BOXES.has(kind)) layout.mp4 = true;
      if (kind === "ftyp") heif = brands(fd, pos + header, Math.min(pos + size, end)).some((brand) => HEIF.has(brand));
      if (kind === "meta") meta = true;
      if (kind === "mdat") layout.data = true;
      if (kind === "moov") {
        layout.index = pos + size <= end || onlyTags(fd, pos + header, pos + size, end) ? "whole" : "cut";
        break;
      }
      pos += size;
    }
    layout.picture = layout.mp4 && heif && meta && layout.index === null;
    if (!layout.mp4 || layout.index !== null) layout.data = false;
    if (!layout.mp4) layout.index = null;
  } catch {
    // What was read before it says what it can.
  }
  return layout;
}

// The brands an ftyp box from `from` to `to` names: its major brand, and
// after its minor version the brands it is compatible with.
function brands(fd, from, to) {
  const body = Buffer.alloc(Math.max(0, Math.min(to - from, 256)));
  const got = fs.readSync(fd, body, 0, body.length, from);
  const names = [];
  for (let i = 0; i + 4 <= got; i += 4) if (i !== 4) names.push(body.toString("latin1", i, i + 4));
  return names;
}

// Whether all a moov that runs past the end of the file, at `end`, lacks is
// part of its last box, a udta, which holds the file's tags: its boxes from
// `from` are whole up to a udta that the file ends in, and that udta would
// end where the moov would, at `last`.
function onlyTags(fd, from, last, end) {
  const head = Buffer.alloc(8);
  let pos = from;
  for (let n = 0; n < MOST && pos + 8 <= end; n++) {
    fs.readSync(fd, head, 0, head.length, pos);
    const size = head.readUInt32BE(0);
    if (size < 8) return false;
    if (pos + size > end) return head.toString("latin1", 4, 8) === "udta" && pos + size === last;
    pos += size;
  }
  return false;
}

// ffmpeg is started with its colors on (inColor()), which it else gives a
// terminal alone, and as in a terminal of 16 colors, as it writes other
// codes for one of 256: every message it prints at -v warning or -v error
// then starts with a color code, and the "[name @ 0x...] " before one has a
// color of its own. No word of a file or of a name it prints in a message
// can hold such a code, as it prints an escape character in them as a ?. So
// a line break in a file's tag, in the kind it gives for itself or its
// picture, or in the path it names, starts a line with no code, where that
// line read as
// one of ffmpeg's own and had a whole file refused as cut short.
const COLOR = /\x1b\[[\d;]*m/g;
const COLORED = /^(?:\x1b\[0m)?\x1b\[\d;3\dm/m;
const OWN = /^(?:\x1b\[0m)?(?:(?:\x1b\[\d;3\dm\[[^\x1b\]]*\] \x1b\[0m)+|\x1b\[\d;3\dm(?!\[))/;
const FAILURE = /\x1b\[[14];31m/;
const inColor = (env) => {
  const colored = { ...env, AV_LOG_FORCE_COLOR: "1", TERM: "dumb" };
  for (const name of ["AV_LOG_FORCE_NOCOLOR", "AV_LOG_FORCE_256COLOR", "NO_COLOR"]) delete colored[name];
  return colored;
};
// What ffmpeg printed, `said`, without its colors.
const plain = (said) => String(said).replace(COLOR, "");
// Whether it says that something failed, by the color of an error; with no
// color in it, as from a program in ffmpeg's place that hands none on,
// whether it says anything.
const failure = (said) => (COLORED.test(said) ? FAILURE : /\S/).test(said);

// ffmpeg's own lines in what it printed, `said`, for a file it was given as
// `at`, if any, without their colors and with that name taken out, as
// ffmpeg prints it, a control character in it as a ?, or `mark` in its
// place. With no color in what it printed, the ones that start at the left
// edge: the streams and the tags ffmpeg lists are indented. A line ends with \n
// alone: a carriage return in one, but for the one before that \n on Windows, or
// a line separator of Unicode is of a word of the file's, as the kind it gives
// for itself, and stands as a ?. What reads these lines takes each of them for a
// line's end too (^ and $ with the m flag), and a whole video whose kind held
// one, and then the words of a cut file, was refused as cut short.
function ownLines(said, at = "", mark = "") {
  const own = COLORED.test(said) ? OWN : /^(?!\s)/;
  const name = at.replace(/[\x01-\x07\x0e-\x1f]/g, "?");
  return (name ? said.split(name).join(mark) : said)
    .split("\n")
    .filter((line) => own.test(line))
    .map((line) => plain(line).replace(/\r(?!$)|[\u2028\u2029]/g, "?"))
    .join("\n");
}

// Whether ffmpeg's own lines say that a stream asked for is not there.
const NO_STREAM = /^(?:\[[^\]\n]+\] )?Stream map '[^'\n]*' matches no streams\b/m;
const noStream = (own) => NO_STREAM.test(own);

// What ffmpeg's lines for a file with no whole index, on its own lines
// `own`, say of the file its boxes, `layout`, lay out (see boxes()): null
// when they are not there or the file is no MP4 or MOV; "picture" for a
// HEIF picture, which has no index at all; "cut" for a file whose index
// is there or whose data is, the picture and the sound an index would give
// the places of; else null too. A file with neither may be an MP4 cut
// before its data as well as a kind of file ffmpeg does not read whose
// boxes are an MP4's, as ffmpeg 4.4 takes a JPEG XL picture in its box
// for one and finds no moov in it, so ffmpeg's other words tell it.
function noIndex(own, layout) {
  if (!layout.mp4 || !(NO_MOOV.test(own) || NO_HEADER.test(own))) return null;
  if (layout.picture) return "picture";
  if (layout.index === null && !layout.data) return null;
  return "cut";
}

// The refusal of a file with no whole index, as noIndex() finds it.
const indexError = (file) => new Error(`Cannot read ${file}: it is cut short or damaged, so ffmpeg finds no index in it`);

// The refusal, before ffmpeg runs, of an MP4, a MOV or an M4A whose own
// boxes, `layout` (see boxes()), show it cannot be read whole: one whose
// index runs past the end of the file, as ffmpeg can read part of such a
// file and say nothing of it, and one whose whole index comes after an
// ID3v2 tag. Most such files give the places of their picture and sound
// counted from the first byte of the file the tag was put in front of:
// ffmpeg 4.4 and 8 pass over the tag and read every sample as many bytes
// early as the tag is long, and ffmpeg 9 finds no index behind the tag. A
// fragmented MP4 whose fragments count from themselves reads right on 4.4
// and 8, and is refused all the same, as telling it apart would take
// reading every fragment. null when the boxes show neither.
function refusedByBoxes(file, layout) {
  if (layout.index === "cut") return indexError(file);
  if (layout.tagged && layout.index === "whole") return new Error(`Cannot read ${file}: it starts with an ID3v2 tag, and ffmpeg can read an MP4, a MOV or an M4A behind one from the wrong place, or not at all: give a copy of it without the tag`);
  return null;
}

// The refusal of a file that starts as one of a kind musicfit reads (see
// tell() in media.js) and in which ffmpeg finds no data it can read: it says
// so of a form of that kind it does not read, and of a file cut short or
// damaged after its first bytes alike.
const noData = (file) => new Error(`Cannot read ${file}: it is not a kind of file ffmpeg reads, or it is cut short or damaged`);

// Whether ffmpeg says it could not open the file it was given as `at`:
// ffmpeg 6.1 and newer name it in "Error opening input file <file>.", and
// 4.4 to 6.0 start the line that says why with it.
const unopened = (said, at) => /^(?:Error opening input file \0\.|\0: )/m.test(ownLines(said, at, "\0"));

// ffmpeg's own lines with the name `at` taken out, also where 4.4 to 6.0
// start a line with it, so that the line that says why names no path.
const unnamed = (said, at) => ownLines(said, at, "\0").replace(/\0(?:: )?/g, "");

module.exports = { DAMAGED, damaged, boxes, boxesIn, inColor, plain, failure, ownLines, noStream, noIndex, indexError, refusedByBoxes, noData, unopened, unnamed };
