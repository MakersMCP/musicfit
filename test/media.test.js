"use strict";

// The kinds of file musicfit reads (lib/media.js): each is told by its own
// first bytes and opened with its format named, so that neither the name of
// a track, a voice or a video nor what is in it has ffmpeg open another
// file, and each is read whole behind an ID3v2 tag on every ffmpeg.

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const test = require("node:test");
const audio = require("../skills/musicfit/scripts/lib/audio");
const { forgetGiven } = require("../skills/musicfit/scripts/lib/given");
// Each read as a run of its own, which holds to a file as it first read it: the
// tests here write one name again and again.
const decode = (...given) => (forgetGiven(), audio.decode(...given));
const { tell, TABLE, READS } = require("../skills/musicfit/scripts/lib/media");
const { fixture, dir } = require("./helpers");

const CLI = path.resolve(__dirname, "../skills/musicfit/scripts/musicfit.js");
const FFMPEG = process.env.FFMPEG_PATH || "ffmpeg";
const posix = { skip: process.platform === "win32" ? "the stand-ins are shell scripts" : false };
const at = (name) => path.join(dir, name);
const cli = (args, options = {}) => spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", ...options });

function ffmpeg(args) {
  const run = spawnSync(FFMPEG, ["-hide_banner", "-nostdin", "-v", "error", "-y", ...args], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
}
const encoders = new Set([...spawnSync(FFMPEG, ["-hide_banner", "-encoders"], { encoding: "utf8" }).stdout.matchAll(/^ [A-Z.]{6} (\S+)/gm)].map((m) => m[1]));

// The packets of a file's picture, each its size and its checksum.
function packets(file, before = []) {
  const run = spawnSync(FFMPEG, ["-hide_banner", "-nostdin", "-v", "error", ...before, "-i", file, "-map", "0:V:0", "-c", "copy", "-f", "framecrc", "pipe:1"], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  return run.stdout.split("\n").filter((l) => /^\d/.test(l)).map((l) => l.split(",").slice(4, 6).join(",").trim());
}

// An ID3v2 tag with a comment of `text`, and with a footer when asked.
const seven = (n) => Buffer.from([(n >> 21) & 127, (n >> 14) & 127, (n >> 7) & 127, n & 127]);
function id3(text = "a tag", footer = false) {
  const said = Buffer.from(`\0c\0${text}`, "latin1");
  const body = Buffer.concat([Buffer.from("TXXX", "latin1"), seven(said.length), Buffer.alloc(2), said]);
  const head = Buffer.concat([Buffer.from([0x49, 0x44, 0x33, 4, 0, footer ? 0x10 : 0]), seven(body.length)]);
  return Buffer.concat([head, body, ...(footer ? [Buffer.concat([Buffer.from([0x33, 0x44, 0x49]), head.subarray(3)])] : [])]);
}

const latin = (text) => Buffer.from(text, "latin1");
const u32 = (n) => Buffer.from([n >>> 24, n >>> 16, n >>> 8, n]);
const box = (kind, ...body) => Buffer.concat([u32(8 + Buffer.concat(body).length), latin(kind), ...body]);
const chunk = (kind, length) => Buffer.concat([u32(length), latin(kind), Buffer.alloc(length + 4)]);
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
// `n` frames of `length` bytes, each starting with `header`.
const frames = (header, length, n = 4) => Buffer.concat(Array(n).fill(Buffer.concat([Buffer.from(header), Buffer.alloc(length - header.length, 0x11)])));
const ebml = (type) => Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x80 | (7 + type.length), 0x42, 0x86, 0x81, 1, 0x42, 0x82, 0x80 | type.length]), latin(type)]);
const packetsOf = (size, first = 0) => Buffer.concat([Buffer.alloc(first), ...Array(6).fill(Buffer.concat([Buffer.from([0x47, 1, 0, 0x10]), Buffer.alloc(size - 4, 0xff)]))]);
// Bytes of no kind, as a part of a packet or a recorder's own head can be.
const junk = (length) => Buffer.alloc(length, 0x55);
// A pack of an MPEG-PS, as MPEG-2 and as MPEG-1 have it, and a packet.
const pack2 = Buffer.from([0, 0, 1, 0xba, 0x44, 0, 4, 0, 4, 1, 0, 0, 3, 0xf8 | 2, 0xff, 0xff]);
const pack1 = Buffer.from([0, 0, 1, 0xba, 0x21, 0, 1, 0, 1, 0x80, 0, 1]);
const packet = (id, length = 200) => Buffer.concat([Buffer.from([0, 0, 1, id, length >> 8, length & 255]), Buffer.alloc(length, 0x33)]);
// Null packets of an MPEG-TS, which say that they hold nothing.
const nulls = (n) => Buffer.concat(Array(n).fill(Buffer.concat([Buffer.from([0x47, 0x1f, 0xff, 0]), Buffer.alloc(184)])));
// A MOV whose one track is an MPEG-PS, as QuickTime wrapped an MPEG-1 film.
const packed = (ps) => Buffer.concat([box("moov", box("trak", box("mdia", box("hdlr", Buffer.alloc(4), latin("mhlrMPEG"), Buffer.alloc(12))))), box("mdat", ps)]);
// The sectors of a Video CD, 2352 bytes each, which hold `ps`, 2324 bytes a
// sector, between their own, after `empty` ones.
const sectors = (ps, empty = 0) =>
  Buffer.concat(
    Array.from({ length: empty + Math.ceil(ps.length / 2324) }, (_, n) => {
      const sector = Buffer.alloc(2352);
      Buffer.from([0, ...Array(10).fill(0xff), 0, 0, 2, n % 75, 2, 1, 1, 0x62, 0x0f, 1, 1, 0x62, 0x0f]).copy(sector);
      if (n >= empty) ps.copy(sector, 24, (n - empty) * 2324, (n - empty + 1) * 2324);
      return sector;
    }),
  );

