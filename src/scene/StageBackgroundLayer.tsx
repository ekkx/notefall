import { film } from './filmState'
import { useFrame, useThree } from '@react-three/fiber'
import { useEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import { useStore } from '../store'
import { getResolvedSettings } from './automatedSettings'
import { setHex } from './setHex'
import { bloomSource } from './bloomSource'
import { useStageBackground } from './stageBackground'
import {
  stageBackgroundExportActive,
  stageBackgroundExportRotation,
  stageBackgroundExportTexture,
  syncStageBackgroundVideo,
  useStageBackgroundVideo,
} from './stageBackgroundVideo'

// Bound while the live element holds no frame yet: uploading an empty <video> makes WebGL warn "texImage2D: no video".
const NO_FRAME_TEXTURE = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1)
NO_FRAME_TEXTURE.needsUpdate = true

const vertexShader = /* glsl */ `
varying vec2 vUv;

void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`

const fragmentShader = /* glsl */ `
uniform sampler2D uImage;
uniform vec3 uBackgroundColor;
uniform float uImageAspect;
uniform float uViewportAspect;
uniform float uOpacity;
uniform int uFitMode;
uniform float uScale;
uniform vec2 uOffset;
uniform float uRotation;
// 1 while the bloom source is drawn (scene/bloomSource.tsx) and a video is the background: it never blooms.
uniform float uBloomMask;
// 1: the texture samples sRGB-encoded values (three uploads a live VideoTexture without hardware sRGB decode);
// 0: it samples linear values (images, the export's VideoFrame texture).
uniform int uSrgbSample;
// The file's own clockwise quarter turns, export frames only (a live <video> applies them itself).
uniform int uTurns;

varying vec2 vUv;

void main() {
  // Rotate the sampling coordinate about the screen centre BEFORE the
  // fit. The viewport aspect is undone first and reapplied after, so a
  // non-square viewport turns the image instead of shearing it — a
  // plain UV-space rotation would stretch it by the viewport ratio.
  vec2 src = vUv;
  if (uRotation != 0.0) {
    vec2 p = vUv - 0.5;
    p.x *= uViewportAspect;
    float sr = sin(uRotation);
    float cr = cos(uRotation);
    p = vec2(p.x * cr - p.y * sr, p.x * sr + p.y * cr);
    p.x /= uViewportAspect;
    src = p + 0.5;
  }

  vec2 uv = src;

  if (uFitMode == 0) {
    vec2 scale = vec2(1.0);
    if (uViewportAspect > uImageAspect) {
      scale.y = uImageAspect / uViewportAspect;
    } else {
      scale.x = uViewportAspect / uImageAspect;
    }
    uv = (src - 0.5) * scale + 0.5;
  } else if (uFitMode == 1) {
    if (uViewportAspect > uImageAspect) {
      uv.x = (src.x - 0.5) * (uViewportAspect / uImageAspect) + 0.5;
    } else {
      uv.y = (src.y - 0.5) * (uImageAspect / uViewportAspect) + 0.5;
    }
  }

  // Framing, applied after the fit so zoom and pan read the same way in
  // every fit mode: scale > 1 samples a smaller window (zoom in), and a
  // positive offset slides the image right / up. Sampling outside the
  // image is discarded rather than clamped, so panning or zooming out
  // reveals the background colour instead of smearing the edge pixel —
  // the same thing the contain letterbox already did.
  uv = (uv - 0.5) / max(uScale, 0.0001) + 0.5 - uOffset;
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) discard;

  // Picture → stored frame: undo the file's clockwise quarter turns.
  for (int i = 0; i < 3; i++) {
    if (i >= uTurns) break;
    uv = vec2(1.0 - uv.y, uv.x);
  }

  vec4 texel = texture2D(uImage, uv);
  if (uSrgbSample == 1) {
    texel.rgb = mix(texel.rgb / 12.92, pow((texel.rgb + 0.055) / 1.055, vec3(2.4)), step(0.04045, texel.rgb));
  }
  float imageAlpha = clamp(texel.a * uOpacity, 0.0, 1.0);
  vec3 color = mix(uBackgroundColor, texel.rgb, imageAlpha);
  gl_FragColor = vec4(uBloomMask > 0.5 ? vec3(0.0) : color, 1.0);

  #include <colorspace_fragment>
}
`

/**
 * Screen-space image backdrop. The plane is drawn before all scene
 * content and has no depth interaction, so camera orbit/zoom cannot
 * reveal its edges. Aspect-aware UVs implement cover/contain/stretch in
 * the same pass that the offline exporter advances.
 */
