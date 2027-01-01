# notefall design system

How notefall's interface looks and behaves, and how to build UI that fits. Read this before adding or changing anything outside the 3D canvas.

**This document holds names, purposes and rules — never values.** Colours, sizes, durations and positions live only in code (`src/ui/kit/tokens.css`, `tailwind.config.js`, `GEOMETRY` in `src/ui/kit/Surface.tsx`). When a value changes, change the code; this document stays true. When a rule changes, change it here.

notefall makes falling-notes piano videos. The picture is the product: falling notes, a lit keyboard, particles. Every rule below exists to keep the interface quiet around that picture while staying clear enough for a long editing session.

**Where things live**

| What | Where |
|---|---|
| Design tokens (CSS variables) | `src/ui/kit/tokens.css` |
| The same tokens as Tailwind names | `tailwind.config.js` (`theme.extend`) |
| Component kit (react-aria + tokens) | `src/ui/kit/` (import from `./kit` / `../kit`) |
| Icons | `src/ui/kit/icons.tsx` (`Icon.*`, `LogoMark`) |
| Screen surfaces (islands, pill, sheets) | `src/ui/shell/` |
| Customize panel and its rows | `src/ui/Inspector.tsx`, `src/ui/controls.tsx`, `src/ui/look/` |
| Strings | `src/i18n/locales/{en,ja,pt-BR}/<namespace>.json` |

---

## Principles

1. **The picture is the product.** The brightest and most colourful thing on screen is always the user's video. The UI has no accent hue: `ink` on glass is the whole palette.
2. **Float, don't frame.** The canvas runs edge to edge. Controls are glass surfaces over it, never panels that box it in.
3. **One way to do a thing.** Each control lives in one place. One button, one slider, one menu, one disclosure — the kit's. Don't restyle them per screen.
4. **Few panels, by task.** Panels open from the Customize and Timeline toggles in the pill; Customize is already open on load, the Timeline starts closed.
5. **Touch the thing, not its number.** Where a setting has a visual form (a gradient, a curve, an image, a position), edit that form directly. Sliders are the fallback.
6. **Details carry the quality.** Alignment, type, motion and state changes make it feel premium. Decoration never stands in for them.

---

## Layout

