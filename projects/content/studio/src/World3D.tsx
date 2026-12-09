import {useThree} from '@react-three/fiber';
import type {FC} from 'react';
import {useEffect, useLayoutEffect, useMemo, useRef} from 'react';
import * as THREE from 'three';
import type {FrameState, ShopFrameState, WalkerFrameState} from './types';

/**
 * World3D
 * -------
 * A warm, storybook-miniature coffee street. Everything that moves is derived
 * synchronously from `state` (which the composition builds from
 * `useCurrentFrame()`); there is deliberately no wall-clock / delta animation
 * anywhere in this file, so every seeked frame renders identically.
 *
 * Rendering contract: mount this INSIDE `<ThreeCanvas>` from `@remotion/three`.
 */

const CREAM = '#fff8ec';
const WOOD = '#8a6344';
const PANTS = '#4c4139';
const SHOE = '#332c26';
/** Top of the raised sidewalk: walkers are authored at y = 0 in the director. */
const GROUND_Y = 0.16;

const FONT_STACK =
  '"Trebuchet MS", "Segoe UI", system-ui, "DejaVu Sans", sans-serif';

const SKIN_TONES = ['#f6d5b8', '#f0c9a6', '#e8bb95', '#d9a87f'];
const HAIR_TONES = ['#3a2d25', '#5b3f2d', '#2a2522', '#8a6242', '#a8754b'];
const FOLIAGE_TONES = ['#8a9c62', '#7d9057', '#93a56a', '#86995f'];

const clamp01 = (value: number): number => THREE.MathUtils.clamp(value, 0, 1);

const hashString = (value: string): number => {
  let hash = 0;
  for (let index = 0; index < value.length; index += 1) {
    hash = (hash * 31 + value.charCodeAt(index)) | 0;
  }
  return Math.abs(hash);
};

const dimColor = (hex: string, factor: number): string => {
  const color = new THREE.Color(hex).multiplyScalar(factor);
  return `#${color.getHexString()}`;
};

const mixColor = (a: string, b: string, amount: number): string => {
  const color = new THREE.Color(a).lerp(new THREE.Color(b), amount);
  return `#${color.getHexString()}`;
};

const formatMoney = (value: number): string => {
  if (!Number.isFinite(value)) {
    return '$0';
  }
  return `$${Number.isInteger(value) ? value : value.toFixed(2)}`;
};

// ---------------------------------------------------------------------------
// Camera
// ---------------------------------------------------------------------------

/**
 * The camera is driven directly rather than animated: position, lookAt and fov
 * are applied during render *and* in layout/passive effects so frame 0 and
 * every seeked frame use the exact same camera pose with no one-frame lag.
 */
const CameraRig: FC<{camera: FrameState['camera']}> = ({camera: cameraState}) => {
  const camera = useThree((root) => root.camera);

  const [px, py, pz] = cameraState.position;
  const [lx, ly, lz] = cameraState.lookAt;
  const fov = cameraState.fov;

  const apply = (): void => {
    camera.position.set(px, py, pz);
    camera.lookAt(lx, ly, lz);
    camera.rotateZ(cameraState.roll ?? 0);
    const perspective = camera as THREE.PerspectiveCamera;
    if (perspective.isPerspectiveCamera) {
      perspective.fov = fov;
      perspective.updateProjectionMatrix();
    }
    camera.updateMatrixWorld();
  };

  // Synchronous during render: the WebGL frame that follows uses this pose.
  apply();
  useLayoutEffect(apply);
  useEffect(apply);

  return null;
};

// ---------------------------------------------------------------------------
// Canvas text helpers (zero external font/asset fetches)
// ---------------------------------------------------------------------------

