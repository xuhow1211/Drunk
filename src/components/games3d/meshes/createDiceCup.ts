/**
 * 4 層結構程序化骰盅與玩家席位裝置（LatheGeometry + 六角霓虹杯墊 + 籌碼 + 銘牌）。
 *
 * 構造對齊 `DEFAULT_CUP_INNER_RADIUS = 0.38`：
 * 1. 消光深黑紫荔枝紋皮革外殼（Bump / Roughness 貼圖）
 * 2. 中段拉絲金屬箍環＋依席位色票發光的霓虹燈條
 * 3. 厚壁深酒紅／暗紫絨布內襯（偷看掀開時可見柔軟內壁不穿幫）
 * 4. 防滑黑膠底座盤＋貼地假接觸陰影圓片
 *
 * 並於席位上整合：
 * - 六角形霓虹杯墊（對應 `getSeatColor(seat)`）
 * - 輪到行動的旋轉霓虹青光環（`currentSeat`）
 * - `await_ack` 已確認霓虹綠環（`#34d399`）
 * - 對手杯墊前緣 1～5 顆迷你金色骰形籌碼（`diceLeft`）
 * - 偷看時的內部柔光補光（僅自己席位開啟）
 * - 座位名稱銘牌與目前喊牌全息氣泡 Sprite
 */
import {
  AdditiveBlending,
  BoxGeometry,
  type BufferGeometry,
  CircleGeometry,
  Color,
  CylinderGeometry,
  Group,
  LatheGeometry,
  type Material,
  Mesh,
  MeshBasicMaterial,
  MeshPhongMaterial,
  RingGeometry,
  Sprite,
  SpriteMaterial,
  TorusGeometry,
  Vector2,
  type CanvasTexture,
} from 'three';
import { DEFAULT_CUP_INNER_RADIUS } from '../../../lib/games/scene3d/dicePose';
import { getSeatColor } from '../../../lib/games/seatColors';
import {
  createBidBadgeTexture,
  createSeatLabelTexture,
  type ProceduralTextureBundle,
} from '../textures/proceduralTextures';

/** 單一席位骰盅姿態與語意狀態輸入。 */
export interface CupUpdateState {
  readonly seat: number;
  readonly displayName: string;
  readonly isSelf: boolean;
  readonly diceLeft: number;
  readonly eliminated: boolean;
  readonly isCurrentTurn: boolean;
  readonly isAcked: boolean;
  readonly isAwaitingAck: boolean;
  /** 自己偷看程度（0 蓋緊 ～ 1 掀開）。 */
  readonly peekAmount: number;
  /** 開盅掀開程度（0 蓋著 ～ 1 飛升半透明退場）。 */
  readonly revealLiftAmount: number;
  /** 搖骰強度（0 靜止 ～ 1 劇烈晃動）。 */
  readonly shakeIntensity: number;
  readonly shakeTimeSec: number;
  readonly elapsedSec: number;
  /** 若此玩家是目前喊牌者，帶入喊牌內容顯示氣泡；否則 null。 */
  readonly bidCallout: { readonly count: number; readonly face: number } | null;
  /** 開盅特寫巡視期間為 true，暫時隱藏對手巨大銘牌與籌碼，退回總覽自動恢復。 */
  readonly isCloseUp?: boolean;
  readonly reducedMotion: boolean;
}

/** 單一席位骰盅控制物件。 */
export interface DiceCupRig {
  readonly root: Group;
  /** 供放置該玩家骰子的局部錨點（位於杯墊表面 y = 0.036）。 */
  readonly diceAnchor: Group;
  update(state: CupUpdateState): void;
  dispose(): void;
}

/** 共享幾何快取（同一場景最多 8 個骰盅共用一份幾何，壓低 GPU 記憶體）。 */
export interface SharedCupGeometries {
  readonly outerGeo: BufferGeometry;
  readonly innerGeo: BufferGeometry;
  readonly bandGeo: BufferGeometry;
  readonly stripGeo: BufferGeometry;
  readonly baseDiscGeo: BufferGeometry;
  readonly coasterGeo: BufferGeometry;
  readonly coasterRimGeo: BufferGeometry;
  readonly activeRingGeo: BufferGeometry;
  readonly ackRingGeo: BufferGeometry;
  readonly shadowGeo: BufferGeometry;
  readonly chipGeo: BufferGeometry;
  dispose(): void;
}

const CUP_HEIGHT = 0.82;
const COASTER_HEIGHT = 0.036;
const MAX_CHIPS = 5;

