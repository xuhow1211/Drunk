/**
 * 3D 導角骰子池（RoundedBoxGeometry）與輸家骰子裂解粒子系統。
 *
 * 效能優化：
 * - 全桌 40 顆骰子（8 人 × 5 顆）共用一份 RoundedBoxGeometry（segments = 2）
 * - 透過 `createSharedDieMaterials` 建立 4 組共 24 個 `MeshPhongMaterial`
 *   （normal / match / wild / dim），大幅降低 SwiftShader 與行動端著色器編譯耗時
 * - 碎片粒子改用零光照成本的 `MeshBasicMaterial`
 * - 材質陣列順序嚴格對齊 `DICE_MATERIAL_FACE_ORDER = [3, 4, 1, 6, 2, 5]`
 */
import {
  AdditiveBlending,
  BoxGeometry,
  Color,
  Group,
  type Material,
  Mesh,
  MeshBasicMaterial,
  MeshPhongMaterial,
  Quaternion,
  Sprite,
  SpriteMaterial,
  Vector3,
} from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import {
  DEFAULT_DIE_SIZE,
  DICE_MATERIAL_FACE_ORDER,
  type DieLocalPose,
} from '../../../lib/games/scene3d/dicePose';
import type { DieRevealVisual } from '../../../lib/games/scene3d/revealHighlight';
import type { ProceduralTextureBundle } from '../textures/proceduralTextures';

/** 單顆骰子的顯示設定。 */
export interface DieInstanceConfig {
  readonly pose: DieLocalPose;
  /** 開盅高亮狀態（一般偷看階段傳 null）。 */
  readonly reveal: DieRevealVisual | null;
  /** 開盅高亮平滑展開進度（0 尚未掃描到 ～ 1 完全亮起）。 */
  readonly highlightAlpha: number;
  /** 是否處於開盅時因落敗被擊碎隱藏的狀態。 */
  readonly shattered: boolean;
}

/** 全桌共享的 4 組 6 面骰子材質池（共 24 個 MeshPhongMaterial）。 */
export interface SharedDieMaterials {
  readonly normal: MeshPhongMaterial[];
  readonly match: MeshPhongMaterial[];
  readonly wild: MeshPhongMaterial[];
  readonly dim: MeshPhongMaterial[];
  dispose(): void;
}

/** 骰子池控制物件（單一席位 0～5 顆骰子）。 */
export interface SeatDiceGroup {
  readonly group: Group;
  setDice(configs: readonly DieInstanceConfig[], elapsedSec: number, reducedMotion: boolean): void;
  getDieWorldPosition(index: number, target: Vector3): boolean;
  dispose(): void;
}

/** 輸家失骰霓虹碎片裂解粒子池。 */
export interface DieShatterEffect {
  readonly group: Group;
  trigger(origin: Vector3, colorHex?: number): void;
  update(dtSec: number, reducedMotion: boolean): void;
  dispose(): void;
}

const COLOR_WHITE = new Color('#ffffff');
const COLOR_DIM = new Color('#827c94'); // 去高光後壓暗未命中骰仍保留清晰點數對比
const COLOR_SPECULAR = new Color('#4c3f6b');
const COLOR_DIM_SPECULAR = new Color('#141020');
const COLOR_MATCH_EMISSIVE = new Color('#22d3ee');
const COLOR_WILD_EMISSIVE = new Color('#fbbf24');
const COLOR_BLACK = new Color('#000000');

const SHARD_COUNT = 30;

function buildFaceMaterialSet(
  textures: ProceduralTextureBundle,
  mode: 'normal' | 'match' | 'wild' | 'dim',
): MeshPhongMaterial[] {
  return DICE_MATERIAL_FACE_ORDER.map((face) => {
    const faceTex = textures.diceFaces[face];
    const emissive =
      mode === 'wild'
        ? COLOR_WILD_EMISSIVE.clone()
        : mode === 'match'
          ? COLOR_MATCH_EMISSIVE.clone()
          : mode === 'normal' && face === 1
            ? COLOR_WILD_EMISSIVE.clone()
            : COLOR_BLACK.clone();
    const emissiveIntensity =
      mode === 'wild'
        ? 0.55
        : mode === 'match'
          ? 0.48
          : mode === 'normal' && face === 1
            ? 0.22
            : 0;

    return new MeshPhongMaterial({
      map: faceTex.map,
      bumpMap: faceTex.bumpMap,
      bumpScale: 0.012,
      specularMap: faceTex.map,
      emissiveMap: faceTex.emissiveMap,
      emissive,
      emissiveIntensity,
      color: mode === 'dim' ? COLOR_DIM.clone() : COLOR_WHITE.clone(),
      specular: mode === 'dim' ? COLOR_DIM_SPECULAR.clone() : COLOR_SPECULAR.clone(),
      shininess: mode === 'dim' ? 12 : 28,
    });
  });
}

