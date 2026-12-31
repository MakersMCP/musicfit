#!/usr/bin/env node
"use strict";

// ffmpeg and ffprobe as their version 9.1 lists the packets of an MP4 whose pictures stand
// for uneven times and are stored in another order than they are shown in: beside each
// stands how long it is until the next one is shown, and only beside the one shown last how
// long until the next is decoded, as older versions say of them all. asNine(folder) puts the
// two there, as links to this file, and gives the environment of a run that takes them. The
// ones the tests use do the work. Windows starts no such file, and a run there keeps its own.

const { spawn, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

function asNine(folder) {
  if (process.platform === "win32") return process.env;
  const env = { ...process.env };
  for (const name of ["FFMPEG", "FFPROBE"]) {
    const at = path.join(folder, name.toLowerCase());
    if (!fs.existsSync(at)) fs.symlinkSync(__filename, at);
    env[`NINE_${name}`] = process.env[`${name}_PATH`] || name.toLowerCase();
    env[`${name}_PATH`] = at;
  }
  return env;
}

// Where a line of what `args` ask for has a packet's stream, its two times and its length.
function placesIn(name, args) {
  if (name === "ffmpeg") return args.includes("framecrc") && args.includes("copy") ? { stream: 0, dts: 1, pts: 2, lasts: 3 } : null;
  const asked = args[args.indexOf("-show_entries") + 1] || "";
  if (!/packet=.*pts_time,dts_time,duration_time/.test(asked)) return null;
  return /packet=stream_index,/.test(asked) ? { stream: 0, pts: 1, dts: 2, lasts: 3 } : { stream: -1, pts: 0, dts: 1, lasts: 2 };
}

function main(name, args) {
  const real = process.env[`NINE_${name.toUpperCase()}`];
  const places = placesIn(name, args);
  // What the run holds open for it goes along, files all of them: node's own descriptors
  // are none, and a Mac does not hand those on.
  const open = [0, 1, 2, 3, 4, 5, 6, 7].map((fd) => {
    try {
      return fd < 3 || fs.fstatSync(fd).isFile() ? "inherit" : "ignore";
    } catch {
      return "ignore";
    }
  });
  if (!places) {
    const child = spawn(real, args, { stdio: open });
    for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => child.kill(signal));
    child.on("close", (code, signal) => (signal ? process.kill(process.pid, "SIGKILL") : process.exit(code)));
    return;
  }
  const r = spawnSync(real, args, { stdio: [open[0], "pipe", ...open.slice(2)], maxBuffer: 1 << 29, encoding: "latin1" });
  const lines = r.stdout.split("\n").map((line) => ({ line, cells: line.split(",") }));
  const streams = new Map();
  for (const one of lines) {
    const [pts, dts, lasts] = [places.pts, places.dts, places.lasts].map((n) => parseFloat(one.cells[n]));
    if (one.line.startsWith("#") || ![pts, dts, lasts].every(Number.isFinite)) continue;
    const stream = places.stream < 0 ? "" : one.cells[places.stream].trim();
    if (!streams.has(stream)) streams.set(stream, []);
    streams.get(stream).push(Object.assign(one, { pts, lasts }));
  }
  for (const packets of streams.values()) {
    const shown = [...packets].sort((a, b) => a.pts - b.pts);
    if (shown.every((one, n) => one === packets[n]) || packets.every(({ lasts }) => lasts === packets[0].lasts)) continue;
    for (let n = 0; n + 1 < shown.length; n++) {
      const until = shown[n + 1].pts - shown[n].pts;
      shown[n].cells[places.lasts] = name === "ffmpeg" ? ` ${until}` : until.toFixed(6);
      shown[n].line = shown[n].cells.join(",");
    }
  }
  process.stdout.write(lines.map(({ line }) => line).join("\n"), "latin1", () => process.exit(r.status === null ? 1 : r.status));
}

if (require.main === module) main(path.basename(process.argv[1]), process.argv.slice(2));
else module.exports = { asNine };
