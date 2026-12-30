import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Map, axisLabels } from './Map';
import type { Axis } from './Map';
import { dimensionLabels, dimensions, measure, seededMix } from './dimensions';
import type { Dimension, SeedMix } from './dimensions';
import { Waveform } from './Waveform';
import { FolderQueue } from './FolderQueue';
import { RangeFilter } from './RangeFilter';
import { rangeMaximum, within } from './filterRange';
import { fitGroupMix } from './groupMix';
import { applyGroupOverrides, remapGroupOverrides } from './groupAssignments';
import type { GroupOverrides } from './groupAssignments';
import type { GroupMixResult } from './groupMix';
import './similar-filter.css';
import { backend, emptyLearned, emptyLibrary, emptyScan } from './types';
import type { ClusterResult, FingerprintMatch, LearnedStatus, Library, Sample, ScanStatus, SimilarityMatch } from './types';

type ColorMode = Dimension | 'cluster';
type FittedMap = Extract<GroupMixResult, { ok: true }> & { source: string; kind: 'similar' | 'groups'; signature: string; previousX: Axis; previousY: Axis };
const clusterColor = (index: number) => `hsl(${Math.round((196 + index * 137.508) % 360)} 80% 68%)`;
function saved(key: string, fallback: string) { try { return localStorage.getItem(`sample-space.${key}`) ?? fallback; } catch { return fallback; } }
function save(key: string, value: string) { try { localStorage.setItem(`sample-space.${key}`, value); } catch { /* Storage can be unavailable. */ } }
function savedExampleGroups(): string[][] {
  try {
    const parsed: unknown = JSON.parse(saved('example-groups', '[]'));
    if (!Array.isArray(parsed)) return [];
    const used = new Set<string>();
    return parsed.filter(Array.isArray).map(group => group.filter((id: unknown): id is string => { if (typeof id !== 'string' || !id || used.has(id)) return false; used.add(id); return true; })).filter(group => group.length > 0);
  } catch { return []; }
}
function savedGroupOverrides(): GroupOverrides {
  try {
    const data: unknown = JSON.parse(saved('group-overrides', '{}'));
    if (!data || typeof data !== 'object' || Array.isArray(data)) return {};
    return Object.fromEntries(Object.entries(data).filter(([id, group]) => id && (group === null || typeof group === 'string' && group.length > 0)));
  } catch { return {}; }
}
function savedFitted(): FittedMap | null {
  try {
    const data = JSON.parse(saved('fitted-map', 'null'));
    if (!data || !['similar', 'groups'].includes(data.kind) || typeof data.source !== 'string' || typeof data.signature !== 'string' || !(data.previousX in axisLabels) || !(data.previousY in axisLabels)) return null;
    const fromParts = (parts: SeedMix['parts']): SeedMix | null => {
      if (!Array.isArray(parts) || !parts.length || parts.some(p => !p || !dimensions.includes(p.key) || !Number.isFinite(p.min) || !Number.isFinite(p.max) || p.max <= p.min || !Number.isFinite(p.weight))) return null;
      const scale = parts.reduce((sum, p) => sum + Math.abs(p.weight), 0); if (!scale) return null;
      return { parts, evaluate(sample) { let sum = 0; for (const part of parts) { const value = measure(sample, part.key); if (value === null) return null; sum += (value - part.min) / (part.max - part.min) * part.weight; } return sum / scale; } };
    };
    const x = fromParts(data.x), y = fromParts(data.y); if (!x || !y) return null;
    if (!Number.isFinite(data.samplesUsed) || !Number.isFinite(data.groupsUsed)) return null;
    return { ok: true, x, y, source: data.source, kind: data.kind, signature: data.signature, previousX: data.previousX, previousY: data.previousY, samplesUsed: data.samplesUsed, groupsUsed: data.groupsUsed, dimensions: [], score: 0 };
  } catch { return null; }
}
type Filters = { text: string; folder: string; format: string; channels: string; minDuration: string; maxDuration: string; minBrightness: string; maxBrightness: string; minLevel: string; maxLevel: string; minRate: string; maxRate: string };
const initialFilters: Filters = { text: '', folder: '', format: '', channels: '', minDuration: '', maxDuration: '', minBrightness: '', maxBrightness: '', minLevel: '', maxLevel: '', minRate: '', maxRate: '' };
const durationText = (duration: number) => duration < 1 ? `${Math.round(duration * 1000)} ms` : `${duration.toFixed(2)} s`;
const percent = (value: number) => `${Math.round(value * 100)}%`;
const levelText = (value: number) => value > 0 && value < 0.01 ? '<1%' : percent(value);
const sampleRateText = (value: number) => `${Number((value / 1000).toFixed(3))} kHz`;
const mixDescription = (mix: SeedMix) => { const total = mix.parts.reduce((sum, part) => sum + Math.abs(part.weight), 0); return [...mix.parts].sort((a, b) => Math.abs(b.weight) - Math.abs(a.weight)).map(part => `${dimensionLabels[part.key]} ${part.weight < 0 ? '−' : '+'}${Math.round(Math.abs(part.weight) / total * 100)}%`).join(' · '); };
const normalizedLibrary = (value: Library): Library => ({ ...emptyLibrary, ...value, roots: value.roots ?? (value.root ? [value.root] : []), samples: value.samples ?? [], errors: value.errors ?? [] });
export default function App() {
  const [library, setLibrary] = useState<Library>(emptyLibrary);
  const [scan, setScan] = useState<ScanStatus>(emptyScan);
  const [learned, setLearned] = useState<LearnedStatus>(emptyLearned);
  const [filters, setFilters] = useState<Filters>(initialFilters);
  const [colorMode, setColorMode] = useState<ColorMode>(() => savedExampleGroups().length ? 'cluster' : 'brightness');
  const [xAxis, setXAxis] = useState<Axis>(() => { const v = saved('x-axis', 'projection-x'); return v in axisLabels && (!v.startsWith('fitted-') || savedFitted()) ? v as Axis : 'projection-x'; });
  const [yAxis, setYAxis] = useState<Axis>(() => { const v = saved('y-axis', 'projection-y'); return v in axisLabels && (!v.startsWith('fitted-') || savedFitted()) ? v as Axis : 'projection-y'; });
  const [fitted, setFitted] = useState<FittedMap | null>(savedFitted);
  const [seed, setSeed] = useState(() => saved('seed', '1'));
  const [exampleGroups, setExampleGroups] = useState<string[][]>(savedExampleGroups);
  const centers = useMemo(() => exampleGroups.map(group => group[0]), [exampleGroups]);
  const exampleIds = useMemo(() => exampleGroups.flat(), [exampleGroups]);
  const [expandedCenters, setExpandedCenters] = useState<string[]>([]);
  const [groupOverrides, setGroupOverrides] = useState<GroupOverrides>(savedGroupOverrides);
  const [targetGroup, setTargetGroup] = useState('');
  const [cutoff, setCutoff] = useState('75');
  const [automaticClusters, setClusters] = useState<ClusterResult | null>(null);
  const clusters = useMemo(() => applyGroupOverrides(automaticClusters, exampleGroups, groupOverrides, library.samples.map(sample => sample.id)), [automaticClusters, exampleGroups, groupOverrides, library.samples]);
  const [clusterError, setClusterError] = useState('');
  const [panel, setPanel] = useState<'pool' | 'folders'>('pool');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [centersOpen, setCentersOpen] = useState(false);
  const [mixOpen, setMixOpen] = useState(false);
  const [folderQueueOpen, setFolderQueueOpen] = useState(false);
  const [selectedId, setSelectedId] = useState<string>();
  const [message, setMessage] = useState('');
  const [playing, setPlaying] = useState(false);
  const [loadingAudio, setLoadingAudio] = useState(false);
  const [matches, setMatches] = useState<FingerprintMatch[] | null>(null);
  const [matching, setMatching] = useState(false);
  const [similar, setSimilar] = useState<SimilarityMatch[] | null>(null);
  const [similarTo, setSimilarTo] = useState('');
  const [similarSource, setSimilarSource] = useState('');
  const [similarLimit, setSimilarLimit] = useState(50);
  const [similarBusy, setSimilarBusy] = useState(false);
  const [page, setPage] = useState(100);
  const audio = useRef<HTMLAudioElement>(null);
  const poolContent = useRef<HTMLDivElement>(null);
  const resultHeading = useRef<HTMLDivElement>(null);
  const loadedAudioId = useRef('');
  const currentSelection = useRef('');
  const audioRequest = useRef(0);
  const similarRequest = useRef(0);
  const operation = useRef({ scan: false, learned: false });
  const selected = library.samples.find(sample => sample.id === selectedId);
  useEffect(() => { save('x-axis', xAxis); save('y-axis', yAxis); save('seed', seed); }, [xAxis, yAxis, seed]);
  useEffect(() => { if (fitted) save('fitted-map', JSON.stringify({ ...fitted, x: fitted.x.parts, y: fitted.y.parts })); }, [fitted]);
  useEffect(() => { save('example-groups', JSON.stringify(exampleGroups)); }, [exampleGroups]);
  useEffect(() => { save('group-overrides', JSON.stringify(groupOverrides)); }, [groupOverrides]);
  useEffect(() => { if (!centers.includes(targetGroup)) setTargetGroup(centers[0] ?? ''); }, [centers, targetGroup]);
  const refreshLibrary = useCallback(async () => { const api = backend(); if (api) setLibrary(normalizedLibrary(await api.GetLibrary())); }, []);
  useEffect(() => {
    let live = true;
    let firstPoll = true;
    const poll = async () => {
      const api = backend(); if (!api) return;
      try {
        const [nextScan, nextLearned] = await Promise.all([api.GetScanStatus(), api.GetLearnedStatus()]);
        if (!live) return;
        setScan(nextScan); setLearned(nextLearned);
        const analysisRunning = nextLearned.state === 'running' || nextLearned.state === 'cancelling';
        const finished = firstPoll || (operation.current.scan && !nextScan.running) || (operation.current.learned && !analysisRunning);
        firstPoll = false;
        operation.current = { scan: nextScan.running, learned: analysisRunning };
        if (finished) await refreshLibrary();
      } catch (error) { if (live) setMessage(`Could not check background jobs: ${String(error)}`); }
    };
    void poll(); const timer = window.setInterval(poll, 1200);
    return () => { live = false; window.clearInterval(timer); };
  }, [refreshLibrary]);
  useEffect(() => { if (matches !== null) { poolContent.current?.scrollTo(0, 0); resultHeading.current?.focus(); } }, [matches]);
  const update = (key: keyof Filters, value: string) => { setFilters(current => ({ ...current, [key]: value })); setPage(100); };
  const analysisRunning = learned.state === 'running' || learned.state === 'cancelling';
  const busy = scan.running || analysisRunning;
  const rangeDomains = useMemo(() => ({
    length: rangeMaximum(library.samples.map(sample => sample.duration), 0),
    volume: rangeMaximum(library.samples.map(sample => sample.rms * 100), 100),
    brightness: rangeMaximum(library.samples.map(sample => sample.brightness * 100), 100),
    rate: rangeMaximum(library.samples.map(sample => sample.sampleRate), 0),
  }), [library.samples]);
  const similarIds = useMemo(() => similar === null ? null : new Set([similarSource, ...similar.slice(0, similarLimit).map(item => item.sampleId)]), [similar, similarSource, similarLimit]);
  const similarityRank = useMemo(() => similar === null ? null : new globalThis.Map([[similarSource, -1] as [string, number], ...similar.map((item, index): [string, number] => [item.sampleId, index])]), [similar, similarSource]);
  const visible = useMemo(() => {
    const term = filters.text.trim().toLocaleLowerCase();
    const result = library.samples.filter(sample => {
      const name = sample.path.toLocaleLowerCase();
      const extension = sample.name.split('.').pop()?.toLowerCase() ?? '';
      return (!similarIds || similarIds.has(sample.id)) && (!term || name.includes(term)) && (!filters.folder || sample.path.startsWith(filters.folder.endsWith('/') ? filters.folder : `${filters.folder}/`)) && (!filters.format || extension === filters.format) && (!filters.channels || (filters.channels === 'mono' ? sample.channels === 1 : sample.channels > 1)) && within(sample.duration, filters.minDuration, filters.maxDuration) && within(sample.brightness * 100, filters.minBrightness, filters.maxBrightness) && within(sample.rms * 100, filters.minLevel, filters.maxLevel) && within(sample.sampleRate, filters.minRate, filters.maxRate);
    });
    if (similarityRank) result.sort((a, b) => (similarityRank.get(a.id) ?? Infinity) - (similarityRank.get(b.id) ?? Infinity));
    return result;
  }, [library.samples, filters, similarIds, similarityRank]);
  const colorRange = useMemo(() => {
    if (colorMode === 'cluster') return [0, 1];
    let min = Infinity, max = -Infinity;
    for (const sample of library.samples) { const value = measure(sample, colorMode); if (value !== null) { min = Math.min(min, value); max = Math.max(max, value); } }
    return Number.isFinite(min) ? [min, max] : [0, 1];
  }, [library.samples, colorMode]);
  const assignments = useMemo(() => new globalThis.Map((clusters?.assignments ?? []).map(a => [a.sampleId, a])), [clusters]);
  const missingColor = colorMode !== 'cluster' && visible.some(s => measure(s, colorMode) === null);
  const colorFor = useCallback((sample: Sample) => {
    if (colorMode === 'cluster') { const assignment = assignments.get(sample.id); const index = assignment ? centers.indexOf(assignment.centerId) : -1; return index >= 0 ? clusterColor(index) : '#67717f'; }
    const value = measure(sample, colorMode);
    if (value === null) return '#67717f';
    const n = colorRange[1] === colorRange[0] ? .5 : (value - colorRange[0]) / (colorRange[1] - colorRange[0]);
    return `hsl(${Math.round(206 - Math.max(0, Math.min(1, n)) * 190)} 88% 53%)`;
  }, [colorMode, colorRange, assignments, centers]);
  const radiusFor = useCallback((sample: Sample) => {
    if (colorMode !== 'cluster') return 4.5;
    const assignment = assignments.get(sample.id);
    if (!assignment) return 3.5;
    if (groupOverrides[sample.id] === assignment.centerId) return 6;
    const threshold = Math.max(0, Math.min(1, Number(cutoff) / 100 || 0));
    const strength = threshold >= 1 ? 1 : Math.max(0, Math.min(1, (assignment.similarity - threshold) / (1 - threshold)));
    return 4 + strength * 5;
  }, [colorMode, assignments, cutoff, groupOverrides]);
  const mixedX = useMemo(() => seededMix(library.samples, seed, 'x'), [library.samples, seed]);
  const mixedY = useMemo(() => seededMix(library.samples, seed, 'y'), [library.samples, seed]);
  const axisHasValue = (s: Sample, axis: Axis) => axis === 'projection-x' ? Number.isFinite(s.x) : axis === 'projection-y' ? Number.isFinite(s.y) : axis === 'seeded-x' ? mixedX.evaluate(s) !== null : axis === 'seeded-y' ? mixedY.evaluate(s) !== null : axis === 'fitted-x' ? fitted?.x.evaluate(s) != null : axis === 'fitted-y' ? fitted?.y.evaluate(s) != null : measure(s, axis) !== null;
  const unplotted = library.samples.filter(s => !axisHasValue(s, xAxis) || !axisHasValue(s, yAxis)).length;
  const catalogKey = library.samples.map(s => `${s.id}:${s.fingerprint ?? ''}`).sort().join('|');
  useEffect(() => {
    let live = true;
    if (!centers.length) { setClusters(null); setClusterError(''); return () => { live = false; }; }
    const api = backend();
    const threshold = Number(cutoff);
    if (!api || !Number.isFinite(threshold) || threshold < 0 || threshold > 100) { setClusters(null); setClusterError('Choose a cutoff from 0 to 100%.'); return () => { live = false; }; }
    setClusters(null);
    api.ClusterByExampleGroups(exampleGroups, threshold / 100).then(result => { if (live) { setClusters(result); setClusterError(''); } }).catch(error => { if (live) { setClusters(null); setClusterError(String(error)); } });
    return () => { live = false; };
  }, [exampleGroups, cutoff, catalogKey, learned.state]);
  const select = (sample: Sample) => { audioRequest.current++; currentSelection.current = sample.id; audio.current?.pause(); setLoadingAudio(false); setPlaying(false); setSelectedId(sample.id); };
  const importFolder = () => { if (!backend()) { setMessage('Open Sample Space as a desktop app to add folders.'); return; } setFolderQueueOpen(true); };
  const foldersStarted = () => { setFolderQueueOpen(false); setMessage(''); setScan(current => ({ ...current, running: true })); operation.current.scan = true; };
  const rescan = async () => { try { const api = backend(); if (!api) throw new Error('Desktop backend unavailable'); setMessage(''); await api.StartRescan(); setScan(current => ({ ...current, running: true })); operation.current.scan = true; } catch (error) { setMessage(`Could not rescan folders: ${String(error)}`); } };
  const removeRoot = async (path: string) => { try { const api = backend(); if (!api) throw new Error('Desktop backend unavailable'); await api.RemoveRoot(path); await refreshLibrary(); if (filters.folder === path) update('folder', ''); } catch (error) { setMessage(`Could not remove folder: ${String(error)}`); } };
  const analyze = async () => { try { const api = backend(); if (!api) throw new Error('Desktop backend unavailable'); setMessage(''); await api.StartLearnedAnalysis(); setLearned({ ...emptyLearned, state: 'running', message: 'Starting analysis…' }); operation.current.learned = true; } catch (error) { setMessage(`Could not start learned analysis: ${String(error)}`); } };
  const cancelAnalysis = async () => {
    try { const api = backend(); if (!api) throw new Error('Desktop backend unavailable'); setMessage(''); await api.CancelAnalysis(); setLearned(current => ({ ...current, state: 'cancelling', message: 'Stopping analysis…', errors: [] })); }
    catch (error) { setMessage(`Could not stop analysis: ${String(error)}`); }
  };
  const findRecording = async () => {
    const api = backend(); if (!api) { setMessage('Matching requires the desktop app.'); return; }
    try { const path = await api.ChooseAudio(); if (!path) return; setMatching(true); setMatches(null); setMessage(''); setMatches((await api.MatchAudio(path)) ?? []); setPanel('pool'); } catch (error) { setMessage(`Could not match recording: ${String(error)}`); } finally { setMatching(false); }
  };
  const findSimilar = async () => {
    const api = backend(); if (!api || !selected) return;
    const request = ++similarRequest.current;
    try { setSimilarBusy(true); setMessage(''); const results = await api.FindSimilar(selected.id, 200); if (request !== similarRequest.current) return; setSimilar(results ?? []); setSimilarSource(selected.id); setSimilarLimit(50); setMatches(null); setSimilarTo(selected.name); setPage(100); setPanel('pool'); } catch (error) { if (request === similarRequest.current) setMessage(`Could not find similar sounds: ${String(error)}`); } finally { if (request === similarRequest.current) setSimilarBusy(false); }
  };
  const clearSimilar = () => { similarRequest.current++; setSimilar(null); setSimilarBusy(false); };
  const toggleAudio = async () => {
    if (!selected || !audio.current) return;
    if (!audio.current.paused) { audio.current.pause(); return; }
    const request = ++audioRequest.current;
    try {
      const api = backend(); if (!api) throw new Error('Audio playback requires the desktop app.');
      setLoadingAudio(true);
      if (loadedAudioId.current !== selected.id) {
        const source = await api.ReadAudio(selected.id);
        if (audioRequest.current !== request || currentSelection.current !== selected.id || !audio.current) return;
        audio.current.src = source; loadedAudioId.current = selected.id;
      }
      if (audioRequest.current === request && audio.current) await audio.current.play();
    } catch (error) { if (audioRequest.current === request) setMessage(`Could not play sample: ${String(error)}`); }
    finally { if (audioRequest.current === request) setLoadingAudio(false); }
  };
  const audition = async (sample: Sample) => {
    // Selection invalidates any older in-flight read before starting this one.
    select(sample);
    const request = ++audioRequest.current;
    try {
      const api = backend(); if (!api) throw new Error('Audio playback requires the desktop app.');
      setLoadingAudio(true);
      if (loadedAudioId.current !== sample.id) {
        const source = await api.ReadAudio(sample.id);
        if (audioRequest.current !== request || currentSelection.current !== sample.id || !audio.current) return;
        audio.current.src = source; loadedAudioId.current = sample.id;
      }
      if (audioRequest.current === request && audio.current) {
        audio.current.currentTime = 0;
        await audio.current.play();
      }
    } catch (error) { if (audioRequest.current === request) setMessage(`Could not play sample: ${String(error)}`); }
    finally { if (audioRequest.current === request) setLoadingAudio(false); }
  };
  const addCenter = () => {
    if (!selected || exampleIds.includes(selected.id)) return;
    setExampleGroups(current => [...current, [selected.id]]);
    setTargetGroup(selected.id);
    setGroupOverrides(current => { const next = { ...current }; delete next[selected.id]; return next; });
    setColorMode('cluster'); setPanel('pool');
  };
  const addExample = (groupIndex: number) => {
    if (!selected || exampleIds.includes(selected.id)) return;
    setExampleGroups(current => current.map((group, i) => i === groupIndex ? [...group, selected.id] : group));
    setGroupOverrides(current => { const next = { ...current }; delete next[selected.id]; return next; });
  };
  const clearCenters = () => { setExampleGroups([]); setGroupOverrides({}); setTargetGroup(''); setClusters(null); setColorMode('brightness'); };
  const removeCenter = (id: string) => {
    if (centers.length === 1 && centers[0] === id) { clearCenters(); return; }
    setExampleGroups(current => current.filter(group => group[0] !== id));
    setGroupOverrides(current => remapGroupOverrides(current, id));
  };
  const removeExample = (groupIndex: number, sampleId: string) => {
    const group = exampleGroups[groupIndex];
    if (group.length === 1) { removeCenter(group[0]); return; }
    if (group[0] === sampleId) { setGroupOverrides(current => remapGroupOverrides(current, sampleId, group[1])); setTargetGroup(current => current === sampleId ? group[1] : current); }
    setExampleGroups(current => current.map((items, i) => i === groupIndex ? items.filter(id => id !== sampleId) : items));
  };
  const selectedAssignment = selected ? assignments.get(selected.id) : undefined;
  const selectedIsExample = selected ? exampleIds.includes(selected.id) : false;
  const selectedIsManual = selected ? Object.prototype.hasOwnProperty.call(groupOverrides, selected.id) : false;
  const setSelectedGroup = (group: string | null | undefined) => {
    if (!selected || selectedIsExample) return;
    setGroupOverrides(current => { const next = { ...current }; if (group === undefined) delete next[selected.id]; else next[selected.id] = group; return next; });
  };
  const randomizeSeed = () => {
    const bytes = new Uint32Array(1);
    if (globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(bytes); else bytes[0] = Date.now() >>> 0;
    setSeed(String(bytes[0])); setXAxis('seeded-x'); setYAxis('seeded-y');
  };
  const signature = (groups: string[][]) => groups.map(group => [...group].sort().join(',')).sort().join('|');
  const exampleFitGroups = centers.map(id => (clusters?.assignments ?? []).filter(a => a.centerId === id).map(a => a.sampleId));
  const fitMap = (groups: string[][], source: string, kind: 'similar' | 'groups') => {
    const result = fitGroupMix(library.samples, groups);
    if (!result.ok) { setMessage(`Could not fit group mix: ${result.reason}`); return; }
    setFitted({ ...result, source, kind, signature: signature(groups), previousX: xAxis.startsWith('fitted-') ? fitted?.previousX ?? 'projection-x' : xAxis, previousY: yAxis.startsWith('fitted-') ? fitted?.previousY ?? 'projection-y' : yAxis }); setXAxis('fitted-x'); setYAxis('fitted-y'); setMessage('');
  };
  const fitSimilar = () => fitMap([visible.map(sample => sample.id)], `Similar to ${similarTo}`, 'similar');
  const fitExamples = () => fitMap(exampleFitGroups, 'Example groups', 'groups');
  const fitStale = !!fitted && (fitted.kind === 'similar' ? !similar || signature([visible.map(sample => sample.id)]) !== fitted.signature : !clusters || signature(exampleFitGroups) !== fitted.signature);
  const axisOptions = (Object.keys(axisLabels) as Axis[]).filter(axis => fitted || !axis.startsWith('fitted-')).map(axis => <option key={axis} value={axis}>{axisLabels[axis]}</option>);
  const similarControl = similar !== null && <div className="similar-filter"><div><strong title={similarTo}>Similar to {similarTo}</strong><button className="text-button" onClick={clearSimilar}>Clear</button></div>{similar.length ? <><label>Nearest {Math.min(similarLimit, similar.length)} <input type="range" min="1" max={similar.length} value={Math.min(similarLimit, similar.length)} onChange={e => { setSimilarLimit(Number(e.target.value)); setPage(100); }} aria-label="Number of nearest sounds"/></label><button className="fit-map-button" onClick={fitSimilar} disabled={visible.length < 2}>Fit map to these sounds</button></> : <small>No similar sounds found</small>}</div>;
  return <main className="app">
    <header className="topbar">
      <div className="axis-control"><label htmlFor="axis-x">X</label><select id="axis-x" value={xAxis} onChange={e => setXAxis(e.target.value as Axis)}>{axisOptions}</select></div>
      <div className="axis-control"><label htmlFor="axis-y">Y</label><select id="axis-y" value={yAxis} onChange={e => setYAxis(e.target.value as Axis)}>{axisOptions}</select></div>
      <div className="axis-control color-control"><label htmlFor="color">COLOR</label><select id="color" value={colorMode} onChange={e => setColorMode(e.target.value as ColorMode)}>{dimensions.map(d => <option key={d} value={d}>{dimensionLabels[d]}</option>)}{centers.length > 0 && <option value="cluster">Nearest example</option>}</select></div>
      <div className="top-count"><strong>{visible.length.toLocaleString()}</strong><span> / {library.samples.length.toLocaleString()} samples</span></div>
      <div className="top-actions"><button onClick={importFolder} disabled={busy}>Add folders</button><button onClick={rescan} disabled={busy || !library.roots.length}>Rescan</button><button onClick={findRecording} disabled={matching || busy || !library.samples.length}>{matching ? 'Matching…' : 'Match recording'}</button></div>
    </header>
    <div className="workspace">
      <section className="map-stage" aria-label="Sound map">
        <Map samples={library.samples} matchedSamples={visible} domainSamples={library.samples} selected={selectedId} onSelect={select} onAudition={audition} color={colorFor} radius={radiusFor} xAxis={xAxis} yAxis={yAxis} seed={seed} centers={exampleIds} fitted={fitted ?? undefined}/>
        <div className="map-info"><span title="Projection axes are approximate; measured axes reflect actual audio descriptors">{library.projection || 'MEASURED DESCRIPTORS'}{unplotted > 0 && ` · ${unplotted} not plotted: missing axis values`}{visible.length < library.samples.length && ' · Small, dim points are filtered out'}</span><div>{colorMode === 'cluster' ? <span>Groups · auto: larger = more similar · manual: fixed size · gray = unassigned</span> : <><span>{dimensionLabels[colorMode]}</span><small>low</small><span className="spectrum"/><small>high</small>{missingColor && <small> · gray = unavailable</small>}</>}</div></div>
        <div className="seed-controls"><button className="mix-toggle" aria-expanded={mixOpen} onClick={() => setMixOpen(open => !open)}>✣ &nbsp;Random mix</button>{mixOpen && <><label>Seed <input aria-label="Random mix seed" value={seed} onChange={e => setSeed(e.target.value)} /></label><button onClick={() => { setXAxis('seeded-x'); setYAxis('seeded-y'); }}>Mix dimensions</button><button onClick={randomizeSeed} title="Generate a new seed and show its mix">New seed</button>{(xAxis.startsWith('seeded-') || yAxis.startsWith('seeded-')) && <small title="The same seed and library reproduce the same weighted combinations. Sounds missing a required measurement are not plotted.">X: {mixedX.parts.map(p => dimensionLabels[p.key]).join(', ') || 'not enough data'} · Y: {mixedY.parts.map(p => dimensionLabels[p.key]).join(', ') || 'not enough data'}</small>}</>}</div>
        {fitted && (xAxis.startsWith('fitted-') || yAxis.startsWith('fitted-')) && <div className="fitted-map-info"><strong>{fitted.source}</strong><span>{fitted.samplesUsed} sounds · {fitted.groupsUsed} {fitted.groupsUsed === 1 ? 'group' : 'groups'}</span><small>{fitStale ? 'Selection changed since fitting. Refit to update this view.' : 'Approximate fit using measured dimensions available for all sounds.'}</small><small>X: {mixDescription(fitted.x)}</small><small>Y: {mixDescription(fitted.y)}</small><button onClick={() => { setXAxis(fitted.previousX); setYAxis(fitted.previousY); }}>Return to previous axes</button></div>}
      </section>
      <aside className="pool-panel" aria-label="Sample library">
        <label className="search"><input value={filters.text} onChange={e => update('text', e.target.value)} placeholder="Search sounds…" aria-label="Search name or path"/></label>
        <div className="pool-tabs"><button className={panel === 'folders' ? 'active' : ''} onClick={() => setPanel('folders')}>FOLDERS <span>{library.roots.length}</span></button><button className={panel === 'pool' ? 'active' : ''} onClick={() => setPanel('pool')}>POOL <span>{visible.length}</span></button><button className="tab-right" onClick={analyze} disabled={busy || library.samples.length < 3} title="Rebuild learned sound map">Re-analyze</button></div>
        <section className={`center-panel${centersOpen ? ' open' : ''}`} aria-label="Find sounds from examples">
          <div className="center-heading"><button className="center-toggle" aria-expanded={centersOpen} onClick={() => setCentersOpen(open => !open)}><span>Example groups <b>{centers.length}</b></span><span>{centersOpen ? "−" : "+"}</span></button></div>
          {centersOpen && <><div className="center-actions"><button onClick={addCenter} disabled={!selected || exampleIds.includes(selected.id) || busy}>+ New group from selected</button>{centers.length > 0 && <button className="text-button" onClick={clearCenters}>Clear groups</button>}</div>{!selected && centers.length === 0 && <p>Select a sound to create a group of similar sounds.</p>}</>}
          {centersOpen && centers.length > 0 && <><label>Minimum similarity <input type="number" min="0" max="100" value={cutoff} onChange={e => setCutoff(e.target.value)} aria-label="Minimum similarity percent"/> %</label><p>Sounds match the closest example automatically. Manual assignments stay in the chosen group; removed sounds stay unassigned until reset.</p><div className="group-picker"><label htmlFor="target-group">Group for selected sound</label><select id="target-group" value={targetGroup} onChange={e => setTargetGroup(e.target.value)}>{centers.map((id, index) => <option value={id} key={id}>{index + 1}. {library.samples.find(sample => sample.id === id)?.name ?? id}</option>)}</select>
          <small>{!selected ? 'Select a sound in the pool or map.' : selectedIsExample ? 'This sound is an example. Remove it from Examples to change its group.' : selectedAssignment ? `${selected.name}: ${library.samples.find(sample => sample.id === selectedAssignment.centerId)?.name ?? selectedAssignment.centerId} (${selectedIsManual ? 'manual' : 'automatic'})` : `${selected.name}: unassigned${selectedIsManual ? ' (manual)' : ''}`}</small>
          <div className="group-picker-actions"><button onClick={() => setSelectedGroup(targetGroup)} disabled={!selected || selectedIsExample || !clusters || !targetGroup || busy}>Add to group</button><button onClick={() => setSelectedGroup(null)} disabled={!selected || selectedIsExample || !clusters || selectedAssignment?.centerId !== targetGroup || busy}>Remove from group</button><button onClick={() => setSelectedGroup(undefined)} disabled={!selected || !selectedIsManual || selectedIsExample || busy}>Use automatic match</button></div></div><button className="fit-map-button" onClick={fitExamples} disabled={!clusters}>Fit map to example groups</button>{clusterError && <p className="field-error" role="alert">{clusterError}</p>}{centers.map((id, index) => {
            const center = library.samples.find(s => s.id === id);
            const examples = exampleGroups[index];
            const matches = (clusters?.assignments ?? []).filter(a => a.centerId === id && !examples.includes(a.sampleId));
            const expanded = expandedCenters.includes(id);
            return <div className="center-group" key={id}><strong><i style={{background: clusterColor(index)}}/>{center?.name ?? id}</strong><button className="text-button" onClick={() => removeCenter(id)} aria-label={`Remove group ${center?.name ?? id}`}>Remove</button>
              <div className="group-examples"><small>EXAMPLES · {examples.length}</small>{examples.map(exampleId => { const example = library.samples.find(s => s.id === exampleId); return <div className="group-example" key={exampleId}><button className="example-name" title={example?.path} onClick={() => example && select(example)}>{example?.name ?? exampleId}</button><button className="text-button" onClick={() => removeExample(index, exampleId)} aria-label={`Remove example ${example?.name ?? exampleId}`}>×</button></div>; })}<button className="text-button add-example" onClick={() => addExample(index)} disabled={!selected || exampleIds.includes(selected.id) || busy}>+ Add selected as example</button></div>{clusters && <small>{matches.length} other sounds · {examples.length} examples</small>}
              {(expanded ? matches : matches.slice(0, 8)).map(match => { const sample = library.samples.find(s => s.id === match.sampleId); return <button className="center-match" key={match.sampleId} onClick={() => sample && select(sample)}><span>{sample?.name ?? match.sampleId}</span><small>{groupOverrides[match.sampleId] === id ? 'Manual' : `${(match.similarity * 100).toFixed(0)}% similarity`}</small></button>; })}
              {matches.length > 8 && <button className="text-button" aria-expanded={expanded} onClick={() => setExpandedCenters(current => expanded ? current.filter(item => item !== id) : [...current, id])}>{expanded ? 'Show fewer' : `Show all ${matches.length} matches`}</button>}
            </div>;
          })}{clusters && clusters.unassigned.length > 0 && <small>{clusters.unassigned.length} unassigned: manually removed, below cutoff, or missing compatible embeddings.</small>}</>}
        </section>
        {scan.running && <div className="job" role="status"><strong>Scanning {scan.scanned} / {scan.total || '…'}</strong><progress max={scan.total || 1} value={scan.total ? scan.scanned : undefined}/><small title={scan.current}>{scan.current}</small></div>}
        {scan.error && <div className="job" role="alert"><strong className="field-error">{scan.error}</strong></div>}
        {(learned.state === 'running' || learned.state === 'cancelling' || learned.state === 'error' || (learned.errors ?? []).length > 0) && <div className="job" role="status"><strong>{learned.message || learned.state}</strong>{learned.total > 0 && <><progress max={learned.total} value={learned.completed}/><small>{learned.completed} / {learned.total}</small></>}{(learned.errors ?? []).slice(0, 3).map(error => <small className="field-error" key={error}>{error}</small>)}{(learned.errors ?? []).length > 0 && <small>Use Re-analyze to retry after resolving these files.</small>}{analysisRunning && <button className="cancel-button" onClick={cancelAnalysis} disabled={learned.state === 'cancelling'}>{learned.state === 'cancelling' ? 'Stopping…' : 'Cancel analysis'}</button>}</div>}
        <div className="pool-content" ref={poolContent}>
          {matches !== null && <div className="matches"><div className="section-heading" ref={resultHeading} tabIndex={-1}>RECORDING CANDIDATES <button className="text-button" onClick={() => setMatches(null)}>Clear</button></div>{matches.length === 0 ? <p>No candidates found.</p> : <><p>Votes are uncalibrated. Listen to verify.</p>{matches.map(match => <button key={`${match.sampleId}-${match.offsetSeconds}`} onClick={() => { const sample = library.samples.find(item => item.id === match.sampleId); if (sample) select(sample); }}><strong>{match.name}</strong><small>{match.votes} votes · {match.offsetSeconds.toFixed(1)}s offset</small></button>)}</>}</div>}
          {panel === 'folders' ? <div className="folders"><div className="folder-head"><span>YOUR FOLDERS</span><button onClick={importFolder} disabled={busy}>Add folders</button></div>{library.roots.length === 0 && <p>Add a sample folder to start exploring.</p>}{library.roots.map(root => <div className="library-row" key={root}><button className="folder-name" onClick={() => { update('folder', root); setPanel('pool'); }} title={root}><strong>{root.split('/').filter(Boolean).pop() || root}</strong><small>{root}</small></button><button className="remove-root" disabled={busy} aria-label={`Remove ${root} from library`} title="Remove from library; files are not deleted" onClick={() => void removeRoot(root)}>Remove</button></div>)}</div> : <><div className="sample-grid">{visible.slice(0, page).map(sample => <button key={sample.id} className={`sample-card ${selectedId === sample.id ? 'active' : ''}`} onClick={() => select(sample)} title={sample.path}><span className="card-color" style={{background: colorFor(sample)}}/><span className="card-copy"><strong>{sample.name.replace(/\.[^.]+$/, '')}</strong><small>{durationText(sample.duration)} <i>·</i> {Math.round(sample.sampleRate / 1000)} kHz</small></span><Waveform sample={sample} compact/></button>)}</div>{visible.length > page && <button className="show-more" onClick={() => setPage(current => current + 100)}>Show more · {visible.length - page} remaining</button>}{visible.length === 0 && <div className="no-results">{library.samples.length ? 'No sounds match these filters.' : 'Add a folder to see your sounds.'}</div>}</>}

        </div>

      </aside>
    </div>
    <footer className="transport-shell">
      {!filtersOpen && similarControl}
      <div className="transport-filters" aria-label="Quick filters">
        <RangeFilter label="Length" unit="seconds" maximum={rangeDomains.length} logarithmic minValue={filters.minDuration} maxValue={filters.maxDuration} onMin={v => update('minDuration', v)} onMax={v => update('maxDuration', v)}/>
        <RangeFilter label="Volume (RMS)" unit="%" maximum={rangeDomains.volume} minValue={filters.minLevel} maxValue={filters.maxLevel} onMin={v => update('minLevel', v)} onMax={v => update('maxLevel', v)}/>
        <div className={`filter-drawer ${filtersOpen ? 'open' : ''}`}><button className="filter-toggle" aria-expanded={filtersOpen} onClick={() => setFiltersOpen(open => !open)}><span>MORE FILTERS</span><span>{filtersOpen ? '−' : '+'}</span></button>{filtersOpen && <div className="filter-body"><div className="section-heading"><span>REFINE SOUNDS</span><button className="text-button" onClick={() => { setFilters(initialFilters); clearSimilar(); setPage(100); }}>Reset</button></div>{similarControl}
          <label className="filter-select">Folder<select value={filters.folder} onChange={e => update('folder', e.target.value)}><option value="">All folders</option>{library.roots.map(root => <option key={root} value={root}>{root.split('/').filter(Boolean).pop()}</option>)}</select></label>
          <label className="filter-select">Format<select value={filters.format} onChange={e => update('format', e.target.value)}><option value="">All formats</option>{Array.from(new Set(library.samples.map(s => s.name.split('.').pop()?.toLowerCase()).filter((s): s is string => !!s))).sort().map(format => <option key={format} value={format}>{format.toUpperCase()}</option>)}</select></label>
          <label className="filter-select">Channels<select value={filters.channels} onChange={e => update('channels', e.target.value)}><option value="">Any</option><option value="mono">Mono</option><option value="multi">Multiple channels</option></select></label>
          <RangeFilter label="Brightness" unit="%" maximum={rangeDomains.brightness} minValue={filters.minBrightness} maxValue={filters.maxBrightness} onMin={v => update('minBrightness', v)} onMax={v => update('maxBrightness', v)}/><RangeFilter label="Sample rate" unit="Hz" maximum={rangeDomains.rate} minValue={filters.minRate} maxValue={filters.maxRate} onMin={v => update('minRate', v)} onMax={v => update('maxRate', v)}/>
        </div>}</div>
      </div>
      <div className={`transport ${selected ? 'has-selection' : 'is-empty'}`}>
        <div className="transport-sample"><span className="transport-label">SELECTED SOUND</span>{selected ? <><strong title={selected.name}>{selected.name}</strong><small title={selected.path}>{selected.path.split('/').slice(-2, -1)[0] || selected.path}</small><div className="transport-metrics" aria-label="Sound details"><span><b>{durationText(selected.duration)}</b> length</span><span title="Root mean square level"><b>{levelText(selected.rms)}</b> RMS</span><span><b>{percent(selected.brightness)}</b> brightness</span><span><b>{sampleRateText(selected.sampleRate)}</b> · {selected.channels === 1 ? 'mono' : `${selected.channels} ch`}</span></div></> : <><strong>Explore your sounds</strong><small>Select a point or a sound in the library to see its details.</small></>}</div>
        <Waveform sample={selected}/>
        <div className="transport-controls"><div className="transport-buttons"><button className="play-button" onClick={toggleAudio} disabled={!selected || loadingAudio}>{loadingAudio ? 'Loading…' : playing ? 'Ⅱ  Pause' : '▶  Play'}</button><button onClick={findSimilar} disabled={!selected || similarBusy || busy}>{similarBusy ? 'Finding…' : 'Find similar'}</button><button className="center-shortcut" title="Add this sound as a group example" disabled={!selected || exampleIds.includes(selected.id) || busy} onClick={() => { addCenter(); setCentersOpen(true); }}>+ New group</button></div></div>
      </div>
    </footer>
    <audio ref={audio} onPlay={() => setPlaying(true)} onEnded={() => setPlaying(false)} onPause={() => setPlaying(false)}/>
    {folderQueueOpen && <FolderQueue onClose={() => setFolderQueueOpen(false)} onStart={foldersStarted}/>}
    {(message || library.errors.length > 0) && <div className="notice" role="status"><span>{message || `${library.errors.length} file(s) could not be analyzed: ${library.errors.slice(0, 2).join('; ')}`}</span><button aria-label="Dismiss notice" onClick={() => { setMessage(''); setLibrary(current => ({...current, errors: []})); }}>×</button></div>}
  </main>;
}