const roundedRectPath = (
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): void => {
  const r = Math.min(radius, width / 2, height / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + width - r, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + r);
  ctx.lineTo(x + width, y + height - r);
  ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
  ctx.lineTo(x + r, y + height);
  ctx.quadraticCurveTo(x, y + height, x, y + height - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
};

const fitText = (
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  initialSize: number,
  weight: string,
): number => {
  let size = initialSize;
  while (size > 9) {
    ctx.font = `${weight} ${size}px ${FONT_STACK}`;
    if (ctx.measureText(text).width <= maxWidth) {
      break;
    }
    size -= 1;
  }
  return size;
};

const drawShopSign = (
  canvas: HTMLCanvasElement,
  shop: ShopFrameState,
): void => {
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return;
  }

  const width = canvas.width;
  const height = canvas.height;
  const totalCups = Math.max(1, shop.sold + shop.cupsLeft);
  const remaining = Math.max(0, shop.cupsLeft);
  const ratio = clamp01(remaining / totalCups);

  ctx.clearRect(0, 0, width, height);

  // Espresso panel with a brand-coloured inlay.
  const background = ctx.createLinearGradient(0, 0, 0, height);
  background.addColorStop(0, '#463a30');
  background.addColorStop(1, '#241d18');
  ctx.fillStyle = background;
  roundedRectPath(ctx, 3, 3, width - 6, height - 6, 16);
  ctx.fill();

  ctx.strokeStyle = shop.color;
  ctx.lineWidth = 5;
  roundedRectPath(ctx, 6.5, 6.5, width - 13, height - 13, 13);
  ctx.stroke();

  ctx.strokeStyle = 'rgba(255, 246, 228, 0.22)';
  ctx.lineWidth = 1.5;
  roundedRectPath(ctx, 12, 12, width - 24, height - 24, 10);
  ctx.stroke();

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  const title = shop.name.toUpperCase();

  if (shop.soldOut) {
    const soldOutTitleSize = fitText(ctx, title, width - 38, 23, '800');
    ctx.font = `800 ${soldOutTitleSize}px ${FONT_STACK}`;
    ctx.fillStyle = '#fff4e2';
    ctx.fillText(title, width / 2, 27);

    // Bold red SOLD OUT banner.
    const bannerX = 15;
    const bannerY = 47;
    const bannerW = width - 30;
    const bannerH = 47;
    ctx.fillStyle = '#d3392d';
    roundedRectPath(ctx, bannerX, bannerY, bannerW, bannerH, 10);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 248, 236, 0.85)';
    ctx.lineWidth = 2;
    roundedRectPath(ctx, bannerX, bannerY, bannerW, bannerH, 10);
    ctx.stroke();

    // Subtle diagonal ribbon texture.
    ctx.save();
    roundedRectPath(ctx, bannerX, bannerY, bannerW, bannerH, 10);
    ctx.clip();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
    ctx.lineWidth = 6;
    for (let x = bannerX - bannerH; x < bannerX + bannerW; x += 17) {
      ctx.beginPath();
      ctx.moveTo(x, bannerY + bannerH);
      ctx.lineTo(x + bannerH, bannerY);
      ctx.stroke();
    }
    ctx.restore();

    ctx.font = `900 27px ${FONT_STACK}`;
    ctx.fillStyle = '#fffaf2';
    ctx.fillText('SOLD OUT!', width / 2, bannerY + bannerH / 2 + 1);
    return;
  }

  // Shop name.
  const titleSize = fitText(ctx, title, width - 36, 28, '800');
  ctx.font = `800 ${titleSize}px ${FONT_STACK}`;
  ctx.shadowColor = 'rgba(0, 0, 0, 0.45)';
  ctx.shadowBlur = 4;
  ctx.shadowOffsetY = 1;
  ctx.fillStyle = '#fff4e2';
  ctx.fillText(title, width / 2, 34);
  ctx.shadowBlur = 0;
  ctx.shadowOffsetY = 0;

  // Price chip (left).
  ctx.textAlign = 'left';
  ctx.font = `800 15px ${FONT_STACK}`;
  const priceLabel = formatMoney(shop.price);
  const chipWidth = Math.max(50, ctx.measureText(priceLabel).width + 22);
  ctx.fillStyle = shop.color;
  roundedRectPath(ctx, 18, 53, chipWidth, 23, 9);
  ctx.fill();
  ctx.fillStyle = '#241c17';
  ctx.fillText(priceLabel, 29, 65);

  // Cups remaining (right).
  ctx.textAlign = 'right';
  ctx.font = `800 14px ${FONT_STACK}`;
  ctx.fillStyle = '#f2e7d3';
  ctx.fillText(`${remaining}/${totalCups}`, width - 18, 65);

  // Cups bar.
  const barX = 18;
  const barY = 86;
  const barW = width - 36;
  const barH = 10;
  ctx.fillStyle = 'rgba(255, 248, 236, 0.16)';
  roundedRectPath(ctx, barX, barY, barW, barH, 5);
  ctx.fill();
  if (ratio > 0) {
    ctx.fillStyle = ratio <= 0.18 ? '#e8553f' : shop.color;
    roundedRectPath(ctx, barX, barY, Math.max(barH, barW * ratio), barH, 5);
    ctx.fill();
  }
};

const drawCalloutPill = (
  canvas: HTMLCanvasElement,
  text: string,
  color: string,
): void => {
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return;
  }

  const width = canvas.width;
  const height = canvas.height;
  ctx.clearRect(0, 0, width, height);

  ctx.save();
  ctx.shadowColor = 'rgba(36, 28, 23, 0.4)';
  ctx.shadowBlur = 10;
  ctx.shadowOffsetY = 4;
  ctx.fillStyle = color || CREAM;
  roundedRectPath(ctx, 8, 8, width - 16, height - 16, 26);
  ctx.fill();
  ctx.restore();

  ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
  ctx.lineWidth = 3;
  roundedRectPath(ctx, 9.5, 9.5, width - 19, height - 19, 25);
  ctx.stroke();

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const textSize = fitText(ctx, text, width - 38, 44, '900');
  ctx.font = `900 ${textSize}px ${FONT_STACK}`;
  ctx.lineWidth = 6;
  ctx.lineJoin = 'round';
  ctx.strokeStyle = 'rgba(36, 28, 23, 0.55)';
  ctx.strokeText(text, width / 2, height / 2 + 2);
  ctx.fillStyle = '#fffaf2';
  ctx.fillText(text, width / 2, height / 2 + 2);
};

// ---------------------------------------------------------------------------
// Storefront interior (one shared CanvasTexture)
// ---------------------------------------------------------------------------

const makeWindowTexture = (): THREE.CanvasTexture => {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 160;
  const ctx = canvas.getContext('2d');

  if (ctx) {
    // Warm interior wash.
    const glow = ctx.createLinearGradient(0, 0, 0, 160);
    glow.addColorStop(0, '#fff2d4');
    glow.addColorStop(0.55, '#ffd99a');
    glow.addColorStop(1, '#e6a65c');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, 256, 160);

    // Soft ceiling light blooms.
    for (const x of [64, 192]) {
      const bloom = ctx.createRadialGradient(x, 20, 2, x, 20, 54);
      bloom.addColorStop(0, 'rgba(255, 246, 211, 0.95)');
      bloom.addColorStop(1, 'rgba(255, 246, 211, 0)');
      ctx.fillStyle = bloom;
      ctx.beginPath();
      ctx.arc(x, 20, 54, 0, Math.PI * 2);
      ctx.fill();
    }

    // Pendant cords + bulbs.
    ctx.strokeStyle = 'rgba(70, 43, 27, 0.7)';
    ctx.lineWidth = 2;
    for (const x of [64, 192]) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, 24);
      ctx.stroke();
      ctx.fillStyle = '#4a2f1e';
      ctx.beginPath();
      ctx.moveTo(x - 10, 24);
      ctx.lineTo(x + 10, 24);
      ctx.lineTo(x + 7, 31);
      ctx.lineTo(x - 7, 31);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#ffe2a1';
      ctx.beginPath();
      ctx.arc(x, 35, 5, 0, Math.PI * 2);
      ctx.fill();
    }

    // Back shelf with cups.
    ctx.fillStyle = 'rgba(98, 60, 35, 0.55)';
    ctx.fillRect(18, 62, 220, 5);
    ctx.fillRect(18, 90, 220, 5);
    for (let index = 0; index < 5; index += 1) {
      const x = 32 + index * 22;
      ctx.fillStyle = '#fdf3df';
      ctx.beginPath();
      ctx.moveTo(x, 48);
      ctx.lineTo(x + 12, 48);
      ctx.lineTo(x + 10, 60);
      ctx.lineTo(x + 2, 60);
      ctx.closePath();
      ctx.fill();
    }

    // Barista silhouette behind the counter.
    ctx.fillStyle = 'rgba(74, 44, 27, 0.72)';
    ctx.beginPath();
    ctx.arc(186, 82, 17, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(162, 130);
    ctx.lineTo(165, 100);
    ctx.quadraticCurveTo(186, 90, 207, 100);
    ctx.lineTo(210, 130);
    ctx.closePath();
    ctx.fill();

    // Counter.
    ctx.fillStyle = '#6a452d';
    ctx.fillRect(0, 122, 256, 38);
    ctx.fillStyle = '#c99f6b';
    ctx.fillRect(0, 118, 256, 7);
    ctx.fillStyle = 'rgba(255, 224, 167, 0.35)';
    ctx.fillRect(0, 119, 256, 2);

    // Glass reflections.
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
    ctx.lineWidth = 9;
    for (const x of [54, 84, 228]) {
      ctx.beginPath();
      ctx.moveTo(x, 140);
      ctx.lineTo(x + 32, 18);
      ctx.stroke();
    }
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  return texture;
};

