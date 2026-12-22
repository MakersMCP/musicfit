"use strict";

// What a sound, a video or a picture file is, told by its own first bytes
// before ffprobe or ffmpeg opens it, against one table of kinds (MARKS,
// STREAMS and the sounds told by their frames), so that every call that opens
// it names its demuxer with -f. Left to guess, both go by names and by
// contents that open other files: a name with % in it, or one that ends in
// .y, is read by their image2 demuxer as a numbered series, a glob or the
// planes beside it, and an HLS playlist, a DASH manifest, an ffconcat list, an
// IMF composition or an SDP description saved under a film's name has them
// open the files and the addresses it names. Given -f, they read the file with
// that one demuxer, and none in the table opens a file but the one it is
// given, so neither the name nor what is in the file, nor another file put in
// its place meanwhile, reaches one.
//
// Nothing here opens a file or has a word for a user. telling() asks for
// bytes, [at, length], and is given them, so whoever holds the file reads it
// as they hold it: at once from a descriptor (tell()) or awaiting a handle.
// The telling is the same for all who use it, and which kinds one reads is
// theirs to choose, by the ids of the rows (ROWS). This file is the same, byte
// for byte, wherever it is used.

// How much of a file is read after its ID3v2 tags to tell its kind: each mark
// at a place of its own lies in the first few hundred bytes, but for an
// animated PNG's, which comes before its first picture, after its colour
// profile, and a disc image's, at 32 KiB; and the frames of a sound start
// within SCAN.
const HEAD = 128 * 1024;
// How many zero bytes may lie before a sound's first frame, as a tagger can
// leave them after the tags; and how far in, after other bytes, the long run of
// frames may start that tells a stream recorded from its middle or cut at a
// byte (see framesAt()), as ffmpeg's mp3 demuxer looks as far for its first
// frame. An MXF may have as many bytes of another kind before its own start:
// with one more, ffmpeg 6.1, 8 and 9 read none of it.
const SCAN = 64 * 1024;
// How many frames of one kind in a row tell such a stream.
const RUN = 32;
// How many ID3v2 tags in a row are passed, and how many boxes looked through.
const TAGS_MOST = 1000;
const BOXES_MOST = 1000;
// How far into a file ffmpeg looks for what tells its kind: a stream's own
// start can come after as many other bytes (see later()).
const PROBED = 1024 * 1024;
// How much of a text is read for the mark of a list, which can come after a
// long comment. ffmpeg looks as far as PROBED, and read 5,000,000 bytes before
// it had a limit of its own for that.
const TEXT_MOST = 5 * 1000 * 1000;

const NOTHING = Buffer.alloc(0);
const ascii = (b, at, text) => b.length >= at + text.length && b.toString("latin1", at, at + text.length) === text;
const bytes = (b, at, list) => b.length >= at + list.length && list.every((x, i) => b[at + i] === x);

// What telling() asks with, for a file of `size` bytes: read(at, length) gives
// the bytes from `at` on, no more than the file has, and asks for none it was
// given with the last long read. Whoever answers may give fewer, as for a file
// that was cut meanwhile.
function reader(size) {
  let from = 0;
  let held = NOTHING;
  return function* read(at, length) {
    const end = Math.min(size, at + length);
    if (at >= end) return NOTHING;
    if (at >= from && end <= from + held.length) return held.subarray(at - from, end - from);
    const b = yield [at, end - at];
    if (length > 16) [from, held] = [at, b];
    return b;
  };
}

// The length of the ID3v2 tag whose first 10 bytes are `head`, as ffmpeg
// tells one (ff_id3v2_match and ff_id3v2_tag_len): "ID3", a version and a
// revision that are not 0xff, a size in four bytes of seven bits each, and 10
// bytes more when its flags give it a footer. 0 for no such header.
function id3Length(head) {
  if (head.length < 10 || !ascii(head, 0, "ID3") || head[3] === 0xff || head[4] === 0xff) return 0;
  if ((head[6] | head[7] | head[8] | head[9]) & 0x80) return 0;
  return 10 + head[6] * 2 ** 21 + head[7] * 2 ** 14 + head[8] * 2 ** 7 + head[9] + (head[5] & 0x10 ? 10 : 0);
}

// ─── sounds told by their frames ───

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
// size as it is), and which of the two it is, by its version.
const AC3_KBPS = [32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384, 448, 512, 576, 640];
const enhanced = (b, at) => b[at + 5] >> 3 > 10;
function ac3Frame(b, at) {
  if (at + 6 > b.length || b[at] !== 0x0b || b[at + 1] !== 0x77 || b[at + 5] >> 3 > 16) return 0;
  if (enhanced(b, at)) return ((((b[at + 2] & 7) << 8) | b[at + 3]) + 1) * 2;
  const rate = b[at + 4] >> 6;
  const size = b[at + 4] & 63;
  if (rate === 3 || size > 37) return 0;
  const kbps = AC3_KBPS[size >> 1];
  return 2 * (rate === 0 ? 2 * kbps : rate === 2 ? 3 * kbps : Math.floor((kbps * 320) / 147) + (size & 1));
}

// The sounds told by their frames, in the order they are looked for: the
// length of a frame (`frame`), what makes two frames one stream's (`kind`) and
// the row the one at `at` is of. An MPEG audio stream keeps its version, layer,
// sample rate, channel mode and flags, as ffmpeg's demuxer takes two frames for
// one stream's; an ADTS one its version, layer, profile, sample rate and
// channels; and an AC-3 one its sample rate and version.
const DOLBY = { frame: ac3Frame, kind: (b, at) => ((b[at + 4] & 0xc0) << 8) | (b[at + 5] & 0xf8), row: (b, at) => (enhanced(b, at) ? "eac3" : "ac3") };
const MPA = { frame: mpaFrame, kind: (b, at) => (b.readUInt32BE(at) & 0xfffe0ccf) >>> 0, row: () => "mp3" };
const ADTS = { frame: adtsFrame, kind: (b, at) => ((b[at + 1] & 0x0f) << 16) | ((b[at + 2] & 0xfd) << 8) | (b[at + 3] & 0xc0), row: () => "aac" };

