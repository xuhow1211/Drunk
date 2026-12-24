/**
 * 3D 酒吧牌桌程序化貼圖與環境反射 CubeTexture 工廠。
 *
 * 全數於執行期以離屏 Canvas 產生，零外部圖片 / HDR 檔案、零 PMREM 離線著色器編譯：
 * - 6 面 64×64 深色霓虹酒吧反射環境圖（`CubeTexture`，<2ms 生成）
 * - 深紫黑絨布桌面（256×256 Albedo / Bump，含微弱中心暗角漸層）
 * - 深胡桃木 / 黑曜石烤漆木緣（256×256 Albedo）
 * - 桌心暗金徽章與「1 = WILD」刻紋（透明底，防止 Z-fighting）
 * - 荔枝紋消光皮革骰盅外殼（128×128 Bump）
 * - 深酒紅 / 暗紫絨布骰盅內襯（128×128 Albedo / Bump）
 * - 6 面高對比導角骰面（256×256 Albedo / Bump / Emissive，1 點琥珀金環＋桃紅核心）
 * - 假接觸陰影圓片、空間浮塵光點、「萬用」琥珀金微標與動態喊牌/座位銘牌貼圖
 */
import {
  CanvasTexture,
  CubeTexture,
  LinearFilter,
  LinearMipmapLinearFilter,
  RepeatWrapping,
  SRGBColorSpace,
} from 'three';
import type { DieFace } from '../../../lib/games/scene3d/types';

/** 單一骰面貼圖組（Albedo / Bump / Emissive）。 */
export interface DieFaceTextureSet {
  readonly map: CanvasTexture;
  readonly bumpMap: CanvasTexture;
  readonly emissiveMap: CanvasTexture;
}

/** 整桌共用的程序化貼圖與環境反射資源包（統一於 dispose 釋放）。 */
export interface ProceduralTextureBundle {
  readonly envCubeMap: CubeTexture;
  readonly feltMap: CanvasTexture;
  readonly feltBumpMap: CanvasTexture;
  readonly woodMap: CanvasTexture;
  readonly medallionMap: CanvasTexture;
  readonly leatherBumpMap: CanvasTexture;
  readonly velvetMap: CanvasTexture;
  readonly velvetBumpMap: CanvasTexture;
  readonly shadowMap: CanvasTexture;
  readonly dustMap: CanvasTexture;
  readonly wildBadgeMap: CanvasTexture;
  readonly diceFaces: Record<DieFace, DieFaceTextureSet>;
  dispose(): void;
}

/** 256px 骰面點位分布（與 GamePlayPage 2D SVG 一致，特寫下銳利易讀）。 */
const PIP_LAYOUT: Record<DieFace, ReadonlyArray<readonly [number, number]>> = {
  1: [[0.5, 0.5]],
  2: [
    [0.27, 0.27],
    [0.73, 0.73],
  ],
  3: [
    [0.27, 0.27],
    [0.5, 0.5],
    [0.73, 0.73],
  ],
  4: [
    [0.27, 0.27],
    [0.73, 0.27],
    [0.27, 0.73],
    [0.73, 0.73],
  ],
  5: [
    [0.27, 0.27],
    [0.73, 0.27],
    [0.5, 0.5],
    [0.27, 0.73],
    [0.73, 0.73],
  ],
  6: [
    [0.28, 0.24],
    [0.72, 0.24],
    [0.28, 0.5],
    [0.72, 0.5],
    [0.28, 0.76],
    [0.72, 0.76],
  ],
};

/** 決定性偽亂數產生器（確保紋理跨平台穩定且無需外部噪點圖）。 */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function createCanvas(width: number, height: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Unable to create 2D canvas context for procedural textures.');
  }
  return [canvas, ctx];
}