// ---------------------------------------------------------------------------
// Shop signboard (CanvasTexture, cached per shop instance)
// ---------------------------------------------------------------------------

const ShopSignboard: FC<{shop: ShopFrameState}> = ({shop}) => {
  const canvas = useMemo(() => {
    const next = document.createElement('canvas');
    next.width = 256;
    next.height = 112;
    return next;
  }, []);

  const texture = useMemo(() => {
    const next = new THREE.CanvasTexture(canvas);
    next.colorSpace = THREE.SRGBColorSpace;
    next.anisotropy = 4;
    next.minFilter = THREE.LinearMipmapLinearFilter;
    next.magFilter = THREE.LinearFilter;
    return next;
  }, [canvas]);

  const signature = [
    shop.name,
    shop.color,
    shop.price,
    shop.cupsLeft,
    shop.sold,
    shop.soldOut ? 1 : 0,
  ].join('|');
  const lastSignature = useRef<string | null>(null);

  // Draw synchronously during render so the very first captured frame already
  // contains crisp sign content.
  if (lastSignature.current !== signature) {
    lastSignature.current = signature;
    drawShopSign(canvas, shop);
    texture.needsUpdate = true;
  }

  useEffect(() => {
    return () => {
      texture.dispose();
    };
  }, [texture]);

  return (
    <group position={[0, 2.01, 1.1]}>
      <mesh position={[0, 0, -0.045]}>
        <boxGeometry args={[1.44, 0.68, 0.07]} />
        <meshStandardMaterial
          color={dimColor('#3a2f27', shop.dimmed ? 0.7 : 1)}
          roughness={0.8}
        />
      </mesh>
      <mesh position={[0, 0, -0.005]} renderOrder={2}>
        <planeGeometry args={[1.34, 0.586]} />
        <meshBasicMaterial
          map={texture}
          color={shop.dimmed ? '#b8aea2' : '#ffffff'}
          toneMapped={false}
        />
      </mesh>
    </group>
  );
};

// Paint repeatable stone joints and fine stucco without putting extra geometry
// at the wall and pavement edges, where it could catch the ink pass.
function makeSurfaceTexture(surface: 'brick' | 'pavers'): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  const brick = surface === 'brick';
  const columns = brick ? 3 : 2;
  const rows = brick ? 6 : 2;
  const width = canvas.width / columns;
  const height = canvas.height / rows;

  ctx.fillStyle = brick ? '#e5e5e5' : '#c8c8c8';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  for (let row = 0; row < rows; row++) {
    for (let col = -1; col < columns; col++) {
      const tile = (col + columns) % columns;
      const shade = 238 + hashString(`${surface}-${row}-${tile}`) % 17;
      const x = (col + (brick && row % 2 ? 0.5 : 0)) * width;
      const y = row * height;
      ctx.fillStyle = `rgb(${shade} ${shade} ${shade})`;
      ctx.fillRect(x + 1, y + 1, width - 2, height - 2);
    }
  }

  const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
  let seed = 89173;
  for (let i = 0; i < pixels.data.length; i += 4) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const shade = pixels.data[i] - (seed >>> 29);
    pixels.data[i] = pixels.data[i + 1] = pixels.data[i + 2] = shade;
  }
  ctx.putImageData(pixels, 0, 0);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(brick ? 2 : 13, brick ? 2 : 1);
  texture.anisotropy = 4;
  return texture;
}

// ---------------------------------------------------------------------------
// Shop
// ---------------------------------------------------------------------------