// First bytes of each format of the table, one or more of each.
const HEADS = {
  wav: [latin("RIFF\0\0\0\0WAVEfmt "), latin("RF64\0\0\0\0WAVEds64"), latin("BW64\0\0\0\0WAVEds64")],
  w64: [Buffer.concat([latin("riff\x2e\x91\xcf\x11\xa5\xd6\x28\xdb\x04\xc1\0\0"), Buffer.alloc(8), latin("wave\xf3\xac\xd3\x11\x8c\xd1\0\xc0\x4f\x8e\xdb\x8a")])],
  aiff: [latin("FORM\0\0\0\0AIFFCOMM"), latin("FORM\0\0\0\0AIFCFVER")],
  caf: [latin("caff\0\x01\0\0desc")],
  au: [latin(".snd\0\0\0\x18\0\0\0\0")],
  flac: [latin("fLaC\0\0\0\x22")],
  ogg: [latin("OggS\0\x02")],
  wv: [latin("wvpk\0\0\0\0")],
  ape: [latin("MAC \x96\x0f")],
  tta: [latin("TTA1\x01\0")],
  tak: [latin("tBaK\x01")],
  mpc: [latin("MP+\x07"), latin("MP+\x17")],
  mpc8: [latin("MPCKSH")],
  dsf: [latin("DSD \x1c\0\0\0\0\0\0\0")],
  iff: [latin("FRM8\0\0\0\0\0\0\0\x20DSD FVER")],
  // One with no zero byte in it, whose sound holds the letters a list is told by.
  amr: [latin("#!AMR\n<"), latin("#!AMR-WB\n\x04"), latin(`#!AMR\n${"<".repeat(300)}<MPD\nc=IN IP4 ${"<".repeat(3000)}`)],
  // With its type, and with a header that gives none and an empty one.
  matroska: [ebml("matroska"), ebml("webm"), Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x84, 0x42, 0x86, 0x81, 1, 0x18, 0x53, 0x80, 0x67]), Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x80, 0x18, 0x53, 0x80, 0x67])],
  asf: [Buffer.from([0x30, 0x26, 0xb2, 0x75, 0x8e, 0x66, 0xcf, 0x11, 0xa6, 0xd9, 0, 0xaa, 0, 0x62, 0xce, 0x6c])],
  avi: [latin("RIFF\0\0\0\0AVI LIST")],
  flv: [latin("FLV\x01\x05\0\0\0\x09\0\0\0\0")],
  mxf: [Buffer.from([6, 0x0e, 0x2b, 0x34, 2, 5, 1, 1, 0x0d, 1, 2, 1, 1, 2, 4, 0, 0x83, 0, 0, 0x78, 0, 1, 0, 3])],
  dv: [Buffer.from([0x1f, 7, 0, 0x3f, 0, 0]), Buffer.from([0x1f, 7, 0, 0xbf, 0, 0])],
  ivf: [latin("DKIF\0\0\x20\0VP80")],
  apng: [Buffer.concat([Buffer.from(PNG), chunk("IHDR", 13), chunk("acTL", 8), chunk("IDAT", 4)])],
  gif: [latin("GIF87a\x01\0"), latin("GIF89a\x01\0")],
  png_pipe: [Buffer.concat([Buffer.from(PNG), chunk("IHDR", 13), chunk("IDAT", 4), chunk("acTL", 8)])],
  jpeg_pipe: [Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16])],
  webp_pipe: [latin("RIFF\0\0\0\0WEBPVP8 ")],
  bmp_pipe: [latin("BM\x36\x10\0\0\0\0\0\0\x36\0\0\0\x28\0\0\0\x10\0\0\0")],
  tiff_pipe: [latin("II*\0\x08\0\0\0"), latin("MM\0*\0\0\0\x08")],
  mov: [Buffer.concat([box("ftyp", latin("isom\0\0\0\0")), box("moov", Buffer.alloc(8))]), box("wide"), Buffer.concat([box("abcd", Buffer.alloc(4)), box("moov")])],
  mpegts: [packetsOf(188), packetsOf(192, 4), packetsOf(204), nulls(6)],
  mpeg: [Buffer.from([0, 0, 1, 0xba, 0x44]), latin("RIFF\0\0\0\0CDXAfmt "), packed(pack2)],
  truehd: [Buffer.from([0x40, 0, 0, 0, 0xf8, 0x72, 0x6f, 0xba])],
  mlp: [Buffer.from([0x40, 0, 0, 0, 0xf8, 0x72, 0x6f, 0xbb])],
  dts: [[0x7f, 0xfe, 0x80, 1], [0xfe, 0x7f, 1, 0x80], [0x1f, 0xff, 0xe8, 0], [0xff, 0x1f, 0, 0xe8]].map((sync) => Buffer.from([...sync, 0, 0])),
  ac3: [frames([0x0b, 0x77, 0, 0, 0x14, 0x40], 768), Buffer.concat([Buffer.alloc(300), frames([0x0b, 0x77, 0, 0, 0x14, 0x40], 768)]), Buffer.concat([junk(100), frames([0x0b, 0x77, 0, 0, 0x14, 0x40], 768, 40)])],
  eac3: [frames([0x0b, 0x77, 0, 0xff, 0x34, 0x80], 512), Buffer.concat([Buffer.alloc(300), frames([0x0b, 0x77, 0, 0xff, 0x34, 0x80], 512)]), Buffer.concat([junk(100), frames([0x0b, 0x77, 0, 0xff, 0x34, 0x80], 512, 40)])],
  mp3: [frames([0xff, 0xfb, 0x90, 0], 417), Buffer.concat([Buffer.alloc(300), frames([0xff, 0xfb, 0x90, 0], 417)]), Buffer.concat([junk(100), frames([0xff, 0xfb, 0x90, 0], 417, 40)]), Buffer.concat([junk(100), frames([0xff, 0xfb, 0x90, 0], 417, 4), junk(50), frames([0xff, 0xfb, 0x90, 0], 417, 40)])],
  aac: [frames([0xff, 0xf1, 0x50, 0x80, 0x0c, 0x9f, 0xfc], 100)],
};

