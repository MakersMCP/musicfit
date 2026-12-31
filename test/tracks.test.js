"use strict";

// Which sound tracks of a video a player gives together, and their one sound, how one
// on one side alone comes to both, and how long its last picture stands (tracks.js). The file is the same in every kit
// that has it, as tracks.js is.

const assert = require("node:assert/strict");
const { execFileSync, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const LIB = [["skills", require("../package.json").name, "scripts", "lib"], ["src"]].map((at) => path.join(__dirname, "..", ...at)).find((dir) => fs.existsSync(path.join(dir, "tracks.js")));
const { statedSound, statedEnd, lastStands, heardOf, tracksAsked, tracksWords, inWords, SIDES, sidesSaid, Sides, sideOf, onBoth, HELD, toBoth, sideWords, placed, wideOf, AAC_KEEPS, aacKeeps, ownSide, lopsided, onTwoSides, Clock, TO_METER, asOne, soundEnd, lateWords, readable, unsure, noDecoder } = require(path.join(LIB, "tracks.js"));

const labels = require("./fixtures/chan");

const missing = ["ffmpeg", "ffprobe"].some((tool) => spawnSync(tool, ["-version"]).error) && !process.env.CI ? "ffmpeg is not installed" : false;
const folder = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tracks-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

// The boxes of an MP4 made by hand: `long` gives a box its length in eight
// bytes, `open` lets it go to the end of the file.
const box = (name, body, { long = false, open = false } = {}) => {
  const head = Buffer.alloc(long ? 16 : 8);
  head.writeUInt32BE(long ? 1 : open ? 0 : 8 + body.length, 0);
  head.write(name, 4, "latin1");
  if (long) head.writeBigUInt64BE(BigInt(16 + body.length), 8);
  return Buffer.concat([head, body]);
};
const numbers = (...list) => Buffer.concat(list.map((n) => { const four = Buffer.alloc(4); four.writeUInt32BE(n); return four; }));
const trak = (kind, { on = true, group = 0, version = 0, times = [[100, 1024]], edits = null } = {}) => {
  const tkhd = Buffer.alloc(version ? 96 : 84);
  tkhd[0] = version;
  tkhd[3] = on ? 7 : 6;
  tkhd.writeInt16BE(group, version ? 46 : 34);
  const hdlr = Buffer.alloc(25);
  hdlr.write(kind, 8, "latin1");
  // QuickTime has a second one further in, of another kind.
  const inner = Buffer.alloc(25);
  inner.write("url ", 8, "latin1");
  // 48,000 to the second, and how many pieces of its sound stand how long.
  const mdhd = Buffer.alloc(version ? 36 : 24);
  mdhd[0] = version;
  mdhd.writeUInt32BE(48_000, version ? 20 : 12);
  const table = times ? [box("stbl", Buffer.concat([box("stsd", Buffer.alloc(16)), box("stts", numbers(0, times.length, ...times.flat()))]))] : [];
  // Where the edits of it stand: how long each lasts, in the movie's clock, and from where.
  const elst = edits && box("elst", Buffer.concat([numbers(version << 24, edits.length), ...edits.map(([lasts, from]) => (version ? numbers(0, lasts, 0, from, 65_536) : numbers(lasts, from, 65_536)))]));
  return box("trak", Buffer.concat([box("edts", elst || Buffer.alloc(8)), box("tkhd", tkhd), box("mdia", Buffer.concat([box("mdhd", mdhd), box("hdlr", hdlr), box("minf", Buffer.concat([box("hdlr", inner), ...table]))]))]));
};
const stated = (dir, bytes, reader = statedSound) => {
  const file = path.join(dir, "made");
  fs.writeFileSync(file, bytes);
  const fd = fs.openSync(file);
  try {
    return reader(fd);
  } finally {
    fs.closeSync(fd);
  }
};

test("an MP4's index says of each sound track whether it is on and which others it stands for", (t) => {
  const dir = folder(t);
  const head = box("ftyp", Buffer.from("isom\0\0\0\0"));
  const all = [trak("vide"), trak("soun"), trak("soun", { on: false, group: 3 }), trak("text", { group: 9 }), trak("soun", { version: 1, group: 3 })];
  const times = { pause: 1024 / 48_000, lasts: 102_400 / 48_000 };
  const want = [{ on: true, group: 0, ...times }, { on: false, group: 3, ...times }, { on: true, group: 3, ...times }];
  const moov = (more) => box("moov", Buffer.concat([box("mvhd", Buffer.alloc(100)), ...all]), more);
  assert.deepEqual(stated(dir, Buffer.concat([head, moov(), box("mdat", Buffer.alloc(50))])), want);
  // The index last, behind media whose length takes eight bytes, and one that goes
  // on to the file's end.
  assert.deepEqual(stated(dir, Buffer.concat([head, box("mdat", Buffer.alloc(50), { long: true }), moov({ open: true })])), want);
  assert.deepEqual(stated(dir, Buffer.concat([head, moov({ long: true })])), want);
  // Nothing is said by a file with no index, with none of a sound, with a track whose
  // header breaks off, or that is of another kind.
  assert.equal(stated(dir, Buffer.concat([head, box("mdat", Buffer.alloc(50))])), null);
  assert.equal(stated(dir, Buffer.concat([head, box("moov", trak("vide"))])), null);
  assert.equal(stated(dir, Buffer.concat([head, box("moov", box("trak", Buffer.concat([box("mdia", box("hdlr", Buffer.from("\0\0\0\0\0\0\0\0soun"))), box("tkhd", Buffer.alloc(20))])))])), null);
  assert.equal(stated(dir, Buffer.from("RIFF\x10\0\0\0WAVEfmt ")), null);
  assert.equal(stated(dir, Buffer.alloc(0)), null);
  // A box shorter than its own head ends the look and does not hold it up, and so does
  // a file made of nothing but boxes.
  assert.equal(stated(dir, Buffer.concat([head, Buffer.from([0, 0, 0, 3, 102, 114, 101, 101]), moov()])), null);
  assert.equal(stated(dir, Buffer.concat([Buffer.concat(Array.from({ length: 30_000 }, () => box("free", Buffer.alloc(0)))), moov()])), null);
});

test("an MP4's index says how long the last picture it stores stands and where the picture ends, which ffmpeg says beside no packet", (t) => {
  const dir = folder(t);
  // Its movie's clock counts a thousand to the second.
  const mvhd = Buffer.alloc(100);
  mvhd.writeUInt32BE(1000, 12);
  const index = (...tracks) => box("moov", Buffer.concat([box("mvhd", mvhd), ...tracks]));
  const end = (bytes, nth) => stated(dir, bytes, (fd) => statedEnd(fd, nth));
  // Five pictures, stored for 0.8, 0.8, 1.2, 2.8 and 0.04 s and shown from half a second on, for 12.
  const times = [[2, 38_400], [1, 57_600], [1, 134_400], [1, 1_920]];
  const film = trak("vide", { times, edits: [[500, 0xffffffff], [12_000, 38_400]] });
  assert.deepEqual(end(index(trak("soun"), film)), { lasts: 0.04, until: 12.5 });
  const other = trak("vide", { version: 1, times: [[3, 24_000]], edits: [[1500, 0]] });
  assert.deepEqual([end(index(film, other)), end(index(film, other), 1), end(index(film, other), 2)], [{ lasts: 0.04, until: 12.5 }, { lasts: 0.5, until: 1.5 }, null]);
  // A list of edits is not always there, nor does one say where it ends that has an edit of
  // no length, or is not all there; nor is there a last row that names a picture and a length.
  const short = (name, bytes) => {
    bytes.writeUInt32BE(9, bytes.indexOf(name) + 8);
    return bytes;
  };
  for (const [bytes, said] of [
    [index(trak("vide", { times })), { lasts: 0.04, until: null }],
    [index(trak("vide", { times, edits: [] })), { lasts: 0.04, until: null }],
    [index(trak("vide", { times, edits: [[12_000, 0], [0, 0]] })), { lasts: 0.04, until: null }],
    [short("elst", index(film)), { lasts: 0.04, until: null }],
    [short("stts", index(film)), { lasts: null, until: 12.5 }],
    ...[null, [], [[1, 1_920], [0, 1_920]], [[1, 1_920], [1, 0]]].map((few) => [index(trak("vide", { times: few })), { lasts: null, until: null }]),
  ]) assert.deepEqual(end(bytes), said);
  // Nothing is said by a file without a picture, that goes on in fragments, or that has no index.
  assert.equal(end(index(trak("soun"))), null);
  assert.equal(end(index(film, box("mvex", Buffer.alloc(0)))), null);
  assert.equal(end(box("mdat", Buffer.alloc(50))), null);
});

test("the last picture stands no longer than the last one stored, nor past the end of the edits, whatever ffmpeg says beside it", () => {
  const late = { at: 11.96, own: 2.8, tail: 0.04, before: true };
  const said = { lasts: 0.04, until: 12 };
  const stands = (packet, index) => {
    const seconds = lastStands({ ...late, ...packet }, index);
    return seconds && Math.round(seconds * 1e6) / 1e6;
  };
  assert.deepEqual([
    // As ffmpeg gives it up to 9.0, and from 9.1 on, with the index and without.
    stands({}, said), stands({}, null), stands({ tail: 7.16 }, said), stands({ tail: 7.16 }, null),
    // Where each picture's own time was known as the file was written, the edits alone say it.
    stands({ tail: 7.16 }, { lasts: 7.16, until: 12 }), stands({ tail: 7.16 }, { lasts: 7.16, until: null }),
    // A last one stored that is the last one shown says its own time.
    stands({ own: 0.04, before: false }, { lasts: 0.02, until: 12 }),
    // Edits that end a tick before it is over, or before it comes, take nothing off, and cut one short.
    stands({ own: 0.04 }, { lasts: 0.04, until: 11.9985 }), stands({}, { lasts: 0.04, until: 5.64 }), stands({ own: 0.04 }, { lasts: 0.04, until: 11.98 }),
    // Nothing beside it: the edits say it, or nothing does.
    stands({ own: 0, tail: NaN }, { lasts: null, until: 12 }), stands({ own: NaN, tail: 0 }, null),
  ], [0.04, 0.04, 0.04, 2.8, 0.04, 2.8, 0.04, 0.04, 0.04, 0.02, 0.04, null]);
});

test("the index says how long a sound track is and the longest pause in it, and nothing of one whose times it does not hold", (t) => {
  const dir = folder(t);
  const said = (...times) => stated(dir, box("moov", Buffer.concat(times.map((one, n) => trak("soun", { times: one, version: n % 2 })))));
  // One that jumps ten hours, and one of a clock that wavers for twenty thousand pieces and pauses for a minute in the last.
  const wavers = Array.from({ length: 20_000 }, (_, n) => [1, 1020 + (n % 9)]);
  const [jumps, slow, plain] = said([[500, 1024], [1, 36_000 * 48_000], [600, 1024]], [...wavers, [1, 60 * 48_000]], [[7, 1024], [0, 90_000]]);
  assert.deepEqual([jumps.pause, slow.pause, plain.pause], [36_000, 60, 1024 / 48_000]);
  assert.deepEqual([jumps.lasts, plain.lasts], [36_000 + (1100 * 1024) / 48_000, (7 * 1024) / 48_000]);
  assert.ok(Math.abs(slow.lasts - 60 - (20_000 * 1024) / 48_000) < 0.01, String(slow.lasts));
  // Written in fragments, or by an index that has no such table.
  assert.deepEqual(said([], null).map(({ pause, lasts }) => [pause, lasts]), [[null, null], [null, null]]);
  assert.deepEqual(stated(dir, box("moov", Buffer.concat([trak("soun"), box("mvex", Buffer.alloc(8))]))), [{ on: true, group: 0, pause: null, lasts: null }]);
  // More rows stated than there are.
  const cut = box("moov", trak("soun", { times: [[5, 1024]] }));
  cut.writeUInt32BE(4_000_000_000, cut.indexOf("stts") + 8);
  assert.deepEqual(stated(dir, cut), [{ on: true, group: 0, pause: 1024 / 48_000, lasts: 5120 / 48_000 }]);
});

test("heard is each track that is on, of those that stand for one another the first alone, and else the first", () => {
  const tracks = (n) => Array.from({ length: n }, (_, i) => ({ index: i + 1, codec: "aac", channels: 2 }));
  const on = (group = 0) => ({ on: true, group });
  const off = (group = 0) => ({ on: false, group });
  // A Mac's recorder: the computer's own sound and the microphone, both on.
  assert.deepEqual(heardOf(tracks(2), [on(), on()]), [0, 1]);
  // OBS Studio's own MP4: all on, all for one another.
  assert.deepEqual(heardOf(tracks(6), Array.from({ length: 6 }, () => on(1))), [0]);
  // ffmpeg's: one on.
  assert.deepEqual(heardOf(tracks(2), [on(1), off(1)]), [0]);
  assert.deepEqual(heardOf(tracks(2), [off(1), on(1)]), [1]);
  assert.deepEqual(heardOf(tracks(4), [on(2), on(5), on(2), on()]), [0, 1, 3]);
  assert.deepEqual(heardOf(tracks(3), [off(), off(), off()]), [0]);
  // An iPhone's: the same sound in AAC and in a form ffmpeg has no name for.
  const phone = [{ index: 1, codec: "", channels: 4 }, { index: 2, codec: "aac", channels: 2 }];
  assert.deepEqual(heardOf(phone, [on(1), off(1)]), [1]);
  assert.deepEqual(heardOf([phone[1], { ...phone[0], codec: "none" }], [on(), on()]), [0]);
  // One ffmpeg has a name for and was seen to have no decoder for is left out too.
  const [aac, apac] = [{ codec: "aac", channels: 1 }, { codec: "apple_apac", channels: 4, undecoded: true }];
  assert.deepEqual([aac, { ...aac, undecoded: false }, apac].map(readable), [true, true, false]);
  assert.deepEqual(heardOf([apac, aac], [on(), on()]), [1]);
  // Nothing said, or not of as many.
  assert.deepEqual(heardOf(tracks(3)), [0]);
  assert.deepEqual(heardOf(tracks(3), [on(), on()]), [0]);
  assert.deepEqual(heardOf(tracks(1), [off()]), [0]);
  assert.deepEqual(heardOf([]), []);
  assert.deepEqual(heardOf([phone[0]]), [0]);
});

test("ffmpeg is asked whether it decodes a track of whose samples ffprobe says nothing, and its own words tell", () => {
  const samples = null;
  // An iPhone's spatial sound, and DTS that begins far into the file.
  assert.deepEqual([{ codec: "apple_apac", samples, channels: 4 }, { codec: "dts", samples, channels: 2 }].map(unsure), [true, true]);
  // One that begins late in an MPEG-TS, one without a name, and one ffprobe says all of.
  assert.deepEqual([{ codec: "aac", samples, channels: 0 }, { codec: "", samples, channels: 4 }, { codec: "aac", samples: "fltp", channels: 2 }, { codec: "aac", channels: 2 }].map(unsure), [false, false, false, false]);
  // As ffmpeg 4.4, 6.1 and 9.0 say it, and with the names of the parts that say it taken off.
  for (const said of [
    "Decoder (codec mpegh_3d_audio) not found for input stream #0:2",
    "[aist#0:2/none @ 0x55f02d083ec0] Decoding requested, but no decoder found for: none\n[aost#0:0/pcm_s16le @ 0x55f02d080ec0] Error initializing a simple filtergraph",
    "[aist#0:2/apple_apac @ 0x5fa1e45258c0] Decoding requested, but no decoder found for: apple_apac\nError opening output file -.",
    "Decoding requested, but no decoder found for: ac4",
  ]) assert.equal(noDecoder(said), true, said);
  for (const said of ["", "[dca @ 0x55f02d083ec0] Invalid data found", "Error opening input file Decoder (codec none) not found.mov."]) assert.equal(noDecoder(said), false, said);
});

// How loud a tone is in stereo samples at 48 kHz between two seconds, on one side.
const level = (samples, hz, from, to, side = 0) => {
  let [s, c] = [0, 0];
  for (let i = Math.round(from * 48000); i < Math.round(to * 48000); i++) {
    const w = (2 * Math.PI * hz * i) / 48000;
    s += (samples[2 * i + side] || 0) * Math.sin(w);
    c += (samples[2 * i + side] || 0) * Math.cos(w);
  }
  return (2 * Math.hypot(s, c)) / Math.round((to - from) * 48000);
};

test("several tracks are read as one: each at its own level, in its own seconds and to its own end, whichever ends first", { skip: missing }, (t) => {
  const dir = folder(t);
  // Three tones, each [hertz, peak, channels, rate, begins, lasts].
  const tones = { low: [300, 0.1, 2, 48000], voice: [1000, 0.4, 1, 44100], high: [2500, 0.2, 2, 32000] };
  const make = (file, rows) => {
    const inputs = rows.flatMap(([name, begins, lasts]) => {
      const [hz, peak, channels, rate] = tones[name];
      return ["-itsoffset", String(begins), "-f", "lavfi", "-i", `aevalsrc=${Array.from({ length: channels }, () => `${peak}*sin(2*PI*${hz}*t)`).join("|")}:s=${rate}:d=${lasts}`];
    });
    execFileSync("ffmpeg", ["-nostdin", "-v", "error", ...inputs, ...rows.flatMap((_, i) => ["-map", `${i}:a`, `-disposition:a:${i}`, "default"]), "-c:a", "pcm_f32le", "-y", path.join(dir, file)]);
    return path.join(dir, file);
  };
  const read = (file, tracks, how) => {
    const out = path.join(dir, "one.f32");
    execFileSync("ffmpeg", ["-nostdin", "-v", "error", "-copyts", ...(how.inputs || [0]).flatMap(() => ["-i", file]), "-filter_complex", asOne(tracks, how), "-map", "[one]", "-c:a", "pcm_f32le", "-f", "f32le", "-y", out]);
    return new Float32Array(new Uint8Array(fs.readFileSync(out)).buffer);
  };
  const close = (got, want, what) => assert.ok(Math.abs(got - want) < 0.004 + want * 0.02, `${what}: ${got.toFixed(4)}, not ${want}`);
  const cases = [
    [["low", 0, 4], ["voice", 0, 2]],
    [["low", 0, 2], ["voice", 0, 4]],
    [["voice", 1.5, 2], ["low", 0, 4]],
    [["low", 0.5, 1], ["voice", 1.5, 2.5], ["high", 0, 2.2]],
  ];
  for (const rows of cases) {
    const what = JSON.stringify(rows);
    const tracks = rows.map(([name], index) => ({ index, channels: tones[name][2] }));
    const file = make("tones.mov", rows);
    const got = read(file, tracks, { seconds: 4 });
    assert.equal(got.length, 2 * 4 * 48000, what);
    const apart = { seconds: 4, inputs: [...tracks.keys()] };
    assert.deepEqual([...asOne(tracks, apart).matchAll(/\[(\d+:\d+)\]/g)].map((m) => m[1]), tracks.map(({ index }) => `${index}:${index}`));
    assert.equal(Buffer.compare(Buffer.from(read(file, tracks, apart).buffer), Buffer.from(got.buffer)), 0, `${what} from an input each`);
    for (const [name, begins, lasts] of rows) {
      const [hz, peak] = tones[name];
      for (const side of [0, 1]) {
        close(level(got, hz, begins + 0.1, begins + lasts - 0.1, side), peak, `${what} ${name}`);
        if (begins > 0.2) close(level(got, hz, 0, begins - 0.1, side), 0, `${what} ${name} before it begins`);
        if (begins + lasts < 3.8) close(level(got, hz, begins + lasts + 0.1, 4, side), 0, `${what} ${name} after its end`);
      }
    }
    // From a later second on, and shorter, each from an input of its own.
    const part = read(file, tracks, { start: 1.75, seconds: 1.5, inputs: [...tracks.keys()] });
    assert.equal(part.length, 2 * 1.5 * 48000, what);
    for (const [name, begins, lasts] of rows) {
      const [hz, peak] = tones[name];
      const [from, to] = [Math.max(0, begins - 1.75), Math.min(1.5, begins + lasts - 1.75)];
      if (to - from > 0.3) close(level(part, hz, from + 0.05, to - 0.05), peak, `${what} ${name} in the part`);
      if (from > 0.1) close(level(part, hz, 0, from - 0.05), 0, `${what} ${name} in the part before it begins`);
      if (to < 1.4) close(level(part, hz, Math.max(0, to) + 0.05, 1.5), 0, `${what} ${name} in the part after its end`);
    }
  }
});

test("as many tracks as an editor's file can have are added as two are, which is more than one of ffmpeg's filters takes at once", { skip: missing }, (t) => {
  const file = path.join(folder(t), "many.mov");
  const many = Array.from({ length: 40 }, (_, index) => ({ index, channels: 1 }));
  execFileSync("ffmpeg", ["-nostdin", "-v", "error", "-f", "lavfi", "-i", "aevalsrc=0.02*sin(2*PI*1000*t):s=48000:d=0.5", ...many.flatMap(() => ["-map", "0:a"]), "-c:a", "pcm_s16le", "-y", file]);
  const bytes = execFileSync("ffmpeg", ["-nostdin", "-v", "error", "-i", file, "-filter_complex", asOne(many, { seconds: 0.5 }), "-map", "[one]", "-c:a", "pcm_f32le", "-f", "f32le", "-"], { maxBuffer: 1 << 24 });
  const got = new Float32Array(new Uint8Array(bytes).buffer);
  assert.equal(got.length, 2 * 0.5 * 48000);
  for (const side of [0, 1]) assert.ok(Math.abs(level(got, 1000, 0.05, 0.45, side) - 0.8) < 0.01, `side ${side}: ${level(got, 1000, 0.05, 0.45, side)}`);
  // One alone, as where it only has to come to both sides.
  const single = execFileSync("ffmpeg", ["-nostdin", "-v", "error", "-i", file, "-filter_complex", asOne(many.slice(3, 4), { start: 0.1, seconds: 0.3 }), "-map", "[one]", "-c:a", "pcm_f32le", "-f", "f32le", "-"], { maxBuffer: 1 << 24 });
  const own = new Float32Array(new Uint8Array(single).buffer);
  assert.equal(own.length, 2 * 0.3 * 48000);
  for (const side of [0, 1]) assert.ok(Math.abs(level(own, 1000, 0.05, 0.25, side) - 0.02) < 0.001, `side ${side}`);
});

test("the one sound begins at 0 at the second it was asked from, as long as it was asked, a hole in a track stays one, and a time that jumps hours on is no silence to hold", { skip: missing }, (t) => {
  const dir = folder(t);
  // Two tones of four seconds, the second one of which goes on so many seconds later
  // after its first.
  const make = (name, later) => {
    const file = path.join(dir, name);
    execFileSync("ffmpeg", ["-nostdin", "-v", "error", "-f", "lavfi", "-i", "sine=f=300:r=44100:d=4", "-f", "lavfi", "-i", `aevalsrc=0.4*sin(2*PI*1000*t):s=22050:d=4,asetpts='PTS+gte(T,1)*${later}/TB'`, "-map", "0:a", "-map", "1:a", "-c:a", "pcm_s16le", "-y", file]);
    return file;
  };
  const tracks = [{ index: 0, channels: 1 }, { index: 1, channels: 1 }];
  const read = (file, start, seconds) => {
    const out = path.join(dir, "one.f32");
    const run = spawnSync("ffmpeg", ["-nostdin", "-nostats", "-benchmark", "-copyts", "-i", file, "-filter_complex", asOne(tracks, { start, seconds, out: "s" }), "-map", "[s]", "-c:a", "pcm_f32le", "-f", "f32le", "-y", out], { encoding: "utf8", maxBuffer: 1 << 26, timeout: 60_000 });
    assert.equal(run.status, 0, run.stderr);
    const bytes = fs.readFileSync(out);
    // What ffmpeg says that it held at most, in a unit that is another one on a Mac.
    return { samples: new Float32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4), held: Number(/bench: maxrss=(\d+)/.exec(run.stderr)[1]) };
  };
  const hole = make("hole.mkv", 1.5);
  for (const [start, seconds] of [[0, 3.5], [0.25, 3], [0.5001, 0.4]]) {
    const { samples } = read(hole, start, seconds);
    assert.equal(samples.length, 2 * Math.round(seconds * 48000), `${start} ${seconds}`);
    for (const [from, to, peak] of [[0, 1, 0.4], [1, 2.5, 0], [2.5, 3.5, 0.4]]) {
      const [a, b] = [Math.max(0, from - start) + 0.05, Math.min(seconds, to - start) - 0.05];
      if (b - a > 0.2) assert.ok(Math.abs(level(samples, 1000, a, b) - peak) < 0.01, `from ${start}: ${a} to ${b} is ${level(samples, 1000, a, b).toFixed(3)}, not ${peak}`);
    }
  }
  const usual = read(hole, 0.25, 1.5);
  const jump = read(make("hours.mkv", 36_000), 0.25, 1.5);
  assert.equal(jump.samples.length, usual.samples.length);
  assert.ok(jump.held < 3 * usual.held, `${jump.held} held, and ${usual.held} without the jump`);
});