// Three frames, or units, one after another from `at`, or fewer that end the
// file, `rest` bytes from the start of `b`, but not less than `least`.
function chained(b, at, frame, rest, least = 1) {
  let p = at;
  for (let n = 1; n <= 3; n++) {
    const length = frame(b, p);
    if (!length) return false;
    p += length;
    if (p === rest) return n >= least;
  }
  return true;
}

// How many frames of the kind of the one at `at` follow one another from it
// (`n`, up to RUN), and whether they run to the file's end, `rest` bytes
// from the start of `b`, or past the end of `b` where it holds less of the
// file (`whole`): no frame is over 8 KiB, so such a run holds 8 frames or
// more over the 64 KiB from SCAN to the end of `b`.
function runOf(b, at, { frame, kind }, rest) {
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

// Where the first frame of `stream` lies that starts `b`, or follows zero
// bytes up to SCAN alone, or -1: with two more behind it, or fewer that end
// the file.
function startsAt(b, stream, rest) {
  const end = Math.min(SCAN, b.length - 4);
  let p = 0;
  while (p <= end && b[p] === 0) p++;
  return p <= end && chained(b, p, stream.frame, rest) ? p : -1;
}

// Where the frames of `stream` start: right away (startsAt()), or, where other
// bytes come first, as in a stream recorded from its middle, a file cut at a
// byte or one with junk in front, where RUN frames of one kind follow one
// another from a place within SCAN, or three or more that end the file; else
// -1. Every read has to start at the very first frame: ffmpeg looks right where
// it starts for what LAME says there of the encoder's own delay, and takes the
// sound without it, 40 ms too long, when zero bytes come before it. Three
// frames after other bytes tell nothing: they turned up in a raw DV, in an
// MPEG-PS with no pack header first and in a 24-bit AU, three or four of them,
// where a stream from its middle held hundreds. One or two that end the file
// tell nothing either: the last of an MPEG-TS's sound does.
function framesAt(b, stream, rest) {
  const start = startsAt(b, stream, rest);
  if (start >= 0) return start;
  const end = Math.min(SCAN, b.length - 4);
  for (let q = 0; q <= end; q++) {
    if (!stream.frame(b, q)) continue;
    const run = runOf(b, q, stream, rest);
    if (run.n >= RUN || (run.whole && run.n >= 3)) return firstOf(b, stream, rest, q);
  }
  return -1;
}

// Where the read of a stream told by its long run at `upTo` starts: at the
// first frame of the earliest run of three or more frames of that run's kind,
// as the frames before the long run are the file's sound too, broken off by
// damage, a dropout or more bytes between, which ffmpeg passes. Started at the
// long run, a read lost up to 64 KiB of sound, a first word with it.
function firstOf(b, stream, rest, upTo) {
  const k = stream.kind(b, upTo);
  let first = upTo;
  for (let p = 0; p < upTo; p++) {
    if (!stream.frame(b, p) || stream.kind(b, p) !== k) continue;
    if (runOf(b, p, stream, rest).n < 3) continue;
    first = p;
    break;
  }
  return stream === MPA ? informed(b, first) : first;
}
// Where the frame starts that ends right at the MP3's frame at `first` and says
// how long the MP3 is and how long its encoder's delay, by the mark after its
// side data, or `first` where none does. ffmpeg's muxer writes it with a flag
// the encoder's frames do not have, so it is of no kind with them, and one read
// without it, behind 500 zero bytes and a tag of its own, came 32 ms too long.
function informed(b, first) {
  for (let q = Math.max(0, first - 1441); q < first; q++) {
    if (q + mpaFrame(b, q) !== first || (b.readUInt32BE(q) ^ b.readUInt32BE(first)) & 0xfffe0c00) continue;
    if ([13, 21, 36].some((at) => ascii(b, q + at, "Info") || ascii(b, q + at, "Xing"))) return q;
  }
  return first;
}

// The sound told by its frames in `b`, { id, at }, or null.
function sound(b, rest) {
  for (const stream of [DOLBY, MPA, ADTS]) {
    const at = framesAt(b, stream, rest);
    if (at >= 0) return { id: stream.row(b, at), at };
  }
  return null;
}

// What reads as frames of an MP3 or an AAC after other bytes in a file that is
// none (see framesAt()): the row they would be of, the bytes before the first
// three of one kind in a row within SCAN, and how many follow, of the two the
// ones that come first; null for none.
function framesSeen(b, rest) {
  let seen = null;
  for (const stream of [MPA, ADTS]) {
    const end = Math.min(SCAN, b.length - 4, seen ? seen.before - 1 : SCAN);
    for (let q = 0; q <= end; q++) {
      const frames = stream.frame(b, q) ? runOf(b, q, stream, rest).n : 0;
      if (frames < 3) continue;
      seen = { row: stream.row(b, q), before: q, frames };
      break;
    }
  }
  return seen;
}

// A sound behind an ID3v2 tag whose size an old tagger wrote as a plain
// number, where the format has seven bits in each of its four bytes: read as
// those, the tag ends too early, in its cover, or is no tag at all, to ffmpeg
// too, which looks for the sound's frames from there on. Some counted the
// tag's own ten bytes in that number, and an empty tag of another tagger's can
// follow. Told only where the frames of an MP3 or an AAC start right where the
// number ends the tag, by either count, or behind such tags and zero bytes
// from there on: { id, at }, or null. `from` is where the tag starts.
function* behindPlainTag(read, from, size) {
  const head = yield* read(from, 10);
  if (head.length < 10 || !ascii(head, 0, "ID3")) return null;
  let found = null;
  for (const own of [0, 10]) {
    let at = from + own + head.readUInt32BE(6);
    if (at < from + 10) continue;
    for (let n = 0, length; n < TAGS_MOST && (length = id3Length(yield* read(at, 10))); n++) at += length;
    const b = yield* read(at, HEAD);
    for (const stream of [MPA, ADTS]) {
      const p = startsAt(b, stream, size - at);
      if (p >= 0 && !(found && found.at <= at + p)) found = { id: stream.row(b, p), at: at + p };
    }
  }
  return found;
}

// ─── streams told by their packets, their units or their codes ───

// MPEG-TS: where packets of 188 bytes, 192 (M2TS) or 204 follow one another,
// each starting with its sync byte and saying that it holds something or that
// it is a null packet, or -1. Five of them, which hold bytes no text has: the
// lines of a long list, or of a page, can stand as far apart, each starting
// with a letter G. They start in the first packet's length, or, with `within`,
// in the first `within` bytes, where they count on too (countOn()), or, with
// `loose`, do not, as a recorder's that numbers none or those between many null
// ones, and are sixteen, or as many as end the file, `rest` bytes long, each a
// null packet or one that holds a part of a stream, and one of them goes on with
// an earlier one's part of a sound or a picture: the streams 0 to 15 are the
// format's own tables, and a list of languages, pickled by Python, read as
// eighteen packets of stream 0. Those that do not count on are none where they
// hold a sound's frames across them (framed()).
const CONTROL = Array.from({ length: 256 }, (_, x) => x < 9 || (x > 13 && x < 32) || x === 127);
const nullPacket = (b, at) => (b[at + 1] & 0x1f) === 0x1f && b[at + 2] === 0xff;
const goesOn = (b, at) => b[at + 1] < 0x20 && b.readUInt16BE(at + 1) > 15;
function transport(b, rest, within = 0, loose = false) {
  const starts = (at) => b[at] === 0x47 && ((b[at + 3] & 0x30) !== 0 || nullPacket(b, at));
  for (const size of [188, 192, 204]) {
    // The next byte no text has, from the place looked at on.
    let control = 0;
    for (let at = 0; at < (within || size) && at + 4 * size + 3 < b.length; at++) {
      let n = 0;
      while (n < 16 && starts(at + n * size)) n++;
      if (n < 5) continue;
      if (control < at) control = at;
      while (control < b.length && !CONTROL[b[control]]) control++;
      if (control >= at + 5 * size) continue;
      if (countOn(b, at, size)) return at;
      if (within) {
        if (!loose || (n < 16 && at + n * size + 3 < rest)) continue;
        const packets = Array.from({ length: n }, (_, k) => at + k * size);
        if (!packets.every((p) => b[p + 3] & 0x10 || nullPacket(b, p)) || !packets.some((p) => goesOn(b, p))) continue;
      }
      if (!framed(b, at, size)) return at;
    }
  }
  return -1;
}
// Whether three frames of a sound or more follow one another from the first of
// the packets at `at` past the end of the second. In an MPEG-TS the next
// packet's head stands in between, so no more follow than the packet holds, as
// eleven of a silent AAC did; and an MP3 of a 1 kHz tone at 64 kb/s and 48 kHz,
// whose frames of 192 bytes hold the same, a letter G at one place in each, read
// as an MPEG-TS where it was cut at a byte, at 522 of 600 such places.
function framed(b, at, size) {
  return [DOLBY, MPA, ADTS].some(({ frame, kind }) => {
    for (let q = at; q < at + size; q++) {
      if (!frame(b, q)) continue;
      const k = kind(b, q);
      let p = q;
      let n = 0;
      for (let length; n < 3 && (length = frame(b, p)) && kind(b, p) === k; n++) p += length;
      if (n === 3 && p > at + 2 * size) return true;
    }
    return false;
  });
}
// Whether the five packets from `at` count as an MPEG-TS's do: those of one
// stream that hold a part of it are numbered one after another, 0 to 15, but
// for one sent twice, and the null ones (stream 0x1fff) are not; and two of
// them at least go on with an earlier one's. The words and the numbers with a G
// that stood 4 to 192 bytes apart in dictionaries, message files and tables of
// floats of one system do not: read as packets, they hold no part of a stream,
// are sent twice, or are each of a stream of its own, among thousands of which
// one here and there goes on with another by chance.
function countOn(b, at, size) {
  const last = new Map();
  let on = 0;
  for (let p = at; p < at + 5 * size; p += size) {
    const stream = b.readUInt16BE(p + 1) & 0x1fff;
    if (stream === 0x1fff || !(b[p + 3] & 0x10)) continue;
    const n = b[p + 3] & 15;
    const was = last.get(stream);
    const next = Boolean(was) && n === ((was.n + 1) & 15);
    if (was && !next && (n !== was.n || was.twice)) return false;
    last.set(stream, { n, twice: Boolean(was) && !next });
    if (next) on++;
  }
  return on > 1;
}

// MPEG-PS: the length of the pack header, the system header or the packet
// that starts at `at`, or 0 where none does: a pack header of MPEG-2 or of
// MPEG-1 with the bits each has set in it, and a packet that holds
// something, one of sound or of a picture with the bits its own head starts
// with. Rows of a font's numbers read as packets of no length.
const START = Buffer.from([0x00, 0x00, 0x01]);
const ownCode = (id) => id === 0xba || id === 0xbd || (id >= 0xc0 && id <= 0xef);
function programUnit(b, at) {
  if (at + 14 > b.length || b[at] || b[at + 1] || b[at + 2] !== 1 || b[at + 3] < 0xba) return 0;
  const id = b[at + 3];
  const has = (n, bits, are = bits) => (b[at + n] & bits) === are;
  if (id === 0xba) {
    if (has(4, 0xc4, 0x44) && has(6, 4) && has(8, 4) && has(9, 1) && has(12, 3)) return 14 + (b[at + 13] & 7);
    return has(4, 0xf1, 0x21) && has(6, 1) && has(8, 1) && has(9, 0x80) && has(11, 1) ? 12 : 0;
  }
  const length = b.readUInt16BE(at + 4);
  if (!length || (ownCode(id) && !(has(6, 0xc0, 0x80) || has(6, 0xc0, 0x40) || has(6, 0xe0, 0x20) || b[at + 6] === 0xff || b[at + 6] === 0x0f))) return 0;
  return 6 + length;
}
// Where three of them follow one another in `b`, or two that end the file, or
// -1, the first a pack header or a packet of sound or of a picture: a font's
// numbers read as three of the other kinds, whose heads have no bits set. One
// alone tells nothing: the last packet of an MPEG-TS holds the end of such a
// one, and ends the file with it.
function program(b, rest) {
  for (let at = b.indexOf(START); at >= 0; at = b.indexOf(START, at + 1)) if (ownCode(b[at + 3]) && chained(b, at, programUnit, rest, 2)) return at;
  return -1;
}
// Where a pack header and a packet stand in each of three sectors of a Video
// CD, SECTOR bytes from one to the next, copied off the disc with each
// sector's own bytes about them, or -1.
const SECTOR = 2352;
function sectors(b) {
  const inSector = (at) => {
    const pack = b[at + 3] === 0xba ? programUnit(b, at) : 0;
    return pack > 0 && programUnit(b, at + pack) > 0;
  };
  for (let at = b.indexOf(START); at >= 0; at = b.indexOf(START, at + 1)) if ([0, 1, 2].every((n) => inSector(at + n * SECTOR))) return at;
  return -1;
}

// The code of a stream's first start code, 00 00 01 and the code, which more
// zero bytes may come before, or -1; and all the codes in `b`, in their order.
function startCode(b) {
  let at = 0;
  while (at < b.length && b[at] === 0) at++;
  return at >= 2 && b[at] === 1 && at + 1 < b.length ? b[at + 1] : -1;
}
function codesIn(b) {
  const codes = [];
  for (let at = b.indexOf(START); at >= 0 && at + 3 < b.length; at = b.indexOf(START, at + 3)) codes.push(b[at + 3]);
  return codes;
}
// An MPEG-1 or MPEG-2 video in a file of its own, by the header of a sequence
// it starts with, and an MPEG-4 one, which can start with its object or its
// layer too, as long as a picture of its own follows: an H.264 stream's first
// codes read like those two, and it has none.
const sequence = (b) => startCode(b) === 0xb3;
const VOP = Buffer.from([0x00, 0x00, 0x01, 0xb6]);
function mpeg4(b) {
  const code = startCode(b);
  return code === 0xb0 || (code >= 0 && code <= 0x2f && b.includes(VOP));
}
// The same where the stream starts with another of its headers or inside a
// picture, or, with `four`, an MPEG-4 one, by the start codes in it: a header
// the reader needs, a sequence's or a layer's, and a picture's, and none that
// such a stream does not have. An MPEG-PS has the same two between its
// packets' own, and an AVS stream codes of the same form, and read as the
// stream alone neither gives its picture whole. Nor does a piece of an AVI,
// each of whose pictures stands behind the head of its chunk, 00dc and its
// length, and whose sound would be lost. Of the pictures of an MPEG-1 or
// MPEG-2 video half or more are followed by what comes next in one, its
// extension, 0xb5, its first slice, 1, or a user's data, 0xb2: the numbers of a
// dictionary read as hundreds of pictures one after another, and a compressed
// file held the codes of two pictures and of a sequence by chance.
const CHUNK = /^\d\dd[bc]$/;
function raw(b, four) {
  for (let at = b.indexOf(START); at >= 0 && at + 3 < b.length; at = b.indexOf(START, at + 3)) if (at >= 8 && CHUNK.test(b.toString("latin1", at - 8, at - 4))) return false;
  const codes = codesIn(b);
  const had = new Set(codes);
  if (four) return had.has(0xb6) && [...had].some((code) => code >= 0x20 && code <= 0x2f) && ![...had].some((code) => code >= 0xb9 || (code >= 0x30 && code <= 0xaf));
  if (!had.has(0xb3) || [...had].some((code) => code >= 0xb9 || [0xb0, 0xb1, 0xb6].includes(code))) return false;
  const pictures = codes.flatMap((code, i) => (code === 0 ? [[0xb5, 0x01, 0xb2].includes(codes[i + 1])] : []));
  return pictures.length > 0 && pictures.filter(Boolean).length * 2 >= pictures.length;
}

// Where the first whole sequence of a DV stands whose first frame is cut, by
// the header each of its sequences of 12,000 bytes starts with, five of them
// in a row, or -1.
function sequences(b) {
  const header = (at) => b[at] === 0x1f && (b[at + 1] & 0x07) === 0x07 && b[at + 2] === 0 && (b[at + 3] & 0x7f) === 0x3f;
  for (let at = 0; at <= 12000 && at + 48003 < b.length; at++) if (header(at) && [1, 2, 3, 4].every((n) => header(at + n * 12000))) return at;
  return -1;
}

// ─── kinds with a mark of their own at a fixed place ───

// Matroska and WebM: an EBML header whose document type, its element
// 0x4282, is one of the two, or that is whole and gives none, which ffmpeg
// reads as one too. Any other type is no file of theirs, though the words
// stand elsewhere in its first bytes, and ffmpeg prints it as it stands in
// the file.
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

// A JPEG, or JPEGs one after another, as Motion JPEG video in a file of its
// own is, which some cameras start with a line break; and the same with the
// head of a multipart answer before each, as a camera on the network sends
// it.
function jpeg(b) {
  let at = 0;
  while (b[at] === 0x0d || b[at] === 0x0a) at++;
  return bytes(b, at, [0xff, 0xd8, 0xff]);
}
const multipart = (b) => /^--[^\r\n]*\r?\n(?:[^\r\n:]+:[^\r\n]*\r?\n)*?content-type:[ \t]*image\/jpeg[ \t]*\r?\n/i.test(b.toString("latin1", 0, 1024));

const ASF = [0x30, 0x26, 0xb2, 0x75, 0x8e, 0x66, 0xcf, 0x11, 0xa6, 0xd9, 0x00, 0xaa, 0x00, 0x62, 0xce, 0x6c];
const WTV = [0xb7, 0xd8, 0x00, 0x20, 0x37, 0x49, 0xda, 0x11, 0xa6, 0x4e, 0x00, 0x07, 0xe9, 0x5e, 0xad, 0x8d];
const W64_RIFF = [0x72, 0x69, 0x66, 0x66, 0x2e, 0x91, 0xcf, 0x11, 0xa5, 0xd6, 0x28, 0xdb, 0x04, 0xc1, 0x00, 0x00];
const W64_WAVE = [0x77, 0x61, 0x76, 0x65, 0xf3, 0xac, 0xd3, 0x11, 0x8c, 0xd1, 0x00, 0xc0, 0x4f, 0x8e, 0xdb, 0x8a];
// The key of a header partition pack, which an MXF starts with, and where one
// stands in the first SCAN bytes or right after them, as the format allows it,
// or -1: that key, its state (open or closed, complete or not), a length and
// the version 1 after it, which a list of such keys does not have there.
const MXF = [0x06, 0x0e, 0x2b, 0x34, 0x02, 0x05, 0x01, 0x01, 0x0d, 0x01, 0x02, 0x01, 0x01, 0x02];
const MXF_KEY = Buffer.from(MXF);
function material(b) {
  for (let at = b.indexOf(MXF_KEY); at >= 0 && at <= SCAN; at = b.indexOf(MXF_KEY, at + 1)) {
    const value = at + 17 + (b[at + 16] & 0x80 ? b[at + 16] & 0x7f : 0);
    if (b[at + 14] >= 1 && b[at + 14] <= 4 && b[at + 15] === 0 && value + 2 <= b.length && b.readUInt16BE(value) === 1) return at;
  }
  return -1;
}
// DTS: the sync word of its frames, in words of 16 bits or 14, each with
// either byte first.
const DTS = [
  [0x7f, 0xfe, 0x80, 0x01],
  [0xfe, 0x7f, 0x01, 0x80],
  [0x1f, 0xff, 0xe8, 0x00],
  [0xff, 0x1f, 0x00, 0xe8],
];
const webp = (b) => ascii(b, 0, "RIFF") && ascii(b, 8, "WEBP");

// The kinds with such a mark, in the order they are looked for, each by the id
// of its row, the -f that names ffmpeg's demuxer for it where that is another
// word, and how `b`, the first HEAD bytes after the file's ID3v2 tags, tells
// it. The pictures are told so that a still can be refused as one, or read by
// the demuxer of its kind, which opens that file alone, as image2 does not.
const MARKS = [
  { id: "wav", test: (b) => ["RIFF", "RF64", "BW64"].some((mark) => ascii(b, 0, mark)) && ascii(b, 8, "WAVE") },
  { id: "w64", test: (b) => bytes(b, 0, W64_RIFF) && bytes(b, 24, W64_WAVE) },
  { id: "aiff", test: (b) => ascii(b, 0, "FORM") && (ascii(b, 8, "AIFF") || ascii(b, 8, "AIFC")) },
  { id: "caf", test: (b) => ascii(b, 0, "caff") && b.length >= 6 && b.readUInt16BE(4) === 1 },
  { id: "au", test: (b) => ascii(b, 0, ".snd") && b.length >= 8 && b.readUInt32BE(4) >= 24 },
  { id: "flac", test: (b) => ascii(b, 0, "fLaC") },
  { id: "ogg", test: (b) => ascii(b, 0, "OggS") && b[4] === 0 },
  { id: "wv", test: (b) => ascii(b, 0, "wvpk") },
  { id: "ape", test: (b) => ascii(b, 0, "MAC ") },
  { id: "tta", test: (b) => ascii(b, 0, "TTA1") },
  { id: "tak", test: (b) => ascii(b, 0, "tBaK") },
  { id: "mpc", test: (b) => ascii(b, 0, "MP+") && (b[3] === 0x07 || b[3] === 0x17) },
  { id: "mpc8", test: (b) => ascii(b, 0, "MPCK") },
  { id: "dsf", test: (b) => ascii(b, 0, "DSD ") && b.length >= 12 && b.readUInt32LE(4) === 28 && b.readUInt32LE(8) === 0 },
  // A DSDIFF, by the one demuxer that reads it and the Amiga's own kinds.
  { id: "iff", test: (b) => ascii(b, 0, "FRM8") && ascii(b, 12, "DSD ") },
  { id: "amr", test: (b) => ascii(b, 0, "#!AMR\n") || ascii(b, 0, "#!AMR-WB\n") },
  { id: "matroska", test: matroska },
  { id: "asf", test: (b) => bytes(b, 0, ASF) },
  { id: "avi", test: (b) => (ascii(b, 0, "RIFF") && ["AVI ", "AVIX", "AVI\x19", "AMV "].some((form) => ascii(b, 8, form))) || (ascii(b, 0, "ON2 ") && ascii(b, 8, "ON2f")) },
  { id: "flv", test: (b) => ascii(b, 0, "FLV") && b.length >= 9 && b[3] < 5 && b[5] === 0 && b.readUInt32BE(5) > 8 },
  { id: "mxf", test: (b) => bytes(b, 0, MXF) },
  // A raw DV from a tape, by its first block, of 525 lines at 60 fields or 625
  // at 50.
  { id: "dv", test: (b) => bytes(b, 0, [0x1f, 0x07, 0x00]) && (b[3] === 0x3f || b[3] === 0xbf) },
  { id: "ivf", test: (b) => ascii(b, 0, "DKIF") },
  { id: "yuv4mpegpipe", test: (b) => ascii(b, 0, "YUV4MPEG2 ") },
  { id: "nut", test: (b) => ascii(b, 0, "nut/multimedia container\0") },
  { id: "rm", test: (b) => ascii(b, 0, ".RMF\0\0") },
  { id: "swf", test: (b) => ["FWS", "CWS", "ZWS"].some((mark) => ascii(b, 0, mark)) && b.length >= 8 && b[3] > 0 && b[3] < 60 },
  { id: "wtv", test: (b) => bytes(b, 0, WTV) },
  { id: "apng", test: animated },
  { id: "gif", test: (b) => ascii(b, 0, "GIF87a") || ascii(b, 0, "GIF89a") },
  // Animated by the flag in its head, as ffmpeg 9 tells one: it reads one with
  // that flag and no ANIM chunk, and none the other way round.
  { id: "webp_anim", test: (b) => webp(b) && ascii(b, 12, "VP8X") && b.length > 20 && (b[20] & 2) !== 0 },
  { id: "png_pipe", test: (b) => bytes(b, 0, PNG) },
  { id: "jpeg_pipe", test: jpeg },
  { id: "mpjpeg", test: multipart },
  { id: "webp_pipe", test: webp },
  // Its two reserved numbers are not looked at: ffmpeg reads one that has them.
  { id: "bmp_pipe", test: (b) => ascii(b, 0, "BM") && b.length >= 18 && b.readUInt32LE(14) >= 12 && b.readUInt32LE(14) <= 255 },
  { id: "tiff_pipe", test: (b) => bytes(b, 0, [0x49, 0x49, 0x2a, 0x00]) || bytes(b, 0, [0x4d, 0x4d, 0x00, 0x2a]) },
  // Its head, the number of its pictures, up to 255, and of the first the
  // planes, one or none said, and the upper half of its depth. A picture of an
  // MPEG video starts with the same four bytes and has a start code there, and a
  // box of an MP4 that is 256 bytes long has its kind where the number is.
  { id: "ico", test: (b) => bytes(b, 0, [0, 0, 1, 0]) && b[4] > 0 && b[5] === 0 && !(b[10] > 1) && !b[11] && !b[13] },
  // A Video CD's file, an MPEG-PS in the disc's sectors.
  { id: "vcd", format: "mpeg", test: (b) => ascii(b, 0, "RIFF") && ascii(b, 8, "CDXA") },
];

// The kinds of an MP4 or a MOV, told after the lists and the packs, as four
// letters of a text or of a name can read as a box's kind.
const FILMS = [
  // A HEIF or an AVIF, a picture in an MP4's boxes, which its demuxer reads.
  { id: "heif", format: "mov" },
  // A MOV that holds an MPEG-PS as its one track, as QuickTime wrapped an
  // MPEG-1 film, told as ffmpeg tells one, by its media handler: ffmpeg's MOV
  // demuxer finds no picture and no sound in it, and its MPEG-PS one the whole
  // stream.
  { id: "mpeg_in_mov", format: "mpeg" },
  { id: "mov" },
];
const HEIF = /^(?:avif|avis|heic|heix|mif1|msf1)$/;
const PACKED = Buffer.from("mhlrMPEG");
function wraps(b) {
  const at = b.indexOf(PACKED);
  return at >= 8 && ascii(b, at - 8, "hdlr");
}
// Whether the file is an MP4, a MOV or one of their kin: a box of one of the
// kinds ffmpeg takes a file for one by, or that such a file or a fragment of
// one starts with, among its first BOXES_MOST boxes, each its size in 4
// bytes, or in 8 more when that is 1, or to the end of the file when it is 0,
// and its kind in 4, from `tag` on, the end of the file's tags. A JPEG 2000 or
// a JPEG XL picture has boxes too, an ftyp of its own brand among them, and is
// none. ffmpeg's MOV demuxer finds that box as far in as it lies.
const BOXES = new Set(["ftyp", "styp", "moov", "moof", "mfra", "mdat", "free", "skip", "wide", "uuid", "meta", "pdin", "sidx", "ssix", "prft", "emsg", "pnot", "udta", "ediw", "junk", "pict", "prfl"]);
const NO_FILM = new Set(["jp2 ", "jpx ", "jxl "]);
function* boxed(read, tag, size) {
  for (let at = tag, n = 0; at + 8 <= size && n < BOXES_MOST; n++) {
    const head = yield* read(at, 16);
    if (head.length < 8) return false;
    const kind = head.toString("latin1", 4, 8);
    let length = head.readUInt32BE(0);
    let own = 8;
    if (length === 1) {
      own = 16;
      length = head.length < 16 ? Infinity : Number(head.readBigUInt64BE(8));
    } else if (length === 0) length = size - at;
    if (length < own) return false;
    if (BOXES.has(kind)) return !(kind === "ftyp" && NO_FILM.has(head.toString("latin1", 8, 12)));
    at += length;
  }
  return false;
}

// The streams told by what they start with. An MPEG-PS can be cut where a
// header of its picture starts, and read as that picture alone its sound is
// lost: ffmpeg takes it for the MPEG-PS it is, by its packets' own codes.
const alone = (b) => !codesIn(b).some(ownCode);
const STREAMS = [
  { id: "mpegts", test: (b, rest) => transport(b, rest) >= 0 },
  { id: "mpeg", test: (b) => bytes(b, 0, [0x00, 0x00, 0x01, 0xba]) },
  { id: "mpegvideo", test: (b) => sequence(b) && alone(b) },
  { id: "m4v", test: (b) => mpeg4(b) && alone(b) },
  { id: "obu", test: (b) => bytes(b, 0, [0x12, 0x00, 0x0a]) },
  { id: "truehd", test: (b) => bytes(b, 4, [0xf8, 0x72, 0x6f, 0xba]) },
  { id: "mlp", test: (b) => bytes(b, 4, [0xf8, 0x72, 0x6f, 0xbb]) },
  { id: "dts", test: (b) => DTS.some((sync) => bytes(b, 0, sync)) },
];

// An SVG, by its text: its first element, past the declarations, the comments
// and the document type that may come before it, which can hold any words, an
// "<svg " or an "<MPD" too. An SVG in a page or in a manifest makes no drawing
// of the file.
const DRAWING = { id: "svg", format: "svg_pipe" };
const BEFORE = /\s+|<\?[^]*?\?>|<!--[^]*?-->|<!DOCTYPE(?:[^"'[>]|"[^"]*"|'[^']*')*(?:\[(?:[^"'\]<]|"[^"]*"|'[^']*'|<!--(?:(?!-->)[^])*-->|<(?!!--))*\]\s*)?>/iy;
function drawing(text) {
  let at = text.startsWith("\xef\xbb\xbf") ? 3 : 0;
  for (;;) {
    BEFORE.lastIndex = at;
    if (!BEFORE.test(text)) return /^<svg[\s>]/i.test(text.slice(at, at + 5));
    at = BEFORE.lastIndex;
  }
}