test("each format of the table is told by the file's own first bytes, also behind one ID3v2 tag or more, whatever the file is called, and a kind of file outside the table is told as none", () => {
  assert.deepEqual(Object.keys(HEADS).sort(), [...new Set(TABLE.map((row) => row.format))].sort());
  const tags = [id3(), id3("with a footer", true), id3("x".repeat(3000))];
  const file = at("told.mp3");
  for (const [format, heads] of Object.entries(HEADS)) {
    for (const [i, head] of heads.entries()) {
      // MP3 and AC-3 frames after zero bytes or others are read from their
      // first, a few of them before more such bytes too.
      const lead = ["mp3", "ac3", "eac3"].includes(format) ? [0, 300, 100, 100][i] : 0;
      fs.writeFileSync(file, head);
      assert.deepEqual(tell("it", file), { format, skip: lead }, `${format} ${i}`);
      for (const behind of [tags.slice(0, 1), tags.slice(0, 2), tags]) {
        const length = Buffer.concat(behind).length;
        fs.writeFileSync(file, Buffer.concat([...behind, head]));
        if (format === "dsf") {
          assert.throws(() => tell("it", file), { message: "Cannot read it: it starts with an ID3v2 tag, and ffmpeg reads no DSF behind one: give a copy of it without the tag" });
          continue;
        }
        assert.deepEqual(tell("it", file), { format, skip: format === "mov" ? 0 : length + lead }, `${format} ${i} behind ${behind.length}`);
      }
    }
  }
  const none = `Cannot read it: it is not a kind of file musicfit reads, or it is cut short or damaged. It reads ${READS}: turn any other into one of them first`;
  // Text, bytes with no mark, a document type no Matroska file has, a
  // Matroska's header cut before its type, a RIFF of another kind, a JPEG
  // XL in its box, a raw H.264 stream, a tag with nothing after it, and
  // three MP3 frames after other bytes.
  const others = [latin("some notes\n"), Buffer.alloc(5000), Buffer.alloc(5000, 0xff), ebml("other"), ebml("matroska").subarray(0, 9), latin("RIFF\0\0\0\0ACONanih"), Buffer.concat([box("JXL ", Buffer.from([0x0d, 0x0a, 0x87, 0x0a])), box("ftyp", latin("jxl \0\0\0\0jxl "))]), Buffer.from([0, 0, 0, 1, 0x67, 0x42]), id3(), Buffer.concat([Buffer.alloc(100, 0x55), frames([0xff, 0xfb, 0x90, 0], 417, 3), Buffer.alloc(100, 0x55)])];
  for (const [i, body] of others.entries()) {
    fs.writeFileSync(file, body);
    assert.throws(() => tell("it", file), { message: none }, `other ${i}`);
  }
});

test("a stream whose own start lies after other bytes, as far in as ffmpeg looks for it, is told as one, as a recording begun in its middle is, behind an ID3v2 tag too, and so is a DV that starts inside a frame, and a list of files whose lines stand as far apart as the packets of an MPEG-TS as a list", () => {
  const file = at("later.mp3");
  const told = (...parts) => {
    fs.writeFileSync(file, Buffer.concat(parts));
    return tell("it", file);
  };
  const packets = packetsOf(188);
  const mxf = HEADS.mxf[0];
  const later = {
    // One sync byte lost among the first, a recorder's head, and a cut.
    mpegts: [Buffer.concat([packets.subarray(0, 188), Buffer.from([0]), packets.subarray(189), packets]), Buffer.concat([junk(3760), packets]), Buffer.concat([junk(1_000_000), packetsOf(192)])],
    // Zeros, the rest of a packet, streams of packets with no pack, and the
    // sectors of a Video CD, each a pack and a packet, cut in one of them.
    mpeg: [Buffer.concat([Buffer.alloc(40), pack2, packet(0xbb, 18), packet(0xe0)]), Buffer.concat([junk(700), pack2, packet(0xe0), packet(0xc0)]), Buffer.concat([junk(1_000_000), pack1, packet(0xe0), packet(0xc0)]), Buffer.concat([packet(0xe0), packet(0xc0), packet(0xe0)]), sectors(Buffer.concat(Array(4).fill(Buffer.concat([pack1, packet(0xe0, 2306)])))).subarray(1000)],
    mxf: [Buffer.concat([junk(1), mxf]), Buffer.concat([junk(65536), mxf])],
    // The header of each of a frame's sequences, the first at 9,000 bytes.
    dv: [Buffer.concat([junk(9000), ...[0, 1, 2, 3, 4].map((n) => Buffer.concat([Buffer.from([0x1f, (n << 4) | 7, 0, 0x3f]), junk(11996)]))])],
  };
  for (const [format, heads] of Object.entries(later)) {
    for (const [i, head] of heads.entries()) {
      assert.deepEqual(told(head), { format, skip: 0 }, `${format} ${i}`);
      const tag = id3();
      assert.deepEqual(told(tag, head), { format, skip: tag.length }, `${format} ${i} behind a tag`);
    }
  }
  // Not one farther in, nor bytes that only read like a packet's first.
  for (const head of [Buffer.concat([junk(1 << 20), packets]), Buffer.concat([junk(1 << 20), pack2, packet(0xe0), packet(0xc0)]), Buffer.concat([junk(65537), mxf]), Buffer.alloc(5000, 0x47), Buffer.concat([packet(0xe0), junk(500)])]) {
    assert.throws(() => told(head), { message: /^Cannot read it: it is not a kind of file musicfit reads/ });
  }
  // Nor fifteen that look like packets in the middle of other bytes, nor a
  // long page that holds a letter G at the distance of a packet, however often.
  for (const size of [188, 192, 204]) {
    const some = junk(300_000);
    for (let n = 0; n < 15; n++) some.write("\x47\x01\x00\x10", 9000 + n * size, "latin1");
    assert.throws(() => told(some), { message: /^Cannot read it: it is not a kind of file musicfit reads/ }, `fifteen ${size} apart`);
    const page = Buffer.from(`<!DOCTYPE html>\n${"a page of text, ".repeat(20_000)}`);
    for (let n = 0; n < 60; n++) page.write("Gxx1", 9000 + n * size, "latin1");
    assert.throws(() => told(page), { message: /^Cannot read it: it is not a kind of file musicfit reads/ }, `a page with letters ${size} apart`);
  }
  const line = (n) => `#EXTINF:6.0,\nhttps://example.com/G/${String(n).padStart(4, "0")}.ts?token=`;
  for (const size of [188, 192, 204]) {
    const list = `#EXTM3U\n${Array.from({ length: 20 }, (_, n) => `${line(n).padEnd(size - 1, "Gx")}\n`).join("")}`;
    assert.throws(() => told(Buffer.from(list)), { message: /^Cannot read it: it is an HLS playlist, a list of other files/ }, `lines of ${size}`);
  }
});

