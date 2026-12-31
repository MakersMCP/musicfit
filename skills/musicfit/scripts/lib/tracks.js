"use strict";

// The sound tracks of a video that has several: which of them a player gives
// together, how ffmpeg reads those as one, and how a report names them. A
// recorder can keep the computer's own sound and the microphone apart, as two
// tracks of one file, and whoever takes the first alone loses the voice. How such a
// track is brought to both ears where a recorder has it on one side alone, and how it is
// kept on its own clock where packets of it are missing. And how long a video's last
// picture stands, where ffmpeg does not say it.
//
// This file is the same in every kit that has it.

const fs = require("node:fs");

// An index is walked box by box, by their heads alone. One of a film of hours
// has a few hundred of them here; a file made to have more is not read on.
const BOXES_MOST = 20_000;
// And as many rows of a track's times: one is enough for most, and a recorder whose
// clock wavers writes one for nearly every fiftieth of a second.
const ROWS_MOST = 2_000_000;

// The index of an MP4 or a MOV, open as `fd`: its `tracks` in their order, each with
// its `kind`, "soun" or "vide", its box and its `media`'s; how many parts of a second
// the movie's `clock` counts, in which its edits are; whether the file goes on in
// `parts`, as one written in fragments does, with a part of the times in each; and what
// reads it: read(at, length), the bytes there or null, inside(name, box), the first box
// of that name in another, and timesOf(media), where the rows of a track's times stand
// (its stts), each how many pieces and how long one of them stands: { from, end, rows,
// scale }. Null for a file that has no index.
function indexOf(fd) {
  const size = fs.fstatSync(fd).size;
  const read = (at, length) => {
    const bytes = Buffer.alloc(length);
    return at >= 0 && fs.readSync(fd, bytes, 0, length, at) === length ? bytes : null;
  };
  let left = BOXES_MOST;
  // The boxes from one place to another: [name, where what it holds begins,
  // where it ends].
  const boxes = function* (from, to) {
    for (let at = from; at + 8 <= to; ) {
      const head = left-- > 0 ? read(at, 8) : null;
      if (!head) return;
      let length = head.readUInt32BE(0);
      let body = at + 8;
      if (length === 1) {
        const long = read(at + 8, 8);
        length = long ? Number(long.readBigUInt64BE(0)) : 0;
        body += 8;
      } else if (length === 0) length = to - at;
      if (length < body - at) return;
      yield [head.toString("latin1", 4), body, Math.min(to, at + length)];
      at += length;
    }
  };
  const inside = (name, [, from, to]) => {
    for (const box of boxes(from, to)) if (box[0] === name) return box;
    return null;
  };
  // How many parts of a second a header counts, `mdhd` or `mvhd`, whose times are the
  // long ones in its version 1.
  const scaleOf = (header) => {
    const version = header && read(header[1], 1);
    const scale = version && read(header[1] + (version[0] === 1 ? 20 : 12), 4);
    return scale ? scale.readUInt32BE(0) : 0;
  };
  const timesOf = (media) => {
    const scale = scaleOf(inside("mdhd", media));
    const times = ["minf", "stbl", "stts"].reduce((box, name) => box && inside(name, box), media);
    const rows = times && read(times[1] + 4, 4);
    return rows && scale ? { from: times[1] + 8, end: times[2], rows: rows.readUInt32BE(0), scale } : null;
  };
  const moov = inside("moov", ["", 0, size]);
  if (!moov) return null;
  const tracks = [];
  for (const box of boxes(moov[1], moov[2])) {
    if (box[0] !== "trak") continue;
    const media = inside("mdia", box);
    const handler = media && inside("hdlr", media);
    const kind = handler && read(handler[1] + 8, 4);
    if (kind) tracks.push({ kind: kind.toString("latin1"), box, media });
  }
  return { tracks, clock: scaleOf(inside("mvhd", moov)), parts: inside("mvex", moov) !== null, read, inside, timesOf };
}

