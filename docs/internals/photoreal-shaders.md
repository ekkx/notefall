# Photoreal shaders on Windows: measurements

Chrome 159, ANGLE on Direct3D 11, RTX 3060 Laptop, December 2026. Link time with no shader cache, one program at a time unless it says otherwise. All of it is Direct3D's compiler on the processor (the same source given to `D3DCompile` directly takes as long), so a slower processor takes longer whatever its graphics card. Metal needs a fraction of a second for any of them.

| Program | before | after |
|---|---|---|
| hands, prepass | 200 s (the three at once) | 5.0 s |
| hands, silhouette ring | the prepass's program | 2.9 s |
| hands, main pass | 200 s | 0.3 s |
| hands, see-through part | 208 s | 0.3 s |
| white keys | 9.4 s | 3.5 s |
| black keys | 4.2 s | 1.4 s |

What took the time in the prepass, each step on top of the one before:

| Step | link time |
|---|---|
| as it was, with every dev switch a uniform | 200 s (with the two others) |
| dev switches as constants | 17 s |
| the skin's relief worked out once, not for each colour | 14 s |
| the marches and strips in one place each; the fallboard's cut through the same closed form as the whole sheet | 10 s |
| no vector component written through a loop index (`act[k] = …` becomes a `switch` for each write) | 6 s |
| the sheet's visible parts and the relief's four reads as loops | 4 s |

These steps were timed with four outputs, of which only the first is built at the link; packed into one, with all it writes, the prepass takes 5.0 s.

What did not help: bounds of their own for the loops, and two loops over the lit keys instead of one. For the keys a constant bound with a `break` or `continue` is the better one: Metal draws them about 1 ms faster so (of 27, 3200 x 1800).

A program with several targets is built for its first output when it is linked, and again for all of them by the first draw: 4.7 s to link and 4.8 s in the draw for the prepass with four targets, 2.2 s and 2.4 s for the ring with two. With one target the draw takes 2 ms.

How to measure: link in a page with `KHR_parallel_shader_compile` and poll `COMPLETION_STATUS_KHR`; use a fresh browser for every run, because it keeps finished programs. `WEBGL_debug_shaders` gives the translated source.
