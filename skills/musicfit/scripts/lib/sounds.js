"use strict";

// The sound tracks of a video, given as the video, the voice or the track: which
// of several are heard, those read and added up as the one sound a player makes of
// them, and what a run says of it. The rule is the kits' (tracks.js). A file with
// one is read by decode() alone.

const fs = require("node:fs");
const path = require("node:path");
const { RATE, run, decode, measure, where, opening } = require("./audio");
const { blocks } = require("./breathe");
const { statedSound, heardOf, readable, noDecoder, soundEnd, PAUSE_MOST, TO_METER, Sides, sideOf, toBoth, sideWords, ownSide, lopsided, tracksWords, inWords } = require("./tracks");
const { ownLines } = require("./unread");
const { beside, channelsIn, lengthIn, PAST, LENGTH_MOST } = require("./video");

// What the index of an MP4 or a MOV says of its sound tracks, or null.
function stated(file) {
  if (opening(file).format !== "mov") return null;
  const fd = fs.openSync(where(file), "r");
  try {
    return statedSound(fd);
  } finally {
    fs.closeSync(fd);
  }
}

// The sound tracks a run hears of a file: `tracks`, all it has, `all`, how many of
// them ffmpeg can read, which is how many a note counts, and `heard`, those the run
// reads. Each has its number from 1 (`track`), its place (`stream`), its channels, what
// the index says of its times (`lasts`, `pause`, see tracks.js) and, of several, its first
// moment (`first`, see firstOf()). `asked` are the ones --sound-tracks names, from 0, or
// null for those a player plays, and `known` what probe() read of the video. Null for a
// track or a voice that is read as ever, by its first sound: one whose index states no
// second one, or that is of a kind that says nothing of them, as nothing is asked of
// ffmpeg then that was not asked before.
async function heardIn(file, asked = null, known = null) {
  const says = stated(file);
  if (!known && !asked && !(says && says.length > 1)) return null;
  const tracks = (known || (await beside(opening(file).input)).sounds).map((one, stream) => ({ ...one, stream, track: stream + 1 }));
  if (says && says.length === tracks.length) for (const [n, { lasts, pause }] of says.entries()) Object.assign(tracks[n], { lasts, pause });
  // The first moment of each says what its codec's name does not: whether ffmpeg has
  // a decoder for it, and the channels its sound comes in. A file says nothing of
  // those of one that begins late in an MPEG-TS, and an MP4 can call one stereo that
  // is mono, as ffmpeg 4.4 writes DTS.
  if (tracks.length > 1) for (const one of tracks) {
    one.first = await firstOf(file, one);
    one.undecoded = one.first.undecoded;
    one.channels = one.first.channels || one.channels;
    one.layout = one.first.layout || one.layout;
  }
  const name = path.basename(file);
  if (asked) {
    const past = asked.filter((n) => n >= tracks.length).map((n) => n + 1);
    if (past.length) throw new Error(`--sound-tracks asks for ${inWords(past)}, and ${name} has ${tracks.length > 1 ? `${tracks.length} sound tracks` : tracks.length ? "one sound track" : "no sound track"}`);
    const unread = asked.filter((n) => !readable(tracks[n])).map((n) => n + 1);
    if (unread.length) throw new Error(`--sound-tracks asks for ${inWords(unread)}, which this ffmpeg does not read in ${name}`);
  }
  return { all: tracks.filter(readable).length, asked: Boolean(asked), tracks, heard: (asked || heardOf(tracks, says)).map((n) => tracks[n]) };
}

// Those of the tracks heard that are not known to be silent: `level` is the loudness
// of each once it is measured, null for one in which nothing is heard.
const playing = (sounds) => sounds.heard.filter((one) => one.level !== null);

// Whether a file's sound is that of several tracks added up.
const several = (sounds) => Boolean(sounds) && playing(sounds).length > 1;

