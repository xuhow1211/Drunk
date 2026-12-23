/**
 * 配方卡片。
 *
 * 有示意照片的配方以照片為卡片視覺（4:3、懶載入），
 * 無照片者以漸層色票代替（依調酒類型給不同色相），
 * 顯示中英文名、難度與風味標籤，並提供「一鍵加入我的手邊」按鈕。
 */
import { memo, useMemo } from 'react';
import { getRequiredIngredientIds } from '../lib/matching';
import {
  FLAVOR_LABELS,
  RECIPE_CATEGORY_LABELS,
  categoryGradient,
} from '../lib/format';
import { prefetchRecipeDrawer } from '../lib/routePrefetch';
import { useRecipeNav } from '../hooks/useRecipeNav';
import { DifficultyDots, PopularityMark, TagChip } from './Badges';
import { AddToOwnedButton } from './AddToOwnedButton';
import { GlassIcon } from './Icons';
import type { Recipe } from '../lib/types';

/** RecipeCard 的參數。 */
export interface RecipeCardProps {
  /** 要顯示的配方。 */
  recipe: Recipe;
  /** 進場動畫的延遲（毫秒）。 */
  delay?: number;
  /** 是否為首屏可見卡片（true 時停用 lazy，避免延後 LCP 圖片載入）。 */
  eager?: boolean;
}

/**
 * 配方卡片。
 *
 * 整張卡片是一個按鈕（點擊開啟配方詳情），
 * 「加入我的手邊」是另一顆獨立按鈕，因此卡片本身以 article 承載，
 * 避免在 button 內巢狀 button 的無效 HTML。
 *
 * @param props 元件參數
 */
export const RecipeCard = memo(function RecipeCard({
  recipe,
  delay = 0,
  eager = false,
}: RecipeCardProps) {
  const openRecipe = useRecipeNav();
  const categoryLabel = RECIPE_CATEGORY_LABELS[recipe.category];
  const requiredIds = useMemo(() => getRequiredIngredientIds(recipe), [recipe]);

  return (
    <article
      className="recipe-card-item panel panel-hover group animate-rise block w-full overflow-hidden text-left"
      style={{ animationDelay: `${delay}ms` }}
    >
      <button
        type="button"
        onClick={() => openRecipe(recipe)}
        onMouseEnter={prefetchRecipeDrawer}
        onFocus={prefetchRecipeDrawer}
        data-recipe-id={recipe.id}
        className="block w-full cursor-pointer text-left"
      >
        {recipe.photoUrl ? (
          /* 有實照：4:3 照片為卡片視覺，非首屏採懶載入降低流量壓力；
             容器先鋪低對比 placeholder 底（微光漸層），img 載入後蓋過；
             左下角疊放分類小徽章，讓照片卡與色塊卡的資訊一致 */
          <div className="relative overflow-hidden bg-night-800 bg-[linear-gradient(105deg,rgba(255,255,255,0.04)_30%,rgba(255,255,255,0.1)_50%,rgba(255,255,255,0.04)_70%)]">
            <img
              src={recipe.photoUrl}
              alt={`${recipe.nameZh} 示意照片`}
              width={400}
              height={300}
              loading={eager ? 'eager' : 'lazy'}
              fetchPriority={eager ? 'high' : undefined}
              decoding="async"
              className="aspect-[4/3] w-full object-cover transition-transform duration-500 group-hover:scale-[1.03]"
            />
            <span className="absolute bottom-2 left-3 flex items-center gap-1.5 rounded-full bg-night-900/70 px-2.5 py-1 text-xs font-semibold text-white/95 backdrop-blur-sm">
              <GlassIcon width={15} height={15} />
              {categoryLabel}
            </span>
            {/* 與無照片卡片一致：熱門標記在照片卡右上角 */}
            <span className="absolute right-3 top-3">
              <PopularityMark popularity={recipe.popularity} />
            </span>
          </div>
        ) : (
          /* 無實照：沿用漸層色塊與分類字樣 */
          <div
            className="relative flex h-24 items-end justify-between overflow-hidden px-4 pb-3"
            style={{ background: categoryGradient(recipe.category) }}
          >
            {/* 裝飾用的半透明圓形，模擬酒杯反光 */}
            <span
              aria-hidden="true"
              className="absolute -right-6 -top-10 h-28 w-28 rounded-full bg-white/20 blur-md transition-transform duration-500 group-hover:scale-125"
            />
            <span
              aria-hidden="true"
              className="absolute -bottom-12 left-6 h-20 w-20 rounded-full bg-black/25 blur-lg"
            />
            <span className="relative flex items-center gap-1.5 text-xs font-semibold text-white/95">
              <GlassIcon width={15} height={15} />
              {categoryLabel}
            </span>
            <span className="relative">
              <PopularityMark popularity={recipe.popularity} />
            </span>
          </div>
        )}

        <div className="p-3 sm:p-4">
          {/* 主資訊：酒名明確醒目 */}
          <h3 className="font-display text-lg font-bold leading-snug text-ink">{recipe.nameZh}</h3>
          {/* 輔助資訊：英文名降級為更小更淡的一行 */}
          <p className="mt-0.5 truncate text-[10px] uppercase tracking-wider text-ink-muted/80 sm:text-xs sm:tracking-wide sm:text-ink-muted">
            {recipe.nameEn}
          </p>
          {/* 來源小標：同名配方（如不同整理來源的同名雞尾酒）靠它區分 */}
          <p className="truncate text-[10px] text-ink-muted/70">{recipe.sourceSite ?? '社群配方'}</p>

          <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
            <DifficultyDots level={recipe.difficulty} showLabel />
          </div>

          {recipe.flavor.length > 0 ? (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {recipe.flavor.slice(0, 2).map((flavor) => (
                <TagChip key={flavor} className="border-white/10 bg-white/5">
                  {FLAVOR_LABELS[flavor] ?? flavor}
                </TagChip>
              ))}
            </div>
          ) : null}
        </div>
      </button>

      <div className="px-3 pb-3 sm:px-4 sm:pb-4">
        <AddToOwnedButton className="min-h-[44px] w-full justify-center" materialIds={requiredIds} />
      </div>
    </article>
  );
});
