# Hand motion runtime (built files)

Built artifacts, copied in as they are; do not edit them here.

| File | What | sha256 (first 12) |
|---|---|---|
| `hands.js` + `hands.d.ts` | the client the app imports (`../motion.ts`): starts the Worker, loads the hand data, makes a song's motion, returns poses | `hands.js` b1c737fbb028 |
| `hands-worker.js` | the Worker script | d4700b4842c9 |
| `hands.wasm` | the WebAssembly module (used by the Worker and, for the poses, by the client) | edc6a6e9e4e5 |

The wasm is the build with the bone lengths of the hand model the app draws (`../meshHand.ts`), so no bone is stretched. Copy all four files over these when updating; a build with other proportions does not fit the model.

The hand data (`motion.<hash>.bin`, ~22 MB) is not in the repository: it is hosted on the sample CDN under `hands/` and
downloaded by the Worker when hands are turned on (see `../motion.ts`).
