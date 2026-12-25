"use strict";

// Reading tracks whose tempo, bar lines, drop and ending are known, since
// test/synth.js made them.

const assert = require("node:assert/strict");
const test = require("node:test");
const { decode } = require("../skills/musicfit/scripts/lib/audio");
const { analyze } = require("../skills/musicfit/scripts/lib/analyze");
const { fixture, matched } = require("./helpers");
const { random } = require("./synth");

async function read(name, options) {
  const { file, truth } = fixture(name);
  return { a: analyze(await decode(file, { rate: 24000, channels: 1 }), options), truth };
}

const bpmNear = (found, want, within = 0.005) => Math.abs(found / want - 1) <= within;

test("four on the floor at 124: the beats, the bar lines, the drop and the final hit", async () => {
  const { a, truth } = await read("house");
  assert.equal(a.mode, "bars");
  assert.ok(bpmNear(a.tempo.bpm, 124), `tempo ${a.tempo.bpm}`);
  assert.ok(a.tempo.steady);
  assert.ok(matched(truth.beats, a.beats, 0.03) >= 0.95);
  assert.ok(matched(truth.downbeats, a.bars.map((b) => b.start), 0.03) >= 0.95);
  assert.ok(Math.abs(a.drop.time - truth.drop) < 0.05, `drop at ${a.drop.time}, not ${truth.drop}`);
  assert.equal(a.ending.kind, "hit");
  assert.ok(Math.abs(a.ending.hit - truth.finalHit) < 0.05);
});

test("swung boom bap at 86 that fades out", async () => {
  const { a, truth } = await read("lofi");
  assert.ok(bpmNear(a.tempo.bpm, 86), `tempo ${a.tempo.bpm}`);
  assert.ok(matched(truth.downbeats, a.bars.map((b) => b.start), 0.035) >= 0.9);
  assert.equal(a.ending.kind, "fade");
  // The bars that fade out are not offered as material.
  assert.ok(a.ending.fadedFrom < a.bars.length);
});

test("a piano in eighths at 72 is read at 72 and its bars are found, not at the eighth notes", async () => {
  const { a, truth } = await read("cinematic");
  assert.ok(bpmNear(a.tempo.bpm, 72), `tempo ${a.tempo.bpm}`);
  assert.ok(matched(truth.downbeats, a.bars.map((b) => b.start), 0.03) >= 0.9);
  assert.ok(Math.abs(a.drop.time - truth.drop) < 0.05);
});

test("three beats to a bar is found, and so are its bar lines", async () => {
  const { a, truth } = await read("waltz");
  assert.equal(a.meter, 3);
  assert.ok(bpmNear(a.tempo.bpm, 150), `tempo ${a.tempo.bpm}`);
  assert.ok(matched(truth.downbeats, a.bars.map((b) => b.start), 0.03) >= 0.9);
});

test("bar lines run on through an intro with no drums, and the drop is the bar the groove starts", async () => {
  const { a, truth } = await read("padIntro");
  assert.ok(bpmNear(a.tempo.bpm, 118), `tempo ${a.tempo.bpm}`);
  assert.equal(a.start.firstBar, 0);
  assert.ok(matched(truth.downbeats, a.bars.map((b) => b.start), 0.03) >= 0.95);
  assert.ok(Math.abs(a.drop.time - truth.drop) < 0.05, `drop at ${a.drop.time}, not ${truth.drop}`);
});

test("boom bap whose snare shows mostly up high, under chords on 1 and 3, is read at its own tempo", async () => {
  const { a, truth } = await read("boomBap");
  assert.ok(bpmNear(a.tempo.bpm, 90), `tempo ${a.tempo.bpm}`);
  assert.equal(a.meter, 4);
  assert.ok(matched(truth.beats.filter((t) => t > 3), a.beats, 0.035) >= 0.95, "the beats are not on the grid");
});