/** 建立全桌共享的 4 態骰子材質池（由 DiceSceneController 統一 dispose）。 */
export function createSharedDieMaterials(textures: ProceduralTextureBundle): SharedDieMaterials {
  const normal = buildFaceMaterialSet(textures, 'normal');
  const match = buildFaceMaterialSet(textures, 'match');
  const wild = buildFaceMaterialSet(textures, 'wild');
  const dim = buildFaceMaterialSet(textures, 'dim');
  return {
    normal,
    match,
    wild,
    dim,
    dispose() {
      for (const list of [normal, match, wild, dim]) {
        for (const mat of list) mat.dispose();
      }
    },
  };
}

/** 建立全場共用的圓角立方體幾何（segments=2 維持圓滑導角並大幅精簡頂點數）。 */
export function createSharedDieGeometry(): RoundedBoxGeometry {
  return new RoundedBoxGeometry(DEFAULT_DIE_SIZE, DEFAULT_DIE_SIZE, DEFAULT_DIE_SIZE, 2, 0.024);
}

/** 建立單一席位專用的 3D 骰子容器（共享幾何與材質池，僅持有「萬用」微標 Sprite 材質）。 */
export function createSeatDiceGroup(
  sharedGeometry: RoundedBoxGeometry,
  sharedMaterials: SharedDieMaterials,
  textures: ProceduralTextureBundle,
  maxDice = 5,
): SeatDiceGroup {
  const group = new Group();
  const wildMat = new SpriteMaterial({
    map: textures.wildBadgeMap,
    transparent: true,
    depthTest: false,
    opacity: 0.96,
  });

  const slots: Array<{
    pivot: Group;
    mesh: Mesh;
    wildSprite: Sprite;
    quat: Quaternion;
  }> = [];

  for (let i = 0; i < maxDice; i += 1) {
    const pivot = new Group();
    pivot.visible = false;
    const mesh = new Mesh(sharedGeometry, sharedMaterials.normal);
    pivot.add(mesh);

    const wildSprite = new Sprite(wildMat);
    wildSprite.scale.set(0.16, 0.064, 1);
    wildSprite.position.set(0, DEFAULT_DIE_SIZE * 2.2, 0);
    wildSprite.visible = false;
    wildSprite.renderOrder = 11;
    pivot.add(wildSprite);

    group.add(pivot);
    slots.push({ pivot, mesh, wildSprite, quat: new Quaternion() });
  }

  return {
    group,

    setDice(configs: readonly DieInstanceConfig[], elapsedSec: number, reducedMotion: boolean) {
      for (let i = 0; i < slots.length; i += 1) {
        const slot = slots[i]!;
        const cfg = configs[i];
        if (!cfg || cfg.shattered) {
          slot.pivot.visible = false;
          slot.wildSprite.visible = false;
          continue;
        }

        slot.pivot.visible = true;
        const baseY = DEFAULT_DIE_SIZE / 2;
        const alpha = Math.max(0, Math.min(1, cfg.highlightAlpha));
        const reveal = cfg.reveal;

        let hoverY = 0;
        if (reveal && alpha > 0.001) {
          const floatOffset =
            reveal.hoverY > 0 && !reducedMotion
              ? Math.sin(elapsedSec * 3.8 + i * 0.9) * 0.015
              : 0;
          hoverY = (reveal.hoverY + floatOffset) * alpha;
        }

        slot.pivot.position.set(cfg.pose.x, baseY + hoverY, cfg.pose.z);
        slot.quat.set(
          cfg.pose.quaternion.x,
          cfg.pose.quaternion.y,
          cfg.pose.quaternion.z,
          cfg.pose.quaternion.w,
        );
        slot.mesh.quaternion.copy(slot.quat);

        if (!reveal || alpha <= 0.35) {
          slot.mesh.material = sharedMaterials.normal;
        } else if (reveal.kind === 'wild') {
          slot.mesh.material = sharedMaterials.wild;
        } else if (reveal.kind === 'match') {
          slot.mesh.material = sharedMaterials.match;
        } else {
          slot.mesh.material = sharedMaterials.dim;
        }

        const showWild = Boolean(reveal && reveal.showWildBadge && alpha > 0.35);
        slot.wildSprite.visible = showWild;
        if (showWild) {
          slot.wildSprite.position.y =
            DEFAULT_DIE_SIZE * 2.2 +
            (reducedMotion ? 0 : Math.sin(elapsedSec * 4.2 + i) * 0.01);
        }
      }
    },

    getDieWorldPosition(index: number, target: Vector3): boolean {
      const slot = slots[index];
      if (!slot || !slot.pivot.visible) return false;
      slot.pivot.getWorldPosition(target);
      return true;
    },

    dispose() {
      wildMat.dispose();
    },
  };
}

