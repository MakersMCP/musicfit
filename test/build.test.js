"use strict";

// What build() decides from a call's values alone, before any work.
// makersmcp and MakersMCP-Api judge a call with the installed kit's own
// readObject and build before a hosted job, loaded from this script's
// exports and not as main, so a call musicfit refuses for its values alone
// is never counted and then refused. With --video and no --fps a time in
// frames waits for the video's rate, and every rule that needs no rate is
// checked beside it. pure.test.js holds that build stays pure.

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { spawnSync } = require("node:child_process");
const { fixture, dir } = require("./helpers");
const { parse, readArgv, readObject, build, check, atRate, parseTime } = require("../skills/musicfit/scripts/musicfit");
const { cut } = require("../skills/musicfit/scripts/lib/params");

const CLI = path.resolve(__dirname, "../skills/musicfit/scripts/musicfit.js");
const FFMPEG = process.env.FFMPEG_PATH || "ffmpeg";

const kit = (argv, options = {}) => spawnSync(process.execPath, [CLI, ...argv], { cwd: dir, encoding: "utf8", timeout: 300000, ...options });
const write = (name, value) => {
  const file = path.join(dir, name);
  fs.writeFileSync(file, JSON.stringify(value));
  return file;
};

// The command line a call's object stands for: the track, then each
// option as its flag and its value as text, a switch as its flag alone.
const argvOf = (object) => Object.entries(object).flatMap(([name, value]) => (name === "track" ? [value] : value === true ? [`--${name}`] : [`--${name}`, String(value)]));

// A call whose times in frames wait for the video's rate: a video and no
// --fps.
const WAITS = { track: "/abs/song.mp3", video: "/abs/film.mp4" };

// Holds that build refuses the call in these words through both readers,
// the parameters' object and the flags it stands for.
function refuses(object, words) {
  assert.throws(() => build(readObject(object)), { message: words }, `the parameters ${JSON.stringify(object)}`);
  assert.throws(() => build(readArgv(argvOf(object))), { message: words }, `the flags ${argvOf(object).join(" ")}`);
}

test("a --length under a second, given in seconds beside a --hit in frames that waits for the video's rate, is refused by build, as it is at any rate", () => {
  refuses({ ...WAITS, length: "0.5", hit: "10f" }, "--length takes 1 second to an hour");
  refuses({ ...WAITS, length: 0.5, hit: "10f" }, "--length takes 1 second to an hour");
});

test("a --length past the hour, given in seconds beside a --drop in frames that waits for the video's rate, is refused by build, as it is at any rate", () => {
  refuses({ ...WAITS, length: "3601", drop: "10f" }, "--length takes 1 second to an hour");
  refuses({ ...WAITS, length: "60:01", drop: "10f" }, "--length takes 1 second to an hour");
  refuses({ ...WAITS, length: 3601, drop: "10f" }, "--length takes 1 second to an hour");
});

test("a --hit past the --length, both given in seconds beside a --drop in frames that waits for the video's rate, is refused by build, as it is at any rate", () => {
  refuses({ ...WAITS, length: "30", hit: "31", drop: "10f" }, "--hit has to fall inside --length (0 to 30 s)");
});

test("a --length of no frames with a video and no --fps is refused by build, as it is 0 s at any rate", () => {
  for (const length of ["0f", "0.0f", "000f", " 0F "]) refuses({ ...WAITS, length }, "--length takes 1 second to an hour");
  refuses({ ...WAITS, length: "0f", hit: "10f", drop: "20f" }, "--length takes 1 second to an hour");
});

test("a --hit in seconds that leaves less than half a second of a --length in seconds, beside a time in frames that waits for the video's rate, is refused by build, as it is at any rate", () => {
  refuses({ ...WAITS, length: "30", hit: "29.6", drop: "10f" }, "--hit has to leave at least half a second after it, or the drop is not heard");
  refuses({ ...WAITS, length: "30", hit: "29.6", fade: "30f" }, "--hit has to leave at least half a second after it, or the drop is not heard");
});