test("each part of a kind's mark counts: a file with all but one of them is not told as that kind", () => {
  const file = at("almost.mp3");
  const told = (...parts) => {
    fs.writeFileSync(file, Buffer.concat(parts));
    return tell("it", file).format;
  };
  const none = (name, ...parts) => assert.throws(() => told(...parts), { message: /^Cannot read it: it is not a kind of file musicfit reads/ }, name);
  // Packets that hold nothing, and are no null packets by their number.
  const other = Buffer.from(nulls(6));
  for (let n = 0; n < 6; n++) other[n * 188 + 2] = 0xfe;
  none("empty packets of a program", other);
  // The five sequences of a DV: four of them, and five with one byte of the
  // third one's header changed.
  const sequences = (n) => Buffer.concat([junk(9000), ...Array.from({ length: n }, () => Buffer.concat([Buffer.from([0x1f, 7, 0, 0x3f]), junk(11996)]))]);
  assert.equal(told(sequences(5)), "dv");
  none("four sequences", sequences(4));
  for (const [byte, value] of [[0, 0x1e], [1, 0x06], [2, 1], [3, 0x3e]]) {
    const changed = sequences(5);
    changed[9000 + 2 * 12000 + byte] = value;
    none(`byte ${byte} of a sequence`, changed);
  }
  // The sectors of a Video CD: two of them, and more with a pack and no packet.
  const sector = Buffer.concat([pack2, packet(0xe0, 2324 - pack2.length - 6)]);
  assert.equal(told(junk(100), sectors(Buffer.concat([sector, sector, sector]))), "mpeg");
  none("two sectors", junk(100), sectors(Buffer.concat([sector, sector])));
  none("packs alone", junk(100), sectors(Buffer.concat(Array(5).fill(Buffer.concat([pack2, junk(2324 - pack2.length)])))));
  // The handler of an MPEG-PS in a MOV: its words elsewhere in one, and in a
  // file with no box.
  assert.equal(told(packed(pack2)), "mpeg");
  assert.equal(told(box("free", latin("mhlrMPEG")), box("moov", Buffer.alloc(8)), box("mdat", pack2)), "mov");
  none("a text with a handler's words", latin("some notes on hdlr\0\0\0\0mhlrMPEG and the like\n"));
  // An MP3 behind a tag whose size is a plain number, one with a byte past
  // 127, so that ffmpeg takes it for no tag, with the key of an MXF in its
  // cover, as far in as one is looked for.
  const mp3 = frames([0xff, 0xfb, 0x90, 0], 417);
  const body = Buffer.concat([latin("APIC"), junk(1000), HEADS.mxf[0], junk(0x249f4 - 1004 - HEADS.mxf[0].length)]);
  assert.equal(told(latin("ID3\x04\0\0"), u32(body.length), body, mp3), "mp3");
});

test("the README names every kind of file the table reads, as a refusal names them, and SKILL.md says what the refusals of the others mean", () => {
  const read = (...file) => fs.readFileSync(path.join(__dirname, "..", ...file), "utf8");
  assert.ok(read("README.md").includes(`The track, the voice and the video are read as what they hold: ${READS}, told by its own first bytes, never by its name.`), READS);
  const skill = read("skills", "musicfit", "SKILL.md");
  for (const words of ["it is not a kind of file musicfit reads, or it is cut short or damaged", "it is an HLS playlist"]) assert.ok(skill.includes(`"${words}"`), words);
});

