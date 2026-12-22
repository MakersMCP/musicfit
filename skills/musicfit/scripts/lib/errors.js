"use strict";

// A wrong argument, as the command line or the parameters give one. The
// command line exits with 2 for it, as it does for every wrong argument
// found before any work.

class ArgumentError extends Error {
  constructor(message) {
    super(message);
    this.name = "ArgumentError";
    this.exitCode = 2;
  }
}

// What a file is that is no regular file, in words: a named pipe, a
// socket or a device. null for a regular file or a folder.
function notFile(stat) {
  if (stat.isFile() || stat.isDirectory()) return null;
  return stat.isFIFO() ? "a named pipe" : stat.isSocket() ? "a socket" : stat.isCharacterDevice() || stat.isBlockDevice() ? "a device" : "no regular file";
}

// The errors that say the system is short of something to start a program
// or to open a file with, not that ffmpeg or the file is wrong: what it is
// short of, and what to do.
const SHORT = {
  EMFILE: "too many open files. Raise the limit on open files (ulimit -n) and run it again",
  ENFILE: "the system has too many files open. Run it again once fewer are",
  EAGAIN: "the system starts no more processes for now. Run it again once fewer are running",
  ENOMEM: "not enough memory. Free some and run it again",
  E2BIG: "its environment is too large. Run it with fewer or shorter environment variables",
};

module.exports = { ArgumentError, notFile, SHORT };