test("a --fade in seconds outside 0.1 to 30 s, beside a time in frames that waits for the video's rate, is refused by build, as it is at any rate", () => {
  refuses({ ...WAITS, length: "300f", fade: "31" }, "--fade takes 0.1 to 30 seconds");
  refuses({ ...WAITS, length: "30", hit: "10f", fade: 0.05 }, "--fade takes 0.1 to 30 seconds");
});

test("a --fade of no frames with a video and no --fps is refused by build, as it is 0 s at any rate", () => {
  refuses({ ...WAITS, length: "30", fade: "0f" }, "--fade takes 0.1 to 30 seconds");
  refuses({ ...WAITS, length: "300f", fade: "0.0f" }, "--fade takes 0.1 to 30 seconds");
});

test("a time in frames that is malformed or negative is refused by build in its flag's words at any rate, with a video and no --fps as without, and never waits for the video's rate", () => {
  for (const hit of ["-10f", "10.f", ".5f", "1e3f", "f", "10 f", "10ff", "+10f"]) {
    for (const call of [{ ...WAITS, length: "30", hit }, { track: "/abs/song.mp3", length: "30", hit }]) refuses(call, `--hit takes a time such as 32, 32.5s, 960f or 1:05, not ${hit}`);
  }
});

// A call whose times in frames no frame rate fits: refused by build, in
// the words of the rule that refuses it at every rate where one does and
// says the same at each, and else in musicfit's own words that name the
// fewest times no rate fits together, as given.
const NO_RATE = (...times) => `No frame rate fits ${times.length > 1 ? `${times.slice(0, -1).join(", ")} and ${times[times.length - 1]}` : times[0]} together`;
const HALF = "--hit has to leave at least half a second after it, or the drop is not heard";

test("a --hit in frames at or past a --length in frames is refused by build, as at every rate the hit leaves the drop no half second, in that rule's words", () => {
  refuses({ ...WAITS, length: "300f", hit: "300f" }, HALF);
  refuses({ ...WAITS, length: "1000f", hit: "1000f" }, HALF);
  refuses({ ...WAITS, length: "300f", hit: "400f" }, HALF);
});

test("a --hit in seconds past 3599.5 beside a --length in frames is refused by build, as no rate makes the length an hour or less with half a second after the hit: in musicfit's own words, or the half second's where no rate makes the hit fit at all", () => {
  refuses({ ...WAITS, length: "72000f", hit: "3600" }, NO_RATE("--length 72000f", "--hit 3600"));
  refuses({ ...WAITS, length: "72000f", hit: 3599.6 }, NO_RATE("--length 72000f", "--hit 3599.6"));
  refuses({ ...WAITS, length: "1f", hit: "3599.5" }, HALF);
  refuses({ ...WAITS, length: "1f", hit: "1000" }, HALF);
});

test("a --hit and a --length in frames less than the length over 7200 frames apart are refused by build in musicfit's own words, as a rate that leaves the hit half a second makes the length more than an hour", () => {
  refuses({ ...WAITS, length: "7200f", hit: "7199.5f" }, NO_RATE("--length 7200f", "--hit 7199.5f"));
  refuses({ ...WAITS, length: "72000f", hit: "71996f" }, NO_RATE("--length 72000f", "--hit 71996f"));
});

test("times whose rules each take some rate, but never the same one, are refused by build in musicfit's own words, which name the fewest of them as given", () => {
  refuses({ ...WAITS, length: "72000f", fade: "1f" }, NO_RATE("--length 72000f", "--fade 1f"));
  refuses({ ...WAITS, length: "72000f", hit: "10", fade: "1f" }, NO_RATE("--length 72000f", "--fade 1f"));
  refuses({ ...WAITS, length: "30", hit: "295.0001f", fade: "1f" }, NO_RATE("--length 30", "--hit 295.0001f", "--fade 1f"));
  refuses({ ...WAITS, length: " 36000.001f ", fade: "1f" }, NO_RATE("--length 36000.001f", "--fade 1f"));
});

test("a time in frames that only a rate under 0.001 fps would make right, the least rate musicfit reads, is refused by build in its rule's words", () => {
  for (const length of ["0.0005f", "0.0001f", "0.0009f"]) refuses({ ...WAITS, length }, "--length takes 1 second to an hour");
  refuses({ ...WAITS, length: "30", fade: "0.00001f" }, "--fade takes 0.1 to 30 seconds");
});

