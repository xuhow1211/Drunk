/**
 * 共用座位色票（seatColors.ts）的單元測試。
 *
 * 驗證 8 席色序與 GameRoomPage / src/index.css @theme 1:1 吻合、
 * Hex 字串與 24-bit 數值一致、亮度分層正確，以及任意邊界席位皆安全取餘數。
 */
import { describe, expect, it } from 'vitest';
import { getSeatColor, SEAT_COLORS, SEAT_PALETTE } from './seatColors';

const EXPECTED_BG_CLASSES = [
  'bg-neon-purple/70',
  'bg-neon-cyan/70',
  'bg-neon-pink/70',
  'bg-neon-gold/70',
  'bg-neon-green/70',
  'bg-neon-purple/40',
  'bg-neon-cyan/40',
  'bg-neon-pink/40',
] as const;

const EXPECTED_HEXES = [
  '#a855f7',
  '#22d3ee',
  '#fb7185',
  '#fbbf24',
  '#34d399',
  '#a855f7',
  '#22d3ee',
  '#fb7185',
] as const;

describe('SEAT_PALETTE 與 SEAT_COLORS：基準色表契約', () => {
  it('固定為 8 席且 bgClass 與房間大廳原始色序完全一致', () => {
    expect(SEAT_PALETTE).toHaveLength(8);
    expect(SEAT_COLORS).toHaveLength(8);
    expect(SEAT_COLORS).toEqual([...EXPECTED_BG_CLASSES]);
  });

  it('每席 hex、hexNumber 與 src/index.css @theme 霓虹變數一致', () => {
    SEAT_PALETTE.forEach((entry, index) => {
      expect(entry.bgClass).toBe(EXPECTED_BG_CLASSES[index]);
      expect(entry.hex).toBe(EXPECTED_HEXES[index]);
      expect(entry.hexNumber).toBe(Number.parseInt(entry.hex.slice(1), 16));
    });
  });

  it('席位 1～5 發光強度為 1.0，席位 6～8 為 0.65', () => {
    for (let i = 0; i < 5; i += 1) {
      expect(SEAT_PALETTE[i]?.intensity).toBe(1.0);
    }
    for (let i = 5; i < 8; i += 1) {
      expect(SEAT_PALETTE[i]?.intensity).toBe(0.65);
    }
  });
});

describe('getSeatColor：1-based 席位安全映射', () => {
  it('席位 1～8 依序對應 SEAT_PALETTE[0..7]', () => {
    for (let seat = 1; seat <= 8; seat += 1) {
      expect(getSeatColor(seat)).toBe(SEAT_PALETTE[seat - 1]);
    }
  });

  it('超出 8 席時正確循環取餘數', () => {
    expect(getSeatColor(9)).toBe(SEAT_PALETTE[0]);
    expect(getSeatColor(10)).toBe(SEAT_PALETTE[1]);
    expect(getSeatColor(16)).toBe(SEAT_PALETTE[7]);
    expect(getSeatColor(17)).toBe(SEAT_PALETTE[0]);
  });

  it('0 與負數席位以正餘數安全回捲，絕不回傳 undefined', () => {
    expect(getSeatColor(0)).toBe(SEAT_PALETTE[7]);
    expect(getSeatColor(-1)).toBe(SEAT_PALETTE[6]);
    expect(getSeatColor(-7)).toBe(SEAT_PALETTE[0]);
    expect(getSeatColor(-8)).toBe(SEAT_PALETTE[7]);
  });

  it('小數與非有限數（NaN / Infinity）安全回退不拋錯', () => {
    expect(getSeatColor(2.9)).toBe(SEAT_PALETTE[1]);
    expect(getSeatColor(-0.5)).toBe(SEAT_PALETTE[7]);
    expect(getSeatColor(Number.NaN)).toBe(SEAT_PALETTE[0]);
    expect(getSeatColor(Number.POSITIVE_INFINITY)).toBe(SEAT_PALETTE[0]);
    expect(getSeatColor(Number.NEGATIVE_INFINITY)).toBe(SEAT_PALETTE[0]);
  });
});
