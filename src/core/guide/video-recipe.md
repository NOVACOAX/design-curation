## The recipe: script to export

Every Videography ref also gets a recipe: a guide that takes someone from an empty page to an exported video of the same kind. Write it after `save_analysis` and save it with `save_recipe`. The breakdown says what the video is; the recipe says what to do, in order, with the numbers already filled in.

Skip it when the source metadata says `has_recipe: true`, unless the user asks for a new one.

### Rules

- **Cover the whole runtime.** Work from the whole-runtime sheets, the shot figures, the sound report and the transcript, not only the opening. Say what the middle and the end do.
- **The method, not the content.** Give line patterns with blanks (`"[Entry] is [short odd comparison]."`), never lines from the transcript. The reader brings their own topic, words, footage, music and brand. Where the original leans on clips or songs that belong to others, name a replacement to film, license or make.
- **Numbers from the measurements.** Shot lengths, words a minute, loudness and silences are exact. Mark what you judged by eye or what a machine guessed (lenses, light ratios, instruments, BPM, grade) with `(est.)`.
- **Something to fill in, not to admire.** Tables, templates, checklists, shot lists, ready CSS for on-screen graphics. A step the reader can't act on doesn't belong.
- **Name the tools.** Use the editor and helpers the user is known to work with (their project notes say); otherwise DaVinci Resolve for the edit, sound and grade, and HTML or HyperFrames for graphics. List them in `made_with`. Only give commands you know exist.
- **Size it to the video.** Under a minute: about 4,000 to 8,000 characters, merging steps that have little to say. A long video: 12,000 to 25,000. The limit is 45,000.
- **`credit`** says whose video the style was studied from and that the guide is written from measurement.
- No image or video generation prompts.

### Outline

Open with what the reader is making, in two or three sentences, and a table of the measured facts (length, shots, average and median shot, words, speed while talking, share with speech, loudness). Then, as numbered `##` steps, leaving out only what the video truly doesn't have:

1. **Pick the idea.** The test a topic must pass to suit this format, the choices that shape it, and how length scales (entries, words).
2. **Research or plan sheet.** The table to fill in before writing.
3. **Script.** The overall shape as a table (time or share of the runtime, beat, its job, the picture). The repeating module as a fill-in card. Line patterns. How it reads aloud: words a minute, sentence length, where it pauses. Hook, middle and ending separately. A video without speech gets a beat sheet instead: what each second shows and what the sound does under it.
4. **Set, light, kit and wardrobe.** One row per place or setup, with camera, lens (est.), light and frame rate.
5. **Shot list.** What to film once, what to film for every section, and what to source. As checkboxes.
6. **Graphics.** Colour tokens, type sizes at 1080, and code for each repeated element, with timings.
7. **Edit.** The order of work, the mix of shot lengths to aim for, pace by section, what to hold and what to cut, and how cuts sit against the sound.
8. **Sound.** Layers with levels, a map of where music plays, changes and stops, effects to record or find, silences, and how the voice was treated. The loudness to deliver at.
9. **Grade.** Steps with values, all estimated.
10. **Export and check.** Format, frame rate, loudness with true peak at -1 dB, and a checklist that tests the things that make this style work.
11. **Working order.** The steps as a schedule, and the **smallest version to try first**.