const ShopBuilding: FC<{
  shop: ShopFrameState;
  windowTexture: THREE.Texture;
  wallTexture: THREE.Texture;
}> = ({shop, windowTexture, wallTexture}) => {
  const pulseScale = 1 + shop.pulse * 0.04;
  const dim = shop.dimmed ? 0.62 : 1;

  const wallBase = ['#f7ecdb', '#f5e8d3', '#f7eedf'][shop.index] ?? '#f7ecdb';
  const wall = dimColor(mixColor(wallBase, shop.color, 0.07), dim);
  const wallShadow = dimColor('#e6d6bd', dim);
  const roof = dimColor('#d8c3a4', dim);
  const trim = dimColor(shop.color, dim);
  const wood = dimColor(WOOD, dim);
  const woodDark = dimColor('#6c4d34', dim);
  const windowGlow = shop.dimmed ? 0.42 : 1.15;
  const glowColor = dimColor('#ffd9a0', shop.dimmed ? 0.62 : 1);

  const slatCount = 8;
  const slatWidth = 2.9 / slatCount;

  return (
    <group
      position={[shop.x, 0.16, -1.2]}
      scale={[pulseScale, pulseScale, pulseScale]}
    >
      {/* Building body */}
      <mesh position={[0, 1.15, 0]}>
        <boxGeometry args={[2.7, 2.3, 2.1]} />
        <meshStandardMaterial color={wall} map={wallTexture} roughness={0.92} />
      </mesh>

      {/* Base trim + plinth */}
      <mesh position={[0, 0.1, 0.03]}>
        <boxGeometry args={[2.78, 0.2, 2.16]} />
        <meshStandardMaterial color={wallShadow} roughness={0.95} />
      </mesh>

      {/* Roof slab and trim */}
      <mesh position={[0, 2.37, 0]}>
        <boxGeometry args={[2.94, 0.16, 2.32]} />
        <meshStandardMaterial color={roof} roughness={0.9} />
      </mesh>
      <mesh position={[0, 2.28, 0.02]}>
        <boxGeometry args={[2.86, 0.08, 2.18]} />
        <meshStandardMaterial color={trim} roughness={0.85} />
      </mesh>
      <mesh position={[0, 2.46, -0.02]}>
        <boxGeometry args={[2.72, 0.05, 2.12]} />
        <meshStandardMaterial color={dimColor('#efe1c9', dim)} roughness={0.9} />
      </mesh>

      {/* Little rooftop chimney for silhouette interest */}
      <mesh position={[-0.86, 2.68, -0.48]}>
        <boxGeometry args={[0.28, 0.46, 0.28]} />
        <meshStandardMaterial color={dimColor('#b98a68', dim)} roughness={0.95} />
      </mesh>
      <mesh position={[-0.86, 2.91, -0.48]}>
        <boxGeometry args={[0.34, 0.06, 0.34]} />
        <meshStandardMaterial color={dimColor('#a9795a', dim)} roughness={0.95} />
      </mesh>

      {/* Warm glowing storefront window */}
      <mesh position={[-0.34, 0.97, 1.075]}>
        <boxGeometry args={[1.36, 0.86, 0.05]} />
        <meshStandardMaterial
          color={dimColor('#ffe9c2', dim)}
          emissive={glowColor}
          emissiveIntensity={windowGlow}
          roughness={0.32}
        />
      </mesh>
      {/* Warm cafe interior seen through the glass */}
      <mesh position={[-0.34, 0.97, 1.102]}>
        <planeGeometry args={[1.36, 0.86]} />
        <meshBasicMaterial
          map={windowTexture}
          color={shop.dimmed ? '#a89d8f' : '#ffffff'}
          toneMapped={false}
        />
      </mesh>
      {/* Window frame */}
      <mesh position={[-0.34, 0.52, 1.08]}>
        <boxGeometry args={[1.52, 0.07, 0.1]} />
        <meshStandardMaterial color={wood} roughness={0.85} />
      </mesh>
      <mesh position={[-0.34, 1.42, 1.08]}>
        <boxGeometry args={[1.52, 0.07, 0.1]} />
        <meshStandardMaterial color={wood} roughness={0.85} />
      </mesh>
      <mesh position={[-1.1, 0.97, 1.08]}>
        <boxGeometry args={[0.07, 0.95, 0.1]} />
        <meshStandardMaterial color={wood} roughness={0.85} />
      </mesh>
      <mesh position={[0.42, 0.97, 1.08]}>
        <boxGeometry args={[0.07, 0.95, 0.1]} />
        <meshStandardMaterial color={wood} roughness={0.85} />
      </mesh>
      <mesh position={[-0.34, 0.97, 1.112]}>
        <boxGeometry args={[0.045, 0.86, 0.05]} />
        <meshStandardMaterial color={woodDark} roughness={0.85} />
      </mesh>

      {/* Wooden door */}
      <mesh position={[0.86, 0.58, 1.06]}>
        <boxGeometry args={[0.54, 1.12, 0.08]} />
        <meshStandardMaterial color={wood} roughness={0.82} />
      </mesh>
      <mesh position={[0.86, 0.92, 1.105]}>
        <boxGeometry args={[0.32, 0.38, 0.025]} />
        <meshStandardMaterial color={woodDark} roughness={0.85} />
      </mesh>
      <mesh position={[0.86, 0.38, 1.105]}>
        <boxGeometry args={[0.32, 0.26, 0.025]} />
        <meshStandardMaterial color={woodDark} roughness={0.85} />
      </mesh>
      <mesh position={[1.05, 0.62, 1.13]}>
        <sphereGeometry args={[0.028, 10, 8]} />
        <meshStandardMaterial
          color="#d8b26a"
          metalness={0.45}
          roughness={0.35}
        />
      </mesh>
      <mesh position={[0.86, 0.035, 1.28]}>
        <boxGeometry args={[0.74, 0.07, 0.34]} />
        <meshStandardMaterial color={dimColor('#d6c6ae', dim)} roughness={0.95} />
      </mesh>

      {/* Striped cafe awning */}
      <group position={[0, 1.64, 1.55]} rotation={[0.21, 0, 0]}>
        {Array.from({length: slatCount}, (_, index) => (
          <group
            key={index}
            position={[-1.45 + slatWidth * (index + 0.5), 0, 0]}
          >
            <mesh>
              <boxGeometry args={[slatWidth - 0.012, 0.052, 0.7]} />
              <meshStandardMaterial
                color={index % 2 === 0 ? trim : CREAM}
                roughness={0.88}
              />
            </mesh>
            <mesh position={[0, -0.095, 0.337]}>
              <boxGeometry args={[slatWidth - 0.012, 0.14, 0.028]} />
              <meshStandardMaterial
                color={index % 2 === 0 ? trim : CREAM}
                roughness={0.88}
              />
            </mesh>
          </group>
        ))}
      </group>

      {/* Signboard above the awning */}
      <ShopSignboard shop={shop} />

      {/* Potted plant beside the door */}
      <group position={[-1.08, 0, 1.28]}>
        <mesh position={[0, 0.13, 0]}>
          <cylinderGeometry args={[0.13, 0.1, 0.26, 10]} />
          <meshStandardMaterial color={dimColor('#b98a68', dim)} roughness={0.95} />
        </mesh>
        <mesh position={[0, 0.27, 0]}>
          <sphereGeometry args={[0.19, 8, 6]} />
          <meshStandardMaterial
            color={dimColor('#7d9057', dim)}
            roughness={0.9}
            flatShading
          />
        </mesh>
        <mesh position={[0.1, 0.4, 0]}>
          <sphereGeometry args={[0.12, 8, 6]} />
          <meshStandardMaterial
            color={dimColor('#93a56a', dim)}
            roughness={0.9}
            flatShading
          />
        </mesh>
      </group>

      {/* Side windows (visible in the tight close-up angles) */}
      {[-1, 1].map((side) => (
        <group
          key={`side-window-${side}`}
          position={[side * 1.352, 1.18, 0.42]}
          rotation={[0, side * Math.PI * 0.5, 0]}
        >
          <mesh>
            <planeGeometry args={[0.74, 0.58]} />
            <meshBasicMaterial
              map={windowTexture}
              color={shop.dimmed ? '#a89d8f' : '#ffffff'}
              toneMapped={false}
            />
          </mesh>
          <mesh position={[0, 0.31, 0.015]}>
            <boxGeometry args={[0.84, 0.06, 0.06]} />
            <meshStandardMaterial color={wood} roughness={0.85} />
          </mesh>
          <mesh position={[0, -0.31, 0.015]}>
            <boxGeometry args={[0.84, 0.06, 0.06]} />
            <meshStandardMaterial color={wood} roughness={0.85} />
          </mesh>
          <mesh position={[-0.39, 0, 0.015]}>
            <boxGeometry args={[0.06, 0.62, 0.06]} />
            <meshStandardMaterial color={wood} roughness={0.85} />
          </mesh>
          <mesh position={[0.39, 0, 0.015]}>
            <boxGeometry args={[0.06, 0.62, 0.06]} />
            <meshStandardMaterial color={wood} roughness={0.85} />
          </mesh>
          <mesh position={[0, 0, 0.018]}>
            <boxGeometry args={[0.04, 0.58, 0.05]} />
            <meshStandardMaterial color={woodDark} roughness={0.85} />
          </mesh>
          <mesh position={[0, -0.355, 0.06]}>
            <boxGeometry args={[0.9, 0.06, 0.18]} />
            <meshStandardMaterial color={wood} roughness={0.88} />
          </mesh>
        </group>
      ))}

      {/* Warm spill of light on the pavement */}
      <mesh position={[0, 0.012, 1.7]} rotation={[-Math.PI / 2, 0, 0]}>
        <planeGeometry args={[1.7, 0.95]} />
        <meshBasicMaterial
          color="#ffca7a"
          transparent
          opacity={shop.dimmed ? 0.05 : 0.12}
          depthWrite={false}
          toneMapped={false}
        />
      </mesh>
    </group>
  );
};