test("a call that some frame rate takes is taken by build and waits for the video's rate, with each rule over its times in frames: a --length, a --hit or a --fade of some frames, a part of one frame too, a --hit in seconds beside a --length in frames, a time of no frames, which every rate reads as 0 s, and a --drop in frames, which no rule reads", () => {
  for (const [more, frames] of [
    [{ length: "1000f", hit: "10" }, { length: "1000f" }],
    [{ length: "20f" }, { length: "20f" }],
    [{ length: "30", hit: "895f" }, { hit: "895f" }],
    [{ length: "1000f", hit: "999f" }, { length: "1000f", hit: "999f" }],
    [{ length: "30", hit: "29f", fade: "900f" }, { hit: "29f", fade: "900f" }],
    [{ length: "0.5f", fade: "0.05f" }, { length: "0.5f", fade: "0.05f" }],
    [{ length: "30", hit: "0f", drop: "0f" }, { hit: "0f", drop: "0f" }],
    [{ length: "30", hit: "10", drop: "10f" }, { drop: "10f" }],
  ]) {
    const options = build(readObject({ ...WAITS, ...more }));
    assert.deepEqual(options.frames, frames, JSON.stringify(more));
    for (const name of Object.keys(frames)) assert.equal(options[name], undefined, `${name} ${JSON.stringify(more)}`);
    assert.deepEqual(parse(argvOf({ ...WAITS, ...more })), options, JSON.stringify(more));
  }
});

// A call's outcome once main() has read a video's rate: its times in
// frames read at that rate (atRate) and every rule checked, as the run
// makes them; the refusal's words, or undefined where it goes on.
const runAt = (options, rate) => {
  try {
    check(atRate(options, rate));
  } catch (err) {
    return err.message;
  }
  return undefined;
};

test("each call that only one rate takes, at the edge of two rules, waits, as the run at that rate takes it and the run a thousandth to each side refuses it; and a hair past that edge build refuses it", () => {
  for (const [more, rate, past] of [
    [{ length: "36000f", fade: "1f" }, 10, { length: "36000.001f", fade: "1f" }],
    [{ length: "7200f", hit: "7199f" }, 2, { length: "7200f", hit: "7199.0001f" }],
    [{ length: "72000f", hit: "3599.5" }, 20, { length: "72000f", hit: "3599.5001" }],
    [{ length: "30", hit: "295f", fade: "1f" }, 10, { length: "30", hit: "295.0001f", fade: "1f" }],
    [{ length: "0.001f" }, 0.001, { length: "0.0009f" }],
    // A span of 0.2774 to 0.2786 fps, whose edges read to the thousandth
    // fall outside it, at 0.277 and 0.279.
    [{ length: "998.64f", fade: "0.02786f" }, 0.278, { length: "998.64f", fade: "0.02779f" }],
    // Spans that start half a thousandth past a rate, read down to it, where
    // the start with a thousandth more is read up past the one rate in it.
    [{ length: "14481f", hit: "3599" }, 4.023, { length: "14481f", hit: "3599.1" }],
    [{ length: "27f", hit: "3374" }, 0.008, { length: "27f", hit: "3374.6" }],
    [{ length: "79414.2f", fade: "2.206f" }, 22.06, { length: "79414.2f", fade: "2.2059f" }],
  ]) {
    const options = build(readObject({ ...WAITS, ...more }));
    assert.ok(options.frames, JSON.stringify(more));
    assert.equal(runAt(options, rate), undefined, `${JSON.stringify(more)} at ${rate} fps`);
    for (const beside of [rate - 0.001, rate + 0.001]) if (beside >= 0.001) assert.notEqual(runAt(options, Number(beside.toFixed(3))), undefined, `${JSON.stringify(more)} at ${beside} fps`);
    assert.throws(() => build(readObject({ ...WAITS, ...past })), Error, JSON.stringify(past));
  }
});

