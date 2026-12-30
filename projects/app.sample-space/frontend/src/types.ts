export interface Sample {
  id: string; name: string; path: string; duration: number; sampleRate: number; channels: number;
  rms: number; peak: number; brightness: number; zeroCrossingRate: number; x: number; y: number; analysisStatus: string; fingerprint?: string;
  character?: Character | null;
}
export interface Character {
  version: number;
  spectralFlatness: number | null; spectralFlux: number | null;
  spectralRolloff: number | null; spectralBandwidth: number | null;
  attackMs: number | null; crestFactor: number | null;
  pitchHz: number | null; pitchConfidence: number | null; periodicity: number | null;
}
export interface Library { samples: Sample[]; root: string; roots: string[]; errors: string[]; projection: string }
export interface FingerprintMatch { sampleId: string; name: string; offsetSeconds: number; votes: number }
export interface SimilarityMatch { sampleId: string; name: string; score: number }
export interface ClusterCenter { sampleId: string; name: string }
export interface ClusterResult { centers: ClusterCenter[]; assignments: { sampleId: string; centerId: string; similarity: number }[]; unassigned: { sampleId: string; reason: string }[] }
export interface ScanStatus { running: boolean; scanned: number; total: number; current: string; error: string }
export interface LearnedStatus { state: 'idle' | 'running' | 'cancelling' | 'cancelled' | 'complete' | 'error'; message: string; completed: number; total: number; errors: string[] }
export interface Backend {
  ChooseDirectory(): Promise<string>;
  ChooseAudio(): Promise<string>;
  MatchAudio(path: string): Promise<FingerprintMatch[]>;
  StartScanDirectory(path: string): Promise<void>;
  StartScanDirectories(paths: string[]): Promise<void>;
  GetScanStatus(): Promise<ScanStatus>;
  StartRescan(): Promise<void>;
  RemoveRoot(path: string): Promise<void>;
  GetLibrary(): Promise<Library>;
  ReadAudio(id: string): Promise<string>;
  StartLearnedAnalysis(): Promise<void>;
  CancelAnalysis(): Promise<void>;
  GetLearnedStatus(): Promise<LearnedStatus>;
  FindSimilar(id: string, limit: number): Promise<SimilarityMatch[]>;
  ClusterByCenters(centerIDs: string[], minSimilarity: number): Promise<ClusterResult>;
  ClusterByExampleGroups(groups: string[][], minSimilarity: number): Promise<ClusterResult>;
}
declare global { interface Window { go?: { main?: { App?: Backend } } } }
export const backend = () => window.go?.main?.App;
export const emptyLibrary: Library = { samples: [], root: '', roots: [], errors: [], projection: '' };
export const emptyScan: ScanStatus = { running: false, scanned: 0, total: 0, current: '', error: '' };
export const emptyLearned: LearnedStatus = { state: 'idle', message: '', completed: 0, total: 0, errors: [] };
