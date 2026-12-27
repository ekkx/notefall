---
paths:
  - "src/App.tsx"
  - "src/main.tsx"
  - "src/firstVisit.ts"
  - "src/ui/Layout.tsx"
  - "src/ui/Toolbar.tsx"
  - "src/ui/Viewport.tsx"
  - "src/ui/Inspector.tsx"
  - "src/ui/controls.tsx"
  - "src/ui/confirm.ts"
  - "src/ui/ConfirmModal.tsx"
  - "src/ui/DropOverlay.tsx"
  - "src/ui/dropChoice.ts"
  - "src/ui/useGlobalShortcuts.ts"
  - "src/ui/shell/*.{ts,tsx}"
---
# UI shell

How the app's frame is put together. How it looks and behaves is in `docs/design-system.md`, which loads with `src/ui/`. Entry: `src/App.tsx`, then `src/ui/Layout.tsx`.

## Start
- `App` renders exactly one tree: no WebGL, window too narrow, or `Layout`. Nothing that creates a canvas or an audio context may run in the first two.
- `./firstVisit` stays the first import in `main.tsx`. It checks whether anything is stored for the site, and i18n stores the language as soon as it loads.
- The first visit opens a demo: not playing, not marked as changed, no usage event, and only if the visitor has not started anything meanwhile. Every later visit starts empty.

## Layout
- `Layout` must not subscribe to `settings`: it is the parent of everything, so every slider step would render the whole app. Settings go to the engine inside `useStore.subscribe`. A new engine setting needs both the first sync and the comparison there.
- Do not use a render prop on the `DropZone`, for the same reason.
- Overlays go through react-aria's portals, which `Layout` redirects to the app root in fullscreen. Anything put into `document.body` by hand is invisible there.
- Glass surfaces have a `backdrop-filter`, so `position: fixed` inside them is relative to the panel. Portal menus out of it.
- Panel state that is not part of the song lives in `shell/uiState.ts` and is not stored. `timelineEditorOpen` is the exception inside `Settings`: `loadProject` keeps the window's current value.
- What keeps the islands from fading is decided in one place, `shell/idleHolds.ts`. Read the result with `useChromeHidden`.

## Dropping and opening files
- There is one `DropZone` around the whole app. A drop well inside a panel has to stop the drag events, or the app takes the file as well.
- Never test for `'Files'` in `getDropOperation`: react-aria's `DragTypes` holds MIME types, so the check is always false and no drop arrives. Accept everything and look at the file in `onDrop`.
- While dragging, only the MIME type is known, and some browsers do not tell it. After the drop the file name decides. A new file type goes into `dragKind`, the `onDrop` branches and File > Open.
- File > Open asks about unsaved changes only after the file is picked, because audio and video are added to the session and do not replace it.

## Dialogs and shortcuts
- `showConfirm` and `showAlert` work from any module. A second call closes the first one, whose promise becomes `false`: treat `false` as "do nothing".
- Failures the user has to know about are shown with `showAlert({ tone: 'error' })`, never only logged.
- Shortcuts that must beat the browser or a focused button (Space, ⌘S, ⌘O, ⌘B) listen in the capture phase. The others stay in the bubble phase, so that sliders and lists keep their arrow keys.
- "Is the user typing?" must look at the input's type: react-aria's switches and sliders contain hidden inputs, and shortcuts would stop working after a click on one.
- The browser's context menu is blocked on the canvas only, where a right click deletes a note.

## Customize panel (`Inspector.tsx`, `controls.tsx`)
- Use the `Bound*` rows. They read the value of the targeted keyframe, subscribe to one key and make one undo entry per gesture. A row written by hand has to use `useEffectiveSetting`, `beginSettingsEdit` / `endSettingsEdit` and `scopeKey`.
- The panel itself must not subscribe to all of `settings`: one slider step would render every row.
- Wrap a control that is not a row in `SearchableBlock`, or the search hides it and its section.
- A section switch that changes more than its own key gets `onEnabledChange` (hands, key glow, floor reflection).
- Presets and room types are not stored. The row shows the one the values match, else Custom.
- Choosing another material also brings that material's lights (`lightsForMaterialSwitch`). Keep this when adding a material.