// ---------------------------------------------------------------------------
// Walkers
// ---------------------------------------------------------------------------

const CalloutSprite: FC<{text: string; color: string}> = ({text, color}) => {
  const texture = useMemo(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 96;
    drawCalloutPill(canvas, text, color);
    const next = new THREE.CanvasTexture(canvas);
    next.colorSpace = THREE.SRGBColorSpace;
    next.anisotropy = 4;
    next.minFilter = THREE.LinearFilter;
    next.magFilter = THREE.LinearFilter;
    next.generateMipmaps = false;
    return next;
  }, [text, color]);

  useEffect(() => {
    return () => {
      texture.dispose();
    };
  }, [texture]);

  // Fixed, town-poster-sized callout. Long pills shift slightly toward frame
  // centre so a tight hero close-up cannot clip them off the edge.
  const scale = 0.5;
  const offsetX = text.length >= 7 ? -0.16 : -0.07;

  return (
    <sprite
      position={[offsetX, 1.02, 0]}
      scale={[scale, scale * 0.375, 1]}
    >
      <spriteMaterial
        map={texture}
        transparent
        depthWrite={false}
        toneMapped={false}
      />
    </sprite>
  );
};

const CoffeeCup: FC<{bandColor: string}> = ({bandColor}) => {
  return (
    <group position={[0, -0.15, 0.115]}>
      <mesh>
        <cylinderGeometry args={[0.033, 0.027, 0.068, 10]} />
        <meshStandardMaterial color="#fbf6ec" roughness={0.6} />
      </mesh>
      <mesh position={[0, 0.004, 0]}>
        <cylinderGeometry args={[0.0345, 0.0335, 0.026, 10, 1, true]} />
        <meshStandardMaterial
          color={bandColor}
          roughness={0.75}
          side={THREE.DoubleSide}
        />
      </mesh>
      <mesh position={[0, 0.036, 0]}>
        <cylinderGeometry args={[0.036, 0.036, 0.012, 10]} />
        <meshStandardMaterial color="#c59a6b" roughness={0.7} />
      </mesh>
      <mesh position={[0, 0.043, 0]}>
        <cylinderGeometry args={[0.024, 0.024, 0.004, 10]} />
        <meshStandardMaterial color="#4a2b20" roughness={0.8} />
      </mesh>
    </group>
  );
};