/** 建立全桌骰盅共用的程序化幾何。 */
export function createSharedCupGeometries(): SharedCupGeometries {
  const rIn = DEFAULT_CUP_INNER_RADIUS; // 0.38
  const rOut = rIn + 0.04; // 0.42

  const outerProfile = [
    new Vector2(rOut, 0.0),
    new Vector2(rOut + 0.008, 0.03),
    new Vector2(rOut - 0.015, 0.34),
    new Vector2(rOut - 0.05, CUP_HEIGHT - 0.07),
    new Vector2(rOut - 0.08, CUP_HEIGHT - 0.01),
    new Vector2(0.0, CUP_HEIGHT),
  ];
  const outerGeo = new LatheGeometry(outerProfile, 28);

  const innerProfile = [
    new Vector2(0.0, CUP_HEIGHT - 0.04),
    new Vector2(rIn - 0.08, CUP_HEIGHT - 0.05),
    new Vector2(rIn - 0.045, CUP_HEIGHT - 0.09),
    new Vector2(rIn - 0.012, 0.34),
    new Vector2(rIn, 0.025),
    new Vector2(rOut, 0.0),
  ];
  const innerGeo = new LatheGeometry(innerProfile, 28);

  const bandGeo = new CylinderGeometry(rOut - 0.032, rOut - 0.014, 0.11, 28, 1, true);
  const stripGeo = new TorusGeometry(rOut - 0.023, 0.011, 8, 32);
  stripGeo.rotateX(Math.PI / 2);

  const baseDiscGeo = new CylinderGeometry(rOut + 0.012, rOut + 0.018, 0.028, 28, 1, true);

  const coasterGeo = new CylinderGeometry(0.49, 0.51, COASTER_HEIGHT, 6);
  const coasterRimGeo = new TorusGeometry(0.495, 0.012, 8, 6);
  coasterRimGeo.rotateX(Math.PI / 2);

  const activeRingGeo = new RingGeometry(0.54, 0.61, 6);
  activeRingGeo.rotateX(-Math.PI / 2);
  const ackRingGeo = new RingGeometry(0.52, 0.565, 32);
  ackRingGeo.rotateX(-Math.PI / 2);

  const shadowGeo = new CircleGeometry(0.56, 24);
  shadowGeo.rotateX(-Math.PI / 2);

  const chipGeo = new BoxGeometry(0.072, 0.072, 0.072);

  return {
    outerGeo,
    innerGeo,
    bandGeo,
    stripGeo,
    baseDiscGeo,
    coasterGeo,
    coasterRimGeo,
    activeRingGeo,
    ackRingGeo,
    shadowGeo,
    chipGeo,
    dispose() {
      outerGeo.dispose();
      innerGeo.dispose();
      bandGeo.dispose();
      stripGeo.dispose();
      baseDiscGeo.dispose();
      coasterGeo.dispose();
      coasterRimGeo.dispose();
      activeRingGeo.dispose();
      ackRingGeo.dispose();
      shadowGeo.dispose();
      chipGeo.dispose();
    },
  };
}