test("a band that plays on to the end of the last beat and stops still ends on its own last hit", async () => {
  const { a, truth } = await read("stop");
  assert.equal(a.ending.kind, "hit");
  assert.ok(Math.abs(a.ending.hit - truth.finalHit) < 0.05, `last hit at ${a.ending.hit}, not ${truth.finalHit}`);
});

test("claps on every off-beat over a kick on every beat: the tempo is the kick's, and so are the beats", async () => {
  for (const [name, bpm] of [["offbeat", 120], ["offbeat118", 118]]) {
    const { a, truth } = await read(name);
    assert.ok(bpmNear(a.tempo.bpm, bpm), `${name}: tempo ${a.tempo.bpm}`);
    assert.ok(matched(truth.beats.filter((t) => t > 8), a.beats, 0.03) >= 0.95, `${name}: the beats are not on the kicks`);
  }
});

test("a steady tempo stays steady when a syncopated part pulls a few tracked beats off the grid", async () => {
  const { a, truth } = await read("tresillo");
  assert.ok(a.tempo.steady, a.warnings.join(" | "));
  assert.ok(bpmNear(a.tempo.bpm, 104), `tempo ${a.tempo.bpm}`);
  assert.ok(matched(truth.beats, a.beats, 0.02) >= 0.98, "the beats are not on the grid");
});

test("a wandering tempo is followed beat by beat, with a warning", async () => {
  const { a, truth } = await read("drift");
  assert.equal(a.tempo.steady, false);
  assert.ok(a.warnings.some((w) => /tempo wanders/.test(w)));
  assert.ok(matched(truth.downbeats, a.bars.map((b) => b.start), 0.04) >= 0.85);
});

test("with no pulse at all it falls back to cuts by energy, and says so", async () => {
  const { a } = await read("ambient");
  assert.equal(a.mode, "energy");
  assert.ok(a.warnings.some((w) => /energy instead of bar lines/.test(w)));
  assert.ok(a.bars.length > 10);
});

// Sounds as analyze() takes them, `seconds` long, from their level at a time.
const RATE = 24000;
const sound = (level, seconds = 30) => Float32Array.from({ length: seconds * RATE }, (_, i) => Math.round(level(i / RATE) * 32767) / 32768);
const sine = (freq, t) => Math.sin(2 * Math.PI * freq * t);
const chord = (t) => (sine(220, t) + sine(277.18, t) + sine(329.63, t)) / 3;
const rich = (freq, t) => [1, 2, 3, 4, 5, 6, 7, 8].reduce((sum, k) => sum + sine(freq * k, t) / k, 0) / 2.5;
// A kick that glides from `freq` and `over` down to `freq`, `u` seconds after it
// is struck, and dies away by `decay` a second.
const glide = (freq, over, decay, u) => Math.min(1, u / 0.002) * Math.exp(-decay * u) * Math.sin(2 * Math.PI * (freq * u + (over / 30) * (1 - Math.exp(-30 * u))));
const swell = (every, t) => 0.55 - 0.45 * Math.cos((2 * Math.PI * t) / every);

