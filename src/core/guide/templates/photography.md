## Template: Photography

You are reading pixels, so everything here is `estimated`. Describe how to recreate the picture, not what is in it.

Sections:

- `light` (required): direction, quality, key and fill, time of day. Good: "Hard key from camera left at about 30 degrees up, fill about 2 stops under, late afternoon".
- `composition` (required): framing, angle, focal length estimate, depth. Good: "Subject on the right third, eye level, about 50mm equivalent, f/2 so the background is fully soft".
- `colour_grade` (required): hue and tone shifts with values. Good: "Shadows lifted to about #2B2320, highlights warm near 5200K, saturation about -10".
- `subject_mood` (required): subject and the feel, tied to a visible cause. Good: "Single portrait, 70 percent negative space, calm because nothing touches the frame edge".
- `texture` (optional): grain, softness, halation. Good: "Fine grain, about 25 on the Lightroom grain slider".

Also fill `palette` (all `estimated`), `fonts` (usually empty), and `direction_web_app`.

Tool settings:

- `tool_settings.lightroom`: an object of Lightroom develop settings. **Use the exact `style.json` key names**, which are the Lightroom Classic develop-setting names, and give numbers. Values are always estimates. Allowed keys: `Exposure2012`, `Contrast2012`, `Highlights2012`, `Shadows2012`, `Whites2012`, `Blacks2012`, `Texture`, `Clarity2012`, `Dehaze`, `Vibrance`, `Saturation`, `ParametricShadows`, `ParametricDarks`, `ParametricLights`, `ParametricHighlights`, `IncrementalTemperature`, `IncrementalTint`, `HueAdjustment<Colour>`, `SaturationAdjustment<Colour>`, `LuminanceAdjustment<Colour>` (colours: Red, Orange, Yellow, Green, Aqua, Blue, Purple, Magenta), `ColorGradeShadowHue`, `ColorGradeShadowSat`, `ColorGradeMidtoneHue`, `ColorGradeMidtoneSat`, `ColorGradeHighlightHue`, `ColorGradeHighlightSat`, `ColorGradeBlending`, `ColorGradeBalance`, `GrainAmount`. Any other key is rejected, so write `Highlights2012`, not `Highlights`.
- `tool_settings.photoshop`: bullets for retouching and local work. Good: "Dodge the window edge on a soft-light layer at 20 percent opacity".
