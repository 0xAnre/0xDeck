import * as THREE from 'three'

/**
 * "Soft" ball look: a small hand-written shader instead of PBR. Painterly rather
 * than physical:
 *  - wrap lighting with a smooth terminator (no hard black side),
 *  - shadows go deeper and a touch more saturated in the ball's own hue,
 *  - a sky/ground gradient, a soft fresnel rim and one broad, gentle highlight.
 *
 * The light is fixed in view space, so the look stays the same while the camera
 * orbits. Ported from the user-supplied package unchanged apart from dropping
 * the prediction-shape variant (that feature is not ported).
 */

const VERTEX = /* glsl */ `
varying vec3 vNormal;
varying vec3 vColor;

void main() {
  // Sphere normal in view space. Balls are drawn round on screen (the instance matrix undoes the
  // oblique projection), so the view-rotated local normal is the right shading normal.
  vNormal = normalize(mat3(viewMatrix) * normal);
  #ifdef USE_INSTANCING_COLOR
    vColor = instanceColor;
  #else
    vColor = vec3(1.0);
  #endif
  vec4 mvPosition = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mvPosition;
}
`

const FRAGMENT = /* glsl */ `
uniform vec3 uKeyDir;
uniform vec3 uSky;
uniform vec3 uGround;
uniform float uRim;
uniform float uSpec;
uniform float uExposure;

varying vec3 vNormal;
varying vec3 vColor;

void main() {
  vec3 n = normalize(vNormal);
  vec3 base = vColor;

  // Wrap lighting with a smoothstep terminator.
  float wrap = clamp((dot(n, uKeyDir) + 0.6) / 1.6, 0.0, 1.0);
  wrap = wrap * wrap * (3.0 - 2.0 * wrap);

  // Shadow side: same hue, deeper and slightly richer (multiply darkens and saturates).
  vec3 shade = base * base * 0.85 + base * 0.12;
  vec3 col = mix(shade, base * 1.05, wrap);

  // Sky / ground gradient.
  col *= mix(uGround, uSky, n.y * 0.5 + 0.5);

  // Soft fresnel rim toward a lifted version of the ball's own colour.
  float fresnel = pow(1.0 - clamp(n.z, 0.0, 1.0), 2.2);
  vec3 rimColor = mix(base * 1.6, vec3(1.0), 0.45);
  col = mix(col, rimColor, fresnel * uRim);

  // One broad, gentle highlight.
  vec3 h = normalize(uKeyDir + vec3(0.0, 0.0, 1.0));
  col += pow(max(dot(n, h), 0.0), 18.0) * uSpec;

  gl_FragColor = vec4(col * uExposure, 1.0);
  #include <colorspace_fragment>
}
`

export function createSoftBallMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
    uniforms: {
      uKeyDir: { value: new THREE.Vector3(-0.45, 0.75, 0.5).normalize() },
      uSky: { value: new THREE.Color(1, 1, 1) },
      uGround: { value: new THREE.Color(0.7, 0.7, 0.75) },
      uRim: { value: 0.3 },
      uSpec: { value: 0.12 },
      uExposure: { value: 1 },
    },
  })
}

/** The dark-stage soft look; `applyTuning` can override every value afterwards. */
export function setSoftBallLook(material: THREE.ShaderMaterial): void {
  const u = material.uniforms
  ;(u.uSky.value as THREE.Color).setRGB(1.05, 1.05, 1.08)
  ;(u.uGround.value as THREE.Color).setRGB(0.62, 0.62, 0.7)
  u.uRim.value = 0.28
  u.uSpec.value = 0.14
  u.uExposure.value = 1.15
}
