"use strict";

// Which players do not take a film, by its file, its codecs and its tag, and the copy that
// they play (players.js). The table there is what the players answered. The test is the same
// in every kit that has that file, as the file is: a change to one is a change to all.

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const LIB = [["skills", require("../package.json").name, "scripts", "lib"], ["src"]].map((at) => path.join(__dirname, "..", ...at, "players.js")).find((file) => fs.existsSync(file));
const { playersOf, steadyIn, commandOf, ownName, copiedWords, COMMAND } = require(LIB);

const MP4 = "mov,mp4,m4a,3gp,3g2,mj2";
const MKV = "matroska,webm";
const of = (facts) => playersOf({ name: "film.mp4", format: MP4, codec: "h264", tag: "avc1", pixFmt: "yuv420p", alpha: false, transfer: "bt709", fields: "progressive", sounds: ["aac"], audioTag: "mp4a", channels: 2, ...facts });

test("H.264 in 4:2:0 with 8 bits, with a sound every player takes or none, is a film for all of them", () => {
  const all = [
    [{}, "H.264 and AAC in an MP4"],
    [{ name: "clip.MOV" }, "H.264 and AAC in a MOV"],
    [{ sounds: [], audioTag: "", channels: 0 }, "H.264 in an MP4"],
    [{ pixFmt: "yuvj420p" }, "H.264 and AAC in an MP4"],
    [{ pixFmt: "gray" }, "H.264 and AAC in an MP4"],
    [{ sounds: ["opus"], audioTag: "Opus" }, "H.264 and Opus in an MP4"],
    [{ sounds: ["flac"], audioTag: "fLaC" }, "H.264 and FLAC in an MP4"],
    [{ name: "film.mov", sounds: ["pcm_s16le"], audioTag: "sowt" }, "H.264 and PCM in a MOV"],
    [{ name: "film.mov", sounds: ["mp3"], audioTag: ".mp3" }, "H.264 and MP3 in a MOV"],
  ];
  for (const [facts, what] of all) assert.deepEqual(of(facts), { what, not: [], copy: null, makes: "" }, what);
});