const WalkerMesh: FC<{walker: WalkerFrameState}> = ({walker}) => {
  const seed = hashString(String(walker.id));
  const skin = SKIN_TONES[seed % SKIN_TONES.length] ?? '#f6d5b8';
  const hair = HAIR_TONES[(seed >> 3) % HAIR_TONES.length] ?? '#3a2d25';
  const shirt = walker.shirtColor || '#6a8fbf';
  const bandColor = mixColor(shirt, '#ffffff', 0.35);

  // facingY is a radian yaw from the director (local +z is the walker's front).
  const facing = walker.facingY;

  // Motion derived from deterministic state (position), never wall-clock time.
  const phase = walker.x * 9 + (seed % 7);
  const stride = Math.sin(phase) * 0.33;
  const bob = Math.abs(Math.sin(phase)) * 0.012;

  const mood = walker.mood;
  const eyeScale: [number, number, number] =
    mood === 'shocked'
      ? [1.25, 1.25, 1.1]
      : mood === 'happy'
        ? [1, 0.68, 1]
        : mood === 'sad'
          ? [1, 0.85, 1]
          : [1, 1, 1];
  const browRotationZ = (side: number): number => {
    if (mood === 'shocked') {
      return -0.32 * side;
    }
    if (mood === 'sad') {
      return -0.26 * side;
    }
    if (mood === 'happy') {
      return 0.06 * side;
    }
    return 0.03 * side;
  };
  const browY = mood === 'shocked' ? 0.086 : mood === 'sad' ? 0.068 : 0.075;
  const headTilt = mood === 'happy' ? 0.12 : 0;
  const headNod = mood === 'sad' ? 0.17 : mood === 'shocked' ? -0.07 : 0;
  const armAngle =
    mood === 'shocked'
      ? 1
      : mood === 'happy'
        ? 0.34
        : mood === 'sad'
          ? 0.26
          : 0.13;

  const heroRingOpacity = 0.42 + 0.16 * (0.5 + 0.5 * Math.sin(phase * 0.8));

  return (
    <group
      position={[walker.x, walker.y + GROUND_Y, walker.z]}
      rotation={[0, facing, 0]}
    >
      {/* Ground-contact shadow */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.02, 0]}>
        <circleGeometry args={[0.19, 18]} />
        <meshBasicMaterial
          color="#241f1a"
          transparent
          opacity={0.2}
          depthWrite={false}
        />
      </mesh>

      {/* Hero highlight ring */}
      {walker.isHero ? (
        <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.022, 0]}>
          <ringGeometry args={[0.2, 0.27, 32]} />
          <meshBasicMaterial
            color="#ffc46b"
            transparent
            opacity={heroRingOpacity}
            depthWrite={false}
            side={THREE.DoubleSide}
            toneMapped={false}
          />
        </mesh>
      ) : null}

      <group position={[0, bob, 0]}>
        {/* Legs + shoes */}
        {[-1, 1].map((side) => (
          <group
            key={`leg-${side}`}
            position={[side * 0.06, 0.22, 0]}
            rotation={[stride * side, 0, 0]}
          >
            <mesh position={[0, -0.08, 0]}>
              <capsuleGeometry args={[0.038, 0.08, 4, 8]} />
              <meshStandardMaterial color={PANTS} roughness={0.92} />
            </mesh>
            <mesh position={[0, -0.168, 0.02]}>
              <boxGeometry args={[0.075, 0.036, 0.115]} />
              <meshStandardMaterial color={SHOE} roughness={0.85} />
            </mesh>
          </group>
        ))}

        {/* Rounded torso */}
        <mesh position={[0, 0.38, 0]}>
          <capsuleGeometry args={[0.115, 0.16, 6, 12]} />
          <meshStandardMaterial color={shirt} roughness={0.78} />
        </mesh>

        {/* Cream collar */}
        <mesh position={[0, 0.575, 0]}>
          <cylinderGeometry args={[0.088, 0.095, 0.04, 12]} />
          <meshStandardMaterial color={CREAM} roughness={0.8} />
        </mesh>

        {/* Arms + hands (+ cup) */}
        {[-1, 1].map((side) => (
          <group
            key={`arm-${side}`}
            position={[side * 0.135, 0.5, 0]}
            rotation={[-stride * 0.5 * side, 0, side * armAngle]}
          >
            <mesh position={[0, -0.085, 0]}>
              <capsuleGeometry args={[0.03, 0.085, 4, 8]} />
              <meshStandardMaterial color={shirt} roughness={0.8} />
            </mesh>
            <mesh position={[0, -0.155, 0.005]}>
              <sphereGeometry args={[0.034, 10, 8]} />
              <meshStandardMaterial color={skin} roughness={0.75} />
            </mesh>
            {side === 1 && walker.hasCup ? (
              <CoffeeCup bandColor={bandColor} />
            ) : null}
          </group>
        ))}

        {/* Head */}
        <group position={[0, 0.7, 0]} rotation={[headNod, 0, headTilt]}>
          <mesh scale={[1, 1.03, 0.97]}>
            <sphereGeometry args={[0.155, 16, 14]} />
            <meshStandardMaterial color={skin} roughness={0.72} />
          </mesh>

          {/* Hair cap */}
          <mesh position={[0, 0.006, -0.002]}>
            <sphereGeometry
              args={[0.164, 16, 12, 0, Math.PI * 2, 0, Math.PI * 0.3]}
            />
            <meshStandardMaterial color={hair} roughness={0.86} />
          </mesh>

          {/* Ears */}
          {[-1, 1].map((side) => (
            <mesh
              key={`ear-${side}`}
              position={[side * 0.151, 0.002, 0]}
              scale={[0.5, 0.85, 0.72]}
            >
              <sphereGeometry args={[0.038, 8, 8]} />
              <meshStandardMaterial color={skin} roughness={0.75} />
            </mesh>
          ))}

          {/* Eyes (tucked slightly into head for clean side profiles) */}
          {[-1, 1].map((side) => (
            <group key={`eye-${side}`} position={[side * 0.056, 0.02, 0.136]}>
              <mesh scale={[eyeScale[0], eyeScale[1], eyeScale[2] * 0.78]}>
                <sphereGeometry args={[0.021, 12, 10]} />
                <meshStandardMaterial color="#241f1c" roughness={0.35} />
              </mesh>
              {mood !== 'happy' ? (
                <mesh position={[-side * 0.006, 0.008, 0.011]}>
                  <sphereGeometry args={[0.006, 8, 6]} />
                  <meshBasicMaterial color="#fffaf2" toneMapped={false} />
                </mesh>
              ) : null}
            </group>
          ))}

          {/* Eyebrows */}
          {[-1, 1].map((side) => (
            <mesh
              key={`brow-${side}`}
              position={[side * 0.056, browY, 0.137]}
              rotation={[0, 0, browRotationZ(side)]}
            >
              <boxGeometry args={[0.056, 0.012, 0.012]} />
              <meshStandardMaterial color={dimColor(hair, 0.7)} roughness={0.8} />
            </mesh>
          ))}

          {/* Mouth */}
          {mood === 'happy' ? (
            <mesh position={[0, -0.056, 0.145]} rotation={[0, 0, Math.PI]}>
              <torusGeometry args={[0.034, 0.009, 5, 12, Math.PI]} />
              <meshStandardMaterial color="#7a3a30" roughness={0.8} />
            </mesh>
          ) : mood === 'sad' ? (
            <mesh position={[0, -0.074, 0.145]}>
              <torusGeometry args={[0.03, 0.008, 5, 12, Math.PI]} />
              <meshStandardMaterial color="#7a3a30" roughness={0.8} />
            </mesh>
          ) : mood === 'shocked' ? (
            <mesh position={[0, -0.058, 0.144]} scale={[0.8, 1.3, 0.5]}>
              <sphereGeometry args={[0.022, 10, 8]} />
              <meshBasicMaterial color="#4a2b26" />
            </mesh>
          ) : (
            <mesh position={[0, -0.056, 0.146]}>
              <boxGeometry args={[0.05, 0.011, 0.01]} />
              <meshStandardMaterial color="#7a3a30" roughness={0.8} />
            </mesh>
          )}
        </group>
      </group>

      {walker.callout ? (
        <CalloutSprite text={walker.callout} color={walker.calloutColor} />
      ) : null}
    </group>
  );
};