export function StageBackground() {
  const texture = useStageBackground((state) => state.texture)
  const imageAspect = useStageBackground((state) => state.imageAspect)
  const element = useStageBackgroundVideo((state) => state.element)
  const videoWidth = useStageBackgroundVideo((state) => state.width)
  const videoHeight = useStageBackgroundVideo((state) => state.height)
  const videoDuration = useStageBackgroundVideo((state) => state.duration)
  const fit = useStore((state) => state.settings.backgroundImageFit)
  const opacity = useStore((state) => state.settings.backgroundImageOpacity)
  const scale = useStore((state) => state.settings.backgroundImageScale)
  const offsetX = useStore((state) => state.settings.backgroundImageOffsetX)
  const offsetY = useStore((state) => state.settings.backgroundImageOffsetY)
  const rotation = useStore((state) => state.settings.backgroundImageRotation)
  const gl = useThree((state) => state.gl)

  const material = useMemo(
    () =>
      new THREE.ShaderMaterial({
        uniforms: {
          uImage: { value: null },
          uBackgroundColor: { value: new THREE.Color('#000000') },
          uImageAspect: { value: 1 },
          uViewportAspect: { value: 1 },
          uOpacity: { value: 1 },
          uFitMode: { value: 0 },
          uScale: { value: 1 },
          uOffset: { value: new THREE.Vector2() },
          uRotation: { value: 0 },
          uBloomMask: { value: 0 },
          uSrgbSample: { value: 0 },
          uTurns: { value: 0 },
        },
        vertexShader,
        fragmentShader,
        depthTest: false,
        depthWrite: false,
        // Keep this non-tone-mapped so opacity 0 matches the renderer's
        // clear-color background exactly. The composer path also disables
        // tone mapping before rendering the scene.
        toneMapped: false,
      }),
    [],
  )
  const liveTexture = useMemo(() => {
    if (!element) return null
    const tex = new THREE.VideoTexture(element)
    tex.colorSpace = THREE.SRGBColorSpace
    tex.minFilter = THREE.LinearFilter
    tex.magFilter = THREE.LinearFilter
    tex.generateMipmaps = false
    return tex
  }, [element])
  useEffect(() => () => liveTexture?.dispose(), [liveTexture])
  // three refreshes a VideoTexture only when a new frame is decoded while playing; a paused element that was
  // already showing a frame, or one moved by a seek, needs an explicit upload.
  const shownTime = useRef(-1)
  // The video leaves the Bloom (the still image keeps blooming as before): see `bloomSource`.
  useEffect(
    () => () => {
      film.stageShown = false
      if (bloomSource.backgroundMaterial === material) bloomSource.backgroundMaterial = null
      bloomSource.backgroundActive = false
    },
    [material],
  )
  const size = useMemo(() => new THREE.Vector2(), [])
  const background = useMemo(() => new THREE.Color(), [])

  if (!element) {
    material.uniforms.uImage.value = texture
    material.uniforms.uSrgbSample.value = 0
    material.uniforms.uTurns.value = 0
  }
  material.uniforms.uImageAspect.value = element ? videoWidth / Math.max(videoHeight, 1) : imageAspect
  material.uniforms.uOpacity.value = opacity
  material.uniforms.uFitMode.value = fit === 'cover' ? 0 : fit === 'contain' ? 1 : 2
  material.uniforms.uScale.value = scale
  material.uniforms.uOffset.value.set(offsetX, offsetY)
  // Authored in degrees, which is what the camera rows use too.
  material.uniforms.uRotation.value = (rotation * Math.PI) / 180

  useFrame(() => {
    const u = material.uniforms
    let opacityScale = 1
    if (element) {
      const exportTex = stageBackgroundExportTexture()
      if (exportTex) {
        u.uImage.value = exportTex
        u.uTurns.value = stageBackgroundExportRotation()
        u.uSrgbSample.value = 0
      } else if (stageBackgroundExportActive()) {
        // Never the live element in an export (it would show a stale picture); `assertStageBackgroundFrame`
        // fails the render if a frame it is about to render has none.
        u.uImage.value = NO_FRAME_TEXTURE
        u.uTurns.value = 0
        u.uSrgbSample.value = 0
        opacityScale = 0
      } else {
        u.uImage.value = element.readyState >= 2 ? liveTexture : NO_FRAME_TEXTURE
        u.uTurns.value = 0
        u.uSrgbSample.value = 1
        syncStageBackgroundVideo(element, videoDuration)
        if (liveTexture && element.paused && !element.seeking && element.readyState >= 2 && element.currentTime !== shownTime.current) {
          shownTime.current = element.currentTime
          liveTexture.needsUpdate = true
        }
      }
      u.uOpacity.value = opacity * opacityScale
      bloomSource.backgroundMaterial = material
      bloomSource.backgroundActive = opacity * opacityScale > 0.001
    }
    film.stageShown = Boolean(texture || element) && opacity * opacityScale > 0.001
    gl.getDrawingBufferSize(size)
    material.uniforms.uViewportAspect.value = size.x / Math.max(size.y, 1)
    setHex(background, getResolvedSettings().backgroundColor)
    material.uniforms.uBackgroundColor.value.copy(background)
  })

  if (!texture && !element) return null

  return (
    <mesh renderOrder={-1000} frustumCulled={false}>
      <planeGeometry args={[2, 2]} />
      <primitive object={material} attach="material" />
    </mesh>
  )
}