test("who does not take a film is named by what is in it", () => {
  const apple = "QuickTime Player, Safari and an iPhone";
  const photos = "QuickTime Player and an iPhone's Photos";
  const hevc = "Chrome and Windows' own player show no picture where the computer has no decoder for HEVC";
  const cases = [
    [{ pixFmt: "yuv444p" }, "H.264 in 4:4:4 and AAC in an MP4", ["Windows' own player shows no picture"]],
    [{ pixFmt: "yuv420p10le" }, "H.264 in 10 bits and AAC in an MP4", ["Windows' own player shows no picture"]],
    [{ pixFmt: "yuv422p10le" }, "H.264 in 4:2:2 with 10 bits and AAC in an MP4", ["Windows' own player shows no picture"]],
    // Of an RGB, Chrome shows a VP9's colors right.
    [{ pixFmt: "gbrp" }, "H.264 in RGB and AAC in an MP4", ["Windows' own player shows no picture", "Chrome shows its colors wrong"]],
    [{ name: "film.mkv", format: MKV, pixFmt: "gbrp" }, "H.264 in RGB and AAC in an MKV", [`${apple} do not open it`, "Windows' own player shows no picture", "Chrome shows its colors wrong"]],
    [{ codec: "vp9", tag: "vp09", pixFmt: "gbrp" }, "VP9 in RGB and AAC in an MP4", [`${photos} do not open it`, "Windows' own player shows no picture"]],
    [{ codec: "hevc", tag: "hvc1", pixFmt: "yuv420p10le" }, "HEVC and AAC in an MP4", [hevc]],
    [{ codec: "hevc", tag: "hev1" }, "HEVC and AAC in an MP4", [`${apple} do not open it, for its tag, hev1`, hevc]],
    [{ codec: "vp9", tag: "vp09" }, "VP9 and AAC in an MP4", [`${photos} do not open it`]],
    [{ codec: "vp9", tag: "vp09", pixFmt: "yuv420p10le" }, "VP9 in 10 bits and AAC in an MP4", [`${photos} do not open it`, "Windows' own player shows no picture"]],
    [{ codec: "av1", tag: "av01" }, "AV1 and AAC in an MP4", [`${apple} show a picture only where the device has a decoder for AV1`]],
    [{ codec: "mpeg4", tag: "mp4v" }, "MPEG-4 and AAC in an MP4", ["Chrome shows no picture"]],
    [{ codec: "prores", tag: "apcn", name: "film.mov", sounds: ["pcm_s16le"], audioTag: "sowt" }, "ProRes and PCM in a MOV", ["Chrome and Windows' own player show no picture"]],
    [{ codec: "dvvideo", tag: "dvcp", name: "tape.mov", sounds: ["pcm_s16be"], audioTag: "twos" }, "DV and PCM in a MOV", ["Chrome and Windows' own player show no picture"]],
    [{ codec: "ffv1", tag: "FFV1" }, "FFV1 and AAC in an MP4", ["most players show no picture"]],
    [{ codec: "png", tag: "mp4v" }, "PNG and AAC in an MP4", ["most players show no picture"]],
    [{ codec: "", tag: "" }, "a picture of no known kind and AAC in an MP4", ["most players show no picture"]],
    [{ sounds: ["mp3"] }, "H.264 and MP3 in an MP4", [`${apple} play it without its sound`]],
    [{ sounds: ["dts"] }, "H.264 and DTS in an MP4", ["QuickTime Player, browsers and an iPhone play it without its sound"]],
    [{ sounds: ["ac3"], audioTag: "ac-3" }, "H.264 and AC-3 in an MP4", ["Chrome plays it without its sound"]],
    [{ sounds: ["alac"], audioTag: "alac" }, "H.264 and ALAC in an MP4", ["Chrome and Windows' own player play it without its sound"]],
    [{ codec: "mpeg4", tag: "mp4v", sounds: ["mp3"] }, "MPEG-4 and MP3 in an MP4", ["Chrome shows no picture", `${apple} play it without its sound`]],
    // A kind of PCM Chrome does not play, and sounds nobody was asked about one by one.
    [{ name: "film.mov", sounds: ["pcm_f32be"], audioTag: "fl32" }, "H.264 and PCM in a MOV", ["Chrome plays it without its sound"]],
    [{ name: "film.mov", sounds: ["pcm_s8"], audioTag: "sowt" }, "H.264 and PCM in a MOV", ["Chrome plays it without its sound"]],
    [{ sounds: ["truehd"], audioTag: "mlpa" }, "H.264 and truehd in an MP4", ["some players play it without its sound"]],
    // Whoever does not open the file is not told what else is in it, and who opens it is.
    [{ name: "film.mkv", format: MKV, sounds: ["mp3"] }, "H.264 and MP3 in an MKV", [`${apple} do not open it`]],
    [{ name: "film.mkv", format: MKV, sounds: ["mp3"], pixFmt: "yuv444p" }, "H.264 in 4:4:4 and MP3 in an MKV", [`${apple} do not open it`, "Windows' own player shows no picture"]],
    [{ name: "film.mkv", format: MKV, sounds: ["ac3"] }, "H.264 and AC-3 in an MKV", [`${apple} do not open it`, "Chrome plays it without its sound"]],
    [{ name: "film.mkv", format: MKV, sounds: ["pcm_f64le"] }, "H.264 and PCM in an MKV", [`${apple} do not open it`, "Chrome plays it without its sound"]],
    [{ name: "film.mkv", format: MKV, codec: "mpeg2video", sounds: ["mp2"] }, "MPEG-2 and MP2 in an MKV", [`${apple} do not open it`, "Chrome shows no picture", "Chrome plays it without its sound"]],
    [{ name: "film.mkv", format: MKV, codec: "ffv1", sounds: ["flac"] }, "FFV1 and FLAC in an MKV", [`${apple} do not open it`, "Chrome and Windows' own player show no picture"]],
    [{ name: "film.webm", format: MKV, codec: "vp9", pixFmt: "yuv420p10le", sounds: ["opus"] }, "VP9 in 10 bits and Opus in a WebM", [`${photos} do not open it`, "Windows' own player shows no picture"]],
    [{ name: "film.webm", format: MKV, codec: "av1", sounds: ["opus"] }, "AV1 and Opus in a WebM", [`${photos} do not open it, and Safari shows a picture only where the device has a decoder for AV1`]],
    [{ name: "film.ogv", format: "ogg", codec: "theora", sounds: ["vorbis"] }, "Theora and Vorbis in an Ogg file", ["QuickTime Player, Safari, an iPhone and Windows' own player do not open it", "Chrome shows no picture"]],
    [{ name: "film.mkv", format: MKV, codec: "vp9", sounds: ["opus"] }, "VP9 and Opus in an MKV", [`${photos} do not open it`]],
    [{ name: "film.webm", format: MKV, codec: "vp9", sounds: ["opus"] }, "VP9 and Opus in a WebM", [`${photos} do not open it`]],
    [{ name: "film.ts", format: "mpegts" }, "H.264 and AAC in an MPEG-TS", ["Chrome does not open it"]],
    [{ name: "film.ts", format: "mpegts", codec: "hevc", tag: "[36][0][0][0]" }, "HEVC and AAC in an MPEG-TS", [`Chrome does not open it, and ${apple} show no picture of an HEVC there`, hevc]],
    // But of HEVC, which the copy keeps.
    [{ name: "film.mkv", format: MKV, codec: "hevc", tag: "[0][0][0][0]" }, "HEVC and AAC in an MKV", [`${apple} do not open it`, hevc]],
    [{ name: "film.avi", format: "avi", sounds: ["mp3"] }, "H.264 and MP3 in an AVI", ["QuickTime Player, browsers and an iPhone do not open it"]],
    [{ name: "film.avi", format: "avi", codec: "mjpeg", sounds: ["pcm_s16le"] }, "motion JPEG and PCM in an AVI", [`Chrome does not open it, and ${photos} show no picture`]],
    [{ name: "film.mxf", format: "mxf", codec: "mpeg2video", sounds: ["pcm_s16le"] }, "MPEG-2 and PCM in a file of another kind", ["many players do not open it"]],
  ];
  for (const [facts, what, not] of cases) {
    const found = of(facts);
    assert.deepEqual([found.what, found.not], [what, not], what);
    assert.ok(found.copy, what);
    const kept = facts.codec === "hevc" && facts.tag !== "hvc1";
    assert.equal(found.makes, kept ? `a copy ${apple} open` : "a copy that plays there", what);
  }
});

