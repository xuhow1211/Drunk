/**
 * 座位色票定義（房間大廳頭像與 3D 酒吧桌六角杯墊共用同一份基準色表）。
 *
 * 色碼對應 src/index.css @theme 霓虹變數；席位 1～5 為全亮度（1.0），
 * 席位 6～8 為較柔和副色（0.65，對應 Tailwind /40 透明度）。
 */

/** 單一座位的霓虹色票定義（同時服務 Tailwind 2D 與 Three.js 3D）。 */
export interface SeatColorDef {
  /** 對應房間大廳頭像的 Tailwind 背景工具類別。 */
  readonly bgClass: string;
  /** CSS Hex 色碼（與 src/index.css @theme 同步）。 */
  readonly hex: string;
  /** 24-bit 數值色碼（供 Three.js Color / Material 直接使用）。 */
  readonly hexNumber: number;
  /** 3D 發光相對強度（1～5 席 1.0；6～8 席 0.65）。 */
  readonly intensity: number;
}

/** 固定 8 席基準色表（與 GameRoomPage 原始色序 1:1 對應）。 */
export const SEAT_PALETTE: readonly [
  SeatColorDef,
  SeatColorDef,
  SeatColorDef,
  SeatColorDef,
  SeatColorDef,
  SeatColorDef,
  SeatColorDef,
  SeatColorDef,
] = [
  { bgClass: 'bg-neon-purple/70', hex: '#a855f7', hexNumber: 0xa855f7, intensity: 1.0 },
  { bgClass: 'bg-neon-cyan/70', hex: '#22d3ee', hexNumber: 0x22d3ee, intensity: 1.0 },
  { bgClass: 'bg-neon-pink/70', hex: '#fb7185', hexNumber: 0xfb7185, intensity: 1.0 },
  { bgClass: 'bg-neon-gold/70', hex: '#fbbf24', hexNumber: 0xfbbf24, intensity: 1.0 },
  { bgClass: 'bg-neon-green/70', hex: '#34d399', hexNumber: 0x34d399, intensity: 1.0 },
  { bgClass: 'bg-neon-purple/40', hex: '#a855f7', hexNumber: 0xa855f7, intensity: 0.65 },
  { bgClass: 'bg-neon-cyan/40', hex: '#22d3ee', hexNumber: 0x22d3ee, intensity: 0.65 },
  { bgClass: 'bg-neon-pink/40', hex: '#fb7185', hexNumber: 0xfb7185, intensity: 0.65 },
] as const;

/** 供 2D 介面（如房間大廳 PlayerCard）直接依索引取用的 Tailwind 類別陣列。 */
export const SEAT_COLORS: readonly string[] = SEAT_PALETTE.map((entry) => entry.bgClass);

/**
 * 依 1-based 席位編號取得對應色票（安全取餘數，支援任意整數／超出 8 席／非有限值）。
 *
 * @param seat 1 起算的座位編號
 */
export function getSeatColor(seat: number): SeatColorDef {
  const normalizedSeat = Number.isFinite(seat) ? Math.trunc(seat) : 1;
  const index =
    (((normalizedSeat - 1) % SEAT_PALETTE.length) + SEAT_PALETTE.length) % SEAT_PALETTE.length;
  return SEAT_PALETTE[index] ?? SEAT_PALETTE[0];
}