// The rates at which each rule holds, by a formula of the rule's own: a
// time in frames n is n / r seconds at r fps. Each is [lo, hi], or null
// where the rule holds at no rate; [0, Infinity] where it holds at any.
function ruleRates({ length: L, hit: H, fade: F }) {
  const ANY = [0, Infinity];
  const r1 = L.n !== undefined ? [L.n / 3600, L.n] : L.s >= 1 && L.s <= 3600 ? ANY : null;
  let r2 = ANY;
  let r3 = ANY;
  if (H) {
    if (H.n !== undefined && L.n !== undefined) [r2, r3] = [H.n <= L.n ? ANY : null, L.n > H.n ? [0, 2 * (L.n - H.n)] : null];
    else if (H.n !== undefined) [r2, r3] = [[H.n / L.s, Infinity], L.s > 0.5 ? [H.n / (L.s - 0.5), Infinity] : null];
    else if (L.n !== undefined) [r2, r3] = [H.s === 0 ? ANY : [0, L.n / H.s], [0, L.n / (H.s + 0.5)]];
    else [r2, r3] = [H.s <= L.s ? ANY : null, H.s <= L.s - 0.5 ? ANY : null];
  }
  const r4 = !F ? ANY : F.n !== undefined ? [F.n / 30, 10 * F.n] : F.s >= 0.1 && F.s <= 30 ? ANY : null;
  return [r1, r2, r3, r4];
}

// The frame rates a run is held at: about 900 rates from 0.001 fps up,
// each a step of 2% on the one before, read to the thousandth as musicfit
// reads a video's rate, and the usual ones.
const RATES = [...new Set([...Array.from({ length: 1047 }, (each, at) => Number((0.001 * 1.02 ** at).toFixed(3))), 23.976, 24, 25, 29.97, 30, 47.952, 48, 50, 59.94, 60, 100, 119.88, 120, 144, 240])].filter((rate) => rate >= 0.001);

