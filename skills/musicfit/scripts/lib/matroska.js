"use strict";

// The program that wrote a Matroska file or a WebM, read from its head element
// by element: what ffmpeg lists as its encoder is a tag, the one of the film it
// was made of where MKVToolNix made it, which copies that tag.

const fs = require("node:fs");
const { ofFile } = require("./given");

// The elements looked at, by their ids: the one that holds all the others, what
// the file says of itself, and there the library that wrote it (MuxingApp).
const SEGMENT = 0x18538067;
const ABOUT = 0x1549a966;
const WRITER = 0x4d80;

// What the file says of itself is short and stands in its first elements.
const ABOUT_MOST = 1024 * 1024;
const ELEMENTS_MOST = 1000;

// The element that starts at `at` in the bytes: { id, start, end } of what it
// holds, `end` Infinity where it is as long as the file, as a recording that is
// written while it goes on leaves it; or null for none. The first bit set of an
// id and of a size says how many bytes it takes.
function elementAt(bytes, at) {
  const wide = Math.clz32(bytes[at]) - 23;
  const from = at + wide;
  const long = Math.clz32(bytes[from]) - 23;
  if (from >= bytes.length || wide > 4 || long > 8 || from + long > bytes.length) return null;
  let size = bytes[from] & (0xff >> long);
  let open = size === 0xff >> long;
  for (const byte of bytes.subarray(from + 1, from + long)) {
    size = size * 256 + byte;
    open = open && byte === 0xff;
  }
  return { id: bytes.readUIntBE(at, wide), start: from + long, end: open ? Infinity : from + long + size };
}

// What the file says of itself, or null where nothing does before its media.
// `skip` bytes stand before the file's own first one.
function aboutIn(fd, skip) {
  const head = Buffer.alloc(12);
  let at = skip;
  for (let n = 0; n < ELEMENTS_MOST; n++) {
    const got = fs.readSync(fd, head, 0, head.length, at);
    const element = elementAt(head.subarray(0, got), 0);
    if (!element) return null;
    const length = element.end - element.start;
    if (element.id === ABOUT) {
      if (length > ABOUT_MOST) return null;
      const about = Buffer.alloc(length);
      return about.subarray(0, fs.readSync(fd, about, 0, length, at + element.start));
    }
    // The segment holds all the others, and each of them is passed whole.
    at += element.id === SEGMENT ? element.start : element.end;
  }
  return null;
}

// The library that wrote such a file, by its own name for itself, as
// "Lavf62.3.100" of ffmpeg's; "" where it cannot be told.
function writerOf(file, skip = 0) {
  try {
    const about = ofFile(file, (fd) => aboutIn(fd, skip)) || Buffer.alloc(0);
    for (let at = 0, element; (element = elementAt(about, at)); at = element.end) {
      if (element.id === WRITER) return about.toString("utf8", element.start, element.end);
    }
  } catch {
    // Read by ffmpeg a moment ago, and gone or closed to this user since.
  }
  return "";
}

module.exports = { writerOf };
