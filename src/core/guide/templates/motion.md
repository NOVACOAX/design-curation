## Template: Motion Graphics

This mirrors the outline of a project style guide, so the breakdown can be rendered as one (`get_brief` with `format: "style-guide"`). Record **reference values only**: what the reference does, with numbers. No brand column, no project-specific rules; the project using the ref adds those.

Frames are one per 0.5s; use them for holds and moves. Take cut times from the measured shots.

Sections, in the order of the outline. All are required, `sound` whenever the sound was measured:

1. `look`: the look in one line, then what holds it together. Good: "Warm off-white page, one serif headline, UI cards floating; flat and frontal, no texture".
2. Palette goes in `palette`, one entry per role (ground, ink, secondary, accent, card, hairline). Use `measured` only if you sampled the pixel value from a frame; otherwise `estimated`.
3. `type`: sizes at 1080 and tracking. Good: "Headline 92px at 1080, -0.01em, sentence case; subtitle 30px".
4. `rhythm`: the cut map in seconds, shot-length pattern, estimated BPM. Good: "2.4s, 1.9s, 1.05s, 2.25s; about 82 BPM".
5. `transitions`: each type with duration in frames and the motion. Good: "Blur-dissolve over 6 to 10 frames, text rises 6px and blurs 0 to 8px".
6. `movement`: camera and in-frame moves with scale, frames and easing. Good: "In-card punch-in 1.0 to 1.6x over 12 to 14 frames, power3.inOut".
7. `holds`: what stays still and for how long. Good: "End card holds 2.0s, nothing moves".
8. `accent_rules`: how the accent colour is allowed to appear. Good: "One accent per shot, never as a background".
9. `never_do`: what the reference never does. Good: "No hard cuts, no grain, no gradients".
10. `output`: resolution, fps, duration. Good: "1920x1080, 30fps, 33s".
11. `sound`: see "Sound" above, tied to the movement. Good: "Electronic bed at 120 BPM (est.); cuts sit 3 frames before every second beat from 8.5s", "Soft click on each card landing, about 6 dB under the music", "-14.1 LUFS; the beat drops out for 0.2s at 8.1s before the first cut".

Also fill `fonts` and `direction_web_app`.
Tool settings: none for Motion Graphics. The original video is available as a download link through get_ref, so the ref can be rebuilt with `/reverse-any-video`.