/** 建立單一玩家的 3D 骰盅與六角杯墊席位組。 */
export function createDiceCupRig(
  seat: number,
  shared: SharedCupGeometries,
  textures: ProceduralTextureBundle,
): DiceCupRig {
  const root = new Group();
  const seatColor = getSeatColor(seat);
  const materials: Material[] = [];
  const ownedTextures: CanvasTexture[] = [];

  const trackMat = <T extends Material>(mat: T): T => {
    materials.push(mat);
    return mat;
  };

  // --- 1. 六角形霓虹杯墊 ---
  const coasterMat = trackMat(
    new MeshPhongMaterial({
      color: new Color('#191529'),
      specular: new Color('#2d2442'),
      shininess: 20,
    }),
  );
  const coaster = new Mesh(shared.coasterGeo, coasterMat);
  coaster.position.y = COASTER_HEIGHT / 2;
  root.add(coaster);

  const coasterRimMat = trackMat(
    new MeshBasicMaterial({
      color: new Color(seatColor.hexNumber),
      transparent: true,
      opacity: 0.72 * seatColor.intensity,
    }),
  );
  const coasterRim = new Mesh(shared.coasterRimGeo, coasterRimMat);
  coasterRim.position.y = COASTER_HEIGHT;
  coasterRim.rotation.y = Math.PI / 6;
  root.add(coasterRim);

  // 當前行動席位的旋轉青光環
  const activeRingMat = trackMat(
    new MeshBasicMaterial({
      color: new Color('#22d3ee'),
      transparent: true,
      opacity: 0,
      blending: AdditiveBlending,
      depthWrite: false,
    }),
  );
  const activeRing = new Mesh(shared.activeRingGeo, activeRingMat);
  activeRing.position.y = 0.012;
  root.add(activeRing);

  // await_ack 已確認綠環
  const ackRingMat = trackMat(
    new MeshBasicMaterial({
      color: new Color('#34d399'),
      transparent: true,
      opacity: 0,
      blending: AdditiveBlending,
      depthWrite: false,
    }),
  );
  const ackRing = new Mesh(shared.ackRingGeo, ackRingMat);
  ackRing.position.y = 0.014;
  root.add(ackRing);

  // --- 2. 骰子錨點（固定於杯墊表面） ---
  const diceAnchor = new Group();
  diceAnchor.position.y = COASTER_HEIGHT;
  root.add(diceAnchor);

  // --- 3. 假接觸陰影圓片 ---
  const shadowMat = trackMat(
    new MeshBasicMaterial({
      map: textures.shadowMap,
      transparent: true,
      opacity: 0.78,
      depthWrite: false,
    }),
  );
  const shadow = new Mesh(shared.shadowGeo, shadowMat);
  shadow.position.y = COASTER_HEIGHT + 0.002;
  root.add(shadow);

  // --- 4. 4 層骰盅本體（裝入 cupPivot 方便以遠側底緣掀開偷看） ---
  const cupPivot = new Group();
  cupPivot.position.y = COASTER_HEIGHT;
  root.add(cupPivot);

  const cupBody = new Group();
  cupPivot.add(cupBody);

  // 層 1：荔枝紋消光黑紫皮革外殼
  const outerMat = trackMat(
    new MeshPhongMaterial({
      color: new Color('#241a35'),
      bumpMap: textures.leatherBumpMap,
      bumpScale: 0.018,
      specular: new Color('#5b467a'),
      shininess: 22,
      transparent: true,
      opacity: 1,
    }),
  );
  cupBody.add(new Mesh(shared.outerGeo, outerMat));

  // 層 2：拉絲香檳金金屬箍環＋席位色霓虹細燈條
  const bandMat = trackMat(
    new MeshPhongMaterial({
      color: new Color('#c9a24b'),
      specular: new Color('#fef08a'),
      shininess: 100,
      envMap: textures.envCubeMap,
      reflectivity: 0.65,
      transparent: true,
      opacity: 1,
    }),
  );
  const band = new Mesh(shared.bandGeo, bandMat);
  band.position.y = 0.36;
  cupBody.add(band);

  const stripMat = trackMat(
    new MeshBasicMaterial({
      color: new Color(seatColor.hexNumber),
      transparent: true,
      opacity: 0.92 * seatColor.intensity,
    }),
  );
  const strip = new Mesh(shared.stripGeo, stripMat);
  strip.position.y = 0.36;
  cupBody.add(strip);

  // 層 3：深酒紅／暗紫絨布內襯
  const innerMat = trackMat(
    new MeshPhongMaterial({
      map: textures.velvetMap,
      bumpMap: textures.velvetBumpMap,
      bumpScale: 0.01,
      specular: new Color('#3a1529'),
      shininess: 6,
      transparent: true,
      opacity: 1,
    }),
  );
  cupBody.add(new Mesh(shared.innerGeo, innerMat));

  // 層 4：防滑底座盤
  const baseMat = trackMat(
    new MeshPhongMaterial({
      color: new Color('#14101f'),
      specular: new Color('#7c65a6'),
      shininess: 65,
      envMap: textures.envCubeMap,
      reflectivity: 0.3,
      transparent: true,
      opacity: 1,
    }),
  );
  const baseDisc = new Mesh(shared.baseDiscGeo, baseMat);
  baseDisc.position.y = 0.014;
  cupBody.add(baseDisc);

  // --- 5. 對手杯墊前緣迷你金色骰形籌碼（1～5 顆顯示剩餘骰數） ---
  const chips: Mesh[] = [];
  const chipMat = trackMat(
    new MeshPhongMaterial({
      color: new Color('#fbbf24'),
      emissive: new Color('#b45309'),
      emissiveIntensity: 0.42,
      specular: new Color('#fef08a'),
      shininess: 90,
      envMap: textures.envCubeMap,
      reflectivity: 0.5,
    }),
  );
  for (let i = 0; i < MAX_CHIPS; i += 1) {
    const chip = new Mesh(shared.chipGeo, chipMat);
    const offsetX = (i - (MAX_CHIPS - 1) / 2) * 0.11;
    chip.position.set(offsetX, COASTER_HEIGHT + 0.04, 0.56);
    chip.rotation.y = (i - 2) * 0.14;
    root.add(chip);
    chips.push(chip);
  }

  // --- 6. 座位名稱銘牌 Sprite 與喊牌全息氣泡 Sprite ---
  let lastLabelKey = '';
  let labelTexture: CanvasTexture | null = null;
  const labelMat = trackMat(
    new SpriteMaterial({
      transparent: true,
      depthTest: false,
      opacity: 0.94,
    }),
  );
  const labelSprite = new Sprite(labelMat);
  labelSprite.position.set(0, 0.16, 0.68);
  labelSprite.scale.set(0.95, 0.22, 1);
  labelSprite.renderOrder = 10;
  root.add(labelSprite);

  let lastBidKey = '';
  let bidTexture: CanvasTexture | null = null;
  const bidMat = trackMat(
    new SpriteMaterial({
      transparent: true,
      depthTest: false,
      opacity: 0.98,
    }),
  );
  const bidSprite = new Sprite(bidMat);
  bidSprite.position.set(0, 1.18, 0);
  bidSprite.scale.set(1.18, 0.38, 1);
  bidSprite.visible = false;
  bidSprite.renderOrder = 12;
  root.add(bidSprite);

  return {
    root,
    diceAnchor,

    update(state: CupUpdateState) {
      // --- 銘牌快取更新（自己銘牌放靠相機側，對手放靠桌心側；偷看／開盅特寫時隱藏以免擋住畫面） ---
      labelSprite.position.z = state.isSelf ? -0.62 : 0.68;
      labelSprite.visible = !state.isCloseUp && !(state.isSelf && state.peekAmount > 0.25);
      const labelKey = `${state.displayName}|${state.isSelf ? 1 : 0}`;
      if (labelKey !== lastLabelKey) {
        lastLabelKey = labelKey;
        if (labelTexture) {
          labelTexture.dispose();
          const idx = ownedTextures.indexOf(labelTexture);
          if (idx >= 0) ownedTextures.splice(idx, 1);
        }
        labelTexture = createSeatLabelTexture(state.displayName, state.isSelf);
        ownedTextures.push(labelTexture);
        labelMat.map = labelTexture;
        labelMat.needsUpdate = true;
      }

      // --- 喊牌氣泡快取更新（開盅抬升後隱藏以免蓋住特寫骰子） ---
      if (state.bidCallout && state.revealLiftAmount < 0.25) {
        const bidKey = `${state.bidCallout.count}:${state.bidCallout.face}`;
        if (bidKey !== lastBidKey) {
          lastBidKey = bidKey;
          if (bidTexture) {
            bidTexture.dispose();
            const idx = ownedTextures.indexOf(bidTexture);
            if (idx >= 0) ownedTextures.splice(idx, 1);
          }
          bidTexture = createBidBadgeTexture(state.bidCallout.count, state.bidCallout.face);
          ownedTextures.push(bidTexture);
          bidMat.map = bidTexture;
          bidMat.needsUpdate = true;
        }
        bidSprite.visible = true;
        const bob = state.reducedMotion ? 0 : Math.sin(state.elapsedSec * 2.8) * 0.03;
        bidSprite.position.y = (state.revealLiftAmount > 0.2 ? 1.38 : 1.14) + bob;
      } else {
        bidSprite.visible = false;
      }

      // --- 對手剩餘骰形籌碼 ---
      const shownChips = state.eliminated ? 0 : Math.max(0, Math.min(MAX_CHIPS, state.diceLeft));
      for (let i = 0; i < MAX_CHIPS; i += 1) {
        const chip = chips[i]!;
        // 自己席位有 2D 快捷條與 3D 骰子，對手於前緣顯示迷你籌碼（特寫巡視期間隱藏）
        chip.visible = !state.isSelf && !state.isCloseUp && i < shownChips;
        if (chip.visible) {
          const offsetX = (i - (shownChips - 1) / 2) * 0.105;
          chip.position.x = offsetX;
        }
      }

      // --- 席位狀態光環 ---
      if (state.eliminated) {
        activeRingMat.opacity = 0;
        ackRingMat.opacity = 0;
        coasterRimMat.opacity = 0.2;
        outerMat.color.set('#14111c');
        stripMat.color.set('#444054');
        stripMat.opacity = 0.25;
      } else {
        outerMat.color.set('#241a35');
        stripMat.color.setHex(seatColor.hexNumber);
        stripMat.opacity = 0.92 * seatColor.intensity;
        coasterRimMat.opacity = (state.isCurrentTurn ? 0.98 : 0.72) * seatColor.intensity;

        if (state.isCurrentTurn && !state.isAwaitingAck) {
          activeRingMat.opacity = state.reducedMotion
            ? 0.8
            : 0.65 + 0.28 * Math.sin(state.elapsedSec * 3.5);
          if (!state.reducedMotion) {
            activeRing.rotation.y = state.elapsedSec * 0.75;
          }
        } else {
          activeRingMat.opacity = 0;
        }

        if (state.isAwaitingAck) {
          if (state.isAcked) {
            ackRingMat.color.set('#34d399');
            ackRingMat.opacity = 0.88;
          } else {
            ackRingMat.color.set('#fbbf24');
            ackRingMat.opacity = state.reducedMotion
              ? 0.6
              : 0.4 + 0.35 * Math.sin(state.elapsedSec * 4.0);
          }
        } else {
          ackRingMat.opacity = 0;
        }
      }

      // --- 骰盅位置 / 旋轉 / 透明度姿態 ---
      let posX = 0;
      let posY = COASTER_HEIGHT;
      let posZ = 0;
      let rotX = 0;
      let rotZ = 0;
      let cupOpacity = 1;

      if (state.eliminated) {
        // 已淘汰：斜倒橫躺於桌緣並壓暗
        posX = 0.06;
        posY = COASTER_HEIGHT + 0.36;
        posZ = -0.14;
        rotZ = -Math.PI * 0.46;
        rotX = 0.14;
        cupOpacity = 0.72;
      } else if (state.revealLiftAmount > 0.001) {
        // 開盅飛升並完全淡出隱藏（避免特寫相機穿過殘影造成霧感）
        const lift = state.revealLiftAmount;
        posY = COASTER_HEIGHT + lift * 1.85;
        posZ = lift * 0.34;
        rotX = lift * 0.24;
        cupOpacity = Math.max(0, 1 - lift * 1.05);
      } else if (state.isAwaitingAck && state.isAcked) {
        // 待確認且本人已確認：降回半待機並微亮綠環
        posY = COASTER_HEIGHT + 0.42;
        cupOpacity = 0.56;
      } else if (state.peekAmount > 0.001) {
        // 本地偷看：seatTransform 局部 +Z 朝向桌心、-Z 朝向玩家相機；
        // 向桌心方向後傾（rotX > 0, posZ > 0）讓開口直面自己眼睛與特寫鏡頭
        const p = state.peekAmount;
        posY = COASTER_HEIGHT + p * 0.6;
        posZ = p * 0.36;
        rotX = p * 0.82;
        cupOpacity = 1 - p * 0.18;
      } else if (state.shakeIntensity > 0.001) {
        // 搖骰扣桌：騰空並進行不規則 3D 甩動
        const s = state.shakeIntensity;
        const t = state.shakeTimeSec;
        posY = COASTER_HEIGHT + s * 0.62;
        posX = Math.sin(t * 36) * 0.14 * s;
        posZ = Math.cos(t * 29) * 0.1 * s;
        rotZ = Math.sin(t * 32) * 0.34 * s;
        rotX = Math.cos(t * 27) * 0.24 * s;
      } else if (state.isCurrentTurn && !state.reducedMotion) {
        // 輪到自己：極細微懸浮呼吸（約 2.5cm 內視覺感）
        posY = COASTER_HEIGHT + (Math.sin(state.elapsedSec * 2.8) * 0.5 + 0.5) * 0.04;
      }

      cupPivot.position.set(posX, posY, posZ);
      cupPivot.rotation.set(rotX, 0, rotZ);

      outerMat.opacity = cupOpacity;
      bandMat.opacity = cupOpacity;
      innerMat.opacity = cupOpacity;
      baseMat.opacity = cupOpacity;
      cupPivot.visible = cupOpacity > 0.015;
      stripMat.opacity = state.eliminated ? 0.25 : cupOpacity * 0.92 * seatColor.intensity;

      // 假陰影隨高度柔和變淡
      const liftRatio = Math.min(1, (posY - COASTER_HEIGHT) / 1.4);
      shadowMat.opacity = state.eliminated ? 0.42 : Math.max(0.18, 0.78 - liftRatio * 0.52);
    },

    dispose() {
      for (const tex of ownedTextures) tex.dispose();
      for (const mat of materials) mat.dispose();
    },
  };
}
