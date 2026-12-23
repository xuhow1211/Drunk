/**
 * 配方與食材資料的共用資料層。
 *
 * 應用啟動時由 main.tsx 呼叫 startDataLoad() 觸發一次載入；
 * 資料來源順序：優先讀取由 CDN 邊緣快取的靜態 JSON（public/data/*.json），
 * 讓首屏無需下載 @supabase/supabase-js 亦免跨區查詢資料庫；
 * 靜態 JSON 載入失敗且已配置 Supabase 環境變數時，自動降級為查詢 Supabase，
 * 兩者皆失敗才報錯。
 * 資料就緒後把食材對照表注入 ingredients 模組的同步索引，並一次性建立
 * 全站共用的配方 id 索引（byId），再通知訂閱者（useCocktails）重新渲染。
 */
import { loadStaticData, type LoadedData } from './dataLoader';
import { setIngredientCatalog } from './ingredients';
import type { CocktailDataset, IngredientCatalog, Recipe } from './types';

/** 資料尚未就緒時共用的空索引，避免呼叫端每次重算。 */
const EMPTY_BY_ID: ReadonlyMap<string, Recipe> = new Map<string, Recipe>();

/** 資料載入的狀態快照。 */
export interface DataStoreState {
  /** 配方資料集；尚未就緒時為 null。 */
  dataset: CocktailDataset | null;
  /** 食材對照表；尚未就緒時為 null。 */
  catalog: IngredientCatalog | null;
  /** 全站共用的配方 id 索引；資料就緒時一次性建立。 */
  byId: ReadonlyMap<string, Recipe>;
  /** 是否載入中。 */
  loading: boolean;
  /** 載入失敗的原因；成功前為 null。 */
  error: Error | null;
}

/** 全部訂閱者的通知回呼。 */
const listeners = new Set<() => void>();

let state: DataStoreState = {
  dataset: null,
  catalog: null,
  byId: EMPTY_BY_ID,
  loading: false,
  error: null,
};

/** 目前是否已啟動過載入（避免重複載入）。 */
let started = false;

/** 讀取目前的資料狀態快照（供 useSyncExternalStore 使用）。 */
export function getDataState(): DataStoreState {
  return state;
}

/**
 * 訂閱資料狀態變化。
 *
 * @param listener 狀態變化時的通知回呼
 * @returns 取消訂閱的函式
 */
export function subscribeDataState(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** 更新狀態快照並通知所有訂閱者。 */
function setDataState(next: DataStoreState): void {
  state = next;
  for (const listener of listeners) listener();
}

/**
 * 判斷是否已配置 Supabase 環境變數。
 *
 * 與 supabase.ts 檢查同一組環境變數；放在本模組是為了在動態匯入
 * supabase-js 相關程式「之前」先做守門，未配置或靜態成功時完全載不到該 chunk。
 */
function isSupabaseConfigured(): boolean {
  return Boolean(import.meta.env.VITE_SUPABASE_URL && import.meta.env.VITE_SUPABASE_ANON_KEY);
}

/**
 * 取得應用的資料來源。
 *
 * 配方與食材屬於低頻變動的公開目錄，優先由 CDN 靜態 JSON 載入，
 * 避開首屏下載 supabase-js 與跨區查詢延遲；靜態載入失敗時若已配置 Supabase，
 * 再動態匯入 supabase-js 走資料庫降級路徑，兩者皆失敗才往外拋例外。
 */
async function loadAppData(): Promise<LoadedData> {
  try {
    return await loadStaticData();
  } catch (staticError) {
    if (!isSupabaseConfigured()) throw staticError;
    const [{ getSupabaseClient }, { loadSupabaseData }] = await Promise.all([
      import('./supabase'),
      import('./supabaseData'),
    ]);
    const client = getSupabaseClient();
    if (!client) throw staticError;
    return loadSupabaseData(client);
  }
}

/**
 * 啟動資料載入（整個應用只應呼叫一次；重複呼叫以第一次為準）。
 *
 * 載入成功時：注入食材對照表索引，一次性建立 byId Map 並把資料集放入狀態；
 * 載入失敗時：保留空資料與錯誤訊息，由介面顯示明確的錯誤畫面。
 */
export function startDataLoad(): void {
  if (started) return;
  started = true;
  setDataState({ ...state, loading: true });

  loadAppData()
    .then((loaded) => {
      setIngredientCatalog(loaded.catalog);
      const byId = new Map(loaded.dataset.recipes.map((recipe) => [recipe.id, recipe]));
      setDataState({
        dataset: loaded.dataset,
        catalog: loaded.catalog,
        byId,
        loading: false,
        error: null,
      });
    })
    .catch((cause: unknown) => {
      const error =
        cause instanceof Error ? cause : new Error('資料載入失敗，請稍後再試。');
      setDataState({ ...state, loading: false, error });
    });
}
