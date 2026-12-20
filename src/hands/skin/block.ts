import { WHITE_KEY_LENGTH, NOTE_HIT_Y } from '../../keyboard/layout'
import { BOUNCE, REAL, f } from './consts'

/** The key-light block (replaces the legacy Gaussian one); `contactApply` = the contact shadow / AO is compiled in. */
export function realSkinBlock(contactApply: boolean): string {
  const R = REAL
  return `
          // three's own lights (the scene's dim ambient / directional) reach the skin as in the default look, shadowed by the overhead
          // light's shadow map and the screen-space AO; the emitters below carry their own occlusion
          // (the room's colour tints them exactly as it tints the keys' own three.js-lit shade: the room is lit by the blue line, so an untinted warm
          // skin tone here showed up as a faint yellowish patch where a normal faces the overhead light)
          // skin realism: the crease (cavity) and relief strength read off the model's own normal map, the roughness map's value
          float cavC = 0.0, relief = 0.0, cavAO = 1.0, specOcc = 1.0;
          // screen-space derivatives are taken here, in uniform flow, and reused below (the branches that need them are per-pixel)
          #if defined( USE_NORMALMAP_TANGENTSPACE )
          float nfUvFw = length(fwidth(vNormalMapUv));
          #endif
          float mapRough = 0.5;
          #if defined( USE_NORMALMAP_TANGENTSPACE )
          {
            float eU = uSkinCav.y / 2048.0, lodC = uSkinCav.x;
            float dv = (textureLod(normalMap, vNormalMapUv + vec2(eU, 0.0), lodC).x - textureLod(normalMap, vNormalMapUv - vec2(eU, 0.0), lodC).x
                      + textureLod(normalMap, vNormalMapUv + vec2(0.0, eU), lodC).y - textureLod(normalMap, vNormalMapUv - vec2(0.0, eU), lodC).y) * 2.0;
            cavC = clamp(-dv * uSkinCav.z, -1.0, 1.0); // + in creases (concave), - on ridges
            relief = clamp(length(mapN.xy - (textureLod(normalMap, vNormalMapUv, 4.0).xy * 2.0 - 1.0)) * 2.0, 0.0, 1.0);
          }
          #endif
          #ifdef USE_ROUGHNESSMAP
          mapRough = roughnessFactor;
          #endif
          cavAO = 1.0 - uSkinSw.w * uSkinQ2.x * max(cavC, 0.0);
          specOcc = 1.0 - uSkinSw.w * uSkinQ2.y * max(cavC, 0.0);
          vec3 nfDif = totalDiffuse, nfOth = outgoingLight - totalDiffuse;
          bool nfSssRead = false, nfSssOn = false; vec2 nfSssUv = vec2(0.0);
          #ifdef NF_SSS
          nfOut1 = vec4(0.0); nfOut2 = vec4(1.0); nfOut3 = vec4(0.0, 0.0, 0.0, 1.0);
          nfSssOn = uSssMode > 0.5;
          vec3 nfSssEv = vec3(0.0), nfSssOv = vec3(0.0);
          float nfSssFw = fwidth(vViewPosition.z);
          if (uSssMode > 1.5) {
            nfSssUv = vNfClip.xy / vNfClip.w * 0.5 + 0.5;
            if (uSssHalf > 0.5) {
              // the prepass is half size: the four nearest texels, bilinear weights times a match of their view depth to this pixel's (a texel on another
              // surface, across a silhouette or a finger gap, never contributes; a pixel with no matching texel lights itself)
              vec2 st = nfSssUv * uSssSize - 0.5;
              vec2 fb = floor(st), ff = st - fb;
              float zc = vViewPosition.z, tol = 0.008 + 2.5 * uSssDiv * nfSssFw;
              float ws = 0.0;
              // the silhouette ring (a thin band along every outline and depth step, marked from the half-size coverage) was lit at full size by a
              // second prepass restricted to it: those pixels read their own E / O, which carry the 1-2 px grazing rim a half-size target cannot hold (a
              // half-size texel steps the outline by 2 px). The view depth tells that the full-size texel is the surface this pixel shows.
              if (uSssRing > 0.5) {
                vec4 e2 = textureLod(uSssE2, nfSssUv, 0.0);
                vec4 o2 = textureLod(uSssO2, nfSssUv, 0.0);
                if (e2.a > 0.5 && abs(o2.a - zc) < 0.004 + 3.0 * nfSssFw) { nfSssEv = e2.rgb; nfSssOv = o2.rgb; ws = 1.0; }
                else {
                  // a pixel the multisampled main pass shades although its centre is outside the surface (an outline's partly covered pixels) has no
                  // texel of its own: it takes the full-size neighbour on the same surface that is closest in depth
                  vec2 px = 1.0 / vec2(textureSize(uSssE2, 0));
                  float best = 0.004 + 3.0 * nfSssFw;
                  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
                    vec2 tuv = nfSssUv + vec2(float(i), float(j)) * px;
                    vec4 e3 = textureLod(uSssE2, tuv, 0.0);
                    vec4 o3 = textureLod(uSssO2, tuv, 0.0);
                    float dz = abs(o3.a - zc);
                    if (e3.a > 0.5 && dz < best) { best = dz; nfSssEv = e3.rgb; nfSssOv = o3.rgb; ws = 1.0; }
                  }
                }
              }
              if (ws < 0.5)
              for (int i = 0; i < 4; i++) {
                vec2 o = vec2(float(i & 1), float(i >> 1));
                vec2 tuv = (fb + o + 0.5) / uSssSize;
                vec4 o4 = textureLod(uSssO, tuv, 0.0);
                vec4 e4 = textureLod(uSssE, tuv, 0.0);
                float wb = (o.x < 0.5 ? 1.0 - ff.x : ff.x) * (o.y < 0.5 ? 1.0 - ff.y : ff.y) + 1e-3;
                float ok = (e4.a > 0.5 && abs(o4.a - zc) < tol) ? 1.0 : 0.0;
                nfSssEv += e4.rgb * wb * ok; nfSssOv += o4.rgb * wb * ok; ws += wb * ok;
              }
              nfSssRead = ws > 0.05;
              if (nfSssRead) { nfSssEv /= ws; nfSssOv /= ws; }
              else if (uSssSkipFull > 0.5) {
                // (the main pass never lights itself in this mode: the branch below must stay a uniform one, or the GPU runs the whole lighting block for
                // every pixel) a pixel just outside the prepass's coverage (the ring at a silhouette half a texel wide) takes the nearest covered texel of the
                // 4 x 4 around it, the one whose view depth is closest to its own
                float best = 1e9;
                for (int j = -1; j <= 2; j++) for (int i = -1; i <= 2; i++) {
                  vec2 tuv = (fb + vec2(float(i), float(j)) + 0.5) / uSssSize;
                  vec4 o4 = textureLod(uSssO, tuv, 0.0);
                  vec4 e4 = textureLod(uSssE, tuv, 0.0);
                  float dz = abs(o4.a - zc) + (e4.a > 0.5 ? 0.0 : 1e3);
                  if (dz < best) { best = dz; nfSssEv = e4.rgb; nfSssOv = o4.rgb; }
                }
              }
            } else {
              nfSssRead = textureLod(uSssE, nfSssUv, 0.0).a > 0.5 || uSssMode > 3.5;
              nfSssEv = textureLod(uSssE, nfSssUv, 0.0).rgb; nfSssOv = textureLod(uSssO, nfSssUv, 0.0).rgb;
            }
          }
          #endif
          if (nfSssRead || uSssSkipFull > 0.5) {
            #ifdef NF_SSS
            // subsurface transport: the diffuse irradiance blurred in the prepass (the skin's diffusion profile), albedo applied after it; everything else from the prepass too
            outgoingLight = diffuseColor.rgb * nfSssEv + nfSssOv;
            #endif
          } else {
          { // the room: the keys own room (the scenes lights x the keys exposure and tint; the lights were scaled like the keys in the material patch)
          float nfRg = uKeyGrade.x;
          nfDif *= cavAO * nfRg * uFit4.rgb; nfOth *= cavAO * nfRg * uFit4.rgb; }
          vec3 nMapW = normalize(inverseTransformDirection(normal, viewMatrix));
          vec3 nGeoW = normalize(inverseTransformDirection(nonPerturbedNormal, viewMatrix));
          ${contactApply ? `{ float nfC = mix(1.0, nfContact(vSkinW, nMapW), uSkinQ3.w); nfDif *= nfC; nfOth *= nfC; }` : ''}
          vec3 vW = normalize(cameraPosition - vSkinW);
          float noV = clamp(dot(nMapW, vW), 0.0, 1.0);
          vec3 albT = diffuseColor.rgb * cavAO;
          vec3 nR = nMapW, nG = nMapW, nB = nMapW;
          #if defined( USE_NORMALMAP_TANGENTSPACE )
          if (uSkinSw.z > 0.5) {
            // with the subsurface transport on (the irradiance itself is diffused, per colour, after lighting) every colour keeps the sharp (blue) normal: no scattering counted twice
            float nfLodR = nfSssOn ? uSkinSss.z : uSkinSss.x, nfLodG = nfSssOn ? uSkinSss.z : uSkinSss.y;
            // the skin's diffuse light is scattered over a few tenths to a few mm (blue least, red most), so each colour sees the normal map
            // blurred to its own scattering radius (a lower mip: 3.7 texels / mm), and the mm-scale relief only as far as its scale survives that blur;
            // the glint (below) keeps the full detail
            vec3 mR = textureLod(normalMap, vNormalMapUv, nfLodR).xyz * 2.0 - 1.0; mR.xy *= normalScale; mR = nfSkinMicroK(mR, vNormalMapUv, uSkinSss.w * 0.03, nfUvFw);
            vec3 mG = textureLod(normalMap, vNormalMapUv, nfLodG).xyz * 2.0 - 1.0; mG.xy *= normalScale; mG = nfSkinMicroK(mG, vNormalMapUv, uSkinSss.w * 0.15, nfUvFw);
            vec3 mB = textureLod(normalMap, vNormalMapUv, uSkinSss.z).xyz * 2.0 - 1.0; mB.xy *= normalScale; mB = nfSkinMicroK(mB, vNormalMapUv, uSkinSss.w * 0.6, nfUvFw);
            nR = normalize(inverseTransformDirection(normalize(tbn * mR), viewMatrix));
            nG = normalize(inverseTransformDirection(normalize(tbn * mG), viewMatrix));
            nB = normalize(inverseTransformDirection(normalize(tbn * mB), viewMatrix));
          }
          #endif
          nR = normalize(mix(nR, nGeoW, ${f(R.NORMAL_BLUR[0])}));
          nG = normalize(mix(nG, nGeoW, ${f(R.NORMAL_BLUR[1])}));
          nB = normalize(mix(nB, nGeoW, ${f(R.NORMAL_BLUR[2])}));
          vec3 nS = normalize(mix(nMapW, nGeoW, 0.3));
          // (no room lamp and no ambient dome on the skin: the line lamp over the keys' front is the keys' front-to-back gradient, a fit on the key plane, and the room
          // reaches the skin through the scene's own lights x the keys' exposure and tint (above); a dome or the lamp here counted the room twice, and the lamp's 1/r near
          // field put a pale patch on every wrist / back that tilts toward the player, lit or not)
          // the lobe's roughness: oily where the model's maps and the relief say smooth, drier (rougher) in creases and fine relief
          float rgh = ${f(R.ROUGH)};
          if (uSkinSw.y > 0.5) {
            float oil = clamp(1.0 - mapRough, 0.0, 1.0);
            oil *= 1.0 - clamp(1.5 * relief + 0.8 * max(cavC, 0.0), 0.0, 1.0);
            rgh = mix(uSkinQ2.w, uSkinQ2.z, oil);
          }
          vec3 dbgV = vec3(0.0); float dbgBest = -1000.0; vec3 dbgAcc = vec3(0.0); float dbgESum = 0.0, dbgEBum = 0.0;
          if (uSkinView > 12.5 && uSkinView < 19.5) {
            if (uSkinView < 13.5) dbgV = vec3(mapRough);
            else if (uSkinView < 14.5) dbgV = vec3(max(cavC, 0.0), max(-cavC, 0.0), 0.0);
            else if (uSkinView < 15.5) dbgV = vec3(relief);
            else if (uSkinView < 17.5) dbgV = vec3(rgh);
            else if (uSkinView < 18.5) dbgV = vec3(length(fwidth(vNormalMapUv)) / length(fwidth(vSkinW)) * 0.1); // UV per wu / 10
            else dbgV = diffuseColor.rgb;
          }
          if (uSkinView > 19.5) {
            vec3 sA = vec3(vSkinW.x, nfWallY(), uWallB + uSkinDbg2.y * uWall.y);
            vec3 pA = vSkinW + nGeoW * 0.01;
            vec3 sc0 = (uNfShadowMat * vec4(pA, 1.0)).xyz * 0.5 + 0.5;
            vec3 sc1 = (uNfShadowMat * vec4(sA, 1.0)).xyz * 0.5 + 0.5;
            float inMap = 0.0, occD = 0.0, deepest = -1.0;
            for (int k = 0; k < 12; k++) {
              float tk = (float(k) + 0.5) / 12.0;
              vec3 sc = mix(sc0, sc1, tk);
              if (sc.x < 0.0 || sc.x > 1.0 || sc.y < 0.0 || sc.y > 1.0) continue;
              inMap += 1.0 / 12.0;
              float zb = 1.0 - textureLod(uNfShadowMap, sc.xy, 0.0).r;
              if (zb < 0.999) deepest = max(deepest, (sc.z - zb) * uNfShadowP.z);
              occD += step(zb + 0.01 / uNfShadowP.z, sc.z) * step(zb, 0.999) / 12.0;
            }
            if (uSkinView > 23.5) { vec4 tt = textureLod(uNfShadowMap, sc0.xy, 0.0); dbgV = vec3(tt.r > 0.001 ? 1.0 : 0.0, tt.g > 0.001 ? 1.0 : 0.0, sc0.z > 0.5 ? 1.0 : 0.0); } else
            if (uSkinView < 20.5) dbgV = vec3(occD);
            else if (uSkinView < 21.5) dbgV = vec3(inMap);
            else if (uSkinView < 22.5) dbgV = vec3(deepest > 0.05 ? 1.0 : 0.0, deepest > -0.2 && deepest <= 0.05 ? 1.0 : 0.0, deepest < -0.99 ? 1.0 : 0.0);
            else {
              float zb0 = 1.0 - textureLod(uNfShadowMap, sc0.xy, 0.0).r;
              float d0 = (sc0.z - zb0) * uNfShadowP.z;
              dbgV = vec3(d0 > 0.3 ? 1.0 : 0.0, d0 < -0.3 ? 1.0 : 0.0, zb0 > 0.999 ? 1.0 : 0.0);
            }
          }
          if (uSkinView > 29.5 && uSkinView < 30.5) dbgV = vec3(fract(vSkinW.x * 4.0)); // dev: a ramp, to calibrate the display transform
          if (uSkinView > 30.5 && uSkinView < 31.5) dbgV = albT / max(cavAO, 0.01); // dev: the albedo the light meets (map x colour x brightness)
          if (uSkinView > 39.5 && uSkinView < 49.5) { // dev, with the camera curve in mode 2 (linear out): 40 n.z, 41 n.y (map normal), 42 geometric n.z, 43 geometric n.y, 44 / 45 irradiance fraction of the strongest slot on the shading / geometric normal
            vec3 Sx = vec3(0.0); float bx = -1000.0;
            for (int fi = 0; fi < NF_LN; fi++) { if (NF_LH(fi) < 0.005) continue; vec2 Lq = NF_LXY(fi) + vec2(uShadow.w, 0.0); if (-abs(vSkinW.x - Lq.x) > bx) { bx = -abs(vSkinW.x - Lq.x); Sx = nfWallSv(vSkinW, nGeoW, Lq); } }
            if (uSkinView < 40.5) dbgV = vec3(max(nMapW.z, 0.0)); else if (uSkinView < 41.5) dbgV = vec3(abs(nMapW.y)); else if (uSkinView < 42.5) dbgV = vec3(max(nGeoW.z, 0.0)); else if (uSkinView < 43.5) dbgV = vec3(abs(nGeoW.y)); else if (uSkinView < 44.5) dbgV = vec3(max(dot(Sx, nMapW), 0.0)) * 100.0; else if (uSkinView < 45.5) dbgV = vec3(max(dot(Sx, nGeoW), 0.0)) * 100.0;
            else { vec3 Sbx = nfRectS(vSkinW, vec3(NF_LXY(0).x, ${(NOTE_HIT_Y - WHITE_KEY_LENGTH / 2).toFixed(4)}, 0.0), vec3(${(0.1175).toFixed(4)}, 0.0, 0.0), vec3(0.0, ${(WHITE_KEY_LENGTH / 2).toFixed(4)}, 0.0)) * ${f(BOUNCE)}; if (uSkinView < 46.5) dbgV = vec3(max(dot(Sbx, nGeoW), 0.0)) * 100.0; else if (uSkinView < 47.5) dbgV = vec3(max(dot(Sbx, nMapW), 0.0)) * 100.0; else if (uSkinView < 48.5) dbgV = vec3(length(Sbx)) * 100.0; else dbgV = vec3(max(-Sbx.z, 0.0)) * 100.0; }
          }
          float thickMm = uSkinView > 24.5 && uSkinView < 25.5 ? nfSkinThick(vSkinW + nGeoW * 0.004) * 100.0 : 0.0;
          if (uSkinView > 24.5 && uSkinView < 25.5) dbgV = vec3(thickMm / 20.0); // dev: thickness along the light axis, 20 mm = 1
          float thin = smoothstep(0.35, 0.95, 1.0 - noV);
          if (uFlashStrength > 0.001) {
            vec3 sumDs = vec3(0.0), sumDb = vec3(0.0), sumOs = vec3(0.0), sumTr = vec3(0.0);
            // what the marches take away, measured by the half-size prepass as shares of the light that arrives: per colour for the sheet (the hand's shadow on it:
            // the slot's visibility, weighted by its unshadowed irradiance), and one for the key tops' bounce
            vec3 vsN = vec3(0.0), vsD = vec3(0.0); float vbN = 0.0, vbD = 0.0;
            vec3 nCh[3] = vec3[3](nR, nG, nB);
            // Shadow clusters (CPU, Keyboard.tsx): runs of adjacent lit keys share the hand's shadow visibility. Each key's own unshadowed light stays exact; the march toward the
            // sheet (and toward the key tops for the bounce) is made once per cluster, toward the union of its members' sheets, and its visibility applies to every member's light.
            float clId = -1.0, clVb0 = 1.0, clVb1 = 1.0; vec3 clHH = vec3(1.0); bool clHaveH = false, clHaveB0 = false, clHaveB1 = false;
            for (int fi = 0; fi < NF_LN; fi++) {
              float fInt = NF_LH(fi);
              if (fInt < 0.005) continue;
              vec3 cF = NF_LC(fi) * fInt;
              vec2 Lk = NF_LXY(fi) + vec2(uShadow.w, 0.0);
              if (uCull.z > 0.5 && (Lk.x < uHandX.x - uCull.x * 1.4 - 0.1 || Lk.x > uHandX.y + uCull.x * 1.4 + 0.1)) continue;
              if (uSkinOnly.x > -900.0 && abs(Lk.x - uSkinOnly.x) > 0.06) continue;
              float y0 = nfWallY();
              vec4 clD = NF_LCL(fi);
              if (clD.z != clId) { clId = clD.z; clHaveH = false; clHaveB0 = false; clHaveB1 = false; }
              float clX = clD.x + uShadow.w;
              // Perf skip (invisible): a slot whose direct light on this pixel is bounded below what the display can show (the sheet's form factor is at most its area over
              // pi d^2, times the emission lobe, the sheet's radiance, the colour and the strength; 0.0008 is under 3/255 in sRGB) is neither walked past the black keys nor
              // marched, nor glinted, nor sent through the thin parts. Many lit keys (no slot cap) would otherwise pay all of that for every one of them. The key tops' bounce below is its own term and stays.
              vec3 toCb = vec3(Lk.x, y0, uWallB + 0.5 * uWall.y) - vSkinW;
              float nfD2 = max(dot(toCb, toCb) - 0.5 * (uWall.z * uWall.z + 0.25 * uWall.y * uWall.y), 0.01);
              float nfUb = min(0.5, 1.5 * 2.0 * uWall.z * uWall.y / (3.14159265 * nfD2)) * nfWallEmit(vSkinW, Lk) * uWall.w * max(cF.r, max(cF.g, cF.b)) * uFlashStrength * 1.5;
              bool nfNear = nfUb >= uSkinApprox.y;
              // the lit key's sheet, occluded by the black keys
              vec3 S = nfNear ? nfWallSv(vSkinW, nGeoW, Lk) : vec3(0.0);
              // the sheet's glint, before the hand's shadow on it
              // (the black keys screen the reflection as they screen the diffuse: the sheet's visibility past them, averaged over its height)
              float visW = dot(nfDbgV, vec3(0.2, 0.25, 0.55));
              float gate = mix(1.0, (length(S) > 1e-5 ? visW : 0.0) * nfWallEmit(vSkinW, Lk), uSkinDbg3.w); // dev: w = 0 shows the glint / sheen without the sheet's emission and occlusion
              float specRaw = nfNear ? nfWallSpec(vSkinW, nS, vW, Lk, rgh, ${f(R.F0)}) * gate * specOcc : 0.0;
              // and by the hand itself: march toward the sheet through the hand's depth. A slot whose light on this point (diffuse and glint,
              // both about to be multiplied by the march's result) is under what the display can show skips the march.
              // radiance x solid angle of the sheet (x its own cosine), like the specular: a BRDF lobe lights nothing by itself
              vec3 toC = vec3(Lk.x, y0, (uWallB + 0.5 * uWall.y)) - vSkinW;
              float omegaS = nfNear ? min(2.0 * uWall.z * uWall.y * abs(toC.y) * inversesqrt(dot(toC, toC)) / (dot(toC, toC) + 0.02), 1.0) * nfCaseVisShare(vSkinW) : 0.0;
              // each slice of the sheet is a source of its own, seen along its own direction: the hand's shadow on it is the march toward THAT
              // slice (one march toward the sheet's lower middle let the light of the slices the hand does not hide through, and the other way round)
              float hv = 1.0;
              vec3 Sfull = S;
              #ifdef NF_HAND_VIS
              if (uSkinSkip.x < 0.5 && uSssCheap < 0.5 && ((length(S) + specRaw + 0.3 * omegaS) * uWall.w * max(cF.r, max(cF.g, cF.b)) * uFlashStrength > uSkinApprox.y)) {
                vec3 pS = vSkinW + nGeoW * (0.01 * (uSkinSlab.w > 0.0 ? uSkinSlab.w : 1.0));
                vec3 s0 = nfSl0, s1 = nfSl1, s2 = nfSl2;
                vec3 tA = vec3(Lk.x, y0, uWallB + 0.10 * uWall.y), tB = vec3(Lk.x, y0, uWallB + 0.325 * uWall.y), tC = vec3(Lk.x, y0, uWallB + 0.725 * uWall.y);
                float h0, h1, h2;
                if (uSkinMarch > 0.5 && uSkinLat < 0.5 && uSkinTapsS > 0.5) {
                  if (!clHaveH) {
                    // toward the union of the cluster's sheets (one key: its own sheet, exactly as before)
                    vec3 cA = vec3(clX, y0, uWallB + 0.10 * uWall.y), cB = vec3(clX, y0, uWallB + 0.325 * uWall.y), cC = vec3(clX, y0, uWallB + 0.725 * uWall.y);
                    clHH = uSkinSoft > 0.5 ? nfSkinSlabVisW(pS, cA, cB, cC, uWall.z + clD.y) : nfSkinSlabVis3(pS, cA, cB, cC);
                    clHaveH = true;
                  }
                  vec3 hh = clHH;
                  h0 = length(s0) > 1e-6 ? hh.x : 1.0; h1 = length(s1) > 1e-6 ? hh.y : 1.0; h2 = length(s2) > 1e-6 ? hh.z : 1.0;
                  if (uSkinTerm.x > 0.0) {
                    // the march is unreliable where the path leaves almost along the surface (it skims the body's own surface: acne, one pixel lit, the next not):
                    // there the share of a slice's light that gets out is the surface's own cosine to it, ramped smoothly, and the march takes over further from the horizon
                    vec3 cg = vec3(dot(nGeoW, normalize(tA - pS)), dot(nGeoW, normalize(tB - pS)), dot(nGeoW, normalize(tC - pS)));
                    vec3 ramp = smoothstep(vec3(0.0), vec3(uSkinTerm.x), cg);
                    vec3 trust = smoothstep(vec3(uSkinTerm.x), vec3(2.0 * uSkinTerm.x), cg);
                    vec3 hm = mix(ramp, hh, trust);
                    h0 = length(s0) > 1e-6 ? hm.x : 1.0; h1 = length(s1) > 1e-6 ? hm.y : 1.0; h2 = length(s2) > 1e-6 ? hm.z : 1.0;
                  }
                } else {
                  h0 = length(s0) > 1e-6 ? nfSkinVisW(pS, nGeoW, tA, uWall.z) : 1.0;
                  h1 = length(s1) > 1e-6 ? nfSkinVisW(pS, nGeoW, tB, uWall.z) : 1.0;
                  h2 = length(s2) > 1e-6 ? nfSkinVisW(pS, nGeoW, tC, uWall.z) : 1.0;
                }
                S = mix(Sfull, s0 * h0 + s1 * h1 + s2 * h2, uSkinQ3.w);
                if (uSkinView > 56.5 && uSkinView < 59.5 && -abs(vSkinW.x - Lk.x) > dbgBest) { dbgBest = -abs(vSkinW.x - Lk.x); dbgV = uSkinView < 57.5 ? vec3(h0, h1, h2) : (uSkinView < 58.5 ? vec3(length(s0), length(s1), length(s2)) * 20.0 : vec3(length(Sfull) * 20.0, length(S) * 20.0, hv)); }
                hv = length(Sfull) > 1e-6 ? clamp(length(S) / length(Sfull), 0.0, 1.0) : 1.0;
              }
              #endif
              if (uSkinDbg2.w > 0.5) { S = Sfull; hv = 1.0; } // dev: w = 1 switches the hand's self-shadow off
              S *= uSkinDbg2.z * nfSlotOpen(vSkinW, vec3(Lk.x, y0, uWallB + 0.3 * uWall.y));
              Sfull *= nfSlotOpen(vSkinW, vec3(Lk.x, y0, uWallB + 0.3 * uWall.y));
              // the lit key's top, a Lambertian emitter of the light it received
              // a pressed key's top is lower than the key plane: skin sunk below the plane (a finger pressing the key) sees the key top below it, never above
              float zE = min(0.0, vSkinW.z - 0.004) * (1.0 - uSkinOnly.w);
              vec3 Sb = nfRectS(vSkinW, vec3(Lk.x, ${(NOTE_HIT_Y - WHITE_KEY_LENGTH / 2).toFixed(4)}, zE), vec3(${(0.1175).toFixed(4)}, 0.0, 0.0), vec3(0.0, ${(WHITE_KEY_LENGTH / 2).toFixed(4)}, 0.0)) * ${f(BOUNCE)};
              // the key top is lit by the sheet at the back and much less toward the front: its radiance is the sheet's irradiance on each third of it
              // (albedo ~0.9 times the form factor at that strip's middle), not one mean over its length
              if (uSkinSkip.y < 0.5 && uSkinMarch > 0.5 && length(Sb) * uWall.w * max(cF.r, max(cF.g, cF.b)) * uFlashStrength > uSkinApprox.y) {
                Sb = vec3(0.0);
                for (int i = 0; i < 3; i++) {
                  float yc = ${NOTE_HIT_Y.toFixed(4)} - (float(i) + 0.5) * ${(WHITE_KEY_LENGTH / 3).toFixed(5)};
                  vec3 kc = vec3(Lk.x, yc, 0.0);
                  float ff = uSkinApprox.w > 0.5 ? uSkinFF[i] : 0.9 * max(nfSheetVis(kc, Lk.x, y0, uWallB, uWallB + uWall.y, nfCaseBand(kc)).z, 0.0);
                  Sb += nfRectS(vSkinW, vec3(Lk.x, yc, zE), vec3(${(0.1175).toFixed(4)}, 0.0, 0.0), vec3(0.0, ${(WHITE_KEY_LENGTH / 6).toFixed(5)}, 0.0)) * ff;
                }
              }
              vec3 SbC = Sb; // (the strips' sum: what the ring's cheap pass lights with; the visibility below is the marches')
              // the key top's light reaches the skin only past what stands between: the black keys' boxes, the hand itself, the slot's walls
              {
                float bvT = 1.0;
                if (uSkinSkip.y < 0.5 && uSssCheap < 0.5 && uSkinOnly.z < 1.5 && length(Sb) * uWall.w * max(cF.r, max(cF.g, cF.b)) * uFlashStrength > uSkinApprox.y) { bvT = 0.0;
                float nBt = uSkinApprox.z > 0.5 ? 1.0 : 2.0;
                for (int r = 0; r < 2; r++) {
                  if (float(r) >= nBt) break;
                  vec3 kt = vec3(clamp(vSkinW.x, Lk.x - 0.1, Lk.x + 0.1), ${NOTE_HIT_Y.toFixed(4)} - (nBt < 1.5 ? 0.72 : (r == 0 ? 0.30 : 1.00)), zE);
                  float vb = nfSlotOpen(vSkinW, kt);
                  if (vb > 0.0) vb *= nfWallVisOld(vSkinW, nGeoW, kt, 0.0, 0.0);
                  #ifdef NF_HAND_VIS
                  if (vb > 0.0) {
                    // the hand's shadow on the key top: made once per cluster, toward the key top nearest this pixel within the cluster's span
                    float vm;
                    vec3 ktC = vec3(clamp(vSkinW.x, clX - clD.y - 0.1, clX + clD.y + 0.1), kt.y, kt.z);
                    if (r == 0) { if (!clHaveB0) { clVb0 = nfSkinVis(vSkinW + nGeoW * 0.01, nGeoW, ktC); clHaveB0 = true; } vm = clVb0; }
                    else { if (!clHaveB1) { clVb1 = nfSkinVis(vSkinW + nGeoW * 0.01, nGeoW, ktC); clHaveB1 = true; } vm = clVb1; }
                    vb *= mix(1.0, vm, uSkinQ3.w);
                  }
                  #endif
                  bvT += vb * (nBt < 1.5 ? 1.0 : (r == 0 ? 0.4 : 0.6));
                } }
                Sb *= mix(1.0, bvT, uSkinQ3.w);
              }
              float sMax = length(S);
              dbgAcc += vec3(max(dot(Sb, nCh[0]), 0.0), max(dot(Sb, nCh[1]), 0.0), max(dot(Sb, nCh[2]), 0.0)) * 100.0 * step(0.5, uSkinView - 49.5) * step(uSkinView, 50.5) + vec3(max(dot(S, nCh[0]), 0.0), max(dot(S, nCh[1]), 0.0), max(dot(S, nCh[2]), 0.0)) * 100.0 * step(50.5, uSkinView) * step(uSkinView, 51.5) + vec3(dot(Sb, nGeoW), dot(Sb, nGeoW), length(Sb)) * 100.0 * step(51.5, uSkinView) * step(uSkinView, 52.5);
              // each emitter's irradiance is clamped on its own (a vector sum would let the key top below the hand take light away from the
              // sheet's on the hand's back); the per-channel normal is the skin's scattering blur, nothing else bleeds light past the terminator
              vec3 difS, difB;
              vec3 dS = S * inversesqrt(max(dot(S, S), 1e-12)), dB = Sb * inversesqrt(max(dot(Sb, Sb), 1e-12));
              // light from below the surface's own tangent plane (the lit keys under the hand, seen by a surface that faces up) cannot pass through the hand: the
              // normal-map detail only receives it as far as its slope (about 0.1 in cosine, the skin relief's) reaches over the macro horizon
              float bounceH = mix(1.0, smoothstep(0.02, 0.12, dot(nGeoW, dB)), uSkinQ3.w * (1.0 - uSkinOnly.y));
              dbgAcc = max(dbgAcc, vec3(bounceH, dot(nGeoW, dB) * 0.5 + 0.5, max(dot(Sb, nCh[2]), 0.0) * 100.0) * step(52.5, uSkinView) * step(uSkinView, 53.5));
              if (uSkinView > 53.5 && uSkinView < 54.5 && dot(nGeoW, dB) > dbgAcc.x) dbgAcc = vec3(dot(nGeoW, dB), (Lk.x - vSkinW.x) * 0.25 + 0.5, (-Sb.z) * 20.0);
              for (int ch = 0; ch < 3; ch++) {
                // the relief's share in the diffuse normal fades as the light arrives along the surface: refraction at the skin brings the light inside to within ~45 degrees
                // of the surface normal, so a crease seen edge-on from the source is not lit or shadowed as sharply as the clip of its own cosine would make it
                float nfRel = uSkinTerm.z > 0.0 ? smoothstep(0.0, uSkinTerm.z, dot(nGeoW, dS)) : 1.0;
                vec3 nd = normalize(mix(nGeoW, nCh[ch], uSkinQ3.x * nfRel));
                // the bounce comes from a large emitter at a low angle: its light is taken on the smooth surface (the relief's facets that face a source below the macro horizon are masked by their neighbours)
                vec3 nb = uSkinOnly.y > 0.5 ? nCh[ch] : normalize(mix(nGeoW, nCh[ch], 0.25));
                // light enters the skin through its surface: what is not reflected (Fresnel, at the angle between the light and the surface's normal)
                // is what scatters back out as diffuse. Light at grazing incidence, skimming over a slope, is mostly reflected: this is what keeps a
                // terminator from lighting up the way an unweighted Lambert term does
                difS[ch] = max(dot(S, nd), 0.0) * nfSkinTin(dot(nd, dS));
                difB[ch] = max(dot(Sb, nb), 0.0) * nfSkinTin(dot(nb, dB)) * bounceH * uSkinDbg2.x;
              }
              dbgESum += max(dot(S, nCh[1]), 0.0) * nfSkinTin(dot(nCh[1], dS)) * cF.g * uWall.w * uFlashStrength;
              dbgEBum += max(dot(Sb, nCh[1]), 0.0) * nfSkinTin(dot(nCh[1], dB)) * bounceH * cF.g * uWall.w * uFlashStrength;
              vec3 lc = normalize(vec3(Lk.x, y0, (uWallB + 0.25 * uWall.y)) - vSkinW);
              // light through thin parts (finger tips and sides): the sheet's light that enters the hand on its lit side, attenuated by Beer-Lambert over the
              // thickness the hand has here (per colour: red travels furthest), leaves through the surface we see
              vec3 trV = vec3(0.0);
              if (nfNear && uSkinSkip.z < 0.5 && uSssCheap < 0.5 && (uSkinTrY.z > 0.5 ? uWall.w * max(cF.r, max(cF.g, cF.b)) * uFlashStrength > 0.004 : length(Sfull) * uWall.w * max(cF.r, max(cF.g, cF.b)) * uFlashStrength > uSkinApprox.y)) {
                vec3 dT = normalize(vec3(Lk.x, y0, uWallB + 0.25 * uWall.y) - vSkinW);
                // only a surface that turns away from the light has the body between it and the light (a grazing one is lit, or not, by the sheet itself)
                float away = smoothstep(0.05, 0.35, -dot(nGeoW, dT));
                if (away > 0.0 && uSkinOnly.z < 1.5) {
                  // Beer-Lambert over the chord of tissue between the point and the sheet, evaluated at the point and at twelve points around it
                  // (in the surface's plane): the light that leaves here entered a few tenths of a mm to a few mm away, so the transmittance is
                  // averaged over that footprint instead of read at one pixel's chord (a fold in the depth maps otherwise made a one-pixel line)
                  vec3 pT = vSkinW + nGeoW * 0.006;
                  vec3 sd = cross(nGeoW, dT);
                  float sdl = length(sd);
                  bool apxT = uSkinApx.y > 0.5;
                  float ndT = abs(dot(nGeoW, dT));
                  float Lc = (apxT ? nfSkinChordApx(pT, nGeoW, ndT) : nfSkinChord(pT, dT)) * 100.0;
                  if (uSkinView > 89.5 && uSkinView < 90.5) dbgV = vec3(nfSkinChord(pT, dT), nfSkinChordApx(pT, nGeoW, ndT), away) * 100.0 / 20.0;
                  vec3 tr0 = nfSkinTrT(Lc);
                  if (uSkinTrSp.x > 0.0 && sdl > 0.1) {
                    vec3 e1 = sd / sdl, e2 = normalize(cross(nGeoW, e1));
                    vec3 ta = vec3(0.0);
                    // the ring is turned (and its radius varied) per pixel: a fixed set of 13 points moves over a contour in steps, a turning one makes noise film grain hides
                    float rot = uSkinTrSp.y > 0.5 ? 6.2831853 * fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) : 0.0;
                    float jr = uSkinTrSp.y > 0.5 ? fract(rot * 7.13 + 0.37) : 0.5;
                    for (int i = 0; i < 18; i++) {
                      float an = float(i) * 0.6981317 + rot;  // 40 deg apart: three rings of six, turned against each other
                      int ring = i - (i / 3) * 3;
                      float rr = (ring == 0 ? 0.4 : (ring == 1 ? 0.7 : 1.0)) * (1.0 + 0.18 * (jr - 0.5));
                      vec3 po = pT + (e1 * cos(an) + e2 * sin(an)) * (rr * uSkinTrSp.x * 0.01);
                      ta += nfSkinTrT((apxT ? nfSkinChordApx(po, nGeoW, ndT) : nfSkinChord(po, dT)) * 100.0);
                    }
                    tr0 = 0.1 * tr0 + 0.05 * ta;
                  }
                  // the light that goes through enters on the side that faces the sheet, whose plane is the exit surface's flipped: the irradiance on THAT
                  // side is what is transmitted (the exit side's own horizon cut it to nothing wherever it turns away, a hard edge along the terminator)
                  float Sin = uSkinTrY.z > 0.5 ? length(nfWallSv(vSkinW, -nGeoW, Lk)) * nfSlotOpen(vSkinW, vec3(Lk.x, y0, uWallB + 0.3 * uWall.y)) : length(Sfull);
                  vec3 farT = uSkinTrY.w > 0.5 ? exp(-uSkinTr.yzw * (nfSkinFarLen(pT, dT, length(vec3(Lk.x, y0, uWallB + 0.25 * uWall.y) - vSkinW)) * 100.0)) : vec3(1.0);
                  trV = tr0 * farT * (uSkinTr.x * 0.32 * Sin) * away;
                }
              }
              vec3 trans = trV * uSkinDbg.w;
              float nlS = clamp(dot(nS, lc), 0.0, 1.0);
              float nfSO = nfSlotOpen(vSkinW, vec3(Lk.x, y0, uWallB + 0.3 * uWall.y));
              float spec = specRaw * hv * nfSO;
              vec3 hvec = normalize(lc + vW);
              // the fuzz sits on the macro surface (the model's pore-scale normal map does not bend hair), so the sheen is shaded with the geometric normal
              vec3 nSh = normalize(mix(nS, nGeoW, uSkinSh.x));
              float nlSh = clamp(dot(nSh, lc), 0.0, 1.0), noVh = clamp(dot(nSh, vW), 0.0, 1.0);
              float nlSf = max(nlSh, uSkinSh.z), noVf = max(noVh, uSkinSh.z);
              float sheenB = nfCharlie(clamp(dot(nSh, hvec), 0.0, 1.0), uSkinSh.y) * nlSh / (4.0 * (nlSf + noVf - nlSf * noVf) + 1e-3) * ${f(R.SHEEN)} * omegaS * gate * mix(1.0, specOcc * nfSO, uSkinQ3.w);
              float sheen = sheenB * hv;
              if (uSkinView > 69.5 && uSkinView < 70.5 && -abs(vSkinW.x - Lk.x) > dbgBest) { dbgBest = -abs(vSkinW.x - Lk.x); dbgV = vec3(nfSkinSlabLen(vSkinW + nGeoW * 0.01, vec3(Lk.x, y0, uWallB + 0.325 * uWall.y)) * 20.0, dot(nGeoW, normalize(vec3(Lk.x, y0, uWallB + 0.325 * uWall.y) - vSkinW)) * 0.5 + 0.5, vSkinW.z); }
              if (uSkinView > 0.5 && uSkinView < 12.5 && -abs(vSkinW.x - Lk.x) > dbgBest) {
                dbgBest = -abs(vSkinW.x - Lk.x);
                vec3 S0 = nfRectS(vSkinW, vec3(Lk.x, y0, (uWallB + 0.5 * uWall.y)), vec3(uWall.z, 0.0, 0.0), vec3(0.0, 0.0, (uWallB + 0.5 * uWall.y)));
                vec3 lcC = normalize(vec3(Lk.x, y0, (uWallB + 0.5 * uWall.y)) - vSkinW);
                if (uSkinView < 1.5) dbgV = nMapW * 0.5 + 0.5;
                else if (uSkinView < 2.5) dbgV = vec3(max(dot(nMapW, lcC), 0.0));
                else if (uSkinView < 3.5) dbgV = vec3(length(nfWallSv(vSkinW, nGeoW, Lk)) * 2.0);
                else if (uSkinView < 4.5) dbgV = vec3(hv);
                else if (uSkinView < 5.5) dbgV = vec3(length(nfWallSv(vSkinW, nGeoW, Lk)) / max(length(S0), 1e-4));
                else if (uSkinView < 6.5) dbgV = vec3(max(dot(nGeoW, lcC), 0.0));
                else if (uSkinView < 7.5) { nfWallSv(vSkinW, nGeoW, Lk); dbgV = nfDbgV; }
                else if (uSkinView < 8.5) dbgV = vec3(max(dot(Sb, nMapW), 0.0) * 2.0); // the key top's irradiance fraction
                else if (uSkinView < 9.5) dbgV = vec3(max(dot(S, nMapW), 0.0) * 2.0); // the sheet's, after the hand's shadow
                else if (uSkinView < 10.5) dbgV = Sb * 0.5 + 0.5; // the key top's vector
                else if (uSkinView < 11.5) dbgV = vec3(vSkinW.z); // height above the key tops, 1 = 1 wu
                else dbgV = S * 0.5 + 0.5; // the sheet's vector
              }
              float nfTk = nfSkinT(noV, uSkinQ3.z);
              sumDs += cF * (difS * albT * (uSkinDbg.x * nfTk));
              sumDb += cF * (difB * albT * (uSkinDbg.x * nfTk));
              sumOs += cF * (spec * uSkinDbg.y + sheen * uSkinDbg.z);
              sumTr += cF * (trans * nfTk);
              {
                float wS = length(Sfull), wB = length(SbC), lcF = dot(cF, vec3(0.3, 0.5, 0.2));
                vsN += cF * (wS * hv); vsD += cF * wS;
                vbN += lcF * wB * (wB > 1e-9 ? length(Sb) / wB : 1.0); vbD += lcF * wB;
              }
            }
            {
              float kk = uFlashStrength * uWall.w;
              vec3 Vs = vec3(1.0); float Vb = 1.0;
              vec3 Tr = sumTr * kk;
              #ifdef NF_SSS
              if (uSssMode > 0.5 && uSssMode < 1.5 && uSssCheap < 0.5) {
                vec3 mVs = vsD.r + vsD.g + vsD.b > 1e-7 ? clamp(vsN / max(vsD, vec3(1e-7)), 0.0, 1.0) : vec3(1.0);
                float mVb = vbD > 1e-7 ? clamp(vbN / vbD, 0.0, 1.0) : 1.0;
                nfOut2 = vec4(mVs, mVb);
                nfOut3 = vec4(Tr, 1.0);
              }
              if (uSssCheap > 0.5) {
                // the ring's pass: the sharp terms at this pixel, times the shares the prepass measured, and its light through thin parts
                vec2 cuv = vNfClip.xy / vNfClip.w * 0.5 + 0.5;
                vec2 cst = cuv * uSssRSize - 0.5;
                vec2 cfb = floor(cst), cff = cst - cfb;
                float czc = vViewPosition.z, ctol = 0.008 + 2.5 * uSssRDiv * nfSssFw;
                vec4 cA = vec4(0.0), cT = vec4(0.0); float cw = 0.0;
                for (int i = 0; i < 4; i++) {
                  vec2 o = vec2(float(i & 1), float(i >> 1));
                  vec2 tuv = (cfb + o + 0.5) / uSssRSize;
                  float wb = (o.x < 0.5 ? 1.0 - cff.x : cff.x) * (o.y < 0.5 ? 1.0 - cff.y : cff.y) + 1e-3;
                  float ok = (textureLod(uSssE, tuv, 0.0).a > 0.5 && abs(textureLod(uSssO, tuv, 0.0).a - czc) < ctol) ? wb : 0.0;
                  cA += textureLod(uSssR1, tuv, 0.0) * ok; cT += textureLod(uSssR2, tuv, 0.0) * ok; cw += ok;
                }
                if (cw > 0.05) { cA /= cw; cT /= cw; }
                else {
                  float best = 1e9;
                  for (int j = -1; j <= 2; j++) for (int i = -1; i <= 2; i++) {
                    vec2 tuv = (cfb + vec2(float(i), float(j)) + 0.5) / uSssRSize;
                    float dz = abs(textureLod(uSssO, tuv, 0.0).a - czc) + (textureLod(uSssE, tuv, 0.0).a > 0.5 ? 0.0 : 1e3);
                    if (dz < best) { best = dz; cA = textureLod(uSssR1, tuv, 0.0); cT = textureLod(uSssR2, tuv, 0.0); }
                  }
                }
                Vs = cA.rgb; Vb = cA.a; Tr = cT.rgb;
              }
              #endif
              nfDif += (sumDs * Vs + sumDb * Vb) * kk; nfOth += sumOs * Vs * kk + Tr;
            }
          }
          if (uSkinView > 49.5 && uSkinView < 54.5) dbgV = dbgAcc;
          if (uSkinView > 59.5 && uSkinView < 62.5) { float eV = uSkinView < 60.5 ? dbgESum + dbgEBum : (uSkinView < 61.5 ? dbgESum : dbgEBum); dbgV = pow(nfRamp((log2(max(eV, 1e-6)) + 6.0) / 16.0), vec3(2.2)); }
          float nfDk = nfDepthK(vSkinW); // away from the lit keyboard (below the keys / back toward the player) the light fades
          outgoingLight = (nfDif + nfOth) * nfDk;
          #ifdef NF_SSS
          if (uSssMode > 0.5 && uSssMode < 1.5) { outgoingLight = nfDif * nfDk / max(diffuseColor.rgb, vec3(0.01)); nfOut1 = vec4(nfOth * nfDk, vViewPosition.z); }
          #endif
          if (uSkinView > 0.5) outgoingLight = dbgV;
          }
          #ifdef NF_SSS
          if (uSkinView > 79.5 && uSkinView < 80.5) outgoingLight = nfSssRead ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
          #endif
`
}