// What the index of an MP4 or a MOV, open as `fd`, says of each of its sound
// tracks, in its order: whether the track is on (the first flag of its tkhd),
// the group of those that stand for one another, of which a player plays one
// (its alternate_group, 0 for none), how many seconds it `lasts`, and its longest
// `pause`, for how many of them one piece of its sound stands before the next at
// most (its stts), both null where the index does not hold all the times, as that of
// a file written in fragments. ffprobe tells the first alone. Null for a file whose
// index says no such thing.
function statedSound(fd) {
  const index = indexOf(fd);
  if (!index) return null;
  const { read, inside, timesOf } = index;
  const unsaid = { pause: null, lasts: null };
  const said = (media) => {
    const times = timesOf(media);
    if (!times) return unsaid;
    const end = Math.min(times.end, times.from + 8 * Math.min(times.rows, ROWS_MOST));
    let [most, all] = [0, 0];
    for (let at = times.from; at + 8 <= end; ) {
      const bytes = read(at, Math.min(65_536, end - at));
      if (!bytes) break;
      for (let row = 0; row + 8 <= bytes.length; row += 8) {
        const [many, stands] = [bytes.readUInt32BE(row), bytes.readUInt32BE(row + 4)];
        if (many) most = Math.max(most, stands);
        all += many * stands;
      }
      at += bytes.length;
    }
    return all ? { pause: most / times.scale, lasts: all / times.scale } : unsaid;
  };
  const tracks = [];
  for (const { kind, box, media } of index.tracks) {
    if (kind !== "soun") continue;
    const header = inside("tkhd", box);
    const head = header && read(header[1], 4);
    // The times before it take 20 bytes, or 32 where they are the long ones.
    const group = head && read(header[1] + 4 + (head[0] === 1 ? 32 : 20) + 8 + 2, 2);
    if (!group) return null;
    tracks.push({ on: (head[3] & 1) === 1, group: group.readInt16BE(0), ...(index.parts ? unsaid : said(media)) });
  }
  return tracks.length ? tracks : null;
}

// What the index of an MP4 or a MOV, open as `fd`, says of the end of its picture track,
// the `nth` of those it has: { lasts, until }, in seconds, each null where it is not said.
// `lasts` is how long the last picture stands that the file stores, by the last row of its
// times, and `until` where the list of its edits ends, on the file's clock. Null for a file
// with no such track, and for one written in fragments, whose packets say it all.
function statedEnd(fd, nth = 0) {
  const index = indexOf(fd);
  const track = index && !index.parts && index.tracks.filter(({ kind }) => kind === "vide")[nth];
  if (!track) return null;
  const { read, inside, timesOf } = index;
  const times = timesOf(track.media);
  const at = times ? times.from + 8 * (times.rows - 1) : 0;
  const row = times && times.rows && at + 8 <= times.end && read(at, 8);
  const lasts = row && row.readUInt32BE(0) && row.readUInt32BE(4) ? row.readUInt32BE(4) / times.scale : null;
  // Each edit takes 12 bytes, or 20 with long times, and one of no length goes to the end.
  const list = ["edts", "elst"].reduce((box, name) => box && inside(name, box), track.box);
  const head = list && read(list[1], 8);
  const [many, each] = head ? [head.readUInt32BE(4), head[0] === 1 ? 20 : 12] : [0, 0];
  const rows = many && index.clock && many <= BOXES_MOST && list[1] + 8 + many * each <= list[2] && read(list[1] + 8, many * each);
  const edits = rows ? Array.from({ length: many }, (_, n) => (each === 20 ? Number(rows.readBigUInt64BE(n * each)) : rows.readUInt32BE(n * each))) : [];
  const until = edits.length && edits.every((lasting) => lasting > 0) ? edits.reduce((sum, lasting) => sum + lasting, 0) / index.clock : null;
  return { lasts, until };
}

// How long the picture shown last stands in such a file, in seconds, null where nothing says
// it: it comes `at` a second of the file's clock, `own` stands beside its packet, `tail`
// beside the last packet of the file, whose picture may be shown `before` it, and `said` is
// what statedEnd() read. A packet says how long it is until the next one is decoded. That is
// how long its picture is shown only where they are stored in the order they are shown in: of a
// recording that ffmpeg left the repeated frames out of, the last picture can be followed by
// one shown before it, and seconds stand beside it that are no time of its own. It stands no
// longer than the last one stored, whose length ffmpeg gives until its version 9.1, which says
// how long it is until the next one is shown. And it is gone where the edits end, whose list
// whoever wrote the file made by the pictures' own times, in parts of a second of its own.
const NEAR = 0.002;
function lastStands({ at, own, tail, before }, said) {
  const { lasts, until } = said || {};
  const known = [own, (before && lasts) || tail].filter((seconds) => seconds > 0);
  const stands = known.length ? Math.min(...known) : Infinity;
  if (until > at + NEAR && until < at + stands - NEAR) return until - at;
  return known.length ? stands : null;
}

