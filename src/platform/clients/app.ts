import { nativeOnly } from "./base";

export type AppDataEntry = { name: string; directory: boolean; sizeBytes: number };

export type AppCacheItem = {
  id: string;
  title: string;
  description: string;
  sizeBytes: number;
  count: number;
  cleanable: boolean;
};

export type AppCacheSummary = {
  cleanableBytes: number;
  protectedBytes: number;
  cleanableItems: AppCacheItem[];
  protectedItems: AppCacheItem[];
};

export type AppCacheClearResult = {
  clearedBytes: number;
  clearedItems: number;
  summary: AppCacheSummary;
};

export const appClient = {
  listDataDirectory(directory = ""): Promise<AppDataEntry[]> {
    return nativeOnly("list_app_data_directory", { directory });
  },
  dataPath(): Promise<string> {
    return nativeOnly("app_data_path");
  },
  isDevelopment(): Promise<boolean> {
    return nativeOnly("app_is_development");
  },
  openDataDirectory(): Promise<void> {
    return nativeOnly("open_app_data_directory");
  },
  cacheSummary(): Promise<AppCacheSummary> {
    return nativeOnly("app_cache_summary");
  },
  clearCache(itemIds?: string[]): Promise<AppCacheClearResult> {
    return nativeOnly("app_cache_clear", { itemIds: itemIds ?? null });
  },
  exitApp(): Promise<void> {
    return nativeOnly("app_exit");
  },
};
