<img src=".github/assets/icon.svg" alt="" width="72" height="72">

# musicfit

Fit a music track to a video cut. musicfit makes the track exactly as long as the video by cutting or looping whole bars, lands its drop on the second you pick, ends it on a beat, ducks it under a voice and sets its loudness. Give it the video too and it lays the track under it.

```json
{"track": "track.mp3", "length": 32, "hit": 27.5, "fps": 30}
```

```bash
npx musicfit@latest --params-once job.json
```

The parameters go as one JSON object in a file, here job.json, which `--params-once` reads and, once musicfit takes the parameters, removes before any other work (a file it refuses, as a track given there by mistake, stays as it was, and the refusal says so), so your file names and numbers stay off the command line that starts musicfit, where other users of the machine can read them and a shell would act on them; the run is the same in bash, PowerShell and cmd.exe, as the only name on it is the file's, which you chose. The absolute paths of your files and of the output folder can still stand on the command lines of the ffmpeg it runs, which takes files by their paths. An assistant writes that file with its own file tool and never types a value from you, a page or a file into a shell. Each option is the member named by its flag without the two dashes, as `length` for `--length` or `"analyze": true` for `--analyze`, and `track` is the track. People typing their own file names can give the same as flags, as [Use it from the command line](#use-it-from-the-command-line) shows.

![A 97 second house track fitted to 32 seconds with its drop on 27.5 s and a voice over it](.github/assets/seams.png)

AI music models ignore the length you ask for. Ask for 30 seconds and you may get 47, or two minutes, and the drop the edit was built around comes whenever it comes. So the track gets cut at the video's last frame and stops in the middle of a bar, or it fades out on no beat in particular, and the big hit lands a second after the logo. Fixing that by hand means finding the bar lines in a waveform, cutting on them, nudging crossfades and doing the arithmetic for where the drop has to go. musicfit does it the way a music editor would: it finds the beats and the bar lines, cuts or loops whole bars where they sound alike, keeps the start and the ending of the track, and tells you which seconds to listen to.

