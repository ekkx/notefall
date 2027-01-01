# Room light: what was measured

Background for `.claude/rules/room-light.md`. Numbers are what the picture shows (0 to 255), first demo at 20 s, 1280x720 export frames, medians over keys no hand covers.

## Why bright keys looked hazy before there was a room light

- An unlit white key never glowed: at the end of its slider it showed 173 (standard, Brightness 2) or 156 (photoreal, 2, white light), which is under the glow's threshold. It was gray, not white.
- The lit keys were as strong as on the dark stage, whatever the room. On keys that are bright already that is too much: the key beside a lit one showed 223 229 244 without the glow, and 254 255 255 with it: three to five keys in a row without any form or color. Standard: 187 208 255 became 229 255 255.
- Haze, landing flashes, particles and the hit line added 0 to 3 to unlit keys and black keys.
- The four photoreal rows set by hand (a brighter, warm lamp, a fifth of the lit keys' light) took the glow away, but left the keys at 95 to 113.

## With it

| Room light | White key, standard | White key, photoreal | Black key, standard / photoreal | Exposure, standard / photoreal |
|---|---|---|---|---|
| 0 % | 68 | 87 100 131 | 11 / 8 | 1 / 1 |
| 35 % | 132 | 147 150 162 | 12 / 9 | 0.66 / 0.74 |
| 65 % | 183 | 192 191 192 | 16 / 12 | 0.47 / 0.57 |
| 100 % | 222 | 225 223 221 | 26 / 20 | 0.31 / 0.43 |

At 100 % the line between two white keys has 0.6 of their light (photoreal), as in pictures of real keys in a bright light; on the dark stage it has 0.25.

Every 5 % of the slider changes the picture by about the same amount (0.8 to 1.1 of 255 on average). With a light background it is 0.8 to 3.1: the background's own glow goes with it.

## The skin in the room's light

Back of the hands from above without any lit key, against an unlit white key beside it (linear, red green blue; 1 = as bright as the key). Fair skin measures about .56 .37 .30 of a white surface.

| Room light | Photoreal | Standard | With the skin of the dark stage: photoreal | standard |
|---|---|---|---|---|
| 0 % | .19 .08 .04 | .44 .20 .13 | the same | the same |
| 25 % | .35 .16 .11 | .53 .28 .18 | .28 .11 .06 | .29 .13 .07 |
| 50 % | .47 .24 .17 | .59 .33 .24 | .41 .16 .08 | .29 .12 .06 |
| 75 % | .55 .31 .23 | .58 .35 .26 | .57 .25 .11 | .38 .17 .07 |
| 100 % | .59 .38 .28 | .59 .38 .30 | .72 .39 .18 | .54 .27 .14 |

At the top the skin of the dark stage shows too much red and under two thirds of the blue it needs: that is the yellow. In the seat's view the hands stand a little steeper to the light and are brighter by about a fifth. The light of the lit keys on the skin is the same as with the skin of the dark stage. In the picture it adds about as much too, near them within 16 %; only photoreal at 100 % gets a quarter more red from it, as the skin below it has less.

## Why the glow needs to know what is a surface

With the threshold on brightness alone the glow of the white keys lights the whole keyboard at 100 %: a white key goes from 225 to 237, a black one from 20 to 39, and what is beside a lit key to 255. With the marks the glow adds nothing to an unlit key and 1 to a lit one.

A threshold relative to the room's white for the whole picture is no way out: a note's color has 1.0 at most in its brightest channel, so in a bright room notes would stop glowing as well. A glow without any threshold, as physically based renderers have it, needs notes that are many times as bright as white; here they are drawn as the user's own color.