test("a sound on one side alone, and one whose sides take each other away, is told by four levels", () => {
  const none = -Infinity;
  for (const [what, levels, side] of [
    ["the right side is empty", [-20.2, none, -26.2, -26.2], "left"],
    ["an open input hisses on the left one", [-73.5, -20.2, -26.2, -26.2], "right"],
    ["a codec left something on the right one", [-20.6, -109.5, -26.6, -26.6], "left"],
    ["20 dB apart", [-20, -40, -25.2, -26.9], "left"],
    ["not quite", [-20, -39.9, -25.2, -26.9], null],
    ["the same on both", [-20.2, -20.2, -20.2, -76.9], null],
    ["one is the other upside down", [-20.2, -20.2, -69.1, -20.2], "against"],
    ["20 dB under", [-20, -20, -40, -20], "against"],
    ["not quite", [-20, -20, -39.9, -20], null],
    ["two sounds that have nothing in common", [-20, -21, -23.5, -23.5], null],
    ["a quiet voice", [-66, none, -72, -72], "left"],
    ["nothing is heard", [none, none, none, none], null],
    ["an empty recording's hiss, on one side", [-73, none, -79, -79], null],
  ]) assert.equal(sideOf(levels), side, what);
  assert.equal(sideWords("left", "the sound", "The files have it on both."), "The sound is on the left side alone, as a microphone on one input of an audio interface is recorded. The files have it on both.");
  assert.equal(sideWords("right", "sound track 2", "The video has it on both."), "Sound track 2 is on the right side alone, as a microphone on one input of an audio interface is recorded. The video has it on both.");
  assert.equal(sideWords("against", "the sound", "The files have it on both."), "The two sides of the sound take each other away, as a cable wired the other way round gives them: on a phone's one speaker little or nothing of it is heard. The files have it on both.");
});

