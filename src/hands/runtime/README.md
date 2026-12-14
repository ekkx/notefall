# Hand motion runtime (built files)

Built artifacts, copied in as they are; do not edit them here.

| File | What | sha256 (first 12) |
|---|---|---|
| `hands.js` + `hands.d.ts` | the client the app imports (`../motion.ts`): starts the Worker, opens the hand data, makes a song's motion, returns poses | `hands.js` 3128ac1e1a2e |
| `hands-worker.js` | the Worker script | 4e57739ca94a |
| `hands.wasm` | the WebAssembly module (used by the Worker and, for the poses, by the client) | 6d84aa6cdef8 |

The wasm is the build with the bone lengths of the hand model the app draws (`../meshHand.ts`), so no bone is stretched. Copy all four files over these when updating; a build with other proportions does not fit the model.

The hand data (`set.<hash>.bin`, ~7 MB) is not in the repository: it is hosted on the sample CDN under `hands/` and
downloaded by the Worker when hands are turned on (see `../motion.ts`).
