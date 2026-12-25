/**
 * Advisory performance budget thresholds and per-pack baseline measurements.
 *
 * Kept as ESM under `scripts/` (rather than `config/*.json`) so the
 * single-character downloadable source archive (`config/sourceArchive.ts`)
 * automatically includes it alongside `scripts/check-perf-budget.mjs`.
 *
 * Baseline values captured across all 31 character packs (30 from
 * origin/main@ab483ce plus xiaoxiao) using mipmapped RGBA VRAM = round(sum(width * height * 4 * 4 / 3)).
 */

const MiB = 1024 * 1024;

/** Hard limit on any single part texture dimension (width or height, px). */
export const MAX_PART_DIM_HARD = 2048;

/** Advisory warning threshold for a single pack's mipmapped GPU VRAM. */
export const PACK_VRAM_WARN_BYTES = 48 * MiB;

/** Hard limit for a single pack's mipmapped GPU VRAM. */
export const PACK_VRAM_HARD_BYTES = 128 * MiB;

/**
 * Advisory warning threshold for the sum of the top-2 packs' mipmapped VRAM,
 * matching `MAX_RIG_CACHE = 2` in `banana-live2d-player`'s `webglRenderer.ts`.
 */
export const TOP2_VRAM_WARN_BYTES = 160 * MiB;

/** Advisory warning ratio (+10%) vs recorded pack baseline pngBytes / vramMipBytes. */
export const PACK_GROWTH_WARN_RATIO = 1.10;

/**
 * Baseline metrics per character pack (31 packs).
 * @type {Record<string, { partCount: number, maxDim: number, pngBytes: number, vramMipBytes: number }>}
 */
export const PACK_BASELINES = {
  'seria': { partCount: 84, maxDim: 1286, pngBytes: 5792110, vramMipBytes: 81184992 },
  'ai-gpt': { partCount: 41, maxDim: 1673, pngBytes: 4261545, vramMipBytes: 37748037 },
  'ai-grok': { partCount: 41, maxDim: 2048, pngBytes: 4435833, vramMipBytes: 37533280 },
  'ai-claude': { partCount: 41, maxDim: 2048, pngBytes: 5991409, vramMipBytes: 37532752 },
  'ai-hunyuan': { partCount: 41, maxDim: 2040, pngBytes: 4723282, vramMipBytes: 37224251 },
  'ai-mistral': { partCount: 40, maxDim: 2048, pngBytes: 5343037, vramMipBytes: 37223328 },
  'ai-kimi': { partCount: 41, maxDim: 2048, pngBytes: 5442023, vramMipBytes: 37220459 },
  'ai-gemini': { partCount: 39, maxDim: 1507, pngBytes: 4550474, vramMipBytes: 36874784 },
  'ai-deepseek-memo': { partCount: 40, maxDim: 2048, pngBytes: 4689100, vramMipBytes: 34151573 },
  'ai-llama': { partCount: 39, maxDim: 2048, pngBytes: 4312262, vramMipBytes: 33871189 },
  'ai-deepseek': { partCount: 39, maxDim: 2048, pngBytes: 4410386, vramMipBytes: 33359184 },
  'ai-minimax': { partCount: 41, maxDim: 2048, pngBytes: 4396399, vramMipBytes: 33259189 },
  'ai-deepseek-mini': { partCount: 39, maxDim: 2048, pngBytes: 4682129, vramMipBytes: 33132037 },
  'ai-glm': { partCount: 40, maxDim: 2048, pngBytes: 4880376, vramMipBytes: 31979301 },
  'xiaoxiao': { partCount: 53, maxDim: 1888, pngBytes: 2550780, vramMipBytes: 30661845 },
  'ai-llama-cozy': { partCount: 39, maxDim: 2048, pngBytes: 4225246, vramMipBytes: 30058693 },
  'ai-mimo': { partCount: 39, maxDim: 1911, pngBytes: 3407527, vramMipBytes: 29552672 },
  'ai-claude-work': { partCount: 44, maxDim: 2048, pngBytes: 3789928, vramMipBytes: 29381312 },
  'ai-seed': { partCount: 41, maxDim: 2048, pngBytes: 3460237, vramMipBytes: 28128789 },
  'langcore': { partCount: 47, maxDim: 824, pngBytes: 2537912, vramMipBytes: 24573845 },
  'dafeiyu': { partCount: 55, maxDim: 883, pngBytes: 1718617, vramMipBytes: 9512517 },
  'lunahsin': { partCount: 49, maxDim: 826, pngBytes: 1647912, vramMipBytes: 9045680 },
  'idunn': { partCount: 48, maxDim: 933, pngBytes: 1389972, vramMipBytes: 8459637 },
  'sori': { partCount: 46, maxDim: 798, pngBytes: 1439020, vramMipBytes: 8183968 },
  'xiongmaoren': { partCount: 27, maxDim: 537, pngBytes: 1102023, vramMipBytes: 5340117 },
  'yukishi': { partCount: 41, maxDim: 814, pngBytes: 1238099, vramMipBytes: 5286544 },
  'murasame': { partCount: 51, maxDim: 864, pngBytes: 309349, vramMipBytes: 4913621 },
  'lana': { partCount: 44, maxDim: 977, pngBytes: 782766, vramMipBytes: 3798043 },
  'nukoruku': { partCount: 44, maxDim: 856, pngBytes: 487749, vramMipBytes: 3104837 },
  'moling': { partCount: 47, maxDim: 846, pngBytes: 418309, vramMipBytes: 3030811 },
  'kuroha': { partCount: 38, maxDim: 800, pngBytes: 367600, vramMipBytes: 2369963 },
};

export const DEFAULT_PERF_BUDGET_CONFIG = {
  MAX_PART_DIM_HARD,
  PACK_VRAM_WARN_BYTES,
  PACK_VRAM_HARD_BYTES,
  TOP2_VRAM_WARN_BYTES,
  PACK_GROWTH_WARN_RATIO,
  PACK_BASELINES,
};