// Whether this ffmpeg reads a track: it names the form it is in, and was not seen to
// have no decoder for it (`undecoded`). An iPhone writes its spatial sound so, beside
// the same sound in stereo: ffmpeg up to 8 has no name for that form, and ffmpeg 9 has
// one and no decoder, as none has for MPEG-H.
const readable = ({ codec, undecoded = false }) => Boolean(codec) && !/^(none|unknown)$/.test(codec) && !undecoded;

// Whether that is left open by ffprobe, which says how the samples of a track come
// (`samples`, null where it does not) of one it decodes. It does not say it either of
// some it decodes whose sound begins far into the file, as DTS, so ffmpeg itself is
// asked for the first sound of such a track, and noDecoder() reads what it says.
const unsure = ({ codec, samples, channels }) => readable({ codec }) && samples === null && channels > 0;
const noDecoder = (said) => /\bno decoder found for: |^Decoder \(codec \S+\) not found for /m.test(said);

// Which of a video's sound tracks are heard as it plays, as their places in
// `tracks`, rising: every one that is on, but of those that stand for one another
// the first alone, and where none is on, the first. `tracks` are what ffprobe
// names, in its order, each with its `codec`, and `stated` what the file's own
// index says of them (statedSound()), or null. A file that says nothing, or not
// of as many, is taken as most players take it: by its first track.
function heardOf(tracks, stated = null) {
  const can = tracks.map((track, at) => ({ at, ok: readable(track), ...(stated && stated.length === tracks.length ? stated[at] : { on: at === 0, group: 0 }) })).filter((track) => track.ok);
  if (!can.length) return tracks.length ? [0] : [];
  const on = can.filter((track) => track.on);
  if (!on.length) return [can[0].at];
  const groups = new Set();
  return on.filter(({ group }) => group === 0 || (!groups.has(group) && groups.add(group))).map(({ at }) => at);
}

// A microphone on one input of an audio interface is recorded on one side alone, and a
// balanced cable in a stereo input gives a sound twice, once upside down. The first is
// heard on one ear, and the second is gone wherever the two sides are added up, as on a
// phone's one speaker. What tells them are four levels in dB, those of the left side of a
// track of two channels, of its right one, of half their sum and of half their difference,
// over all of it that is used: SIDES has ffmpeg's astats write them as it reads the track,
// at -loglevel info, and sidesSaid() reads them out of its words. Sides counts them from
// the samples, the two sides in turn, as many at a time as are there.
const SIDES = "pan=4c|c0=c0|c1=c1|c2=0.5*c0+0.5*c1|c3=0.5*c0-0.5*c1,astats=measure_perchannel=RMS_level:measure_overall=none";
const sidesSaid = (said) => [...said.matchAll(/RMS level dB: (\S+)/g)].slice(-4).map(([, level]) => (/\d/.test(level) ? Number(level) : -Infinity));
class Sides {
  constructor() {
    this.sums = [0, 0, 0];
    this.pairs = 0;
  }
  // The samples from the place `from` up to `to`, whole pairs of them.
  take(samples, from = 0, to = samples.length) {
    let [left, right, both] = this.sums;
    for (let i = from; i < to; i += 2) {
      left += samples[i] ** 2;
      right += samples[i + 1] ** 2;
      both += samples[i] * samples[i + 1];
    }
    this.sums = [left, right, both];
    this.pairs += (to - from) / 2;
    return this;
  }
  levels() {
    const [left, right, both] = this.sums;
    return [left, right, (left + right + 2 * both) / 4, (left + right - 2 * both) / 4].map((sum) => 10 * Math.log10(Math.max(0, sum) / Math.max(1, this.pairs)));
  }
}

// Which of the two such a track is: "left" or "right", the side it is on, "against" where
// one side takes the other away, or null for any other and for one in which nothing is
// heard. The sides of real recordings lie within 10 dB of each other, and the empty one
// 50 dB or more under the other, with the noise of an open input on it or what a codec
// leaves there. Opus at 24 kb/s leaves more, 19 dB under it, and such a sound stays as it is.
const APART = 20;
const FAINT = -70;
function sideOf([left, right, sum, difference]) {
  if (!(Math.max(left, right) > FAINT)) return null;
  if (Math.abs(left - right) >= APART) return left > right ? "left" : "right";
  return difference - sum >= APART ? "against" : null;
}