// ---------------------------------------------------------------------------
// Street environment
// ---------------------------------------------------------------------------

const Tree: FC<{
  position: [number, number, number];
  scale: number;
  seed: number;
}> = ({position, scale, seed}) => {
  const foliageA = FOLIAGE_TONES[seed % FOLIAGE_TONES.length] ?? '#8a9c62';
  const foliageB =
    FOLIAGE_TONES[(seed + 2) % FOLIAGE_TONES.length] ?? '#7d9057';

  return (
    <group position={position} scale={scale}>
      {/* Planter */}
      <mesh position={[0, 0.12, 0]}>
        <boxGeometry args={[0.46, 0.24, 0.46]} />
        <meshStandardMaterial color="#c9a67e" roughness={0.94} />
      </mesh>
      <mesh position={[0, 0.245, 0]}>
        <cylinderGeometry args={[0.2, 0.2, 0.02, 12]} />
        <meshStandardMaterial color="#5a4636" roughness={1} />
      </mesh>
      {/* Trunk */}
      <mesh position={[0, 0.56, 0]}>
        <cylinderGeometry args={[0.045, 0.06, 0.6, 8]} />
        <meshStandardMaterial color="#8a6344" roughness={0.95} />
      </mesh>
      {/* Round low-poly foliage */}
      <mesh position={[0, 1.0, 0]}>
        <icosahedronGeometry args={[0.34, 0]} />
        <meshStandardMaterial color={foliageA} roughness={0.9} flatShading />
      </mesh>
      <mesh position={[0.17, 1.19, 0.05]}>
        <icosahedronGeometry args={[0.24, 0]} />
        <meshStandardMaterial color={foliageB} roughness={0.9} flatShading />
      </mesh>
      <mesh position={[-0.16, 1.15, -0.04]}>
        <icosahedronGeometry args={[0.22, 0]} />
        <meshStandardMaterial color={foliageA} roughness={0.9} flatShading />
      </mesh>
      <mesh position={[0.01, 1.33, 0]}>
        <icosahedronGeometry args={[0.19, 0]} />
        <meshStandardMaterial color={foliageB} roughness={0.9} flatShading />
      </mesh>
    </group>
  );
};

const StreetLamp: FC<{x: number; flip: number}> = ({x, flip}) => {
  return (
    <group
      position={[x, 0.16, 2.46]}
      rotation={[0, flip * Math.PI * 0.5, 0]}
    >
      <mesh position={[0, 0.05, 0]}>
        <cylinderGeometry args={[0.075, 0.095, 0.1, 10]} />
        <meshStandardMaterial color="#3f4a45" roughness={0.85} />
      </mesh>
      <mesh position={[0, 0.92, 0]}>
        <cylinderGeometry args={[0.022, 0.03, 1.68, 8]} />
        <meshStandardMaterial color="#3f4a45" roughness={0.8} />
      </mesh>
      <mesh position={[0.13, 1.78, 0]}>
        <boxGeometry args={[0.3, 0.045, 0.045]} />
        <meshStandardMaterial color="#3f4a45" roughness={0.8} />
      </mesh>
      <mesh position={[0.27, 1.715, 0]}>
        <coneGeometry args={[0.1, 0.12, 10, 1, true]} />
        <meshStandardMaterial
          color="#3f4a45"
          roughness={0.8}
          side={THREE.DoubleSide}
        />
      </mesh>
      <mesh position={[0.27, 1.66, 0]}>
        <sphereGeometry args={[0.045, 10, 8]} />
        <meshStandardMaterial
          color="#ffe9bc"
          emissive="#ffca7a"
          emissiveIntensity={1.6}
          roughness={0.35}
        />
      </mesh>
      <mesh position={[0.27, 0.012, 0]} rotation={[-Math.PI / 2, 0, 0]}>
        <circleGeometry args={[0.42, 20]} />
        <meshBasicMaterial
          color="#ffca7a"
          transparent
          opacity={0.08}
          depthWrite={false}
          toneMapped={false}
        />
      </mesh>
    </group>
  );
};

