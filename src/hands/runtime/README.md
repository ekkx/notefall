# Hand motion runtime (built files)

Built artifacts, copied in as they are; do not edit them here.

| File | What | sha256 (first 12) |
|---|---|---|
| `hands.js` + `hands.d.ts` | the client the app imports (`../motion.ts`): starts the Worker, opens the hand data, makes a song's motion, returns poses | `hands.js` d404b4d2ddd0 |
| `hands-worker.js` | the Worker script | f0824c2c3135 |
| `hands.wasm` | the WebAssembly module (used by the Worker and, for the poses, by the client) | a201750ff502 |

The wasm is the build with the bone lengths of the hand model the app draws (`../meshHand.ts`), so no bone is stretched. Copy all four files over these when updating; a build with other proportions does not fit the model.

The hand data (`set.<hash>.bin`, ~7 MB) is not in the repository: it is hosted on the sample CDN under `hands/` and
downloaded by the Worker when hands are turned on (see `../motion.ts`).