function finalizeTexture(
  canvas: HTMLCanvasElement,
  options?: { srgb?: boolean; repeat?: readonly [number, number]; wrap?: boolean },
): CanvasTexture {
  const texture = new CanvasTexture(canvas);
  if (options?.srgb) {
    texture.colorSpace = SRGBColorSpace;
  }
  if (options?.wrap) {
    texture.wrapS = RepeatWrapping;
    texture.wrapT = RepeatWrapping;
  }
  if (options?.repeat) {
    texture.repeat.set(options.repeat[0], options.repeat[1]);
  }
  texture.minFilter = LinearMipmapLinearFilter;
  texture.magFilter = LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

/** 建立零著色器編譯的 6 面 64×64 暗夜霓虹酒吧環境反射 CubeTexture。 */
function createBarEnvironmentCubeTexture(): CubeTexture {
  const size = 64;
  // Three.js CubeTexture 面順序：+X, -X, +Y, -Y, +Z, -Z
  const faceSpecs: Array<{
    bg: string;
    glow: string;
    shape: 'strip' | 'radial';
  }> = [
    { bg: '#0c0916', glow: '#38e8ff', shape: 'strip' }, // +X 右側霓虹青燈條
    { bg: '#0c0916', glow: '#b56eff', shape: 'strip' }, // -X 左側霓虹紫燈條
    { bg: '#130e24', glow: '#fff3de', shape: 'radial' }, // +Y 正上方暖白吊燈
    { bg: '#0b0813', glow: '#2b1f47', shape: 'radial' }, // -Y 深紫絨布微弱反光
    { bg: '#0c0916', glow: '#fb7185', shape: 'strip' }, // +Z 前側玫瑰桃點綴光
    { bg: '#0c0916', glow: '#ffd06b', shape: 'strip' }, // -Z 後方琥珀金吧檯燈
  ];

  const faces: HTMLCanvasElement[] = faceSpecs.map((spec) => {
    const [canvas, ctx] = createCanvas(size, size);
    ctx.fillStyle = spec.bg;
    ctx.fillRect(0, 0, size, size);

    if (spec.shape === 'radial') {
      const grad = ctx.createRadialGradient(size / 2, size / 2, 2, size / 2, size / 2, size * 0.48);
      grad.addColorStop(0, spec.glow);
      grad.addColorStop(0.55, `${spec.glow}66`);
      grad.addColorStop(1, 'rgba(12, 9, 22, 0)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, size, size);
    } else {
      const grad = ctx.createLinearGradient(0, size * 0.25, 0, size * 0.75);
      grad.addColorStop(0, 'rgba(12, 9, 22, 0)');
      grad.addColorStop(0.5, spec.glow);
      grad.addColorStop(1, 'rgba(12, 9, 22, 0)');
      ctx.fillStyle = grad;
      ctx.fillRect(4, size * 0.24, size - 8, size * 0.52);
    }
    return canvas;
  });

  const cube = new CubeTexture(faces);
  cube.colorSpace = SRGBColorSpace;
  cube.needsUpdate = true;
  return cube;
}

/** 產生深紫黑絨布桌面貼圖（256×256 ImageData 高速生成，含中心暗角）。 */
function createFeltTextures(): {
  feltMap: CanvasTexture;
  feltBumpMap: CanvasTexture;
} {
  const size = 256;
  const rand = mulberry32(42071);

  const [albedoCanvas, aCtx] = createCanvas(size, size);
  const [bumpCanvas, bCtx] = createCanvas(size, size);

  const aImg = aCtx.createImageData(size, size);
  const bImg = bCtx.createImageData(size, size);
  const aData = aImg.data;
  const bData = bImg.data;

  const half = size * 0.5;
  for (let y = 0; y < size; y += 1) {
    const dy = (y - half) / half;
    for (let x = 0; x < size; x += 1) {
      const dx = (x - half) / half;
      const dist = Math.min(1, Math.sqrt(dx * dx + dy * dy));
      const vignette = 1 - dist * 0.52;
      const weave = (((x + y) & 1) === 0 ? 1 : -1) * 4 + (rand() - 0.5) * 14;
      const idx = (y * size + x) * 4;

      aData[idx] = Math.max(0, Math.min(255, Math.round((34 + weave * 0.45) * vignette)));
      aData[idx + 1] = Math.max(0, Math.min(255, Math.round((27 + weave * 0.35) * vignette)));
      aData[idx + 2] = Math.max(0, Math.min(255, Math.round((58 + weave * 0.6) * vignette)));
      aData[idx + 3] = 255;

      const bv = Math.max(96, Math.min(168, Math.round(128 + weave * 1.8)));
      bData[idx] = bv;
      bData[idx + 1] = bv;
      bData[idx + 2] = bv;
      bData[idx + 3] = 255;
    }
  }
  aCtx.putImageData(aImg, 0, 0);
  bCtx.putImageData(bImg, 0, 0);

  return {
    feltMap: finalizeTexture(albedoCanvas, { srgb: true }),
    feltBumpMap: finalizeTexture(bumpCanvas),
  };
}

/** 產生深胡桃木／黑曜石鋼琴烤漆木緣貼圖（256×256 ImageData 高速生成）。 */
function createWoodTexture(): CanvasTexture {
  const size = 256;
  const rand = mulberry32(99103);
  const [albedoCanvas, aCtx] = createCanvas(size, size);

  const aImg = aCtx.createImageData(size, size);
  const aData = aImg.data;

  for (let y = 0; y < size; y += 1) {
    const wave = Math.sin(y * 0.16) * 0.5 + Math.sin(y * 0.44) * 0.35 + (rand() - 0.5) * 0.25;
    const tone = Math.max(0, Math.min(1, 0.5 + wave * 0.45));
    const r = Math.floor(22 + tone * 30);
    const g = Math.floor(14 + tone * 19);
    const b = Math.floor(26 + tone * 26);

    for (let x = 0; x < size; x += 1) {
      const idx = (y * size + x) * 4;
      aData[idx] = r;
      aData[idx + 1] = g;
      aData[idx + 2] = b;
      aData[idx + 3] = 255;
    }
  }
  aCtx.putImageData(aImg, 0, 0);

  return finalizeTexture(albedoCanvas, { srgb: true, wrap: true, repeat: [4, 1] });
}

/** 產生桌心暗金幾何徽章與「1 = WILD」刻紋貼圖（透明底）。 */
function createMedallionTexture(): CanvasTexture {
  const size = 256;
  const [canvas, ctx] = createCanvas(size, size);
  const cx = size / 2;
  const cy = size / 2;

  ctx.clearRect(0, 0, size, size);

  ctx.strokeStyle = 'rgba(251, 191, 36, 0.38)';
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.arc(cx, cy, 103, 0, Math.PI * 2);
  ctx.stroke();

  ctx.strokeStyle = 'rgba(251, 191, 36, 0.2)';
  ctx.lineWidth = 1.5;
  ctx.setLineDash([6, 5]);
  ctx.beginPath();
  ctx.arc(cx, cy, 93, 0, Math.PI * 2);
  ctx.stroke();
  ctx.setLineDash([]);

  ctx.strokeStyle = 'rgba(168, 85, 247, 0.28)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  for (let i = 0; i < 6; i += 1) {
    const a = (i * Math.PI) / 3 - Math.PI / 6;
    const x = cx + Math.cos(a) * 82;
    const y = cy + Math.sin(a) * 82;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
  ctx.stroke();

  const innerGrad = ctx.createRadialGradient(cx, cy, 4, cx, cy, 72);
  innerGrad.addColorStop(0, 'rgba(251, 191, 36, 0.12)');
  innerGrad.addColorStop(1, 'rgba(251, 191, 36, 0)');
  ctx.fillStyle = innerGrad;
  ctx.beginPath();
  ctx.arc(cx, cy, 72, 0, Math.PI * 2);
  ctx.fill();

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '700 22px "Noto Sans TC", "PingFang TC", system-ui, sans-serif';
  ctx.fillStyle = 'rgba(251, 191, 36, 0.68)';
  ctx.fillText('1 = WILD', cx, cy - 5);

  ctx.font = '600 12px "Noto Sans TC", "PingFang TC", system-ui, sans-serif';
  ctx.fillStyle = 'rgba(245, 243, 255, 0.4)';
  ctx.fillText('萬用骰規則', cx, cy + 19);

  return finalizeTexture(canvas, { srgb: true });
}

/** 產生消光荔枝紋皮革骰盅外殼 Bump 貼圖（128×128 ImageData）。 */
function createLeatherBumpTexture(): CanvasTexture {
  const size = 128;
  const rand = mulberry32(77319);
  const [bumpCanvas, bCtx] = createCanvas(size, size);
  const bImg = bCtx.createImageData(size, size);
  const bData = bImg.data;

  const cell = 8;
  const grid = size / cell;
  const offsetsX = new Float32Array(grid * grid);
  const offsetsY = new Float32Array(grid * grid);
  for (let i = 0; i < grid * grid; i += 1) {
    offsetsX[i] = (rand() - 0.5) * 3.0;
    offsetsY[i] = (rand() - 0.5) * 3.0;
  }

  for (let y = 0; y < size; y += 1) {
    const gy = Math.floor(y / cell);
    for (let x = 0; x < size; x += 1) {
      const gx = Math.floor(x / cell);
      let minDistSq = 9999;
      for (let oy = -1; oy <= 1; oy += 1) {
        const ny = (gy + oy + grid) % grid;
        for (let ox = -1; ox <= 1; ox += 1) {
          const nx = (gx + ox + grid) % grid;
          const gi = ny * grid + nx;
          const px = (gx + ox + 0.5) * cell + (offsetsX[gi] ?? 0);
          const py = (gy + oy + 0.5) * cell + (offsetsY[gi] ?? 0);
          const dx = x - px;
          const dy = y - py;
          const d2 = dx * dx + dy * dy;
          if (d2 < minDistSq) minDistSq = d2;
        }
      }
      const norm = Math.min(1, Math.sqrt(minDistSq) / (cell * 0.62));
      const bump = Math.round(230 - norm * norm * 165);
      const idx = (y * size + x) * 4;
      bData[idx] = bump;
      bData[idx + 1] = bump;
      bData[idx + 2] = bump;
      bData[idx + 3] = 255;
    }
  }
  bCtx.putImageData(bImg, 0, 0);

  return finalizeTexture(bumpCanvas, { wrap: true, repeat: [3, 2] });
}

/** 產生深酒紅／暗紫絨布骰盅內襯貼圖（128×128 ImageData）。 */
function createVelvetTextures(): { velvetMap: CanvasTexture; velvetBumpMap: CanvasTexture } {
  const size = 128;
  const rand = mulberry32(55129);
  const [albedoCanvas, aCtx] = createCanvas(size, size);
  const [bumpCanvas, bCtx] = createCanvas(size, size);

  const aImg = aCtx.createImageData(size, size);
  const bImg = bCtx.createImageData(size, size);
  const aData = aImg.data;
  const bData = bImg.data;

  for (let i = 0; i < size * size; i += 1) {
    const n = (rand() - 0.5) * 24;
    const idx = i * 4;
    aData[idx] = Math.max(0, Math.min(255, Math.round(62 + n * 0.65)));
    aData[idx + 1] = Math.max(0, Math.min(255, Math.round(18 + n * 0.25)));
    aData[idx + 2] = Math.max(0, Math.min(255, Math.round(42 + n * 0.45)));
    aData[idx + 3] = 255;

    const bv = Math.max(96, Math.min(160, Math.round(122 + n * 1.4)));
    bData[idx] = bv;
    bData[idx + 1] = bv;
    bData[idx + 2] = bv;
    bData[idx + 3] = 255;
  }
  aCtx.putImageData(aImg, 0, 0);
  bCtx.putImageData(bImg, 0, 0);

  return {
    velvetMap: finalizeTexture(albedoCanvas, { srgb: true, wrap: true, repeat: [2, 2] }),
    velvetBumpMap: finalizeTexture(bumpCanvas, { wrap: true, repeat: [2, 2] }),
  };
}

/** 繪製單一骰面貼圖組（256×256，高對比微凹點＋1 點金紅萬用工藝）。 */
function createDieFaceTextureSet(face: DieFace): DieFaceTextureSet {
  const size = 256;
  const s = size / 128;
  const [albedoCanvas, aCtx] = createCanvas(size, size);
  const [bumpCanvas, bCtx] = createCanvas(size, size);
  const [emissiveCanvas, eCtx] = createCanvas(size, size);

  const bgGrad = aCtx.createRadialGradient(size / 2, size / 2, size * 0.14, size / 2, size / 2, size * 0.68);
  bgGrad.addColorStop(0, '#fbfaff');
  bgGrad.addColorStop(0.75, '#f1ecff');
  bgGrad.addColorStop(1, '#d8cdf7');
  aCtx.fillStyle = bgGrad;
  aCtx.fillRect(0, 0, size, size);

  aCtx.strokeStyle = 'rgba(139, 123, 216, 0.28)';
  aCtx.lineWidth = 3 * s;
  aCtx.strokeRect(5 * s, 5 * s, size - 10 * s, size - 10 * s);

  bCtx.fillStyle = '#e5e5e5';
  bCtx.fillRect(0, 0, size, size);

  eCtx.fillStyle = '#000000';
  eCtx.fillRect(0, 0, size, size);

  const pips = PIP_LAYOUT[face];
  for (const [nx, ny] of pips) {
    const cx = nx * size;
    const cy = ny * size;

    if (face === 1) {
      const outerR = 24 * s;
      const innerR = 13 * s;

      aCtx.fillStyle = 'rgba(65, 32, 10, 0.24)';
      aCtx.beginPath();
      aCtx.arc(cx, cy - 1 * s, outerR + 2 * s, 0, Math.PI * 2);
      aCtx.fill();

      const ringGrad = aCtx.createRadialGradient(cx, cy - 2 * s, innerR - 2 * s, cx, cy, outerR);
      ringGrad.addColorStop(0, '#fde68a');
      ringGrad.addColorStop(0.55, '#fbbf24');
      ringGrad.addColorStop(1, '#b45309');
      aCtx.fillStyle = ringGrad;
      aCtx.beginPath();
      aCtx.arc(cx, cy, outerR, 0, Math.PI * 2);
      aCtx.fill();

      const coreGrad = aCtx.createRadialGradient(cx - 2.5 * s, cy - 3.5 * s, 1.5 * s, cx, cy, innerR);
      coreGrad.addColorStop(0, '#fda4af');
      coreGrad.addColorStop(0.55, '#fb7185');
      coreGrad.addColorStop(1, '#9f1239');
      aCtx.fillStyle = coreGrad;
      aCtx.beginPath();
      aCtx.arc(cx, cy, innerR, 0, Math.PI * 2);
      aCtx.fill();

      const bGrad = bCtx.createRadialGradient(cx, cy, 2 * s, cx, cy, outerR + 1 * s);
      bGrad.addColorStop(0, '#222222');
      bGrad.addColorStop(0.6, '#505050');
      bGrad.addColorStop(1, '#e5e5e5');
      bCtx.fillStyle = bGrad;
      bCtx.beginPath();
      bCtx.arc(cx, cy, outerR + 1 * s, 0, Math.PI * 2);
      bCtx.fill();

      const eGrad = eCtx.createRadialGradient(cx, cy, 2 * s, cx, cy, outerR + 3 * s);
      eGrad.addColorStop(0, '#fb7185');
      eGrad.addColorStop(0.65, '#fbbf24');
      eGrad.addColorStop(1, '#111111');
      eCtx.fillStyle = eGrad;
      eCtx.beginPath();
      eCtx.arc(cx, cy, outerR + 3 * s, 0, Math.PI * 2);
      eCtx.fill();
    } else {
      const r = (face === 6 ? 11.2 : 12.2) * s;
      aCtx.fillStyle = 'rgba(25, 14, 54, 0.28)';
      aCtx.beginPath();
      aCtx.arc(cx, cy - 1 * s, r + 1.5 * s, 0, Math.PI * 2);
      aCtx.fill();

      const pipGrad = aCtx.createRadialGradient(cx + 1.5 * s, cy + 2 * s, 1 * s, cx, cy, r);
      pipGrad.addColorStop(0, '#2d1b59');
      pipGrad.addColorStop(0.7, '#190e36');
      pipGrad.addColorStop(1, '#0b0618');
      aCtx.fillStyle = pipGrad;
      aCtx.beginPath();
      aCtx.arc(cx, cy, r, 0, Math.PI * 2);
      aCtx.fill();

      const bGrad = bCtx.createRadialGradient(cx, cy, 1 * s, cx, cy, r + 1 * s);
      bGrad.addColorStop(0, '#1e1e1e');
      bGrad.addColorStop(0.75, '#464646');
      bGrad.addColorStop(1, '#e5e5e5');
      bCtx.fillStyle = bGrad;
      bCtx.beginPath();
      bCtx.arc(cx, cy, r + 1 * s, 0, Math.PI * 2);
      bCtx.fill();

      eCtx.fillStyle = '#404040';
      eCtx.beginPath();
      eCtx.arc(cx, cy, r, 0, Math.PI * 2);
      eCtx.fill();
    }
  }

  return {
    map: finalizeTexture(albedoCanvas, { srgb: true }),
    bumpMap: finalizeTexture(bumpCanvas),
    emissiveMap: finalizeTexture(emissiveCanvas, { srgb: true }),
  };
}

/** 產生柔和貼地假接觸陰影圓片貼圖。 */
function createShadowTexture(): CanvasTexture {
  const size = 128;
  const [canvas, ctx] = createCanvas(size, size);
  const grad = ctx.createRadialGradient(size / 2, size / 2, 4, size / 2, size / 2, size / 2);
  grad.addColorStop(0, 'rgba(2, 1, 8, 0.72)');
  grad.addColorStop(0.55, 'rgba(2, 1, 8, 0.34)');
  grad.addColorStop(1, 'rgba(2, 1, 8, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  return finalizeTexture(canvas, { srgb: true });
}

/** 產生浮塵光點軟圓貼圖。 */
function createDustTexture(): CanvasTexture {
  const size = 64;
  const [canvas, ctx] = createCanvas(size, size);
  const grad = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  grad.addColorStop(0, 'rgba(255, 250, 235, 1)');
  grad.addColorStop(0.35, 'rgba(220, 210, 255, 0.55)');
  grad.addColorStop(1, 'rgba(168, 85, 247, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  return finalizeTexture(canvas, { srgb: true });
}

/** 產生「萬用」琥珀金微標 Sprite 貼圖。 */
function createWildBadgeTexture(): CanvasTexture {
  const [canvas, ctx] = createCanvas(160, 64);
  ctx.clearRect(0, 0, 160, 64);

  const radius = 24;
  ctx.fillStyle = 'rgba(20, 14, 34, 0.9)';
  ctx.strokeStyle = '#fbbf24';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.roundRect(10, 8, 140, 48, radius);
  ctx.fill();
  ctx.stroke();

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '800 28px "Noto Sans TC", "PingFang TC", system-ui, sans-serif';
  ctx.fillStyle = '#fde68a';
  ctx.fillText('萬用', 80, 33);

  return finalizeTexture(canvas, { srgb: true });
}

/** 建立動態喊牌全息氣泡貼圖（例如 `4 個 5 點`）。 */
export function createBidBadgeTexture(count: number, face: number): CanvasTexture {
  const [canvas, ctx] = createCanvas(256, 84);
  ctx.clearRect(0, 0, 256, 84);

  ctx.fillStyle = 'rgba(18, 14, 34, 0.88)';
  ctx.strokeStyle = '#22d3ee';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.roundRect(8, 8, 240, 68, 34);
  ctx.fill();
  ctx.stroke();

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '800 34px "Noto Sans TC", "PingFang TC", system-ui, sans-serif';
  ctx.fillStyle = '#fef08a';
  ctx.fillText(`${count} 個 ${face} 點`, 128, 44);

  return finalizeTexture(canvas, { srgb: true });
}

/** 建立座位名稱玻璃銘牌貼圖。 */
export function createSeatLabelTexture(name: string, isSelf: boolean): CanvasTexture {
  const [canvas, ctx] = createCanvas(256, 60);
  ctx.clearRect(0, 0, 256, 60);

  ctx.fillStyle = isSelf ? 'rgba(34, 211, 238, 0.2)' : 'rgba(18, 16, 28, 0.78)';
  ctx.strokeStyle = isSelf ? 'rgba(34, 211, 238, 0.78)' : 'rgba(255, 255, 255, 0.22)';
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.roundRect(8, 8, 240, 44, 22);
  ctx.fill();
  ctx.stroke();

  const label = name.length > 7 ? `${name.slice(0, 6)}…` : name;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '700 24px "Noto Sans TC", "PingFang TC", system-ui, sans-serif';
  ctx.fillStyle = '#f5f3ff';
  ctx.fillText(isSelf ? `${label}（你）` : label, 128, 31);

  return finalizeTexture(canvas, { srgb: true });
}

/** 一次建立整桌所需的全部程序化貼圖與零編譯環境反射 CubeTexture。 */
export function createProceduralTextureBundle(): ProceduralTextureBundle {
  const envCubeMap = createBarEnvironmentCubeTexture();
  const { feltMap, feltBumpMap } = createFeltTextures();
  const woodMap = createWoodTexture();
  const medallionMap = createMedallionTexture();
  const leatherBumpMap = createLeatherBumpTexture();
  const { velvetMap, velvetBumpMap } = createVelvetTextures();
  const shadowMap = createShadowTexture();
  const dustMap = createDustTexture();
  const wildBadgeMap = createWildBadgeTexture();

  const diceFaces: Record<DieFace, DieFaceTextureSet> = {
    1: createDieFaceTextureSet(1),
    2: createDieFaceTextureSet(2),
    3: createDieFaceTextureSet(3),
    4: createDieFaceTextureSet(4),
    5: createDieFaceTextureSet(5),
    6: createDieFaceTextureSet(6),
  };

  return {
    envCubeMap,
    feltMap,
    feltBumpMap,
    woodMap,
    medallionMap,
    leatherBumpMap,
    velvetMap,
    velvetBumpMap,
    shadowMap,
    dustMap,
    wildBadgeMap,
    diceFaces,
    dispose() {
      envCubeMap.dispose();
      feltMap.dispose();
      feltBumpMap.dispose();
      woodMap.dispose();
      medallionMap.dispose();
      leatherBumpMap.dispose();
      velvetMap.dispose();
      velvetBumpMap.dispose();
      shadowMap.dispose();
      dustMap.dispose();
      wildBadgeMap.dispose();
      for (const face of [1, 2, 3, 4, 5, 6] as const) {
        diceFaces[face].map.dispose();
        diceFaces[face].bumpMap.dispose();
        diceFaces[face].emissiveMap.dispose();
      }
    },
  };
}
