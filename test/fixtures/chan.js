"use strict";

// Gives the channels of a MOV's sound track the names a recorder wrote, which ffmpeg does
// not write itself: labels(file, [1, 2, 0, 0]) is what iMovie leaves of a MiniDV tape, a left
// and a right one and two marked as not in use (Apple's numbers, kAudioChannelLabel). The
// track holds PCM, and the file its index last, as ffmpeg writes a MOV.

const fs = require("node:fs");

const INNER = new Set(["moov", "trak", "mdia", "minf", "stbl"]);

module.exports = function labels(file, numbers) {
  const bytes = fs.readFileSync(file);
  let found = null;
  const walk = (from, end, above) => {
    for (let at = from; at + 8 <= end && !found;) {
      const size = bytes.readUInt32BE(at) || end - at;
      const name = bytes.toString("latin1", at + 4, at + 8);
      if (INNER.has(name)) walk(at + 8, at + size, [...above, at]);
      else if (name === "stsd") {
        const entry = at + 16;
        const chan = bytes.indexOf("chan", entry, "latin1");
        if (chan > 0 && chan < entry + bytes.readUInt32BE(entry)) found = { at: chan - 4, above: [...above, at, entry] };
      }
      at += size > 1 ? size : Number(bytes.readBigUInt64BE(at + 8));
    }
  };
  walk(0, bytes.length, []);
  if (!found || bytes.indexOf("moov", "latin1") < bytes.indexOf("mdat", "latin1")) throw new Error(`${file} has no names of channels, or its index is not its last box`);
  const box = Buffer.alloc(24 + 20 * numbers.length);
  box.writeUInt32BE(box.length, 0);
  box.write("chan", 4, "latin1");
  box.writeUInt32BE(numbers.length, 20);
  numbers.forEach((number, n) => box.writeUInt32BE(number, 24 + 20 * n));
  const was = bytes.readUInt32BE(found.at);
  for (const at of found.above) bytes.writeUInt32BE(bytes.readUInt32BE(at) + box.length - was, at);
  fs.writeFileSync(file, Buffer.concat([bytes.subarray(0, found.at), box, bytes.subarray(found.at + was)]));
  return file;
};
