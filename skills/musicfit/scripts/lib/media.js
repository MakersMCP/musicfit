"use strict";

// What kind of file the track, the voice or the video is, told by its own
// first bytes before ffmpeg opens it, against one table of the formats
// musicfit reads (TABLE), so that every call that opens it names the format
// with -f (see opening() in audio.js). Left to guess, ffmpeg goes by names
// and by contents that open other files: a name with % in it, or one that
// ends in .y, is read by its image2 demuxer as a numbered series, a glob or
// the planes beside it, and an HLS playlist, a DASH manifest or an ffconcat
// list saved as track.mp3 has it open the files it names, whose sound and
// picture then stood in fitted.wav and video.mp4. Given -f, it reads the
// file with that one demuxer, and none in the table opens a file but the one
// it is given, so neither the name nor what is in the file, nor another file
// put in its place meanwhile, reaches one. The rule and the tests are the
// MakersMCP kits' (kit lessons 2.10, 2.11 and 2.32), as voiceoverfit has
// them.

const fs = require("node:fs");
const { notFile, SHORT } = require("./errors");
const { boxesIn } = require("./unread");

// How much of a file is read after its ID3v2 tags to tell its format: each
// row of the table finds its marks in the first few hundred bytes, and the
// frames of an MPEG audio or an ADTS stream start in its first 64 KiB.
const HEAD = 128 * 1024;
// How many zero bytes may lie before an MPEG audio, ADTS or AC-3 stream's
// first frame, as a tagger can leave them after the tags; and how far in,
// after other bytes, the long run of frames may start that tells a stream
// recorded from its middle or cut at a byte (see framesAt()), as ffmpeg's
// demuxer looks as far for its first frame. An MXF may have as many bytes
// of another kind before its own start (LATER).
const SCAN = 64 * 1024;
// How many frames of one kind in a row tell such a stream.
const RUN = 32;
// How many ID3v2 tags in a row are passed.
const TAGS_MOST = 1000;
// How far into a file ffmpeg looks for what tells its kind: a list's mark
// can come after as much text as that (LISTS), and a stream's own start
// after as many other bytes (LATER).
const PROBED = 1024 * 1024;

const ascii = (b, at, text) => b.length >= at + text.length && b.toString("latin1", at, at + text.length) === text;
const bytes = (b, at, list) => b.length >= at + list.length && list.every((x, i) => b[at + i] === x);

// The length of the ID3v2 tag whose first 10 bytes are `head`, as ffmpeg
// tells one: "ID3", a version and a revision that are not 0xff, a size in
// four bytes of seven bits each, and 10 bytes more when its flags give it a
// footer. 0 for no such header.
function id3Length(head) {
  if (head.length < 10 || !ascii(head, 0, "ID3") || head[3] === 0xff || head[4] === 0xff) return 0;
  if ((head[6] | head[7] | head[8] | head[9]) & 0x80) return 0;
  return 10 + head[6] * 2 ** 21 + head[7] * 2 ** 14 + head[8] * 2 ** 7 + head[9] + (head[5] & 0x10 ? 10 : 0);
}