test("a seeded sample of the calls the verify generated, of each of its kinds, is refused by build exactly where the run refuses it at every rate, in a rule's words that hold at every rate or in musicfit's own that name the fewest times no rate fits together; build's work is held by its thread's own time", (t) => {
  let seed = 20261217;
  const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const pick = (list) => list[Math.floor(next() * list.length)];
  const round = (value, places) => Number(value.toFixed(places));
  const count = () => pick([() => round(next() * 0.002, 5), () => round(next() * 2, 3), () => Math.round(next() * 2000), () => Math.round(next() * 200000), () => Math.round(next() * 1e9)])();
  const secs = () => pick([() => round(next() * 2, 3), () => round(next() * 60, 3), () => round(3590 + next() * 20, 3), () => round(next() * 4000, 2)])();
  const calls = [];
  for (let at = 0; at < 1500; at++) {
    const kind = at % 6;
    const n = count() || 1;
    const call = { length: next() < 0.85 ? `${n}f` : String(secs()) };
    // The verify's kinds: a hit in frames at or past the length in frames,
    // a hit in seconds past 3599.5 beside one, the two in frames less than
    // the length over 7200 apart, a fade whose rates miss the length's,
    // and counts that want a rate under 0.001; and any mix.
    if (kind === 0) call.hit = `${round(n + pick([0, 0, 0.5, n]) * next(), 4)}f`;
    else if (kind === 1) call.hit = String(round(3599.5 + next() * 2, 3));
    else if (kind === 2) call.hit = `${round(n - (n / 7200) * next() * 1.2, 4)}f`;
    else if (kind === 3) call.fade = next() < 0.5 ? `${pick([1, 2, 30, 300, 9000])}f` : String(round(0.05 + next() * 31, 2));
    else if (kind === 4) call.length = `${round(next() * 0.003, 5)}f`;
    else {
      if (next() < 0.6) call.hit = next() < 0.5 ? `${count()}f` : String(secs());
      if (next() < 0.4) call.fade = next() < 0.5 ? `${count()}f` : String(round(next() * 32, 2));
      if (next() < 0.3) call.drop = `${count()}f`;
    }
    calls.push(call);
  }
  // The four rules, each by a formula of its own here, in check()'s
  // order, with their words; the hit's first rule says the length, as the
  // kit writes it, so its words are those of check() for that length.
  const refusal = (options) => {
    try {
      check(options);
    } catch (err) {
      return err.message;
    }
    return undefined;
  };
  const RULE_TESTS = [
    { times: ["length"], holds: (at) => at.length >= 1 && at.length <= 3600, words: () => "--length takes 1 second to an hour" },
    { times: ["length", "hit"], holds: (at) => at.hit === undefined || (at.hit >= 0 && at.hit <= at.length), words: (at) => (at.length >= 1 && at.length <= 3600 ? refusal({ length: at.length, hit: at.length + 1 }) : `(0 to ${at.length} s)`) },
    { times: ["length", "hit"], holds: (at) => at.hit === undefined || !(at.hit > at.length - 0.5), words: () => HALF },
    { times: ["fade"], holds: (at) => at.fade === undefined || (at.fade >= 0.1 && at.fade <= 30), words: () => "--fade takes 0.1 to 30 seconds" },
  ];
  let refusedAll = 0;
  let ownWords = 0;
  let spent = 0n;
  for (const call of calls) {
    const label = JSON.stringify(call);
    // The call as build leaves it to wait, made here as the run reads it.
    const waiting = { analyze: false, frames: {} };
    const timeOf = {};
    for (const name of ["length", "hit", "fade", "drop"]) {
      if (call[name] === undefined) continue;
      if (/f$/.test(call[name])) {
        waiting.frames[name] = call[name];
        timeOf[name] = { n: parseTime(`--${name}`, call[name], 1) };
      } else {
        waiting[name] = parseTime(`--${name}`, call[name], 30);
        timeOf[name] = { s: waiting[name] };
      }
    }
    if (!Object.keys(waiting.frames).length) continue;
    const before = process.threadCpuUsage();
    let said;
    try {
      build(readObject({ ...WAITS, ...call }));
    } catch (err) {
      said = err.message;
    }
    const used = process.threadCpuUsage(before);
    spent += BigInt(used.user + used.system);
    // The rates the run is held at: the ~900, and each edge of each rule's
    // own rates as read to the thousandth, with the two rates before it and
    // the two after.
    const edges = ruleRates(timeOf).flatMap((range) => (range ? range : [])).filter((edge) => edge > 0 && Number.isFinite(edge));
    const rates = [...new Set([...RATES, ...edges.flatMap((edge) => [-2, -1, 0, 1, 2].map((step) => (Math.round(edge * 1000) + step) / 1000))])].filter((rate) => rate >= 0.001 && Number.isFinite(rate));
    const known = rates.map((rate) => atRate(waiting, rate));
    const runs = known.map((at) => refusal(at) === undefined);
    // The rules here say what check() says, rate by rate.
    const here = known.map((at) => RULE_TESTS.every((rule) => rule.holds(at)));
    assert.ok(here.every((takes, at) => takes === runs[at]), `${label}: the rules here and check() differ`);
    assert.equal(said === undefined, runs.includes(true), `${label}: build ${said === undefined ? "took it" : `said ${said}`}`);
    if (said === undefined) continue;
    refusedAll += 1;
    const first = RULE_TESTS.find((rule) => {
      const words = new Set(known.map((at) => (rule.holds(at) ? "" : rule.words(at))));
      return words.size === 1 && !words.has("");
    });
    if (first) {
      assert.equal(said, first.words(known[0]), label);
      continue;
    }
    ownWords += 1;
    const named = /^No frame rate fits (.+) together$/.exec(said);
    assert.ok(named, `${label}: ${said}`);
    const listed = named[1].split(/, | and /).map((item) => /^--(\w+) (.+)$/.exec(item));
    for (const [, name, value] of listed) assert.equal(value, String(call[name]).trim(), label);
    const fits = (names) => known.some((at) => RULE_TESTS.every((rule) => !rule.times.every((name) => names.includes(name)) || rule.holds(at)));
    const names = listed.map(([, name]) => name);
    assert.ok(!fits(names), `${label}: ${said}`);
    for (const without of names) assert.ok(fits(names.filter((name) => name !== without)), `${label}: ${said} names more than the fewest`);
  }
  t.diagnostic(`${calls.length} calls: ${refusedAll} refused by build, ${ownWords} of them in musicfit's own words; build's thread time ${Number(spent) / 1000} ms in all`);
  assert.ok(refusedAll > 300 && ownWords > 50, `${refusedAll} refused, ${ownWords} in musicfit's own words`);
  // The work: at most 2 ms of the thread's own time a call on average,
  // where the sample takes about 0.2 s in all here.
  assert.ok(spent < BigInt(calls.length) * 2000n, `${Number(spent) / 1000} ms for ${calls.length} calls`);
});