// A DSDIFF of a quarter of a second of a 440 Hz tone, one bit a sample at
// 2,822,400 Hz, as no ffmpeg writes one.
function dsdiff() {
  const chunk = (id, ...parts) => {
    const body = Buffer.concat(parts);
    const head = Buffer.alloc(12);
    head.write(id, "latin1");
    head.writeBigUInt64BE(BigInt(body.length), 4);
    return Buffer.concat([head, body, Buffer.alloc(body.length & 1)]);
  };
  const rate = 2822400;
  const bits = Buffer.alloc(rate / 32);
  for (let i = 0, sum = 0; i < bits.length * 8; i++) {
    sum += 0.5 * Math.sin((2 * Math.PI * 440 * i) / rate);
    const up = sum >= 0;
    sum -= up ? 1 : -1;
    if (up) bits[i >> 3] |= 0x80 >> (i & 7);
  }
  const hz = Buffer.alloc(4);
  hz.writeUInt32BE(rate);
  const kinds = [chunk("FS  ", hz), chunk("CHNL", Buffer.from([0, 1]), latin("C000")), chunk("CMPR", latin("DSD \x0enot compressed\0"))];
  return chunk("FRM8", latin("DSD "), chunk("FVER", Buffer.from([1, 5, 0, 0])), chunk("PROP", latin("SND "), ...kinds), chunk("DSD ", bits));
}

test("a DSDIFF is read whole, behind an ID3v2 tag too", async () => {
  const file = at("tone.dff");
  fs.writeFileSync(file, dsdiff());
  assert.deepEqual(tell("it", file), { format: "iff", skip: 0 });
  const plain = await decode(file);
  assert.ok(Math.abs(plain.length / 2 - 12000) < 50 && plain.some((x) => x > 0.3), `${plain.length / 2} samples`);
  fs.writeFileSync(file, Buffer.concat([id3(), dsdiff()]));
  assert.deepEqual(Buffer.from((await decode(file)).buffer), Buffer.from(plain.buffer));
});

test("a folder, an empty file, a named pipe and a device are refused as what they are, before any work and without waiting, as the track, the voice and the video", posix, () => {
  const house = fixture("house").file;
  const folder = at("a folder.wav");
  const empty = at("empty.wav");
  const pipe = at("pipe.wav");
  fs.mkdirSync(folder);
  fs.writeFileSync(empty, "");
  assert.equal(spawnSync("mkfifo", [pipe]).status, 0);
  const save = "and musicfit reads files: save what it gives to one";
  for (const [file, why] of [[folder, "it is a folder"], [empty, "it is empty"], [pipe, `it is a named pipe, ${save}`], ["/dev/null", `it is a device, ${save}`]]) {
    for (const args of [[file], [house, "--voice", file], [house, "--video", file]]) {
      const run = cli([...args, "--length", "10", "--out", at("refused-fit")], { timeout: 20000 });
      assert.equal(run.status, 1, `${run.signal} ${run.stderr}`);
      assert.equal(run.stderr, `musicfit: Cannot read ${file}: ${why}\n`);
      assert.ok(!fs.existsSync(at("refused-fit")));
    }
  }
});

test("a file of each kind whose encoder this ffmpeg has is read whole behind one ID3v2 tag and behind two, one of them longer than ffmpeg 9 looks past, sample for sample as without", async () => {
  const tone = ["-f", "lavfi", "-i", "sine=f=440:r=48000:d=1"];
  const picture = ["-f", "lavfi", "-i", "testsrc2=s=160x96:r=25:d=1"];
  const strict = ["-strict", "-2"];
  const kinds = [
    ["a.wav", "pcm_s16le"], ["a.w64", "pcm_s16le"], ["a.aiff", "pcm_s16be"], ["a.caf", "pcm_s16be"], ["a.au", "pcm_s16be"], ["a.flac", "flac"], ["a.ogg", "flac"], ["a.wv", "wavpack"], ["a.tta", "tta"],
    ["a.mp3", "libmp3lame"], ["a.mp2", "mp2"], ["a.aac", "aac"], ["a.ac3", "ac3"], ["a.eac3", "eac3"], ["a.dts", "dca", strict], ["a.thd", "truehd", [...strict, "-f", "truehd"]], ["a.mlp", "mlp", [...strict, "-f", "mlp"]],
    ["a.mka", "aac"], ["a.wma", "wmav2"], ["v.avi", "mp2", ["-c:v", "mpeg4"]], ["v.flv", "aac", ["-c:v", "flv1"]], ["v.ts", "aac", ["-c:v", "mpeg4"]], ["v.mpg", "mp2", ["-c:v", "mpeg1video"]],
  ];
  const read = [];
  for (const [name, codec, more = []] of kinds) {
    if (!encoders.has(codec) || (more[0] === "-c:v" && !encoders.has(more[1] === "flv1" ? "flv" : more[1]))) continue;
    const file = at(name);
    ffmpeg([...(more[0] === "-c:v" ? picture : []), ...tone, "-c:a", codec, "-ac", "2", ...more.map((word) => (word === "flv1" ? "flv" : word)), file]);
    const plain = await decode(file);
    assert.ok(plain.length > 2 * 48000 * 0.9 && plain.some((x) => Math.abs(x) > 0.05), `${name}: ${plain.length}`);
    for (const [i, tags] of [[id3()], [id3("one", true), id3("a cover ".repeat(10_000))]].entries()) {
      const tagged = at(`${i} ${name}`);
      fs.writeFileSync(tagged, Buffer.concat([...tags, fs.readFileSync(file)]));
      const behind = await decode(tagged);
      assert.ok(Buffer.from(behind.buffer, behind.byteOffset, behind.byteLength).equals(Buffer.from(plain.buffer, plain.byteOffset, plain.byteLength)), `${name} behind ${tags.length}: ${behind.length / 2} samples, ${plain.length / 2} without`);
    }
    read.push(tell(name, file).format);
  }
  for (const format of ["wav", "aiff", "flac", "matroska", "aac"]) assert.ok(read.includes(format), read.join(" "));
});