// When a track's first sound comes on the file's own clock, Infinity for one that
// holds nothing or that ffmpeg has no decoder for (`undecoded`), its channels, and how
// long the file says it is, 0 where it does not.
async function firstOf(file, { stream }) {
  try {
    const { chunks, stderr } = await run(["-v", "info", "-nostats", "-copyts", ...opening(file).input, "-map", `0:a:${stream}`, "-frames:a", "1", "-f", "framecrc", "pipe:1"]);
    const said = Buffer.concat(chunks).toString("utf8");
    const tb = /^#tb 0: (\d+)\/(\d+)/m.exec(said);
    const first = /^0, *-?\d+, *(-?\d+),/m.exec(said);
    const layout = /^#channel_layout_name 0: (.*)$/m.exec(said);
    return { at: tb && first ? (Number(first[1]) * Number(tb[1])) / Number(tb[2]) : Infinity, layout: layout ? layout[1] : "", channels: channelsIn(layout ? layout[1] : ""), length: lengthIn(stderr), undecoded: false };
  } catch (err) {
    if (err.unstarted || err.stopped) throw err;
    return { at: Infinity, channels: 0, length: 0, undecoded: noDecoder(ownLines(err.said, where(file))) };
  }
}

// How a file is read that starts where its sound does: `from` where the first of its
// tracks begins, and `most` seconds on. A damaged one can have a track whose times jump,
// by minutes or by hours (soundEnd() in tracks.js), and those are not filled with
// silence: the ones in `jumps` have such a pause closed up as they are read, as nothing
// goes on beside it, and those in `late` only begin long after the others have ended. Of
// a file that does not say how long its tracks are, a track is late that begins more than
// the hour the longest file is after the first.
function span(tracks) {
  const there = tracks.filter(({ first }) => Number.isFinite(first.at));
  const from = there.length ? Math.min(...there.map(({ first }) => first.at)) : 0;
  const most = (Math.max(...tracks.map(({ first }) => first.length)) || LENGTH_MOST) + PAST;
  if (!there.every(({ lasts }) => lasts > 0)) return { from, most, jumps: [], late: there.filter(({ first }) => first.at > from + LENGTH_MOST) };
  const past = soundEnd(there.map(({ first, lasts, pause }) => ({ begin: first.at, end: first.at + lasts, pause })));
  const odd = past.late.map((n) => there[n]);
  const late = odd.filter(({ first }) => first.at >= past.end);
  return { from, most, late, jumps: there.every(({ pause }) => pause > PAUSE_MOST) ? there : odd.filter((one) => !late.includes(one)) };
}

// How loud a sound is, or null for one in which nothing is heard.
async function levelOf(x) {
  const { integrated } = await measure(x, { before: `${TO_METER},` });
  return Number.isFinite(integrated) ? integrated : null;
}