const Street: FC<{pavingTexture: THREE.Texture}> = ({pavingTexture}) => {
  const laneDashes = useMemo(
    () => Array.from({length: 9}, (_, index) => -9.6 + index * 2.4),
    [],
  );
  return (
    <group>
      {/* Warm grass / plaza base */}
      <mesh position={[0, -0.01, 0]} rotation={[-Math.PI / 2, 0, 0]}>
        <planeGeometry args={[70, 70]} />
        <meshStandardMaterial color="#b9c19c" roughness={1} />
      </mesh>

      {/* Raised shop apron (keeps the shops on the pavement) */}
      <mesh position={[0, 0.08, -1.1]}>
        <boxGeometry args={[26, 0.16, 2.6]} />
        <meshStandardMaterial color="#ded2bd" roughness={0.96} />
      </mesh>

      {/* Raised sidewalk */}
      <mesh position={[0, 0.08, 1.35]}>
        <boxGeometry args={[26, 0.16, 2.3]} />
        <meshStandardMaterial color="#e5dac8" roughness={0.95} />
      </mesh>

      <mesh position={[0, 0.1605, 1.35]} rotation={[-Math.PI / 2, 0, 0]}>
        <planeGeometry args={[26, 2.3]} />
        <meshStandardMaterial color="#e5dac8" map={pavingTexture} roughness={0.95} />
      </mesh>

      {/* Curb edge */}
      <mesh position={[0, 0.095, 2.58]}>
        <boxGeometry args={[26, 0.19, 0.16]} />
        <meshStandardMaterial color="#d8cbb4" roughness={0.94} />
      </mesh>

      {/* Espresso-slate road */}
      <mesh position={[0, 0.02, 4.7]}>
        <boxGeometry args={[30, 0.04, 4.2]} />
        <meshStandardMaterial color="#4a443f" roughness={0.98} />
      </mesh>

      {/* Dashed cream lane markings */}
      {laneDashes.map((x) => (
        <mesh key={`dash-${x}`} position={[x, 0.045, 4.6]}>
          <boxGeometry args={[0.72, 0.012, 0.13]} />
          <meshStandardMaterial color="#f1e5c8" roughness={0.9} />
        </mesh>
      ))}

      {/* Round trees in planters between the shops */}
      <Tree position={[-2.1, 0.16, -0.3]} scale={1} seed={1} />
      <Tree position={[2.1, 0.16, -0.3]} scale={0.92} seed={3} />
      <Tree position={[-6.5, 0.16, -0.3]} scale={1.06} seed={5} />
      <Tree position={[6.5, 0.16, -0.3]} scale={0.96} seed={7} />

      {/* Tiny streetlamps */}
      <StreetLamp x={-7.8} flip={-1} />
      <StreetLamp x={-2.4} flip={-1} />
      <StreetLamp x={2.4} flip={1} />
      <StreetLamp x={7.8} flip={1} />

      {/* Soft fogged hills in the far background for depth */}
      <mesh position={[-11, -0.5, -11]} scale={[7, 1.8, 4]}>
        <icosahedronGeometry args={[1, 1]} />
        <meshStandardMaterial color="#a8b287" roughness={1} flatShading />
      </mesh>
      <mesh position={[-3, -0.6, -13]} scale={[6, 2.4, 4]}>
        <icosahedronGeometry args={[1, 1]} />
        <meshStandardMaterial color="#9fae83" roughness={1} flatShading />
      </mesh>
      <mesh position={[5, -0.5, -12]} scale={[8, 1.6, 4]}>
        <icosahedronGeometry args={[1, 1]} />
        <meshStandardMaterial color="#b2bb95" roughness={1} flatShading />
      </mesh>
      <mesh position={[12, -0.55, -10]} scale={[5, 1.4, 3]}>
        <icosahedronGeometry args={[1, 1]} />
        <meshStandardMaterial color="#a3b086" roughness={1} flatShading />
      </mesh>
    </group>
  );
};

// ---------------------------------------------------------------------------
// World
// ---------------------------------------------------------------------------

const SKY_VERTEX = /* glsl */ `
  varying vec3 skyDirection;
  void main() {
    skyDirection = normalize(position);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const SKY_FRAGMENT = /* glsl */ `
  uniform vec3 horizon;
  uniform vec3 zenith;
  varying vec3 skyDirection;
  void main() {
    float altitude = smoothstep(-0.035, 0.29, normalize(skyDirection).y);
    gl_FragColor = vec4(mix(horizon, zenith, altitude), 1.0);
    #include <colorspace_fragment>
  }
`;

const SkyGradient: FC<{sunset: number}> = ({sunset}) => {
  const uniforms = useMemo(() => ({
    horizon: new THREE.Uniform(new THREE.Color()),
    zenith: new THREE.Uniform(new THREE.Color()),
  }), []);
  uniforms.horizon.value.set(mixColor('#e4edee', '#eda87a', sunset));
  uniforms.zenith.value.set(mixColor('#6a9be8', '#70568d', sunset));
  return (
    <mesh renderOrder={-10}>
      <sphereGeometry args={[65, 20, 12]} />
      <shaderMaterial
        side={THREE.BackSide}
        depthWrite={false}
        depthTest={false}
        toneMapped={false}
        vertexShader={SKY_VERTEX}
        fragmentShader={SKY_FRAGMENT}
        uniforms={uniforms}
      />
    </mesh>
  );
};

export const World3D: FC<{state: FrameState}> = ({state}) => {
  const windowTexture = useMemo(() => makeWindowTexture(), []);
  const wallTexture = useMemo(() => makeSurfaceTexture('brick'), []);
  const pavingTexture = useMemo(() => makeSurfaceTexture('pavers'), []);

  useEffect(() => () => {
    windowTexture.dispose();
    wallTexture.dispose();
    pavingTexture.dispose();
  }, [windowTexture, wallTexture, pavingTexture]);

  const {sunset} = state;
  const fill = mixColor('#7488c4', '#4b4a82', sunset);

  return (
    <>
      <SkyGradient sunset={sunset} />
      <fog attach="fog" args={[mixColor('#e4edee', '#eda87a', sunset), 15, 35]} />

      <hemisphereLight args={[mixColor('#dce9ff', '#d2abc7', sunset), fill, 1.37 - sunset * 0.15]} />
      <directionalLight
        position={[8, 14 - 9 * sunset, 10 - 4 * sunset]}
        intensity={1.75 - sunset * 0.1}
        color={mixColor('#fff2d6', '#ffb36b', sunset)}
      />
      <directionalLight position={[-8, 6, 4]} intensity={0.5 + sunset * 0.22} color={fill} />

      <CameraRig camera={state.camera} />
      <Street pavingTexture={pavingTexture} />

      {state.shops.map((shop) => (
        <ShopBuilding
          key={shop.id}
          shop={shop}
          windowTexture={windowTexture}
          wallTexture={wallTexture}
        />
      ))}

      {state.walkers.map((walker) => (
        <WalkerMesh key={walker.id} walker={walker} />
      ))}
    </>
  );
};
