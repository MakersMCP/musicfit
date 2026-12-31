"use strict";

// Which players take a film as it is. A film can be right in all a check measures and
// still not open where people open it, show no picture or give no sound, and what each
// player takes is written down nowhere in one place. So they were asked, on 2026-12-31,
// with a small film of each kind: Apple's own library on macOS 26.7, which QuickTime
// Player, Photos and an iPhone's apps play by, Safari 27.2, the library of Windows 11, and
// Chrome 155 on Linux. H.264 in 4:2:0 with 8 bits and AAC, in an MP4 or a MOV, is what
// every one of them takes. The file is the same in every kit that has it: a change to one is
// a change to all.

const path = require("node:path");

const APPLE = "QuickTime Player, Safari and an iPhone";
const PHOTOS = "QuickTime Player and an iPhone's Photos";
const WINDOWS = "Windows' own player";

// A picture's codec as people call it, and who does not show it in an MP4 or a MOV.
const PICTURES = {
  h264: ["H.264", ""],
  hevc: ["HEVC", `Chrome and ${WINDOWS} show no picture where the computer has no decoder for HEVC`],
  vp8: ["VP8"],
  vp9: ["VP9", `${PHOTOS} do not open it`],
  av1: ["AV1", `${APPLE} show a picture only where the device has a decoder for AV1`],
  mpeg4: ["MPEG-4", "Chrome shows no picture"],
  mpeg2video: ["MPEG-2", "Chrome shows no picture"],
  mpeg1video: ["MPEG-1", "Chrome shows no picture"],
  h263: ["H.263", "Chrome shows no picture"],
  mjpeg: ["motion JPEG", `Chrome and ${WINDOWS} show no picture`],
  prores: ["ProRes", `Chrome and ${WINDOWS} show no picture`],
  dnxhd: ["DNxHD"],
  dvvideo: ["DV", `Chrome and ${WINDOWS} show no picture`],
  cfhd: ["CineForm"],
  png: ["PNG"],
  ffv1: ["FFV1"],
  theora: ["Theora"],
  wmv2: ["WMV"],
  wmv3: ["WMV"],
  vc1: ["VC-1"],
};

// The same of a sound.
const SOUNDS = {
  aac: ["AAC"],
  mp3: ["MP3", `${APPLE} play it without its sound`],
  mp2: ["MP2", `${APPLE} play it without its sound`],
  vorbis: ["Vorbis", `${APPLE} play it without its sound`],
  dts: ["DTS", "QuickTime Player, browsers and an iPhone play it without its sound"],
  ac3: ["AC-3", "Chrome plays it without its sound"],
  eac3: ["E-AC-3", "Chrome plays it without its sound"],
  alac: ["ALAC", `Chrome and ${WINDOWS} play it without its sound`],
  opus: ["Opus"],
  flac: ["FLAC"],
  wmav2: ["WMA"],
};

// Each other kind of file as people call it, and who does not open one. Safari opens the
// pictures of a WebM in an MKV as well, but for AV1, and Apple's library the pictures of a
// camera in an AVI, motion JPEG.
const FILES = {
  webm: ["a WebM", `${PHOTOS} do not open it`],
  mkv: ["an MKV", (codec) => `${/^vp[89]$/.test(codec) ? PHOTOS : APPLE} do not open it`],
  mpegts: ["an MPEG-TS", "Chrome does not open it"],
  mpeg: ["an MPEG", "Chrome does not open it"],
  avi: ["an AVI", (codec) => (codec === "mjpeg" ? "Chrome does not open it" : "QuickTime Player, browsers and an iPhone do not open it")],
  flv: ["an FLV", `QuickTime Player, browsers, an iPhone and ${WINDOWS} do not open it`],
  asf: ["a WMV", "QuickTime Player, browsers and an iPhone do not open it"],
  ogg: ["an Ogg file", `QuickTime Player, Safari, an iPhone and ${WINDOWS} do not open it`],
};
const other = ["a file of another kind", "many players do not open it"];

// What a copy in H.264 and AAC is.
const PLAYS = "a copy that plays there";

// How a picture in H.264 or VP9 is stored that Windows' own decoders do not read, by the
// name ffprobe gives its pixels, else "".
function stored(pixFmt) {
  if (/^(?:yuvj?420p|gray)?$/.test(pixFmt)) return "";
  const lines = /^(?:gbr|rgb)/.test(pixFmt) ? "RGB" : [...(/4(?:20|22|44)/.exec(pixFmt) || [""])[0]].join(":");
  const [, bits] = /p(9|10|12|14)(?:le|be)$/.exec(pixFmt) || [];
  return [lines !== "4:2:0" && lines, bits && `${bits} bits`].filter(Boolean).join(" with ") || pixFmt;
}

// A picture as people call it, and how it is stored where that keeps a player from it.
function named(codec, pixFmt = "") {
  const how = /^(?:h264|vp9)$/.test(codec) ? stored(pixFmt) : "";
  const [name] = PICTURES[codec] || [codec || "a picture of no known kind"];
  return { how, picture: how ? `${name} in ${how}` : name };
}

