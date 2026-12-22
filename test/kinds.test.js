"use strict";

// kinds.js, which tells what a sound, a video or a picture is by its first
// bytes, against samples built here byte by byte, so nothing here needs ffmpeg
// or a file of a person's. The module and this test are the same, byte for
// byte, in every MakersMCP kit that has them, so the module is looked for in
// the kit it stands in.

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const LIB = [["skills", require("../package.json").name, "scripts", "lib"], ["src"]].map((at) => path.join(__dirname, "..", ...at, "kinds.js")).find((file) => fs.existsSync(file));
const { telling, tell, ROWS, LISTS, id3Length, HEAD, RUN, TEXT_MOST } = require(LIB);

// What is told of a file that holds `b`, or of one of `b.size` bytes that
// b.read(at, length) gives, with every ask looked at: none for no bytes, for
// bytes before the file's start or past its end, and no more than `most`.
function look(b, most = 60) {
  const { size = b.length, read = (at, length) => b.subarray(at, at + length) } = Buffer.isBuffer(b) ? {} : b;
  let asks = 0;
  return tell(size, (at, length) => {
    assert.ok(Number.isInteger(at) && Number.isInteger(length) && at >= 0 && length > 0 && at + length <= size, `asked for ${length} bytes at ${at} of ${size}`);
    assert.ok(++asks <= most, `asked more than ${most} times`);
    return read(at, length);
  });
}
const NONE = { none: true, seen: null, tag: 0, tags: 0 };
const formats = new Map(ROWS.map(({ id, format }) => [id, format]));
const kind = (row, more = {}) => ({ row, format: formats.get(row), skip: 0, at: 0, tag: 0, tags: 0, ...more });

const latin = (text) => Buffer.from(text, "latin1");
const u32 = (n) => Buffer.from([n >>> 24, n >>> 16, n >>> 8, n]);
const join = (...parts) => Buffer.concat(parts.map((part) => (typeof part === "string" ? latin(part) : Array.isArray(part) ? Buffer.from(part) : part)));
const times = (n, part) => join(...Array.from({ length: n }, (_, i) => (typeof part === "function" ? part(i) : part)));
const box = (is, ...body) => join(u32(8 + join(...body).length), is, ...body);
const chunk = (is, length) => join(u32(length), is, Buffer.alloc(length + 4));
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
// Bytes of no kind, as a part of a packet or a recorder's own head can be.
const junk = (length) => Buffer.alloc(length, 0x55);
// A frame of `length` bytes that starts with `header`, and `n` of them.
const frame = (header, length) => join(header, Buffer.alloc(length - header.length, 0x11));
const MP3 = [0xff, 0xfb, 0x90, 0];
const AAC = [0xff, 0xf1, 0x50, 0x80, 0x0c, 0x9f, 0xfc];
const AC3 = [0x0b, 0x77, 0, 0, 0x14, 0x40];
const EAC3 = [0x0b, 0x77, 0, 0xff, 0x34, 0x80];
const LENGTHS = new Map([[MP3, 417], [AAC, 100], [AC3, 768], [EAC3, 512]]);
const frames = (header, n = 4) => times(n, frame(header, LENGTHS.get(header)));
// An MP3 as LAME writes one: a first frame of its own words, at another bit
// rate, which says how long the encoder's delay is, and the sound after it.
const lame = (n = 40) => join(frame([0xff, 0xfb, 0x50, 0xc4], 208), times(n, frame([0xff, 0xfb, 0x90, 0xc4], 417)));
const ebml = (type) => join([0x1a, 0x45, 0xdf, 0xa3, 0x80 | (7 + type.length), 0x42, 0x86, 0x81, 1, 0x42, 0x82, 0x80 | type.length], type);
// `n` packets of an MPEG-TS, `size` bytes each, numbered from 0 on, with the
// rest of an earlier one's `first` bytes before them.
const packets = (n = 6, size = 188, first = 0) => join(Buffer.alloc(first), times(n, (i) => frame([0x47, 1, 0, 0x10 | (i & 15)], size)));
// The same with no number, as some recorders write them, and null ones.
const unnumbered = (n, size = 188) => times(n, frame([0x47, 1, 0, 0x10], size));
const nulls = (n) => times(n, frame([0x47, 0x1f, 0xff, 0], 188));
// A start code of an MPEG video, with a few bytes of what it starts.
const code = (id, length = 40) => join([0, 0, 1, id], Buffer.alloc(length, 0x66));
// A pack of an MPEG-PS, as MPEG-2 and as MPEG-1 have it, and a packet.
const pack2 = Buffer.from([0, 0, 1, 0xba, 0x44, 0, 4, 0, 4, 1, 0, 0, 3, 0xf8 | 2, 0xff, 0xff]);
const pack1 = Buffer.from([0, 0, 1, 0xba, 0x21, 0, 1, 0, 1, 0x80, 0, 1]);
const packet = (id, length = 200) => join([0, 0, 1, id, length >> 8, length & 255, 0x8f], Buffer.alloc(length - 1, 0x33));
// A MOV whose one track is an MPEG-PS, as QuickTime wrapped an MPEG-1 film.
const wrapped = (ps) => join(box("moov", box("trak", box("mdia", box("hdlr", Buffer.alloc(4), "mhlrMPEG", Buffer.alloc(12))))), box("mdat", ps));
// The sectors of a Video CD, 2352 bytes each, which hold `ps`, 2324 bytes a
// sector, between their own.
const sectors = (ps) =>
  times(Math.ceil(ps.length / 2324), (n) => {
    const sector = Buffer.alloc(2352);
    Buffer.from([0, ...Array(10).fill(0xff), 0, 0, 2, n % 75, 2, 1, 1, 0x62, 0x0f, 1, 1, 0x62, 0x0f]).copy(sector);
    ps.copy(sector, 24, n * 2324, (n + 1) * 2324);
    return sector;
  });
// A sector's worth of an MPEG-PS: a pack and a packet.
const sector = join(pack2, packet(0xe0, 2324 - pack2.length - 6));
// The sequences of a DV, 12,000 bytes each, `n` of them.
const sequences = (n) => times(n, (i) => join([0x1f, ((i % 10) << 4) | 7, 0, 0x3f], junk(11996)));
// The head of an MXF: the key of its first partition pack, open or closed, the
// length of that pack in four bytes, its version 1.3.
const MXF = join([6, 0x0e, 0x2b, 0x34, 2, 5, 1, 1, 0x0d, 1, 2, 1, 1, 2, 4, 0], [0x83, 0, 0, 0x78, 0, 1, 0, 3]);
const vp8x = (flags) => join("RIFF\0\0\0\0WEBPVP8X\x0a\0\0\0", [flags], Buffer.alloc(9));
const bmp = (own, reserved = 0) => join("BM\x36\x10\0\0", [reserved, 0, 0, 0], "\x36\0\0\0", [own, 0, 0, 0], "\x10\0\0\0");
// An ID3v2 tag that holds one title, with a footer if it is to have one.
const seven = (n) => Buffer.from([(n >> 21) & 127, (n >> 14) & 127, (n >> 7) & 127, n & 127]);
function id3(title = "a title", footer = false) {
  const text = join([3], title);
  const held = join("TIT2", seven(text.length), [0, 0], text);
  const head = (mark) => join(mark, [4, 0, footer ? 0x10 : 0], seven(held.length));
  return join(head("ID3"), held, ...(footer ? [head("3DI")] : []));
}
// One whose size an old tagger wrote as a plain number, with `length` bytes in
// it, filled with `fill`, and `own` more counted, as the tag's own ten.
const plainTag = (length, { fill = 0x55, own = 0 } = {}) => join("ID3\x03\0\0", u32(length + own), Buffer.alloc(length, fill));

