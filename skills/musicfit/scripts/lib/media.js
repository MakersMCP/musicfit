"use strict";

// What kind of file the track, the voice or the video is, told by its own
// first bytes before ffmpeg opens it (kinds.js, which the MakersMCP kits
// share), so that every call that opens it names the format with -f (see
// opening() in audio.js). Left to guess, ffmpeg goes by names and by
// contents that open other files, and an HLS playlist, a DASH manifest or
// an ffconcat list saved as track.mp3 has it open the files it names, whose
// sound and picture then stood in fitted.wav and video.mp4. Here are the
// kinds musicfit reads (KINDS), the opening of the file and what a refusal
// says of it. The rule and the tests are the kits' (kit lessons 2.10, 2.11
// and 2.32).

const fs = require("node:fs");
const { notFile, SHORT } = require("./errors");
const kinds = require("./kinds");

// The kinds given to ffmpeg, by the ids of their rows in kinds.js: those of
// sound, those of video, whose sound is read or whose picture is kept, and
// the pictures, told so that a still can be refused as one. A file of any
// other row is told as none. A kind the shared table gains is read only once
// its id stands here.
const KINDS = new Set([
  ...["wav", "w64", "aiff", "caf", "au", "flac", "ogg", "wv", "ape", "tta", "tak", "mpc", "mpc8", "dsf", "iff", "amr", "truehd", "mlp", "dts", "ac3", "eac3", "mp3", "aac"],
  ...["mov", "matroska", "ivf", "avi", "asf", "flv", "mpegts", "mpeg", "vcd", "mpeg_in_mov", "mxf", "dv"],
  ...["apng", "gif", "png_pipe", "jpeg_pipe", "webp_pipe", "webp_anim", "bmp_pipe", "tiff_pipe", "heif"],
]);
// An animated WebP is read as the picture any WebP is: only ffmpeg 9 has the
// demuxer that reads it as a video.
const formatOf = ({ id, format }) => (id === "webp_anim" ? "webp_pipe" : format);
const TABLE = kinds.ROWS.filter(({ id }) => KINDS.has(id)).map((row) => ({ id: row.id, format: formatOf(row) }));

// The formats of sound and of video in the table, in words, as a refusal
// and the README name them.
const READS =
  "WAV, AIFF, CAF, AU, FLAC, MP3, AAC, Ogg, AC-3, DTS, TrueHD, WavPack, Monkey's Audio, True Audio, TAK, Musepack, DSF, DSDIFF, AMR, MP4, M4A, MOV, 3GP, Matroska, WebM, IVF, AVI, WMA, WMV, FLV, MPEG-TS, MPEG-PS, MXF and DV";

// The lists of other files or streams, by the ids kinds.js has for them: what
// a refusal calls each, and what ffmpeg would do with it.
const FILES = "a list of other files for ffmpeg to open";
const LISTS = {
  hls: `an HLS playlist, ${FILES}`,
  ffconcat: `an ffconcat list, ${FILES}`,
  dash: `a DASH manifest, ${FILES}`,
  imf: `an IMF composition, ${FILES}`,
  sdp: "an SDP description, which has ffmpeg wait for a stream from the network",
  vobsub: `a VobSub index, ${FILES}`,
};

// Up to `length` bytes of a file from `at` on.
function readAt(fd, at, length) {
  const bytes = Buffer.alloc(length);
  let got = 0;
  for (let n; got < length && (n = fs.readSync(fd, bytes, got, length - got, at + got)); ) got += n;
  return bytes.subarray(0, got);
}

// What the file `at`, a whole path, is: { format, skip }, its -f and the
// bytes every read passes before it. It is opened as a regular file, without
// waiting, as a named pipe with nothing writing to it would have it wait.
// One that is none, is empty, is a list of other files or is of no kind in
// the table is refused, named as `file`. An MP4 or a MOV behind an ID3v2 tag
// is told as one, to be read from the file's first byte, and refused where
// its boxes are looked at (refusedByBoxes() in unread.js).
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
    const told = kinds.tell(stat.size, (from, length) => readAt(fd, from, length));
    if (told.list) throw refused(`it is ${LISTS[told.list]}, and musicfit reads sound and video files: give it the recording itself`);
    if (!KINDS.has(told.row)) throw refused(`it is not a kind of file musicfit reads, or it is cut short or damaged. It reads ${READS}: turn any other into one of them first`);
    // Its demuxer goes back to the file's 28th byte, whatever it is told to pass.
    if (told.tagged && told.format === "dsf") throw refused("it starts with an ID3v2 tag, and ffmpeg reads no DSF behind one: give a copy of it without the tag");
    return { format: formatOf({ id: told.row, format: told.format }), skip: told.skip };
  } catch (err) {
    if (!err.code) throw err;
    if (["EMFILE", "ENFILE", "ENOMEM"].includes(err.code)) throw refused(`${SHORT[err.code]}.`);
    throw refused(err.code === "ENOENT" || err.code === "ENOTDIR" ? "no such file" : err.code === "EACCES" || err.code === "EPERM" ? "permission denied" : err.code === "ENXIO" ? "it is no file" : err.code);
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

module.exports = { tell, TABLE, READS };