// What brings such a track to both: the two added, so that a word somebody says on the
// other side is kept, or, where they take each other away, the left one alone: half their
// difference would be as loud, but without all that is the same on both, as the music
// under a voice. onBoth() has ffmpeg do it, in floats, as whole numbers stop at full scale,
// and toBoth() does it to the samples, in their place.
const onBoth = (side) => (side === "against" ? "pan=stereo|c0=c0|c1=c0" : "aformat=sample_fmts=fltp,pan=stereo|c0=c0+c1|c1=c0+c1");
// Whatever is on both sides of the first comes twice as loud out of that, a bell of the
// computer's beside a microphone, and it can go over full scale. Where nothing behind it
// sets the peaks, this holds them a dB under it, and leaves the rest as it is.
const HELD = "alimiter=level=0:limit=0.891:attack=1:release=50";
function toBoth(samples, side, from = 0, to = samples.length) {
  const b = side === "against" ? 0 : 1;
  for (let i = from; i < to; i += 2) samples[i] = samples[i + 1] = samples[i] + b * samples[i + 1];
}
// What is said of it, `of` the sound in words and `now` what a run made of it.
const sideWords = (side, of, now) =>
  side === "against"
    ? `The two sides of ${of} take each other away, as a cable wired the other way round gives them: on a phone's one speaker little or nothing of it is heard. ${now}`
    : `${of[0].toUpperCase()}${of.slice(1)} is on the ${side} side alone, as a microphone on one input of an audio interface is recorded. ${now}`;

// ffmpeg brings a sound to other channels only where its own have places it knows: a front
// one among them, both of each pair and none it has no name for. A MiniDV tape that iMovie
// or Final Cut captured has four, of which two or all are marked as not in use, a clip has
// been seen with two for the bass, and a camera for 360 degrees writes directions, and each
// ended in "Input channel layout '4 channels (FL+FR+UNSD+UNSD)' is not supported". Of two
// with one name it takes the first and says nothing. `layout` is what ffmpeg calls the
// channels of a track, and this is the filter that gives them places it takes, before
// anything else is done to them, or "" where it takes them as they are.
//
// Where a left and a right one are there, each of a name that fits beside them keeps it, and
// else the first two in use are those; one that is in use alone is on both, also a middle one
// beside its bass, which ffmpeg would make half as strong, and so is what comes from all
// round in a film of 360 degrees, below the two for the head where it has them. Any other in
// use goes to a place that is free, so that none is lost: two and two behind, to the sides
// and so on, and one alone to the middle, or behind it where it came from there.
const PLACES = ["FL", "FR", "FC", "LFE", "BL", "BR", "FLC", "FRC", "BC", "SL", "SR", "TFL", "TFR"];
const PAIRS = [["FL", "FR"], ["BL", "BR"], ["SL", "SR"], ["FLC", "FRC"], ["TFL", "TFR"]];
function placed({ layout = "" }) {
  const at = new Map();
  const map = () => {
    const names = PLACES.filter((name) => at.has(name));
    return `channelmap=map=${names.map((name) => at.get(name)).join("|")}:channel_layout=${names.join("+")}`;
  };
  const [round, order, head] = /^ambisonic (\d)(\+stereo)?/.exec(layout) || [];
  if (round) {
    const n = head ? (Number(order) + 1) ** 2 : 0;
    if (head) at.set("FC", 0);
    return map(at.set("FL", n).set("FR", head ? n + 1 : n));
  }
  // A left and a right total, with those behind in them.
  if (layout === "downmix") return map(at.set("FL", 0).set("FR", 1));
  const said = /^\d+ channels \((.+)\)$/.exec(layout);
  const names = said ? said[1].split("+").map((name) => name.replace(/@.*/, "")) : [];
  if (names.length < 2) return "";
  const there = (name) => names.includes(name);
  const lone = names.filter((name) => PAIRS.some((pair) => pair.includes(name) && !pair.every(there)));
  // What ffmpeg leaves out of two sides, and rightly: the bass, and a stereo mix of the rest.
  // Of others it knows, as a pair far to the sides, it says nothing and they are gone.
  const aside = (name) => /^(?:LFE|D[LR]$)/.test(name);
  const strange = names.some((name) => !PLACES.includes(name) && !aside(name));
  if ((there("FL") || (there("FC") && !names.every((name) => name === "FC" || aside(name)))) && !lone.length && !strange && new Set(names).size === names.length) return "";
  const used = names.flatMap((name, n) => (/^(?:NONE|UNSD)$/.test(name) ? [] : [n]));
  const heard = used.some((n) => !aside(names[n])) ? used.filter((n) => !aside(names[n])) : used;
  if (!PAIRS[0].every(there)) at.set("FL", heard[0] ?? 0).set("FR", heard[1] ?? heard[0] ?? 1);
  else for (const name of PLACES) if (there(name) && !lone.includes(name)) at.set(name, names.indexOf(name));
  const rest = heard.filter((n) => ![...at.values()].includes(n));
  for (const pair of PAIRS) if (rest.length > 1 && !pair.some((name) => at.has(name))) for (const name of pair) at.set(name, rest.shift());
  for (const n of rest.slice(0, 2)) {
    const free = (/^[BS]/.test(names[n]) ? ["BC", "FC"] : ["FC", "BC"]).find((name) => !at.has(name));
    if (free) at.set(free, n);
  }
  return map();
}