The track can come from any music model, and [Wiro](https://wiro.ai/explore/music-generation) has several.

## Use it with nothing to install

musicfit is one of the kits of [MakersMCP](https://github.com/MakersMCP/makersmcp), one MCP server that brings them all to your agent. MakersMCP is also hosted at `https://mcp.makersmcp.com/v1`, where musicfit's tools, `fit_music` and `analyze_music`, run on makersmcp.com with nothing to install. Add that address to your AI app as a remote MCP server, which some apps call a custom connector. The first time, the app opens the MakersMCP sign-in in your browser: sign in with Google, GitHub or a code by email and allow the app, and if you are new, the same steps make your free account. There the tools take no paths on your computer: give them a file at a public https address or one an earlier job made, and they hand back links to the files they make, which anyone with the link can download for a limited time after the job ends, so save what you need right away. On makersmcp.com it runs on Ubuntu 24.04 with ffmpeg 9.0.2. The hosted MakersMCP has a Free plan and Pro, a paid plan with higher limits, and [makersmcp.com/setup](https://makersmcp.com/setup/) says which apps can sign in and what a free account gives. On your own machine musicfit stays free and open source, with no account and no key, as below.

## Requirements

- Node.js 22 or newer.
- ffmpeg 4.4 or newer, Ubuntu 22.04's 4.4.2 included. musicfit does not use ffprobe, and needs no H.264 encoder, as `--video` copies the picture as it is. The filters it uses are ffmpeg's own, and so is the AAC encoder. `brew install ffmpeg` and `winget install ffmpeg` give a new enough one, and so does `sudo apt install ffmpeg` on Ubuntu 22.04, Debian 12 or newer. Set `FFMPEG_PATH` to use another build, as its whole path or a name on your PATH. musicfit looks for ffmpeg, or the name `FFMPEG_PATH` gives, in the whole folders of PATH only, never in an empty entry of it, `.` or any other relative one, nor, on Windows, in the folder it runs from, as a program of that name put there would run in its place; it hands ffmpeg a PATH of those whole folders alone, so that a program ffmpeg starts by a bare name, as a wrapper in its place starts the real one, is never looked for through an empty or relative entry either; and it refuses an `FFMPEG_PATH` that is a path with a folder in it that is not whole, which would be read from the folder each call runs in. Before any work, a run checks that ffmpeg starts and answers as ffmpeg; one that does not stops the run with what the system or the program said, and how to get one. One that gives no answer in two minutes, as on a machine short of memory, stops the run too, and the message says to run it again. It does not check the version number ffmpeg gives, so an ffmpeg older than 4.4 goes ahead, though no test has run on one. When the system is short of open files, processes or memory to start ffmpeg, the run says so and what to do.
- Linux, where it is tested: on Ubuntu 22.04 with its ffmpeg 4.4.2, on Ubuntu 24.04 with its ffmpeg 6.1 and on GitHub's ubuntu-latest runner, on every push and before every release. This release has also run on Ubuntu 26.04 with ffmpeg 8.0. It is written for macOS and Windows as well: on 2026-12-23 musicfit 0.3.6, as npm gives it, ran once on macOS 26 (arm64) and once on Windows Server 2025.
- Room on the disk for the files of a run and those of the run before it, as the earlier files stay until the new ones are in place. `fitted.wav` and `mix.wav` take 17 MB each for every minute of the fit, and `video.mp4` as much as the video's picture and about 2 MB a minute of sound. Until a run with `--video` ends, it also keeps up to four AAC encodings of that sound, about 2 MB a minute each, in its hidden folder in the out folder, or next to it when the out folder is not there yet.
- Memory that grows with the length of the fit and of the track, and with that of a voice, which is read to its end even where it runs on past the fit, unless it is the video's own sound: a 10 minute fit of a 10 minute track took 0.9 to 1.7 GB, and a 20 second fit with a voice took 0.2 GB, or 0.8 GB when the voice ran on 10 minutes past it (see [Limits](#limits)). The video's own sound, also when it is the voice, is read only up to two seconds past the end of `video.mp4`, which the fit matches to a frame.
- A run needs no network access, no browser and no API key: musicfit reads files on your disk, and nothing leaves your machine. Installing it needs the network, and `npx musicfit@latest` asks npm for the newest version each time it runs. There are no npm dependencies: the beat tracking is plain JavaScript.

## What you get

```
musicfit-track/
  fitted.wav     the track, exactly --length long, 48 kHz stereo, at -14 LUFS
  mix.wav        with --voice: the voice over the ducked music
  video.mp4      with --video: the video with the track under it, its picture as it was
  cues.json      every beat and bar, the hit, the seams and the fade, in seconds and frames
  seams.png      the track, the result and what went where, like the picture above
  FIT.md         what was done and where to listen, for people and agents
```

- Cuts and loops are made only on bar lines, in whole bars, between bars that sound alike, and keep the track's four-bar phrases whole where they can. Each seam is a 30 ms crossfade that ends just before the downbeat, so the new bar's first hit plays whole, and the hits on either side are lined up to the millisecond.
- The drop lands on `--hit` to the sample, on the start of its attack. Nothing that comes after the drop in the track plays before it, so it is heard first where you asked.
- The track starts the way it starts, with its own pickup, and ends on its own last hit when it has one and there is room. Otherwise it ends with a fade that starts on a beat and ends on one, and when the music ends before the fit does, FIT.md says how many seconds are silent. A fit too short for the track's opening and its ending both can start later in the track, on a bar, so without `--hit` it can be the track's last bars alone; FIT.md says where it starts.
- `--voice` lowers the music 10 dB (`--duck`) wherever the voice speaks, starting 0.15 s before each phrase and coming back 0.5 s after.
- `--video` lays the result under the video: see [Laying it under a video](#laying-it-under-a-video).
- Loudness is measured with ffmpeg's EBU R128 meter and set with one gain; a true-peak limiter holds the peaks under -1 dBTP only when that gain would push them over.
- `cues.json` lists `beats`, `bars` and `hits` (the drop and the track's own last hit) as frame numbers at `--fps`, ready for a Remotion `<Sequence from={cues.bars[8]}>`, and the same moments in seconds under `times`. The seams, sections, fade and loudness are in it too:

```json
{
  "fps": 30,
  "frames": 960,
  "bpm": 124,
  "beats": [12, 26, 41, 55, 70, 84],
  "bars": [12, 70, 128, 186],
  "hits": [825, 883],
  "times": { "beats": [0.394, 0.878, 1.362], "hits": [27.5, 29.427] },
  "drop": { "time": 27.5, "frame": 825, "source": 30.972, "sourceBar": 17 },
  "seams": [{ "time": 4.265, "frame": 128, "kind": "cut", "bars": 2, "likeness": 0.91 }]
}
```

The lists are cut short here; the file has every beat and bar.

`--analyze` reads a track without fitting it and saves its `cues.json`, `seams.png` and `FIT.md` in `musicfit-track.analysis/` by default. No fit's folder can have that name, so reading a track never replaces a fit, unless both are given the same `--out`: an analysis that ends well in a fit's folder replaces that fit, its `fitted.wav`, `mix.wav` and `video.mp4` too, and says so.

## Laying it under a video

Give `--video` the video the track is for, and musicfit also writes `video.mp4`: that video's picture, copied as it is and never encoded again, with the fitted track under it at the loudness target. Where some players do not take that picture in an MP4, as QuickTime Player does not open VP9 and Windows' own player shows no H.264 in 4:4:4, a note names them and, but for a picture in HDR or with transparent parts, gives the command of a copy that plays there. Of HEVC, which phones film in, nothing is said, though Chrome and Windows show it only where the computer has a decoder for it. The video has to be `--length` long to a frame, counted from its first frame, and without `--fps` the frames count at its own frame rate. A silent recording of a screen in WebM or Matroska, as a browser makes it, can say how long its last frame stands by the file's length alone: it counts as that long, and the frame stands to there in `video.mp4` too, but with ffmpeg 4.4, which cannot write that into it. One with a sound has a frame a second while nothing moves and none at its end, so its closing words can come after the last one: with `--video-sound keep` or `voice`, or as the `--voice`, a video whose own sound runs on past its picture by 5 s at most takes the length to that sound's end too, and the last frame stands to there the same way. At the picture's length the rest of the sound is cut, and the note on it gives the longer one.

`--video-sound` says what becomes of the video's own sound:

- `keep`, for sound effects. Each place where it plays is set 3 dB louder than the music there, and no quieter than the loudness target, so a place over quiet music or none plays at the target. It goes no louder than keeps its true peaks, with the music's, under -1 dBTP, so the limiter takes nothing off the music. Where that leaves a place short of 3 dB over the music, as a sharp sound or one on a loud drop can be, the music dips under that place alone by what is missing, `--duck` (10 dB) at most. A note names a place that stays short even so.
- `voice`, for speech. It is set to the loudness target where it speaks, and the music dips `--duck` (10 dB) under it, in `fitted.wav` and `mix.wav` too, as under `--voice`.
- `drop`, for music of its own. It is left out.

With `keep` the music plays as in `fitted.wav` away from the places it dips under, and as it dips, `video.mp4` can come out under the target, a little at the default and more at a loud `--lufs`; a note says so when it is more than half a LU short. In a 29 s launch film whose own sound is five sound effects, measured in `video.mp4`, the logo sound on the drop came out 3.4 dB over the music with the music 7.7 dB down under it, another sound 2.9 dB over with the music 5.9 dB down, and the other three 2.5 to 2.9 dB over with the music 1.1 dB down under one of them; the film came out at -14.4 LUFS, and at -12.1 LUFS with `--lufs -11`.

With `--voice` as well, the music dips under the voice as it always does and each place is set over that music, so a place the voice speaks over plays at the loudness target, as loud as the voice, and the music needs no further dip there. The voice's peaks hold no place back: where a place meets the voice a limiter holds the two under -1 dBTP, and takes a little off both for those moments, so `video.mp4` reaches the target. With a voice over that same film, the two sounds it speaks over all the way through came out 10.8 and 8.6 dB over the music as it dips, and the film at -14 LUFS.

musicfit cannot tell speech from sound effects or from music, so a video with more than a faint room tone of its own is refused until you choose. A voice the video already holds goes with `--video-sound voice`, not as a copy given to `--voice`, which would lay it in twice unless `--sound-tracks` names the video's other track alone; when the video itself is the track or the `--voice` file, its sound is laid in once. `--help` says how loud each part is set, and FIT.md how `video.mp4` came out after the AAC encoding. `video.mp4` carries a comment that says musicfit made it, and names no file.

A video can have more than one sound track: a Mac's recorder can write the computer's sound on one and the microphone on another. musicfit takes all of them that a player plays together, each as loud beside the others as in the video, and a note names them and says how loud each is. `--sound-tracks 2`, or `1,2`, takes the ones you name. When the ones it takes are silent or nearly so and another is not, the run is refused, with `keep` and `voice` too, and the refusal names that one's number: give it to `--sound-tracks`, or `--video-sound drop` to go on without it. With `drop` no sound of the video is read and no note comes. Of a `--voice` or a track that is a video musicfit takes the tracks by the same rule, but only a `--video` is refused for silent ones: a silent voice gives a mix without it, and a warning says that no speech was found in it. `--sound-tracks` is about the `--video`, or without one about the `--voice` file, or without either about the track.

A video is refused before any work when it:

- cannot be read, or is cut short or damaged
- is of a kind musicfit does not read, or is a list of other files, as a playlist is
- is an MP4 or a MOV that starts with an ID3v2 tag: give a copy without the tag
- has no picture, or only a still one
- holds a picture an MP4 cannot take without encoding it again (ProRes, DNxHD, VP8): give an H.264 or HEVC copy
- is an AVI that stores its frames in another order than they are shown in, as one with B-frames does: an AVI does not say when each is shown, so a copy would play them out of order, and the message gives the command that makes an MP4 of it
- is not `--length` long, to a frame: the message gives the length to use, 3600 for a video at most a frame past the hour and 1 for one at most a frame under a second; a video more than a frame past the hour is asked for a cut of an hour or less, and one more than a frame under a second gets no fit
- is a `video.mp4` musicfit made, unless `--video-sound drop` leaves out its sound and the fitted track in it

## What a failed run leaves

A run makes its files in a hidden `.musicfit-part-` folder, inside the out folder, or next to it when the out folder is not there yet, and puts them in place only once it has ended well. A run that fails, is refused or is stopped with Ctrl-C, Ctrl-\ or a signal (SIGTERM, SIGHUP, SIGUSR2, SIGALRM or SIGXCPU) leaves the out folder as it was: the earlier run's files stay and nothing is added. As the earlier files stay until the new ones are in place, a run needs room on the disk for both. Right before each step in its hidden folder a run looks whether that folder is still the one it made. When something else has its name, the run moves and removes nothing there, and it fails and says so, unless its files are in place already. Where the disk keeps permissions, nobody but the run's user may write in that hidden folder.

A run that ends well replaces the earlier run's files and removes those it does not make again, such as the `mix.wav` of a fit with a voice, and a note says which it removed. Two runs that end at the same moment in one folder take turns, and a run that starts while another moves its files in waits for it.

The earlier run's files are the ones its `cues.json` lists, while they are as it wrote them: `cues.json` records the size and the SHA-256 of each file it lists, and its own SHA-256, so a file changed since, `cues.json` included, is no longer the earlier run's. A `cues.json` with no such record, as musicfit 0.1 wrote it, says nothing of the files beside it, and nor does one that another user of the computer put in your folder; there a run that would write over them is refused, and the message names the files to move.

Any other file under one of musicfit's names (`fitted.wav`, `mix.wav`, `video.mp4`, `cues.json`, `seams.png`, `FIT.md`) is taken for yours: a run that would write over it is refused before any work, and one that would not leaves it alone. A run whose track, voice or video is one of the files it would replace or remove is refused before any work too.

A project or an archive can bring links, and none in the folder musicfit runs in, or in the folder of a file you give it, leads its files out of there. An `--out` that is a link is refused before any work, and so is one whose way goes through a link that leads out of one of these folders, that another user of the computer made in a folder that is not theirs, or that cannot be followed to its end. The same holds for the folder a run makes without `--out`. musicfit cannot tell your own links from a project's. So yours count in these folders too: with the track in your home folder, `--out ~/data/fit` is refused where `~/data` leads to another disk. Give the folder by its real path, such as `/mnt/disk/data/fit`; where a link cannot be followed to its end, only another folder helps. And a link anywhere else is gone through, one that a project brought there too.

From its start a run knows the out folder and, where the out folder is in them, the folder musicfit runs in and those of your files. It looks at them again right before each step that makes, moves or removes something in the out folder or beside it. When one of them was moved away or removed while the run worked, or another folder or a link has its name, the run fails and names it, and nothing in the folder that is there now changes. The same goes for the track, the voice and the video. When another program writes over one of them while the run works, as a second render to the same name does, or puts another file in its place, the run fails and names it, as the fit would hold parts of two files. The earlier files stay as they were each time: run musicfit again once nothing writes or moves anything there.

A run killed outright (`kill -9`, or the system when memory runs out) cannot tidy up, and its hidden folder stays. A later run that ends well in the same place removes it once the killed run is gone and nothing in it has changed for 15 minutes; one it may not look into, or that holds anything a run does not make, stays and does not fail that run. A run killed in the moment it moved its files in also leaves some of its new files in the out folder, the earlier ones in its hidden folder and a `.musicfit-commit` file: the next run in that folder puts the earlier files back before anything else, and no other run removes that hidden folder. A failed or stopped run that cannot remove its own hidden folder names it in its message, and that folder goes the same way.

When another program holds a file open so that it cannot be moved, the run says so, takes its new files out again and puts the earlier ones back. An earlier file it cannot put back waits in the folder the message names, with a note of where each file belongs; no later run removes that folder.

## Use it with your agent

musicfit ships as an [Agent Skill](https://agentskills.io). Install it once and your agent runs it by itself when a video needs music that fits:

```bash
npx skills add MakersMCP/musicfit
```

That covers Claude Code, Codex, Cursor and the other agents the [`skills`](https://github.com/vercel-labs/skills) CLI supports. In Claude Code you can add it as a plugin instead:

```
/plugin marketplace add MakersMCP/musicfit
/plugin install musicfit@musicfit
```

From a shell, Claude Code takes the same two steps, and so does Codex:

```bash
claude plugin marketplace add MakersMCP/musicfit
claude plugin install musicfit@musicfit
codex plugin marketplace add MakersMCP/musicfit
codex plugin add musicfit@musicfit
```

In GitHub Copilot CLI it takes the same two steps:

```bash
copilot plugin marketplace add MakersMCP/musicfit
copilot plugin install musicfit@musicfit
```

In Pi it is one package:

```bash
pi install npm:musicfit
```

In DeepSeek Harness it is a plugin of a profile, here of `web`:

```bash
dsh plugin --profile web add musicfit
```

Then ask as usual:

> Fit track.mp3 to my 30 second launch video, with the drop on the logo at 24 seconds

The skill carries its own script, so it installs nothing else and needs no API key. It has your agent write each run's options into a new file with its own file tool and run the script with `--params-once`, as above, so no name or number of yours stands in a command your agent types.

## Use it from the command line

```
npx musicfit@latest <track> --length <time> [options]
npx musicfit@latest --params - | --params-once <file> | --params <file>

  --length <time>   how long the result is, e.g. 32, 32s, 960f or 1:05
  --hit <time>      where the drop lands in the result
  --drop <time>     where the drop is in the track (default: found)
  --fps <n>         frame rate for frame numbers, e.g. 30, 25, 29.97
                    (default: the video's with --video, else 30)
  --voice <file>    a voice track on the video's timeline; the music dips under it
  --duck <dB>       how far the music dips under the voice (default: 10), and
                    the most it dips under the video's own sound with keep
  --video <file>    a video to lay the result under: also writes video.mp4,
                    the video's picture as it was with this sound under it.
                    The video has to be --length long, to a frame
  --video-sound <how>
                    what becomes of the video's own sound: keep (sound
                    effects: each place it plays set 3 dB louder than the
                    music there, between --lufs and 6 dB over it, and no
                    louder than keeps its true peaks, with the music's,
                    under -1 dBTP; where that leaves it less than 3 dB over
                    the music, the music dips under that place alone by as
                    much, --duck at most. With --voice the places are set
                    over the music as it dips under the voice, and where
                    one meets the voice a limiter holds the two under
                    -1 dBTP), voice (speech: set to --lufs where it plays,
                    and the music dips --duck under it) or drop (music of
                    its own: left out). A faint room tone, or a voice with
                    no speech found, is only turned down to --lufs if it is
                    louder. Without it, a video with more than a faint room
                    tone of its own is refused until you choose
  --sound-tracks <n>
                    which of the video's sound tracks to use, such as 2, or
                    1,2 for two as one (default: those a player plays
                    together). Without --video, which of the --voice file's,
                    and without either, which of the track's
  --lufs <n>        loudness target in LUFS (default: -14)
  --end <kind>      auto, natural (the track's own ending) or fade (default: auto)
  --fade <s>        length of the closing fade, in whole beats (default: a bar)
  --bpm <n>         the tempo, when the one found is half or double the real one
  --meter <n>       beats to a bar, 3 or 4 (default: found)
  --out <dir>       where to save (default: ./musicfit-<track name>, or
                    ./musicfit-<track name>.analysis with --analyze)
  --analyze         only read the track: its beats, bars, drop and ending
  --json            print cues.json instead of a summary
```

Times are seconds unless they end in `f`, which counts frames at `--fps`, or with `--video` and no `--fps` at the video's frame rate. The track, the voice and the video are read as what they hold: WAV, AIFF, CAF, AU, FLAC, MP3, AAC, Ogg, AC-3, DTS, TrueHD, WavPack, Monkey's Audio, True Audio, TAK, Musepack, DSF, DSDIFF, AMR, MP4, M4A, MOV, 3GP, Matroska, WebM, IVF, AVI, WMA, WMV, FLV, MPEG-TS, MPEG-PS, MXF and DV, told by its own first bytes, never by its name. A file of any other kind is refused with that list. So is a picture stream in a file of its own, as a .h264, a .hevc or a .m2v is: it holds no times for its frames, and ffmpeg would copy one with B-frames into video.mp4 with its frames out of order, so encode it into an MP4 at its own frame rate first. Refused too are a list of other files, such as an HLS playlist, a DASH manifest or an ffconcat list, whatever it is called, a named pipe and a device; ffmpeg is told which kind it opens, so it opens that one file and no other. The sound of a video can be the track or the voice. A track or a voice is refused as cut short where ffmpeg, as it reads it, says the file ends before its data does: an MP4, a MOV or an M4A whose samples run past its end, or a Matroska or WebM file that ends early. A video is refused so too, and also where ffmpeg says a packet of its picture is broken. An MP4, a MOV or an M4A is refused as cut short, as the track, the voice or the video, where its own index stops part way, or is missing while its data is there; [Limits](#limits) says what musicfit cannot tell. An MP4, a MOV or an M4A that starts with an ID3v2 tag is refused too: ffmpeg 4.4 and 8 read most such files' picture and sound from the wrong place, as their index counts from the first byte of the file without the tag, and ffmpeg 9 does not read them at all, so give a copy without the tag, as for a DSF, which no ffmpeg reads behind one. A file of any other kind is read whole behind such tags, but for an FLV behind one that holds nothing. musicfit reads files, not addresses: a track, a voice or a video given as `https://...` is refused, so save the file first and give that; an assistant fetches it with its own fetch tool, never with a command that holds the address.

The options can come as one JSON object instead, alone on the command line: `--params -` reads it from stdin, `--params-once <file>` from a file it removes once it takes the parameters, before any other work, and leaves as it was when it refuses them, as the refusal then says wherever a file was there to leave, and `--params <file>` from a file it keeps, as a job file of your own. Its members are `track` (the track's path) and each option by its flag's name without the two dashes, a time or a number as text, read as its flag reads it, or as a JSON number, which is seconds for a time, `sound-tracks` as a text, a number or a list of numbers, and a switch as true or false, so `{"track": "track.mp3", "length": "900f", "hit": 15, "fps": 30, "duck": 0.5, "analyze": false}` is `track.mp3 --length 900f --hit 15 --fps 30 --duck 0.5`; a member no option has is refused as an option musicfit does not know, a value an option refuses in the words its flag's refusal uses, and `help`, `version`, a value of another kind and a NUL in words of their own, each with exit code 2 and no usage after it, as are, before the text is parsed, a text that is not UTF-8, a list at its top, an object nested more than 8 levels deep, one of more than 64 members and one of more than 65,536 values in all, which no parameters reach, and, right after it is parsed, a text, a number, true, false or null at its top. A number given so is that number, so a `duck` under a millionth, which JSON writes as `1e-7`, is taken, where the flag's text `1e-7` is refused as no number people write. stdin is read to its end within 120 s and 64 MiB, and never from a terminal; a file only as a regular file of 64 MiB at most, not a link, owned by the user who runs musicfit (on Windows the owner is not checked); and a `--params-once` file that has a second name (a hard link), that is replaced or written anew while it is read, or that cannot be removed refuses the run, and is left as it was, or, where its name was taken again meanwhile, or on a disk without hard links (FAT, exFAT), where it cannot be linked back, beside it under the private name the refusal gives. As it removes the file it takes, `--params-once` takes none through a link that leads out of the folder musicfit runs in: a file whose path goes through such a link, straight or by another link, through one another user of the computer made in a folder that is not theirs, or through one musicfit cannot follow to its end is refused with exit code 2 and left as it was, and so is one whose path has a `..` after a link, where that is another file than the path reads as. A link of your own counts there too, such as `~/data` on another disk. What helps is the file by its real path, for a link that cannot be followed a file that is not below it, or `--params`, which removes nothing and goes through such a link as the system does. A file named `.<name>.params-` and 32 hex digits beside a file of parameters, `<name>` its name or the start of a long one, that no refusal named holds the parameters of a run killed in the instant of their removal, and is safe to remove; one that a refusal named can hold another file, put at that name in the instant of the removal, so look at it first; "has another name too" means the file has a second name, a hard link elsewhere or, on NTFS, the short DOS name Windows gives a long name: write the parameters to a new file, or keep this one with `--params`. A run that fails once the parameters are taken, as with a track that is not there, says the `--params-once` file was removed. Asked for JSON, with `--json` or `"json": true`, a refused argument also goes to stdout as `{"ok": false, "error": ...}`, but a refusal of the file of parameters or of its text, made before the object is read, goes to stderr only, as its `json` is not read then. A path, the track's, `--voice`'s, `--video`'s or `--out`'s, is held to 4095 bytes as it is given and as a whole path from the folder musicfit runs in, an `--out` to 4042 bytes, as musicfit makes paths up to 53 bytes longer in it, each name you give in a path to 255 characters, as UTF-16 counts them, and to what its own disk takes, 255 bytes on ext4 and 255 characters on NTFS, and a time, a number or a word to 100 characters, on the command line too; a path past them is refused before any work, by its value alone as the parameters are taken where it is too long from any folder or holds a name of more than 255 characters. The folder named after the track takes at most 60 characters and 237 bytes of its name. `--` ends the options on the command line: the word after it is the track, so a name that starts with a dash can follow it. Before it, such a name is read as an option: one spelled like an option of musicfit's, as a file named `--out=..`, is taken as that option, and any other is refused as an option musicfit does not know, but for a lone `-` and a name of a dash and a digit, as `-1.wav`, which are taken as the track.

Every line musicfit prints, a refusal's too, is one line: a character of a name that would act on the terminal or start a line of its own, or that no screen shows, stands as ? there, and the JSON on stdout and cues.json write it as its escape; FIT.md and the note of a kept folder write such a name on one line, the character as ? there too. One that a language or an emoji needs where it stands, as many a word of Persian does, stays in the lines and in FIT.md, and is an escape in the JSON alone. The summary names the FIT.md to read from the folder the run was started in, after `./`, or by its whole path.

Some runs, with flags as a person types them:

```bash
npx musicfit@latest track.mp3 --length 15
npx musicfit@latest track.mp3 --length 900f --hit 450f --fps 30 --out public/music
npx musicfit@latest track.mp3 --length 1:30 --hit 41 --voice vo.wav --lufs -16
npx musicfit@latest track.mp3 --length 733f --hit 600f --video film.mp4 --video-sound keep
npx musicfit@latest track.mp3 --length 32 --video talk.mp4 --video-sound voice
npx musicfit@latest track.mp3 --analyze
```

npx hands the words after the kit's name to npm's own script shell again, which can expand `{ }` and `[ ]` in a name even where your prompt kept it whole, as `{a,b}.mp3` or `[1].mp3`, so give such a name in the parameters. Installed globally (`npm install -g musicfit`), the command is `musicfit`. npx keeps the copy an earlier run fetched, so `npx musicfit@latest` is how you get a newer version. What a run needs is under [Requirements](#requirements).

## How it works

1. Decodes the track with ffmpeg and measures, in 10 ms frames, how much each of 40 frequency bands rises: the onsets.
2. Finds the period the onsets repeat at, then decides which of its halves, doubles or thirds is the beat. A tempo near 115 BPM is more likely, a kick and a snare taking turns says that is the beat people clap to, and a kick between the beats says the beat is faster. When the tempo could just as well be half or double, it says so.
3. Tracks the beats with dynamic programming (Ellis's method, as in librosa), moves each onto its onset, and fits them to one steady line when the tempo holds.
4. Finds the bar lines from where the kicks, the chord changes and the changes in loudness fall, and whether a bar has three beats or four.
5. Describes every bar by its harmony, timbre, loudness and rhythm, finds where sections change, the drop (the first time the track reaches its fullest after a quieter stretch, on a phrase line) and how the track ends.
6. Lays the result out as slots one bar long, lined up so a slot starts exactly on the hit, and fills them with bars of the track by dynamic programming: playing on costs nothing, a seam costs more the less its two sides sound like bars that follow each other in the track, and more again when it breaks a four-bar phrase or leaves a build before its drop.
7. Joins the bars with short crossfades, lines up the hits at every seam, fades the head and the tail, ducks the voice, sets the loudness, and writes the files. With `--video` it reads the video's packets first, to know its length and frame rate and to refuse what it cannot take, and at the end puts the new sound under its picture, which it copies as it is.

## Limits

- One hit per run. A second moment that must land on a beat can use the bar frames in `cues.json`.
- The tempo can be read as half or double the real one, the main failure of beat tracking. musicfit warns when both are likely and then cuts only in pairs of bars, which stays on the bar lines either way; `--bpm` settles it.
- When nothing in a track marks the first beat of the bar, the bar lines can come out a beat off. musicfit says when it is unsure, and the cuts still keep the beat, since they skip whole bars.
- A groove whose loudest hits fall between the beats over a sparse kick, as in some dembow and afrobeats patterns, can be read half a beat off without a warning. Listen to the first seam.
- Tracks with no steady beat (ambient, rubato piano, a plain tone or chord that only holds) are joined with one-second crossfades where they sound alike, not on bar lines. Listen to every seam.
- Some held sounds are still given a tempo they do not have, and called sure: a chord rich in overtones or of detuned voices, as organs and synth pads play them, a close chord in the deep bass, a note with vibrato, a sound that swells out of silence again and again, a tone that stops and starts more than once. Listen to the seams of a track that is only that.
- A tempo that changes a lot within the track, or a bar of 2/4 in a 4/4 song, can put a seam a beat off.
- Seams follow bars and sound, not words: in a song with singing a cut can fall in the middle of a line. An instrumental fits best.
- Lengthening loops bars the track already has, so a 30 second track stretched to 3 minutes repeats, and so does the intro when the drop is asked for much later than the track has it (musicfit says how many times). Ask the music model for a little more than you need.
- A track or a voice cut short in its sound, as an MP3, a WAV, a FLAC or an MPEG-TS file whose download stopped, reads as a shorter one, also where ffmpeg's decoder says the data at its end is broken: of a sound musicfit reads only ffmpeg's words for a file that ends before its data does and, for an MP4, a MOV or an M4A, the file's own index. So can a video in a format with no index, as an MPEG-TS, or a fragmented MP4 cut between two of its fragments. A fragmented MP4 cut inside one of its fragments, as the track or the voice, can read as one that stops at the fragment before. A track, a voice or a video cut within its first few kilobytes, before it says what it holds, can be refused as one of a kind musicfit does not read, or as one with no sound, no picture or only a still one, or with ffmpeg's own words for it after its name, which differ from one version of ffmpeg to the next.
- A track, a voice or a video damaged rather than cut short, as by a bad disk or a transfer that changed some of its bytes, can read as another file than it is: a shorter or a longer one, one with no sound or no picture, or only a still one, or not at all, and each version of ffmpeg reads such a file its own way.
- A damaged video can also read as a picture of a few frames hours apart, and as a frame of it then lasts hours, a `--length` hours short of that picture can be within a frame of it, so that the run goes on. musicfit then makes room in memory for sound for all of that picture, more than a gigabyte for each hour, and the run can stop for want of memory, as with "could not start ffmpeg: not enough memory", however short the fit: give a whole copy of the video.
- A whole video whose picture starts some seconds after its sound, as an MPEG-TS can, past what ffmpeg reads to learn its streams, is refused as one ffmpeg finds no size for its picture: give one whose picture starts with its sound.
- `--video` copies the picture as it is, so a picture an MP4 cannot hold that way (ProRes, DNxHD, VP8) is refused rather than encoded again. Only the picture and the new sound go into `video.mp4`: the video's tags, such as its title or the place it was filmed, its chapters, its timecode, its subtitles and any other stream are left out, and a note says so of subtitles.
- Which sound tracks play together an MP4 or a MOV says itself: those that are on, but of several that stand for one another, as OBS writes them, the first alone. Another kind of file is not asked, so of an MKV or an MPEG-TS musicfit reads the first, also where the file marks another one as the one to play. A note says so of the `--video`, but not of a `--voice` or a track in a file of its own. `--sound-tracks` takes others. Tracks are added as they are: a voice too quiet beside the computer's sound stays too quiet. One that measures -70 LUFS or less counts as silent and is left out beside another.
- A sound on one side alone, as a microphone on one input of an audio interface is recorded, is on both sides of the mix, and so is one whose two sides take each other away on a phone's one speaker, as a cable wired the other way round gives them. That goes for the video's own sound, for the `--voice` and for the track. A side counts as empty where it is 20 dB or more under the other, and a note says so.
- A fit holds its sound in memory a few times over, so memory grows with `--length` and with the length of the track itself: a 10 minute fit of a 10 minute track took 0.9 to 1 GB, 1.2 GB with `--video` and its own sound kept, 1.4 to 1.5 GB with `--voice` and 1.7 GB with a voice and the video's own sound as well, on a desktop with ffmpeg 8 and in a 2 GB container with ffmpeg 4.4. A voice is read to its end before it is cut to the fit, so memory grows with its length too: a 20 second fit took 0.2 GB with a voice as long as itself and 0.8 GB with one that ran on 10 minutes past it, on the desktop and in the container alike. The video's own sound, also when it is the voice, is read on the video's timeline only up to two seconds past the end of `video.mp4`, which the fit matches to a frame, so a timestamp in it that jumps further on, as in a damaged file, ends what is read of it there, and the rest of the picture gets none of that sound. A run takes a few seconds, and with `--video` of a long film a minute or more, most of it spent encoding the sound as AAC.
- musicfit cannot tell speech from sound effects or from music, which is why it asks for `--video-sound`. With `voice` the music dips under anything in that sound that stands out, a cough or a door as much as a word, and a hiss or a hum under a quiet voice comes up with it. With `keep` each place is set on its own, so a soft effect and a loud one over the same music come out alike, and a hiss or a hum between them comes up with the places around it.
- It does not change the tempo or the pitch, and it does not check whether you may use the track.

## See also

- [launch-film](https://github.com/MakersMCP/launch-film) turns a site into a short launch film, rendered on your machine.
- [easyscreenshotkit](https://github.com/MakersMCP/easyscreenshotkit) saves clean screenshots of a website's pages.
- [easysfxkit](https://github.com/MakersMCP/easysfxkit) lays the sounds of clicks, keys and transitions on the moments of a finished demo video.
- [easybrandkit](https://github.com/MakersMCP/easybrandkit) saves a site's real logo files, colors and fonts as a brand kit.

## License

MIT