// An ID3v2 tag gives its size in bytes of seven bits. Some writers give it as
// a plain number: what ffmpeg then takes for the tag ends in it, or is no tag
// at all, and what it reads next is the rest of the tag, its cover mostly.
test("an MP3 or an AAC behind an ID3v2 tag whose size is written as a plain number is read whole from the tag's end on, sample for sample as without the tag, as one after zero bytes is from its first frame on, and nothing else is told behind such a tag", async () => {
  const mp3 = frames([0xff, 0xfb, 0x90, 0], 417);
  const aac = frames([0xff, 0xf1, 0x50, 0x80, 0x10, 0x1f, 0xfc], 128);
  const tag = (length, size = u32(length)) => Buffer.concat([latin("ID3\x04\0\0"), size, latin("APIC"), junk(length - 4)]);
  const file = at("plain tag");
  const told = (...parts) => {
    fs.writeFileSync(file, Buffer.concat(parts));
    try {
      return tell("it", file);
    } catch (err) {
      assert.match(err.message, /^Cannot read it: it is not a kind of file musicfit reads/);
      return null;
    }
  };
  // The size of the first has a byte past 127, which no size of seven bits
  // has, and that of the second none, so it reads as one of 42,224 too. Both
  // covers hold more than the 64 KiB in which such frames are looked for.
  const [odd, even] = [0x249f4, 0x24970];
  for (const length of [odd, even, 200, 300, 1000]) {
    assert.deepEqual(told(tag(length), mp3), { format: "mp3", skip: 10 + length }, String(length));
    assert.deepEqual(told(tag(length), aac), { format: "aac", skip: 10 + length }, String(length));
  }
  // The size of a tag written as the format has it, 384 in bytes of seven
  // bits, reads as 768 as a plain number, where a later frame of the sound
  // starts: the sound is read from its first one, right behind the tag or
  // after some other bytes.
  const sound = frames([0xff, 0xfb, 0x14, 0], 96, 60);
  for (const between of [0, 96]) assert.deepEqual(told(tag(384, Buffer.from([0, 0, 3, 0])), junk(between), sound), { format: "mp3", skip: 10 + 384 + between }, `${between} bytes between`);
  // Sound that starts anywhere but at the tag's end, a tag as long as the file
  // or longer, and another kind behind such a tag are none.
  for (const length of [odd, even]) {
    assert.equal(told(tag(length), junk(20), mp3), null);
    assert.equal(told(tag(length)), null);
    assert.equal(told(tag(length, u32(length + 9000)), mp3), null);
    assert.equal(told(tag(length), ebml("matroska"), junk(400)), null);
  }
  for (const [name, codec, more] of [["plain.mp3", "libmp3lame", ["-id3v2_version", "0", "-write_id3v1", "0"]], ["plain.aac", "aac", []]]) {
    if (!encoders.has(codec)) continue;
    const bare = at(name);
    ffmpeg(["-f", "lavfi", "-i", "sine=f=440:r=48000:d=2", "-c:a", codec, "-ac", "2", ...more, bare]);
    const plain = await decode(bare);
    assert.ok(plain.some((x) => Math.abs(x) > 0.05), name);
    // Behind a small cover the frames lie near enough for the look further
    // in to find them too, and LAME's first one, which says how much of the
    // sound is its own delay, is of another kind than the next ones. 200 and
    // 1000 have a byte past 127, as odd has; 300 and 3900 have none: read as
    // the format has it, such a tag ends in the cover, or in the zero bytes
    // taggers fill it up with. The first frame can come after zero bytes no
    // tag counts too. ffmpeg looks for what it says only right where it starts.
    // And some taggers counted the tag's own ten bytes in that number, and an
    // empty tag of another's can follow: ffmpeg reads both, and either was
    // refused as no kind of file musicfit reads. Behind zero bytes and a tag,
    // as ffmpeg writes one itself, LAME's first frame was passed too.
    const lengths = [odd, even, 200, 300, 1000, 3900];
    const filled = (length) => Buffer.concat([tag(length).subarray(0, 74), Buffer.alloc(length - 64)]);
    const zeros = Buffer.alloc(500);
    for (const before of [...lengths.map((length) => tag(length)), ...lengths.map(filled), Buffer.concat([tag(300), zeros]), Buffer.concat([id3("x".repeat(300)), zeros]), zeros, tag(120_000, u32(120_010)), Buffer.concat([tag(120_000), latin("ID3\x03\0\0\0\0\0\0")]), Buffer.concat([zeros, id3("x")])]) {
      const said = `${name} after ${before.length} bytes that end in ${before.subarray(-4).toString("hex")}`;
      fs.writeFileSync(file, Buffer.concat([before, fs.readFileSync(bare)]));
      assert.deepEqual(tell("it", file), { format: name.slice(6), skip: before.length }, said);
      const behind = await decode(file);
      assert.ok(Buffer.from(behind.buffer, behind.byteOffset, behind.byteLength).equals(Buffer.from(plain.buffer, plain.byteOffset, plain.byteLength)), `${said}: ${behind.length / 2} samples, ${plain.length / 2} without`);
    }
  }
});