// Every row, by its id, with the -f that names its demuxer.
const SOUNDS = ["ac3", "eac3", "mp3", "aac"].map((id) => ({ id }));
const ROWS = Object.freeze([...MARKS, DRAWING, ...FILMS, ...STREAMS, ...SOUNDS].map(({ id, format = id }) => Object.freeze({ id, format })));
const FORMATS = new Map(ROWS.map((row) => [row.id, row.format]));

// ─── what is none of them ───

// Lists of other files or streams, each by the mark its probe in ffmpeg looks
// for in the text before a file's first NUL byte: #EXTM3U and ffconcat version
// at its start, <MPD or <CompositionPlaylist anywhere in any case, as
// av_stristr stops only at a NUL, the first line of a VobSub index, and a line
// that starts c=IN IP, a CR after a line feed passed by. None is in the table,
// so none is ever opened as one: they are told so that a refusal can say what
// the file is, and does not send someone to turn it into another kind with
// ffmpeg, which would open the files it names. With a byte order mark or white
// space first ffmpeg takes neither of the first two for one, but a player
// does, and so may whoever saved it (`loose`).
const LISTS = [
  { id: "hls", test: (t) => t.startsWith("#EXTM3U"), loose: (t) => /^(?:\xef\xbb\xbf)?\s*#EXTM3U/.test(t) },
  { id: "ffconcat", test: (t) => t.startsWith("ffconcat version"), loose: (t) => /^(?:\xef\xbb\xbf)?\s*ffconcat\s+version/i.test(t) },
  { id: "dash", test: (t) => /<MPD/i.test(t) },
  { id: "imf", test: (t) => /<CompositionPlaylist/i.test(t) },
  { id: "vobsub", test: (t) => t.startsWith("# VobSub index file") },
  { id: "sdp", test: (t, head) => described(t) || described(head) },
];
// The SDP probe stops only at a line that starts with a NUL, so its lines are
// read past one that stands in a line, in the first HEAD bytes. A text that
// only starts v=0 is no such description, and one that starts otherwise and
// holds such a line before the frames of an MP3 is read as one by ffmpeg.
function described(t) {
  for (let at = 0; at < t.length && t[at] !== "\0"; ) {
    if (t.startsWith("c=IN IP", at)) return true;
    const end = t.indexOf("\n", at);
    if (end < 0) return false;
    at = end + (t[end + 1] === "\r" ? 2 : 1);
  }
  return false;
}

// The packs: a zip, a RAR, a 7z, a tar and a disc's image. One that holds a
// stream as it is, in its first bytes, is told as that stream, which every
// ffmpeg reads in it, with the pack it stands in.
const PACKS = [
  { id: "zip", test: (b) => ascii(b, 0, "PK\x03\x04") },
  { id: "rar", test: (b) => ascii(b, 0, "Rar!\x1a\x07") },
  { id: "7z", test: (b) => bytes(b, 0, [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]) },
  { id: "tar", test: (b) => ascii(b, 257, "ustar") },
  { id: "iso", test: (b) => ascii(b, 32769, "CD001") || ascii(b, 32769, "BEA01") },
];

// The scripts: one that names the program to run it with, and those of
// AviSynth and VapourSynth, which some builds of ffmpeg run by the extension of
// their name and which open what they name, by a call or a line only they have.
const SCRIPTS = [
  { id: "program", test: (t) => /^#![ \t]*\//.test(t) },
  { id: "avisynth", test: (t) => /\b(?:(?:Segmented)?(?:AVI|DirectShow)|AVIFile|OpenDML|WAV|Image|MPEG2|FFmpeg|FF(?:Video|Audio)|FFMS2?|(?:LWLibav|LSMASH|BS)(?:Video|Audio)|DG)Source2?[ \t]*\(|\bLoad(?:CPlusPlus|C|VirtualDub|VFAPI)?Plugin[ \t]*\(/i.test(t) },
  { id: "vapoursynth", test: (t) => /^[ \t]*(?:import|from)[ \t]+vapoursynth\b/m.test(t) },
];

// The text of a file from `at` on, as ffmpeg's probes read it: its bytes up
// to the first NUL, at most TEXT_MOST of them, as latin1, so that a byte is a
// character.
function* textAt(read, at) {
  const parts = [];
  for (let got = 0, length = HEAD; got < TEXT_MOST; length = Math.min(PROBED, TEXT_MOST - got)) {
    const piece = yield* read(at + got, length);
    const nul = piece.indexOf(0);
    parts.push(nul < 0 ? piece : piece.subarray(0, nul));
    if (nul >= 0 || piece.length < length) break;
    got += piece.length;
  }
  return Buffer.concat(parts).toString("latin1");
}

// ─── the telling ───

// A stream whose own start lies after other bytes, in a file told as nothing
// by its first ones: a broadcast recorded from its middle, or cut, with a part
// of a packet or a recorder's own head first, an MXF with the run-in the format
// allows, and a DV that starts inside a frame: { id, at }, or null. ffmpeg's
// demuxers find that start themselves. Looked for in the head before the
// sounds told by their frames, as the last frame of a short MPEG-TS's sound
// ends the file, and an MPEG-PS can be cut where one starts: either was told
// as an MP3 or an AAC, and most of its sound was lost.
function later(b, rest, loose = false) {
  for (const [id, find] of [["mpegts", () => transport(b, rest, b.length, loose)], ["mpeg", () => program(b, rest)], ["vcd", () => sectors(b)], ["mxf", () => material(b)], ["dv", () => sequences(b)]]) {
    const at = find();
    if (at >= 0) return { id, at };
  }
  return null;
}

// What a file of `size` bytes is, by its first ones: a generator that asks for
// bytes, [at, length], none past the file's end, takes a Buffer of them for
// each, and returns one of these.
//
//   { row, format, skip, at, tag, tags }   one of the kinds: the id of its row,
//       the -f that names its demuxer, and `skip`, the bytes every read has to
//       pass (-skip_initial_bytes): the file's ID3v2 tags, `tags` of them and
//       `tag` bytes long, as ffmpeg 4.4 and 8 hand each demuxer the file past
//       them and 9 only a few, and for a sound told by its frames all there is
//       before the first one, other bytes, zero bytes or a tag whose size is a
//       plain number, which is not counted in `tag`. `at` is where the kind's
//       own start was found, after `tag` where other bytes come first
//   { ..., tagged: true }   an MP4, a MOV or a DSF behind an ID3v2 tag, which
//       no ffmpeg reads well there: the first two count where their samples lie
//       from the file's first byte, so their `skip` is 0, and the demuxer of
//       the last goes back to its 28th
//   { ..., pack }   a stream or a sound in a pack of files (PACKS), which holds
//       it as it is
//   { list, loose, tag, tags }     a list of other files (LISTS)
//   { pack, seen, tag, tags }      a pack of files with none of them told in it
//   { script, tag, tags }          a script (SCRIPTS)
//   { empty: true }                a file of no bytes
//   { none: true, seen, tag, tags }   none of these, with the frames of an MP3
//       or an AAC that show in it, too few to tell it (framesSeen()), or null
function* telling(size) {
  if (!size) return { empty: true };
  const read = reader(size);
  yield* read(0, HEAD);
  let tag = 0;
  let tags = 0;
  // Where the last tag starts, and where the first one ends.
  let last = 0;
  let first = 0;
  for (let length; tags < TAGS_MOST && (length = id3Length(yield* read(tag, 10))); tags++) {
    last = tag;
    tag += length;
    if (!tags) first = tag;
  }
  const rest = size - tag;
  const head = yield* read(tag, HEAD);
  let pack = null;
  const is = (id, at = tag, more = {}) => ({ row: id, format: FORMATS.get(id), skip: tag, at, tag, tags, ...(pack ? { pack: pack.id } : {}), ...more });

  const mark = MARKS.find(({ test }) => test(head));
  if (mark) return is(mark.id, tag, mark.id === "dsf" && tag ? { tagged: true } : {});

  // The lists come before the streams, as a long one can have lines that stand
  // as far apart as an MPEG-TS has its packets, and not before the marks, as a
  // sound or a picture with no zero byte near its start, such as a Y4M's, can
  // hold any few letters. ffmpeg's probes pass the first tag alone, and look
  // from the file's first byte where that tag is longer than what they are given.
  const text = yield* textAt(read, tag);
  if (drawing(text)) return is("svg");
  for (const at of new Set([tag, first, 0])) {
    const t = at === tag ? text : yield* textAt(read, at);
    const lines = at < first ? "" : (yield* read(at, HEAD)).toString("latin1");
    for (const { id, test, loose = () => false } of LISTS) {
      const strict = test(t, lines);
      if (strict || loose(t)) return { list: id, loose: !strict, tag, tags };
    }
  }
  pack = PACKS.find(({ test }) => test(head));
  const script = SCRIPTS.find(({ test }) => test(text));
  if (script) return { script: script.id, tag, tags };

  if (yield* boxed(read, tag, size)) {
    if (wraps(head)) return is("mpeg_in_mov");
    return is(ascii(head, 4, "ftyp") && HEIF.test(head.toString("latin1", 8, 12)) ? "heif" : "mov", tag, { skip: 0, ...(tag ? { tagged: true } : {}) });
  }
  const stream = STREAMS.find(({ test }) => test(head, rest));
  if (stream) return is(stream.id);

  let plain = null;
  for (const from of new Set([last, tag])) plain = plain || (yield* behindPlainTag(read, from, size));
  const further = plain ? null : later(head, rest);
  if (further) return is(further.id, tag + further.at);
  // Of a sound told by the tag's size as the format has it and one behind that
  // size as a plain number, the one that starts first is the file's: the first
  // frame LAME writes is of another kind than the next ones, which the look
  // further in finds behind it, and a size read as a plain number can end on
  // any later frame.
  const heard = sound(head, rest);
  if (heard && !(plain && plain.at < tag + heard.at)) return is(heard.id, tag + heard.at, { skip: tag + heard.at });
  if (plain) return is(plain.id, plain.at, { skip: plain.at, tag: 0, tags: 0 });

  const seen = framesSeen(head, rest);
  const probed = yield* read(tag, PROBED);
  const start = later(probed, rest, true);
  if (start) return is(start.id, tag + start.at);
  if (sequence(head) || raw(probed, false)) return is("mpegvideo");
  if (mpeg4(head) || raw(probed, true)) return is("m4v");
  return { ...(pack ? { pack: pack.id } : { none: true }), seen, tag, tags };
}

// What telling() returns for a file of `size` bytes, asked and answered at
// once: read(at, length) gives a Buffer of those bytes, or fewer at its end.
function tell(size, read) {
  const asks = telling(size);
  let r = asks.next();
  while (!r.done) r = asks.next(read(...r.value));
  return r.value;
}

module.exports = { telling, tell, ROWS, LISTS: Object.freeze(LISTS.map(({ id }) => id)), id3Length, HEAD, RUN, TEXT_MOST };