// First bytes of each kind, one file or more of each, by the ids of the rows.
// The sound of the AMR and the picture of the Y4M hold no zero byte, and the
// letters a manifest and a description of a stream are told by.
const HEADS = {
  wav: [latin("RIFF\0\0\0\0WAVEfmt "), latin("RF64\0\0\0\0WAVEds64"), latin("BW64\0\0\0\0WAVEds64")],
  w64: [join("riff\x2e\x91\xcf\x11\xa5\xd6\x28\xdb\x04\xc1\0\0", Buffer.alloc(8), "wave\xf3\xac\xd3\x11\x8c\xd1\0\xc0\x4f\x8e\xdb\x8a")],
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
  amr: [latin("#!AMR\n<"), latin("#!AMR-WB\n\x04"), latin(`#!AMR\n${"<".repeat(300)}<MPD\nc=IN IP4 ${"<".repeat(3000)}`)],
  // With its type, one with zero bytes after it, and with a header that gives
  // none and an empty one, which every ffmpeg reads.
  matroska: [ebml("matroska"), ebml("webm"), ebml("webm\0\0"), Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x84, 0x42, 0x86, 0x81, 1, 0x18, 0x53, 0x80, 0x67]), Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x80, 0x18, 0x53, 0x80, 0x67])],
  asf: [Buffer.from([0x30, 0x26, 0xb2, 0x75, 0x8e, 0x66, 0xcf, 0x11, 0xa6, 0xd9, 0, 0xaa, 0, 0x62, 0xce, 0x6c])],
  avi: [latin("RIFF\0\0\0\0AVI LIST"), latin("RIFF\0\0\0\0AVIXLIST"), latin("RIFF\0\0\0\0AVI\x19LIST"), latin("RIFF\0\0\0\0AMV LIST"), latin("ON2 \0\0\0\0ON2fLIST")],
  flv: [latin("FLV\x01\x05\0\0\0\x09\0\0\0\0")],
  mxf: [MXF],
  dv: [Buffer.from([0x1f, 7, 0, 0x3f, 0, 0]), Buffer.from([0x1f, 7, 0, 0xbf, 0, 0])],
  ivf: [latin("DKIF\0\0\x20\0VP80")],
  yuv4mpegpipe: [latin("YUV4MPEG2 W2 H2 F25:1 Ip\nFRAME\n"), latin(`YUV4MPEG2 W64 H64 F25:1 Ip C420jpeg\nFRAME\n${"F".repeat(900)}<MpD\nc=IN IP${"F".repeat(5000)}`)],
  nut: [latin("nut/multimedia container\0NM")],
  rm: [latin(".RMF\0\0\0\x12")],
  swf: [latin("FWS\x08\0\0\0\0"), latin("CWS\x08\0\0\0\0"), latin("ZWS\x0d\0\0\0\0")],
  wtv: [Buffer.from([0xb7, 0xd8, 0, 0x20, 0x37, 0x49, 0xda, 0x11, 0xa6, 0x4e, 0, 7, 0xe9, 0x5e, 0xad, 0x8d])],
  apng: [join(PNG, chunk("IHDR", 13), chunk("iCCP", 9000), chunk("acTL", 8), chunk("IDAT", 4))],
  gif: [latin("GIF87a\x01\0"), latin("GIF89a\x01\0")],
  webp_anim: [vp8x(0x02), vp8x(0x12)],
  // The acTL after its picture makes nothing of it move.
  png_pipe: [join(PNG, chunk("IHDR", 13), chunk("IDAT", 4), chunk("acTL", 8)), Buffer.from(PNG)],
  // One as some cameras start it, with a line break.
  jpeg_pipe: [Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16]), Buffer.from([13, 10, 0xff, 0xd8, 0xff, 0xe0, 0, 16])],
  mpjpeg: [latin("--frame\r\nContent-Type: image/jpeg\r\nContent-Length: 3\r\n\r\n\xff\xd8\xff"), latin("--a\nX-Time: 1.5\ncontent-type:image/jpeg\n\n\xff\xd8\xff")],
  webp_pipe: [latin("RIFF\0\0\0\0WEBPVP8 "), latin("RIFF\0\0\0\0WEBPVP8L"), join(vp8x(0x10), "ANIM")],
  bmp_pipe: [bmp(40), bmp(12), bmp(124), bmp(40, 7)],
  tiff_pipe: [latin("II*\0\x08\0\0\0"), latin("MM\0*\0\0\0\x08")],
  ico: [Buffer.from([0, 0, 1, 0, 1, 0, 16, 16, 0, 0, 1, 0, 32, 0, 0x68, 4, 0, 0, 22, 0, 0, 0]), Buffer.from([0, 0, 1, 0, 9, 0, 0, 0, 0, 0, 0, 0, 0, 0])],
  vcd: [latin("RIFF\0\0\0\0CDXAfmt ")],
  svg: [latin("<svg xmlns='http://www.w3.org/2000/svg'/>"), latin(`\xef\xbb\xbf<?xml version="1.0"?>\n<!DOCTYPE svg>\n<!-- ${"a logo ".repeat(9000)}-->\n<svg width="1">`), latin("\n <SVG><text>&lt;MPD <MPD </text></SVG>"),
    // As Illustrator writes one, with entities of its own in the document type.
    latin(`<?xml version="1.0"?>\n<!-- Generator: an <MPD> -->\n<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "x>y" [\n<!-- it's ]> -->\n<!ENTITY ns "http://a.example/[1]>">\n]>\n<svg>`)],
  heif: ["avif", "avis", "heic", "heix", "mif1", "msf1"].map((brand) => box("ftyp", brand, "\0\0\0\0")),
  mpeg_in_mov: [wrapped(pack2)],
  // Boxes of a film and of a fragment of one, the first of a kind of its own,
  // and one whose size stands in eight bytes, or runs to the end of the file.
  mov: [join(box("ftyp", "isom\0\0\0\0"), box("moov", Buffer.alloc(8))), box("wide"), box("skip", Buffer.alloc(4)), join(box("abcd", Buffer.alloc(4)), box("moov")), join(box("styp", "msdh\0\0\0\0"), box("moof")), join(u32(1), "mdat", [0, 0, 0, 0, 0, 0, 0, 24], Buffer.alloc(8)), join(box("abcd"), u32(0), "mdat", Buffer.alloc(100))],
  mpegts: [packets(), packets(6, 192, 4), packets(6, 204), unnumbered(6), nulls(6), join(nulls(3), packets(3))],
  mpeg: [Buffer.from([0, 0, 1, 0xba, 0x44]), join(pack1, packet(0xe0))],
  mpegvideo: [Buffer.from([0, 0, 1, 0xb3, 0x14, 0]), join(Buffer.alloc(40), [0, 0, 1, 0xb3, 0x14, 0])],
  m4v: [Buffer.from([0, 0, 1, 0xb0, 1, 0]), Buffer.from([0, 0, 1, 0, 0, 0, 1, 0x20, 0, 0xc4, 0, 0, 1, 0xb6, 0x10]), Buffer.from([0, 0, 0, 1, 0x20, 0, 0xc4, 0, 0, 1, 0xb6, 0x10])],
  obu: [Buffer.from([0x12, 0, 0x0a, 0x0b])],
  truehd: [Buffer.from([0x40, 0, 0, 0, 0xf8, 0x72, 0x6f, 0xba])],
  mlp: [Buffer.from([0x40, 0, 0, 0, 0xf8, 0x72, 0x6f, 0xbb])],
  dts: [[0x7f, 0xfe, 0x80, 1], [0xfe, 0x7f, 1, 0x80], [0x1f, 0xff, 0xe8, 0], [0xff, 0x1f, 0, 0xe8]].map((sync) => Buffer.from([...sync, 0, 0])),
  ac3: [frames(AC3), join(Buffer.alloc(300), frames(AC3)), frames(AC3, 1)],
  eac3: [frames(EAC3), join(Buffer.alloc(300), frames(EAC3)), frames(EAC3, 2)],
  // Layer III of MPEG-1 and of MPEG-2, layers II and I, one LAME made, one
  // frame that is the whole file, and frames behind zero bytes.
  mp3: [frames(MP3), times(4, frame([0xff, 0xf3, 0x90, 0], 261)), times(4, frame([0xff, 0xfd, 0x90, 0], 522)), times(4, frame([0xff, 0xff, 0x90, 0], 312)), lame(), frames(MP3, 1), join(Buffer.alloc(300), frames(MP3)), join(Buffer.alloc(65536), frames(MP3))],
  aac: [frames(AAC), frames(AAC, 2), join(Buffer.alloc(300), frames(AAC))],
};
const FRAMED = ["mp3", "aac", "ac3", "eac3"];
// The zero bytes a sound's first frame lies behind, which every read passes.
const leadOf = (row, b) => (FRAMED.includes(row) ? b.findIndex((x) => x) : 0);

