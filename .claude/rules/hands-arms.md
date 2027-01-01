---
paths:
  - "src/hands/handFade.ts"
  - "src/hands/meshHand.ts"
  - "src/hands/wristEnd.ts"
  - "src/hands/skin/block.ts"
  - "src/scene/filmedLayer.tsx"
---
# Where an arm ends

A forearm is whole from the wrist to about its middle and is gone before the elbow (`HAND_FADE`, `handFade.ts`). No elbow and no upper arm is drawn: they never looked right. The rest of the hands is in `.claude/rules/hands.md`.

- It ends by the place on the arm alone. Never by where the arm is in the room, the background or the room's light: any of these makes an end that comes and goes. The one exception is the picture from straight above, which stays as released: there it goes sooner, toward the player from the keys (`ABOVE`), by `uAbove` (`scene/noteSheet.ts`), the measure that the line's glow has too. In between it is one end that moves along the arm, never two opacities mixed. Check from above, over the shoulder (20 to 45 degrees), from the side and from behind, on black and on a light background.
- By the place along the skin alone the outline goes further toward the elbow than the middle, seen from over the shoulder, and the end looks like an open tube. `nfArmThere` takes every point by the place where one looks at the middle of the arm, and the outline a little earlier (`ROUND`).
- One sees one surface: no skin from inside, no far wall, and its depth first down to nothing, or a fold of the arm shows as a line.
- Hand and arm are one hollow skin. Looked at along the arm, from low before the keys, its end is gone and one looks into it: so the hand is closed inside the wrist (`wristEnd.ts`), out of sight from anywhere else. Check with the camera right behind each arm, 5 to 20 degrees high.
- What is drawn after the filmed layer (hit line, notes, flash) is hidden by its opacity, never by whether it is there: it is tested against the depth of what is solid (`film.depth`), and the clear skin is laid over it afterwards (`over`). By the depth of clear skin it is cut off along a hard edge.
- What is worked out ahead for one surface a pixel leaves the clear end out (`OPEN`), or what stands behind it gets its light and shade. The see-through skin works its own light out, in the shade that the whole arm gives itself: the light's map holds all of the arm, added once the keys have had their share of it (`ContactPasses.tsx`). With a shade of its own the end is a pale light that goes along the arm with it.
- The end is the same skin, only less of it: no place brighter than on the whole arm, no other hue. One opacity for three channels gives another (`nfBlendOver`). What it mirrors goes sooner than itself (`nfSheen`), or a sheen is the last that one sees of it. To check, draw the arm whole (`handFade.from` past the elbow) and lay it over the picture without hands.
- Over the case the clear end goes through the camera's curve together with what is behind it, over the background it does not. Both have to give the same picture, or the arm is cut off where the case ends. So `HAND_BLEND_FILM_GLSL` and `ends` in `filmedLayer.tsx` are one calculation there and back: change them together, and check in a dark and in a lit room, on black and on a light background, with Bloom on and off.
- Seen through raised notes the arms are behind them: then nothing is laid over (`armsBehindNotes`).

# When a hand leaves

Seen from anywhere but straight above, a hand that leaves is never half clear: that looks like a ghost. The light goes out on it (`nfHandLight`, `HAND_LIGHT` in `handFade.ts`), from the arm to the fingertips, and it sinks into the dark with its outline whole. Only after that does it vanish by time (`HandPose.there`).

- All light on the skin takes part, or something of it hangs in the dark: a new light on hands comes before that factor in `meshHand.ts`, a draw over the skin multiplies with it itself (`WallLight.tsx`).
- It goes by where the hand is, and is exactly 1 on a hand that plays or waits: its foremost fingertip is never nearer than some 20 mm to the keys' front edge. Measure that anew when the hands change.
- In a lit room and before a light background there is no dark to hide it (`setShade`): it gets dim, and has to be out of the player's picture before its time is over. So the answer's ways end far before the keys.
