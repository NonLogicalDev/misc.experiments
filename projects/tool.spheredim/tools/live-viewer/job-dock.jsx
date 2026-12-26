import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Chart, LineController, LineElement, PointElement, LinearScale, Tooltip, Filler } from 'chart.js';
import {
  Pulse as Activity,
  CaretDown,
  CaretUp,
  Clock,
  Cpu,
  Image,
  Stack as Layers,
  Monitor,
  Terminal,
} from '@phosphor-icons/react';
import {lossPoints,chartChoice,formatLoss,lossDelta} from './loss-chart.mjs';
import {validComparisons,comparisonRows,signedPercent} from './comparisons.mjs';
import './job-dock.css';

Chart.register(LineController, LineElement, PointElement, LinearScale, Tooltip, Filler);
const number = (value) => (Number.isFinite(value) ? value.toLocaleString() : null);
const duration = (value) => {
  if (!Number.isFinite(value) || value < 0) return null;
  const seconds = Math.floor(value),
    hours = Math.floor(seconds / 3600),
    minutes = Math.floor((seconds % 3600) / 60);
  return [hours && `${hours}h`, (minutes || hours) && `${minutes}m`, `${seconds % 60}s`]
    .filter(Boolean)
    .join(' ');
};
const activity = (state) =>
  Array.isArray(state?.stages) && Number.isInteger(state.currentActivity)
    ? state.stages[state.currentActivity]
    : null;
const progress = (stage) =>
  Number.isFinite(stage?.current) &&
  Number.isFinite(stage?.total) &&
  stage.total > 0 &&
  stage.current >= 0 &&
  stage.current <= stage.total
    ? Math.floor((100 * stage.current) / stage.total)
    : null;

export function JobMeter({ state, open, onToggle }) {
  const stage = activity(state),
    percent = progress(stage);
  return (
    <button
      className="job-meter"
      type="button"
      onClick={onToggle}
      aria-expanded={open}
      aria-controls="job-dock"
      aria-label={`${stage?.name || 'Activity'}${stage?.status ? `, ${stage.status}` : ''}${percent === null ? '' : `, ${percent}%`}`}
    >
      <span className="job-meter-copy">
        <span className="job-meter-line">
          <i className="job-dot" />
          <span className="job-meter-name">{stage?.name || 'No current activity'}</span>
          {stage?.status && stage.status !== 'running' && (
            <span className="job-meter-status">{stage.status}</span>
          )}
          {percent !== null && <b>{percent}%</b>}
        </span>
        {percent !== null && (
          <span className="job-meter-track">
            <span style={{ width: `${percent}%` }} />
          </span>
        )}
      </span>
      <Activity size={22} />
    </button>
  );
}