// How many channels a track has then.
const wideOf = (track) => (/channel_layout=(\S+)$/.exec(placed(track)) || [, ""])[1].split("+").filter(Boolean).length || track.channels;

// ffmpeg's AAC encoder takes a sound by the names of its channels, and no single one named
// the left, nor the six of a film as editing programs write them: left, middle, right, the
// two behind, the bass. These sets of them an AAC holds by a number. Any other it writes
// with a description of its own, which not every player takes and ffmpeg reads back under
// other names: of four with two at the sides, as an AC-3 has them, the left one of those is
// in the middle then. A sound of which nothing is named goes as one of these.
const AAC_KEEPS = ["mono", "stereo", "3.0", "4.0", "5.0", "5.1", "7.1"];
const aacKeeps = ({ layout = "" }) => /^(?:|unknown)$/.test(layout) || AAC_KEEPS.includes(layout);

// Two tracks of one channel each that are named the left and the right one are one sound in
// stereo, as an editing program writes it for a broadcaster: each stays on its own side,
// "left" or "right". Any other track is on both, null here, and so are the two where they
// are marked as `both` (lopsided()).
const isNamed = ({ channels, layout }, name) => channels === 1 && layout === `1 channels (${name})`;
function ownSide(track, tracks) {
  if (track.both || !["FL", "FR"].every((name) => tracks.some((one) => isNamed(one, name)))) return null;
  return isNamed(track, "FL") ? "left" : isNamed(track, "FR") ? "right" : null;
}

// Those of the two that belong on both sides after all: one microphone on a recorder with two
// inputs leaves its voice on one of them and nothing, or a hiss, on the other. `loud` is how
// loud each of `tracks` is, in LUFS or in dB, null where nothing is heard. None where each of
// the two sides holds something, or where there are no such two.
function lopsided(tracks, loud) {
  const own = tracks.map((one) => ownSide(one, tracks));
  const [left, right] = ["left", "right"].map((side) => Math.max(...loud.map((level, n) => (own[n] === side ? (level ?? -Infinity) : -Infinity))));
  return Math.abs(left - right) >= APART ? tracks.filter((_, n) => own[n]) : [];
}

// A track on the two sides it is heard on, in floats: one channel goes to both by
// pan, as a plain change of the layout takes 3 dB from it, or to its `own` side alone, and so
// does one of two channels that is on one `side` alone (sideOf()).
const ONE = { left: "pan=stereo|c0=c0|c1=0*c0,", right: "pan=stereo|c0=0*c0|c1=c0," };
const onTwoSides = ({ channels, side = null, own = null }) => `${side ? `${onBoth(side)},` : channels === 1 ? ONE[own] || "pan=stereo|c0=c0|c1=c0," : ""}aformat=sample_fmts=fltp:channel_layouts=stereo`;

// What stands before a meter of one track, so that a click alone is not taken for
// silence. ffmpeg's reads four tenths of a second at a time, says nothing of a sound
// shorter than that, and leaves out what is left behind the last whole tenth. So silence
// comes behind each: up to half a second, and a tenth more.
const TO_METER = "apad=whole_dur=0.5,apad=pad_dur=0.1";

