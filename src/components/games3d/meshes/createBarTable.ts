/**
 * 暗夜霓虹酒吧牌桌、三點布光、360° 倒數光導環與氛圍特效建構器。
 *
 * 世界尺度對齊 `src/lib/games/scene3d/seatLayout.ts`：
 * - 座位橢圓半軸：`DEFAULT_SEAT_RADIUS_X = 2.4`, `DEFAULT_SEAT_RADIUS_Z = 1.9`
 * - 外緣胡桃木 / 黑曜石烤漆邊框：`Rx ≈ 3.60`, `Rz ≈ 3.05`
 * - 桌心徽章與「1 = WILD」刻紋略抬高至 `y = 0.004` 且 `depthWrite: false` 避免 Z-fighting
 */
import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  CircleGeometry,
  Color,
  CylinderGeometry,
  DoubleSide,
  Group,
  HemisphereLight,
  LatheGeometry,
  Mesh,
  MeshBasicMaterial,
  MeshPhongMaterial,
  PlaneGeometry,
  PointLight,
  Points,
  PointsMaterial,
  RingGeometry,
  Shape,
  ShapeGeometry,
  SphereGeometry,
  SpotLight,
  TorusGeometry,
  Vector2,
  type Material,
} from 'three';
import type { ProceduralTextureBundle } from '../textures/proceduralTextures';

/** 酒吧桌更新參數。 */
export interface BarTableUpdateInput {
  readonly dtSec: number;
  readonly elapsedSec: number;
  /** 剩餘時間比例（0～1；非喊牌期可傳 0 或 1）。 */
  readonly countdownRatio: number;
  /** 剩餘秒數（供 ≤5s / ≤3s 變色與聚光收束）。 */
  readonly secondsLeft: number;
  /** 是否處於喊牌計時中。 */
  readonly isBidding: boolean;
  /** 是否處於開盅壓暗階段。 */
  readonly isRevealing: boolean;
  /** 是否為結算勝利階段。 */
  readonly isGameOver: boolean;
  /** 聚光燈追蹤目標 XZ（當前席位或勝者席位；null 則回桌心）。 */
  readonly spotlightTarget: { readonly x: number; readonly z: number } | null;
  /** 開盅掃描進度（0～1；非掃描期傳 null）。 */
  readonly scanProgress: number | null;
  readonly reducedMotion: boolean;
}

/** 酒吧桌模組公開控制介面。 */
export interface BarTableRig {
  readonly group: Group;
  /** 觸發一次桌面衝擊波（扣桌青紫光環或喊牌波紋）。 */
  triggerShockwave(x: number, z: number, colorHex: number, maxRadius?: number): void;
  /** 觸發一顆從喊牌席位飛向桌心的霓虹光球。 */
  triggerBidOrb(fromX: number, fromZ: number, colorHex: number): void;
  update(input: BarTableUpdateInput): void;
  dispose(): void;
}

const FELT_RX = 3.22;
const FELT_RZ = 2.68;
const RIM_RX = 3.6;
const RIM_RZ = 3.05;
const RING_RADIUS = 1.02;
const COUNTDOWN_SEGMENTS = 48;
const DUST_COUNT = 54;
const VICTORY_PARTICLE_COUNT = 48;

const COLOR_NORMAL_CYAN = new Color('#22d3ee');
const COLOR_NORMAL_PURPLE = new Color('#a855f7');
const COLOR_WARN_ROSE = new Color('#fb7185');
const COLOR_GOLD = new Color('#fbbf24');

/** 建立橢圓圓角八角造型（提供 ShapeGeometry 與木框伸展使用）。 */
function createRoundedTableShape(rx: number, rz: number, segments = 64): Shape {
  const shape = new Shape();
  for (let i = 0; i <= segments; i += 1) {
    const theta = (i / segments) * Math.PI * 2;
    const c = Math.cos(theta);
    const s = Math.sin(theta);
    const x = Math.sign(c) * Math.pow(Math.abs(c), 0.9) * rx;
    const y = Math.sign(s) * Math.pow(Math.abs(s), 0.9) * rz;
    if (i === 0) shape.moveTo(x, y);
    else shape.lineTo(x, y);
  }
  shape.closePath();
  return shape;
}