// What a film is made of and who does not play it, by what ffprobe reads of it, `sounds` the
// codec of each sound track, "" for one it does not know, and `alpha` whether a WebM holds
// transparent parts beside its picture: { what, not, copy, makes }, `not` a sentence for each,
// `copy` the options of an ffmpeg that makes a copy they play, or null where it needs none, or
// where H.264 would spoil the picture, as one in HDR or with transparent parts, and `makes`
// what that copy is.
function playersOf({ name, format, codec, tag = "", pixFmt = "", alpha = false, transfer = "", fields = "", sounds, audioTag = "", channels = 2 }) {
  const { how, picture } = named(codec, pixFmt);
  const [, unseen = "most players show no picture"] = PICTURES[codec] || [];
  const [sound, unheard] = SOUNDS[sounds[0]] || [/^pcm_/.test(sounds[0]) ? "PCM" : sounds[0] || "a sound of no known kind"];
  const open = /\bmp4\b/.test(format);
  const [, ending = ""] = /\.([a-z0-9]+)$/i.exec(name) || [];
  const [said, shut] = open ? [{ mov: "a MOV", "3gp": "a 3GP" }[ending.toLowerCase()] || "an MP4"] : FILES[/matroska/.test(format) ? (/^webm$/i.test(ending) ? "webm" : "mkv") : format] || other;
  const not = open
    ? [
      tag === "hev1" && `${APPLE} do not open it, for its tag, hev1`,
      unseen,
      how && `${WINDOWS} shows no picture`,
      // An MP3 in a MOV has a tag of its own there, which Apple's library reads.
      sounds.length > 0 && audioTag !== ".mp3" && unheard,
    ].filter(Boolean)
    // Whoever does not open the file is not told what else is in it: the copy sees to that,
    // but of HEVC, which it keeps.
    : [typeof shut === "function" ? shut(codec) : shut, codec === "hevc" && unseen].filter(Boolean);
  const what = `${picture}${sounds.length ? ` and ${sound}` : ""} in ${said}`;

  // An HEVC gets the tag it lacks, or the MP4, and only one that has both is made H.264.
  const again = codec === "hevc" ? open && tag !== "hev1" : codec !== "h264" || Boolean(how);
  const spoiled = alpha || /^(?:yuva|rgba|bgra|argb|abgr|gbrap|ya\d)/.test(pixFmt) || /^(?:smpte2084|arib-std-b67)$/.test(transfer);
  // ffmpeg by itself takes one sound of several, and stops at one it does not know, as an
  // iPhone's spatial one.
  const known = sounds.findIndex(Boolean);
  if (!not.length || (again && spoiled) || (sounds.length && known < 0)) return { what, not, copy: null, makes: "" };
  const all = sounds.every(Boolean);
  const kept = (all ? sounds : [sounds[known]]).every((one) => one === "aac");
  // Fields are made whole frames, as a browser shows the lines of an interlaced film apart. A
  // camcorder's DV says that it holds them in each frame alone.
  const deint = codec === "dvvideo" ? "interlaced" : /^(?:tt|bb|tb|bt)$/.test(fields) && "all";
  return {
    what,
    not,
    makes: codec === "hevc" && !again ? `a copy ${APPLE} open` : PLAYS,
    copy: [
      ...(sounds.length > 1 ? ["-map", "0:V:0", "-map", all ? "0:a" : `0:a:${known}`] : []),
      ...(again ? ["-vf", `${deint ? `bwdif=mode=send_frame:deint=${deint},` : ""}scale=trunc(iw/2)*2:trunc(ih/2)*2`, "-c:v", "libx264", "-crf", "18", "-pix_fmt", "yuv420p"] : ["-c:v", "copy", ...(codec === "hevc" ? ["-tag:v", "hvc1"] : [])]),
      // Of more channels than two not every layout has a number in AAC, and a player that
      // looks for one plays none of it.
      ...(!sounds.length ? [] : kept ? ["-c:a", "copy"] : ["-c:a", "aac", "-aac_coder", "twoloop", "-b:a", "192k", ...(channels > 2 ? ["-ac", "2"] : [])]),
      "-movflags", "+faststart",
    ],
  };
}

// The command of that copy, `options` its `copy`. A name of plain letters stands in it as it
// is, and any other as film and its ending, for the person to put in, as a shell would act on
// what such a name can hold.
function commandOf(name, options) {
  const { ext, name: stem } = path.parse(/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(name) ? name : `film${(/\.[a-z0-9]{1,5}$/i.exec(name) || [""])[0]}`);
  return ["ffmpeg", "-i", `${stem}${ext}`, ...options.map((one) => (/[()*]/.test(one) ? `"${one}"` : one)), `${stem}-copy.mp4`].join(" ");
}

// What a kit says of a video's picture it copied into an MP4 of its own, beside an AAC sound:
// "" where every player takes it. Nothing is said of H.264 and HEVC, which phones and
// recorders write into an MP4 themselves: the person's own players took them before.
function copiedWords(name, picture) {
  if (/^(?:h264|hevc)$/.test(picture.codec)) return "";
  const { not, copy, makes } = playersOf({ ...picture, name, format: "mp4", sounds: ["aac"] });
  return `${name}'s picture is ${named(picture.codec, picture.pixFmt).picture}, copied as it was: ${not.join(", and ")}.${copy ? ` This makes ${makes}: ${commandOf(name, copy)}` : ""}`;
}

// The command at the end of such words, for a report that sets it as code, by the letters it
// is made of alone: none of them ends a line of code in Markdown.
const COMMAND = /(ffmpeg -i [A-Za-z0-9 _:+.,="()*/-]+)$/;

module.exports = { playersOf, commandOf, copiedWords, COMMAND };