test("a plain tone and a chord that holds or swells have no stroke, so no tempo of theirs is sure", () => {
  const quiet = [
    ...[50, 100, 110, 220].map((freq) => [`a tone of ${freq} Hz`, (t) => 0.3 * sine(freq, t)]),
    ["a quiet tone", (t) => 0.01 * sine(110, t)],
    ["a tone that starts late and stops early", (t) => (t < 1 || t > 13 ? 0 : 0.3 * sine(110, t))],
    ["a chord that holds", (t) => 0.4 * chord(t)],
    ["a chord that swells once", (t) => 0.4 * chord(t) * Math.sin((Math.PI * t) / 14)],
    ...[4, 8].map((every) => [`a chord that swells every ${every} s`, (t) => 0.4 * chord(t) * swell(every, t)]),
    ["a low chord of six notes that swells", (t) => 0.12 * [55, 82.4, 110, 164.8, 220, 261.6].reduce((sum, freq) => sum + sine(freq, t), 0) * swell(6, t)],
    ["a quiet chord that swells", (t) => 0.01 * chord(t) * swell(4, t)],
    ["a quiet chord that holds", (t) => 0.004 * chord(t)],
    // The notes of these beat against each other 21 to 110 times a second, some
    // about as often as the frames come, which shows as a slow ripple in them.
    ["a low chord that holds", (t) => (0.4 * (sine(110, t) + sine(130.81, t) + sine(164.81, t))) / 3],
    ["a chord on G that holds", (t) => (0.4 * (sine(196, t) + sine(246.94, t) + sine(293.66, t))) / 3],
    ["a tone with overtones", (t) => 0.4 * rich(110, t)],
  ];
  for (const [name, level] of quiet) {
    const a = analyze(sound(level, 14));
    assert.deepEqual([a.mode, a.tempo, a.confidence.beat, a.beats], ["energy", null, 0, []], name);
    assert.deepEqual(a.warnings, ["No steady beat found, so the cuts follow the music's energy instead of bar lines."], name);
  }
  // A tempo the user gives stands.
  assert.ok(bpmNear(analyze(sound((t) => 0.3 * sine(110, t)), { bpm: 100 }).tempo.bpm, 100));
});

test("strokes over the same tone and the same chord are a beat, soft ones too, and so are notes that come in softly and music at a hundredth of its level", async () => {
  // A soft kick on every beat at 100, `level` high.
  const kick = (level, t) => level * Math.exp(-18 * (t % 0.6)) * sine(50, t % 0.6);
  for (const [name, level] of [
    ["kicks over a tone", (t) => 0.3 * sine(110, t) + kick(0.3, t)],
    ["soft kicks over a tone", (t) => 0.3 * sine(440, t) + kick(0.03, t)],
    ["kicks over a chord that swells", (t) => 0.4 * chord(t) * swell(4, t) + kick(0.3, t)],
    ["notes that come in softly", (t) => 0.4 * Math.min(1, (t % 0.6) / 0.15, (0.6 - (t % 0.6)) / 0.15) * sine([220, 277, 330, 440][Math.floor(t / 0.6) % 4], t)],
    ["quiet kicks alone", (t) => kick(0.01, t)],
  ]) {
    const a = analyze(sound(level));
    assert.equal(a.mode, "bars", name);
    assert.ok(bpmNear(a.tempo.bpm, 100), `${name}: ${a.tempo.bpm}`);
    assert.ok(a.confidence.beat > 0.6, `${name}: ${a.confidence.beat}`);
  }
  for (const [name, bpm] of [["house", 124], ["padIntro", 118]]) {
    const samples = await decode(fixture(name).file, { rate: RATE, channels: 1 });
    const a = analyze(samples.map((v) => v * 0.01));
    assert.equal(a.mode, "bars", name);
    assert.ok(bpmNear(a.tempo.bpm, bpm), `${name}: ${a.tempo.bpm}`);
  }
});

