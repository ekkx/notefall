import * as THREE from 'three'
import { UV_PER_MM } from './consts'

/** Defaults of the skin's fine detail at the normal viewing size (dev panel Real light > Skin, each row with reset): the colour / normal maps' mip bias, the procedural micro-relief's slope, and the crease
 *  occlusion's reading of the normal map (mip level, finite-difference span in texels, gain). The first two were 0.5 / 0.04 and the crease read 1.2 / 3 / 3 (pore-sized dips, which showed as dark specks at zoom). */
export const SKIN_DETAIL_DEFAULT = { lod: 1.0, slope: 0.02, cavLod: 3.5, cavSpan: 10, cavGain: 5 }
export const skinTune = {
  // dev: term switches (diffuse, spec, sheen, thin transmission) and (bounce, unused, sheet)
  uSkinDbg: { value: new THREE.Vector4(1, 1, 1, 1) },
  uSkinDbg2: { value: new THREE.Vector4(1, 0.25, 1, 0) },
  // scale of three's own scene lights on the skin (x; look param `skinScene`), dev: the room's ambient (y), the room lamp (z) and (w) 1 = the glint / sheen carry the sheet's emission and occlusion, 0 = without
  uSkinDbg3: { value: new THREE.Vector4(1, 1, 1, 1) },
  // dev: 0 final; 1 normal; 2 N.L to the strongest lit sheet's centre; 3 sheet form factor |S| (occluded, no self-shadow); 4 self-shadow visibility; 5 black-key visibility |S|/|S unoccluded|; 6 N.L toward the lit sheet's centre using the geometric normal; 7 the three sheet slices' black-key visibility as r, g, b; 8 / 9 the key top's / the sheet's diffuse irradiance fraction on the shading normal; 10 the key top's vector; 11 height above the key tops; 12 the sheet's vector
  uSkinView: { value: 0 },
  // dev: x = keep only the lit key whose sheet is at this x (-999 = all), y = 1 the key tops' bounce is not gated by the surface's horizon
  uSkinOnly: { value: new THREE.Vector4(-999, 0, 0, 0) },
  // skin realism (dev panel "Real light > Skin"): x = LOD bias of the colour / normal maps (0 = what the pixel footprint selects), y = micro-relief slope amount,
  // z = micro-relief feature size (mm), w = the maps' UV span per mm (the model's own texel density, measured on the posed mesh)
  uSkinMapQ: { value: new THREE.Vector4(SKIN_DETAIL_DEFAULT.lod, SKIN_DETAIL_DEFAULT.slope, 2.0, UV_PER_MM) },
  // switches 0 / 1: x micro-relief (normal map detail added in code), y roughness / oiliness from the model's maps + relief, z scatter-blurred diffuse normals per colour, w crease occlusion (cavity)
  uSkinSw: { value: new THREE.Vector4(1, 1, 1, 1) },
  // crease (cavity) detection on the model's normal map: x = the map's mip level it is read at, y = the finite-difference spacing in texels, z = gain (the map's own pore-sized dips are below a pixel at the normal viewing size)
  uSkinCav: { value: new THREE.Vector4(SKIN_DETAIL_DEFAULT.cavLod, SKIN_DETAIL_DEFAULT.cavSpan, SKIN_DETAIL_DEFAULT.cavGain, 0) },
  // x crease occlusion strength on the diffuse light, y the same on the specular (specular occlusion), z oily lobe roughness, w dry lobe roughness
  uSkinQ2: { value: new THREE.Vector4(0.6, 0.8, 0.3, 0.6) },
  // diffusion: x / y / z = the normal map's mip the red / green / blue diffuse light sees (a scattering radius of about 2^lod / 3.7 mm), w = share of the micro-relief that survives it
  // (blue's radius sits close to green's, as in published skin profiles: at 3.0 blue saw creases that red and green had blurred away, and a lit crease came out vivid red)
  uSkinSss: { value: new THREE.Vector4(4.5, 3.6, 3.4, 0.5) },
  // x = 1 the sheet's diffuse uses the per-colour scattering normals, 0 the geometric normal (experiment); y = 1 diffuse weighted by the Fresnel transmission of the incoming light, z = 1 the same for the light leaving toward the camera, w = 1 the overhead light's shadow and the AO on the skin (and the hand's march toward the sheet's slices; 0 = as before they were wired in)
  uSkinQ3: { value: new THREE.Vector4(1, 1, 1, 1) },
  // thin-part transmission: x = strength (1 = as derived: mean cosine over the lit half of a finger x the share scattered forward = 0.32), y / z / w = effective attenuation of red / green / blue in soft tissue (1/mm)
  uSkinTr: { value: new THREE.Vector4(1, 0.4, 2.0, 3.5) },
  // where the transmitted light leaves: it diffuses in the tissue, so a pixel gets the transmittance averaged over a footprint around its point
  // (x = the footprint outer radius in mm: the point (weight .1) and 18 points on three rings (.4 / .7 / 1 x the radius, .05 each); y = 1 turns the rings per pixel; x = 0 = the point own chord only)
  uSkinTrSp: { value: new THREE.Vector4(5, 1, 0, 0) },
  // entry cosine of the light going through: x = the chord length (mm) at which the light enters facing the source (cos = L / x, a convex part's chord is its
  // diameter times the entry cosine), y = the strength that goes with it (the derived 0.32 already contained a mean cosine); x = 0 = the older fixed ramp
  uSkinTrY: { value: new THREE.Vector4(10, 2.2, 0, 1) },
  // 1 = the hand's occlusion of a source is the length of tissue on the path (front / back depth slab: fingers lower than the point count), 0 = the older height-field march
  uSkinMarch: { value: 1 },
  // taps of the tissue-length march (dev: 8..96)
  uSkinTaps: { value: 10 },
  // taps of the three-slice march (shared depth reads)
  uSkinTapsS: { value: 32 },
  // taps of the thin-part chord march
  uSkinTapsC: { value: 7 },
  // subsurface transport (SkinSss.tsx): x = mode (0 = off: the skin lights itself; 1 = the prepass writes irradiance / the rest; 2 = the skin reads the blurred irradiance)
  uSssMode: { value: 0 },
  uSssE: { value: null as THREE.Texture | null },
  uSssO: { value: null as THREE.Texture | null },
  // half-resolution lighting (SkinSss.tsx): 1 = the prepass is half the drawing buffer's size, the main pass takes the four nearest texels weighted by
  // the bilinear weights and by how well each texel's view depth matches its own; (x, y) = the prepass target's size in texels
  uSssHalf: { value: 0 },
  uSssSkipFull: { value: 0 },
  uSssSize: { value: new THREE.Vector2(1, 1) },
  uSssDiv: { value: 2 },
  // the silhouette ring lit at full size (SkinSss.tsx): 1 = uSssE2 / uSssO2 (the drawing buffer's size) hold E / O for the pixels of the ring (alpha 0 elsewhere)
  uSssRing: { value: 0 },
  uSssE2: { value: null as THREE.Texture | null },
  uSssO2: { value: null as THREE.Texture | null },
  uSssCheap: { value: 0 },
  uSssRSize: { value: new THREE.Vector2(1, 1) },
  uSssRDiv: { value: 2 },
  uSssR1: { value: null as THREE.Texture | null },
  uSssR2: { value: null as THREE.Texture | null },
  // soft (sheet-width) self-shadow: 1 = on, taps of its march (three lateral rays per tap)
  uSkinSoft: { value: 1 },
  uSkinTapsL: { value: 16 },
  // 1 = a slice's visibility is the mean of 3 rays across the sheet's width (a wide source seen through the gaps between fingers is only partly visible), 0 = one ray to its centre
  uSkinLat: { value: 0 },
  // rays across the sheet's width in the hand-shadow march (3 live; ContactPasses raises it for an export)
  uSkinRays: { value: 3 },
  // 1 = the three-ray hand-shadow march runs in its unrolled form (same result; dev: 0 = the generic loops)
  uSkinFast: { value: 1 },
  // approximations (live only; an export keeps the exact path): x = 1 stops the unrolled march once every ray is fully blocked (identical result), y = a slot's light under this level skips its marches (0.0008 = as before), z = 1 takes the key top's bounce visibility along one path instead of two
  uSkinApprox: { value: new THREE.Vector4(1, 0.0008, 0, 0) },
  // the three key-top strips' own radiance weights (0.9 x the sheet's form factor at that strip's middle: the same for every lit key, so worked out once per frame, `bounceStripWeights`); used when uSkinApprox.w > 0.5
  uSkinFF: { value: new THREE.Vector3(0, 0, 0) },
  // approximations of the light's occlusion without marches (live preview; an export keeps the exact path): x = 1 the key tops' bounce visibility from the depth maps read once, y = 1 the light through thin parts from the depth difference
  uSkinApx: { value: new THREE.Vector3(0, 0, 0) },
  // depth-difference chord: x = how far inside the body the column is read (wu), y = scale on thickness x cosine, z = cap on the chord (wu)
  uSkinTrA: { value: new THREE.Vector3(0.05, 1.0, 0.2) },
  uSkinSkip: { value: new THREE.Vector4(0, 0, 0, 0) },
  // hand self-shadow march (dev): x = exponent of the tap spacing along the path (1 = even, > 1 = denser near the surface), y = margin multiplier, z = thickness (wu) given to a texel with a front face and no back face (0 = a hole, as before)
  uSkinSlab: { value: new THREE.Vector4(1, 1, 0, 0) },
  // dev: x = softness multiplier of the back edge of the slab, y = vertical spread of the three rays (depth), z / w = softness / margin growth with the distance travelled (tolerance on the surface slope)
  // dev: x = terminator softness of the hand's self-shadow: cosine (surface normal . direction to the slice) below which the march's visibility is replaced by a ramp, over x .. 2x blended in; z = fade of the relief's share in the diffuse normal as the light arrives along the surface (cosine at which it is whole)
  uSkinTerm: { value: new THREE.Vector4(0, 0, 0, 0) },
  uSkinSlab2: { value: new THREE.Vector4(1, 0, 0, 0) },
  // the sheen's (fuzz's) lobe: x = the share of the macro (geometric) surface normal in its normal, 1 = fibres lie on the macro surface (default), 0 = the normal map's shading normal as before; y = its roughness; z = floor of the cosines in its visibility term
  uSkinSh: { value: new THREE.Vector4(1, 1.0, 0.15, 0) },
}
if (import.meta.env.DEV && typeof window !== 'undefined') (window as unknown as Record<string, unknown>).__nfSkin = skinTune
