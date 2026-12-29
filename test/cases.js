"use strict";

// The command line's cases for the options' bounds and refusals. cli.test.js
// runs them as flags, and params.test.js runs each through both readers, the
// flags and the parameters of --params, for the same exit code and words.

// Wrong arguments, each refused with exit code 2 and these words before any
// file is read. `flagsOnly` are those the parameters give in other words, as
// they name the track once and take no option's value as another option.
const REFUSALS = [
  [[], /^Give one track, for example: /],
  [["", "--length", "10"], /^Give one track, for example: /],
  [["song.mp3"], /^Give --length, the length of your cut, or --analyze to only read the track$/],
  [["song.mp3", "--length"], /^--length needs a value$/],
  [["song.mp3", "--length", "soon"], /^--length takes a time such as 32, 32\.5s, 960f or 1:05, not soon$/],
  [["song.mp3", "--length", "0.5"], /^--length takes 1 second to an hour$/],
  [["song.mp3", "--length", "3601"], /^--length takes 1 second to an hour$/],
  [["song.mp3", "--length", "20", "--hit", "25"], /^--hit has to fall inside --length \(0 to 20 s\)$/],
  [["song.mp3", "--length", "30", "--hit", "29.6"], /^--hit has to leave at least half a second after it, or the drop is not heard$/],
  [["song.mp3", "--length", "30", "--drop", "1:123"], /^--drop takes a time such as 32, 32\.5s, 960f or 1:05, not 1:123$/],
  [["song.mp3", "--length", "30", "--fade", "31"], /^--fade takes 0\.1 to 30 seconds$/],
  [["song.mp3", "--length", "30", "--fps", "0"], /^--fps takes a frame rate such as 30, 29\.97 or 30000\/1001, not 0$/],
  [["song.mp3", "--length", "30", "--fps", " 30"], /^--fps takes a frame rate such as 30, 29\.97 or 30000\/1001, not {2}30$/],
  [["song.mp3", "--length", "30", "--duck", "41"], /^--duck takes 0 to 40 dB$/],
  [["song.mp3", "--length", "30", "--lufs", "0"], /^--lufs takes -40 to -5, for example -14 or -16$/],
  [["song.mp3", "--length", "30", "--bpm", "39"], /^--bpm takes 40 to 250$/],
  [["song.mp3", "--length", "30", "--meter", "5"], /^--meter takes 3 or 4 \(also 2 or 6\)$/],
  [["song.mp3", "--length", "30", "--end", "never"], /^--end takes auto, natural or fade$/],
  [["song.mp3", "--length", "12", "--video", "film.mp4", "--video-sound", "loud"], /^--video-sound takes keep, voice or drop$/],
  [["song.mp3", "--length", "12", "--video-sound", "drop"], /^--video-sound goes with --video$/],
  [["song.mp3", "--analyze", "--video", "film.mp4"], /^--video lays a fit under a video and --analyze only reads the track: give one of them$/],
  [["song.mp3", "--length", "30", "--wat"], /^Unknown option: --wat$/],
  // By its name alone, as what follows can hold a password.
  [["song.mp3", "--length", "30", "--wat=//ada:word@files.example/x"], /^Unknown option: --wat$/],
  [["a.mp3", "b.mp3", "--length", "10"], /^Give one track, for example: /, "flagsOnly"],
];

// Numbers as people do not write them, each refused in its flag's words.
const NOT_NUMBERS = [" ", "0x10", "1e1", "-1e1", "Infinity", "12abc"];
const NUMBER_FLAGS = [["--duck", /^--duck takes 0 to 40 dB$/], ["--lufs", /^--lufs takes -40 to -5/], ["--bpm", /^--bpm takes 40 to 250$/], ["--meter", /^--meter takes 3 or 4/]];

// Every number at its bounds, and the other forms each flag takes, taken
// after `song.mp3 --length 30`.
const BOUNDS = [["--lufs", "-40"], ["--lufs", "-5"], ["--duck", "0"], ["--duck", "40"], ["--duck", "-12"], ["--duck", "+7.5"], ["--bpm", "40"], ["--bpm", "250"], ["--fps", "1"], ["--fps", "240"], ["--fps", "30000/1001"], ["--fade", "0.1"], ["--fade", "30"], ["--meter", "2"], ["--meter", "6/8"], ["--hit", "29.5"], ["--hit", "0"], ["--hit", "0:29.5"], ["--drop", "960f"], ["--end", "Natural"], ["--length", "3600"], ["--length", " 1 "]];

module.exports = { REFUSALS, NOT_NUMBERS, NUMBER_FLAGS, BOUNDS };
