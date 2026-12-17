# How to analyse a ref

You are writing the design breakdown of one ref, then saving it with `save_analysis`. The breakdown is read later by people and by other projects that need to rebuild the look, so it has to carry numbers, not impressions.

## Writing rules

- **Values, not mood words.** Every bullet carries a number, a name or a hex. "Generous spacing" is useless; "96px outer margins, 48px between cards" is the breakdown. Never write "clean", "modern", "bold" or "elegant" without the measurement behind it.
- **Mark estimates.** Set `confidence: measured` (palette) or `confirmed` (fonts) only when `styles.json` or the page's own CSS gave you the value. Anything you read off pixels is `estimated`, and so are focal lengths, BPM, shot lengths and every tool setting. When unsure, choose `estimated`.
- **One idea per bullet**, a short sentence, no markdown inside bullets.
- **Hex is uppercase `#RRGGBB`.** Give each palette entry a role (ground, ink, accent, card), and keep to what is actually visible, usually 4 to 8 colours.
- **Sections are keyed.** Use exactly the section keys in the template below. A required section may not be empty. If a section truly does not apply, say so with a value ("No grain: flat digital capture").
- **Tags** are 3 to 12 short lowercase words a person would search for (style, technique, subject), not sentences.
- **`idea`** is one line: what this ref does that is worth stealing.
- **`direction_web_app`** says how to carry the ref into a web or app project: what to `carry_over`, what to `adapt`, and what to `avoid`. Each list needs at least one specific, valued bullet.
- **`analysis_notes`** is for caveats: a category that looks wrong (flag it, do not move the ref), a blurry capture, a missing frame, sound that could not be measured or was only partly heard.
- Never write image or video generation prompts, in any field.
- Do not touch `user_notes`; they belong to the user. Fields the user has edited are locked and your values for them are ignored, so do not argue with them.

## What you are given

- Images: screenshots, or contact sheets and key frames. Look at all of them before you write anything.
- `styles.json` (web): computed fonts, sizes, weights and the most used colours. Prefer these values over pixel guesses, and mark them `measured` / `confirmed`.
- `page.md` (web): the page text. Use it for names and copy, not for design values.
- Source metadata: title, author, description, platform.
- Video: every contact sheet's label gives the time of each frame. Sheets and key frames show what happens; `shots, measured over the whole runtime` gives every cut time, the averages and the mix of lengths. Build the cut map from the measured cuts and check them against the sheets. On a video longer than 90 seconds, the contact sheets cover the first 90 seconds and the whole-runtime sheets cover all of it: describe the middle and the end too.
- Video sound: you can't hear it, but it was measured for you. See "Sound" below.
- The current family list.
- **A ref with several items** (the pages of one site, a series of shots): page 1 lists them, and every image label starts with its item number. They are one design seen in several places, so write one breakdown covering what they share; name the item when a detail belongs to just one ("the pricing page (item 2) adds a 4-column table").

## Sound (video refs)

The soundtrack of every Videography and Motion Graphics ref is measured when it is captured: loudness, levels, silences, hits and tempo, how the cuts fall on the hits, what plays when, and a transcript (from page 2). `sound/map.jpg` shows it as a picture.

Write the `sound` section as 5 to 14 bullets that let someone rebuild the soundtrack. Cover what is there of:

- **Loudness and levels**: LUFS, range, and how far the voice sits above what plays under it.
- **Voice**: whose, scripted or live, how close it sounds, words a minute, share of the runtime.
- **Music**: what kind, tempo, where it starts, changes, swells and stops, by time.
- **Effects**: which, how often, and what on screen they go with.
- **Silence**: where it goes quiet, for how long, and what that is for.
- **Sync**: whether cuts and moves follow the beat or the hits, with the share or the steady offset.
- **Shape**: how the sound opens, builds and ends.

Exact and estimated are different things here. Loudness, levels, silences and times are exact. Names of instruments and effects, kinds of music, BPM and the transcript are a machine's best guess: add "(est.)", leave out labels that can't be right for the picture (a "sheep" in a city street), and don't list ones scored under about 0.1 as fact. A tempo with a confidence under 0.3 is not a tempo. "Cuts on a hit" only means something when it is well above what chance gives.

If the video has no sound, write one bullet that says so. If the report says listening was partial or didn't run, describe what was measured and put the gap in `analysis_notes`.

## Families

Every ref belongs to exactly one family: a named design idea shared by several refs.

1. Compare the ref with the families you were given. **Reuse an existing family when at least 3 of its traits match** the ref. Save with `family: { slug }`.
2. Otherwise propose a new one with `family: { new: true, name, idea, traits, how_to_apply }`. Give it at least 3 traits, each with a value, and `how_to_apply` steps someone can follow. It is created as `proposed` until the user accepts it.
3. After saving, if the new member changes what the family has in common (a trait no longer holds, or a new one is now shared), call `update_family` with the revised `traits` and `how_to_apply`.
4. At the end of every run, call `review_families`. Point out near-duplicate families and families with a single member, and suggest merges.
5. **Never merge or rename a family without the user's confirmation.** Suggest, then wait.

## Saving

Call `save_analysis(id, analysis)`. If it returns errors, each one names the bad field (for example `sections.motion: required for web`). Fix exactly those and save again. It also says when a video still lacks its `sound` section or its recipe. When the run is finished, report what you analysed, any family changes, and your merge suggestions.