test("the four levels are the same by ffmpeg and out of the samples, and such a sound comes to both sides as loud as it was on its own", { skip: missing }, (t) => {
  const dir = folder(t);
  const voice = "0.25*sin(2*PI*1000*t)";
  const sound = (name, left, right) => {
    const file = path.join(dir, name);
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", `aevalsrc=${left}|${right}:s=48000:d=2`, "-c:a", "pcm_f32le", file]);
    return file;
  };
  const read = (file, filter) => {
    const r = spawnSync("ffmpeg", ["-v", "error", "-nostdin", "-i", file, ...(filter ? ["-af", filter] : []), "-ac", "2", "-f", "f32le", "-"], { maxBuffer: 1 << 26 });
    assert.equal(r.status, 0, String(r.stderr));
    return new Float32Array(new Uint8Array(r.stdout).buffer);
  };
  const levels = (samples) => new Sides().take(samples).levels();
  // A tone under the voice, the same on both sides, is there afterwards too.
  const tone = "0.01*sin(2*PI*400*t)";
  for (const [name, left, right, side] of [
    ["left.wav", voice, "0", "left"],
    ["right.wav", `0.05*${voice}`, voice, "right"],
    ["against.wav", `${voice}+${tone}`, `-${voice}+${tone}`, "against"],
    ["both.wav", voice, `0.5*${voice}`, null],
  ]) {
    const file = sound(name, left, right);
    const said = spawnSync("ffmpeg", ["-hide_banner", "-nostdin", "-nostats", "-loglevel", "info", "-i", file, "-af", SIDES, "-f", "null", "-"], { encoding: "utf8" });
    assert.equal(said.status, 0, said.stderr);
    const samples = read(file);
    const [asked, counted] = [sidesSaid(said.stderr), levels(samples)];
    assert.equal(asked.length, 4, said.stderr);
    for (const [n, level] of asked.entries()) assert.ok(level === counted[n] || Math.abs(level - counted[n]) < 0.01 || Math.max(level, counted[n]) < -120, `${name}: ${asked} by ffmpeg, ${counted} out of the samples`);
    assert.deepEqual([sideOf(asked), sideOf(counted)], [side, side], name);
    // As many at a time as come, it is the same.
    const pieces = new Sides();
    for (let at = 0; at < samples.length; at += 9998) pieces.take(samples, at, Math.min(samples.length, at + 9998));
    assert.deepEqual(pieces.levels(), counted);
    const made = read(file, onTwoSides({ channels: 2, side }));
    const now = levels(made);
    if (side) toBoth(samples, side);
    assert.ok(made.length === samples.length && made.every((v, i) => Math.abs(v - samples[i]) < 1e-6), `${name}: the samples are ffmpeg's`);
    if (side) assert.ok(now.slice(0, 3).every((level) => Math.abs(level + 15.05) < 0.5), `${name}: ${now}`);
    else assert.ok(Math.abs(now[0] - now[1] - 6.02) < 0.01, `${name}: ${now}`);
    if (side === "against") assert.ok(made.every((v, i) => i % 2 || Math.abs(v - 0.25 * Math.sin((2 * Math.PI * 1000 * i) / 96000) - 0.01 * Math.sin((2 * Math.PI * 400 * i) / 96000)) < 1e-4), `${name}: the tone is there`);
  }
  assert.deepEqual(levels(new Float32Array(0)), [-Infinity, -Infinity, -Infinity, -Infinity]);
});