Everything floats over a full-window canvas (the video, 16:9 unless the project's shape says otherwise, is letterboxed in the middle). Positions and heights come from `GEOMETRY` (`EDGE`, `BAR`, `PILL`, `PILL_BOTTOM`, `PANEL`, `GAP`); use it, not literals.

```
┌ song island ──────────────┐                     ┌ input island ───────────────┐
│ ◆notefall  File  name ●  ↶ ↷│                     │ MIDI input ▾  ● Record ▾ │ Export │
└───────────────────────────┘   loading island    └─────────────────────────────┘
                     canvas (video, letterboxed)         ┌ Customize ─┐
                                                           │ tabs  🔍    │
┌ Timeline (floating, optional) ───────────────────┐      │ sections…   │
└──────────────────────────────────────────────────┘      └─────────────┘
           ( ⏮ ⟲ ▶ ⟳ 🔁  0:20 ──●── 5:24 │ 1.0× 🔈 ⬡ ⛶ │ Customize  Timeline )
```

| Surface | Position | Notes |
|---|---|---|
| Song island | top-left, `EDGE` from the edges, height `BAR` | Wordmark = the app menu (shortcuts, language, report a bug, request a feature, GitHub, analytics switch, build). Then File (New, Open…, Open recent, Demo songs · Save, Save as… · Add audio…, Add hand video…, Convert audio to MIDI…, Save song as MIDI… · Export…), the song name (rename inline, a small dot when unsaved), Undo, Redo. |
| Input island | top-right | MIDI device menu, Record + ▾ ("Takes" with the count-in switch beside it, the takes, Clear all… after a confirm), divider, Export (the one primary button). During the count-in the island shows the beats as dots (the current one lands with the click), "Count-in" and Cancel (Esc); while a take records it holds only that take: red dot, elapsed time, notes so far · last note, and a red Stop. From the count-in until the take stops every other surface (song island, pill, Customize) steps aside (`shell/takeFocus.ts`). |
| Transport pill | bottom-centre, `PILL_BOTTOM` from the bottom, height `PILL` | Back to start, −10 s, play (one large icon, no disc), +10 s, loop (a playback mode, so it sits with these), time, scrubber, total │ speed, volume, reset camera, fullscreen │ Customize, Timeline. |
| Customize panel | right edge, from under the top islands to above the pill (`GAP` between), width `PANEL` | Open when the page loads (every time; closing it lasts for the session only) so the style options are noticed; the pill toggles it. Tabs + search, sections, footer with "Reset to defaults" and close. |
| Timeline | left edge, above the pill, up to the right edge (or to Customize when it's open) | Floating, never docked full-width. Starts closed; ⌘B or the pill toggles it. |
| Selection card | beside the selected notes, never over them, above the timeline / pill, left of Customize | See [Editing notes](#editing-notes). |
| Toast | centred, just above the pill | One at a time. |
| Loading island | top-centre, under the top islands | What is being prepared + progress: the piano sounds, a song's hands being made, audio being converted to MIDI (its row ends in a × that cancels; no percentage or time). One row each. The app stays usable. |
| Dialogs | centred over `scrim` | Export, confirmations, feedback, shortcut sheet. A file never asks its purpose in a dialog. |
| Drop overlay | the whole window, while a file is dragged over it | `scrim` with a dashed frame and what can be dropped. An audio or video file instead dims the window with `scrim-strong` and shows one tile per thing it can become (strong glass, icon over label; audio: two, video: three), equal and side by side in the middle; the pointer belongs to the nearest tile at any height (borders in the middle of the gaps, the outer tiles take everything beyond them), and that tile is filled `fill-selected`. Dropping does it. |
| Hand video setup | over the scene, the rest of the chrome steps aside | A temporary mode, never a separate screen: the 3D view stays visible behind it (finished look to confirm, see-through to adjust manually). One strong-glass bar at the top holds everything: what happened or what to do (one short line, no caption under it), the step's tools (the video's transparency slider in both steps, the octave stepper and Adjust manually in the confirm step, Reset to detected position in the manual step) and OK / Cancel. When the keys can't be found the bar says so and has one button (Remove video for a new video, Close on re-entry); there is no manual placement for that. Four white pins appear over the video only in the manual step. A third step, "Adjust visible area", shows a dashed frame over the keys with three drag handles (left, right, front), a key-name tag while a side is dragged, an edge-softness slider, Reset area and Done; the part outside the frame stays visible but dimmed while editing. No side or bottom panels. Esc cancels, Enter = OK. Entered after adding a video and from Customize / the timeline lane (the visible-area step from the same two places), never by hovering the canvas. |

**Behaviour of the chrome**

- Playing or paused, the islands and the pill fade out after a short idle without pointer movement (`src/ui/shell/idle.ts`), and the cursor over the canvas hides with them; any move, tap, wheel turn or Tab brings them back (the listeners sit in the capture phase, so a drag handler that stops its events cannot hide the chrome under a moving pointer). They never fade under an open menu, popover or dialog. Paused, they fade only once playback has started at least once in this page session (a first-time visitor sees them until they press play). While paused they also stay up under the selection card, the hand video setup, a focused text field and a held pointer button (a drag), and on an empty page (nothing loaded). Customize does not fade; it only steps the chrome aside while the mouse is over it (judged from where each pointer event lands, so a missed pointer-leave cannot keep the chrome away).
- While the mouse is over the Customize panel the islands and pill step aside (playing or paused), so the picture can be judged while tuning; they come back when the pointer leaves.
- Fullscreen fullscreens the app root, so all chrome comes along.
- Never stack glass on glass. Menus, pickers and dialogs sit beside their trigger, not over another glass surface. Popovers near the bottom keep clear of the pill (`containerPadding`).
- Below the minimum supported width (`App.tsx`) `UnsupportedScreen` is shown. Narrow layouts (phone / tablet) are not designed yet: when they are, the pill stays at the bottom and panels become sheets that slide up from it, with every primary control at least `touch-min`.

---

## Tokens

Use the Tailwind names in components. Raw colour values (`#…`, `rgba(…)`, `neutral-*`, `sky-*`…) don't belong in UI code. Values: `src/ui/kit/tokens.css`.

### Colour

| Token | Tailwind | Use |
|---|---|---|
| `--canvas` | `bg-canvas` | Behind everything; letterbox bars. Never a UI surface. |
| `--glass-fill` | `bg-glass` (via `nf-glass`, `nf-glass-strong`) | The UI material, the same on every surface. |
| `--glass-fill-solid` | `bg-glass-solid` | Fallback with no `backdrop-filter` or reduced transparency (automatic). |
| `--glass-edge` | `border-glass-edge`, `bg-glass-edge` | 1px edge of glass; dividers inside a surface. |
| `--ink` | `text-ink`, `bg-ink` | Text and icons people act on; primary fill; slider fill and knobs; focus ring. |
| `--ink-muted` | `text-ink-muted` | Labels, secondary text, inactive tabs. |
| `--ink-faint` | `text-ink-faint` | Hints, range ends, shortcut hints only. Never for something the user must read to act. |
| `--on-ink` | `text-on-ink` | Text / icons on an ink fill. |
| `--fill-hover` | `bg-fill-hover` | Hover wash. |
| `--fill-selected` | `bg-fill-selected` | Pressed toggles, active tab / segment, focused menu row. |
| `--fill-field` | `bg-fill-field` | Value fields, selects, segmented controls. |
| `--fill-track` | `bg-fill-track` | Unfilled slider / scrubber track. |
| `--fill-well` | `bg-fill-well` | Wells that hold a picture (preset chips, image picker). |
| `--record` | `bg-record` | The record dot. Nothing else. |
| `--danger` | `text-danger` | Text / icon of destructive actions (Delete, Remove audio, Clear recent). Never a fill. |
| `--scrim` | `bg-scrim` | Behind modal dialogs and the file-drop overlay. |
| `--scrim-strong` | `bg-scrim-strong` | The first-pause intro's dimming (the whole window but one note) and the drop overlay's choice for audio / video files. Nothing else. |
| `--logo-note` | — | The falling note in the logo. Brand only, never UI. |

The user's note colours are the only hues on screen. Preset thumbnails, the gradient bar and the colour picker's "In this song" row show them as content.

### Type

One family: **Geist** (`@fontsource-variable/geist`), falling back to Hiragino Sans / Noto Sans JP for Japanese. Numbers use tabular figures (set globally). No monospace, no second display face.

| Tailwind | Use |
|---|---|
| `text-display` | Dialog and sheet titles. |
| `text-title` | The wordmark. |
| `text-heading` | Section and panel headings. |
| `text-label` | Button and tab labels. |
| `text-body` | The base: labels, values, names, times. |
| `text-caption` | The floor (12px): hints, range ends, preset names. Nothing is smaller. |

The base size is set on `body`, not `html`, so `rem` stays 16px and Tailwind's spacing is untouched.

### Spacing, radius, size, shadow

- **Spacing** is Tailwind's default 4px scale: `0.5` between tabs / segments, `1` between buttons in an island, `1.5` island padding, `2` label to control, `3` between fields and between stacked surfaces (`GAP`), `4` screen margin and panel inset, `5` pill offset, `6` dialog inset.
- **Radius**: `rounded-round` islands, the pill, buttons, switches, toasts · `rounded-panel` panels, the selection card, dialogs · `rounded-tab` tabs, preset chips · `rounded-field` fields, selects, segments, lanes. Menus use the kit `Popover`'s radius.
- **Size**: `h-control-sm` compact controls · `h-control` text buttons · `h-icon-btn` icon buttons · `h-play` play · `h-bar` top islands · `h-pill` the pill · `w-panel` Customize · `w-card` the selection card · `touch-min` minimum touch target.
- **Shadow**: `shadow-glass` (built into `nf-glass`), `shadow-knob` for slider knobs and gradient stops.

### Glass

One material, applied with the class `nf-glass`: fill + `backdrop-filter` blur and saturation (`--glass-blur`) + 1px edge + `shadow-glass`. It falls back to the solid fill automatically. `backdrop-filter` re-blurs the WebGL canvas every frame, so keep the number of glass surfaces on screen small and measure frame time when adding one.

Surfaces that are read (menus, dialogs, pickers, tooltips, the selection card) take `nf-glass-strong`: the same fill, but the picture behind is held down (`--glass-dim`, `--glass-ceiling`) so that `ink-muted` text stays readable over a white one. Notices (toasts, the loading island) add `nf-notice`, which holds it down less: only `ink` text on them.

Never fade a parent of glass: the blur is off until the fade is over. Fade the glass itself, and a scrim by its color.

---

## Motion

Crisp and short. Things that open come in from where they were triggered with a strong ease-out and leave faster than they came. Classes live in `tokens.css`; they use the individual `scale` / `translate` CSS properties so they combine with Tailwind's transform utilities.

| Class / helper | What |
|---|---|
| `nf-press` | Press feedback (a slight shrink). Every kit button has it. |
| `nf-pop` | Popovers, menus, selects: grow from the trigger (`--trigger-anchor-point`), leave faster than they came. Built into the kit `Popover`. |
| `nf-tip` | Tooltips, quicker still. Built into `Tooltip`. |
| `nf-modal`, `nf-scrim-anim` | Dialogs stay centred and scale in; the scrim fades. Built into `Dialog`. |
| `nf-reveal-left` + `data-open` | A field that grows leftward out of the button that opens it and folds back into it (Customize search). |
| `nf-enter-right`, `nf-enter-up`, `nf-enter-fade`, `nf-enter-scrim` (a scrim with glass on it) + `nf-leaving` with `usePresence(open)` | Enter / exit of panels, toasts, cards. `usePresence` keeps the element mounted while it fades out. |
| Easing tokens | `--ease-out` (default for UI), `--ease-in-out` (things moving on screen), `--ease-drawer`. |

Rules: UI animation stays under 300 ms; never animate something triggered from the keyboard many times a day; selected-state backgrounds slide between options (tabs, segmented controls) rather than jump; `prefers-reduced-motion` keeps fades and drops movement.

---

### Waiting

- A wait shows its progress only once it has run `PROGRESS_SHOW_MS` (`kit/timing.ts`); a shorter one shows nothing. The loading island's rows and the look switch's ring share it. Hands made again after an edit have times of their own there: their row shows sooner, stays a moment once up, and goes with the new hands.
- Progress is the work's own: reported from where it is done, never a timer. A phase of unknown length moves toward, never to, the end of its share. The value never goes backwards and is full only when the work is over.
- Over the picture (the keyboard look switch) the still blurs and dims and a `ProgressRing` fills in the middle; no text, the ring carries an accessible label and a polite status. Elsewhere a `Progress` bar in the loading island.

---

## Interaction

- **Focus ring**: the `ink` ring from the class `nf-focus`. On react-aria controls it shows only for keyboard focus (`data-focus-visible`). A control pressed with the mouse doesn't keep focus (`useReleaseFocusAfterPointer`, mounted in `Layout`), so the next key goes to the app's shortcuts and the PC-keyboard piano and no ring appears. Text fields, sliders, menus and dialogs keep their focus.
- **States**: hover `fill-hover`; pressed / open `fill-selected` (`aria-pressed`, `aria-expanded`, `data-selected`); disabled 40% opacity.
- **Shortcuts**: global ones live in `src/ui/useGlobalShortcuts.ts` and are listed in the shortcut sheet (`?`). Letter keys play notes on the PC-keyboard piano, so don't add letter shortcuts; a shortcut that needs a letter takes Shift (Shift+R record, Shift+K add keyframe). Arrow keys move selected notes the way they look on screen: ↑ / ↓ along the fall, ← / → across the keyboard. Inputs stop propagation so typing never triggers shortcuts.
- **Mouse on notes** follows FL Studio's piano roll and does not change: click selects and drags, double-click opens the selection card, right-click deletes, right-drag erases, ⌥-click splits, ⌘-click adds to the selection, ⌘-drag selects a range, drag an edge to resize, wheel scrubs time. There is no note context menu.

---

## Components

All interactive pieces are react-aria components styled with the tokens. Import from the kit; extend the kit (small, additive) rather than styling a one-off.

### Kit (`src/ui/kit`)

| Component | Use |
|---|---|
| `Button` | Text button. `variant`: `quiet` (default), `primary` (one per screen: Export, a dialog's confirm), `field` (a button that sits on a field background), `danger` (destructive rows). `size`: `md` / `sm`. `icon`, `hint` (e.g. a shortcut). |
| `IconButton` | Icon-only. Required `label` (aria-label + tooltip), optional `shortcut`. Only for universal media / window controls: play, skip, volume, close, reset, undo, redo. `size="play"` is the white play disc. |
| `ToggleButton` | Labelled toggle (Customize, Timeline, Follow playhead). Selected = `fill-selected`. |
| `Tooltip`, `Kbd` | Hover / focus label with optional key caps. |
| `Switch` | On/off. |
| `Knob` | Rotary control for one level-like value (the master gain): drag up / down, wheel, arrows, double-click resets. Settings rows otherwise use sliders. |
| `SegmentedControl` | 2–5 short choices side by side. `present` rings values used by part of a mixed selection; `value={null}` selects nothing; `onClear` makes the choice optional (pressing the selected segment clears it). |
| `Select` | One of many (long option lists). |
| `Disclosure` | A row that folds content away ("More settings", "Advanced"). |
| `Progress` | Bar. `value={null}` where the share is not known: a piece runs along the track. |
| `ProgressRing` | Determinate ring for progress over a picture, where a bar has no room: the same track and fill tokens as `Progress`, starts at 12 o'clock, fills clockwise, round cap, no easing of its own. |
| `KnobThumb` | The slider knob for any react-aria `Slider`: centred on the track, grows on hover / drag. Put the track's centre line at `top-1/2`. |
| `Divider` | Rule between groups inside one surface. |
| `Popover`, `Menu`, `MenuPopover`, `MenuItem` (`icon`, `hint`, `danger`, `checked`), `MenuSeparator`, `MenuSection`, `MenuTrigger`, `SubmenuTrigger` | Menus and floating surfaces. Shortcut hints at the right edge in `ink-faint`; destructive rows `danger`. A menu popover passes the menu radius as its class (see `MenuPopover`) so the row highlight stays concentric with the edge; the kit `Popover` applies `rounded-panel` only when no radius class is passed. |
| `Dialog`, `DialogText` | Centred modal over the scrim. The title says what the dialog does, never a file or song name. Actions right-aligned, a quiet cancel then one primary, last. `dismissable={false}` for progress and destructive confirms. Never scrolls sideways: long words wrap. |
| `Island`, `Panel` | The glass surfaces (`strong` for read surfaces). |
| `showToast`, `ToastHost` | One toast at a time, optional action (with a shortcut `hint`). Callable from non-React code. Hovering holds it. |
| `usePresence` | Mount / unmount with an exit fade. |
| `GEOMETRY` | Screen geometry constants. |
| `Icon.*`, `LogoMark` | Icons and the logo. |

### Customize rows (`src/ui/controls.tsx`, `src/ui/look/`)

A settings tab is a stack of `Section`s (heading, optional feature switch via `enabledKey`, folds with an animated height); everyday rows first, the rest inside `Detail`. Sections are separated by `glass-edge` rules — no cards inside cards, no border around every block.

| Row | Use |
|---|---|
| `BoundSliderRow` / `SliderRow` | Number with a range: label left, editable value right, track below. Double-click the label resets; right-click opens the value menu. |
| `BoundSwitchRow` / `SwitchRow` | Boolean. |
| `SelectRow` | Enum: becomes a `SegmentedControl` when the options are few and short, a `Select` otherwise. |
| `BoundCountRow` | A small count (colours, stops): segments `2 3 4 5` instead of a slider. |
| `BoundColorRow` / `ColorRow` | Hex field + swatch; the picker opens beside the panel with an "In this song" row of colours the current look uses. `onRemove` adds a × after the swatch (gradient stops above two, any of them; the later ones move up). |
| `GradientStops` | The gradient as a bar with draggable stops (positions are edited only here; the rows below hold the colours). |
| `PresetSwatch` | The look presets as chips showing real shader renders (`src/ui/look/presets/*.jpg`) tinted with the user's colours. Regenerate with `scripts/capture-preset-thumbs.mjs` when a preset changes. |
| `ImagePicker` | A user image (note texture, stage background): the picture is the control — empty it's a drop / click well, set it shows the image, its name and Remove. |
| `KfMark`, `ScopeNote` | Keyframe marks and the "can't change over time" note (added automatically by the rows above when given `scopeKey` / a bound key). |

**Adding a setting**: add the key to `defaultSettings` (`src/store.ts`); if it should change over time, add it to the animatable lists in `src/midi/settingsKeyframes.ts`; add the row with a `Bound*Row` in the right section of `Inspector.tsx`; add the label to `inspector.json` in every language. The row then gets search, reset, keyframe marks and the right scope note for free.

### Screen pieces (`src/ui/shell/`, `src/ui/`)

`SongIsland`, `InputIsland`, `AppMenu`, `TakesPopover` (rendered by `Toolbar.tsx`, which holds their state), `TransportPill`, `LoadingIsland`, `ShortcutSheet`, `ScreenFrame` (the full-page fallback screens), `SelectionCard.tsx`, `TimelineEditor.tsx` / `Timeline.tsx`, `ExportSettingsDialog.tsx`, `ExportProgressModal.tsx`, `DropOverlay.tsx`, `FeedbackDialog.tsx`, `ConfirmModal.tsx` (`showConfirm` / `showAlert` from `confirm.ts`).

---

## Editing notes

- While paused, double-clicking a note opens the **selection card** beside the selection (a plain click, a new note or a range selection doesn't, so editing isn't covered by it): velocity (a value and a slider), hand (Left / Right), finger (1–5), and Delete.
- Mixed selections: velocity shows the range ("64–92") and a band on the track; dragging shifts every note by the same amount and keeps their differences, typing sets all. Hand and finger select nothing, ring the values in use and say "Mixed"; choosing one sets every selected note. Pressing the selected hand or finger again clears it (unassigned).
- A press anywhere off the card closes it, and so does any change of selection; the notes stay selected.
- Hand and finger are note data, saved in the project, and the virtual hands (alpha) play with them. How they look is set in Customize: Coloring → Left / right hand (left / right / unassigned colours) and Note labels → Show: pitch, finger or both (the finger sits at the keyboard end).
- Deletes don't show a toast; ⌘Z undoes them.
- **First-pause intro** (`ui/EditIntro.tsx`): the first time playback is paused with a note on screen (once per browser, in any project, the demo included), the whole window dims (`scrim-strong`, chrome too) except one note with a pulsing ring; a pointer acts out drag, drag an end and double-click on that note in a loop, and a card beside it lists the three gestures, lighting the one being shown (reduced motion: no pointer, all rows lit). It closes on its button, Esc, any press elsewhere (a press on the lit note goes on to the note) or when playback resumes. One card, never a multi-step tour.

## Keyframes

- Look changes over time are **keyframes**, marked ◆ — the word video editors use. Never call them pins in the UI (the code still says `pin` / `settingsKeyframes` internally).
- While the playhead sits on a keyframe, Customize shows a header ("Keyframe at 1:21", previous / next, a strip of all keyframes) and a ◆ before every setting that can change over time: filled when set at this keyframe, hollow when carried in from the keyframes around it.
- How the look comes to a keyframe is chosen in that header, by two pictures of the way to a ◆: little by little, or a cut. A ◆ that begins with a cut stands behind a line, in the header's strip and in the timeline's lane.
- Settings that can't change over time carry one line under the field: "Can't change over time. Applies to the whole song."
- With no keyframe under the playhead, show nothing about keyframes.
- The timeline's "Keyframes" lane holds them as ◆ (the current one filled); "Add keyframe" is the first button in the timeline header.

---

## Content

**Wording**

- Neutral and simple: common words, short sentences. Nothing chatty, apologetic, promotional or stiff.
- Every string goes through i18n. Each language is written for its own readers, never word for word from another. English is US English.
- Only what the user needs in order to act. No internals (models, codecs, decoding, APIs, raw error text): those go to the console. If the UI is clear without a text, leave the text out.
- One term per thing, the one the rest of the app and its menus use. Name things the way a pianist or video maker would: "Fall time", "Lowest key", "Keyframe", "Export", "Takes", "Customize".
- Buttons say what happens or what opens: "Export", "Add keyframe", "Discard and open", "Reset to defaults". Never "OK".
- Errors say what failed and what to do next.
- Sentence case everywhere. No uppercase labels, no letter-spacing on small text. No emoji, no exclamation marks.

**What shows**

- Label every app-specific action in words. Only universal media and window controls are icon-only, and each has an `aria-label` and a tooltip. The one exception is the virtual-hands toggle in the pill: icon-only, with a tooltip, to keep the pill short.
- Show state only when it matters, in concrete words ("Keyframe at 1:21"). No standing status lines.

**Before a UI change is done**, read every new or changed string in every language as a first-time user who knows only that language, see it on screen at the narrowest supported window, and check that no label is cut off.

## Icons

- 24px grid, 1.6px round stroke, `currentColor`, filled only where a solid reads better (play, pause, keyframe). The kit's buttons and menu rows size them.
- Add icons to the end of `src/ui/kit/icons.tsx` in the same style. Icons for app-specific actions always come with a text label.

---

## What reads as generated (never do these)

- Uppercase labels with wide letter-spacing.
- Monospace for ordinary numbers or labels "to look technical".
- Text under 12px.
- Standing status lines that explain nothing ("Editing: default look").
- An accent hue on UI chrome (blue buttons, coloured toggles). The UI is ink on glass.
- Cards inside cards, a border on every block, accent bars, gradients as decoration.

## Brand assets

- **Logo**: `LogoMark` (`src/ui/kit/icons.tsx`), also `public/favicon.svg`. Three keys in perspective with one falling note in `--logo-note`.
- **Share image**: `public/og-image.png` — a real render in a blue gradient colourway, with the wordmark and the tagline in the dark area above the keys (the tagline and descriptions live in `index.html`). Keep share images and promo stills as real renders, never drawn imitations of notes.
- **Fallback screens** (`ScreenFrame`): the same blue render as the backdrop (`src/ui/assets/backdrop-{wide,tall}.jpg`), a glass card over it.
