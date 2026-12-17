## Template: Videography

Work from the measured cuts, the sheets and the sound report, over the whole runtime.

Sections:

- `cut_map` (required): one bullet per shot with start time and length in seconds, built from the measured cuts. Past about 20 shots, group them: the hook shot by shot, then each section with its times, shot count and what repeats. Good: "0.0s to 2.4s, wide, static; 2.4s to 4.3s (1.9s), close, slow push".
- `camera_movement` (required): the move per shot with speed and direction. Good: "Slow push-in over 4s, about 5 percent scale".
- `framing` (required): lenses and framing. Good: "Close shots about 85mm equivalent, subject centred, 2.35:1 crop".
- `light` (required): direction, quality, contrast ratio. Good: "Soft window key, about 3:1 ratio, practical lamps in the background".
- `colour_grade` (required): the look with values. Good: "Teal in the shadows, orange in the skin, saturation about -15, contrast lifted".
- `transitions` (required): the type and its length. Good: "Hard cuts on the beat; one 8-frame dip to black at 12.0s".
- `pace` (required): average and median shot length, how pace changes over the runtime, words a minute, estimated BPM. Good: "Average shot 1.9s, cuts land every 4 beats at about 96 BPM".
- `sound` (required whenever the sound was measured): see "Sound" above. Good: "-15.6 LUFS, range 8.4 LU; voice about 8 dB above the music", "Music stops for 2.4s on each title card, 26 of 35 cards fall to silence".

Also fill `palette`, `fonts` (titles on screen), and `direction_web_app`.

Tool settings:

- `tool_settings.davinci`: grade notes as bullets, always estimated: lift / gamma / gain direction, contrast, saturation, hue shifts, and a LUT-like description. Good: "Lift pushed toward teal, gain toward orange, contrast 1.15, saturation 0.85". Add a Fairlight bullet with the voice level, how far the music sits under it, and the loudness to deliver at.