test("a copy keeps what the players take, and none is named where H.264 would spoil the picture", () => {
  const made = (facts) => (of(facts).copy || ["none"]).join(" ").replace(/ ?-movflags \+faststart$/, "");
  const again = "-vf crop=trunc(iw/2)*2:trunc(ih/2)*2 -c:v libx264 -crf 18 -pix_fmt yuv420p";
  const aac = "-c:a aac -aac_coder twoloop -b:a 192k";
  assert.equal(made({ codec: "hevc", tag: "hev1" }), "-c:v copy -tag:v hvc1 -c:a copy");
  assert.equal(made({ codec: "hevc", tag: "[0][0][0][0]", name: "a.mkv", format: MKV, transfer: "arib-std-b67" }), "-c:v copy -tag:v hvc1 -c:a copy");
  assert.equal(made({ codec: "hevc", tag: "hvc1" }), `${again} -c:a copy`);
  assert.equal(made({ sounds: ["mp3"] }), `-c:v copy ${aac}`);
  assert.equal(made({ sounds: ["ac3"], channels: 6 }), `-c:v copy ${aac} -ac 2`);
  assert.equal(made({ name: "a.mkv", format: MKV }), "-c:v copy -c:a copy");
  // An AVI does not say when a frame is shown, so none is copied out of one.
  assert.equal(made({ name: "a.avi", format: "avi", sounds: ["mp3"] }), `${again} ${aac}`);
  assert.equal(made({ name: "a.avi", format: "avi", codec: "hevc", tag: "HEVC" }), `${again} -c:a copy`);
  assert.equal(made({ codec: "vp9", sounds: [] }), again);
  assert.equal(made({ codec: "mpeg2video", fields: "tt" }), `-vf bwdif=mode=send_frame:deint=all,${again.slice(4)} -c:a copy`);
  assert.equal(made({ name: "tape.mov", codec: "dvvideo", tag: "dvcp", fields: "unknown", sounds: ["pcm_s16be"] }), `-vf bwdif=mode=send_frame:deint=interlaced,${again.slice(4)} ${aac}`);
  // Frames at uneven times get places enough, and a last one that stands by the file's length
  // alone stands in the copy.
  assert.equal(made({ codec: "vp9", even: false }), `-vf fps=60,${again.slice(4)} -c:a copy`);
  assert.equal(made({ codec: "vp9", even: false, until: 18.5001, sounds: [] }), `-vf tpad=stop=-1:stop_mode=clone,fps=60,${again.slice(4)} -t 18.500`);
  assert.equal(made({ codec: "vp9", until: 18.5 }), `-vf tpad=stop=-1:stop_mode=clone,${again.slice(4)} -c:a copy -t 18.500`);
  assert.equal(made({ codec: "hevc", tag: "hev1", even: false, until: 18.5 }), "-c:v copy -tag:v hvc1 -c:a copy");
  // One of which the file does not say how long it stands is lost in a copy as it is stored.
  assert.equal(made({ name: "a.mkv", format: MKV, even: false, lasts: false, until: 18.5 }), `-vf tpad=stop=-1:stop_mode=clone,fps=60,${again.slice(4)} -c:a copy -t 18.500`);
  assert.equal(made({ name: "a.mkv", format: MKV, codec: "hevc", transfer: "smpte2084", even: false, lasts: false, until: 18.5 }), "-c:v copy -tag:v hvc1 -c:a copy");
  // An RGB picture and a JPEG's get the matrix a player reads them by, and say so.
  const plain = "-vf crop=trunc(iw/2)*2:trunc(ih/2)*2,scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,setparams=range=tv:color_primaries=bt709:color_trc=bt709:colorspace=bt709 -c:v libx264 -crf 18 -pix_fmt yuv420p -c:a copy";
  for (const facts of [{ codec: "png", pixFmt: "rgb24" }, { codec: "vp9", pixFmt: "gbrp" }, { codec: "h264", pixFmt: "gbrp" }, { codec: "mjpeg", pixFmt: "yuvj420p" }]) assert.equal(made(facts), plain);
  // Every sound of several, and of those with one ffmpeg cannot read, whether or not it has a
  // name for it, the first it can. Of several pictures the first.
  assert.equal(made({ codec: "mpeg4", sounds: ["aac", "aac"] }), `-map 0:V:0 -map 0:a ${again} -c:a copy`);
  assert.equal(made({ codec: "mpeg4", sounds: ["aac", "mp3"] }), `-map 0:V:0 -map 0:a ${again} ${aac}`);
  assert.equal(made({ codec: "hevc", tag: "hev1", sounds: ["aac", ""] }), "-map 0:V:0 -map 0:a:0 -c:v copy -tag:v hvc1 -c:a copy");
  assert.equal(made({ codec: "mpeg4", sounds: ["aac", "apple_apac"] }), `-map 0:V:0 -map 0:a:0 ${again} -c:a copy`);
  assert.equal(made({ codec: "mpeg4", sounds: ["ac4", "mp3"] }), `-map 0:V:0 -map 0:a:1 ${again} ${aac}`);
  for (const sounds of [[""], ["ac4"], ["mpegh_3d_audio", "apple_apac"]]) assert.equal(made({ codec: "mpeg4", sounds }), "none");
  assert.equal(made({ codec: "mpeg4", pictures: 2 }), `-map 0:V:0 -map 0:a ${again} -c:a copy`);
  assert.equal(made({ codec: "mpeg4", pictures: 2, sounds: [] }), `-map 0:V:0 ${again}`);
  for (const facts of [{ codec: "hevc", tag: "hvc1", transfer: "smpte2084" }, { codec: "vp9", transfer: "arib-std-b67" }, { codec: "prores", pixFmt: "yuva444p10le" }, { codec: "png", pixFmt: "rgba" }, { name: "a.webm", format: MKV, codec: "vp9", alpha: true }]) assert.equal(made(facts), "none");
});