test("a sound that is on both sides beside one on one side alone is not cut off at full scale, whatever the file keeps it in", { skip: missing }, (t) => {
  const dir = folder(t);
  // A quiet voice on the left, and a bell of three tenths of a second on both.
  const bell = "0.8*sin(2*PI*600*t)*gte(t\\,1)*lt(t\\,1.3)";
  const peak = (samples, from, to) => samples.subarray(2 * 48000 * from, 2 * 48000 * to).reduce((most, v) => Math.max(most, Math.abs(v)), 0);
  for (const codec of ["pcm_s16le", "pcm_s24le", "flac"]) {
    const file = path.join(dir, `${codec}.mkv`);
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", `aevalsrc=0.2*sin(2*PI*1000*t)+${bell}|${bell}:s=48000:d=3`, "-c:a", codec, file]);
    const read = (filter) => {
      const r = spawnSync("ffmpeg", ["-v", "error", "-nostdin", "-i", file, "-af", filter, "-f", "f32le", "-"], { maxBuffer: 1 << 26 });
      assert.equal(r.status, 0, String(r.stderr));
      return new Float32Array(new Uint8Array(r.stdout).buffer);
    };
    const both = read(onBoth("left"));
    assert.ok(peak(both, 1, 1.3) > 1.7, `${codec}: ${peak(both, 1, 1.3)}`);
    // Held, it is as long, no moment of it is over full scale, and the rest is as it was,
    // a thousandth of a second later.
    const held = read(`${onBoth("left")},${HELD}`);
    assert.equal(held.length, both.length);
    assert.ok(peak(held, 0, 3) < 0.895, `${codec}: ${peak(held, 0, 3)}`);
    for (const [from, to] of [[0, 0.99], [1.45, 2.9]]) {
      for (let i = 2 * Math.round(48000 * from); i < 2 * 48000 * to; i += 2) assert.ok(Math.abs(held[i + 94] - both[i]) < 1e-4, `${codec}: ${i}`);
    }
  }
});

