"use strict";

// Which players take a film as it is. A film can be right in all a check measures and
// still not open where people open it, show no picture or give no sound, and what each
// player takes is written down nowhere in one place. So they were asked, on 2026-12-31,
// with a small film of each kind: Apple's own library on macOS 26.7, which QuickTime
// Player, Photos and an iPhone's apps play by, Safari 27.2, the library of Windows 11, and
// Chrome 155 on Linux. No iPhone was asked itself. H.264 in 4:2:0 with 8 bits and AAC, in an
// MP4 or a MOV, is what every one of them takes. The file is the same in every kit that has
// it: a change to one is a change to all.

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
// The kinds of PCM a MOV can hold that Chrome plays none of.
const RARE_PCM = /^pcm_(?:s8|[sf]32be|f64)/;

// The sounds ffprobe has a name for and no ffmpeg a decoder: an iPhone's spatial one, AC-4 and
// MPEG-H.
const UNREAD = /^(?:apple_apac|ac4|mpegh_3d_audio)$/;

// Each other kind of file as people call it, and who does not open one. Safari opens the
// pictures of a WebM in an MKV as well, but for AV1, and those of a camera's AVI, motion JPEG,
// which Apple's library says it plays and gives no picture of.
const FILES = {
  webm: ["a WebM", (codec) => `${PHOTOS} do not open it${codec === "av1" ? ", and Safari shows a picture only where the device has a decoder for AV1" : ""}`],
  mkv: ["an MKV", (codec) => `${/^vp[89]$/.test(codec) ? PHOTOS : APPLE} do not open it`],
  mpegts: ["an MPEG-TS", (codec) => (codec === "hevc" ? `Chrome does not open it, and ${APPLE} show no picture of an HEVC there` : "Chrome does not open it")],
  mpeg: ["an MPEG", "Chrome does not open it"],
  avi: ["an AVI", (codec) => (codec === "mjpeg" ? `Chrome does not open it, and ${PHOTOS} show no picture` : "QuickTime Player, browsers and an iPhone do not open it")],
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

// Whether frames shown at these `times`, in seconds and in any order, come at a steady rate:
// each a whole number of steps after the one before it, to a hundredth of a step or to a
// clock's millisecond, a step the middle one of the gaps between them. A gap of several is
// frames left out.
function steadyIn(times) {
  const at = [...times].sort((a, b) => a - b);
  const gaps = at.slice(1).map((time, i) => time - at[i]);
  if (!gaps.length) return true;
  const middle = [...gaps].sort((a, b) => a - b)[gaps.length >> 1];
  const near = Math.max(0.0011, middle / 100);
  const single = gaps.filter((gap) => Math.abs(gap - middle) <= near);
  const step = single.reduce((sum, gap) => sum + gap, 0) / single.length;
  return gaps.every((gap) => Math.round(gap / step) >= 1 && Math.abs(gap - Math.round(gap / step) * step) <= near);
}

// What a film is made of and who does not play it, by what ffprobe reads of it, `sounds` the
// codec of each sound track, "" for one it does not know, `alpha` whether it holds transparent
// parts beside its picture, `pictures` how many tracks of a picture, `even` whether its frames
// come at a steady rate (steadyIn()), `lasts` whether the file says how long the last one
// stands, and `until` where the film ends, in seconds, given where they do not or it does not,
// and where the last one stands to there by the file's length alone, as in a silent recording
// of a screen:
// { what, not, copy, makes }, `not` a sentence for each,
// `copy` the options of an ffmpeg that makes a copy they play, or null where it needs none, or
// where H.264 would spoil the picture, as one in HDR or with transparent parts, and `makes`
// what that copy is.
function playersOf({ name, format, codec, tag = "", pixFmt = "", alpha = false, transfer = "", fields = "", pictures = 1, even = true, lasts = true, until = 0, sounds, audioTag = "", channels = 2 }) {
  const { how, picture } = named(codec, pixFmt);
  const [, unseen = "most players show no picture"] = PICTURES[codec] || [];
  const [sound, unheard] = SOUNDS[sounds[0]] || (/^pcm_/.test(sounds[0]) ? ["PCM", RARE_PCM.test(sounds[0]) && "Chrome plays it without its sound"] : [sounds[0] || "a sound of no known kind", "some players play it without its sound"]);
  const open = /\bmp4\b/.test(format);
  // Chrome opens an MKV, a WebM and an Ogg file too, and Windows' own player every kind here but
  // an FLV and an Ogg file.
  const chromes = /matroska|^ogg$/.test(format);
  const blind = [
    chromes && !/^(?:h264|hevc|vp8|vp9|av1)$/.test(codec) && "Chrome",
    /matroska|^(?:mpegts|mpeg|avi|asf)$/.test(format) && (how || /^(?:prores|dnxhd|cfhd|png|ffv1|theora)$/.test(codec)) && WINDOWS,
  ].filter(Boolean);
  const wrong = codec === "h264" && /^RGB/.test(how) && "Chrome shows its colors wrong";
  const [, ending = ""] = /\.([a-z0-9]+)$/i.exec(name) || [];
  const [said, shut] = open ? [{ mov: "a MOV", "3gp": "a 3GP" }[ending.toLowerCase()] || "an MP4"] : FILES[/matroska/.test(format) ? (/^webm$/i.test(ending) ? "webm" : "mkv") : format] || other;
  const not = open
    ? [
      tag === "hev1" && `${APPLE} do not open it, for its tag, hev1`,
      unseen,
      how && `${WINDOWS} shows no picture`,
      wrong,
      // An MP3 in a MOV has a tag of its own there, which Apple's library reads.
      sounds.length > 0 && audioTag !== ".mp3" && unheard,
    ].filter(Boolean)
    // Whoever does not open the file is not told what else is in it, as the copy sees to that,
    // but of HEVC, which it keeps. Who opens it is told what it does not show or play.
    : [
      typeof shut === "function" ? shut(codec) : shut,
      codec === "hevc" && unseen,
      blind.length > 0 && `${blind.join(" and ")} ${blind.length > 1 ? "show" : "shows"} no picture`,
      chromes && wrong,
      chromes && sounds.length > 0 && (RARE_PCM.test(sounds[0]) || !/^(?:aac|mp3|opus|vorbis|flac|pcm_.*)$/.test(sounds[0])) && "Chrome plays it without its sound",
    ].filter(Boolean);
  const what = `${picture}${sounds.length ? ` and ${sound}` : ""} in ${said}`;

  const spoiled = alpha || /^(?:yuva|rgba|bgra|argb|abgr|gbrap|ya\d)/.test(pixFmt) || /^(?:smpte2084|arib-std-b67)$/.test(transfer);
  // An HEVC gets the tag it lacks, or the MP4, and only one that has both is made H.264. But an
  // AVI has no times for frames that are stored in another order than they are shown in, as
  // those of most H.264 are, and a copy shows them in the stored one. And a last frame of which
  // the file does not say how long it stands is in a copy for no time at all, so that no player
  // shows it.
  const again = format === "avi" || (!lasts && !spoiled) || (codec === "hevc" ? open && tag !== "hev1" : codec !== "h264" || Boolean(how));
  // ffmpeg by itself takes one sound of several, and stops at one it cannot read. It takes the
  // largest picture of several, and the film is the first.
  const read = (one) => Boolean(one) && !UNREAD.test(one);
  const known = sounds.findIndex(read);
  if (!not.length || (again && spoiled) || (sounds.length && known < 0)) return { what, not, copy: null, makes: "" };
  const all = sounds.every(read);
  const kept = (all ? sounds : [sounds[known]]).every((one) => one === "aac");
  // Fields are made whole frames, as a browser shows the lines of an interlaced film apart. A
  // camcorder's DV says that it holds them in each frame alone.
  const deint = codec === "dvvideo" ? "interlaced" : /^(?:tt|bb|tb|bt)$/.test(fields) && "all";
  // Of frames at uneven times ffmpeg keeps as many as their average rate has places for, half
  // of a browser's recording, and before its version 7 it can write one for each thousandth of
  // a second. So they get 60 places a second first. ffmpeg 4.4 and 6.1 can lose the last one
  // there, so it goes on without end before that, and the copy ends where the film does (-t).
  const clock = `${until ? "tpad=stop=-1:stop_mode=clone," : ""}${even ? "" : "fps=60,"}`;
  // A picture in RGB, or a JPEG's, becomes YUV by the matrix of a small film, with no word of
  // it in the file, and a player reads a large one by the other matrix. The colors are named in
  // the filter, as ffmpeg 8 takes no word but the frames' own.
  const plain = /^(?:gbr|(?:0|x2)?(?:rgb|bgr)|pal8)/.test(pixFmt) || codec === "mjpeg";
  return {
    what,
    not,
    makes: codec === "hevc" && !again ? `a copy ${APPLE} open` : PLAYS,
    copy: [
      ...(sounds.length > 1 || pictures > 1 ? ["-map", "0:V:0", ...(sounds.length ? ["-map", all ? "0:a" : `0:a:${known}`] : [])] : []),
      ...(again ? [
        "-vf", `${deint ? `bwdif=mode=send_frame:deint=${deint},` : ""}${clock}crop=trunc(iw/2)*2:trunc(ih/2)*2${plain ? ",scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,setparams=range=tv:color_primaries=bt709:color_trc=bt709:colorspace=bt709" : ""}`,
        "-c:v", "libx264", "-crf", "18", "-pix_fmt", "yuv420p",
      ] : ["-c:v", "copy", ...(codec === "hevc" ? ["-tag:v", "hvc1"] : [])]),
      // Of more channels than two not every layout has a number in AAC, and a player that
      // looks for one plays none of it.
      ...(!sounds.length ? [] : kept ? ["-c:a", "copy"] : ["-c:a", "aac", "-aac_coder", "twoloop", "-b:a", "192k", ...(channels > 2 ? ["-ac", "2"] : [])]),
      ...(again && until ? ["-t", until.toFixed(3)] : []),
      "-movflags", "+faststart",
    ],
  };
}

// The command of that copy, `options` its `copy`, for the film's own folder. A name stands in
// it as it is where no shell acts on anything in it, in quotes where it holds a blank or a
// sign, and any other as film and its ending, for the person to put in (ownName()).
const BARE = /^[\p{L}\p{N}_][\p{L}\p{M}\p{N}_.-]*$/u;
const QUOTED = /^[\p{L}\p{N}_([][\p{L}\p{M}\p{N}\p{Zs}_.,()[\]+=@&'#;-]*$/u;
const ownName = (name) => QUOTED.test(name);
function commandOf(name, options) {
  const { ext, name: stem } = path.parse(ownName(name) ? name : `film${(/\.[a-z0-9]{1,5}$/i.exec(name) || [""])[0]}`);
  const word = (one) => (BARE.test(one) ? one : `"${one}"`);
  // ffmpeg turns a film that is stored turned ahead of the filters, which then look for the
  // rows of its fields where they are columns: such a film keeps its turn as it is stored.
  const fields = options.some((one) => one.startsWith("bwdif="));
  return ["ffmpeg", ...(fields ? ["-noautorotate"] : []), "-i", word(`${stem}${ext}`), ...options.map((one) => (/[()*]/.test(one) ? `"${one}"` : one)), word(`${stem}-copy.mp4`)].join(" ");
}

// What a kit says of a video's picture it copied into an MP4 of its own, beside an AAC sound:
// "" where every player takes it. Nothing is said of HEVC, which phones write into an MP4
// themselves: the person's own players took it before.
function copiedWords(name, picture) {
  const { not, copy, makes } = playersOf({ ...picture, name, format: "mp4", sounds: ["aac"] });
  if (picture.codec === "hevc" || !not.length) return "";
  return `${name}'s picture is ${named(picture.codec, picture.pixFmt).picture}, copied as it was: ${not.join(", and ")}.${copy ? ` In its folder, this makes ${makes}: ${commandOf(name, copy)}` : ""}`;
}

// The command at the end of such words, for a report that sets it as code, by the letters it
// is made of alone: none of them ends a line of code in Markdown.
const COMMAND = /(ffmpeg (?:-noautorotate )?-i [A-Za-z0-9 _:+.,="()*/-]+)$/;

module.exports = { playersOf, steadyIn, commandOf, ownName, copiedWords, COMMAND };
