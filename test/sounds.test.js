"use strict";

// A video with more than one sound track, as a Mac's recorder writes the
// computer's own sound on one and the microphone on another: which of them are in
// video.mp4, in mix.wav and in fitted.wav, alone or as one, and what the notes say
// of it. tracks.test.js holds the rule.

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const test = require("node:test");
const { writeWav } = require("./synth");
const { dir } = require("./helpers");
const labels = require("./fixtures/chan");

const LIB = path.resolve(__dirname, "../skills/musicfit/scripts/lib");
const CLI = path.resolve(LIB, "../musicfit.js");
const FFMPEG = process.env.FFMPEG_PATH || "ffmpeg";
const { decode } = require(path.join(LIB, "audio"));
const { heardIn, decodeHeard } = require(path.join(LIB, "sounds"));
const { readObject, build, parse } = require(CLI);
const at = (name) => path.join(dir, name);

function ffmpeg(args) {
  const run = spawnSync(FFMPEG, ["-hide_banner", "-nostdin", "-v", "error", "-y", ...args], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
}

// The computer's sound, quiet and in stereo, and a voice of one channel at another
// rate: [hertz, peak, channels, rate]. The same two with nothing to hear in them.
const SYSTEM = [300, 0.03, 2, 48000];
const VOICE = [1000, 0.25, 1, 44100];
const mute = ([hz, , channels, rate]) => [hz, 0, channels, rate];

// Music far over both, a stroke on every beat, so that what is heard of the two is
// theirs.
const song = () => {
  const file = at("song.wav");
  if (!fs.existsSync(file)) {
    const x = new Float32Array(12 * 48000).map((_, i) => 0.3 * Math.sin((2 * Math.PI * 6000 * i) / 48000) * Math.exp(-12 * ((i / 48000) % 0.5)));
    writeWav(file, { rate: 48000, L: x, R: x });
  }
  return file;
};

// A video of 4 seconds with two sound tracks. `on` says which a player has on, `begins`
// and `lasts` when the second is there, `together` false makes one stand for the other,
// and `jump` is how many seconds the second one's times jump at 2, or those of each.
function two(name, { sounds = [SYSTEM, VOICE], on = [true, true], begins = 0, lasts = 4, together = true, jump = 0 } = {}) {
  const file = at(name);
  const sound = ([hz, peak, channels, rate], d, late = 0) => [...(late ? ["-itsoffset", String(late)] : []), "-f", "lavfi", "-i", `aevalsrc=${Array.from({ length: channels }, () => `${peak}*sin(2*PI*${hz}*t)`).join("|")}:s=${rate}:d=${d}`];
  ffmpeg([
    "-f", "lavfi", "-i", "testsrc2=s=160x96:r=25:d=4", ...sound(sounds[0], 4), ...sound(sounds[1], lasts, begins), "-map", "0:v", "-map", "1:a", "-map", "2:a",
    "-c:v", "mpeg4", "-q:v", "6", ...[jump].flat().flatMap((by, n, { length }) => (by ? [`-filter:a:${length > 1 ? n : 1}`, `asetpts='PTS+gte(T,2)*${by}/TB'`] : [])), "-c:a", "aac", "-b:a", "160k", "-disposition:a:0", on[0] ? "default" : "0", "-disposition:a:1", on[1] ? "default" : "0", file,
  ]);
  if (!together) {
    const bytes = fs.readFileSync(file);
    for (let from = bytes.indexOf("tkhd"); from >= 0; from = bytes.indexOf("tkhd", from + 4)) bytes.writeInt16BE(7, from + 38);
    fs.writeFileSync(file, bytes);
  }
  return file;
}

// How loud a tone is in a file between two of its seconds, on one side of it.
const samples = new Map();
function level(file, [hz], from = 0.3, to = 3.2, side = 0) {
  if (!samples.has(file)) {
    const r = spawnSync(FFMPEG, ["-nostdin", "-v", "error", "-i", file, "-map", "0:a:0", "-ac", "2", "-ar", "48000", "-f", "f32le", "-"], { maxBuffer: 1 << 28 });
    assert.equal(r.status, 0, String(r.stderr));
    samples.set(file, new Float32Array(new Uint8Array(r.stdout).buffer));
  }
  const x = samples.get(file);
  let [s, c] = [0, 0];
  for (let i = Math.round(from * 48000); i < Math.round(to * 48000); i++) {
    const w = (2 * Math.PI * hz * i) / 48000;
    s += (x[2 * i + side] || 0) * Math.sin(w);
    c += (x[2 * i + side] || 0) * Math.cos(w);
  }
  return (2 * Math.hypot(s, c)) / Math.round((to - from) * 48000);
}
const db = (x) => 20 * Math.log10(x);
// The voice is that much louder than the other in the videos.
const APART = db(VOICE[1] / SYSTEM[1]);
const both = (file, from, to) => {
  for (const side of [0, 1]) {
    const apart = db(level(file, VOICE, from, to, side) / level(file, SYSTEM, from, to, side));
    assert.ok(Math.abs(apart - APART) < 0.7, `the voice is ${apart.toFixed(2)} dB over the other, not ${APART.toFixed(2)}`);
  }
};
const alone = (file, one, other) => assert.ok(db(level(file, one) / level(file, other)) > 40, `the other tone is ${db(level(file, one) / level(file, other)).toFixed(1)} dB under it`);

const cli = (args, env = {}) => spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", env: { ...process.env, ...env } });
let runs = 0;
// A run that ends well: its folder, and the notes on sound tracks, which FIT.md has too.
function run(track, args, env) {
  const out = at(`out-${++runs}`);
  const r = cli([track, "--json", "--out", out, ...args], env);
  assert.equal(r.status, 0, r.stderr);
  const { warnings } = JSON.parse(r.stdout);
  const notes = warnings.filter((note) => /sound (track|stream)/i.test(note));
  const sides = warnings.filter((note) => /\bsides? (alone|of)\b/.test(note));
  const fit = fs.readFileSync(path.join(out, "FIT.md"), "utf8");
  for (const note of [...notes, ...sides]) assert.ok(fit.includes(note), note);
  return { out, notes, sides, video: path.join(out, "video.mp4"), mix: path.join(out, "mix.wav"), fitted: path.join(out, "fitted.wav") };
}
const under = (video, more = [], env) => run(song(), ["--length", "4", "--video", video, "--video-sound", "voice", ...more], env);
const refused = (args, words, status = 1) => {
  const r = cli([song(), "--length", "4", "--out", at("refused"), ...args]);
  assert.equal(r.status, status, r.stdout + r.stderr);
  assert.equal(r.stderr.split("\n").find((line) => line.startsWith("musicfit: ")), `musicfit: ${words}`);
  assert.ok(!fs.existsSync(at("refused")));
};

test("two sound tracks a player plays together are both under the video, as loud beside each other as in it", () => {
  const video = two("both.mp4");
  const { video: made, notes } = under(video);
  both(made);
  assert.equal(notes.length, 1);
  const said = /^The video has 2 sound tracks, and both play together: 1 \(stereo, (-\d+\.\d) LUFS\) and 2 \(mono, (-\d+\.\d) LUFS\)\. video\.mp4 has them as one\. For one alone give its number, as --sound-tracks 2\.$/.exec(notes[0]);
  assert.ok(said, notes[0]);
  assert.ok(Math.abs(Number(said[2]) - Number(said[1]) - APART) < 1.5, notes[0]);
  // Also where the video is the voice as well, and its sound is laid in once.
  const voiced = run(song(), ["--length", "4", "--video", video, "--voice", video]);
  both(voiced.video);
  both(voiced.mix);
  assert.deepEqual(voiced.notes, notes);
  // With its sound left out nothing is read of it, and nothing said.
  assert.deepEqual(run(song(), ["--length", "4", "--video", video, "--video-sound", "drop"]).notes, []);
});

test("a sound on one side alone is on both in what a run makes of it, and one whose sides take each other away too, the video's own, the voice's and the track's", () => {
  const tone = "0.25*sin(2*PI*1000*t)";
  const made = (name, left, right, more = []) => {
    ffmpeg([...more, "-f", "lavfi", "-i", `aevalsrc=${left}|${right}:s=48000:d=4`, ...(more.length ? ["-c:v", "mpeg4", "-c:a", "aac", "-b:a", "160k"] : ["-c:a", "pcm_s16le"]), at(name)]);
    return at(name);
  };
  const picture = ["-f", "lavfi", "-i", "testsrc2=s=160x96:r=25:d=4"];
  const single = (whose, side, file) => `${whose} sound is on the ${side} side alone, as a microphone on one input of an audio interface is recorded. ${file} has it on both.`;
  const against = (whose, file) => `The two sides of ${whose} sound take each other away, as a cable wired the other way round gives them: on a phone's one speaker little or nothing of it is heard. ${file} has it on both.`;
  const same = (file) => assert.ok(Math.abs(db(level(file, VOICE, 0.3, 3.2, 0) / level(file, VOICE, 0.3, 3.2, 1))) < 0.1, file);
  // An open input hisses, 73 dB under full scale.
  const left = under(made("left.mp4", tone, "0.0003*(2*random(0)-1)", picture));
  assert.deepEqual(left.sides, [single("The video's", "left", "video.mp4")]);
  same(left.video);
  assert.ok(level(left.video, VOICE) > 0.02);
  const right = run(song(), ["--length", "4", "--voice", made("right.wav", "0", tone)]);
  assert.deepEqual(right.sides, [single("The voice file's", "right", "mix.wav")]);
  same(right.mix);
  // As loud there as one that was on both to begin with.
  const plain = run(song(), ["--length", "4", "--voice", made("plain.wav", tone, tone)]);
  assert.deepEqual(plain.sides, []);
  assert.ok(Math.abs(db(level(right.mix, VOICE) / level(plain.mix, VOICE))) < 0.2);
  // So is one that another voice follows on the other side, once the fit has ended.
  ffmpeg(["-f", "lavfi", "-i", `aevalsrc=${tone}*lt(t\\,4)|${tone}*gte(t\\,4):s=48000:d=8`, at("follows.wav")]);
  const first = run(song(), ["--length", "4", "--voice", at("follows.wav")]);
  assert.deepEqual(first.sides, [single("The voice file's", "left", "mix.wav")]);
  same(first.mix);
  // A track's beat is heard in one channel of it, where such a one has nothing.
  const x = new Float32Array(new Uint8Array(spawnSync(FFMPEG, ["-nostdin", "-v", "error", "-i", song(), "-f", "f32le", "-"], { maxBuffer: 1 << 28 }).stdout).buffer).filter((_, i) => i % 2);
  writeWav(at("against.wav"), { rate: 48000, L: x, R: x.map((v) => -v) });
  const of = (track) => run(track, ["--length", "4"]);
  const [turned, song4] = [of(at("against.wav")), of(song())];
  assert.deepEqual([turned.sides, song4.sides], [[against("the track file's", "fitted.wav")], []]);
  const [ours, its] = [turned, song4].map(({ out, fitted }) => [JSON.parse(fs.readFileSync(path.join(out, "cues.json"), "utf8")), level(fitted, [6000])]);
  assert.ok(Math.abs(its[0].bpm - 120) < 1, `${its[0].bpm} BPM`);
  assert.deepEqual([ours[0].bpm, ours[0].bars], [its[0].bpm, its[0].bars]);
  assert.ok(Math.abs(db(ours[1] / its[1])) < 0.5, "it is as loud as the same music on both sides");
  // One with a quieter side stays as it is.
  const quieter = under(made("quieter.mp4", tone, `0.2*${tone}`, picture));
  assert.deepEqual(quieter.sides, []);
  assert.ok(Math.abs(db(level(quieter.video, VOICE, 0.3, 3.2, 0) / level(quieter.video, VOICE, 0.3, 3.2, 1)) - 14) < 0.5);
});

test("of two sound tracks the one on one side alone is on both, beside the other as it is", () => {
  const file = at("one-of-two.mp4");
  ffmpeg(["-i", two("two-first.mp4"), "-f", "lavfi", "-i", "aevalsrc=0|0.25*sin(2*PI*1000*t):s=48000:d=4", "-map", "0:v", "-map", "0:a:0", "-map", "1:a", "-c:v", "copy", "-c:a", "aac", "-b:a", "160k", file]);
  const { video, sides, notes } = under(file, ["--sound-tracks", "1,2"]);
  both(video);
  assert.deepEqual(sides, ["Sound track 2 of the video is on the right side alone, as a microphone on one input of an audio interface is recorded. video.mp4 has it on both."]);
  // As loud as the video has it, a tone of 0.25 on one side: 3 LUFS less than on both.
  assert.ok(Math.abs(Number(/and 2 \(stereo, (\S+) LUFS/.exec(notes[0])[1]) + 15) < 1.2, notes[0]);
});

test("a video's sound that lacks a few packets, or has a few too many, stays beside the picture", () => {
  // A tone for a second, then a voice half a second into the next part, which begins some
  // hundredths of a second after the tone's end, or before it.
  const part = (name, sound) => {
    ffmpeg(["-f", "lavfi", "-i", `aevalsrc=${sound}`, "-c:a", "aac", "-b:a", "128k", at(name)]);
    return `file '${at(name)}'`;
  };
  const [a, b] = [part("hole-a.m4a", "0.2*sin(2*PI*300*t):s=48000:d=1"), part("hole-b.m4a", "0.25*sin(2*PI*1000*t)*gte(t\\,0.5):s=48000:d=2.5")];
  for (const begins of [1.08, 0.96]) {
    const list = at(`hole-${begins}.txt`);
    fs.writeFileSync(list, [a, `duration ${begins}`, b].join("\n"));
    ffmpeg(["-f", "lavfi", "-i", "testsrc2=s=160x96:r=25:d=4", "-f", "concat", "-safe", "0", "-i", list, "-map", "0:v", "-map", "1:a", "-c:v", "mpeg4", "-c:a", "copy", at(`hole-${begins}.mp4`)]);
    // Where the voice is by the times of its packets, and where ffmpeg has it that lets a
    // tenth of a second go.
    const [held, loose] = [":min_hard_comp=0.001", ""].map((most) => {
      const r = spawnSync(FFMPEG, ["-nostdin", "-v", "error", "-i", at(`hole-${begins}.mp4`), "-map", "0:a", "-af", `aresample=48000:async=1:first_pts=0${most}`, "-ac", "1", "-f", "f32le", "-"], { maxBuffer: 1 << 28 });
      return new Float32Array(new Uint8Array(r.stdout).buffer).findIndex((v, i) => i > 48000 * 1.2 && Math.abs(v) > 0.1) / 48000;
    });
    assert.ok(Math.abs(held - loose) > 0.03, `${held}, ${loose}`);
    const { video } = under(at(`hole-${begins}.mp4`));
    // It over the hundredth of a second before and behind where it has to begin.
    const [before, behind] = [[-0.012, -0.002], [0.002, 0.012]].map((by) => level(video, VOICE, ...by.map((s) => held + s)));
    assert.ok(behind > 10 * before && behind > 0.02, `${held}: ${before} before it begins, ${behind} behind`);
  }
});

test("a track that is off, or that stands for another one, is left out, and --sound-tracks takes any of them", () => {
  for (const [name, more] of [["off.mp4", { on: [true, false] }], ["instead.mov", { together: false }]]) {
    const video = two(name, more);
    const plain = under(video);
    alone(plain.video, SYSTEM, VOICE);
    assert.deepEqual(plain.notes, ["The video has 2 sound tracks, and video.mp4 has one of them, 1 (stereo). For another give its number, as --sound-tracks 2, or --sound-tracks 1,2 for two as one."]);
    const second = under(video, ["--sound-tracks", "2"]);
    alone(second.video, VOICE, SYSTEM);
    assert.deepEqual(second.notes, ["video.mp4 has the video's sound track 2 (mono), as --sound-tracks says."]);
    const asked = under(video, ["--sound-tracks", "2,1"]);
    both(asked.video);
    assert.match(asked.notes[0], /^video\.mp4 has the video's sound tracks 1 \(stereo, -\d+\.\d LUFS\) and 2 \(mono, -\d+\.\d LUFS\) as one, as --sound-tracks says\.$/);
  }
  const { video, notes } = under(two("second-on.mp4", { on: [false, true] }));
  alone(video, VOICE, SYSTEM);
  assert.match(notes[0], /and video\.mp4 has one of them, 2 \(mono\)\. For another give its number, as --sound-tracks 1,/);
});

test("a voice that begins later than the picture is heard there, and one that goes on past it is cut at its end", () => {
  const later = two("later.mp4", { begins: 2 });
  // The same with all of it a second late on the file's own clock.
  const late = at("late.mov");
  ffmpeg(["-itsoffset", "1", "-i", later, "-map", "0", "-c", "copy", late]);
  for (const file of [late, later]) {
    const { video } = under(file);
    assert.ok(db(level(video, SYSTEM, 0.3, 1.8) / level(video, VOICE, 0.3, 1.8)) > 30, "the voice is there before it begins");
    both(video, 2.3, 3.2);
  }
  const { out } = under(later);
  const { warnings } = JSON.parse(fs.readFileSync(path.join(out, "cues.json"), "utf8"));
  // To 6 s, or to the end of the last packet of its AAC, as an MP4 ffmpeg 9.1 wrote says.
  assert.ok(warnings.some((one) => /^later\.mp4's own sound runs more than a second past the end and was cut there\. With --length (?:5\.9\d+|6(?:\.0[0-4]\d?)?) its last picture stands until that sound is over, and nothing of it is cut\.$/.test(one)), warnings.join("\n"));
});

test("a track in which nothing is heard is left out beside another one, which is read as if it were alone", async () => {
  const { heardIn, decodeHeard } = require(path.join(LIB, "sounds"));
  for (const [name, sounds, words] of [
    ["silent-second.mp4", [SYSTEM, mute(VOICE)], /both play together: 1 \(stereo, -\d+\.\d LUFS\) and 2 \(mono, silent\)\. video\.mp4 has them as one\. For one alone give its number, as --sound-tracks 1\.$/],
    ["silent-first.mp4", [mute(SYSTEM), VOICE], /both play together: 1 \(stereo, silent\) and 2 \(mono, -\d+\.\d LUFS\)\. video\.mp4 has them as one\. For one alone give its number, as --sound-tracks 2\.$/],
  ]) {
    const video = two(name, { sounds });
    const { video: made, notes } = under(video);
    const stream = sounds[1] === VOICE ? 1 : 0;
    assert.ok(level(made, stream ? VOICE : SYSTEM) > 0.005, name);
    assert.equal(notes.length, 1);
    assert.match(notes[0], words);
    for (const how of [{ rate: 48000, channels: 2 }, { rate: 48000, channels: 2, from: 0.5, most: 2 }]) {
      assert.deepEqual(await decodeHeard(video, await heardIn(video), how), await decode(video, { ...how, stream }), name);
    }
  }
  // Where none of them is heard there is nothing of its own to ask about.
  const quiet = run(song(), ["--length", "4", "--video", two("silent-both.mp4", { sounds: [mute(SYSTEM), mute(VOICE)] })]);
  assert.match(quiet.notes[0], /1 \(stereo, silent\) and 2 \(mono, silent\)/);
});

test("a file that says nothing of its tracks gives the first, and both where --sound-tracks asks", () => {
  const video = two("two.mkv");
  const first = under(video);
  alone(first.video, SYSTEM, VOICE);
  assert.match(first.notes[0], /^The video has 2 sound tracks, and video\.mp4 has one of them, 1 \(stereo\)\. /);
  both(under(video, ["--sound-tracks", "1,2"]).video);
  alone(under(video, ["--sound-tracks", "2"]).video, VOICE, SYSTEM);
});

test("a run whose sound would be nothing while a track that is not played has some is refused by that one's number, and --sound-tracks or drop lets it go on", () => {
  const video = two("silent-on.mp4", { sounds: [mute(SYSTEM), VOICE], on: [true, false] });
  for (const how of [[], ["--video-sound", "keep"], ["--video-sound", "voice"]]) refused(["--video", video, ...how], "silent-on.mp4 has 2 sound tracks, and 1 (stereo) is silent or nearly so, while 2 (mono) plays for 4.0 of its 4.0 s: give --sound-tracks 2 to take that one, or --video-sound drop to go on without it");
  assert.ok(level(under(video, ["--sound-tracks", "2"]).video, VOICE) > 0.05);
  assert.deepEqual(under(video, ["--sound-tracks", "1"]).notes, ["video.mp4 has the video's sound track 1 (stereo), as --sound-tracks says."]);
});

test("a track that holds nothing is said to, and the others are read", () => {
  const video = at("hollow.mkv");
  ffmpeg(["-f", "lavfi", "-i", "testsrc2=s=160x96:r=25:d=4", "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo,atrim=end_sample=0", "-f", "lavfi", "-i", "sine=f=1000:r=44100:d=4", "-map", "0:v", "-map", "1:a", "-map", "2:a", "-c:v", "mpeg4", "-q:v", "6", "-c:a", "aac", video]);
  const { video: made, notes } = under(video, ["--sound-tracks", "1,2"]);
  assert.ok(level(made, VOICE) > 0.05);
  assert.deepEqual(notes, ["Sound track 1 of the video holds nothing.", "video.mp4 has the video's sound track 2 (mono), as --sound-tracks says."]);
  // One that begins after all that is read of the file holds something still.
  const after = run(song(), ["--length", "1", "--voice", two("after.mp4", { begins: 5, lasts: 1 })]);
  assert.deepEqual(after.notes.map((note) => note.replace(/-\d+\.\d/, "-")), ["The voice file has 2 sound tracks, and both play together: 1 (stereo, - LUFS) and 2 (mono, silent). mix.wav has them as one. For one alone give its number, as --sound-tracks 1."]);
  // An MP4 as a recorder leaves it that opened both and got the voice alone.
  const recorded = at("hollow.mp4");
  ffmpeg(["-i", video, "-map", "0", "-c", "copy", "-disposition:a", "default", "-movflags", "+empty_moov+frag_keyframe", recorded]);
  const by = under(recorded);
  assert.ok(level(by.video, VOICE) > 0.05);
  assert.deepEqual(by.notes, ["Sound track 1 of the video holds nothing.", "The video has 2 sound tracks, and video.mp4 has one of them, 2 (mono)."]);
  const voiced = run(song(), ["--length", "4", "--voice", recorded]);
  assert.ok(level(voiced.mix, VOICE) > 0.05);
  assert.deepEqual(voiced.notes, ["Sound track 1 of the voice file holds nothing.", "The voice file has 2 sound tracks, and mix.wav has one of them, 2 (mono)."]);
});

test("a track this ffmpeg does not read, as an iPhone's second one, is not counted, and is refused where it is asked for", () => {
  // One of a form ffmpeg has no name for, and one it names and has no decoder for,
  // which is MPEG-H here, as every ffmpeg names that.
  for (const [name, form] of [["phone.mov", "zqzq"], ["named.mov", "mhm1"]]) {
    const video = two(name);
    const bytes = fs.readFileSync(video);
    const second = bytes.lastIndexOf("stsd");
    for (const [old, put] of [["mp4a", form], ["esds", "zqzq"]]) for (let from = bytes.indexOf(old, second); from >= 0; from = bytes.indexOf(old, from + 4)) bytes.write(put, from, "latin1");
    fs.writeFileSync(video, bytes);
    const plain = under(video);
    alone(plain.video, SYSTEM, VOICE);
    assert.deepEqual(plain.notes, []);
    const voiced = run(song(), ["--length", "4", "--voice", video]);
    alone(voiced.mix, SYSTEM, VOICE);
    assert.deepEqual(voiced.notes, []);
    refused(["--video", video, "--sound-tracks", "1,2"], `--sound-tracks asks for 2, which this ffmpeg does not read in ${name}`);
  }
});

test("a track is heard whose sound begins far into the file, one of a form few files have and a voice of one channel in an MPEG-TS", () => {
  // DTS behind more of the picture than ffmpeg looks at as it opens the file.
  const dts = at("late-dts.mp4");
  ffmpeg([
    "-f", "lavfi", "-i", "testsrc2=s=640x640:r=30:d=4,noise=alls=80:allf=t:all_seed=5", "-f", "lavfi", "-i", "sine=f=300:r=48000:d=4", "-itsoffset", "3", "-f", "lavfi", "-i", "sine=f=1000:r=48000:d=1",
    "-map", "0", "-map", "1", "-map", "2", "-c:v", "mpeg4", "-q:v", "1", "-c:a:0", "aac", "-c:a:1", "dca", "-strict", "-2", "-disposition:a", "default", dts,
  ]);
  const { video, notes } = under(dts);
  assert.ok(level(video, VOICE, 3.2, 3.8) > 0.03, String(level(video, VOICE, 3.2, 3.8)));
  assert.match(notes[0], /both play together: 1 \(mono, -\d+\.\d LUFS\) and 2 \(mono, -\d+\.\d LUFS\)/);
  // The voice of the other is as loud beside the computer's sound as it is anywhere.
  const ts = at("late.ts");
  ffmpeg(["-i", dts, "-i", two("late-ts.mp4", { begins: 2, lasts: 2 }), "-map", "0:v", "-map", "1:a", "-c:v", "libx264", "-preset", "ultrafast", "-qp", "8", "-pix_fmt", "yuv420p", "-c:a", "copy", ts]);
  both(under(ts, ["--sound-tracks", "1,2"]).video, 2.3, 3.2);
});

test("a voice and a track that are videos of several sound tracks go by the same rule, each track in its place, and --sound-tracks is about the voice where there is no video, and else about the track", () => {
  // Both begin late, the second two seconds after the first: the file's sound
  // begins where its first one does.
  const file = at("late-both.mp4");
  ffmpeg(["-itsoffset", "1", "-i", two("later-voice.mp4", { begins: 2 }), "-map", "0:a", "-c", "copy", "-disposition:a", "default", file]);
  const voice = run(song(), ["--length", "4", "--voice", file]);
  assert.ok(db(level(voice.mix, SYSTEM, 0.3, 1.8) / level(voice.mix, VOICE, 0.3, 1.8)) > 30, "the voice is there before it begins");
  both(voice.mix, 2.3, 3.2);
  assert.match(voice.notes[0], /^The voice file has 2 sound tracks, and both play together: 1 \(stereo, -\d+\.\d LUFS\) and 2 \(mono, -\d+\.\d LUFS\)\. mix\.wav has them as one\. For one alone give its number, as --sound-tracks 2\.$/);
  alone(run(song(), ["--length", "4", "--voice", file, "--sound-tracks", "1"]).mix, SYSTEM, VOICE);
  // With a video the option is about that one, and the note names it for no other file.
  const beside = run(song(), ["--length", "4", "--voice", file, "--video", two("two-more.mp4"), "--video-sound", "voice", "--sound-tracks", "1"]);
  assert.deepEqual(beside.notes.map((note) => note.replace(/-\d+\.\d/g, "-")), ["video.mp4 has the video's sound track 1 (stereo), as --sound-tracks says.", "The voice file has 2 sound tracks, and both play together: 1 (stereo, - LUFS) and 2 (mono, - LUFS). mix.wav has them as one."]);

  // A track of music and a tone beside it.
  const music = at("music.mov");
  ffmpeg(["-i", song(), "-f", "lavfi", "-i", "aevalsrc=0.25*sin(2*PI*1000*t):s=44100:d=12", "-map", "0:a", "-map", "1:a", "-c:a", "aac", "-b:a", "160k", "-disposition:a", "default", music]);
  const [STROKES] = [[6000]];
  const track = run(music, ["--length", "4"]);
  assert.ok(level(track.fitted, VOICE) > 0.05 && level(track.fitted, STROKES) > 0.01);
  assert.match(track.notes[0], /^The track file has 2 sound tracks, and both play together: .* fitted\.wav has them as one\. /);
  const first = run(music, ["--length", "4", "--sound-tracks", "1"]);
  assert.ok(level(first.fitted, VOICE) < 0.001 && level(first.fitted, STROKES) > 0.01);
  assert.match(run(music, ["--analyze"]).notes[0], / musicfit read them as one\. /);
});

test("no silence of that length is held for a track whose times jump, as in a damaged file: read to its end it goes on where it was, and one that begins long after the others is not heard, which a note says", async () => {
  // By hours, by the minutes a computer slept, and both of them by that.
  for (const [name, jump] of [["jump.mp4", 7200], ["jump-11.mp4", 660], ["jumps.mp4", [660, 660]]]) both(run(song(), ["--length", "4", "--voice", two(name, { jump })]).mix, 2.3, 3.2);
  const read = async (file) => {
    samples.set(file, await decodeHeard(file, await heardIn(file), { rate: 48000, channels: 2 }));
    return samples.get(file).length / 96_000;
  };
  for (const name of ["jump-11.mp4", "jumps.mp4"]) {
    const held = await read(at(name));
    assert.ok(Math.abs(held - 4) < 0.1, `${name}: ${held} s held`);
  }
  // Under a video it is where its times say, which is past the end.
  const fitted = under(at("jump-11.mp4"));
  both(fitted.video, 0.3, 1.7);
  assert.ok(level(fitted.video, VOICE, 2.3, 3.2) < 0.001);
  // One that waits for eleven minutes while another goes on is in its place.
  const waits = at("waits.mp4");
  ffmpeg(["-f", "lavfi", "-i", "aevalsrc=0.03*sin(2*PI*300*t):s=8000:d=680", "-f", "lavfi", "-i", "aevalsrc=0.25*sin(2*PI*1000*t):s=8000:d=4", "-map", "0:a", "-map", "1:a", "-filter:a:1", "asetpts='PTS+gte(T,2)*660/TB'", "-c:a", "aac", "-b:a", "24k", "-disposition:a", "default", waits]);
  const long = await read(waits);
  assert.ok(Math.abs(long - 680) < 0.3, `${long} s`);
  assert.ok(level(waits, VOICE, 0.3, 1.7) > 0.1 && level(waits, VOICE, 2.3, 3.2) < 0.001 && level(waits, VOICE, 662.3, 663.5) > 0.1);
  for (const [name, more] of [["hours-late.mp4", { begins: 7200 }], ["minutes-late.mp4", { begins: 660 }]]) {
    const late = run(song(), ["--length", "4", "--voice", two(name, more)]);
    alone(late.mix, SYSTEM, VOICE);
    assert.deepEqual(late.notes, ["Sound track 2 of the voice file begins long after the rest of it, as in a damaged file, and is not heard. For it alone give its number, as --sound-tracks 2.", "The voice file has 2 sound tracks, and mix.wav has one of them, 1 (stereo)."]);
  }
  alone(run(song(), ["--length", "4", "--voice", at("minutes-late.mp4"), "--sound-tracks", "2"]).mix, VOICE, SYSTEM);
});

test("a sound shorter than the four tenths of a second a meter reads at a time is not taken for silence, wherever in a tenth it ends", () => {
  for (const [name, begins, lasts] of [["chime", 0, 0.2], ["click", 1.5, 0.2], ["tick", 1.52, 0.05]]) {
    const { video, notes } = under(two(`${name}.mp4`, { begins, lasts }));
    assert.ok(level(video, VOICE, begins + 0.01, begins + 0.04) > 0.1, name);
    assert.match(notes[0], /: 1 \(stereo, -\d+\.\d LUFS\) and 2 \(mono, -\d+\.\d LUFS\)\. video\.mp4 has them as one\./, name);
  }
});

test("a video, a voice and a track with one sound track are read by the same calls of ffmpeg as before", { skip: process.platform === "win32" ? "the stand-in is a shell script" : false }, () => {
  const film = at("one.mp4");
  ffmpeg(["-i", two("for-one.mp4"), "-map", "0:v", "-map", "0:a:1", "-c", "copy", film]);
  const talk = at("talk.mov");
  ffmpeg(["-i", film, "-map", "0:a", "-c", "copy", talk]);
  const state = at("calls");
  under(film, ["--voice", talk], { FFMPEG_PATH: path.join(__dirname, "fixtures", "argslog", "ffmpeg"), MUSICFIT_TEST_STATE: state });
  const calls = fs.readFileSync(state, "utf8").split("\n").map((line) => line.replace(/^.*?-hide_banner -nostdin /, ""));
  const reads = calls.filter((line) => /-f f32le pipe:1/.test(line)).sort();
  const plain = (format, file, rate, channels) => `-v error -f ${format} -i ${file} -map 0:a:0 -vn -ac ${channels} -ar ${rate} -f f32le pipe:1`;
  assert.deepEqual(reads, [`-v error -copyts -f mov -i ${film} -map 0:a:0 -vn -af atrim=end=6.000000,asetpts=PTS-round(0.000000/TB),aresample=48000:async=1:first_pts=0 -ac 2 -ar 48000 -f f32le pipe:1`, plain("mov", talk, 48000, 2), plain("wav", song(), 48000, 2), plain("wav", song(), require(path.join(LIB, "analyze")).RATE, 1)].sort());
  // Else the packets of the voice are listed, once, and of the track the first one, once.
  const listed = (file) => calls.filter((line) => line.includes(file) && !/-f f32le pipe:1/.test(line)).map((line) => line.replace(/^.* -c copy /, ""));
  assert.deepEqual([listed(talk), listed(song())], [["-copyinkf:a -f framecrc pipe:1"], ["-copyinkf:a -frames:a 1 -f framecrc pipe:1"]]);
});

test("a sound whose channels ffmpeg's converter has no place for is heard, each channel on its side, of a video, a voice and a track", async () => {
  // Each channel has a tone of its own, 300 Hz and on, in PCM, and the names given it.
  const made = (name, tracks, names, picture = true) => {
    const file = at(name);
    let n = 0;
    const tones = (count) => Array.from({ length: count }, () => `0.1*sin(2*PI*${300 * ++n}*t)`).join("|");
    ffmpeg(["-f", "lavfi", "-i", "testsrc2=s=160x96:r=25:d=4", ...tracks.flatMap(([count, said]) => ["-f", "lavfi", "-i", `aevalsrc=${tones(count)}:s=48000:d=4${said}`]), ...(picture ? ["-map", "0:v"] : []), ...tracks.flatMap((_, i) => ["-map", `${i + 1}:a`]), "-c:v", "mpeg4", "-c:a", "pcm_s16le", "-disposition:a", "default", file]);
    if (names) labels(file, names);
    return file;
  };
  // On which sides each of `count` tones is, in a file or in what decodeHeard() gives.
  const where = (file, count) => Array.from({ length: count }, (_, n) => [0, 1].filter((side) => level(file, [300 * (n + 1)], 0.3, 3.2, side) > 0.03));
  const read = async (file, channels = 2) => {
    const x = await decodeHeard(file, await heardIn(file), { channels });
    samples.set(`${file} read`, channels === 2 ? x : x.reduce((out, one, i) => out.fill(one, 2 * i, 2 * i + 2), new Float32Array(2 * x.length)));
    return `${file} read`;
  };
  // What iMovie makes of a MiniDV tape: a left and a right channel and two not in use, which
  // ffmpeg before 7 takes for four in use.
  const tape = made("tape.mov", [[4, ""]], [1, 2, 0, 0]);
  const { stderr } = spawnSync(FFMPEG, ["-hide_banner", "-nostdin", "-i", tape], { encoding: "utf8" });
  if (/UNSD/.test(stderr)) {
    assert.deepEqual(where(under(tape).video, 4), [[0], [1], [], []]);
    assert.deepEqual(where(await read(tape), 4), [[0], [1], [], []]);
  }
  // Two behind and nothing before them, as a track, a voice and one channel of it.
  const behind = made("behind.mov", [[2, ":c=BL+BR"]], null, false);
  assert.deepEqual(where(await read(behind), 2), [[0], [1]]);
  assert.deepEqual(where(await read(behind, 1), 2), [[0, 1], [0, 1]]);
  assert.deepEqual(where(run(song(), ["--length", "4", "--voice", behind]).mix, 2), [[0], [1]]);
  // The left and the right channel as a track each, as an editing program writes them. Where
  // nothing is heard in one, the other is on both.
  const pair = made("pair.mov", [[1, ":c=FL"], [1, ":c=FR"]]);
  assert.deepEqual(where(under(pair).video, 2), [[0], [1]]);
  assert.deepEqual(where(under(pair, ["--sound-tracks", "2"]).video, 2), [[], [0, 1]]);
  const half = at("pair-half.mov");
  ffmpeg(["-i", pair, "-f", "lavfi", "-i", "aevalsrc=0:s=48000:d=4:c=FR", "-map", "0:v", "-map", "0:a:0", "-map", "1:a", "-map", "0:a:1", "-c:v", "copy", "-c:a", "pcm_s16le", "-filter:a:2", "aformat=channel_layouts=mono", "-disposition:a", "default", half]);
  assert.deepEqual(where(under(half).video, 2), [[0, 1], [0, 1]]);
  // One microphone on a recorder with two inputs: its voice on the left one, on the right next to nothing.
  const hiss = at("pair-hiss.mov");
  ffmpeg(["-i", pair, "-map", "0", "-c:v", "copy", "-c:a", "pcm_s16le", "-filter:a:1", "volume=-34dB", "-disposition:a", "default", hiss]);
  assert.deepEqual(where(under(hiss).video, 2), [[0, 1], []]);
});

test("a voice in a file of its own that lost some packets keeps its time behind them, one that lost none is read as it comes, and a gap in a song is closed up as ever", async () => {
  // A tone, then a voice half a second into the next part, which begins 0.08 or 0.5 s after
  // the tone's end.
  const part = (name, sound) => {
    ffmpeg(["-f", "lavfi", "-i", `aevalsrc=${sound}`, "-c:a", "aac", "-b:a", "128k", at(name)]);
    return `file '${at(name)}'`;
  };
  const [a, b] = [part("lost-a.m4a", "0.2*sin(2*PI*300*t):s=48000:d=1"), part("lost-b.m4a", "0.25*sin(2*PI*1000*t)*gte(t\\,0.5):s=48000:d=2.5")];
  const begin = (x) => {
    samples.set("lost", x);
    const later = level("lost", VOICE, 2.4, 2.8);
    for (let t = 0.5; t < 3; t += 0.001) if (level("lost", VOICE, t, t + 0.01) > later / 2) return t + 0.005;
    return Infinity;
  };
  // The sound by the times of its packets.
  const strict = (file) => {
    const { stdout } = spawnSync(FFMPEG, ["-nostdin", "-v", "error", "-i", file, "-af", "aresample=48000:async=1:first_pts=0:min_hard_comp=0.001", "-ac", "2", "-f", "f32le", "-"], { maxBuffer: 1 << 28 });
    return new Float32Array(new Uint8Array(stdout).buffer);
  };
  const ends = [];
  for (const duration of [1.08, 1.5]) {
    const list = at(`lost-${duration}.txt`);
    fs.writeFileSync(list, [a, `duration ${duration}`, b].join("\n"));
    const file = at(`lost-${duration}.m4a`);
    ffmpeg(["-f", "concat", "-safe", "0", "-i", list, "-c", "copy", file]);
    const held = begin(strict(file));
    const voice = await decodeHeard(file, null, { voice: true });
    assert.ok(Math.abs(begin(voice) - held) < 0.004, `the voice begins at ${begin(voice)} s, not at ${held}`);
    const { mix } = run(song(), ["--length", "4", "--voice", file]);
    level(mix, VOICE);
    assert.ok(Math.abs(begin(samples.get(mix)) - held) < 0.004, `in the mix it begins at ${begin(samples.get(mix))} s, not at ${held}`);
    const closed = begin(await decodeHeard(file, null));
    assert.ok(held - closed > duration - 1.03, `${held}, ${closed}`);
    ends.push(closed);
  }
  assert.ok(Math.abs(ends[0] - ends[1]) < 0.002, ends.join(", "));
  // An MP4 as a server has ffmpeg write it into a pipe, whose first packet is stated longer
  // as its picture begins later, and clips joined as they are, which overlap.
  const piped = at("lost-none.mp4");
  ffmpeg(["-f", "lavfi", "-i", "testsrc2=s=160x96:r=25:d=2.5", "-i", at("lost-b.m4a"), "-c:v", "libx264", "-bf", "2", "-c:a", "aac", "-movflags", "+frag_keyframe+empty_moov", piped]);
  const list = at("lost-none.txt");
  fs.writeFileSync(list, [a, "duration 0.96", b].join("\n"));
  const joined = at("lost-none.m4a");
  ffmpeg(["-f", "concat", "-safe", "0", "-i", list, "-c", "copy", joined]);
  for (const file of [piped, joined]) {
    const [voice, song] = [await decodeHeard(file, null, { voice: true }), await decodeHeard(file, null)];
    assert.ok(Math.abs(strict(file).length - song.length) / 96000 > 0.03, `${file} has a step: ${strict(file).length}, ${song.length}`);
    assert.ok(voice.length === song.length && voice.every((v, k) => v === song[k]), `${file}: ${voice.length} and ${song.length} samples`);
  }
});

test("--sound-tracks is refused where it names no track the video has, before any work", () => {
  const video = two("few.mp4");
  const dumb = at("dumb.mp4");
  ffmpeg(["-i", video, "-map", "0:v", "-c", "copy", dumb]);
  const usage = "--sound-tracks takes the numbers of the video's sound tracks, counted from 1, such as 2 or 1,2";
  for (const given of ["mic", "0", 0, 1.5, "1-2", "1,,2", [], ["1", null], true, { a: 1 }, 100, `1${" ".repeat(200)}`]) assert.throws(() => build(readObject({ track: "a.wav", length: 4, "sound-tracks": given })), { message: usage }, JSON.stringify(given));
  assert.throws(() => build(readObject({ track: "a.wav", length: 4, "sound-tracks": "" })), { message: "--sound-tracks needs a value" });
  for (const given of [" 2, 1", [2, 1], ["1", 2]]) assert.deepEqual(build(readObject({ track: "a.wav", length: 4, "sound-tracks": given })).soundTracks, [0, 1]);
  assert.deepEqual(build(readObject({ track: "a.wav", length: 4, "sound-tracks": 2 })), parse(["a.wav", "--length", "4", "--sound-tracks", "2"]));
  refused(["--video", video, "--sound-tracks", "mic"], usage, 2);
  refused(["--video", video, "--sound-tracks", "3"], "--sound-tracks asks for 3, and few.mp4 has 2 sound tracks");
  refused(["--video", video, "--sound-tracks", "1,3,4"], "--sound-tracks asks for 3 and 4, and few.mp4 has 2 sound tracks");
  refused(["--video", dumb, "--sound-tracks", "1"], "--sound-tracks asks for 1, and dumb.mp4 has no sound track");
  refused(["--voice", video, "--sound-tracks", "3"], "--sound-tracks asks for 3, and few.mp4 has 2 sound tracks");
  refused(["--sound-tracks", "2"], "--sound-tracks asks for 2, and song.wav has one sound track");
});