test("each kind of the table is told by the first bytes a file of it has, as its own row and no other, with the -f of its demuxer, and every row has a sample here", () => {
  assert.deepEqual(Object.keys(HEADS).sort(), ROWS.map(({ id }) => id).sort());
  const other = { vcd: "mpeg", mpeg_in_mov: "mpeg", heif: "mov", svg: "svg_pipe" };
  for (const { id, format } of ROWS) assert.equal(format, other[id] || id);
  for (const [row, heads] of Object.entries(HEADS)) {
    for (const [i, head] of heads.entries()) {
      const lead = leadOf(row, head);
      assert.deepEqual(look(head), kind(row, { skip: lead, at: lead }), `${row} ${i}`);
    }
  }
});

test("a file is told behind one ID3v2 tag or more, with a footer too, by what follows them, and the bytes a read has to pass are the tags' and, for a sound told by its frames, all before the first one; an MP4 and a DSF are said to stand behind one", () => {
  const tagged = { mov: (tag) => ({ skip: 0, tagged: true, at: tag }), heif: (tag) => ({ skip: 0, tagged: true, at: tag }), dsf: () => ({ tagged: true }) };
  for (const [row, heads] of Object.entries(HEADS)) {
    for (const [i, head] of heads.entries()) {
      const lead = leadOf(row, head);
      for (const tags of [[id3()], [id3("with a footer", true), id3("x".repeat(3000))], [join("ID3", [3, 0, 0, 0, 0, 0, 0])], [id3("a cover ".repeat(20_000)), id3()]]) {
        const { length } = join(...tags);
        assert.deepEqual(look(join(...tags, head)), kind(row, { skip: length + lead, at: length + lead, tag: length, tags: tags.length, ...(tagged[row] || (() => ({})))(length) }), `${row} ${i} behind ${tags.length}`);
      }
    }
  }
  // A header that is none: a version or a revision of 0xff, a size of eight
  // bits in a byte, another name, one cut short; and the length one gives.
  assert.equal(id3Length(join("ID3", [4, 0, 0x10], seven(70_000))), 70_020);
  assert.equal(id3Length(join("ID3", [3, 0, 0], seven(70_000))), 70_010);
  for (const head of [["ID3", [0xff, 0, 0, 0, 0, 0, 1]], ["ID3", [4, 0xff, 0, 0, 0, 0, 1]], ["ID3", [4, 0, 0, 0, 0, 0x80, 1]], ["ID4", [4, 0, 0, 0, 0, 0, 1]], ["ID3", [4, 0, 0, 0, 0, 0]]]) assert.equal(id3Length(join(...head)), 0, join(...head).toString("hex"));
  // A tag with nothing after it, and one longer than the file.
  const alone = id3();
  assert.deepEqual(look(alone), { ...NONE, tag: alone.length, tags: 1 });
  assert.deepEqual(look(join("ID3", [3, 0, 0], seven(5000), "TIT2")), { ...NONE, tag: 5010, tags: 1 });
});

test("a file of no kind is told as none, an empty one as empty, and each part of a mark counts: with one byte of it changed a file is not of that kind", () => {
  assert.deepEqual(look(Buffer.alloc(0)), { empty: true });
  // Text, bytes with no mark, a document type no Matroska file has, a
  // Matroska's header cut before its type, a RIFF of another kind, a JPEG XL
  // and a JPEG 2000 in their boxes, a raw H.264 stream, a PSD, a multipart
  // answer of no JPEG, a cursor, a BMP and a CAF of no size and no version
  // there is, and marks cut short.
  const others = ["some notes\n", Buffer.alloc(5000), Buffer.alloc(5000, 0xff), Buffer.alloc(5000, 0x47), ebml("other"), ebml("matroska").subarray(0, 9), "RIFF\0\0\0\0ACONanih", join(box("JXL ", [0x0d, 0x0a, 0x87, 0x0a]), box("ftyp", "jxl \0\0\0\0jxl ")), join(box("jP  ", [0x0d, 0x0a, 0x87, 0x0a]), box("ftyp", "jp2 \0\0\0\0jp2 ")), [0, 0, 0, 1, 0x67, 0x42], [0, 0, 1, 9, 0x10, 0, 0, 1, 0x27, 0x42, 0, 0x1e, 0, 0, 1, 0x65, 0x88], "8BPS\0\x01", "--a\r\nContent-Type: text/html\r\n\r\nimage/jpeg", [0, 0, 2, 0, 1, 0, 32, 32, 0, 0, 1, 0, 1, 0], bmp(11), "caff\0\x02\0\0desc", "RIF", [0x1a, 0x45], "G"];
  for (const [i, other] of others.entries()) assert.deepEqual(look(join(other)), NONE, `other ${i}: ${join(other).subarray(0, 8).toString("hex")}`);
  // Of a sample of each kind with a mark of its own, the places that count.
  const from = (at, n) => Array.from({ length: n }, (_, i) => at + i);
  const counts = {
    wav: [...from(0, 4), ...from(8, 4)], w64: [...from(0, 16), ...from(24, 16)], aiff: [...from(0, 4), ...from(8, 4)], caf: from(0, 6), au: from(0, 4), flac: from(0, 4), ogg: from(0, 5), wv: from(0, 4), ape: from(0, 4), tta: from(0, 4), tak: from(0, 4), mpc: from(0, 4), mpc8: from(0, 4), dsf: from(0, 12), iff: [...from(0, 4), ...from(12, 4)], amr: from(0, 6),
    matroska: [...from(0, 4), ...from(12, 8)], asf: from(0, 16), avi: [...from(0, 4), ...from(8, 3)], flv: [...from(0, 3), 5], mxf: from(0, 14), dv: from(0, 4), ivf: from(0, 4), yuv4mpegpipe: from(0, 10), nut: from(0, 25), rm: from(0, 6), swf: from(1, 2), wtv: from(0, 16),
    gif: from(0, 6), webp_anim: [...from(0, 4), ...from(8, 8)], png_pipe: from(0, 8), jpeg_pipe: from(0, 3), webp_pipe: [...from(0, 4), ...from(8, 4)], bmp_pipe: from(0, 2), tiff_pipe: from(0, 4), ico: [0, 1, 2, 3, 5, 10, 11, 13], vcd: [...from(0, 4), ...from(8, 4)], obu: from(0, 3), truehd: from(4, 4), mlp: from(4, 4), dts: from(0, 4),
  };
  for (const [row, places] of Object.entries(counts)) {
    for (const at of places) {
      for (const flip of [0x55, 0xff]) {
        const changed = Buffer.from(HEADS[row][0]);
        changed[at] ^= flip;
        assert.notEqual(look(changed).row, row, `${row} with byte ${at} as ${changed[at]}`);
      }
    }
  }
  // An AU whose sound starts inside its own head, an FLV's and a SWF's of no
  // version there is, a Matroska whose type is one of its own longer word.
  for (const [row, changed] of [["au", ".snd\0\0\0\x17\0\0\0\0"], ["flv", "FLV\x05\x05\0\0\0\x09\0\0\0\0"], ["flv", "FLV\x01\x05\0\0\0\x08\0\0\0\0"], ["swf", "FWS\0\0\0\0\0"], ["swf", "FWS\x3c\0\0\0\0"], ["matroska", ebml("webmx")]]) assert.notEqual(look(join(changed)).row, row, `${row} ${join(changed).toString("hex")}`);
});