// MPEG audio: the length of the frame whose header starts at `at`, or 0
// where none does (a sync of 11 bits, a version and a layer that are not
// reserved, a bit rate that is neither free nor bad, a sample rate).
const MPA_RATES = [[11025, 12000, 8000], null, [22050, 24000, 16000], [44100, 48000, 32000]];
const MPA_KBPS = {
  "1-3": [0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448],
  "1-2": [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384],
  "1-1": [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  "2-3": [0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256],
  "2-2": [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
  "2-1": [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
};
function mpaFrame(b, at) {
  if (at + 4 > b.length || b[at] !== 0xff || (b[at + 1] & 0xe0) !== 0xe0) return 0;
  const version = (b[at + 1] >> 3) & 3;
  const layer = (b[at + 1] >> 1) & 3;
  const kbps = b[at + 2] >> 4;
  const rate = (b[at + 2] >> 2) & 3;
  if (version === 1 || layer === 0 || kbps === 0 || kbps === 15 || rate === 3) return 0;
  const hz = MPA_RATES[version][rate];
  const bits = MPA_KBPS[`${version === 3 ? 1 : 2}-${layer}`][kbps] * 1000;
  const padding = (b[at + 2] >> 1) & 1;
  if (layer === 3) return (Math.floor((12 * bits) / hz) + padding) * 4;
  return Math.floor(((layer === 1 && version !== 3 ? 72 : 144) * bits) / hz) + padding;
}

// ADTS AAC: the length of the frame whose header starts at `at`, or 0 (a
// sync of 12 bits, layer 0, a sample rate of the table, a length past the
// header).
function adtsFrame(b, at) {
  if (at + 7 > b.length || b[at] !== 0xff || (b[at + 1] & 0xf6) !== 0xf0 || ((b[at + 2] >> 2) & 15) > 12) return 0;
  const length = ((b[at + 3] & 3) << 11) | (b[at + 4] << 3) | (b[at + 5] >> 5);
  return length >= 7 ? length : 0;
}

// AC-3 and E-AC-3: the length of the frame whose header starts at `at`, or
// 0 (a sync of 16 bits, a sample rate and a size of the table, or E-AC-3's
// size as it is), and which of the two it is, by its version. Two frames are
// one stream's by their sample rate and version (see mpaKind).
const AC3_KBPS = [32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384, 448, 512, 576, 640];
const enhanced = (b, at) => b[at + 5] >> 3 > 10;
const ac3Kind = (b, at) => ((b[at + 4] & 0xc0) << 8) | (b[at + 5] & 0xf8);
function ac3Frame(b, at) {
  if (at + 6 > b.length || b[at] !== 0x0b || b[at + 1] !== 0x77 || b[at + 5] >> 3 > 16) return 0;
  if (enhanced(b, at)) return ((((b[at + 2] & 7) << 8) | b[at + 3]) + 1) * 2;
  const rate = b[at + 4] >> 6;
  const size = b[at + 4] & 63;
  if (rate === 3 || size > 37) return 0;
  const kbps = AC3_KBPS[size >> 1];
  return 2 * (rate === 0 ? 2 * kbps : rate === 2 ? 3 * kbps : Math.floor((kbps * 320) / 147) + (size & 1));
}

// Three frames one after another from `at`, or fewer that end the file.
function chained(b, at, frame, rest) {
  let p = at;
  for (let n = 0; n < 3; n++) {
    const length = frame(b, p);
    if (!length) return false;
    p += length;
    if (p === rest) return true;
  }
  return true;
}

// What makes two frames one stream's: an MPEG audio frame's version, layer,
// sample rate, channel mode and flags, as ffmpeg's demuxer takes them, and
// an ADTS frame's version, layer, profile, sample rate and channels.
const mpaKind = (b, at) => (b.readUInt32BE(at) & 0xfffe0ccf) >>> 0;
const adtsKind = (b, at) => ((b[at + 1] & 0x0f) << 16) | ((b[at + 2] & 0xfd) << 8) | (b[at + 3] & 0xc0);

// How many frames of the kind of the one at `at` follow one another from it
// (`n`, up to RUN), and whether they run to the file's end, `rest` bytes
// from the start of `b`, or past the end of `b` where it holds less of the
// file (`whole`): no frame is over 8 KiB, so such a run holds 8 frames or
// more over the 64 KiB from SCAN to the end of `b`.
function runOf(b, at, frame, kind, rest) {
  const k = kind(b, at);
  let n = 0;
  for (let p = at; ; ) {
    if (p + 8 > b.length && b.length < rest) return { n, whole: true };
    const length = frame(b, p);
    if (!length || kind(b, p) !== k) return { n, whole: false };
    n++;
    p += length;
    if (p === rest) return { n, whole: true };
    if (n >= RUN) return { n, whole: false };
  }
}

// Where such frames start (`at`): at the first byte after the tags, or after
// zero bytes up to SCAN, three frames in a row or fewer that end the file
// ({ lead: 0 }); or, where other bytes come first, as in a stream recorded
// from its middle or cut at a byte, where RUN frames of one kind follow one
// another from a place within SCAN, or as many as end the file, with `lead`
// the bytes before the first frames of that kind (see firstOf()); else null.
// Every read starts at the first frame: ffmpeg looks right where it starts
// for what LAME says there of its own delay, and takes the sound without it
// after zero bytes. Three frames after other bytes tell nothing: they turn up
// in other formats too.
function framesAt(b, frame, kind, rest) {
  const end = Math.min(SCAN, b.length - 4);
  let p = 0;
  while (p <= end && b[p] === 0) p++;
  if (p <= end && chained(b, p, frame, rest)) return { lead: 0, at: p };
  for (let q = 0; q <= end; q++) {
    if (!frame(b, q)) continue;
    const run = runOf(b, q, frame, kind, rest);
    if (run.n < RUN && !run.whole) continue;
    const first = firstOf(b, frame, kind, rest, kind(b, q), q);
    return { lead: first, at: first };
  }
  return null;
}

// AC-3 or, with `plus`, E-AC-3, by such frames.
function dolby(b, rest, plus) {
  const found = framesAt(b, ac3Frame, ac3Kind, rest);
  return found && enhanced(b, found.at) === plus ? found : null;
}

// Where the read of a stream told by its long run at `upTo` starts: at the
// first frame of the earliest run of three or more frames of that run's
// kind (`k`), as the frames before the long run are the file's sound too,
// broken off by damage or by more bytes between.
function firstOf(b, frame, kind, rest, k, upTo) {
  for (let p = 0; p < upTo; p++) {
    if (!frame(b, p) || kind(b, p) !== k) continue;
    if (runOf(b, p, frame, kind, rest).n >= 3) return p;
  }
  return upTo;
}

// MPEG-TS: packets in a row, each starting with its sync byte and saying that
// it holds something or that it is a null packet, in packets of 188 bytes, 192
// (M2TS) or 204. Five of them from the first packet on; with `within`, from a
// place in the first `within` bytes, sixteen, or five that end the file, `rest`
// bytes long, and one of them at least goes on with what an earlier one
// started: many a long text holds a letter G that far apart a few times over,
// and a page of even lines does so often, each with a letter behind it.
function transport(b, within, rest) {
  const starts = (at) => b[at] === 0x47 && ((b[at + 3] & 0x30) !== 0 || ((b[at + 1] & 0x1f) === 0x1f && b[at + 2] === 0xff));
  const most = within ? 16 : 5;
  const goesOn = (at, n, size) => Array.from({ length: n }, (_, k) => b[at + k * size + 1]).some((second) => second < 0x20);
  for (const size of [188, 192, 204]) {
    for (let at = 0; at < (within || size) && at + 4 * size + 3 < b.length; at++) {
      let n = 0;
      while (n < most && starts(at + n * size)) n++;
      if ((n === most || (n >= 5 && at + n * size + 3 >= rest)) && (!within || goesOn(at, n, size))) return true;
    }
  }
  return false;
}

// MPEG-PS: the length of the pack header, the system header or the packet
// that starts at `at`, or 0 where none does.
function programUnit(b, at) {
  if (at + 14 > b.length || b[at] || b[at + 1] || b[at + 2] !== 1 || b[at + 3] < 0xba) return 0;
  if (b[at + 3] !== 0xba) return 6 + b.readUInt16BE(at + 4);
  if ((b[at + 4] & 0xc0) === 0x40) return 14 + (b[at + 13] & 7);
  return (b[at + 4] & 0xf0) === 0x20 ? 12 : 0;
}
// Whether three of them follow one another from a place in `b`, or fewer
// that end the file; or a pack and a packet do in each of three sectors of a
// Video CD, SECTOR bytes from one to the next, copied off the disc with each
// sector's own bytes about them.
const SECTOR = 2352;
function program(b, rest) {
  const inSector = (at) => {
    const pack = b[at + 3] === 0xba ? programUnit(b, at) : 0;
    return pack > 0 && programUnit(b, at + pack) > 0;
  };
  for (let at = 0; at < b.length; at++) if (programUnit(b, at) && (chained(b, at, programUnit, rest) || [0, 1, 2].every((n) => inSector(at + n * SECTOR)))) return true;
  return false;
}

// A DV whose first frame is cut, by the header each of its sequences of
// 12,000 bytes starts with, five of them in a row.
function sequences(b) {
  const header = (at) => b[at] === 0x1f && (b[at + 1] & 0x07) === 0x07 && b[at + 2] === 0 && (b[at + 3] & 0x7f) === 0x3f;
  for (let at = 0; at <= 12000; at++) if ([0, 1, 2, 3, 4].every((n) => header(at + n * 12000))) return true;
  return false;
}

// Matroska and WebM: an EBML header whose document type, its element
// 0x4282, is one of the two, or that is whole and gives none. Any other type
// is no file of theirs, and ffmpeg prints it as it stands in the file.
function matroska(b) {
  if (!bytes(b, 0, [0x1a, 0x45, 0xdf, 0xa3])) return false;
  // A size of 1 to 8 bytes, whose first bit set says how many.
  const size = (at) => {
    const width = Math.clz32(b[at]) - 23;
    if (at >= b.length || width > 8 || at + width > b.length) return null;
    let n = b[at] & (0xff >> width);
    for (let i = 1; i < width; i++) n = n * 256 + b[at + i];
    return { n, end: at + width };
  };
  const header = size(4);
  if (!header) return false;
  const end = Math.min(b.length, header.end + header.n);
  for (let at = header.end; at < end; ) {
    // An element's id takes 1 to 4 bytes, by its first bit set too.
    const id = Math.clz32(b[at]) - 23;
    const held = id <= 4 ? size(at + id) : null;
    if (!held) return false;
    if (id === 2 && b[at] === 0x42 && b[at + 1] === 0x82) return ["matroska", "webm"].includes(b.toString("latin1", held.end, held.end + held.n).replace(/\0+$/, ""));
    at = held.end + held.n;
  }
  return header.end + header.n <= b.length;
}

// An animated PNG: a PNG with an acTL chunk before its first IDAT.
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
function animated(b) {
  if (!bytes(b, 0, PNG)) return false;
  for (let at = 8; at + 8 <= b.length; at += 12 + b.readUInt32BE(at)) {
    if (ascii(b, at + 4, "acTL")) return true;
    if (ascii(b, at + 4, "IDAT")) return false;
  }
  return false;
}

// A MOV that holds an MPEG-PS as its one track, as QuickTime wrapped an
// MPEG-1 film, told as ffmpeg tells one, by its media handler: ffmpeg's MOV
// demuxer takes pieces of that stream for pictures, and its MPEG-PS one
// finds the stream in the file.
const PACKED = Buffer.from("mhlrMPEG");
function packed(b, rest, fd) {
  const at = b.indexOf(PACKED);
  return at >= 8 && ascii(b, at - 8, "hdlr") && boxesIn(fd).mp4;
}

const ASF = [0x30, 0x26, 0xb2, 0x75, 0x8e, 0x66, 0xcf, 0x11, 0xa6, 0xd9, 0x00, 0xaa, 0x00, 0x62, 0xce, 0x6c];
const W64_RIFF = [0x72, 0x69, 0x66, 0x66, 0x2e, 0x91, 0xcf, 0x11, 0xa5, 0xd6, 0x28, 0xdb, 0x04, 0xc1, 0x00, 0x00];
const W64_WAVE = [0x77, 0x61, 0x76, 0x65, 0xf3, 0xac, 0xd3, 0x11, 0x8c, 0xd1, 0x00, 0xc0, 0x4f, 0x8e, 0xdb, 0x8a];
// The key of a header partition pack, which an MXF starts with.
const MXF = [0x06, 0x0e, 0x2b, 0x34, 0x02, 0x05, 0x01, 0x01, 0x0d, 0x01, 0x02, 0x01, 0x01, 0x02];
const MXF_KEY = Buffer.from(MXF);
// DTS: the sync word of its frames, in words of 16 bits or 14, each with
// either byte first.
const DTS = [
  [0x7f, 0xfe, 0x80, 0x01],
  [0xfe, 0x7f, 0x01, 0x80],
  [0x1f, 0xff, 0xe8, 0x00],
  [0xff, 0x1f, 0x00, 0xe8],
];

// The formats musicfit reads, each as the -f that names ffmpeg's demuxer
// for it and how its first bytes tell it: `b`, what follows the ID3v2 tags,
// `rest`, how many bytes of the file do, and `fd`, the file. MARKED are read
// first, in this order: the ones with a mark of their own at a fixed place,
// then an MP4 or a MOV by its boxes, as ffmpeg takes them (see boxesIn() in
// unread.js). The still pictures are told so that a run refuses them as
// such: their demuxers read the one file, as image2 does not.
const MARKED = [
  { format: "wav", test: (b) => ["RIFF", "RF64", "BW64"].some((mark) => ascii(b, 0, mark)) && ascii(b, 8, "WAVE") },
  { format: "w64", test: (b) => bytes(b, 0, W64_RIFF) && bytes(b, 24, W64_WAVE) },
  { format: "aiff", test: (b) => ascii(b, 0, "FORM") && (ascii(b, 8, "AIFF") || ascii(b, 8, "AIFC")) },
  { format: "caf", test: (b) => ascii(b, 0, "caff") && b.length >= 6 && b.readUInt16BE(4) === 1 },
  { format: "au", test: (b) => ascii(b, 0, ".snd") && b.length >= 8 && b.readUInt32BE(4) >= 24 },
  { format: "flac", test: (b) => ascii(b, 0, "fLaC") },
  { format: "ogg", test: (b) => ascii(b, 0, "OggS") && b[4] === 0 },
  { format: "wv", test: (b) => ascii(b, 0, "wvpk") },
  { format: "ape", test: (b) => ascii(b, 0, "MAC ") },
  { format: "tta", test: (b) => ascii(b, 0, "TTA1") },
  { format: "tak", test: (b) => ascii(b, 0, "tBaK") },
  { format: "mpc", test: (b) => ascii(b, 0, "MP+") && (b[3] === 0x07 || b[3] === 0x17) },
  { format: "mpc8", test: (b) => ascii(b, 0, "MPCK") },
  { format: "dsf", test: (b) => ascii(b, 0, "DSD ") && b.length >= 12 && b.readUInt32LE(4) === 28 && b.readUInt32LE(8) === 0 },
  // A DSDIFF, by the one demuxer that reads it and the Amiga's own kinds.
  { format: "iff", test: (b) => ascii(b, 0, "FRM8") && ascii(b, 12, "DSD ") },
  { format: "amr", test: (b) => ascii(b, 0, "#!AMR\n") || ascii(b, 0, "#!AMR-WB\n") },
  { format: "matroska", test: matroska },
  { format: "asf", test: (b) => bytes(b, 0, ASF) },
  { format: "avi", test: (b) => (ascii(b, 0, "RIFF") && ["AVI ", "AVIX", "AVI\x19", "AMV "].some((form) => ascii(b, 8, form))) || (ascii(b, 0, "ON2 ") && ascii(b, 8, "ON2f")) },
  { format: "flv", test: (b) => ascii(b, 0, "FLV") && b.length >= 9 && b[3] < 5 && b[5] === 0 && b.readUInt32BE(5) > 8 },
  { format: "mxf", test: (b) => bytes(b, 0, MXF) },
  { format: "dv", test: (b) => bytes(b, 0, [0x1f, 0x07, 0x00]) && (b[3] === 0x3f || b[3] === 0xbf) },
  { format: "ivf", test: (b) => ascii(b, 0, "DKIF") },
  { format: "apng", test: animated },
  { format: "gif", test: (b) => ascii(b, 0, "GIF87a") || ascii(b, 0, "GIF89a") },
  { format: "png_pipe", test: (b) => bytes(b, 0, PNG) },
  { format: "jpeg_pipe", test: (b) => bytes(b, 0, [0xff, 0xd8, 0xff]) },
  { format: "webp_pipe", test: (b) => ascii(b, 0, "RIFF") && ascii(b, 8, "WEBP") },
  { format: "bmp_pipe", test: (b) => ascii(b, 0, "BM") && b.length >= 18 && b.readUInt32LE(6) === 0 && b.readUInt32LE(14) >= 12 && b.readUInt32LE(14) <= 255 },
  { format: "tiff_pipe", test: (b) => bytes(b, 0, [0x49, 0x49, 0x2a, 0x00]) || bytes(b, 0, [0x4d, 0x4d, 0x00, 0x2a]) },
  // A Video CD's file, an MPEG-PS in the disc's sectors.
  { format: "mpeg", test: (b) => ascii(b, 0, "RIFF") && ascii(b, 8, "CDXA") },
  { format: "mpeg", test: packed },
  // A JPEG XL picture has boxes too, an ftyp among them.
  { format: "mov", test: (b, rest, fd) => !ascii(b, 4, "JXL ") && boxesIn(fd).mp4 },
];

// The streams, told by the packets or the frames that follow one another in
// them. The lists (LISTS) are looked for before them, as a long one can have
// lines that stand as far apart as an MPEG-TS has its packets, and not
// before MARKED, as a sound or a picture with no zero byte near its start
// can hold any few letters.
const STREAMS = [
  { format: "mpegts", test: (b) => transport(b) },
  { format: "mpeg", test: (b) => bytes(b, 0, [0x00, 0x00, 0x01, 0xba]) },
  { format: "truehd", test: (b) => bytes(b, 4, [0xf8, 0x72, 0x6f, 0xba]) },
  { format: "mlp", test: (b) => bytes(b, 4, [0xf8, 0x72, 0x6f, 0xbb]) },
  { format: "dts", test: (b) => DTS.some((sync) => bytes(b, 0, sync)) },
  { format: "ac3", test: (b, rest) => dolby(b, rest, false) },
  { format: "eac3", test: (b, rest) => dolby(b, rest, true) },
  { format: "mp3", test: (b, rest) => framesAt(b, mpaFrame, mpaKind, rest) },
  { format: "aac", test: (b, rest) => framesAt(b, adtsFrame, adtsKind, rest) },
];
const TABLE = [...MARKED, ...STREAMS];

// The formats of the table whose own start may lie up to PROBED bytes in, in
// a file told as none of it by its first bytes: a broadcast recorded from
// its middle, or cut, with a part of a packet or a recorder's own head
// first, an MXF with the run-in the format allows, up to SCAN bytes, and a
// DV that starts inside a frame. ffmpeg's demuxers find that start
// themselves.
const LATER = [
  { format: "mpegts", test: (b, rest) => transport(b, b.length, rest) },
  { format: "mpeg", test: program },
  { format: "mxf", test: (b) => b.subarray(0, SCAN + MXF.length).includes(MXF_KEY) },
  { format: "dv", test: sequences },
];

// The formats of sound and of video in the table, in words, as a refusal
// and the README name them.
const READS =
  "WAV, AIFF, CAF, AU, FLAC, MP3, AAC, Ogg, AC-3, DTS, TrueHD, WavPack, Monkey's Audio, True Audio, TAK, Musepack, DSF, DSDIFF, AMR, MP4, M4A, MOV, 3GP, Matroska, WebM, IVF, AVI, WMA, WMV, FLV, MPEG-TS, MPEG-PS, MXF and DV";

// Lists of other files or streams, each by the mark ffmpeg knows it by in
// the text before the file's first NUL byte, as far in as ffmpeg looks for
// it (PROBED). None is in the table, so none is ever opened as one: they are
// told so that the refusal can say what the file is, and what ffmpeg would
// do with it, and does not send someone to turn it into another kind with
// ffmpeg, which would open the files it names.
const LISTS = [
  [/^#EXTM3U/, "an HLS playlist"],
  [/^ffconcat version/, "an ffconcat list"],
  [/<MPD/i, "a DASH manifest"],
  [/<CompositionPlaylist/i, "an IMF composition"],
  [/(?:^|\n\r?)c=IN IP/, "an SDP description", "which has ffmpeg wait for a stream from the network"],
];

// Up to `length` bytes of a file from `at` on.
function readAt(fd, at, length) {
  const bytes = Buffer.alloc(length);
  let got = 0;
  for (let n; got < length && (n = fs.readSync(fd, bytes, got, length - got, at + got)); ) got += n;
  return bytes.subarray(0, got);
}

// A sound behind an ID3v2 tag whose size an old tagger wrote as a plain
// number, where the format has seven bits in each of its four bytes: read as
// those, the tag ends too early, in its cover, or is no tag at all, to
// ffmpeg too. Told only where the frames of an MP3 or an AAC start right
// where that number ends the tag, or after zero bytes from there on, all of
// which every read then passes.
function behindPlainTag(fd, size) {
  const head = readAt(fd, 0, 10);
  if (head.length < 10 || !ascii(head, 0, "ID3")) return null;
  const tag = 10 + head.readUInt32BE(6);
  if (tag >= size) return null;
  const b = readAt(fd, tag, HEAD);
  for (const [format, frame, kind] of [["mp3", mpaFrame, mpaKind], ["aac", adtsFrame, adtsKind]]) {
    const found = framesAt(b, frame, kind, size - tag);
    if (found && !found.lead) return { format, skip: tag + found.at };
  }
  return null;
}

// What the file open as `fd`, `size` bytes long, is by its first bytes:
// { format, skip }, `skip` the bytes every read passes before it, its ID3v2
// tags among them: ffmpeg 4.4 and 8 hand each demuxer the file past them, and
// 9 only a few, some of which then look for their start in the next 64 KiB
// alone, where a tag with a cover is longer. An MP4 or a MOV is read from the
// file's first byte, as it counts from there where its samples lie (see
// refusedByBoxes() in unread.js). { list }, the kind of list it is, in words;
// or null for none of the table.
function telling(fd, size) {
  let tag = 0;
  for (let n = 0; n < TAGS_MOST && tag < size; n++) {
    const length = id3Length(readAt(fd, tag, 10));
    if (!length) break;
    tag += length;
  }
  const head = readAt(fd, tag, HEAD);
  const among = (rows, b = head) => {
    for (const { format, test } of rows) {
      const found = test(b, size - tag, fd);
      if (found) return { format, skip: format === "mov" ? 0 : tag + (found.at || 0) };
    }
    return null;
  };
  const marked = among(MARKED);
  if (marked) return marked;
  const further = () => (head.length < HEAD ? head : readAt(fd, tag, PROBED));
  const start = head.includes(0) ? head : further();
  const nul = start.indexOf(0);
  const text = start.toString("latin1", 0, nul < 0 ? start.length : nul);
  const list = LISTS.find(([mark]) => mark.test(text));
  if (list) return { list: `${list[1]}, ${list[2] || "a list of other files for ffmpeg to open"}` };
  // Of a stream told by the tag's size as the format has it and one behind
  // that size as a plain number, the one that starts first is the file's: the
  // first frame LAME writes is of another kind than the next ones, which the
  // look further in finds behind it, and a size read as a plain number can end
  // on any later frame.
  const stream = among(STREAMS);
  const plain = behindPlainTag(fd, size);
  if (plain && !(stream && stream.skip <= plain.skip)) return plain;
  return stream || among(LATER, further());
}

// What the file `at`, a whole path, is (see telling()): { format, skip }.
// It is opened as a regular file, without waiting, as a named pipe with
// nothing writing to it would have it wait. One that is none, is empty, is a
// list of other files or is of no kind in the table is refused, named as
// `file`.
function tell(file, at) {
  const refused = (why) => new Error(`Cannot read ${file}: ${why}`);
  const { O_RDONLY, O_NONBLOCK = 0 } = fs.constants;
  let fd;
  try {
    fd = fs.openSync(at, O_RDONLY | O_NONBLOCK);
    const stat = fs.fstatSync(fd);
    if (stat.isDirectory()) throw refused("it is a folder");
    const kind = notFile(stat);
    if (kind) throw refused(`it is ${kind}, and musicfit reads files: save what it gives to one`);
    if (!stat.size) throw refused("it is empty");
    const told = telling(fd, stat.size);
    if (told && told.list) throw refused(`it is ${told.list}, and musicfit reads sound and video files: give it the recording itself`);
    if (!told) throw refused(`it is not a kind of file musicfit reads, or it is cut short or damaged. It reads ${READS}: turn any other into one of them first`);
    // Its demuxer goes back to the file's 28th byte, whatever it is told to pass.
    if (told.format === "dsf" && told.skip) throw refused("it starts with an ID3v2 tag, and ffmpeg reads no DSF behind one: give a copy of it without the tag");
    return told;
  } catch (err) {
    if (!err.code) throw err;
    if (["EMFILE", "ENFILE", "ENOMEM"].includes(err.code)) throw refused(`${SHORT[err.code]}.`);
    throw refused(err.code === "ENOENT" || err.code === "ENOTDIR" ? "no such file" : err.code === "EACCES" || err.code === "EPERM" ? "permission denied" : err.code === "ENXIO" ? "it is no file" : err.code);
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

module.exports = { tell, TABLE, READS };