test("channels ffmpeg has no place for are given one, and any others keep their names", () => {
  const map = (layout) => placed({ layout }).replace(/^channelmap=map=(\S+):channel_layout=(\S+)$/, "$1 $2");
  for (const layout of [undefined, "", "unknown", "mono", "stereo", "5.1(side)", "1 channels (FL)", "4 channels (FC+LFE+BL+BR)", "2 channels (FR+FL)", "6 channels (FL+FC+FR+SL+SR+LFE)", "8 channels (FL+FR+FC+LFE+BL+BR+DL+DR)"]) assert.equal(map(layout), "", layout);
  // What a MiniDV tape comes to in iMovie, and what other files were seen with.
  assert.equal(map("4 channels (FL+FR+UNSD+UNSD)"), "0|1 FL+FR");
  for (const layout of ["4 channels (UNSD+UNSD+UNSD+UNSD)", "2 channels (LFE+LFE2)", "2 channels (BL+BR)", "2 channels (SL+SR)", "2 channels (UNK+UNK)", "2 channels (TFL+TFR)"]) assert.equal(map(layout), "0|1 FL+FR", layout);
  // From all round, and with a sound of two sides for the head above it.
  assert.deepEqual(["ambisonic 1", "ambisonic 1+stereo", "ambisonic 2+stereo"].map(map), ["0|0 FL+FR", "4|5|0 FL+FR+FC", "9|10|0 FL+FR+FC"]);
  // Two microphones both named the middle one: ffmpeg alone hears the first of them.
  assert.equal(map("2 channels (FC+FC)"), "0|1 FL+FR");
  assert.equal(map("4 channels (FL+FR+FL+FR)"), "0|1|2|3 FL+FR+BL+BR");
  assert.equal(map("4 channels (FC+FC+FC+FC)"), "0|1|2|3 FL+FR+BL+BR");
  // One in use beside one that is not is all there is.
  assert.deepEqual(["2 channels (FL+UNSD)", "2 channels (UNSD+FR)", "2 channels (FC+UNSD)"].map(map), ["0|0 FL+FR", "1|1 FL+FR", "0|0 FL+FR"]);
  assert.equal(map("3 channels (FL+FC+UNSD)"), "0|1 FL+FR");
  // What fits stays, in ffmpeg's own order, and nothing in use is lost.
  assert.equal(map("4 channels (FL+FR+FC+BL)"), "0|1|2|3 FL+FR+FC+BC");
  assert.equal(map("5 channels (UNSD+FC+FR@x+FL@y+LFE)"), "3|2|1|4 FL+FR+FC+LFE");
  // A left and a right total, the middle one beside its bass, and a pair behind beside it.
  assert.deepEqual(["downmix", "2 channels (FC+LFE)", "2 channels (LFE+FC)", "3 channels (LFE+BL+BR)"].map(map), ["0|1 FL+FR", "0|0 FL+FR", "1|1 FL+FR", "1|2 FL+FR"]);
  assert.equal(map("8 channels (FL+FR+FC+LFE+BL+BR+UNK+UNK)"), "0|1|2|3|4|5|6|7 FL+FR+FC+LFE+BL+BR+SL+SR");
  for (const pair of ["UNK+UNK", "WL+WR"]) assert.equal(map(`4 channels (FL+FR+${pair})`), "0|1|2|3 FL+FR+BL+BR", pair);
  assert.deepEqual(["3 channels (FL+FR+UNK)", "4 channels (FL+FR+FC+UNK)", "3 channels (FL+FR+SL)", "4 channels (FL+FR+BL+SR)", "3 channels (BL+BR+SL)"].map(map), ["0|1|2 FL+FR+FC", "0|1|2|3 FL+FR+FC+BC", "0|1|2 FL+FR+BC", "0|1|2|3 FL+FR+BL+BR", "0|1|2 FL+FR+BC"]);
  assert.equal(map("6 channels (FL+FR+UNK+UNK+UNK+UNK)"), "0|1|2|3|4|5 FL+FR+BL+BR+SL+SR");
  assert.equal(map("5 channels (FL+FR+LFE+LFE2+UNSD)"), "0|1|2 FL+FR+LFE");
  assert.deepEqual([["4 channels (FL+FR+UNSD+UNSD)", 4], ["5 channels (FL+FR+FC+LFE+UNSD)", 5], ["5.1", 6], ["mono", 1], [undefined, 2]].map(([layout, channels]) => wideOf({ layout, channels })), [2, 4, 6, 1, 2]);
});