// The clock of a sound: when each of its packets is heard, by its own times.
//
// ffmpeg's aresample lays a sound on that clock, but it lets it run up to a tenth of a
// second off before it puts silence in or takes samples out. So a sound that lost a few
// packets as it was recorded came that much early behind there, and one of clips joined
// as they are, whose sound runs a little longer than their picture, later with each of
// them, until a tenth of a second of it was cut out at once. Where the packets come
// evenly between those places it is told to do so from 5 ms on, and else from the least
// of FILLS at which it does so there alone: the times of some recordings waver by more
// than that, or drift, and each correction of a sound that is whole is a click.
const FILLS = [0.005, 0.01, 0.02, 0.04];
// From where on aresample does it by itself.
const FILLED = 0.1;
// ffmpeg's loudnorm holds three seconds of a sound back and writes the last 2.9 of them in
// one piece, up to a tenth of a second late by its times, though nothing is missing there.
// So the sound of a file it was used on has a hole that far before its end, or a little less
// where it was cut to the picture, and one of clips joined after it one so far before each
// joint. No silence belongs in it.
const LOUDNORM = 2.9;
// The codecs whose packets all hold as many samples, and how many those can be.
const EVEN = /^(?:aac|mp2|mp3|ac3|eac3|opus|alac|amr_nb|amr_wb)$/;
const SAMPLES = [160, 240, 320, 384, 480, 512, 576, 640, 960, 1024, 1152, 1536, 1920, 2048, 2880, 4096, 4608];
// A correction the other way within so many packets is one of times that waver.
const WAVERS = 10;
// The most packets it is told by: two days of sound.
const PACKETS_MOST = 8_000_000;
class Clock {
  // The sound's `codec` and `rate`, which framecrc says in the head of what read() is given,
  // as it does what its channels are called (`layout`, for placed()).
  constructor({ codec = "", rate = 0 } = {}) {
    Object.assign(this, { codec, rate, layout: "", unit: 0, rest: "", at: [], lasts: new Map() });
  }
  // A packet: its second, and how long it lasts by what the file states.
  take(at, lasts) {
    if (!Number.isFinite(at) || this.at.length >= PACKETS_MOST) return;
    this.at.push(at);
    this.lasts.set(lasts, (this.lasts.get(lasts) || 0) + 1);
  }
  // What ffmpeg's framecrc writes of the one stream it is given, a chunk at a time.
  read(chunk) {
    const lines = (this.rest + chunk.toString("latin1")).split("\n");
    this.rest = lines.pop();
    for (const line of lines) this.line(line);
  }
  line(text) {
    const [, name, value] = /^#(tb|sample_rate|codec_id|channel_layout_name) 0: (.*\S)/.exec(text) || [];
    if (name === "codec_id") this.codec = value;
    else if (name === "channel_layout_name") this.layout = value;
    else if (name === "sample_rate") this.rate = Number(value);
    else if (name) this.unit = value.split("/").reduce((a, b) => a / b);
    else if (/^0,/.test(text)) {
      const [, , pts, lasts] = text.split(",").map(Number);
      if (Math.abs(pts) < 1e15) this.take(pts * this.unit, lasts * this.unit);
    }
  }
  // How long the sound of each packet is, to the sample, or null where they do not all hold
  // as much. A file can count its times in thousandths, a Matroska or an FLV by leaving the
  // rest off, and an MP4 states a packet before a hole as long as till the next.
  long() {
    if (this.rest) this.line(this.rest);
    this.rest = "";
    const { at, rate } = this;
    if (at.length < 3 || !(rate > 0) || !EVEN.test(this.codec)) return null;
    const [usual] = [...this.lasts].sort(([, a], [, b]) => b - a)[0];
    // Opus alone can change it on the way, as where clips of two recorders are joined.
    const others = [...this.lasts].reduce((sum, [lasts, n]) => (Math.abs(lasts - usual) > 0.002 ? sum + n : sum), 0);
    if (this.codec === "opus" && others > at.length / 10) return null;
    const off = (n) => Math.abs(n / rate - usual);
    const n = SAMPLES.reduce((best, one) => (off(one) < off(best) ? one : best));
    return off(n) < 0.001 ? n / rate : null;
  }
  // Where the sound leaves its clock by a step: from how far off on (`most`, the least of
  // FILLS), and each step as the packet it is at and its seconds, or null where the packets
  // do not tell or it is loudnorm's.
  steps() {
    const long = this.long();
    if (long === null) return null;
    const { at } = this;
    for (const most of FILLS) {
      let due = at[0];
      const put = [];
      const good = at.every((now, i) => {
        const by = now - due;
        const right = Math.abs(by) <= most;
        if (!right) {
          const sudden = now - at[i - 1] - long;
          const last = put[put.length - 1];
          if (Math.abs(sudden) < Math.abs(by) / 2 || (last && i - last.i <= WAVERS && last.by > 0 !== by > 0)) return false;
          put.push({ i, by });
          due = now;
        }
        due += long;
        return true;
      });
      if (!good) continue;
      const holes = put.flatMap(({ i, by }, n) => (by > 0 ? [(n + 1 < put.length ? put[n + 1].i : at.length) - i] : []));
      const late = holes.filter((packets) => packets * long > LOUDNORM - 0.1 - long && packets * long < LOUDNORM + 2 * long);
      return late.length && late.length >= holes.length / 2 ? null : { most, put };
    }
    return null;
  }
  // From how many seconds off its clock on the sound is to be put right, or null where
  // aresample's own tenth does as well, or nothing tells.
  fill() {
    const { most, put } = this.steps() || { put: [] };
    return put.some(({ by }) => Math.abs(by) <= FILLED) ? most : null;
  }
  // The same of a sound that else is read as its packets come, one behind the other: null
  // where none is missing, or its times jump, as in a damaged file. None is where clips
  // joined as they are overlap, nor where the second packet comes late: an MP4 ffmpeg wrote
  // into a pipe says so that the whole sound begins as much later.
  apart() {
    const { most, put } = this.steps() || { put: [] };
    return put.some(({ i, by }) => i > 1 && by > 0) && put.every(({ by }) => Math.abs(by) < PAUSE_MOST) ? most : null;
  }
}
// That for the options of an aresample that lays a sound on its clock.
const filling = ({ fill = null }) => (fill ? `:min_hard_comp=${fill}` : "");