test("frames come at a steady rate also in a clock of milliseconds, with some of them left out or out of their order, and a browser's do not", () => {
  const at = (n, time) => Array.from({ length: n }, (_, i) => time(i));
  const ms = (time) => Math.round(1000 * time) / 1000;
  for (const rate of [24000 / 1001, 25, 30000 / 1001, 60, 120]) for (const times of [at(90, (i) => i / rate), at(90, (i) => ms(5 + i / rate)), at(90, (i) => ms((i + 3 * Math.floor(i / 7)) / rate)), at(90, (i) => ((i ^ 1) + 2) / rate)]) assert.equal(steadyIn(times), true, `${rate}: ${times.slice(0, 9).join(" ")}`);
  for (const times of [[], [4], [0, 3], at(9, () => 1).slice(8)]) assert.equal(steadyIn(times), true);
  for (const times of [at(90, (i) => (70 * i + 10 * (i % 3) + 7 * (i % 5)) / 1000), at(90, (i) => ms(i / 30 + (i > 60 ? 0.009 : 0))), [0, 0.04, 0.08, 0.08, 0.12]]) assert.equal(steadyIn(times), false, times.slice(0, 9).join(" "));
});

test("the command names the film, in quotes where it has to be, and calls it film where a shell would act on its name", () => {
  const line = (name) => commandOf(name, ["-vf", "crop=trunc(iw/2)*2:trunc(ih/2)*2", "-c:a", "copy"]);
  const rest = '-vf "crop=trunc(iw/2)*2:trunc(ih/2)*2" -c:a copy';
  // A film of fields keeps its turn as it is stored.
  assert.equal(commandOf("a.mpg", ["-vf", "bwdif=mode=send_frame:deint=all,crop=trunc(iw/2)*2:trunc(ih/2)*2"]), 'ffmpeg -noautorotate -i a.mpg -vf "bwdif=mode=send_frame:deint=all,crop=trunc(iw/2)*2:trunc(ih/2)*2" a-copy.mp4');
  for (const [name, copy] of [["video.mp4", "video-copy.mp4"], ["Take_2.final.webm", "Take_2.final-copy.mp4"], ["\u00e7ekim.MOV", "\u00e7ekim-copy.mp4"], ["\u00e7ekim", "\u00e7ekim-copy.mp4"]]) assert.equal(line(name), `ffmpeg -i ${name} ${rest} ${copy}`);
  // As OBS, a Mac (a narrow blank before AM), a phone and people name their films.
  for (const name of ["2026-12-31 10-00-00.mkv", "Screen Recording 2026-12-31 at 10.00.00\u202fAM.mov", "Emin's film (1).mp4", "[2026] a & b, c+d=e; #1.mp4", "(1).mp4"]) {
    assert.ok(ownName(name), name);
    assert.equal(line(name), `ffmpeg -i "${name}" ${rest} "${path.parse(name).name}-copy.mp4"`);
  }
  for (const [name, called] of [["$(id).mov", "film.mov"], ["-y.mp4", "film.mp4"], ["a`id`.MOV", "film.MOV"], ['a"b.mkv', "film.mkv"], ["50%.mp4", "film.mp4"], ["a!b.mp4", "film.mp4"], ["a\\b.mp4", "film.mp4"], ["a\nb.mp4", "film.mp4"], [".a.mp4", "film.mp4"], ["a\u201db.mp4", "film.mp4"], ["a\u200db", "film"], ["", "film"]]) {
    assert.equal(ownName(name), false, name);
    assert.equal(line(name), `ffmpeg -i ${called} ${rest} film-copy.mp4`, name);
  }
});