test("a sound whose channels have no place for ffmpeg is read, each on its side, and two tracks named left and right are one in stereo", { skip: missing }, (t) => {
  const dir = folder(t);
  const tone = (hz) => `0.2*sin(2*PI*${hz}*t)`;
  const made = (name, sources, to) => {
    const file = path.join(dir, name);
    execFileSync("ffmpeg", ["-nostdin", "-v", "error", ...sources.flatMap((of) => ["-f", "lavfi", "-i", `aevalsrc=${of}:s=48000:d=1`]), ...sources.flatMap((_, n) => ["-map", `${n}:a`]), "-c:a", "pcm_s16le", file]);
    return to ? labels(file, to) : file;
  };
  const tracks = (file) => JSON.parse(execFileSync("ffprobe", ["-v", "error", "-show_entries", "stream=index,channels,channel_layout", "-of", "json", file], { encoding: "utf8" })).streams.map((one) => ({ index: one.index, channels: one.channels, layout: one.channel_layout }));
  const heard = (file) => {
    const graph = asOne(tracks(file), { seconds: 1 });
    const x = new Float32Array(new Uint8Array(execFileSync("ffmpeg", ["-nostdin", "-v", "error", "-i", file, "-filter_complex", graph, "-map", "[one]", "-f", "f32le", "-"], { maxBuffer: 1 << 26 })).buffer);
    const level = (side, hz) => {
      let [a, b] = [0, 0];
      for (let i = 4800; i < 43_200; i++) {
        a += x[2 * i + side] * Math.sin((2 * Math.PI * hz * i) / 48_000);
        b += x[2 * i + side] * Math.cos((2 * Math.PI * hz * i) / 48_000);
      }
      return Math.round((2000 * Math.hypot(a, b)) / 38_400) / 1000;
    };
    return [300, 1000, 2000].map((hz) => [level(0, hz), level(1, hz)]);
  };
  const [left, right] = [[0.2, 0], [0, 0.2]];
  const two = `${tone(300)}|${tone(1000)}`;
  const four = `${two}|0|0`;
  assert.deepEqual(heard(made("back.mov", [`${two}:c=BL+BR`])).slice(0, 2), [left, right]);
  assert.deepEqual(heard(made("bass.mov", [two], [4, 37])).slice(0, 2), [left, right]);
  // Two named the middle one, which ffmpeg 6.1 takes for one channel.
  const middles = made("middles.mov", [two], [3, 3]);
  if (tracks(middles)[0].channels === 2) assert.deepEqual(heard(middles).slice(0, 2), [left, right]);
  // ffmpeg before 7 has no names for these and mixes four channels its own way.
  const said = tracks(made("tape.mov", [four], [1, 2, 0, 0]))[0].layout;
  if (/UNSD/.test(said)) {
    assert.deepEqual(heard(path.join(dir, "tape.mov")).slice(0, 2), [left, right]);
    assert.deepEqual(heard(made("unused.mov", [four], [0, 0, 0, 0])).slice(0, 2), [left, right]);
  } else assert.equal(said, undefined);
  // A third one the file gives no name ffmpeg knows is heard too.
  const third = made("third.mov", [`${two}|${tone(2000)}`], [1, 2, 42]);
  if (/UNK/.test(tracks(third)[0].layout)) {
    const [low, high, more] = heard(third);
    assert.ok(low[0] > 0.19 && low[1] < 0.01 && high[1] > 0.19 && high[0] < 0.01 && more[0] > 0.1 && Math.abs(more[0] - more[1]) < 0.002, JSON.stringify([low, high, more]));
  }
  // One alone behind is on both sides.
  const [one, other, behind] = heard(made("part.mov", [`${two}|0|${tone(2000)}:c=FL+FR+FC+BL`]));
  assert.ok(one[0] > 5 * one[1] && other[1] > 5 * other[0] && behind[0] > 0.05 && Math.abs(behind[0] - behind[1]) < 0.002, JSON.stringify([one, other, behind]));
  // Left and right on tracks of their own.
  assert.deepEqual(heard(made("pair.mov", [`${tone(300)}:c=FL`, `${tone(1000)}:c=FR`])).slice(0, 2), [left, right]);
  assert.deepEqual(heard(made("three.mov", [`${tone(300)}:c=FL`, `${tone(1000)}:c=FR`, `${tone(2000)}:c=FC`])), [left, right, [0.2, 0.2]]);
  assert.deepEqual(heard(made("lefts.mov", [`${tone(300)}:c=FL`, `${tone(1000)}:c=FL`])).slice(0, 2), [[0.2, 0.2], [0.2, 0.2]]);
});

test("of a left and a right track one of which holds nothing, or hardly more, both are on both sides", () => {
  const one = (name) => ({ channels: 1, layout: name && `1 channels (${name})` });
  const [left, right, middle, stereo] = [one("FL"), one("FR"), one("FC"), { channels: 2, layout: "stereo" }];
  assert.deepEqual(lopsided([left, right], [-20, -26]), []);
  assert.deepEqual(lopsided([left, right], [-20, -58]), [left, right]);
  assert.deepEqual(lopsided([stereo, right, middle, left], [-20, null, -20, -31]), [right, left]);
  // The louder of two left ones counts, and nothing is said of any that are no such two.
  assert.deepEqual(lopsided([left, right, left, right], [-60, -20, -22, null]), []);
  for (const [tracks, loud] of [[[left, right], [null, null]], [[left, left], [-20, null]], [[left, middle], [-20, null]], [[stereo, stereo], [-20, null]]]) assert.deepEqual(lopsided(tracks, loud), []);
  const marked = [left, right].map((track) => ({ ...track, both: true }));
  assert.deepEqual([[left, right], marked].map((tracks) => tracks.map((track) => ownSide(track, tracks))), [["left", "right"], [null, null]]);
});

test("a sound in each of these sets of channels is read back from an AAC as it was, and what is given a place becomes one", { skip: missing }, (t) => {
  const film = "6 channels (FL+FC+FR+SL+SR+LFE)";
  assert.ok(AAC_KEEPS.every((layout) => aacKeeps({ layout })) && aacKeeps({}) && aacKeeps({ layout: "unknown" }));
  assert.deepEqual([film, "1 channels (FL)", "2 channels (BL+BR)", "5.1.4", "2.1", "quad", "quad(side)", "5.1(side)"].filter((layout) => aacKeeps({ layout })), []);
  // A tone in each channel, low enough for the one of the bass, half a second of each set.
  const file = path.join(folder(t), "sets.mp4");
  const wide = (layout) => ({ mono: 1, stereo: 2 })[layout] || layout.split(".").reduce((sum, n) => sum + Number(n), 0);
  const tones = (n) => Array.from({ length: n }, (_, i) => `0.1*sin(2*PI*${60 + 20 * i}*t)`).join("|");
  const sets = [...AAC_KEEPS.map((layout) => [layout, `aevalsrc=${tones(wide(layout))}:s=48000:d=0.6:c=${layout}`]),
    // A pair behind, brought to one of them.
    ["stereo", `aevalsrc=${tones(2)}:s=48000:d=0.6:c=BL+BR,${placed({ layout: "2 channels (BL+BR)" })},aformat=channel_layouts=${AAC_KEEPS.join("|")}`]];
  const made = spawnSync("ffmpeg", ["-hide_banner", "-nostdin", "-v", "error", ...sets.flatMap(([, how]) => ["-f", "lavfi", "-i", how]), ...sets.flatMap((_, n) => ["-map", `${n}:a`]), "-c:a", "aac", "-aac_coder", "twoloop", "-b:a", "256k", file]);
  assert.equal(made.status, 0, String(made.stderr));
  const named = spawnSync("ffprobe", ["-v", "error", "-show_entries", "stream=channel_layout", "-of", "csv=p=0", file], { encoding: "utf8" }).stdout.trim().split(/\s+/);
  assert.deepEqual(named, sets.map(([layout]) => layout));
  for (const [n, [layout]] of sets.entries()) {
    const wides = wide(layout);
    const { stdout } = spawnSync("ffmpeg", ["-nostdin", "-v", "error", "-i", file, "-map", `0:${n}`, "-f", "f32le", "-"], { maxBuffer: 1 << 26 });
    const x = new Float32Array(new Uint8Array(stdout).buffer);
    // Which channels hold tone i, over 0.5 s, in which each of them has whole waves.
    const holds = (i) => Array.from({ length: wides }, (_, c) => c).filter((c) => {
      let [a, b] = [0, 0];
      for (let at = 2400; at < 26400; at++) {
        a += x[at * wides + c] * Math.sin((2 * Math.PI * (60 + 20 * i) * at) / 48000);
        b += x[at * wides + c] * Math.cos((2 * Math.PI * (60 + 20 * i) * at) / 48000);
      }
      return Math.hypot(a, b) / 12000 > 0.03;
    });
    assert.deepEqual(Array.from({ length: wides }, (_, i) => holds(i)), Array.from({ length: wides }, (_, i) => [i]), `${layout}, ${n}`);
  }
});

