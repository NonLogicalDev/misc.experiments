import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Map, axisLabels } from './Map';
import type { Axis } from './Map';
import { dimensionLabels, dimensions, measure, seededMix } from './dimensions';
import type { Dimension } from './dimensions';
import { Waveform } from './Waveform';
import { FolderQueue } from './FolderQueue';
import { backend, emptyLearned, emptyLibrary, emptyScan } from './types';
import type { ClusterResult, FingerprintMatch, LearnedStatus, Library, Sample, ScanStatus, SimilarityMatch } from './types';

type ColorMode = Dimension | 'cluster';
const clusterColor = (index: number) => `hsl(${Math.round((196 + index * 137.508) % 360)} 80% 68%)`;
function saved(key: string, fallback: string) { try { return localStorage.getItem(`sample-space.${key}`) ?? fallback; } catch { return fallback; } }
function save(key: string, value: string) { try { localStorage.setItem(`sample-space.${key}`, value); } catch { /* Storage can be unavailable. */ } }
type Filters = { text: string; folder: string; format: string; channels: string; minDuration: string; maxDuration: string; minBrightness: string; maxBrightness: string; minLevel: string; maxLevel: string; minRate: string; maxRate: string };
const initialFilters: Filters = { text: '', folder: '', format: '', channels: '', minDuration: '', maxDuration: '', minBrightness: '', maxBrightness: '', minLevel: '', maxLevel: '', minRate: '', maxRate: '' };
const durationText = (duration: number) => duration < 1 ? `${Math.round(duration * 1000)} ms` : `${duration.toFixed(2)} s`;
const percent = (value: number) => `${Math.round(value * 100)}%`;
const normalizedLibrary = (value: Library): Library => ({ ...emptyLibrary, ...value, roots: value.roots ?? (value.root ? [value.root] : []), samples: value.samples ?? [], errors: value.errors ?? [] });
const within = (value: number, minimum: string, maximum: string) => (minimum === '' || value >= Number(minimum)) && (maximum === '' || value <= Number(maximum));
function boundsValid(minimum: string, maximum: string) { return minimum === '' || maximum === '' || Number(minimum) <= Number(maximum); }
function Bounds({ label, unit, minValue, maxValue, onMin, onMax, max }: { label: string; unit: string; minValue: string; maxValue: string; onMin: (s: string) => void; onMax: (s: string) => void; max?: number }) {
  const invalid = !boundsValid(minValue, maxValue);
  return <div className="bounds"><span>{label} <small>{unit}</small></span><div><input type="number" min="0" max={max} value={minValue} placeholder="Min" aria-label={`${label} minimum ${unit}`} aria-invalid={invalid} onChange={e => onMin(e.target.value)}/><span>–</span><input type="number" min="0" max={max} value={maxValue} placeholder="Max" aria-label={`${label} maximum ${unit}`} aria-invalid={invalid} onChange={e => onMax(e.target.value)}/></div>{invalid && <small className="field-error">Minimum exceeds maximum</small>}</div>;
}
export default function App() {
  const [library, setLibrary] = useState<Library>(emptyLibrary);
  const [scan, setScan] = useState<ScanStatus>(emptyScan);
  const [learned, setLearned] = useState<LearnedStatus>(emptyLearned);
  const [filters, setFilters] = useState<Filters>(initialFilters);
  const [colorMode, setColorMode] = useState<ColorMode>('brightness');
  const [xAxis, setXAxis] = useState<Axis>(() => { const v = saved('x-axis', 'projection-x'); return v in axisLabels ? v as Axis : 'projection-x'; });
  const [yAxis, setYAxis] = useState<Axis>(() => { const v = saved('y-axis', 'projection-y'); return v in axisLabels ? v as Axis : 'projection-y'; });
  const [seed, setSeed] = useState(() => saved('seed', '1'));
  const [centers, setCenters] = useState<string[]>([]);
  const [expandedCenters, setExpandedCenters] = useState<string[]>([]);
  const [cutoff, setCutoff] = useState('75');
  const [clusters, setClusters] = useState<ClusterResult | null>(null);
  const [clusterError, setClusterError] = useState('');
  const [panel, setPanel] = useState<'pool' | 'folders'>('pool');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [folderQueueOpen, setFolderQueueOpen] = useState(false);
  const [selectedId, setSelectedId] = useState<string>();
  const [message, setMessage] = useState('');
  const [playing, setPlaying] = useState(false);
  const [loadingAudio, setLoadingAudio] = useState(false);
  const [matches, setMatches] = useState<FingerprintMatch[] | null>(null);
  const [matching, setMatching] = useState(false);
  const [similar, setSimilar] = useState<SimilarityMatch[] | null>(null);
  const [similarTo, setSimilarTo] = useState('');
  const [similarBusy, setSimilarBusy] = useState(false);
  const [page, setPage] = useState(100);
  const audio = useRef<HTMLAudioElement>(null);
  const poolContent = useRef<HTMLDivElement>(null);
  const resultHeading = useRef<HTMLDivElement>(null);
  const loadedAudioId = useRef('');
  const currentSelection = useRef('');
  const audioRequest = useRef(0);
  const operation = useRef({ scan: false, learned: false });
  const selected = library.samples.find(sample => sample.id === selectedId);
  useEffect(() => { save('x-axis', xAxis); save('y-axis', yAxis); save('seed', seed); }, [xAxis, yAxis, seed]);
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
  useEffect(() => { if (matches !== null || similar !== null) { poolContent.current?.scrollTo(0, 0); resultHeading.current?.focus(); } }, [matches, similar]);
  const update = (key: keyof Filters, value: string) => { setFilters(current => ({ ...current, [key]: value })); setPage(100); };
  const analysisRunning = learned.state === 'running' || learned.state === 'cancelling';
  const busy = scan.running || analysisRunning;
  const visible = useMemo(() => {
    const term = filters.text.trim().toLocaleLowerCase();
    return library.samples.filter(sample => {
      const name = sample.path.toLocaleLowerCase();
      const extension = sample.name.split('.').pop()?.toLowerCase() ?? '';
      return (!term || name.includes(term)) && (!filters.folder || sample.path.startsWith(filters.folder.endsWith('/') ? filters.folder : `${filters.folder}/`)) && (!filters.format || extension === filters.format) && (!filters.channels || (filters.channels === 'mono' ? sample.channels === 1 : sample.channels > 1)) && within(sample.duration, filters.minDuration, filters.maxDuration) && within(sample.brightness * 100, filters.minBrightness, filters.maxBrightness) && within(sample.rms * 100, filters.minLevel, filters.maxLevel) && within(sample.sampleRate, filters.minRate, filters.maxRate);
    });
  }, [library.samples, filters]);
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
    const threshold = Math.max(0, Math.min(1, Number(cutoff) / 100 || 0));
    const strength = threshold >= 1 ? 1 : Math.max(0, Math.min(1, (assignment.similarity - threshold) / (1 - threshold)));
    return 4 + strength * 5;
  }, [colorMode, assignments, cutoff]);
  const mixedX = useMemo(() => seededMix(library.samples, seed, 'x'), [library.samples, seed]);
  const mixedY = useMemo(() => seededMix(library.samples, seed, 'y'), [library.samples, seed]);
  const axisHasValue = (s: Sample, axis: Axis) => axis === 'projection-x' ? Number.isFinite(s.x) : axis === 'projection-y' ? Number.isFinite(s.y) : axis === 'seeded-x' ? mixedX.evaluate(s) !== null : axis === 'seeded-y' ? mixedY.evaluate(s) !== null : measure(s, axis) !== null;
  const unplotted = visible.filter(s => !axisHasValue(s, xAxis) || !axisHasValue(s, yAxis)).length;
  const catalogKey = library.samples.map(s => `${s.id}:${s.fingerprint ?? ''}`).sort().join('|');
  useEffect(() => {
    let live = true;
    if (!centers.length) { setClusters(null); setClusterError(''); return () => { live = false; }; }
    const api = backend();
    const threshold = Number(cutoff);
    if (!api || !Number.isFinite(threshold) || threshold < 0 || threshold > 100) { setClusters(null); setClusterError('Choose a cutoff from 0 to 100%.'); return () => { live = false; }; }
    setClusters(null);
    api.ClusterByCenters(centers, threshold / 100).then(result => { if (live) { setClusters(result); setClusterError(''); } }).catch(error => { if (live) { setClusters(null); setClusterError(String(error)); } });
    return () => { live = false; };
  }, [centers, cutoff, catalogKey, learned.state]);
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
    try { const path = await api.ChooseAudio(); if (!path) return; setMatching(true); setMatches(null); setMessage(''); setMatches((await api.MatchAudio(path)) ?? []); setSimilar(null); setPanel('pool'); } catch (error) { setMessage(`Could not match recording: ${String(error)}`); } finally { setMatching(false); }
  };
  const findSimilar = async () => {
    const api = backend(); if (!api || !selected) return;
    try { setSimilarBusy(true); setMessage(''); const results = await api.FindSimilar(selected.id, 50); setSimilar(results ?? []); setMatches(null); setSimilarTo(selected.name); setPanel('pool'); } catch (error) { setMessage(`Could not find similar sounds: ${String(error)}`); } finally { setSimilarBusy(false); }
  };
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
    if (!selected || centers.includes(selected.id)) return;
    setCenters(current => [...current, selected.id]);
    setColorMode('cluster'); setPanel('pool');
  };
  const clearCenters = () => { setCenters([]); setClusters(null); setColorMode('brightness'); };
  const removeCenter = (id: string) => {
    if (centers.length === 1 && centers[0] === id) { clearCenters(); return; }
    setCenters(current => current.filter(item => item !== id));
  };
  const randomizeSeed = () => {
    const bytes = new Uint32Array(1);
    if (globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(bytes); else bytes[0] = Date.now() >>> 0;
    setSeed(String(bytes[0])); setXAxis('seeded-x'); setYAxis('seeded-y');
  };
  const axisOptions = (Object.keys(axisLabels) as Axis[]).map(axis => <option key={axis} value={axis}>{axisLabels[axis]}</option>);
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
        <Map samples={visible} domainSamples={library.samples} selected={selectedId} onSelect={select} onAudition={audition} color={colorFor} radius={radiusFor} xAxis={xAxis} yAxis={yAxis} seed={seed} centers={centers}/>
        <div className="map-info"><span title="Projection axes are approximate; measured axes reflect actual audio descriptors">{library.projection || 'MEASURED DESCRIPTORS'}{unplotted > 0 && ` · ${unplotted} not plotted: missing axis values`}</span><div>{colorMode === 'cluster' ? <span>Nearest example · larger = more similar · gray = unassigned</span> : <><span>{dimensionLabels[colorMode]}</span><small>low</small><span className="spectrum"/><small>high</small>{missingColor && <small> · gray = unavailable</small>}</>}</div></div>
        <div className="seed-controls"><label>Seed <input aria-label="Random mix seed" value={seed} onChange={e => setSeed(e.target.value)} /></label><button onClick={() => { setXAxis('seeded-x'); setYAxis('seeded-y'); }}>Mix dimensions</button><button onClick={randomizeSeed} title="Generate a new seed and show its mix">New seed</button>{(xAxis.startsWith('seeded-') || yAxis.startsWith('seeded-')) && <small title="The same seed and library reproduce the same weighted combinations. Sounds missing a required measurement are not plotted.">X: {mixedX.parts.map(p => dimensionLabels[p.key]).join(', ') || 'not enough data'} · Y: {mixedY.parts.map(p => dimensionLabels[p.key]).join(', ') || 'not enough data'}</small>}</div>
      </section>
      <aside className="pool-panel" aria-label="Sample library">
        <label className="search"><input value={filters.text} onChange={e => update('text', e.target.value)} placeholder="Search sounds…" aria-label="Search name or path"/></label>
        <div className="pool-tabs"><button className={panel === 'folders' ? 'active' : ''} onClick={() => setPanel('folders')}>FOLDERS <span>{library.roots.length}</span></button><button className={panel === 'pool' ? 'active' : ''} onClick={() => setPanel('pool')}>POOL <span>{visible.length}</span></button><button className="tab-right" onClick={analyze} disabled={busy || library.samples.length < 3} title="Rebuild learned sound map">Re-analyze</button></div>
        <section className="center-panel" aria-label="Find sounds from examples">
          <div className="section-heading"><span>EXAMPLE CENTERS · {centers.length}</span>{centers.length > 0 && <button className="text-button" onClick={clearCenters}>Clear</button>}</div>
          <button onClick={addCenter} disabled={!selected || centers.includes(selected.id) || busy}>Add selected as center</button>
          {centers.length > 0 && <><label>Minimum similarity <input type="number" min="0" max="100" value={cutoff} onChange={e => setCutoff(e.target.value)} aria-label="Minimum similarity percent"/> %</label><p>Groups use full audio embeddings. Colors can cross map boundaries; larger matched points are more similar. Gray is unassigned.</p>{clusterError && <p className="field-error" role="alert">{clusterError}</p>}{centers.map((id, index) => {
            const center = library.samples.find(s => s.id === id);
            const matches = (clusters?.assignments ?? []).filter(a => a.centerId === id && a.sampleId !== id);
            const expanded = expandedCenters.includes(id);
            return <div className="center-group" key={id}><strong><i style={{background: clusterColor(index)}}/>{center?.name ?? id}</strong><button className="text-button" onClick={() => removeCenter(id)} aria-label={`Remove center ${center?.name ?? id}`}>Remove</button>{clusters && <small>{matches.length} matching sounds</small>}
              {(expanded ? matches : matches.slice(0, 8)).map(match => { const sample = library.samples.find(s => s.id === match.sampleId); return <button className="center-match" key={match.sampleId} onClick={() => sample && select(sample)}><span>{sample?.name ?? match.sampleId}</span><small>{(match.similarity * 100).toFixed(0)}% similarity</small></button>; })}
              {matches.length > 8 && <button className="text-button" aria-expanded={expanded} onClick={() => setExpandedCenters(current => expanded ? current.filter(item => item !== id) : [...current, id])}>{expanded ? 'Show fewer' : `Show all ${matches.length} matches`}</button>}
            </div>;
          })}{clusters && clusters.unassigned.length > 0 && <small>{clusters.unassigned.length} unassigned: below cutoff or missing compatible audio embeddings.</small>}</>}
        </section>
        {scan.running && <div className="job" role="status"><strong>Scanning {scan.scanned} / {scan.total || '…'}</strong><progress max={scan.total || 1} value={scan.total ? scan.scanned : undefined}/><small title={scan.current}>{scan.current}</small></div>}
        {scan.error && <div className="job" role="alert"><strong className="field-error">{scan.error}</strong></div>}
        {(learned.state === 'running' || learned.state === 'cancelling' || learned.state === 'error' || (learned.errors ?? []).length > 0) && <div className="job" role="status"><strong>{learned.message || learned.state}</strong>{learned.total > 0 && <><progress max={learned.total} value={learned.completed}/><small>{learned.completed} / {learned.total}</small></>}{(learned.errors ?? []).slice(0, 3).map(error => <small className="field-error" key={error}>{error}</small>)}{(learned.errors ?? []).length > 0 && <small>Use Re-analyze to retry after resolving these files.</small>}{analysisRunning && <button className="cancel-button" onClick={cancelAnalysis} disabled={learned.state === 'cancelling'}>{learned.state === 'cancelling' ? 'Stopping…' : 'Cancel analysis'}</button>}</div>}
        <div className="pool-content" ref={poolContent}>
          {matches !== null && <div className="matches"><div className="section-heading" ref={resultHeading} tabIndex={-1}>RECORDING CANDIDATES <button className="text-button" onClick={() => setMatches(null)}>Clear</button></div>{matches.length === 0 ? <p>No candidates found.</p> : <><p>Votes are uncalibrated. Listen to verify.</p>{matches.map(match => <button key={`${match.sampleId}-${match.offsetSeconds}`} onClick={() => { const sample = library.samples.find(item => item.id === match.sampleId); if (sample) select(sample); }}><strong>{match.name}</strong><small>{match.votes} votes · {match.offsetSeconds.toFixed(1)}s offset</small></button>)}</>}</div>}
          {similar !== null && <div className="similar"><div className="section-heading" ref={resultHeading} tabIndex={-1}>SIMILAR TO {similarTo} <button className="text-button" onClick={() => setSimilar(null)}>Clear</button></div>{similar.length === 0 ? <p>No similar sounds found.</p> : similar.map(item => <button key={item.sampleId} onClick={() => { const sample = library.samples.find(s => s.id === item.sampleId); if (sample) select(sample); }}><span>{item.name}</span><small>{(item.score * 100).toFixed(0)}% similarity</small></button>)}</div>}
          {panel === 'folders' ? <div className="folders"><div className="folder-head"><span>YOUR FOLDERS</span><button onClick={importFolder} disabled={busy}>Add folders</button></div>{library.roots.length === 0 && <p>Add a sample folder to start exploring.</p>}{library.roots.map(root => <div className="library-row" key={root}><button className="folder-name" onClick={() => { update('folder', root); setPanel('pool'); }} title={root}><strong>{root.split('/').filter(Boolean).pop() || root}</strong><small>{root}</small></button><button className="remove-root" disabled={busy} aria-label={`Remove ${root} from library`} title="Remove from library; files are not deleted" onClick={() => void removeRoot(root)}>Remove</button></div>)}</div> : <><div className="sample-grid">{visible.slice(0, page).map(sample => <button key={sample.id} className={`sample-card ${selectedId === sample.id ? 'active' : ''}`} onClick={() => select(sample)} title={sample.path}><span className="card-color" style={{background: colorFor(sample)}}/><Waveform sample={sample} compact/><strong>{sample.name.replace(/\.[^.]+$/, '')}</strong><small>{durationText(sample.duration)} · {Math.round(sample.sampleRate / 1000)} kHz</small></button>)}</div>{visible.length > page && <button className="show-more" onClick={() => setPage(current => current + 100)}>Show more · {visible.length - page} remaining</button>}{visible.length === 0 && <div className="no-results">{library.samples.length ? 'No sounds match these filters.' : 'Add a folder to see your sounds.'}</div>}</>}

        </div>
        <div className={`filter-drawer ${filtersOpen ? 'open' : ''}`}><button className="filter-toggle" aria-expanded={filtersOpen} onClick={() => setFiltersOpen(open => !open)}><span>FILTERS</span><span>{filtersOpen ? '−' : '+'}</span></button>{filtersOpen && <div className="filter-body"><div className="section-heading"><span>REFINE SOUNDS</span><button className="text-button" onClick={() => { setFilters(initialFilters); setPage(100); }}>Reset</button></div>
          <label className="filter-select">Folder<select value={filters.folder} onChange={e => update('folder', e.target.value)}><option value="">All folders</option>{library.roots.map(root => <option key={root} value={root}>{root.split('/').filter(Boolean).pop()}</option>)}</select></label>
          <label className="filter-select">Format<select value={filters.format} onChange={e => update('format', e.target.value)}><option value="">All formats</option>{Array.from(new Set(library.samples.map(s => s.name.split('.').pop()?.toLowerCase()).filter((s): s is string => !!s))).sort().map(format => <option key={format} value={format}>{format.toUpperCase()}</option>)}</select></label>
          <label className="filter-select">Channels<select value={filters.channels} onChange={e => update('channels', e.target.value)}><option value="">Any</option><option value="mono">Mono</option><option value="multi">Multiple channels</option></select></label>
          <Bounds label="Duration" unit="seconds" minValue={filters.minDuration} maxValue={filters.maxDuration} onMin={v => update('minDuration', v)} onMax={v => update('maxDuration', v)}/><Bounds label="Brightness" unit="%" max={100} minValue={filters.minBrightness} maxValue={filters.maxBrightness} onMin={v => update('minBrightness', v)} onMax={v => update('maxBrightness', v)}/><Bounds label="RMS level" unit="%" max={100} minValue={filters.minLevel} maxValue={filters.maxLevel} onMin={v => update('minLevel', v)} onMax={v => update('maxLevel', v)}/><Bounds label="Sample rate" unit="Hz" minValue={filters.minRate} maxValue={filters.maxRate} onMin={v => update('minRate', v)} onMax={v => update('maxRate', v)}/>
        </div>}</div>
      </aside>
    </div>
    <footer className="transport">
      <div className="transport-controls"><span className="transport-label">SELECTED SOUND</span><div className="transport-buttons"><button className="play-button" onClick={toggleAudio} disabled={!selected || loadingAudio}>{loadingAudio ? 'Loading…' : playing ? 'Pause' : 'Play'}</button><button onClick={findSimilar} disabled={!selected || similarBusy || busy}>{similarBusy ? 'Finding…' : 'Find similar'}</button></div><small>{selected ? `${selected.sampleRate.toLocaleString()} Hz · ${selected.channels === 1 ? 'mono' : `${selected.channels} channels`}` : 'Choose a sound from the map or pool'}</small></div>
      <Waveform sample={selected}/>
      <div className="transport-metrics">{selected ? <><div><span>DURATION</span><b>{durationText(selected.duration)}</b></div><div><span>BRIGHTNESS</span><b>{percent(selected.brightness)}</b></div><div><span>RMS LEVEL</span><b>{percent(selected.rms)}</b></div><div><span>PEAK</span><b>{percent(selected.peak)}</b></div></> : <span>Sound character appears when selected</span>}</div>
      <div className="transport-sample">{selected ? <><strong title={selected.name}>{selected.name}</strong><small title={selected.path}>{selected.path}</small></> : <><strong>Sample Space</strong><small>Your sound library, mapped</small></>}</div>
    </footer>
    <audio ref={audio} onPlay={() => setPlaying(true)} onEnded={() => setPlaying(false)} onPause={() => setPlaying(false)}/>
    {folderQueueOpen && <FolderQueue onClose={() => setFolderQueueOpen(false)} onStart={foldersStarted}/>}
    {(message || library.errors.length > 0) && <div className="notice" role="status"><span>{message || `${library.errors.length} file(s) could not be analyzed: ${library.errors.slice(0, 2).join('; ')}`}</span><button aria-label="Dismiss notice" onClick={() => { setMessage(''); setLibrary(current => ({...current, errors: []})); }}>×</button></div>}
  </main>;
}
