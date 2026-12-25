export declare const SKIPPED_MEDIAPIPE_WASM_PREFIX: string;
export declare function isIncludedMediapipeWasmFile(name: string): boolean;
export declare function pruneStaleMediapipeWasmFiles(dstDir: string): string[];
export declare function syncMediapipeWasm(options?: {
  srcDir?: string;
  dstDir?: string;
  pkgPath?: string;
  stampPath?: string;
}): { synced: boolean; pruned: string[] };