// decode() for the tracks `sounds` says are heard (heardIn()): the first sound of
// a file where it is null, one track by its place, and several each on the file's own
// clock and at its own level, added up. One in which nothing is heard is left out:
// where one is left it is read as if it were alone. Each is measured by the first
// call, which is one in stereo at RATE. One that gives no sound at all is `empty`,
// but for one that only begins after all that is read. Of a file read to its end, a
// track whose times jump, as in a damaged one, goes on where it was, and one that begins
// long after the others is `late` and not heard (span()).
//
// ffmpeg gives one channel to both sides 3 dB down, which is put back here, as a
// player has it on both as it is. Alone it stays as ffmpeg gives it, as before. One that
// is called the left beside one called the right is on that side alone (ownSide() in
// tracks.js), but where the other holds next to nothing (lopsided()).
//
// One that is on one side alone, or whose two sides take each other away, is brought to
// both (tracks.js): `sides`, a Map a caller gives for a file, holds which one each such
// track is on, by its place, once it has been read in stereo. What is read past the end
// of a fit, to tell that it runs on, says nothing of that, and how loud a track of
// several is, is told of it as the file has it.
async function decodeHeard(file, sounds, how = {}) {
  const { sides = new Map() } = how;
  const stereo = async (stream, more, track) => {
    const x = await decode(file, { ...how, ...more, stream });
    if (how.channels === 1) return x;
    const ear = new Sides();
    const used = ((more.most ?? how.most ?? Infinity) - PAST) * (how.rate ?? RATE);
    await blocks(0, Math.min(x.length / 2, Math.round(used)), (a, b) => ear.take(x, 2 * a, 2 * b));
    const side = sideOf(ear.levels());
    if (side) {
      sides.set(stream, side);
      if (track && track.level === undefined) track.level = await levelOf(x);
      await blocks(0, x.length / 2, (a, b) => toBoth(x, side, 2 * a, 2 * b));
    }
    return x;
  };
  // One channel of such a track is one of its two sides, once it is on both.
  const read = async (stream, more = {}, track = null) => {
    if (how.channels !== 1 || !sides.has(stream)) return stereo(stream, more, track);
    const x = await decode(file, { ...how, ...more, stream, channels: 2 });
    const one = new Float32Array(x.length / 2);
    await blocks(0, one.length, (a, b) => {
      toBoth(x, sides.get(stream), 2 * a, 2 * b);
      for (let i = a; i < b; i++) one[i] = x[2 * i];
    });
    return one;
  };
  if (!sounds) return read(0);
  const alone = async (one) => {
    try {
      return await read(one.stream);
    } catch (err) {
      if (err.noAudio && one.first) one.empty = !Number.isFinite(one.first.at);
      throw err;
    }
  };
  const plays = playing(sounds);
  if (plays.length < 2) return alone(plays[0] || sounds.heard.find((one) => !one.empty) || sounds.heard[0]);
  const { channels = 2, from = null, most = Infinity } = how;
  const its = from === null ? span(sounds.heard) : null;
  const on = its ? { from: its.from, most: Math.min(most, its.most) } : { from, most };
  let sum = null;
  for (const one of plays) {
    if (its && its.late.includes(one)) Object.assign(one, { late: true, level: null });
    if (one.level === null) continue;
    let x;
    try {
      x = await read(one.stream, { ...on, jump: its ? (its.jumps.includes(one) ? PAUSE_MOST : LENGTH_MOST) : null }, one);
    } catch (err) {
      if (!err.noAudio) throw err;
      Object.assign(one, { empty: !Number.isFinite(one.first.at), level: null });
      continue;
    }
    const own = ownSide(one, plays);
    const gain = one.channels === 1 && channels === 2 ? Math.SQRT2 : own ? 0.5 : 1;
    if (gain !== 1) await blocks(0, x.length, (a, b) => {
      for (let i = a; i < b; i++) x[i] *= own && channels === 2 && i % 2 === (own === "left" ? 1 : 0) ? 0 : gain;
    });
    if (one.level === undefined) one.level = await levelOf(x);
    if (one.level === null) continue;
    if (sum === null) {
      sum = x;
      continue;
    }
    const [longer, other] = x.length > sum.length ? [x, sum] : [sum, x];
    await blocks(0, other.length, (a, b) => {
      for (let i = a; i < b; i++) longer[i] += other[i];
    });
    sum = longer;
  }
  // Where one was found silent, or hardly more, the other of two sides is on both.
  const pair = lopsided(plays, plays.map(({ level }) => level)).filter(({ level }) => level !== null);
  for (const one of pair) one.both = true;
  const same = !pair.length && plays.every((one) => one.level === null || ownSide(one, plays) === ownSide(one, playing(sounds)));
  return several(sounds) && same ? sum : decodeHeard(file, sounds, how);
}

// The video's own sound on its timeline from `start`, where its picture
// starts, as { L, R } exactly `n` samples long, and how many seconds of it
// ran past that and were cut (see pastEnd()); null when it has none.
// `sounds` are the tracks of it to hear (heardIn()), and `sides` decodeHeard()'s.
async function ownSound(file, n, start, sounds, sides) {
  let x;
  try {
    x = await decodeHeard(file, sounds, { rate: RATE, channels: 2, from: start, most: n / RATE + PAST, sides });
  } catch (err) {
    if (err.noAudio) return null;
    throw err;
  }
  const L = new Float32Array(n);
  const R = new Float32Array(n);
  await blocks(0, Math.min(n, x.length / 2), (from, to) => {
    for (let i = from; i < to; i++) {
      L[i] = x[2 * i];
      R[i] = x[2 * i + 1];
    }
  });
  return { L, R, over: Math.max(0, x.length / 2 - n) / RATE };
}