test("a kit tells of a picture it copied into its MP4 where players do not take it, and of no HEVC", () => {
  for (const [codec, pixFmt] of [["h264", "yuv420p"], ["h264", "yuvj420p"], ["h264", ""], ["hevc", "yuv420p"], ["hevc", "yuv420p10le"]]) assert.equal(copiedWords("video.mp4", { codec, pixFmt }), "");
  const command = 'ffmpeg -i video.mp4 -vf "crop=trunc(iw/2)*2:trunc(ih/2)*2" -c:v libx264 -crf 18 -pix_fmt yuv420p -c:a copy -movflags +faststart video-copy.mp4';
  assert.equal(copiedWords("video.mp4", { codec: "vp9" }), `video.mp4's picture is VP9, copied as it was: QuickTime Player and an iPhone's Photos do not open it. In its folder, this makes a copy that plays there: ${command}`);
  assert.equal(copiedWords("video.mp4", { codec: "vp9", pixFmt: "yuv420p10le" }), `video.mp4's picture is VP9 in 10 bits, copied as it was: QuickTime Player and an iPhone's Photos do not open it, and Windows' own player shows no picture. In its folder, this makes a copy that plays there: ${command}`);
  assert.equal(copiedWords("mix.mp4", { codec: "mpeg4" }), `mix.mp4's picture is MPEG-4, copied as it was: Chrome shows no picture. In its folder, this makes a copy that plays there: ${command.replaceAll("video", "mix")}`);
  assert.equal(copiedWords("video.mp4", { codec: "av1", transfer: "smpte2084" }), "video.mp4's picture is AV1, copied as it was: QuickTime Player, Safari and an iPhone show a picture only where the device has a decoder for AV1.");
  assert.equal(copiedWords("video.mp4", { codec: "h264", pixFmt: "yuv444p" }), `video.mp4's picture is H.264 in 4:4:4, copied as it was: Windows' own player shows no picture. In its folder, this makes a copy that plays there: ${command}`);
  assert.match(copiedWords("video.mp4", { codec: "png" }), /^video\.mp4's picture is PNG, copied as it was: most players show no picture\. In its folder, this makes/);
  // A report sets the command apart, and never one that holds what would end a line of code.
  for (const picture of [{ codec: "vp9" }, { codec: "vp9", even: false, until: 18.5 }, { codec: "png", pixFmt: "rgb24" }, { codec: "dvvideo" }, { codec: "mpeg2video", fields: "tt" }]) {
    const words = copiedWords("video.mp4", picture);
    const [said, line, rest] = words.split(COMMAND);
    assert.deepEqual([said + line, rest], [words, ""]);
    assert.match(said, /In its folder, this makes a copy that plays there: $/);
    assert.match(line, /^ffmpeg (?:-noautorotate )?-i video\.mp4 .* video-copy\.mp4$/);
  }
  for (const other of ["ffmpeg -i `id`.mp4 out.mp4", "ffmpeg -i a.mp4 b.mp4\n# A heading", "No command"]) assert.deepEqual(other.split(COMMAND), [other]);
});