test("a meter hears a sound shorter than the four tenths of a second it reads at a time, and one behind the last whole tenth", { skip: missing }, () => {
  // Silence of so many seconds, then a tone for so many.
  const heard = (silence, tone) => {
    const r = spawnSync("ffmpeg", ["-hide_banner", "-nostdin", "-v", "info", "-nostats", "-f", "lavfi", "-i", `aevalsrc='if(lt(t,${silence}),0,0.25*sin(2*PI*1000*t))':s=48000:d=${silence + tone}`, "-af", `${onTwoSides({ channels: 1 })},${TO_METER},ebur128=framelog=verbose`, "-f", "null", "-"], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    return Number((/ I: +(-?[\d.]+) LUFS/.exec(r.stderr.slice(r.stderr.lastIndexOf("Integrated loudness:"))) || [0, -Infinity])[1]);
  };
  for (const [silence, tone] of [[0, 0.2], [0, 0.05], [0.5, 0.06], [5, 0.06]]) {
    const level = heard(silence, tone);
    assert.ok(level > -40 && level < -10, `${tone} s behind ${silence}: ${level} LUFS`);
  }
  assert.ok(!(heard(1, 0) > -70), "silence");
});

test("the one sound ends with the last of its tracks, but a track whose times jump is heard as far as the picture and the others go", () => {
  // Each track is [where it ends, its longest pause, where it begins].
  const tracks = (list) => list.map(([end, pause = 0.02, begin = 0]) => ({ begin, end, pause }));
  for (const [list, picture, want] of [
    [[[24], [24]], 24, { end: 24, late: [] }],
    // A real voice goes on after the picture for as long as it does: a minute, or an hour and more over a cover.
    [[[24], [90]], 24, { end: 90, late: [] }],
    [[[24], [7200]], 24, { end: 7200, late: [] }],
    // Its times jump by ten hours, by one, by eleven minutes; in the first, in both, twice.
    [[[24], [36_024, 36_000]], 24, { end: 24, late: [1] }],
    [[[24], [3624, 3600]], 24, { end: 24, late: [1] }],
    [[[684, 660], [24]], 24, { end: 24, late: [0] }],
    [[[36_024, 36_000], [36_030, 36_000]], 24, { end: 24, late: [0, 1] }],
    [[[7200], [90_000, 40_000], [7100]], 24, { end: 7200, late: [1] }],
    // It begins hours after all the rest.
    [[[24], [36_024, 0.02, 36_000]], 24, { end: 24, late: [1] }],
    [[[36_024, 0.02, 36_000], [20]], 24, { end: 24, late: [0] }],
    [[[36_024, 0.02, 36_000], [36_100, 0.02, 36_001]], 24, { end: 24, late: [0, 1] }],
    // One that joins eleven minutes in, where one of three has ended and one goes on, does not, nor do two that begin late with nothing before them.
    [[[24], [3600], [4300, 0.02, 700]], 24, { end: 4300, late: [] }],
    [[[2000, 0.02, 700], [760, 0.02, 701]], null, { end: 2000, late: [] }],
    // A pause of nine minutes, and one of an hour in a film that goes on beside it, are pauses.
    [[[24], [564, 540]], 24, { end: 564, late: [] }],
    [[[7200], [7230, 3600]], 7200, { end: 7230, late: [] }],
    // No picture to go by: the others are, and where each jumps nothing is.
    [[[24], [36_024, 36_000]], null, { end: 24, late: [1] }],
    [[[24], [36_024, 0.02, 36_000]], null, { end: 24, late: [1] }],
    [[[36_024, 36_000], [36_030, 36_000]], null, { end: 36_030, late: [] }],
    [[[24], [7200]], null, { end: 7200, late: [] }],
    // A file that does not say how long the pauses are: an hour after the picture and another track.
    [[[24, null], [3624, null]], 24, { end: 3624, late: [] }],
    [[[24, null], [36_024, null]], 24, { end: 24, late: [1] }],
    [[[7200, null], [7230, null]], 24, { end: 7230, late: [] }],
    [[[24, null], [36_024, null]], null, { end: 36_024, late: [] }],
  ]) assert.deepEqual(soundEnd(tracks(list), picture), want, JSON.stringify([list, picture]));
  assert.deepEqual(soundEnd([{ end: 24 }, { end: 36_024 }], 24), { end: 24, late: [1] });
  assert.equal(lateWords([2], 24.04, "the video"), "The times of sound track 2 of the video jump to long after the rest of it, as in a damaged file, so it is heard up to 24.0 s");
  assert.equal(lateWords([1, 3], 7200, "the recording"), "The times of sound tracks 1 and 3 of the recording jump to long after the rest of it, as in a damaged file, so they are heard up to 7200.0 s");
});

test("a run is told which tracks to hear by their numbers, and says which it heard", () => {
  for (const [given, want] of [["2", [1]], [2, [1]], ["1,2", [0, 1]], [" 2, 1", [0, 1]], [[3, 1, "3"], [0, 2]], ["99", [98]]]) assert.deepEqual(tracksAsked(given), want, JSON.stringify(given));
  for (const given of ["", " ", "0", 0, "1-2", "1,,2", "mic", "1.5", 1.5, -1, "-1", "1e1", "100", 100, [], [[1]], [null], null, undefined, true, {}]) assert.equal(tracksAsked(given), null, String(JSON.stringify(given)));
  const two = [{ track: 1, channels: 2 }, { track: 2, channels: 1 }];
  assert.equal(tracksWords(two), "1 (stereo) and 2 (mono)");
  assert.equal(tracksWords(two, [null, -19.24]), "1 (stereo, silent) and 2 (mono, -19.2 LUFS)");
  assert.equal(tracksWords([{ track: 3, channels: 6 }]), "3 (6 channels)");
  assert.equal(tracksWords([{ track: 1, channels: 0 }, two[1], { track: 4, channels: 2 }], [-20, null, -30]), "1 (-20.0 LUFS), 2 (mono, silent) and 4 (stereo, -30.0 LUFS)");
  assert.equal(tracksWords([{ track: 5, channels: 0 }]), "5");
  assert.equal(inWords([3]), 3);
});

// A sound of `n` packets of 1,024 samples at 48 kHz whose times are moved at some of
// them, { place: seconds }, and `told` as a file would say them.
const LONG = 1024 / 48000;
function clocked(n, moved = {}, told = (at) => at, { codec = "aac", rate = 48000, lasts = LONG } = {}) {
  const clock = new Clock({ codec, rate });
  let by = 0;
  for (let i = 0; i < n; i++) clock.take(told(i * LONG + (by += moved[i] || 0), i), lasts);
  return clock.fill();
}
const thousandths = (at) => Math.round(at * 1000) / 1000;

test("a sound with a hole or an overlap in it is put right there, and one without as ffmpeg does it by itself", () => {
  assert.equal(clocked(2000), null);
  for (const by of [0.0453, 0.085, 0.0213, -0.0213, 0.006]) assert.equal(clocked(2000, { 900: by }), 0.005, `${by}`);
  assert.equal(clocked(2000, { 1: 0.045 }), 0.005, "a hole behind the first packet");
  assert.equal(clocked(2000, { 300: -0.0213, 301: -0.0014, 620: -0.0013, 900: -0.0133, 1200: 0.0131 }), 0.005, "clips joined as they are");
  // What ffmpeg puts right by itself stays with it.
  assert.equal(clocked(2000, { 900: 1.2 }), null);
  assert.equal(clocked(2000, { 900: 1.2, 1500: 0.03 }), 0.005);
});

test("what ffmpeg's loudnorm leaves is no hole: the last 2.9 seconds of a sound late by its times, and of each clip joined after it", () => {
  const last = Math.round(2.9 / LONG);
  for (const by of [0.09, 0.0433, 0.006]) assert.equal(clocked(2000, { [2000 - last]: by }), null, `${by}`);
  // Cut to the picture, by as much as it is late.
  assert.equal(clocked(2000, { [2000 - last + 4]: 0.09 }), null);
  const clips = [400, 900, 1400, 2000].flatMap((end) => [[end - last, 0.05], ...(end < 2000 ? [[end, -0.0213]] : [])]);
  assert.equal(clocked(2000, Object.fromEntries(clips)), null);
  // Any other place is a hole, and so is a sound that is too long there.
  assert.equal(clocked(2000, { [2000 - last - 6]: 0.09 }), 0.005);
  assert.equal(clocked(2000, { [2000 - 60]: 0.09 }), 0.005);
  assert.equal(clocked(2000, { [2000 - last]: -0.0213 }), 0.005);
  assert.equal(clocked(2000, { 300: 0.045, 700: 0.045, [2000 - last]: 0.045 }), 0.005);
});

test("a file that counts in thousandths of a second is read the same way, also one that leaves the rest off a packet's length", () => {
  assert.equal(clocked(20_000, {}, thousandths, { lasts: 0.021 }), null);
  assert.equal(clocked(20_000, { 900: 0.0427 }, thousandths, { lasts: 0.021 }), 0.005);
  // AC-3 at 44.1 kHz, and AAC at 24 kHz, whose packets a Matroska calls 0.034 and 0.042 s.
  for (const [codec, samples, rate] of [["ac3", 1536, 44_100], ["eac3", 1536, 44_100], ["aac", 1024, 24_000], ["aac", 2048, 48_000]]) {
    const lasts = Math.floor((samples / rate) * 1000) / 1000;
    const clock = new Clock({ codec, rate });
    for (let i = 0; i < 2000; i++) clock.take(thousandths((i * samples) / rate + (i < 900 ? 0 : 0.0853)), lasts);
    assert.deepEqual([clock.long(), clock.fill()], [samples / rate, 0.005], `${codec} at ${rate}`);
  }
});

test("a sound that is read as its packets come is laid on its clock where it leaves it, by however much, and not where nothing is missing or its times jump", () => {
  const apart = (moved, n = 2000) => {
    const clock = new Clock({ codec: "aac", rate: 48_000 });
    let by = 0;
    for (let i = 0; i < n; i++) clock.take(i * LONG + (by += moved[i] || 0), LONG);
    return clock.apart();
  };
  assert.deepEqual([apart({}), apart({ 900: 0.0853 }), apart({ 900: 1.2 }), apart({ 900: 1.2, 1500: 0.03 })], [null, 0.005, 0.005, 0.005]);
  assert.deepEqual([apart({ 900: 7200 }), apart({ [2000 - Math.round(2.9 / LONG)]: 0.05 }), apart({}, 2)], [null, null, null]);
  // An MP4 written into a pipe states its first packet longer, and joined clips overlap.
  assert.deepEqual([apart({ 1: 0.0453 }), apart({ 400: -0.0213, 800: -0.0213 }), apart({ 1: 0.0453, 900: 0.0853 }), apart({ 400: -0.0213, 900: 0.0853 })], [null, null, 0.005, 0.005]);
});

test("a sound whose times waver or drift is put right only by more than that", () => {
  const wavers = (most) => (at, i) => at + most * Math.sin(i * 2.4);
  assert.equal(clocked(2000, {}, wavers(0.002)), null);
  assert.equal(clocked(2000, { 900: 0.08 }, wavers(0.002)), 0.005);
  assert.equal(clocked(2000, { 900: 0.08 }, wavers(0.008)), 0.02);
  assert.equal(clocked(2000, { 900: 0.08 }, wavers(0.03)), null);
  // One sample in ten thousand too slow, a hundredth of a second in two minutes.
  assert.equal(clocked(20_000, {}, (at) => at * 1.0001), null);
});

test("nothing is told by packets that do not all hold as much, or by too few", () => {
  assert.equal(clocked(2000, { 900: 0.08 }, undefined, { codec: "pcm_s16le" }), null);
  assert.equal(clocked(2000, { 900: 0.08 }, undefined, { codec: "vorbis" }), null);
  assert.equal(clocked(2000, { 900: 0.08 }, undefined, { rate: 0 }), null);
  assert.equal(clocked(2, { 1: 0.08 }), null);
  // Opus that goes on in longer packets, as clips of two recorders joined as they are.
  const clock = new Clock({ codec: "opus", rate: 48_000 });
  for (let i = 0; i < 200; i++) clock.take(i * 0.02, 0.02);
  assert.equal(clock.long(), 0.02);
  for (let i = 0; i < 60; i++) clock.take(4 + i * 0.06, 0.06);
  assert.deepEqual([clock.long(), clock.fill()], [null, null]);
});

test("the clock is read from what framecrc writes, wherever a chunk of it ends", () => {
  const rows = Array.from({ length: 400 }, (_, i) => `0, ${i * 1024 + (i > 200 ? 3000 : 0)}, ${i * 1024 + (i > 200 ? 3000 : 0)}, ${i === 200 ? 4024 : 1024}, 512, 0x0badcafe`);
  const text = Buffer.from(["#software: Lavf60.16.100", "#tb 0: 1/48000", "#media_type 0: audio", "#codec_id 0: aac", "#sample_rate 0: 48000", "#channel_layout_name 0: stereo", ...rows].join("\n"));
  for (const size of [7, 4096, text.length]) {
    const clock = new Clock();
    for (let i = 0; i < text.length; i += size) clock.read(text.subarray(i, i + size));
    assert.equal(clock.fill(), 0.005);
    assert.equal(clock.layout, "stereo");
    assert.equal(clock.at.length, 400);
    assert.equal(clock.long(), LONG);
  }
});

test("of several tracks each is laid on its clock by its own", () => {
  const graph = asOne([{ index: 1, channels: 2, fill: 0.005 }, { index: 2, channels: 1 }], { seconds: 5 });
  assert.match(graph, /\[0:1\][^;]*aresample=48000:async=1:first_pts=0:min_hard_comp=0\.005,/);
  assert.match(graph, /\[0:2\][^;]*aresample=48000:async=1:first_pts=0,/);
});