/** 建立桌角低調半透明調酒杯剪影（馬丁尼／蝶形香檳杯與威士忌古典杯）。 */
function createCocktailGlassMesh(
  kind: 'coupe' | 'rocks',
  tintHex: string,
): Group {
  const group = new Group();
  const points =
    kind === 'coupe'
      ? [
          new Vector2(0.0, 0.0),
          new Vector2(0.14, 0.0),
          new Vector2(0.14, 0.015),
          new Vector2(0.022, 0.045),
          new Vector2(0.018, 0.24),
          new Vector2(0.042, 0.27),
          new Vector2(0.18, 0.36),
          new Vector2(0.205, 0.44),
          new Vector2(0.192, 0.442),
          new Vector2(0.165, 0.365),
          new Vector2(0.03, 0.295),
          new Vector2(0.0, 0.295),
        ]
      : [
          new Vector2(0.0, 0.0),
          new Vector2(0.145, 0.0),
          new Vector2(0.158, 0.24),
          new Vector2(0.146, 0.24),
          new Vector2(0.132, 0.045),
          new Vector2(0.0, 0.045),
        ];

  const glassGeo = new LatheGeometry(points, 18);
  const glassMat = new MeshBasicMaterial({
    color: new Color(tintHex),
    transparent: true,
    opacity: 0.28,
    depthWrite: false,
  });
  const glassMesh = new Mesh(glassGeo, glassMat);
  group.add(glassMesh);

  const liquidGeo =
    kind === 'coupe'
      ? new CylinderGeometry(0.175, 0.05, 0.09, 16)
      : new CylinderGeometry(0.13, 0.125, 0.11, 16);
  const liquidMat = new MeshBasicMaterial({
    color: new Color(kind === 'coupe' ? '#fb7185' : '#fbbf24'),
    transparent: true,
    opacity: 0.34,
    depthWrite: false,
  });
  const liquid = new Mesh(liquidGeo, liquidMat);
  liquid.position.y = kind === 'coupe' ? 0.365 : 0.105;
  group.add(liquid);

  return group;
}