test("a recording begun in its middle reads as what it holds from there on: an MPEG-TS behind a recorder's head sample for sample as without, and an MPEG-PS and an AC-3 cut at a byte from their next packet or frame on", async () => {
  const tone = ["-f", "lavfi", "-i", "sine=f=440:r=48000:d=4"];
  const picture = ["-f", "lavfi", "-i", "testsrc2=s=160x96:r=25:d=4"];
  const made = (name, args) => {
    ffmpeg([...args, at(name)]);
    return fs.readFileSync(at(name));
  };
  const put = (name, ...parts) => {
    fs.writeFileSync(at(name), Buffer.concat(parts));
    return decode(at(name));
  };
  const bytes = (x) => Buffer.from(x.buffer, x.byteOffset, x.byteLength);
  const ts = made("later.ts", [...picture, ...tone, "-c:v", "mpeg2video", "-c:a", "mp2"]);
  assert.ok(bytes(await put("later junk.ts", junk(3760), ts)).equals(bytes(await decode(at("later.ts")))));
  const ps = made("later.mpg", [...picture, ...tone, "-c:v", "mpeg1video", "-c:a", "mp2", "-f", "mpeg"]);
  const ac3 = made("later.ac3", [...tone, "-c:a", "ac3", "-b:a", "192k"]);
  for (const [name, all] of [["later cut.mpg", ps], ["later cut.ac3", ac3]]) {
    const heard = await put(name, all.subarray(Math.floor(all.length / 4) + 5));
    assert.ok(heard.length > 2 * 48000 * 2 && heard.length < 2 * 48000 * 3.9 && heard.some((x) => Math.abs(x) > 0.05), `${name}: ${heard.length / 96000} s`);
  }
});

test("a Video CD's file, whose sectors stand between the packets, gives the sound on it, whole or cut in its middle, and so do a MOV that holds an MPEG-PS as its one track, an MPEG-TS that starts with null packets and a DV cut inside a frame", async () => {
  const [tone, picture] = [["-f", "lavfi", "-i", "sine=f=440:d=4:r=44100"], (size) => ["-f", "lavfi", "-i", `testsrc2=s=${size}:r=25:d=4`]];
  const bytes = (x) => Buffer.from(x.buffer, x.byteOffset, x.byteLength);
  const put = (name, body) => {
    fs.writeFileSync(at(name), body);
    return decode(at(name));
  };
  ffmpeg([...picture("352x288"), ...tone, "-target", "pal-vcd", at("disc.mpg")]);
  const ps = fs.readFileSync(at("disc.mpg"));
  const bare = await decode(at("disc.mpg"));
  assert.ok(Math.abs(bare.length / 96000 - 4) < 0.1 && bare.some((x) => Math.abs(x) > 0.05), `${bare.length / 96000} s`);
  const riff = latin("RIFF\0\0\0\0CDXAfmt \x10\0\0\0\0\0\0\0\x11\x11XA\0\0\0\0\0\0data\0\0\0\0");
  // The 30 empty sectors a disc's track starts with come to 70 KB.
  assert.ok(bytes(await put("AVSEQ01.DAT", Buffer.concat([riff, sectors(ps, 30)]))).equals(bytes(bare)));
  assert.ok(bytes(await put("wrapped.mov", packed(ps))).equals(bytes(bare)));
  ffmpeg([...picture("160x96"), ...tone, "-c:v", "mpeg2video", "-c:a", "mp2", at("nulls.ts")]);
  assert.ok(bytes(await put("after nulls.ts", Buffer.concat([nulls(8), fs.readFileSync(at("nulls.ts"))]))).equals(bytes(await decode(at("nulls.ts")))));
  ffmpeg([...picture("720x576"), ...tone, "-ar", "48000", "-ac", "2", "-c:v", "dvvideo", "-pix_fmt", "yuv420p", "-c:a", "pcm_s16le", at("tape.dv")]);
  // In the 27th of its 100 frames, a third of the way in.
  const [disc, tape] = [sectors(ps), fs.readFileSync(at("tape.dv"))];
  for (const [name, body] of [["cut.dat", disc.subarray(Math.floor(disc.length / 4) + 5)], ["cut.dv", tape.subarray(Math.floor(tape.length * 0.2633))]]) {
    const heard = await put(name, body);
    assert.ok(heard.length > 96000 * 2.5 && heard.length < 96000 * 3.2 && heard.some((x) => Math.abs(x) > 0.05), `${name}: ${heard.length / 96000} s`);
  }
});

// A small film with a sound of its own, and still pictures named as the
// numbers of a series.
function film() {
  const file = at("film.mp4");
  if (!fs.existsSync(file)) ffmpeg(["-f", "lavfi", "-i", "testsrc2=s=160x96:r=25:d=12", "-c:v", "mpeg4", "-q:v", "6", file]);
  return file;
}
function pictures(folder, names) {
  fs.mkdirSync(folder, { recursive: true });
  for (const name of names) ffmpeg(["-f", "lavfi", "-i", "color=red:s=160x96", "-frames:v", "1", "-f", "image2", "-update", "1", path.join(folder, name)]);
}

test("a track, a voice and a video whose names read as a numbered series of pictures, or as one plane of three, are read as the files they are, and nothing beside them is", () => {
  const { file: house } = fixture("house");
  const folder = at("pattern-names");
  pictures(folder, ["t0.png", "t1.png", "vo0.png", "vo1.png", "v0.png", "v1.png"]);
  for (const name of ["t.U", "t.V", "v.U", "v.V"]) fs.writeFileSync(path.join(folder, name), Buffer.alloc(720 * 576));
  const plain = cli([house, "--length", "12", "--hit", "8", "--voice", fixture("voice").file, "--video", film(), "--out", at("pattern-plain")]);
  assert.equal(plain.status, 0, plain.stderr);
  for (const [i, [track, voice, video]] of [["t%d.png", "vo%01d.png", "v%d.png"], ["t.Y", "voice.y", "v.Y"]].entries()) {
    fs.copyFileSync(house, path.join(folder, track));
    fs.copyFileSync(fixture("voice").file, path.join(folder, voice));
    fs.copyFileSync(film(), path.join(folder, video));
    const run = cli([track, "--length", "12", "--hit", "8", "--voice", voice, "--video", video, "--out", at(`pattern-${i}`)], { cwd: folder });
    assert.equal(run.status, 0, run.stderr);
    for (const name of ["fitted.wav", "mix.wav"]) assert.ok(fs.readFileSync(path.join(at(`pattern-${i}`), name)).equals(fs.readFileSync(path.join(at("pattern-plain"), name))), `${track}: ${name}`);
    assert.deepEqual(packets(path.join(at(`pattern-${i}`), "video.mp4")), packets(film()), video);
  }
});