/** 建立 30 顆零光照成本霓虹碎片組成的輸家骰子裂解粒子池。 */
export function createDieShatterEffect(): DieShatterEffect {
  const group = new Group();
  const shardGeo = new BoxGeometry(0.036, 0.036, 0.036);
  const materials: Material[] = [];
  const shards: Array<{
    mesh: Mesh;
    mat: MeshBasicMaterial;
    vel: Vector3;
    rotVel: Vector3;
  }> = [];

  for (let i = 0; i < SHARD_COUNT; i += 1) {
    const mat = new MeshBasicMaterial({
      color: new Color('#fb7185'),
      transparent: true,
      opacity: 0,
      blending: AdditiveBlending,
      depthWrite: false,
    });
    materials.push(mat);
    const mesh = new Mesh(shardGeo, mat);
    mesh.visible = false;
    group.add(mesh);
    shards.push({
      mesh,
      mat,
      vel: new Vector3(),
      rotVel: new Vector3(),
    });
  }

  let age = 99;
  const duration = 0.95;

  return {
    group,

    trigger(origin: Vector3, colorHex = 0xfb7185) {
      age = 0;
      for (let i = 0; i < shards.length; i += 1) {
        const s = shards[i]!;
        const angle = (i / shards.length) * Math.PI * 2 + Math.random() * 0.4;
        const speed = 0.8 + Math.random() * 1.45;
        s.mesh.position.copy(origin);
        s.mesh.scale.setScalar(0.7 + Math.random() * 0.7);
        s.mesh.visible = true;
        s.mat.color.setHex(colorHex);
        s.mat.opacity = 1;
        s.vel.set(Math.cos(angle) * speed, 1.35 + Math.random() * 1.65, Math.sin(angle) * speed);
        s.rotVel.set(
          (Math.random() - 0.5) * 14,
          (Math.random() - 0.5) * 14,
          (Math.random() - 0.5) * 14,
        );
      }
    },

    update(dtSec: number, reducedMotion: boolean) {
      if (age >= duration) {
        for (const s of shards) s.mesh.visible = false;
        return;
      }
      if (reducedMotion) {
        age = duration;
        for (const s of shards) s.mesh.visible = false;
        return;
      }
      age += dtSec;
      const p = Math.min(1, age / duration);
      for (const s of shards) {
        s.vel.y -= 4.2 * dtSec;
        s.mesh.position.addScaledVector(s.vel, dtSec);
        s.mesh.rotation.x += s.rotVel.x * dtSec;
        s.mesh.rotation.y += s.rotVel.y * dtSec;
        s.mesh.rotation.z += s.rotVel.z * dtSec;
        s.mat.opacity = Math.max(0, 1 - p * p);
        if (s.mesh.position.y < 0.02) {
          s.mesh.position.y = 0.02;
          s.vel.y *= -0.35;
        }
      }
    },

    dispose() {
      shardGeo.dispose();
      for (const mat of materials) mat.dispose();
    },
  };
}