test("a kick over a bass as loud as itself, bass notes that come in slowly, a hat far under a chord, a throb and even sixteenths are a beat", () => {
  // `u` is how many seconds of the beat are over.
  const drop = (freq, u) => Math.exp(-18 * u) * sine(freq, u);
  const soft = (freq, u) => Math.min(1, u / 0.015) * Math.exp(-u / 0.08) * sine(freq, u);
  const crackle = random(1);
  const noise = Float32Array.from({ length: RATE }, () => crackle() * 2 - 1);
  const hiss = (u) => Math.exp(-60 * u) * noise[Math.floor(u * RATE)];
  for (const [name, bpm, level] of [
    ["a kick that glides over a held sub bass and a pad", 120, (t, u) => 0.35 * sine(50, t) + 0.15 * rich(110, t) + 0.25 * glide(50, 100, 10, u)],
    ["a kick as loud as the bass of its own pitch under it", 120, (t, u) => 0.35 * sine(55, t) + 0.15 * chord(t) + 0.35 * drop(55, u)],
    ["a kick half as loud as the bass of its own pitch under it", 120, (t, u) => 0.35 * sine(55, t) + 0.15 * chord(t) + 0.15 * drop(55, u)],
    ["a soft kick alone over a tone of its own pitch", 97, (t, u) => 0.4 * sine(50, t) + 0.1 * soft(50, u)],
    ["the same at a hundredth of its level", 97, (t, u) => 0.004 * sine(50, t) + 0.001 * soft(50, u)],
    ["a soft kick 20 dB under a tone just above it", 100, (t, u) => 0.4 * sine(110, t) + 0.04 * soft(60, u)],
    ["bass notes that take 50 ms to come in", 120, (t, u) => 0.2 * rich(110, t) + 0.35 * rich(55, t) * Math.min(1, u / 0.05, (0.5 - u) / 0.05)],
    ["bass notes that take 150 ms to come in", 120, (t, u) => 0.2 * rich(110, t) + 0.35 * rich(55, t) * Math.min(1, u / 0.15, (0.5 - u) / 0.05)],
    ["a hat 36 dB under a chord", 100, (t, u) => 0.4 * chord(t) + 0.006 * hiss(u)],
    ["a pad that throbs", 120, (t) => 0.5 * rich(110, t) * (0.75 - 0.25 * Math.cos(4 * Math.PI * t))],
    ["even sixteenths at 150", 150, (t) => 0.1 * chord(t) + 0.03 * Math.min(1, (t % 0.1) / 0.003) * Math.exp(-(t % 0.1) / 0.03) * sine(1760, t)],
  ]) {
    const a = analyze(sound((t) => level(t, t % (60 / bpm)), 20));
    assert.ok(a.tempo, `${name}: no beat`);
    assert.ok(bpmNear(a.tempo.bpm, bpm), `${name}: ${a.tempo.bpm}`);
    assert.ok(a.beats.length > 20, name);
  }
});

test("drums that play in less than a tenth of a track are its beat, and so are strokes that lie off the beats found", () => {
  const late = analyze(sound((t) => 0.3 * rich(110, t) + (t > 55 ? 0.5 * glide(50, 100, 10, t % 0.5) : 0), 60));
  assert.equal(late.mode, "bars");
  assert.ok(bpmNear(late.tempo.bpm, 120), `tempo ${late.tempo.bpm}`);
  // A kick at 100 over a tone of the pitch it ends on, read at twice its tempo
  // with every beat an eighth of a second beside its strokes.
  const off = analyze(sound((t) => 0.4 * sine(200, t) + 0.4 * glide(200, 400, 1 / 0.12, t % 0.6), 24));
  assert.ok(off.tempo && bpmNear(off.tempo.bpm, 200), `tempo ${off.tempo && off.tempo.bpm}`);
});

test("--bpm sets the tempo when the one found is half or double the real one", async () => {
  const { a } = await read("house", { bpm: 62 });
  assert.ok(bpmNear(a.tempo.bpm, 62, 0.01), `tempo ${a.tempo.bpm}`);
  // Bars at half the tempo are twice as long.
  assert.ok(Math.abs(a.tempo.bar - (4 * 60) / 62) < 0.05);
});

test("a tempo that could be half or double is named, and cuts then go in pairs of bars when it could be slower", async () => {
  const { a } = await read("waltz");
  const half = a.tempo.alternatives.find((x) => x.relation === "half");
  assert.ok(half, "the half tempo is listed");
  if (half.likelihood > 0.5) {
    assert.equal(a.mode, "phrases");
    assert.equal(a.unitBars, 2);
    assert.ok(a.warnings.some((w) => /could also be/.test(w)));
  } else assert.equal(a.unitBars, 1);
});