// Where the own sound of a video, those tracks of it that are heard, ends on the timeline of
// its picture (probe()'s `info`), in seconds by its packets, or 0. A browser records a frame of
// a page where something moves on it, and one a second while nothing does, so the sound can
// run on past the last one, with the closing words in it. The last picture can stand to there, for 5 s at most: a sound
// that goes on for longer is no recording's end. Pictures that are cut off behind the
// last one would show again.
const RUNS_ON = [0.05, 5];
async function runsOn(info, { heard }) {
  if (info.past.length) return 0;
  let till = 0;
  for (const { stream } of heard) {
    try {
      const { chunks } = await run(["-v", "error", "-copyts", ...opening(info.file).input, "-map", `0:a:${stream}`, "-c", "copy", "-f", "framecrc", "pipe:1"]);
      const said = Buffer.concat(chunks).toString("utf8");
      const [, a, b] = /^#tb 0: (\d+)\/(\d+)/m.exec(said) || [0, 0, 1];
      for (const [, pts, duration] of said.matchAll(/^0, *-?\d+, *(-?\d+), *(\d+),/gm)) till = Math.max(till, ((Number(pts) + Number(duration)) * a) / b - info.start);
    } catch (err) {
      if (err.unstarted || err.stopped) throw err;
    }
  }
  const [least, most] = RUNS_ON.map((past) => info.seconds + past);
  return till > least && till <= most && till <= LENGTH_MOST ? till : 0;
}

// The notes on a file with more than one sound track, once it is read: which of them
// the run heard and how loud each of several is, and before that the ones that hold
// nothing and those that begin too late. Nobody is sent to one that holds nothing, or to
// one ffmpeg does not read, as the second one an iPhone writes beside the same sound in
// AAC. `who` is what the file is to the run ("the video"), `made` the file it makes with
// what it does with them ("video.mp4 has"), and `open` whether --sound-tracks is about
// this file, so that the note may name it.
function tracksNotes(sounds, { who, made, open = true }) {
  if (!sounds || (sounds.all < 2 && !sounds.asked)) return [];
  const { all, asked, tracks } = sounds;
  const notes = [];
  const empty = tracks.filter((one) => one.empty);
  if (empty.length) notes.push(`Sound track${empty.length > 1 ? "s" : ""} ${inWords(empty.map(({ track }) => track))} of ${who} ${empty.length > 1 ? "hold" : "holds"} nothing.`);
  const late = sounds.heard.filter((one) => one.late).map(({ track }) => track);
  if (late.length) notes.push(`Sound track${late.length > 1 ? "s" : ""} ${inWords(late)} of ${who} ${late.length > 1 ? "begin" : "begins"} long after the rest of it, as in a damaged file, and ${late.length > 1 ? "are" : "is"} not heard.${open ? ` For ${late.length > 1 ? "one" : "it"} alone give its number, as --sound-tracks ${late[0]}.` : ""}`);
  const heard = sounds.heard.filter((one) => !one.empty && !one.late);
  if (!heard.length) return notes;
  const which = tracksWords(heard, heard.length > 1 ? heard.map(({ level }) => level) : null);
  const The = who[0].toUpperCase() + who.slice(1);
  if (asked) notes.push(heard.length > 1 ? `${made} ${who}'s sound tracks ${which} as one, as --sound-tracks says.` : `${made} ${who}'s sound track ${which}, as --sound-tracks says.`);
  else if (heard.length > 1) {
    const one = heard.slice(1).find(({ level }) => level !== null) || heard[0];
    notes.push(`${The} has ${all} sound tracks, and ${heard.length < all ? `${heard.length} of them` : heard.length > 2 ? "they all" : "both"} play together: ${which}. ${made} them as one.${open ? ` For one alone give its number, as --sound-tracks ${one.track}.` : ""}`);
  } else {
    const [other] = tracks.filter((one) => one !== heard[0] && !one.empty && !one.late && readable(one)).map(({ track }) => track);
    const two = [heard[0].track, other].sort((a, b) => a - b).join(",");
    notes.push(`${The} has ${all} sound tracks, and ${made} one of them, ${which}.${open && other ? ` For another give its number, as --sound-tracks ${other}, or --sound-tracks ${two} for two as one.` : ""}`);
  }
  return notes;
}

// The notes on the tracks of it that were brought to both sides (decodeHeard()), `sides`.
const sidesNotes = (sides, sounds, { who, made }) =>
  [...sides].sort(([a], [b]) => a - b).map(([stream, side]) => sideWords(side, sounds && sounds.tracks.length > 1 ? `sound track ${stream + 1} of ${who}` : `${who}'s sound`, `${made} it on both.`));

module.exports = { heardIn, decodeHeard, several, ownSound, runsOn, RUNS_ON, tracksNotes, sidesNotes };
