---
paths:
  - "src/notes/HitLine.tsx"
  - "src/notes/HitBar.tsx"
---
# Hit line

The glowing line where the notes meet the keys: one additive quad and one fragment shader, no render targets. Entry: `src/notes/HitLine.tsx`. `hitLineStyle` can make it a plain bar instead (`HitBar.tsx`).

## The bar
- It is a thing and not a light: it gives none to keys, hands or floating lights, and code that lights something by the hit line asks for the style too. It is colored by the notes that sound, in the time of the light on their keys (`keyNoteNow`).
- It stands off the keys, and the notes end at its upper edge: the whole sheet is moved there (`notesEndAt`). Never move one of its parts alone, or notes and flash part from each other.
- From its foot to the board lies a dark ledge, level at every angle of the notes, so that nothing of keys and felt shows behind them and nothing stands over them. What is soft or glows ends where the ledge does.
- It covers what is behind it, so it is not additive. It carries no mark against the glow: what lights it up, a flash as well as its white middle, glows as it does everywhere.
- It has its own keys (`hitBar*`) and only shares the gradient's stops with the line.

## Two lines, one hit line
- Only the thin filament exists twice. Line 1's own settings are `hitLine*`, line 2's `hitLine2*`: get the keys from `hitLineKeysOf(line)` (`noteColor.ts`).
- Everything else is shared: color, intensity, glow, haze, drift, offset and the light on the keys. In Customize, nothing shared may sit under the "Line 1 | Line 2" switch.
- By default line 1 is straight and line 2 wobbles over it, so the back edge of the keys is never bare.
- Where the two lines overlap they combine by max, not by sum, so they read as one line without a brighter spot.

## Shape
- The filament is drawn by its distance to an implicit curve (value over gradient), so its width stays the same on slopes and folds. Do not use the plain vertical distance: folds smear into blobs.
- Tangle alone decides how much a line folds and splits. Keep it independent of the wobble amount and scale.
- Noise octaves whose cells are smaller than a few pixels must fade out, or they read as dithering. Squeezing the noise along one axis has the same problem.
- Haze contrast takes mist away between the clouds. It must not dim the clouds.
- All layers reach zero at the edges of the quad, or Bloom shows its outline. The quad's height follows the tallest layer: include a new layer in it.

## Anti-aliasing
- The filament is often thinner than a pixel, and with one sample per pixel it blinks as the camera follow moves the picture. MSAA does not help inside a quad, so the shader averages several points per pixel.
- Average the finished color in linear light. Averaging the sRGB sum of the layers, or only widening the filament, makes the line dim and thin.
- On a linear target, do not clip the points at 1. The excess feeds Bloom, and clipping it costs about a third of the glow.
- With Bloom on, a few percent of brightness change with the sub-pixel position remains where the output clips. That is known.
- Evaluate the noise once per pixel and carry it to the points along its gradient. It is the expensive part.

## Motion and color
- Drift, wobble speed and churn are rates. They are integrated and cannot be keyframed, while the other numbers can. With all of them at 0 the line stands still.
- `hitLineColoring` decides what the line shows. The light on the keys (`Keyboard.tsx`) and the floating lights use it too, so change the logic there and not in the shader. Random and by-hand note colors have no single color, so the line then keeps its own.
- `hitLineBrightness` also scales the light on the keys, relative to `HIT_LINE_DEFAULT_BRIGHTNESS`. If you recalibrate the line, change that constant with the default, so the light on the keys stays as it is.
