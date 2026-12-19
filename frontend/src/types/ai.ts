import type * as C from './contracts';
export type SnapshotMetadata = C.RiskResponse['snapshot'];
export interface Analysis<T> { result: T; snapshot: SnapshotMetadata }
/** The backend cache is unknown internally; the inspected wire variants are explicit here. */
export interface WeatherAnalysis<T extends C.WeatherData | C.WeatherBatchData> extends Analysis<T> { backendCacheHit: boolean }
