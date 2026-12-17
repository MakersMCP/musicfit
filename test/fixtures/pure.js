"use strict";

// Loads the script named first in this process of its own, not as main,
// as makersmcp and MakersMCP-Api load the kit to judge a call before any
// job, with every way out of the process watched, and then runs its
// build() over each call of the corpus named second, read by readObject()
// from an object or by readArgv() from a command line, with every function
// of fs, of the network's modules, of child_process and of worker_threads
// stubbed to throw. Prints what it saw as one JSON object.
// Usage: node pure.js <script> <corpus.json>

const fs = require("node:fs");

const [script, corpusFile] = process.argv.slice(2);
const corpus = JSON.parse(fs.readFileSync(corpusFile, "utf8"));
// The report's own ways out, taken before anything is watched.
const writeSync = fs.writeSync;
const exit = process.exit;

const STUB = "PURE STUB ";
let phase = "load";
const calls = [];
const env = [];

// Whether a call comes from the script and not from Node's own code, as
// the module loader that reads the script's files as it is required: by
// the first frame outside this file.
function own() {
  const caller = (new Error().stack || "").split("\n").slice(1).find((frame) => !frame.includes(__filename)) || "";
  return !/\(node:|at node:/.test(caller);
}

// A call of the script's own noted, and refused once the build runs.
function seen(what) {
  if (!own()) return;
  calls.push(`${phase}: ${what}`);
  if (phase === "build") throw new Error(`${STUB}${what}`);
}

// Every function a module exports, called or constructed.
function watch(label, target) {
  for (const key of Object.keys(target)) {
    const fn = Object.getOwnPropertyDescriptor(target, key).value;
    if (typeof fn !== "function") continue;
    const what = (args) => `${label}.${key}(${typeof args[0] === "string" ? args[0].slice(0, 60) : typeof args[0]})`;
    target[key] = new Proxy(fn, {
      apply(to, self, args) {
        seen(what(args));
        return Reflect.apply(to, self, args);
      },
      construct(to, args, made) {
        seen(`new ${what(args)}`);
        return Reflect.construct(to, args, made);
      },
    });
  }
}
watch("fs", fs);
watch("fs.promises", fs.promises);
for (const name of ["net", "tls", "http", "https", "http2", "dns", "dgram", "child_process", "worker_threads"]) watch(name, require(`node:${name}`));
watch("dns.promises", require("node:dns").promises);

// The process: its listeners, its end, its signals, its folder, its timers
// and what it writes.
for (const key of ["on", "addListener", "once", "prependListener", "prependOnceListener", "exit", "kill", "abort", "chdir", "umask"]) {
  const fn = process[key];
  process[key] = function (...args) {
    seen(`process.${key}(${typeof args[0] === "string" ? args[0] : typeof args[0]})`);
    return fn.apply(this, args);
  };
}
for (const key of ["setTimeout", "setInterval", "setImmediate", "queueMicrotask"]) {
  const fn = globalThis[key];
  globalThis[key] = function (...args) {
    seen(key);
    return fn.apply(this, args);
  };
}
for (const [label, stream] of [["stdout", process.stdout], ["stderr", process.stderr]]) {
  const write = stream.write;
  stream.write = function (...args) {
    seen(`${label}.write`);
    return write.apply(this, args);
  };
}
// Every read of the environment: a name asked for, or all of them listed.
const read = (what) => {
  if (own()) env.push(`${phase}: ${what}`);
};
Object.defineProperty(process, "env", {
  configurable: true,
  enumerable: true,
  writable: true,
  value: new Proxy(process.env, {
    get(to, key) {
      if (typeof key === "string") read(key);
      return Reflect.get(to, key);
    },
    has(to, key) {
      if (typeof key === "string") read(`${key}?`);
      return Reflect.has(to, key);
    },
    ownKeys(to) {
      read("*");
      return Reflect.ownKeys(to);
    },
    set(to, key, value) {
      read(`${String(key)}=`);
      return Reflect.set(to, key, value);
    },
    deleteProperty(to, key) {
      read(`delete ${String(key)}`);
      return Reflect.deleteProperty(to, key);
    },
  }),
});

const snapshot = () => ({
  listeners: Object.fromEntries(process.eventNames().map((name) => [String(name), process.listenerCount(name)])),
  streams: [process.stdout, process.stderr].map((stream) => Object.fromEntries(stream.eventNames().map((name) => [String(name), stream.listenerCount(name)]))),
  handles: process.getActiveResourcesInfo().sort(),
  exitCode: process.exitCode === undefined ? null : process.exitCode,
  globals: Object.getOwnPropertyNames(globalThis).sort(),
});
const changes = (from, to) => Object.fromEntries(Object.keys(from).filter((key) => JSON.stringify(from[key]) !== JSON.stringify(to[key])).map((key) => [key, { from: from[key], to: to[key] }]));

const before = snapshot();
const kit = require(script);
const loaded = snapshot();

phase = "build";
const outcomes = corpus.map(({ object, argv }) => {
  try {
    return { taken: JSON.stringify(kit.build(object !== undefined ? kit.readObject(object) : kit.readArgv(argv))) };
  } catch (err) {
    return { refused: String(err && err.message) };
  }
});
const built = snapshot();
phase = "report";

const of = (list, at) => list.filter((entry) => entry.startsWith(`${at}: `));
const report = {
  exports: Object.keys(kit),
  load: { calls: of(calls, "load"), env: of(env, "load"), changed: changes(before, loaded) },
  build: { calls: of(calls, "build"), env: of(env, "build"), changed: changes(loaded, built), outcomes },
};
writeSync(1, `${JSON.stringify(report)}\n`);
exit.call(process, 0);
