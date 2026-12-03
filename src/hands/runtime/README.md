# Hand motion runtime (built files)

Built artifacts, copied in as they are; do not edit them here.

| File | What | sha256 (first 12) |
|---|---|---|
| `hands.js` + `hands.d.ts` | the client the app imports (`../motion.ts`): starts the Worker, loads the hand data, makes a song's motion, returns poses | `hands.js` 2620ed3db9ea |
| `hands-worker.js` | the Worker script | 51f7d26dd9c1 |
| `hands.wasm` | the WebAssembly module (used by the Worker and, for the poses, by the client) | b53855886b96 |

The wasm is the build with the bone lengths of the hand model the app draws (`../meshHand.ts`), so no bone is stretched. Copy all four files over these when updating; a build with other proportions does not fit the model.

The hand data (`motion.<hash>.bin`, ~22 MB) is not in the repository: it is hosted on the sample CDN under `hands/` and
downloaded by the Worker when hands are turned on (see `../motion.ts`).