// The graph that reads the tracks as one, each from `[<input>:<index>]` of the
// file, to the label `out`: from the second `start` of the file's own clock on,
// which is the sound's 0, and `seconds` long. Each is silent where it has nothing,
// in two channels and at its own level. They are added as they are, so the sum can
// go over full scale: it is in floats, and what comes after it sets its level.
//
// `inputs` are the numbers of the inputs the file is opened as for each track, all
// 0 where it is opened once. From one input ffmpeg holds what it reads of the other
// tracks, and of a picture beside them, until one that begins late or pauses goes
// on: 2.3 GB for a voice that begins 28 minutes in, which an input each makes 0.9.
//
// A track is cut at the end before its gaps are filled, as a time that jumps
// hours on, as in a damaged file, had ffmpeg fill those hours with silence and
// hold it. And its clock is set to 0 before that, as aresample counts its
// first_pts at the rate of what it is given and not at the one it gives.
//
// The adding is amerge's and pan's, two tracks at a time, as pan takes 64 channels
// at most. By amix, ffmpeg 4.4 and 6.1 lose the rest of the first track where
// another one of the same file ends before it, whether they are padded or not.
function asOne(tracks, { start = 0, seconds, rate = 48000, out = "one", inputs = [] }) {
  const names = (track) => placed(track) && `${placed(track)},`;
  const clock = (track) => `${names(track)}atrim=end=${(start + seconds).toFixed(6)},asetpts=PTS-round(${start.toFixed(6)}/TB),aresample=${rate}:async=1:first_pts=0${filling(track)}`;
  const end = `apad=whole_dur=${seconds.toFixed(6)},atrim=end_sample=${Math.round(seconds * rate)}`;
  const last = tracks.length - 1;
  const each = tracks.map((track, n) => `[${inputs[n] || 0}:${track.index}]${clock(track)},${onTwoSides({ ...track, own: ownSide(track, tracks) })},${end}[${out}${last ? n : ""}]`);
  const sums = tracks.slice(1).map((_, n) => `[${n ? `${out}s${n}` : `${out}0`}][${out}${n + 1}]amerge=inputs=2,pan=stereo|c0=c0+c2|c1=c1+c3[${n + 1 < last ? `${out}s${n + 1}` : out}]`);
  return [...each, ...sums].join(";");
}

