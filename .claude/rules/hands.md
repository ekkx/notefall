---
paths:
  - "src/hands/**"
  - "src/keyboard/flashLights.ts"
---
# Virtual hands (beta)

Hands that play the loaded song. They come from the server. Start in `src/hands/Hands.tsx` (what is drawn each frame), then `handsKeeper.ts` (when hands are asked for), `serverHands.ts` (the keeper in the app) and `meshHand.ts` (mesh and skin).

## On and off
- Every switch for the hands goes through `setHandsEnabled`, and the key glow's own switch through `setKeyGlowEnabled`. Hands on turns the key glow off and hands off brings it back, in one undo entry, until the user has used the glow's own switch. Writing `handsEnabled` directly breaks that link.
- Hands are not mounted while a hand video shows. There are no hands for live playing.

## Asking for hands
- The answer is good for exactly the notes that were sent. Notes go out on the clock of the MIDI clip (speed map, trim and transpose applied, without the clip's offset), so moving the clip on the timeline moves notes and hands together and asks for nothing. Anything new that changes when or where notes sound has to go into `HandsTimeMap`.
- Send the notes, where the playhead is and nothing else: no names, no file, no sound. A new field has to be named in every text that says what is sent (`CLAUDE.md`, `requestHands.ts`, `public/llms.txt`, the privacy page). The app itself explains nothing about privacy: it links to that page from its menu.
- Requests go to `api.notefall.app` (`src/api.ts`); the check's key is `checkKey.ts`. Go by an error's `reason`, for an unknown one by `status`, never by its text.
- Whatever begins something that ends in new hands calls `handsSoon`.
- Pin a note's own hand and finger only when the user set them. Do not pin the MIDI tracks: they are often voices or staves. They decide the hands only when the user chose that (`effectiveHands.ts`).
- Velocity is sent raw. The user's velocity curve is for sound only.
- Edits in a row are one request, for the part that changed. The hands before play on until it is there. Another song shows no hands meanwhile. Another speed or pitch is a whole song and counts as one, so it is asked for only after a longer quiet.
- Hands that are wrong everywhere (`keeper.fits`: most notes no longer stand where theirs did, as after another speed or pitch) do not play on: they go away toward the player and come back with the new ones (`handsAway.ts`).
- A whole song is asked for with the playhead (`at`), and its blocks come from there on, then the ones before; each says its own frames' `shown`, `song` comes last. A stay that reaches the edge of what has arrived has no known beginning or end there. An answer that breaks off leaves what has arrived and is asked for again.
- Nothing goes out while the hands are not shown, whatever was under way: anything that sends asks `wanted` first. Nothing goes out before the time a refusal gave (`requestHands.ts`); a part with too much new music for the day (`minutes`) shuts only its own place, until fewer notes are changed there, and other edits go out without it (`askable` in `handsKeeper.ts`). Undo and redo take hands that were there.
- Lay a part in without blending: it ends where nothing differs any more.
- Notes are sent with the numbers a saved song comes back with (`asSaved` in `midi/serialize.ts`), so a saved project opens with its hands and asks for nothing. Change it together with what is written. Compare notes with `changesOf`, never by ids: a saved song comes back with new ones.
- A part that fails is asked for once more, then the whole song in its stead, with the fingering there is: once a place (`stead` in `handsKeeper.ts`), because it counts as a song. A place that failed for good is left out of the requests for other edits, or it takes them down with it.
- When an edit's hands could not be made, the hands are gone round every place that changed (`holes`) until hands were made again. They dissolve where they are and come back so: a way back from the keys would be a movement no note asks for. Never let hands play notes they were not made for. The user is told a reason once, not at every edit (`isNews` in `ui/handsError.ts`).
- Anything asynchronous the picture needs is registered with `trackHandsWork`, or an export misses it.
- Hands are there only when they are made and their models are loaded. Models that do not load are told like hands that could not be made (`setHandsUndrawn`), or an export goes on without them and says nothing.
- No hands show before `warmHands.ts` has made what drawing them needs, or the picture stands still at the first one. To check: that frame brings no program.

## Poses and keys
- A pose is a pure function of `currentSongTime()`. Keep no easing or state between frames, or seeking and the export draw something else. The one exception is `handsAway.ts`: it follows the wall clock, and on another clock (`clockEpoch()`) it is at its end at once.
- `Keyboard` runs before `Hands` in a frame and asks for the same pose (`handKeyPress.fill`), so the keys go down as far as the fingers push them (`pushedKeys.ts`). Change a pose in `poseAt` of the `DrawnHands`, not in the mesh: otherwise keys and fingers come apart.
- The mesh turns about the joints of `DRAWN_HAND` (`handPose.ts`), not about those in the model file. The two belong together: with the file's joints the skin shifts by millimetres.
- The forearm takes only its direction from the pose's elbow; its length is always that of `DRAWN_HAND`. Whatever moves a hand has to move the elbow with it, or the wrist bends.
- The ways in and out are in the answer: the app adds no movement. A hand and its arm go together, by the pose alone, the further they are past the keys (`thereByPlace`), and are gone before they rest: nobody is to notice a hand down there. One that plays loses nothing.
- Every hand mesh has `raycast` switched off, or it takes the clicks meant for keys and notes. Do the same for anything added to the group.

## Files on the CDN
- The models are served under content-hashed names that never change. A new version is a new name in `meshHand.ts`, uploaded before the release that uses it.
- `HANDS_PROXY_TARGET` makes the dev server pass `/v1:…` on. `VITE_HANDS_MODEL_URL` (base, ending in `/`) tries models that are not uploaded. Their server must send `Access-Control-Allow-Origin`.

## Skin and light
- There are two skins: the standard one inside `meshHand.ts` and the photoreal one in `skin/`. A change to shared parts (`handFade.ts`) has to be checked in both looks. `handsBrightness` and `handsFlashLight` act only on the standard skin.
- The hands take the hit lights from `keyboard/flashLights.ts`, filled by `Keyboard`, so keys and hands agree. Use `handIntensities`, not `intensities`: it leaves out the dip on a repeated note, which would make the hands pulse.
- The light positions there are local to the keyboard and the hands are in world space: add `KEYBOARD_Y`, or the hands get almost no light.
- Toward the player hands and arms lose their opacity (`handFade.ts`): what stands behind shows through, never a mix toward one color. The opaque mesh leaves out what is not whole, a second one draws it after a pass for depth only, the farther arm first. Discards must be the same in every pass.
- Whatever goes by the hands' outline has to go by their opacity too, or a patch in the shape of an arm shows on a bright background: the shade on the keys, the camera's mask (`filmedMask.ts`), layers behind the arms that are drawn after the filmed layer (`film.picture`).
- An arm that reaches far across has its elbow before the fade ends: the clear end of the model stays.
- In the photoreal look the lit keys' own light has a shorter reach than the rest (`nfKeysK`): fingers are brightest, the back of the hand less, the forearm least. The hands' shadow map has to cover the forearms (`ARMS_Y` in `ContactPasses.tsx`), or a bright edge shows where it ends.
- In the standard look the hands cast no shadow on the keys. The photoreal look does this in `scene/ContactPasses.tsx`.

## Motion blur (`motionBlur.ts`)
- Playback switches between blurred and plain frames all the time, so the two paths must give the same picture. Any difference in color space or tone mapping flickers over the whole frame. Test with Bloom on and off: Bloom on renders into the composer's buffer (linear), Bloom off to the canvas through targets that hold sRGB-encoded color.
- Layers ask `isLinearTarget` (`scene/linearTarget.ts`), not whether Bloom is on: the blur's own targets count too.
- The exposure is a time in song seconds (times the playback rate), never the frame delta, so preview and export match at any fps.
- In the photoreal look the scene behind the hands is drawn once per group of samples, with the hands' shadow for that group's pose. With a single one, a light rim shows around moving fingers.
- three reads `renderTarget.scissor` inside `setRenderTarget`: set the scissor first, then bind.

Cost and measurements: `docs/internals/hands.md`.
