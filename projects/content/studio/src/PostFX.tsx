import {useFrame} from '@react-three/fiber';
import {Bloom, DepthOfField, EffectComposer, ToneMapping} from '@react-three/postprocessing';
import {BlendFunction, DepthOfFieldEffect, Effect, EffectAttribute, ToneMappingMode} from 'postprocessing';
import {useEffect, useMemo, useRef} from 'react';
import {Color, Uniform} from 'three';
import type {CameraSpec} from './types';

const inkShader = /* glsl */ `
  uniform vec3 inkColor;

  float inkEdge(float center, float a, float b) {
    // Reject constant depth slopes such as the pavement and roof planes.
    float crease = abs(a + b - 2.0 * center);
    float jump = max(a, b) - center;
    float threshold = max(0.018, center * 0.005);
    return smoothstep(threshold, threshold * 2.2, min(crease, jump));
  }

  void mainImage(const in vec4 inputColor, const in vec2 uv, const in float depth,
    out vec4 outputColor) {
    float center = -getViewZ(depth);
    float fade = 1.0 - smoothstep(13.0, 23.0, center);
    float ink = 0.0;
    if (fade > 0.0) {
      vec2 d = texelSize * 2.75 * resolution.y / 1920.0;
      float left = -getViewZ(readDepth(uv - vec2(d.x, 0.0)));
      float right = -getViewZ(readDepth(uv + vec2(d.x, 0.0)));
      float bottom = -getViewZ(readDepth(uv - vec2(0.0, d.y)));
      float top = -getViewZ(readDepth(uv + vec2(0.0, d.y)));
      ink = max(inkEdge(center, left, right), inkEdge(center, bottom, top));
    }
    outputColor = vec4(mix(inputColor.rgb, inkColor, ink * fade * 0.96), inputColor.a);
  }
`;

export const PostFX: React.FC<{camera: CameraSpec; multisampling?: number}> = ({camera, multisampling = 4}) => {
  const ink = useMemo(() => new Effect('InkOutlines', inkShader, {
    // A standalone convolution pass lets the subsequent lens pass blur ink
    // along with the rest of the world.
    attributes: EffectAttribute.DEPTH | EffectAttribute.CONVOLUTION,
    blendFunction: BlendFunction.NORMAL,
    uniforms: new Map([['inkColor', new Uniform(new Color('#0d0a0c'))]]),
  }), []);
  useEffect(() => () => ink.dispose(), [ink]);

  const dof = useRef<DepthOfFieldEffect>(null);
  const dofStrength = camera.dofStrength ?? 0;
  useFrame(() => {
    if (dof.current) {
      dof.current.circleOfConfusionMaterial.worldFocusDistance = camera.focusDistance ?? 5;
    }
  });

  // Preserve composer passes as the camera moves, rebuilding only on lens cuts.
  return useMemo(() => (
    <EffectComposer multisampling={multisampling}>
      <primitive object={ink} />
      {dofStrength > 0 ? (
        <DepthOfField ref={dof} bokehScale={dofStrength} worldFocusRange={1.35} resolutionScale={0.4} />
      ) : <></>}
      <Bloom luminanceThreshold={1} intensity={0.35} mipmapBlur />
      <ToneMapping mode={ToneMappingMode.NEUTRAL} />
    </EffectComposer>
  ), [dofStrength, ink, multisampling]);
};