// A test picture of `seconds` at `fps`, with no sound of its own.
function picture(name, fps, seconds = 12) {
  const file = path.join(dir, name);
  const run = spawnSync(FFMPEG, ["-hide_banner", "-nostdin", "-v", "error", "-y", "-f", "lavfi", "-i", `testsrc2=s=160x96:r=${fps}:d=${seconds}`, "-c:v", "mpeg4", "-q:v", "6", file], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  return file;
}

test("a time in frames judged against the video's own rate is taken by build and judged once the video is read: --hit 290f beside --length 12 is refused under a picture of 25 fps, where it falls 0.4 s before the end, and taken under one of 30 fps, where it falls at 9.67 s; and beside --length 300f it fits under 20 fps, the highest rate at which it leaves half a second", () => {
  const { file } = fixture("house");
  const at25 = picture("rate-25.mp4", 25);
  const at30 = picture("rate-30.mp4", 30);
  const call = (video, out) => ({ track: file, length: "12", hit: "290f", video, out: path.join(dir, out) });
  for (const video of [at25, at30]) {
    const options = build(readObject(call(video, "taken")));
    assert.deepEqual([options.frames, options.hit, options.length], [{ hit: "290f" }, undefined, 12]);
    assert.deepEqual(parse(argvOf(call(video, "taken"))), options);
  }
  // Under 25 fps the run reads the video, then refuses the hit with exit
  // 2, so a --params-once file is gone by then and the refusal says so.
  const said = "--hit has to leave at least half a second after it, or the drop is not heard";
  const job = write("rate-25.json", call(at25, "rate-25"));
  const once = kit(["--params-once", job]);
  assert.equal(once.status, 2, once.stderr);
  assert.equal(once.stderr, `musicfit: ${said}, and ${cut(job)} was removed\n`);
  assert.ok(!fs.existsSync(job));
  const flags = kit(argvOf(call(at25, "rate-25-flags")));
  assert.equal(flags.status, 2, flags.stderr);
  assert.ok(flags.stderr.startsWith(`musicfit: ${said}\n\nUsage: musicfit <track>`), flags.stderr.slice(0, 300));
  // The video is read before the hit is judged: one that is not there is
  // refused as that.
  const missing = path.join(dir, "rate-none.mp4");
  const unread = kit(["--params", "-"], { input: JSON.stringify(call(missing, "rate-none")) });
  assert.equal(unread.status, 1, unread.stderr);
  assert.equal(unread.stderr, `musicfit: Cannot read ${cut(missing)}: no such file\n`);
  // Under 30 fps the same call is a fit whose hit lands on frame 290.
  const taken = kit(["--params", "-"], { input: JSON.stringify({ ...call(at30, "rate-30"), json: true }) });
  assert.equal(taken.status, 0, taken.stderr);
  const cues = JSON.parse(taken.stdout);
  assert.deepEqual([cues.fps, cues.frames, cues.drop.frame, cues.video.fps], [30, 360, 290, 30]);
  // --hit 290f beside --length 300f leaves the drop half a second up to 20
  // fps and no more: under a picture of 20 fps, the edge, it fits, the hit
  // half a second before the end.
  const at20 = picture("rate-20.mp4", 20, 15);
  const edge = kit(["--params", "-"], { input: JSON.stringify({ track: file, length: "300f", hit: "290f", video: at20, out: path.join(dir, "rate-20"), json: true }) });
  assert.equal(edge.status, 0, edge.stderr);
  const atEdge = JSON.parse(edge.stdout);
  assert.deepEqual([atEdge.fps, atEdge.frames, atEdge.drop.frame, atEdge.length - atEdge.drop.time], [20, 300, 290, 0.5]);
});

test("a time the call alone decides is refused before any work beside a time in frames that waits for the video's rate: before the track or the video is looked at, in the words and with the exit code it had once the rate was read, and with a --params-once file left as it was", () => {
  const call = { track: path.join(dir, "order-none.wav"), length: "0.5", hit: "10f", video: path.join(dir, "order-none.mp4") };
  const said = "--length takes 1 second to an hour";
  const flags = kit(argvOf(call));
  assert.equal(flags.status, 2, flags.stderr);
  assert.ok(flags.stderr.startsWith(`musicfit: ${said}\n\nUsage: musicfit <track>`), flags.stderr.slice(0, 300));
  const stdin = kit(["--params", "-"], { input: JSON.stringify({ ...call, json: true }) });
  assert.equal(stdin.status, 2, stdin.stderr);
  assert.equal(stdin.stderr, `musicfit: ${said}\n`);
  assert.equal(stdin.stdout, `${JSON.stringify({ ok: false, error: said })}\n`);
  const job = write("order-once.json", call);
  const once = kit(["--params-once", job]);
  assert.equal(once.status, 2, once.stderr);
  assert.equal(once.stderr, `musicfit: ${said}, and ${cut(job)} was left as it was\n`);
  assert.ok(fs.existsSync(job));
});

test("the refusal of a --hit past the --length writes the length to the thousandth, as musicfit writes a length it offers: 2402.402 s for 72000f at 29.97 fps, where it wrote each digit JavaScript gives, and a length of fewer places as it was", () => {
  const past = (length) => `--hit has to fall inside --length (0 to ${length} s)`;
  // In build, a --length in frames at --fps 29.97, through both readers.
  refuses({ track: "/abs/song.mp3", length: "72000f", fps: "29.97", hit: "2500" }, past("2402.402"));
  // Once main() has read a video's rate of 29.97 fps.
  const waiting = build(readObject({ ...WAITS, length: "72000f", hit: "2500" }));
  assert.throws(() => check(atRate(waiting, 29.97)), { message: past("2402.402") });
  for (const [length, shown] of [["30", "30"], ["29.333", "29.333"], ["12.3456", "12.346"], ["1:05.5", "65.5"]]) refuses({ track: "/abs/song.mp3", length, hit: "3600" }, past(shown));
  // On the command line, with its exit code and the usage after it.
  const run = kit(["/abs/song.mp3", "--length", "72000f", "--fps", "29.97", "--hit", "2500"]);
  assert.equal(run.status, 2, run.stderr);
  assert.ok(run.stderr.startsWith(`musicfit: ${past("2402.402")}\n\nUsage: musicfit <track>`), run.stderr.slice(0, 200));
});

test("SKILL.md tells the refusal of times no frame rate fits as build gives it: its quote is build's own words for the times it names, which fps alone never makes fit, and with the composition's rate as fps build names one of them that does not fit there", () => {
  const skill = fs.readFileSync(path.join(__dirname, "..", "skills", "musicfit", "SKILL.md"), "utf8").replace(/\s+/g, " ");
  const quoted = /"(No frame rate fits [^"]+ together)" means that with a video and no `fps`, no frame rate a video can have takes the times it names together, as given, so no video would: change one of those times to what the user means\. `fps` alone does not help, but with the composition's rate as `fps` the times in frames count at that rate, and the refusal then names one that does not fit there\./.exec(skill);
  assert.ok(quoted, "SKILL.md's line on times no frame rate fits");
  const times = Object.fromEntries([...quoted[1].matchAll(/--(\w+) (\S+)/g)].map(([, name, value]) => [name, value]));
  assert.ok(Object.keys(times).length >= 2, quoted[1]);
  refuses({ ...WAITS, ...times }, quoted[1]);
  for (const fps of [1, 10, 23.976, 25, 30, 60, 240]) {
    let said = "";
    try {
      build(readObject({ ...WAITS, ...times, fps }));
    } catch (err) {
      said = err.message;
    }
    const named = /^--(\w+) /.exec(said);
    assert.ok(named && Object.hasOwn(times, named[1]), `at ${fps} fps: ${said || "taken"}`);
  }
});