test("an MP4 or a MOV is told by a box of its kinds behind up to 1000 others of any kind and any length, a HEIF by its brand and an MPEG-PS in a MOV by its track's handler, and words like theirs elsewhere tell nothing", () => {
  const ftyp = box("ftyp", "isom\0\0\0\0");
  const film = join(ftyp, box("moov"));
  assert.deepEqual(look(join(box("thmb", junk(1_200_000)), film)), kind("mov"));
  assert.deepEqual(look(join(times(999, box("abcd")), film), 1100), kind("mov"));
  assert.deepEqual(look(join(times(1000, box("abcd")), film), 1100), NONE);
  // A box that says it is shorter than its own head, or one past the end.
  assert.deepEqual(look(join(u32(7), "abcd", film)), NONE);
  assert.deepEqual(look(join(u32(1), "abcd", [0, 0, 0, 0, 0, 0, 0, 15], film)), NONE);
  assert.deepEqual(look(join(u32(5000), "abcd", film)), NONE);
  assert.deepEqual(look(join(u32(1), "abcd", Buffer.alloc(8, 0xff), film)), NONE);
  // One over 4 GiB, with a sample size past what a double holds in it.
  const far = 5 * 2 ** 30;
  const big = Buffer.alloc(8);
  big.writeBigUInt64BE(BigInt(far));
  const parts = [[0, join(u32(1), "mdat", big)], [far, box("moov")]];
  assert.deepEqual(look(sparse(far + 8, parts)), kind("mov"));
  parts[0][1].write("wxyz", 4, "latin1");
  assert.deepEqual(look(sparse(far + 8, parts)), kind("mov"));
  // A brand that is not the first box's, and the handler's words elsewhere in
  // a MOV and in a file with no box.
  assert.equal(look(join(box("free"), box("ftyp", "avif\0\0\0\0"))).row, "mov");
  assert.equal(look(join(box("free", "mhlrMPEG"), box("moov", Buffer.alloc(8)), box("mdat", pack2))).row, "mov");
  assert.deepEqual(look(latin("some notes on hdlr\0\0\0\0mhlrMPEG and the like\n")), NONE);
});

// A file of `size` bytes that holds zero bytes, but for `parts`, each [at,
// bytes], built as it is read.
function sparse(size, parts, fill = 0) {
  return {
    size,
    read(at, length) {
      const b = Buffer.alloc(length, fill);
      for (const [from, part] of parts) if (from < at + length && from + part.length > at) part.copy(b, Math.max(0, from - at), Math.max(0, at - from), at + length - from);
      return b;
    },
  };
}

const PLAYLIST = "#EXTM3U\n#EXTINF:6.0,\nseg.ts\n#EXT-X-ENDLIST\n";
const LISTED = {
  hls: [PLAYLIST, "#EXTM3U"],
  ffconcat: ["ffconcat version 1.0\nfile x.wav\n"],
  dash: ['<?xml version="1.0"?>\n<MPD xmlns="urn:mpeg:dash:schema:mpd:2011"/>', "notes on a stream\n<mpd profiles='x'>\n", `<?xml version="1.0"?>\n<MPD><Title><svg/></Title></MPD>`, `<?xml version="1.0"?>\n<!-- <svg > -->\n<MPD/>`, `<!DOCTYPE MPD [<!ENTITY a "<svg >">]>\n<MPD/>`],
  imf: ['<?xml version="1.0"?>\n<CompositionPlaylist xmlns="x">', "x <compositionplaylist>\n"],
  vobsub: ["# VobSub index file, v7 (do not modify this line!)\nid: en, index: 0\n"],
  // As it stands, with another line first, with a line feed and a carriage
  // return, with a NUL in a line, and before the frames of an MP3.
  sdp: ["v=0\r\no=- 0 0 IN IP4 127.0.0.1\r\ns=x\r\nc=IN IP4 127.0.0.1\r\nm=audio 5004 RTP/AVP 14\r\n", "c=IN IP6 ::1\n", "o=x\n\rc=IN IP4 10.0.0.1\n", "s=a\0b\nc=IN IP4 10.0.0.1\n", join("v=1\r\nc=IN IP4 127.0.0.1\r\n", frames(MP3, 40))],
};