// Where the one sound of several tracks ends, in seconds: with the last of them. Of each
// of `tracks` the file says where it begins and ends, and what its longest `pause` is,
// null or nothing where it does not say (statedSound()). `picture` is where the picture
// ends, null where there is none or nothing says it.
//
// A damaged file can have a track whose times jump, by the minutes a computer slept or
// by ten hours, and all that would be read, and written, as silence. Such a track is
// heard as far as the picture and the others go: { end, late }, `late` the places of
// those in `tracks`. It is one with a pause of more than ten minutes, or that begins as
// long after all the rest has ended, and that ends as long after it. Nothing real is like
// that, while a voice does go on for an hour after a picture that stands still. Of a file
// that does not say how long the pauses are it is a track that ends an hour after the
// picture and after another track.
const PAUSE_MOST = 600;
const PAST_MOST = 3600;
function soundEnd(tracks, picture = null) {
  const said = tracks.every(({ pause = null }) => pause !== null);
  const odd = new Set();
  let rest = picture;
  if (said) {
    for (const [n, { begin, end, pause }] of [...tracks.entries()].sort(([, a], [, b]) => a.begin - b.begin)) {
      if (pause > PAUSE_MOST || (rest !== null && begin > rest + PAUSE_MOST)) odd.add(n);
      else rest = Math.max(rest ?? end, end);
    }
  } else if (picture !== null) rest = Math.max(picture, Math.min(...tracks.map(({ end }) => end)));
  const past = (end, n) => rest !== null && (said ? odd.has(n) && end > rest + PAUSE_MOST : end > rest + PAST_MOST);
  const late = tracks.flatMap(({ end }, n) => (past(end, n) ? [n] : []));
  return { end: Math.max(...tracks.map(({ end }, n) => (late.includes(n) ? rest : end))), late };
}
// What is said of those, `numbers` theirs, heard up to `end`.
const lateWords = (numbers, end, of) => `The times of sound track${numbers.length > 1 ? "s" : ""} ${inWords(numbers)} of ${of} jump to long after the rest of it, as in a damaged file, so ${numbers.length > 1 ? "they are" : "it is"} heard up to ${end.toFixed(1)} s`;

// The highest number such a track is named by: files have two, an editor's some more.
const MOST = 99;

// The tracks a run was told to hear, as "2", 2, "1,2" or [1, 2] names them, counted
// from 1: their numbers from 0 on, each once and in order, or null for what names none.
function tracksAsked(value) {
  const list = Array.isArray(value) ? value : typeof value === "string" ? value.split(",") : [value];
  const numbers = list.map((one) => (typeof one === "number" || (typeof one === "string" && /^\s*\d+\s*$/.test(one)) ? Number(one) : NaN));
  if (!numbers.length || !numbers.every((n) => Number.isInteger(n) && n >= 1 && n <= MOST)) return null;
  return [...new Set(numbers)].sort((a, b) => a - b).map((n) => n - 1);
}

// Those tracks in words, each `track` its number: "1 (stereo, silent) and 2 (mono,
// -19.2 LUFS)", the loudness of each from `loud` where it was measured, null for
// one in which nothing is heard.
const inWords = (words) => (words.length > 1 ? `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}` : words[0]);
function tracksWords(tracks, loud = null) {
  const wide = (n) => (n === 1 ? "mono" : n === 2 ? "stereo" : `${n} channels`);
  const level = (x) => (x === null ? "silent" : `${x.toFixed(1)} LUFS`);
  return inWords(tracks.map(({ track, channels }, n) => `${track} (${[...(channels > 0 ? [wide(channels)] : []), ...(loud ? [level(loud[n])] : [])].join(", ")})`.replace(" ()", "")));
}

module.exports = { statedSound, statedEnd, lastStands, heardOf, tracksAsked, tracksWords, inWords, SIDES, sidesSaid, Sides, sideOf, onBoth, HELD, toBoth, sideWords, placed, wideOf, AAC_KEEPS, aacKeeps, ownSide, lopsided, onTwoSides, Clock, filling, TO_METER, asOne, soundEnd, PAUSE_MOST, lateWords, readable, unsure, noDecoder, MOST };