test("a playlist, a manifest or any other list of files, whatever it is called and also behind an ID3v2 tag, is refused before any ffmpeg starts, as the track, the voice and the video, so the files it names are never opened", posix, async () => {
  const { file: house } = fixture("house");
  const secret = at("secret.ts");
  ffmpeg(["-i", house, "-t", "6", "-c:a", "aac", secret]);
  const mpd = `<?xml version="1.0"?>\n<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" profiles="urn:mpeg:dash:profile:isoff-on-demand:2011" type="static" mediaPresentationDuration="PT5S" minBufferTime="PT1S">\n<Period><AdaptationSet mimeType="audio/mp4"><Representation id="a" bandwidth="128000" codecs="mp4a.40.2" audioSamplingRate="48000"><BaseURL>${secret}</BaseURL></Representation></AdaptationSet></Period>\n</MPD>\n`;
  const lists = [
    ["an HLS playlist", `#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:8\n#EXT-X-MEDIA-SEQUENCE:0\n#EXTINF:5.99,\n${secret}\n#EXT-X-ENDLIST\n`],
    ["an ffconcat list", `ffconcat version 1.0\nfile '${secret}'\n`],
    ["a DASH manifest", mpd],
    // One whose mark comes after more text than the rest of the table asks for.
    ["a DASH manifest", mpd.replace("<MPD", `<!--${"far in ".repeat(140_000)}-->\n<MPD`)],
    ["an IMF composition", '<?xml version="1.0"?>\n<CompositionPlaylist xmlns="http://www.smpte-ra.org/schemas/2067-3/2016"></CompositionPlaylist>\n'],
    ["an SDP description", "v=0\no=- 0 0 IN IP4 127.0.0.1\ns=x\nc=IN IP4 127.0.0.1\nt=0 0\nm=audio 5004 RTP/AVP 96\n"],
  ];
  const why = (what) => `it is ${what}, ${what === "an SDP description" ? "which has ffmpeg wait for a stream from the network" : "a list of other files for ffmpeg to open"}, and musicfit reads sound and video files: give it the recording itself`;
  const list = at("list.mp3");
  const calls = at("list-calls.txt");
  const env = { ...process.env, FFMPEG_PATH: path.join(__dirname, "fixtures", "argslog", "ffmpeg"), MUSICFIT_TEST_STATE: calls };
  for (const [what, text] of lists) {
    for (const tags of [[], [id3()], [id3(), id3()]]) {
      fs.writeFileSync(list, Buffer.concat([...tags, Buffer.from(text)]));
      await assert.rejects(decode(list), { message: `Cannot read ${list}: ${why(what)}` });
    }
  }
  fs.writeFileSync(list, lists[0][1]);
  for (const args of [[list, "--length", "10"], [list, "--analyze"], [house, "--length", "10", "--voice", list], [house, "--length", "10", "--video", list]]) {
    const run = cli([...args, "--out", at("list-fit")], { env });
    assert.equal(run.status, 1, run.stderr);
    assert.equal(run.stderr, `musicfit: Cannot read ${list}: ${why("an HLS playlist")}\n`);
    assert.ok(!fs.existsSync(at("list-fit")));
  }
  assert.ok(!fs.existsSync(calls) || !/list\.mp3|secret/.test(fs.readFileSync(calls, "utf8")), "ffmpeg was given the list");
});

test("every call that opens a file from outside names its format, so a file put in its place while the run works is read as that format or not at all, and so does every call that reads one of the run's own", posix, () => {
  const { file: house } = fixture("house");
  const calls = at("format-calls.txt");
  const video = at("sound film.mkv");
  ffmpeg(["-i", film(), "-i", fixture("voice").file, "-map", "0:v", "-map", "1:a", "-t", "12", "-c:v", "copy", "-c:a", "aac", video]);
  const track = at("tagged house.wav");
  fs.writeFileSync(track, Buffer.concat([id3(), fs.readFileSync(house)]));
  const voice = at("voice.flac");
  ffmpeg(["-i", fixture("voice").file, voice]);
  const run = cli([track, "--length", "12", "--hit", "8", "--voice", voice, "--video", video, "--video-sound", "keep", "--out", at("format-fit")], { env: { ...process.env, FFMPEG_PATH: path.join(__dirname, "fixtures", "argslog", "ffmpeg"), MUSICFIT_TEST_STATE: calls } });
  assert.equal(run.status, 0, run.stderr);
  const opened = new Map([[track, "wav"], [voice, "flac"], [video, "matroska"]].map(([file, format]) => [file, { format, times: 0 }]));
  for (const line of fs.readFileSync(calls, "utf8").split("\n")) {
    for (const [, before, after] of line.matchAll(/(.*?) -i (?=(.*))/g)) {
      // The sound the run hands ffmpeg itself comes through a pipe, its rate
      // and channels after its format.
      const format = (after.startsWith("pipe:0") ? /-f (f32le) -ar \d+ -ac \d+$/ : /-f (\S+)$/).exec(before);
      assert.ok(format, `no format is named before -i ${after}`);
      for (const [file, seen] of opened) {
        if (!after.startsWith(file)) continue;
        assert.equal(format[1], seen.format, line);
        seen.times++;
      }
    }
  }
  for (const [file, { times }] of opened) assert.ok(times, `${file} was not read`);
});
