/**
 * 靜態資料檔的載入器。
 *
 * 建置腳本（scripts/build-data.mjs）會把配方與食材資料輸出到
 * public/data/*.json，由 CDN 快取；JS bundle 不再內嵌資料內容。
 * runtime 以 fetch 取得兩份檔案後，交由 dataStore 注入各模組索引。
 */
import type { CocktailDataset, Collection, IngredientCatalog, Recipe } from './types';

/** 單次載入的結果：配方資料集與食材對照表。 */
export interface LoadedData {
  /** 配方資料集（public/data/cocktails.json）。 */
  dataset: CocktailDataset;
  /** 食材對照表（public/data/ingredients.json）。 */
  catalog: IngredientCatalog;
}

/** 最基本的資料形狀檢查；形狀不符代表建置產物損壞，應走錯誤路徑。 */
function isPlainObject(value: unknown): boolean {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * 補齊 runtime 瘦身版靜態 JSON 省略的可推導欄位。
 *
 * public/data/cocktails.json 為了縮減下載體積省略了 ingredientIds、garnishIds、
 * collection 與未顯示的 sourceUrl；若來源已帶有這些欄位（例如測試 stub）則沿用原值。
 */
function hydrateRecipe(raw: Partial<Recipe> & Pick<Recipe, 'ingredients' | 'garnish'>): Recipe {
  const collections: Collection[] =
    Array.isArray(raw.collections) && raw.collections.length > 0
      ? raw.collections
      : raw.collection
        ? [raw.collection]
        : ['classic'];
  const ingredients = Array.isArray(raw.ingredients) ? raw.ingredients : [];
  const garnish = Array.isArray(raw.garnish) ? raw.garnish : [];

  return {
    ...(raw as Recipe),
    collection: raw.collection ?? collections[0] ?? 'classic',
    collections,
    sourceUrl: raw.sourceUrl ?? null,
    ingredientIds: Array.isArray(raw.ingredientIds)
      ? raw.ingredientIds
      : ingredients.map((item) => item.id),
    garnishIds: Array.isArray(raw.garnishIds) ? raw.garnishIds : garnish,
  };
}

/**
 * 讀取單一 JSON 資源。
 *
 * HTTP 回應非 2xx 或 JSON 解析失敗一律拋出例外，由呼叫端決定降級方式。
 *
 * @param url 資源網址
 * @param label 錯誤訊息中標示資料的用語
 */
async function fetchJson<T>(url: string, label: string): Promise<T> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`${label}載入失敗（HTTP ${response.status}）`);
  }
  return (await response.json()) as T;
}

/**
 * 載入建置產物的靜態資料（public/data 下兩份 JSON），兩者並行請求。
 *
 * @returns 配方資料集與食材對照表；任一檔案不可用時拋出例外
 */
export async function loadStaticData(): Promise<LoadedData> {
  const [dataset, catalog] = await Promise.all([
    fetchJson<unknown>('/data/cocktails.json', '配方資料'),
    fetchJson<unknown>('/data/ingredients.json', '食材對照表'),
  ]);

  if (!isPlainObject(dataset) || !Array.isArray((dataset as CocktailDataset).recipes)) {
    throw new Error('配方資料的格式不正確');
  }
  if (
    !isPlainObject(catalog) ||
    !Array.isArray((catalog as IngredientCatalog).ingredients) ||
    !Array.isArray((catalog as IngredientCatalog).substitutions)
  ) {
    throw new Error('食材對照表的格式不正確');
  }

  const rawDataset = dataset as CocktailDataset;
  const hydratedDataset: CocktailDataset = {
    ...rawDataset,
    recipes: rawDataset.recipes.map((recipe) => hydrateRecipe(recipe)),
  };

  return { dataset: hydratedDataset, catalog: catalog as IngredientCatalog };
}