/** 建立酒吧桌、燈光、倒數光導環、環境粒子與瞬態特效。 */
export function createBarTable(textures: ProceduralTextureBundle): BarTableRig {
  const group = new Group();
  const geometries: BufferGeometry[] = [];
  const materials: Material[] = [];

  const trackGeo = <T extends BufferGeometry>(geo: T): T => {
    geometries.push(geo);
    return geo;
  };
  const trackMat = <T extends Material>(mat: T): T => {
    materials.push(mat);
    return mat;
  };

  // --- 1. 深胡桃木 / 黑曜石烤漆外框 ---
  const rimShape = createRoundedTableShape(RIM_RX, RIM_RZ, 72);
  const rimHole = createRoundedTableShape(FELT_RX - 0.04, FELT_RZ - 0.04, 72);
  rimShape.holes.push(rimHole);

  const rimGeo = trackGeo(new ShapeGeometry(rimShape, 12));
  rimGeo.rotateX(-Math.PI / 2);
  const rimMat = trackMat(
    new MeshPhongMaterial({
      map: textures.woodMap,
      color: new Color('#36243f'),
      specular: new Color('#b99ce8'),
      shininess: 85,
      envMap: textures.envCubeMap,
      reflectivity: 0.42,
    }),
  );
  const rimTop = new Mesh(rimGeo, rimMat);
  rimTop.position.y = 0.04;
  group.add(rimTop);

  // 木框側壁（提供視覺厚度與高光折線）
  const apronGeo = trackGeo(new CylinderGeometry(1, 0.96, 0.42, 48, 1, true));
  apronGeo.scale(RIM_RX, 1, RIM_RZ);
  const apronMat = trackMat(
    new MeshPhongMaterial({
      map: textures.woodMap,
      color: new Color('#19111f'),
      specular: new Color('#584472'),
      shininess: 32,
    }),
  );
  const apron = new Mesh(apronGeo, apronMat);
  apron.position.y = -0.17;
  group.add(apron);

  // 木緣與絨布交界細香檳金嵌條
  const trimGeo = trackGeo(new TorusGeometry(1, 0.0085, 8, 72));
  trimGeo.rotateX(Math.PI / 2);
  trimGeo.scale(FELT_RX, 1, FELT_RZ);
  const trimMat = trackMat(
    new MeshPhongMaterial({
      color: new Color('#d4a74a'),
      emissive: new Color('#854d0e'),
      emissiveIntensity: 0.35,
      specular: new Color('#fde68a'),
      shininess: 95,
      envMap: textures.envCubeMap,
      reflectivity: 0.65,
    }),
  );
  const trim = new Mesh(trimGeo, trimMat);
  trim.position.y = 0.036;
  group.add(trim);

  // --- 2. 深紫黑絨布桌面 ---
  const feltShape = createRoundedTableShape(FELT_RX + 0.02, FELT_RZ + 0.02, 72);
  const feltGeo = trackGeo(new ShapeGeometry(feltShape, 12));
  feltGeo.rotateX(-Math.PI / 2);
  const posAttr = feltGeo.attributes.position as BufferAttribute;
  const uvs = new Float32Array(posAttr.count * 2);
  for (let i = 0; i < posAttr.count; i += 1) {
    const px = posAttr.getX(i);
    const pz = posAttr.getZ(i);
    uvs[i * 2] = px / (FELT_RX * 2) + 0.5;
    uvs[i * 2 + 1] = pz / (FELT_RZ * 2) + 0.5;
  }
  feltGeo.setAttribute('uv', new BufferAttribute(uvs, 2));

  const feltMat = trackMat(
    new MeshPhongMaterial({
      map: textures.feltMap,
      bumpMap: textures.feltBumpMap,
      bumpScale: 0.014,
      specular: new Color('#2a1f45'),
      shininess: 8,
    }),
  );
  const feltMesh = new Mesh(feltGeo, feltMat);
  feltMesh.position.y = 0;
  group.add(feltMesh);

  // --- 3. 桌心暗金幾何徽章與「1 = WILD」刻紋 ---
  const medallionGeo = trackGeo(new PlaneGeometry(1.78, 1.78));
  medallionGeo.rotateX(-Math.PI / 2);
  const medallionMat = trackMat(
    new MeshBasicMaterial({
      map: textures.medallionMap,
      transparent: true,
      depthWrite: false,
      opacity: 0.95,
    }),
  );
  const medallion = new Mesh(medallionGeo, medallionMat);
  medallion.position.y = 0.004;
  group.add(medallion);

  // --- 4. 360° 霓虹光導環兼回合倒數條 ---
  // 底軌暗環
  const trackRingGeo = trackGeo(new RingGeometry(RING_RADIUS - 0.026, RING_RADIUS + 0.026, 72));
  trackRingGeo.rotateX(-Math.PI / 2);
  const trackRingMat = trackMat(
    new MeshBasicMaterial({
      color: new Color('#312554'),
      transparent: true,
      opacity: 0.55,
      depthWrite: false,
    }),
  );
  const trackRing = new Mesh(trackRingGeo, trackRingMat);
  trackRing.position.y = 0.006;
  group.add(trackRing);

  // 外圈桃紅警示暈光（≤3 秒漸強，不閃爍）
  const alertHaloGeo = trackGeo(new RingGeometry(RING_RADIUS + 0.04, RING_RADIUS + 0.28, 72));
  alertHaloGeo.rotateX(-Math.PI / 2);
  const alertHaloMat = trackMat(
    new MeshBasicMaterial({
      color: COLOR_WARN_ROSE.clone(),
      transparent: true,
      opacity: 0,
      blending: AdditiveBlending,
      depthWrite: false,
    }),
  );
  const alertHalo = new Mesh(alertHaloGeo, alertHaloMat);
  alertHalo.position.y = 0.005;
  group.add(alertHalo);

  // 60 段獨立小弧片組成可順滑退減的 360° 倒數進度光環
  const segArc = (Math.PI * 2) / COUNTDOWN_SEGMENTS;
  const segGeo = trackGeo(
    new RingGeometry(RING_RADIUS - 0.024, RING_RADIUS + 0.024, 2, 1, -segArc * 0.42, segArc * 0.84),
  );
  segGeo.rotateX(-Math.PI / 2);
  const countdownSegments: Array<{ mesh: Mesh; mat: MeshBasicMaterial }> = [];
  for (let i = 0; i < COUNTDOWN_SEGMENTS; i += 1) {
    // 從 12 點鐘 (-Z) 順時針開始分布
    const angle = Math.PI / 2 - (i / COUNTDOWN_SEGMENTS) * Math.PI * 2;
    const mat = trackMat(
      new MeshBasicMaterial({
        color: i % 2 === 0 ? COLOR_NORMAL_CYAN.clone() : COLOR_NORMAL_PURPLE.clone(),
        transparent: true,
        opacity: 0.9,
        blending: AdditiveBlending,
        depthWrite: false,
      }),
    );
    const mesh = new Mesh(segGeo, mat);
    mesh.position.y = 0.008;
    mesh.rotation.y = angle;
    group.add(mesh);
    countdownSegments.push({ mesh, mat });
  }

  // --- 5. 三點酒吧布光 ---
  const hemiLight = new HemisphereLight('#8b7bd8', '#150d26', 0.68);
  group.add(hemiLight);

  const keySpot = new SpotLight('#fff4e0', 38, 18, Math.PI / 3.4, 0.58, 1.35);
  keySpot.position.set(0, 6.4, 1.2);
  keySpot.target.position.set(0, 0, 0);
  group.add(keySpot);
  group.add(keySpot.target);

  const rimPurple = new PointLight('#a855f7', 16, 12, 1.5);
  rimPurple.position.set(-4.2, 2.3, -1.0);
  group.add(rimPurple);

  const rimCyan = new PointLight('#22d3ee', 16, 12, 1.5);
  rimCyan.position.set(4.2, 2.3, -1.0);
  group.add(rimCyan);

  // --- 6. 桌角遠景調酒杯剪影（置於視線最外緣，絕不遮擋席位） ---
  const coupeGlass = createCocktailGlassMesh('coupe', '#e0f2fe');
  coupeGlass.position.set(-2.95, 0.04, -1.98);
  coupeGlass.rotation.y = 0.4;
  group.add(coupeGlass);

  const rocksGlass = createCocktailGlassMesh('rocks', '#fef3c7');
  rocksGlass.position.set(2.98, 0.04, -1.92);
  rocksGlass.rotation.y = -0.3;
  group.add(rocksGlass);

  coupeGlass.traverse((obj) => {
    if (obj instanceof Mesh) {
      trackGeo(obj.geometry);
      if (!Array.isArray(obj.material)) trackMat(obj.material);
    }
  });
  rocksGlass.traverse((obj) => {
    if (obj instanceof Mesh) {
      trackGeo(obj.geometry);
      if (!Array.isArray(obj.material)) trackMat(obj.material);
    }
  });

  // --- 7. 緩升空間浮塵粒子 ---
  const dustGeo = trackGeo(new BufferGeometry());
  const dustPositions = new Float32Array(DUST_COUNT * 3);
  const dustSpeeds = new Float32Array(DUST_COUNT);
  for (let i = 0; i < DUST_COUNT; i += 1) {
    dustPositions[i * 3] = (Math.random() - 0.5) * 5.8;
    dustPositions[i * 3 + 1] = 0.25 + Math.random() * 2.9;
    dustPositions[i * 3 + 2] = (Math.random() - 0.5) * 4.4;
    dustSpeeds[i] = 0.08 + Math.random() * 0.14;
  }
  dustGeo.setAttribute('position', new BufferAttribute(dustPositions, 3));
  const dustMat = trackMat(
    new PointsMaterial({
      map: textures.dustMap,
      size: 0.09,
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
      blending: AdditiveBlending,
      color: new Color('#e9d5ff'),
    }),
  );
  const dustPoints = new Points(dustGeo, dustMat);
  group.add(dustPoints);

  // --- 8. 瞬態特效：衝擊波環、喊牌光球、開盅掃描光束、勝者香檳金光柱 ---
  const shockGeo = trackGeo(new RingGeometry(0.18, 0.26, 48));
  shockGeo.rotateX(-Math.PI / 2);
  const shockMat = trackMat(
    new MeshBasicMaterial({
      color: COLOR_NORMAL_CYAN.clone(),
      transparent: true,
      opacity: 0,
      blending: AdditiveBlending,
      depthWrite: false,
    }),
  );
  const shockMesh = new Mesh(shockGeo, shockMat);
  shockMesh.position.y = 0.014;
  shockMesh.visible = false;
  group.add(shockMesh);

  let shockAge = 99;
  const shockDuration = 0.65;
  let shockMaxScale = 9.0;

  const orbGeo = trackGeo(new SphereGeometry(0.085, 16, 12));
  const orbMat = trackMat(
    new MeshBasicMaterial({
      color: COLOR_NORMAL_CYAN.clone(),
      transparent: true,
      opacity: 0,
      blending: AdditiveBlending,
      depthWrite: false,
    }),
  );
  const orbMesh = new Mesh(orbGeo, orbMat);
  orbMesh.visible = false;
  group.add(orbMesh);

  let orbAge = 99;
  const orbDuration = 0.48;
  let orbFromX = 0;
  let orbFromZ = 0;

  // 開盅掃描光束（橫越整個桌面）
  const scanGeo = trackGeo(new PlaneGeometry(7.2, 0.36));
  scanGeo.rotateX(-Math.PI / 2);
  const scanMat = trackMat(
    new MeshBasicMaterial({
      color: new Color('#22d3ee'),
      transparent: true,
      opacity: 0,
      blending: AdditiveBlending,
      depthWrite: false,
    }),
  );
  const scanMesh = new Mesh(scanGeo, scanMat);
  scanMesh.position.y = 0.024;
  scanMesh.visible = false;
  group.add(scanMesh);

  // 勝者香檳金聚光柱
  const winColGeo = trackGeo(new CylinderGeometry(0.32, 0.85, 3.8, 24, 1, true));
  const winColMat = trackMat(
    new MeshBasicMaterial({
      color: COLOR_GOLD.clone(),
      transparent: true,
      opacity: 0,
      blending: AdditiveBlending,
      depthWrite: false,
      side: DoubleSide,
    }),
  );
  const winColMesh = new Mesh(winColGeo, winColMat);
  winColMesh.position.y = 1.9;
  winColMesh.visible = false;
  group.add(winColMesh);

  // 勝者上升金粒
  const winPartGeo = trackGeo(new BufferGeometry());
  const winPartPositions = new Float32Array(VICTORY_PARTICLE_COUNT * 3);
  const winPartSpeeds = new Float32Array(VICTORY_PARTICLE_COUNT);
  for (let i = 0; i < VICTORY_PARTICLE_COUNT; i += 1) {
    const r = Math.random() * 0.7;
    const a = Math.random() * Math.PI * 2;
    winPartPositions[i * 3] = Math.cos(a) * r;
    winPartPositions[i * 3 + 1] = Math.random() * 2.2;
    winPartPositions[i * 3 + 2] = Math.sin(a) * r;
    winPartSpeeds[i] = 0.45 + Math.random() * 0.65;
  }
  winPartGeo.setAttribute('position', new BufferAttribute(winPartPositions, 3));
  const winPartMat = trackMat(
    new PointsMaterial({
      map: textures.dustMap,
      size: 0.12,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      blending: AdditiveBlending,
      color: COLOR_GOLD.clone(),
    }),
  );
  const winPoints = new Points(winPartGeo, winPartMat);
  winPoints.visible = false;
  group.add(winPoints);

  const floorShadowGeo = trackGeo(new CircleGeometry(4.4, 48));
  floorShadowGeo.rotateX(-Math.PI / 2);
  const floorShadowMat = trackMat(
    new MeshBasicMaterial({
      map: textures.shadowMap,
      transparent: true,
      opacity: 0.55,
      depthWrite: false,
    }),
  );
  const floorShadow = new Mesh(floorShadowGeo, floorShadowMat);
  floorShadow.position.y = -0.38;
  group.add(floorShadow);

  const tempColor = new Color();

  return {
    group,

    triggerShockwave(x: number, z: number, colorHex: number, maxRadius = 2.4) {
      shockAge = 0;
      shockMaxScale = Math.max(2.0, maxRadius / 0.24);
      shockMesh.position.set(x, 0.015, z);
      shockMat.color.setHex(colorHex);
      shockMesh.visible = true;
    },

    triggerBidOrb(fromX: number, fromZ: number, colorHex: number) {
      orbAge = 0;
      orbFromX = fromX;
      orbFromZ = fromZ;
      orbMat.color.setHex(colorHex);
      orbMesh.position.set(fromX, 0.55, fromZ);
      orbMesh.visible = true;
    },

    update(input: BarTableUpdateInput) {
      const { dtSec, elapsedSec, countdownRatio, secondsLeft, isBidding, isRevealing, isGameOver, reducedMotion } =
        input;

      // --- 燈光氛圍調整 ---
      const warn = isBidding && secondsLeft <= 5;
      const alert = isBidding && secondsLeft <= 3;

      const targetHemi = isRevealing ? 0.44 : isGameOver ? 0.58 : 0.68;
      const targetSpot = isGameOver ? 48 : isRevealing ? 28 : alert ? 42 : 38;
      const targetAngle = isGameOver ? Math.PI / 4.2 : alert ? Math.PI / 4.6 : Math.PI / 3.4;

      const damp = reducedMotion ? 1 : Math.min(1, dtSec * 6);
      hemiLight.intensity += (targetHemi - hemiLight.intensity) * damp;
      keySpot.intensity += (targetSpot - keySpot.intensity) * damp;
      keySpot.angle += (targetAngle - keySpot.angle) * damp;

      const tx = input.spotlightTarget?.x ?? 0;
      const tz = input.spotlightTarget?.z ?? 0;
      keySpot.target.position.x += (tx * 0.72 - keySpot.target.position.x) * damp;
      keySpot.target.position.z += (tz * 0.72 - keySpot.target.position.z) * damp;

      keySpot.color.lerp(isGameOver ? COLOR_GOLD : alert ? new Color('#ffd6dc') : new Color('#fff4e0'), damp);

      // --- 360° 霓虹倒數光導環 ---
      const ratio = isBidding ? Math.max(0, Math.min(1, countdownRatio)) : isGameOver ? 1 : 0.35;
      const activeSegments = Math.round(ratio * COUNTDOWN_SEGMENTS);
      const breath = reducedMotion
        ? 1
        : alert
          ? 0.8 + 0.2 * Math.sin(elapsedSec * 5.2)
          : warn
            ? 0.86 + 0.14 * Math.sin(elapsedSec * 3.4)
            : 0.88 + 0.12 * Math.sin(elapsedSec * 1.4);

      for (let i = 0; i < COUNTDOWN_SEGMENTS; i += 1) {
        const seg = countdownSegments[i]!;
        const lit = i < activeSegments;
        if (!lit) {
          seg.mat.opacity = 0.08;
          seg.mat.color.set('#1f1936');
          continue;
        }
        if (isGameOver) {
          seg.mat.color.copy(COLOR_GOLD);
          seg.mat.opacity = 0.92 * breath;
        } else if (warn) {
          seg.mat.color.copy(COLOR_WARN_ROSE);
          seg.mat.opacity = (alert ? 1.0 : 0.88) * breath;
        } else {
          const mix = i / COUNTDOWN_SEGMENTS;
          tempColor.copy(COLOR_NORMAL_CYAN).lerp(COLOR_NORMAL_PURPLE, mix);
          seg.mat.color.copy(tempColor);
          seg.mat.opacity = (isBidding ? 0.92 : 0.38) * breath;
        }
      }

      alertHaloMat.opacity = alert ? (0.34 + (reducedMotion ? 0 : 0.14 * Math.sin(elapsedSec * 4.5))) : 0;

      // --- 緩升空間浮塵粒子 ---
      if (!reducedMotion) {
        const dPos = dustGeo.attributes.position as BufferAttribute;
        for (let i = 0; i < DUST_COUNT; i += 1) {
          let y = dPos.getY(i) + (dustSpeeds[i] ?? 0.1) * dtSec;
          if (y > 3.2) y = 0.25;
          dPos.setY(i, y);
        }
        dPos.needsUpdate = true;
      }

      // --- 衝擊波 ---
      if (shockAge < shockDuration) {
        shockAge += reducedMotion ? shockDuration : dtSec;
        const p = Math.min(1, shockAge / shockDuration);
        const eased = 1 - (1 - p) * (1 - p);
        const scale = 0.4 + eased * shockMaxScale;
        shockMesh.scale.set(scale, 1, scale);
        shockMat.opacity = (1 - p) * 0.72;
        if (p >= 1) shockMesh.visible = false;
      } else {
        shockMesh.visible = false;
      }

      // --- 喊牌飛行光球 ---
      if (orbAge < orbDuration) {
        orbAge += reducedMotion ? orbDuration : dtSec;
        const p = Math.min(1, orbAge / orbDuration);
        const eased = 1 - (1 - p) * (1 - p);
        orbMesh.position.set(
          orbFromX * (1 - eased),
          0.55 * (1 - eased) + Math.sin(p * Math.PI) * 0.85,
          orbFromZ * (1 - eased),
        );
        orbMat.opacity = (1 - p * 0.65) * 0.95;
        const s = 1 - p * 0.3;
        orbMesh.scale.set(s, s, s);
        if (p >= 1) orbMesh.visible = false;
      } else {
        orbMesh.visible = false;
      }

      // --- 開盅掃描光束 ---
      if (input.scanProgress !== null && input.scanProgress >= 0 && input.scanProgress <= 1) {
        scanMesh.visible = true;
        const z = -2.4 + input.scanProgress * 4.8;
        scanMesh.position.z = z;
        scanMat.opacity = reducedMotion ? 0 : Math.sin(input.scanProgress * Math.PI) * 0.58;
      } else {
        scanMesh.visible = false;
        scanMat.opacity = 0;
      }

      // --- 勝者香檳金聚光柱與金粒 ---
      if (isGameOver && input.spotlightTarget) {
        winColMesh.visible = true;
        winColMesh.position.x = input.spotlightTarget.x;
        winColMesh.position.z = input.spotlightTarget.z;
        winColMat.opacity = reducedMotion ? 0.16 : 0.14 + 0.04 * Math.sin(elapsedSec * 2.2);

        winPoints.visible = true;
        winPoints.position.set(input.spotlightTarget.x, 0.08, input.spotlightTarget.z);
        winPartMat.opacity = 0.82;
        if (!reducedMotion) {
          const wPos = winPartGeo.attributes.position as BufferAttribute;
          for (let i = 0; i < VICTORY_PARTICLE_COUNT; i += 1) {
            let y = wPos.getY(i) + (winPartSpeeds[i] ?? 0.6) * dtSec;
            if (y > 2.6) y = 0.05;
            wPos.setY(i, y);
          }
          wPos.needsUpdate = true;
        }
      } else {
        winColMesh.visible = false;
        winPoints.visible = false;
      }
    },

    dispose() {
      for (const geo of geometries) geo.dispose();
      for (const mat of materials) mat.dispose();
    },
  };
}