test("a list of other files is told as the list it is, whatever the file is called and whatever follows its mark, behind ID3v2 tags and in the first of them too, and as a loose one where only a byte order mark or white space before its mark keeps ffmpeg from taking it for one", () => {
  assert.deepEqual(Object.keys(LISTED).sort(), [...LISTS].sort());
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kinds-"));
  try {
    for (const [list, texts] of Object.entries(LISTED)) {
      for (const [i, text] of texts.entries()) {
        assert.deepEqual(look(join(text)), { list, loose: false, tag: 0, tags: 0 }, `${list} ${i}`);
        for (const tags of [[id3()], [id3("one", true), id3()]]) {
          const { length } = join(...tags);
          assert.deepEqual(look(join(...tags, text)), { list, loose: false, tag: length, tags: tags.length }, `${list} ${i} behind ${tags.length}`);
        }
        // In a tag, whose own header has no zero byte in it: in the second of
        // two, where ffmpeg's probe looks, as it passes the first alone, and
        // in the first, where that is longer than what the probe is given.
        if (i || !["dash", "imf", "sdp"].includes(list)) continue;
        const inside = (start) => ({ size: start + 10 + 0x204081 + 5000, read: sparse(0, [[start, join("ID3", [3, 1, 0x40], [1, 1, 1, 1], "\n", text)], [start + 10 + 0x204081, frames(MP3)]]).read });
        assert.equal(look(inside(0)).list, list, `${list} ${i} in a tag`);
        const second = inside(id3().length);
        assert.equal(look({ ...second, read: (at, length) => (at < id3().length ? join(id3(), second.read(id3().length, length)).subarray(at, at + length) : second.read(at, length)) }).list, list, `${list} ${i} in the second tag`);
      }
      // From a descriptor, under the names of the kinds it is not.
      for (const name of ["film.mp4", "film.mov", "film.mkv", "film.webm", "film.avi", "film.ts", "take.wav", "track.mp3", "track.m4a", "track.flac", "logo.png", "logo.svg", "photo.jpg", "frame%d.png", "c.y", "list.m3u8", "list"]) {
        const file = path.join(dir, name);
        fs.writeFileSync(file, join(texts[0]));
        const fd = fs.openSync(file, "r");
        const told = tell(fs.fstatSync(fd).size, (at, length) => {
          const b = Buffer.alloc(length);
          return b.subarray(0, fs.readSync(fd, b, 0, length, at));
        });
        fs.closeSync(fd);
        assert.equal(told.list, list, name);
      }
    }
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
  for (const [list, text] of [["hls", `\xef\xbb\xbf${PLAYLIST}`], ["hls", `\r\n ${PLAYLIST}`], ["ffconcat", "\xef\xbb\xbfffconcat version 1.0\n"], ["ffconcat", " FFConcat  Version 1.0\n"]]) assert.deepEqual(look(latin(text)), { list, loose: true, tag: 0, tags: 0 }, text);
  // What is none of them: a description with no such line, or with one inside
  // another, a mark behind a zero byte, words of a playlist inside a text, and
  // the letters of a list in a WAV, an AMR and a Y4M (see HEADS too).
  for (const text of ["v=0\no=- 0 0 IN IP4 x\ns=x\n", "a line with c=IN IP4 1.2.3.4\n", "text\0<MPD>", "text\0\nffconcat version 1.0\n", "see #EXTM3U and ffconcat version 1.0\n", "# VobSub\n"]) assert.deepEqual(look(latin(text)), NONE, text);
  assert.deepEqual(look(latin("RIFF\x20\x20\x20\x20WAVEfmt \nc=IN IP4 1.2.3.4\n<MPD>")), kind("wav"));
  // A playlist whose lines each hold a letter G, as far apart as the packets
  // of an MPEG-TS, is told as one, and not as the stream.
  const line = (n) => `#EXTINF:6.0,\nhttps://example.com/G/${String(n).padStart(4, "0")}.ts?token=`;
  for (const size of [188, 192, 204]) assert.equal(look(latin(`#EXTM3U\n${Array.from({ length: 40 }, (_, n) => `${line(n).padEnd(size - 1, "Gx")}\n`).join("")}`)).list, "hls", `lines of ${size}`);
});

test("the mark of a list is found however far in a text it stands, up to 5,000,000 bytes, as after a long comment, and no farther", () => {
  const manifest = (length) => join("<!--", Buffer.alloc(length, 0x20), "--><MPD>");
  for (const length of [HEAD, 1000 * 1024, 4_900_000]) assert.equal(look(manifest(length)).list, "dash", `${length}`);
  assert.deepEqual(look(manifest(TEXT_MOST)), NONE);
  // The same behind a tag, and for a line of a description.
  assert.equal(look(join(id3(), manifest(1000 * 1024))).list, "dash");
  assert.equal(look(join(times(30_000, "a line\n"), "c=IN IP6 ::1\n")).list, "sdp");
});

test("a pack of files and a script are told as what they are, behind an ID3v2 tag too, and a pack that holds a stream or a sound as it is in its first bytes as that, with the pack it stands in", () => {
  const stored = (...body) => join("PK\x03\x04\x14\0\0\0\0\0", Buffer.alloc(20), "film.ts", ...body);
  const tar = (...body) => join("film.ts", Buffer.alloc(250), "ustar", Buffer.alloc(250), ...body);
  const packs = { zip: [stored(), stored("some notes\n")], tar: [tar(), tar(HEADS.mov[0])], rar: ["Rar!\x1a\x07\0", "Rar!\x1a\x07\x01\0"], "7z": [[0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c, 0, 4]], iso: [join(Buffer.alloc(32768), "\x01CD001\x01"), join(Buffer.alloc(32768), "\0BEA01\x01")] };
  const scripts = { program: ["#!/bin/sh\necho hello\n", "#! /usr/bin/env node\n"], avisynth: ['AVISource("film.avi")\n', 'clip = last\nDirectShowSource ("film.mkv", fps=25)\n', 'LoadPlugin("x.dll")', 'FFVideoSource("film.mkv")'], vapoursynth: ["import vapoursynth as vs\n", "# a filter\nfrom vapoursynth import core\n"] };
  for (const [is, samples] of [["pack", packs], ["script", scripts]]) {
    for (const [id, bodies] of Object.entries(samples)) {
      for (const [i, body] of bodies.entries()) {
        const seen = is === "pack" ? { seen: null } : {};
        assert.deepEqual(look(join(body)), { [is]: id, ...seen, tag: 0, tags: 0 }, `${id} ${i}`);
        assert.deepEqual(look(join(id3(), body)), { [is]: id, ...seen, tag: id3().length, tags: 1 }, `${id} ${i} behind a tag`);
      }
    }
  }
  const ps = times(4, sector);
  for (const [body, row, more] of [[packets(40), "mpegts", {}], [ps, "mpeg", { at: 37 }], [frames(MP3, 60), "mp3", { skip: 37, at: 37 }]]) assert.deepEqual(look(stored(body)), kind(row, { pack: "zip", ...more }), `${row} in a zip`);
  for (const [body, row, more] of [[packets(40), "mpegts", { at: 512 }], [ps, "mpeg", { at: 512 }], [frames(MP3, 60), "mp3", { skip: 512, at: 512 }]]) assert.deepEqual(look(tar(body)), kind(row, { pack: "tar", ...more }), `${row} in a tar`);
  assert.deepEqual(look(stored(frames(MP3, 9), junk(900))), { pack: "zip", seen: { row: "mp3", before: 37, frames: 9 }, tag: 0, tags: 0 });
  for (const text of ["notes on an AVI source and an image source\n", "a line about vapoursynth, to import it\n", "PK are my initials", "# !/bin/sh"]) assert.deepEqual(look(latin(text)), NONE, text);
});

test("a stream whose own start lies after other bytes, as a recording begun in its middle or one cut at a byte has it, is told with the place of that start, as far in as ffmpeg looks for it, and so is a video that starts inside a picture", () => {
  const ps = join(pack2, packet(0xe0), packet(0xc0));
  const later = {
    // One sync byte lost among the first, and a recorder's own head.
    mpegts: [[join(packets(1), [0], packets(12).subarray(1)), 376], [join(junk(3760), packets(20)), 3760], [join(junk(70_000), packets(20, 204)), 70_000], [join(junk(1_000_000), packets(20, 192)), 1_000_000], [join(junk(5000), unnumbered(16), junk(3000)), 5000], [join(junk(5000), unnumbered(7)), 5000]],
    // Zero bytes, the rest of a packet, and packets with no pack.
    mpeg: [[join(Buffer.alloc(40), pack2, packet(0xbb, 18), packet(0xe0)), 40], [join(junk(700), ps), 700], [join(junk(1_000_000), pack1, packet(0xe0), packet(0xc0)), 1_000_000], [join(packet(0xe0), packet(0xc0), packet(0xe0)), 0], [join(junk(9), packet(0xc0), packet(0xe0)), 9]],
    vcd: [[sectors(times(4, sector)).subarray(1000), 1376]],
    // A run-in, which the format lets be 65,536 bytes long and no more.
    mxf: [[join(junk(1), MXF), 1], [join(junk(65536), MXF), 65536]],
    dv: [[join(junk(9000), sequences(5)), 9000]],
    // From a group of pictures, a picture and the inside of one on.
    mpegvideo: [[join(code(0xb8), code(0), code(1), code(0xb3), code(0xb5), code(0)), 0], [join(code(0), code(1), code(0xb3), code(0)), 0], [join(junk(5000), code(2), code(0), code(1), code(0xb3)), 0]],
    m4v: [[join(code(0xb2), code(0xb0), code(0xb5), code(0), code(0x20), code(0xb6)), 0], [join(junk(5000), code(0xb6), code(0xb3), code(0), code(0x20), code(0xb6)), 0]],
  };
  for (const [row, samples] of Object.entries(later)) {
    for (const [i, [body, at]] of samples.entries()) {
      assert.deepEqual(look(body), kind(row, { at }), `${row} ${i}`);
      const { length } = id3();
      assert.deepEqual(look(join(id3(), body)), kind(row, { at: length + at, skip: length, tag: length, tags: 1 }), `${row} ${i} behind a tag`);
    }
  }
  // A quiet broadcast: one packet in four holds a part of its sound, frames of
  // a silent AAC that start and end in it, and the others are null.
  const small = frame([0xff, 0xf1, 0x50, 0x80, 0x02, 0x1f, 0xfc], 16);
  const quiet = times(40, (i) => (i % 4 ? nulls(1) : join([0x47, 1, 0, 0x10 | ((i / 4) & 15)], times(11, small), Buffer.alloc(8, 0xff))));
  assert.deepEqual(look(quiet), kind("mpegts"));
  assert.deepEqual(look(join(junk(5000), quiet)), kind("mpegts", { at: 5000 }));
  // Cut where a frame starts, eleven of which follow one another in the packet.
  assert.deepEqual(look(quiet.subarray(4)), kind("mpegts"));
  // An MPEG-PS cut where a header of its picture starts is that stream, with
  // its sound, and not the picture alone; and one of three frames of its sound
  // or fewer after other bytes, or an MPEG-TS of a few packets, is not the
  // sound that ends it.
  assert.equal(look(join(code(0xb3), code(0), code(1), ps, ps)).row, "mpeg");
  assert.equal(look(join(junk(700), pack2, packet(0xe0), join([0, 0, 1, 0xc0, 0x06, 0x86, 0x80, 0, 0], frames(MP3)))).row, "mpeg");
  assert.equal(look(join(junk(500), packets(5), frame([0x47, 1, 0, 0x15], 188 - 100), frames(AAC, 1))).row, "mpegts");
  // Not one farther in.
  for (const far of [join(junk(1 << 20), packets(20)), join(junk(1 << 20), ps), join(junk(65537), MXF)]) assert.deepEqual(look(far), NONE);
});

test("bytes that only read like a stream's here and there tell none: a letter at the distance of an MPEG-TS's packets, the words of a dictionary, the codes of an H.264, an AVS or a broken stream, and a piece of an AVI", () => {
  for (const size of [188, 192, 204]) {
    // Fifteen like packets in the middle of other bytes, a long page with a
    // letter G as far apart, and a table whose rows each read as a packet of
    // a stream of its own, as one that holds no part of its stream, or as one
    // of stream 0, which holds a table of the format's own.
    const some = junk(300_000);
    for (let n = 0; n < 15; n++) some.write("\x47\x01\x00\x10", 9000 + n * size, "latin1");
    assert.deepEqual(look(some), NONE, `fifteen ${size} apart`);
    const page = latin(`<!DOCTYPE html>\n${"a page of text, ".repeat(20_000)}`);
    for (let n = 0; n < 60; n++) page.write("Gxx1", 9000 + n * size, "latin1");
    assert.deepEqual(look(page), NONE, `a page with letters ${size} apart`);
    const table = (rows, row) => join(Buffer.alloc(size * 3, 2), times(rows, (n) => frame(row(n), size)), Buffer.alloc(2 * size, 2));
    assert.deepEqual(look(table(12, (n) => [0x47, 0x20 | (n & 15), n * 7, 0x31])), NONE, `a table of ${size}`);
    assert.deepEqual(look(table(40, (n) => [0x47, 0x20 | (n & 15), n * 7, 0x31])), NONE, `a longer table of ${size}`);
    assert.deepEqual(look(table(40, () => [0x47, 0, 9, 0x21])), NONE, `a table of ${size} with no part in it`);
    assert.deepEqual(look(table(40, () => [0x47, 0, 0, 0x58])), NONE, `a table of ${size} of stream 0`);
  }
  // Packets that hold nothing and are no null packets by their number.
  const empty = Buffer.from(nulls(6));
  for (let n = 0; n < 6; n++) empty[n * 188 + 2] = 0xfe;
  assert.deepEqual(look(empty), NONE);
  // An MP3 of a steady tone at 64 kb/s and 48 kHz, whose frames of 192 bytes
  // hold the same, with the sync byte of an MPEG-TS at one place in each: from
  // its first frame on, cut at a byte, and behind other bytes.
  const tone = times(60, () => {
    const one = frame([0xff, 0xfb, 0x54, 0xc4], 192);
    Buffer.from([0x47, 1, 0, 0x10]).copy(one, 100);
    return one;
  });
  assert.deepEqual(look(tone), kind("mp3"));
  for (const cut of [1, 50, 101, 191]) assert.deepEqual(look(tone.subarray(cut)), kind("mp3", { skip: 192 - cut, at: 192 - cut }), `cut at ${cut}`);
  assert.deepEqual(look(join(junk(500), tone)), kind("mp3", { skip: 500, at: 500 }));
  // One packet of an MPEG-PS, and three of a kind whose head has no bits set.
  assert.deepEqual(look(join(packet(0xe0), junk(500))), NONE);
  assert.deepEqual(look(join(junk(50), times(3, packet(0xbf)), junk(500))), NONE);
  // The five sequences of a DV: four of them, and five with a byte of the
  // third one's header changed.
  assert.deepEqual(look(join(junk(9000), sequences(4))), NONE);
  for (const [byte, value] of [[0, 0x1e], [1, 0x06], [2, 1], [3, 0x3e]]) {
    const changed = join(junk(9000), sequences(5));
    changed[9000 + 2 * 12000 + byte] = value;
    assert.deepEqual(look(changed), NONE, `byte ${byte} of a sequence`);
  }
  // The sectors of a Video CD: two of them, and more with a pack alone.
  assert.deepEqual(look(join(junk(100), sectors(join(sector, sector)))), NONE);
  assert.deepEqual(look(join(junk(100), sectors(times(5, join(pack2, junk(2324 - pack2.length)))))), NONE);
  // An MXF's key with no state there is, and in a list of such keys.
  for (const [at, value] of [[14, 0], [14, 5], [15, 1], [21, 2]]) {
    const changed = join(junk(9), MXF);
    changed[9 + at] = value;
    assert.deepEqual(look(changed), NONE, `byte ${at} of an MXF's key`);
  }
  assert.deepEqual(look(join(junk(9), times(4, MXF.subarray(0, 16)))), NONE);
  // The packets of an MPEG-PS and the codes of an AVS stream, which hold those
  // of a video of MPEG-2 or MPEG-4 between their own; and a sequence's code
  // among hundreds that read as a picture's, none with what follows one.
  const holds = join(code(0xb3), code(0), code(1), code(0x20), code(0xb6));
  for (const body of [join(junk(9), code(0xe0), holds), join(junk(9), code(0xb0), code(0xb3), code(0), code(1), code(0xb6), code(0)), join(junk(9), code(0xb3), times(300, code(0)), code(5))]) assert.deepEqual(look(body), NONE);
  // A piece of an AVI, whose picture's chunks are the frames of an MPEG-4 or
  // an MPEG-2 stream, behind the head of each: read as the stream alone it
  // would be a video without the file's sound, and as long as that piece.
  const held = (is, body) => join(is, [body.length & 255, body.length >> 8, 0, 0], body);
  for (const body of [join(code(0), code(0x20), code(0xb6)), join(code(0xb3), code(0), code(1))]) {
    for (const is of ["00dc", "00db", "12dc"]) for (const first of [junk(5000), Buffer.alloc(512)]) assert.deepEqual(look(join(first, held(is, body), held("01wb", junk(300)), held(is, body))), NONE, is);
    assert.match(look(join(junk(5000), "00dx", Buffer.alloc(4), body)).row, /^(?:m4v|mpegvideo)$/);
  }
});

test("a sound told by its frames is read from its very first one, behind zero bytes or after other bytes where 32 or more of one kind follow, or three that end the file, and one of fewer is told as none with what was seen", () => {
  for (const [row, header] of [["mp3", MP3], ["aac", AAC], ["ac3", AC3], ["eac3", EAC3]]) {
    const { length } = frame(header, LENGTHS.get(header));
    for (const lead of [1, 500, 65536]) assert.deepEqual(look(join(junk(lead), frames(header, RUN + 1), junk(700))), kind(row, { skip: lead, at: lead }), `${row} after ${lead}`);
    assert.deepEqual(look(join(junk(500), frames(header, 3))), kind(row, { skip: 500, at: 500 }), `${row} at the file's end`);
    // Broken off before the long run: read from the first of three or more.
    assert.deepEqual(look(join(junk(500), frames(header, 5), junk(90), frames(header, RUN + 1), junk(9))), kind(row, { skip: 500, at: 500 }), `${row} broken off`);
    assert.deepEqual(look(join(junk(500), frames(header, 2), junk(90), frames(header, RUN + 1), junk(9))), kind(row, { skip: 590 + 2 * length, at: 590 + 2 * length }), `${row} after two`);
    // Fewer than 32 in the middle of a file, past 64 KiB, and two at its end.
    const seen = ["mp3", "aac"].includes(row);
    assert.deepEqual(look(join(junk(500), frames(header, RUN - 1), junk(700))), { ...NONE, seen: seen ? { row, before: 500, frames: RUN - 1 } : null }, `${row} of 31`);
    assert.deepEqual(look(join(id3(), junk(500), frames(header, 5), junk(700))), { none: true, seen: seen ? { row, before: 500, frames: 5 } : null, tag: id3().length, tags: 1 }, `${row} of 5 behind a tag`);
    assert.deepEqual(look(join(junk(65537), frames(header, RUN + 1), junk(700))), NONE, `${row} past 64 KiB`);
    assert.deepEqual(look(join(junk(500), frames(header, 2))), NONE, `two of ${row}`);
    assert.deepEqual(look(join(Buffer.alloc(65537), frames(header))), NONE, `${row} behind too many zero bytes`);
  }
  // The first frame LAME writes says how long its delay is, and ffmpeg looks
  // right where the read starts for it: from the zero bytes before it, or from
  // the next frame, the sound was 40 ms too long.
  for (const lead of [1, 500, 8300]) assert.deepEqual(look(join(Buffer.alloc(lead), lame())), kind("mp3", { skip: lead, at: lead }), `LAME behind ${lead}`);
  const tag = id3();
  assert.deepEqual(look(join(tag, Buffer.alloc(500), lame())), kind("mp3", { skip: tag.length + 500, at: tag.length + 500, tag: tag.length, tags: 1 }));
  // ffmpeg writes that frame with one flag less than LAME's own have, so that
  // it is of another kind than they are: here behind zero bytes and the tag
  // ffmpeg writes too, and behind other bytes, with its mark at the place each
  // count of channels has. One without the mark there is none, nor is one of
  // another sample rate.
  const muxed = (place, text, rate = 0x54, length = 192) => {
    const info = frame([0xff, 0xfb, rate, 0xc0], length);
    info.write(text, place, "latin1");
    return join(info, times(RUN + 1, frame([0xff, 0xfb, 0x54, 0xc4], 192)));
  };
  assert.deepEqual(look(muxed(21, "Info")), kind("mp3"));
  for (const [lead, more] of [[join(Buffer.alloc(500), tag), {}], [join(tag, Buffer.alloc(500), tag), { tag: tag.length, tags: 1 }], [junk(500), {}]]) {
    const from = (skip) => kind("mp3", { skip, at: skip, ...more });
    for (const [place, text] of [[13, "Info"], [21, "Info"], [36, "Xing"]]) assert.deepEqual(look(join(lead, muxed(place, text))), from(lead.length), `${text} at ${place} behind ${lead.length}`);
    for (const none of [muxed(21, "Data"), muxed(22, "Info")]) assert.deepEqual(look(join(lead, none)), from(lead.length + 192), `no mark behind ${lead.length}`);
    assert.deepEqual(look(join(lead, muxed(21, "Info", 0x50, 208))), from(lead.length + 208), `of 44,100 Hz behind ${lead.length}`);
  }
  // Headers of no frame: a bit rate that is free or bad, a sample rate, a
  // layer and a version that are reserved, and an AAC's shorter than its head.
  for (const header of [[0xff, 0xfb, 0, 0], [0xff, 0xfb, 0xf0, 0], [0xff, 0xfb, 0x9c, 0], [0xff, 0xf9, 0x90, 0], [0xff, 0xeb, 0x90, 0], [0xff, 0xf1, 0x74, 0x80, 0x0c, 0x9f, 0xfc], [0xff, 0xf1, 0x50, 0x80, 0, 0x9f, 0xfc]]) assert.deepEqual(look(times(40, frame(header, 417))), NONE, Buffer.from(header).toString("hex"));
});

test("an MP3 or an AAC behind an ID3v2 tag whose size an old tagger wrote as a plain number is read from its first frame, also where that number counts the tag's own ten bytes, where an empty tag or zero bytes follow it, or where the tag is filled up with them", () => {
  for (const [row, body] of [["mp3", frames(MP3)], ["mp3", lame()], ["aac", frames(AAC)]]) {
    // A cover of 120,000 bytes, whose size as seven bits a byte ends elsewhere,
    // and one with a byte past 127 in its size, so that it is no tag at all.
    for (const length of [120_000, 0x249f4, 5_000_000]) {
      const told = (more, ...parts) => assert.deepEqual(look(join(...parts, body)), kind(row, { skip: join(...parts).length, at: join(...parts).length, ...more }), `${row} behind ${length}`);
      told({}, plainTag(length));
      told({}, plainTag(length, { own: 10 }));
      told({}, plainTag(length), "ID3\x03\0\0\0\0\0\0");
      told({}, plainTag(length, { own: 10 }), "ID3\x03\0\0\0\0\0\0", id3());
      told({}, plainTag(length), Buffer.alloc(700));
      // Behind a tag whose size is right, the last of them counts from there.
      const first = id3();
      assert.deepEqual(look(join(first, plainTag(length), body)), kind(row, { skip: first.length + 10 + length, at: first.length + 10 + length }), `${row} behind a tag and ${length}`);
    }
  }
  // A small one filled up with zero bytes ends, by its size as seven bits a
  // byte, in them, and its size counted or not the read starts at the frame.
  for (const length of [300, 1100, 3900, 8300]) {
    for (const own of [0, 10]) {
      const tag = join("ID3\x03\0\0", u32(length + own), "TIT2\0\0\0\x08\0\0\x03a title", Buffer.alloc(length - 18));
      const told = look(join(tag, lame()));
      assert.deepEqual([told.row, told.skip, told.at], ["mp3", tag.length, tag.length], `filled up to ${length}, ${own} counted`);
    }
  }
  // Nothing else is told behind such a tag, nor a sound that starts elsewhere
  // than right where it ends.
  for (const body of [HEADS.flac[0], HEADS.wav[0], HEADS.mov[0], join(junk(1), frames(MP3)), PLAYLIST]) assert.deepEqual(look(join(plainTag(0x249f4), body)), NONE);
  // With the key of an MXF in its cover, as far in as one is looked for.
  const cover = join("APIC", junk(1000), MXF, junk(0x249f4 - 1004 - MXF.length));
  assert.equal(look(join("ID3\x04\0\0", u32(cover.length), cover, frames(MP3))).row, "mp3");
  // Two sounds in one file: the one that starts first is the file's.
  const inside = join("ID3\x03\0\0", u32(200), junk(190), frames(MP3, 40));
  assert.equal(look(inside).skip, 200);
});

test("a file of any length is told with a bounded number of asks, all in it: a thousand tags and no more, a thousand boxes, and a text of 5,000,000 bytes three times over", () => {
  // Tags of 200,000 bytes each, one after another to the end of the file.
  const tag = join("ID3", [3, 0, 0], seven(200_000 - 10));
  const tags = (n, ...after) => sparse(n * 200_000 + join(...after).length, [...Array.from({ length: n }, (_, i) => [i * 200_000, tag]), [n * 200_000, join(...after)]], 0x55);
  assert.deepEqual(look(tags(1000, frames(MP3)), 1100), kind("mp3", { skip: 2e8, at: 2e8, tag: 2e8, tags: 1000 }));
  assert.equal(look(tags(1001, frames(MP3)), 5000).tags, 1000);
  assert.deepEqual(look(tags(5000, frames(MP3)), 5000), { none: true, seen: null, tag: 2e8, tags: 1000 });
  // Boxes of 200,000 bytes, of a kind no film has.
  const boxes = Array.from({ length: 5000 }, (_, i) => [i * 200_000, join(u32(200_000), "abcd")]);
  assert.deepEqual(look(sparse(1e9, boxes, 0x55), 1100), NONE);
  // Text behind two tags, no NUL in it, read from each place ffmpeg looks at.
  const first = id3();
  const page = { size: 1e12, read: (at, length) => (at < first.length * 2 ? join(first, first, Buffer.alloc(length, 0x0a)).subarray(at, at + length) : Buffer.alloc(length, 0x0a)) };
  assert.deepEqual(look(page, 1100), { ...NONE, tag: first.length * 2, tags: 2 });
});

test("a file cut anywhere is told as what it is or as none, and so is one that gives fewer bytes than it had, never with an error", () => {
  const known = new Set(ROWS.map(({ id }) => id));
  const right = (told, size) => {
    const what = ["row", "list", "pack", "script", "empty", "none"].filter((name) => told[name] !== undefined && !(name === "pack" && told.row !== undefined));
    assert.equal(what.length, 1, JSON.stringify(told));
    if (told.row !== undefined) {
      assert.ok(known.has(told.row) && told.format === formats.get(told.row), JSON.stringify(told));
      assert.ok(told.skip >= 0 && told.skip <= size && told.at >= told.skip && told.at <= size && told.tag >= 0 && told.tag <= size, `${JSON.stringify(told)} of ${size}`);
    }
    if (told.list !== undefined) assert.ok(LISTS.includes(told.list));
  };
  const samples = [...Object.values(HEADS).flat(), ...Object.values(LISTED).flat().map((text) => join(text)), join(id3(), frames(MP3)), join(plainTag(3000), lame(5)), join(junk(300), packets(20)), join(junk(300), pack2, packet(0xe0), packet(0xc0)), sectors(times(3, sector))];
  for (const sample of samples) {
    const step = Math.max(1, Math.floor(sample.length / 40));
    for (let length = 0; length <= sample.length; length += length < 64 ? 1 : step) right(look(sample.subarray(0, length)), length);
    // Cut while it is read: the asks after the first give half, or nothing.
    for (const part of [2, Infinity]) {
      let n = 0;
      right(look({ size: sample.length, read: (at, length) => sample.subarray(at, at + (n++ ? Math.floor(length / part) : length)) }), sample.length);
    }
    right(look({ size: sample.length, read: () => Buffer.alloc(0) }), sample.length);
  }

  // Heads of chance, from one seed, so that one that fails can be built again:
  // bytes of any value, bytes of a few, samples with some of theirs changed,
  // and parts of samples one after another.
  let seed = 20261222;
  const random = (n) => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % n;
  };
  const one = (list) => list[random(list.length)];
  const few = [0, 0, 0, 1, 0x47, 0xff, 0xfb, 0x0b, 0x77, 0xba, 0xb3, 0xe0, 0x10, 0x49, 0x44, 0x33];
  const made = [
    () => Buffer.from(Array.from({ length: random(one([20, 400, 5000])) }, () => random(256))),
    () => Buffer.from(Array.from({ length: random(one([20, 400, 5000])) }, () => one(few))),
    () => {
      const b = Buffer.from(one(samples).subarray(0, 40_000));
      for (let n = b.length ? random(8) : 0; n >= 0 && b.length; n--) b[random(random(3) ? Math.min(b.length, 40) : b.length)] = random(256);
      return b;
    },
    () => join(...Array.from({ length: 1 + random(5) }, () => (random(4) ? one(samples).subarray(random(3) ? 0 : random(500)).subarray(0, random(9000)) : one([id3(), Buffer.alloc(random(3000)), junk(random(3000)), "ID3"])))),
  ];
  for (let n = 0; n < 6000; n++) {
    const b = made[n % made.length]();
    let told;
    try {
      told = look(b, 3000);
      right(told, b.length);
    } catch (err) {
      err.message = `head ${n} (${b.length} bytes, ${b.subarray(0, 60).toString("hex")}): ${err.message}`;
      throw err;
    }
  }
});

test("the telling is a generator that whoever holds the file drives as they read it, at once or awaiting, with the same answer, and the module opens nothing, needs nothing and names no kit", async () => {
  for (const body of [...Object.values(HEADS).map(([head]) => head), latin(PLAYLIST), join(id3(), frames(MP3)), Buffer.alloc(300_000, 0x41)]) {
    const asks = telling(body.length);
    let r = asks.next();
    while (!r.done) {
      const [at, length] = r.value;
      r = asks.next(await Promise.resolve(body.subarray(at, at + length)));
    }
    assert.deepEqual(r.value, look(body));
  }
  const source = fs.readFileSync(LIB, "utf8");
  assert.ok(!/\brequire\s*\(|\bimport\s*\(|^import\b/m.test(source), "it needs another module");
  assert.ok(!source.toLowerCase().includes(require("../package.json").name), "it names the kit it stands in");
  for (const row of ROWS) assert.ok(Object.isFrozen(row));
  assert.ok(Object.isFrozen(ROWS) && Object.isFrozen(LISTS));
});
