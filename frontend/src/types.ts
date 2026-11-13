export interface Sample {
  id: string; name: string; path: string; duration: number; sampleRate: number; channels: number;
  rms: number; peak: number; brightness: number; zeroCrossingRate: number; x: number; y: number; analysisStatus: string;
}
export interface Library { samples: Sample[]; root: string; errors: string[]; projection: string }
export interface FingerprintMatch { sampleId: string; name: string; offsetSeconds: number; votes: number }
export interface Backend {
  ChooseDirectory(): Promise<string>;
  ChooseAudio(): Promise<string>;
  ChooseAnalysis(): Promise<string>;
  ExportAnalysisManifest(): Promise<void>;
  ImportAnalysis(path: string): Promise<Library>;
  MatchAudio(path: string): Promise<FingerprintMatch[]>;
  ScanDirectory(path: string): Promise<Library>;
  GetLibrary(): Promise<Library>;
  ReadAudio(id: string): Promise<string>;
}
declare global { interface Window { go?: { main?: { App?: Backend } } } }
export const backend = () => window.go?.main?.App;
export const emptyLibrary: Library = { samples: [], root: '', errors: [], projection: '' };