function SplatChart({ samples, nextPreview, total }) {
  const canvas = useRef(null);
  const sampleKey = JSON.stringify(
    (Array.isArray(samples) ? samples : [])
      .filter((p) => Number.isFinite(p?.step) && Number.isFinite(p?.splats))
      .map((p) => [p.step, p.splats]),
  );
  const points = useMemo(
    () =>
      JSON.parse(sampleKey)
        .map(([x, y]) => ({ x, y }))
        .sort((a, b) => a.x - b.x),
    [sampleKey],
  );
  useEffect(() => {
    if (!canvas.current || !points.length) return;
    const previewMarker = {
      id: 'previewMarker',
      afterDraw(chart) {
        if (!Number.isFinite(nextPreview)) return;
        const {
            ctx,
            chartArea,
            scales: { x },
          } = chart,
          pixel = x.getPixelForValue(nextPreview);
        if (pixel < chartArea.left || pixel > chartArea.right) return;
        ctx.save();
        ctx.strokeStyle = '#c3aaf7';
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(pixel, chartArea.top);
        ctx.lineTo(pixel, chartArea.bottom);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = '#e1d6fb';
        ctx.font = '12px "Inter Variable", sans-serif';
        ctx.textAlign = pixel > chartArea.right - 85 ? 'right' : 'left';
        ctx.fillText('Next preview', pixel + (ctx.textAlign === 'right' ? -6 : 6), chartArea.top + 13);
        ctx.restore();
      },
    };
    const chart = new Chart(canvas.current, {
      type: 'line',
      plugins: [previewMarker],
      data: {
        datasets: [
          {
            data: points,
            pointBackgroundColor: '#d4c2ff',
            borderColor: '#bba2f5',
            backgroundColor: 'rgba(187,162,245,.18)',
            fill: true,
            tension: 0.24,
            pointRadius: (c) => (c.dataIndex === points.length - 1 ? 4 : 1.75),
            pointHoverRadius: 5,
            borderWidth: 2,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
        interaction: { mode: 'nearest', intersect: false },
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: { label: (c) => `${number(c.parsed.y)} splats · step ${number(c.parsed.x)}` },
          },
        },
        scales: {
          x: {
            type: 'linear',
            ...(Number.isFinite(total) && total > 0
              ? { min: 0, max: Math.max(total, points[points.length - 1].x) }
              : {}),
            grid: { display: false },
            ticks: { color: '#bac0c9', maxTicksLimit: 6 },
            title: { display: false },
          },
          y: {
            grid: { color: 'rgba(255,255,255,.07)' },
            ticks: {
              color: '#bac0c9',
              maxTicksLimit: 5,
              callback: (v) => Intl.NumberFormat(undefined, { notation: 'compact' }).format(v),
            },
          },
        },
      },
    });
    return () => chart.destroy();
  }, [points, nextPreview, total]);
  if (!points.length) return null;
  const latest = points[points.length - 1];
  return (
    <div className="job-chart">
      <div className="job-chart-title">
        Splat count{' '}
        <span>
          {number(latest.y)} at step {number(latest.x)}
        </span>
      </div>
      <div className="job-chart-canvas">
        <canvas
          ref={canvas}
          aria-label={`Splat count, latest ${number(latest.y)} at step ${number(latest.x)}`}
          role="img"
        />
      </div>
    </div>
  );
}
function LossChart({ loss }) {
  const canvas = useRef(null);
  const sampleKey = JSON.stringify(lossPoints(loss));
  const points = useMemo(() => JSON.parse(sampleKey), [sampleKey]);
  useEffect(() => {
    if (!canvas.current || !points.length) return;
    const chart = new Chart(canvas.current, {
      type: 'line',
      data: { datasets: [
        { label: 'Raw', data: points.map(p => ({x:p.step,y:p.value})), borderColor: 'rgba(177,190,207,.55)', pointRadius: 0, pointHoverRadius: 3, borderWidth: 1, tension: 0 },
        { label: 'Smoothed', data: points.map(p => ({x:p.step,y:p.smoothed})), borderColor: '#bba2f5', pointRadius: 0, pointHoverRadius: 4, borderWidth: 2, tension: 0 },
      ] },
      options: {
        responsive: true, maintainAspectRatio: false, animation: false,
        interaction: { mode: 'index', intersect: false },
        plugins: { legend: { display: false }, tooltip: { callbacks: {
          title: (items) => items.length ? `Step ${number(items[0].parsed.x)}` : '',
          label: (item) => `${item.dataset.label}: ${formatLoss(item.parsed.y)}`,
        } } },
        scales: {
          x: { type: 'linear', grid: { display: false }, ticks: { color: '#bac0c9', maxTicksLimit: 6 } },
          y: { grid: { color: 'rgba(255,255,255,.07)' }, ticks: { color: '#bac0c9', maxTicksLimit: 5, callback: (v) => formatLoss(v) } },
        },
      },
    });
    return () => chart.destroy();
  }, [points]);
  if (!points.length) return null;
  const last = points[points.length - 1], delta = lossDelta(loss?.deltaPer1000);
  return (
    <div className="job-chart">
      <div className="job-chart-title">{typeof loss?.label === 'string' && loss.label ? loss.label : 'Loss'}
        <span>{formatLoss(last.smoothed ?? last.value)}{delta && <> · {delta}</>}</span>
      </div>
      <div className="job-loss-key"><span>Raw</span><span>Smoothed</span></div>
      <div className="job-chart-canvas"><canvas ref={canvas} role="img" aria-label={`Loss at step ${number(last.step)}: raw ${formatLoss(last.value)}${last.smoothed == null ? '' : `, smoothed ${formatLoss(last.smoothed)}`}${delta ? `, change ${delta}` : ''}`} /></div>
    </div>
  );
}
function Metric({ icon: Icon, label, value }) {
  return value == null ? null : (
    <div className="job-metric">
      <Icon size={20} />
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}
function LogViewer({ logs, preferred, expanded = false }) {
  const [source, setSource] = useState(''),
    [show, setShow] = useState(expanded);
  const container = useRef(null),
    follow = useRef(true);
  const selected =
    ((expanded || show) && logs.find((l) => l.name === source)) ||
    logs.find((l) => l.name === preferred) ||
    (expanded || logs.length === 1 ? logs[0] : undefined);
  const lines = Array.isArray(selected?.lines) ? selected.lines : [];
  useEffect(() => {
    const el = container.current;
    if (el && follow.current) el.scrollTop = el.scrollHeight;
  }, [lines, show, expanded]);
  useEffect(() => {
    if (show && !expanded) {
      container.current?.scrollIntoView({ block: 'nearest' });
    }
  }, [show, expanded]);
  const full = expanded || show;
  if (!expanded && !selected) return null;
  return (
    <div className={`job-log${full ? ' is-expanded' : ''}`}>
      <div className="job-log-head">
        <Terminal size={19} />
        <strong>Log tail</strong>
        {full && logs.length > 0 && (
          <select
            aria-label="Log source"
            value={selected?.name || ''}
            onChange={(e) => {
              follow.current = true;
              setSource(e.target.value);
            }}
          >
            {logs.map((l, i) => (
              <option key={`${l.name}-${i}`} value={l.name}>
                {l.name}
              </option>
            ))}
          </select>
        )}
        {!full && <span className="job-log-last">{lines.at(-1) || 'Waiting for log output…'}</span>}
        {!expanded && (
          <button
            type="button"
            aria-label={show ? 'Collapse log tail' : 'Expand log tail'}
            aria-expanded={show}
            onClick={() => setShow((v) => !v)}
          >
            {show ? <CaretUp /> : <CaretDown />}
          </button>
        )}
      </div>
      {full && (
        <pre
          ref={container}
          onScroll={(e) => {
            const el = e.currentTarget;
            follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
          }}
          tabIndex={0}
          aria-label="Recent pipeline log"
        >
          {lines.length ? lines.join('\n') : 'Waiting for log output…'}
        </pre>
      )}
    </div>
  );
}
function CurrentJob({ stage, logs }) {
  const job = stage?.job || {},
    percent = progress(stage),
    unit = stage?.unit ? ` ${stage.unit}` : '';
  const [preferredChart, setPreferredChart] = useState(null);
  const hasLoss = lossPoints(job.loss).length > 0;
  const hasSplats = Array.isArray(job.samples) && job.samples.some((p) => Number.isFinite(p?.step) && Number.isFinite(p?.splats));
  const chart = chartChoice(preferredChart, hasLoss, hasSplats);
  const resolution =
    Array.isArray(job.resolution) && job.resolution.length === 2 && job.resolution.every(Number.isFinite)
      ? job.resolution.join(' × ')
      : null;
  return (
    <>
      <div
        className={`job-dock-grid${chart ? ' has-chart' : ''}`}
      >
        <section className="job-summary">
          <h2>
            <i className="job-dot" />
            {stage?.name || 'No current activity'}{' '}
            {stage?.status && (
              <span className="job-status">{stage.status === 'running' ? 'Live' : stage.status}</span>
            )}
          </h2>
          {percent !== null && (
            <>
              <div className="job-progress-row">
                <div
                  className="job-progress"
                  role="progressbar"
                  aria-label="Current activity progress"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={percent}
                >
                  <span style={{ width: `${percent}%` }} />
                </div>
                <strong>{percent}%</strong>
              </div>
              <p>
                {number(stage.current)} / {number(stage.total)}
                {unit}
              </p>
            </>
          )}
          {stage?.detail && <p className="job-detail">{stage.detail}</p>}
          {stage?.error && <p className="job-error">{stage.error}</p>}
          {stage?.status === 'running' && duration(job.etaSeconds ?? stage?.etaSeconds) && (
            <p className="job-time">
              <Clock size={20} /> {duration(job.etaSeconds ?? stage?.etaSeconds)} remaining
            </p>
          )}
        </section>
        {chart && <div className="job-chart-panel">
          {hasLoss && hasSplats && <div className="job-chart-switch" role="group" aria-label="Job chart">
            <button type="button" aria-pressed={chart === 'loss'} onClick={() => setPreferredChart('loss')}>Loss</button>
            <button type="button" aria-pressed={chart === 'splats'} onClick={() => setPreferredChart('splats')}>Splats</button>
          </div>}
          {chart === 'loss' ? <LossChart loss={job.loss} /> : <SplatChart samples={job.samples} nextPreview={job.nextPreview} total={stage?.total} />}
        </div>}
        <section className="job-metrics" aria-label="Job metrics">
          <Metric icon={Cpu} label="GPU" value={(typeof job.gpu === 'string' && job.gpu) || null} />
          <Metric icon={Monitor} label="Resolution" value={resolution} />
          <Metric icon={Layers} label="Splat count" value={number(job.splats)} />
          <Metric icon={Clock} label="Elapsed" value={duration(job.elapsedSeconds)} />
          <Metric
            icon={Image}
            label="Next preview"
            value={Number.isFinite(job.nextPreview) ? `${number(job.nextPreview)} steps` : null}
          />
          {!job.nextPreview && <Metric icon={Image} label="Checkpoint" value={number(job.checkpoint)} />}
        </section>
      </div>
      {logs.length > 0 && <LogViewer logs={logs} preferred={job.log || stage?.name} />}
    </>
  );
}
export function Compare({ comparisons }) {
  const [groupIndex, setGroupIndex] = useState(0);
  const [metricIndex, setMetricIndex] = useState(0);
  const group = comparisons[groupIndex] || comparisons[0];
  const metric = group.metrics[metricIndex] || group.metrics[0];
  const selectedMetric = group.metrics.indexOf(metric);
  const rows = comparisonRows(group, selectedMetric);
  const baselineValue = group.rows[0].values[selectedMetric];
  const displayValue = (value) => Number.isFinite(value) ? value.toLocaleString(undefined,{maximumFractionDigits:2,useGrouping:false}) : '—';
  return <div className="compare-view">
    <div className="compare-controls">
      <label>Group <select aria-label="Comparison group" value={Math.min(groupIndex, comparisons.length-1)} onChange={e=>{setGroupIndex(Number(e.target.value));setMetricIndex(0)}}>{comparisons.map((g,i)=><option key={i} value={i}>{g.label}</option>)}</select></label>
      <label>Metric <select aria-label="Comparison metric" value={selectedMetric} onChange={e=>setMetricIndex(Number(e.target.value))}>{group.metrics.map((m,i)=><option key={i} value={i}>{m.label}</option>)}</select></label>
      <span>{metric.higherBetter ? 'Higher is better' : 'Lower is better'}</span>
      {group.note && <span className="compare-note">{group.note}</span>}
    </div>
    {baselineValue===0 && <div className="compare-unavailable">Baseline is zero; relative changes are unavailable.</div>}
    <div className="compare-table" role="table" aria-label={`${group.label}: ${metric.label}`}>
      <div className="compare-row compare-heading" role="row"><span>Approach</span><span>Change vs baseline</span><span>Value</span><span className="compare-previous-heading">vs previous</span></div>
      {rows.map((row,i)=>{
        const improved = row.relative!==null && row.relative!==0 && (metric.higherBetter ? row.relative>0 : row.relative<0);
        return <div className="compare-row" role="row" key={i}>
          <span className="compare-label" title={[row.label,row.status].filter(Boolean).join(' · ')}>{row.label}{row.baseline && <small>Baseline</small>}{row.status && !(row.baseline && row.status.toLowerCase()==='baseline') && <small>{row.status}</small>}</span>
          <span className="compare-graph" aria-label={row.baseline?'Baseline':`Change vs baseline: ${signedPercent(row.relative)}`} title={row.relative===null?'':`Exact change vs baseline: ${row.relative}%`}>
            <span className="compare-center" />
            {row.relative!==null && row.relative!==0 && <span className={`compare-bar ${improved?'is-better':'is-worse'}`} style={{left:row.relative<0?`${50-row.width}%`:'50%',width:`${row.width}%`}} />}
            {!row.baseline && <span className="compare-relative">{signedPercent(row.relative)}</span>}
          </span>
          <span className="compare-value" title={Number.isFinite(row.value)?`Exact value: ${String(row.value)}`:''}>{displayValue(row.value)}</span>
          <span className="compare-previous" title={row.previous===null?'':`Exact change vs previous: ${row.previous}%`}>{row.baseline?'—':signedPercent(row.previous)}</span>
        </div>;
      })}
    </div>
  </div>;
}
export function JobDock({ state = {}, open, onToggle }) {
  const [tab, setTab] = useState('Current job');
  const stages = Array.isArray(state.stages) ? state.stages : [],
    logs = Array.isArray(state.logs) ? state.logs : [],
    stage = activity(state);
  const details = Array.isArray(state.details) ? state.details : [];
  const comparisons = validComparisons(state.comparisons);
  const visibleTab = tab === 'Compare' && !comparisons.length ? 'Current job' : tab;
  const choose = (name) => {
    setTab(name);
    if (!open) onToggle?.();
  };
  return (
    <section className={`job-dock${open ? ' is-open' : ''}`} id="job-dock" aria-label="Activity">
      <div className="job-tabs" role="tablist" aria-label="Activity views">
        {['Current job', 'History', 'Logs', ...(comparisons.length ? ['Compare'] : [])].map((name) => (
          <button
            type="button"
            role="tab"
            aria-selected={visibleTab === name && open}
            key={name}
            onClick={() => choose(name)}
          >
            {name}
          </button>
        ))}
        <button
          type="button"
          className="job-collapse"
          aria-label={open ? 'Collapse activity' : 'Expand activity'}
          aria-expanded={open}
          onClick={onToggle}
        >
          {open ? <CaretDown size={19} /> : <CaretUp size={19} />}
        </button>
      </div>
      {open && (
        <div className="job-dock-content" key={visibleTab} role="tabpanel">
          {visibleTab === 'Current job' ? (
            <CurrentJob key={stage?.name} stage={stage} logs={logs} />
          ) : visibleTab === 'History' ? (
            <div className="job-history">
              {stages.length ? (
                stages.map((item, i) => (
                  <div className="job-history-item" key={i}>
                    <strong>{item.name || 'Unnamed stage'}</strong>
                    <span>{[item.status, item.detail].filter(Boolean).join(' · ')}</span>
                    {Number.isFinite(item.current) && Number.isFinite(item.total) && (
                      <span>
                        {number(item.current)} / {number(item.total)}
                        {item.unit ? ` ${item.unit}` : ''}
                      </span>
                    )}
                    {item.job?.elapsedSeconds != null && <span>{duration(item.job.elapsedSeconds)}</span>}
                    {item.metrics?.map?.((metric, i) => (
                      <span key={i}>
                        {metric.label} {metric.value}
                      </span>
                    ))}
                    {item.error && <span className="job-error">{item.error}</span>}
                  </div>
                ))
              ) : (
                <p>No activity history available.</p>
              )}
              <details>
                <summary>Reconstruction details</summary>
                {state.splatRun && <p>Run: {state.splatRun}</p>}
                {state.splatCheckpoint != null && <p>Checkpoint: {state.splatCheckpoint}</p>}
                {state.denseLabel && <p>{state.denseLabel}</p>}
                {state.referenceVideoLabel && <p>Reference: {state.referenceVideoLabel}</p>}
                {details.map((detail, i) => (
                  <p key={i}>{detail}</p>
                ))}
              </details>
            </div>
          ) : visibleTab === 'Compare' ? (
            <Compare comparisons={comparisons} />
          ) : (
            <LogViewer logs={logs} preferred={stage?.job?.log || stage?.name} expanded />
          )}
        </div>
      )}
    </section>
  );
}
