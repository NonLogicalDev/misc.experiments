import { useEffect, useRef, useState } from "react";
import { CircleDot, Download, Link2, Pause, Play, Square, Upload, X } from "lucide-react";
import { copyText } from "../client/copy";
import {
  appendFrame, frameAt, INTERVAL, MAX_TIME, parseTrack, readFragment, sampleFrame, trackFragment,
  type CameraFrame, type CameraTrack,
} from "../scene/cameraTrack";
import "./track-recorder.css";

type Props = {
  project: string;
  artifact: string;
  read: () => (CameraFrame & { aspect: number }) | null;
  seek: (view: CameraFrame, save: boolean) => void;
  link: (view: CameraFrame) => string;
};
const clock = (ms: number) => Math.floor(ms / 60000) + ":" +
  String(Math.floor(ms / 1000) % 60).padStart(2, "0");
const duration = (t: CameraTrack) => t.frames[t.frames.length - 1][0];

export function TrackRecorder({ project, artifact, read, seek, link }: Props) {
  const key = "spheredim.tracks." + project;
  const [clips, setClips] = useState<CameraTrack[]>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(key) ?? "[]");
      return saved.map((t: unknown) => parseTrack(t, project));
    } catch { return []; }
  });
  const [clip, setClip] = useState<CameraTrack | undefined>(clips[0]);
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState("");
  const [manual, setManual] = useState("");
  const [mode, setMode] = useState<"idle" | "record" | "play">("idle");
  const [time, setTime] = useState(0);
  const file = useRef<HTMLInputElement>(null);
  const animation = useRef(0);
  const recording = useRef<{ track: CameraTrack; start: number } | null>(null);
  const current = useRef({ read, seek });
  current.current = { read, seek };
  const active = mode === "record";
  const playing = mode === "play";
  function show(track: CameraTrack | undefined) {
    cancelAnimationFrame(animation.current);
    setClip(track); setTime(0); setMode("idle"); setManual(""); setMessage("");
  }
  function store(next: CameraTrack[]) {
    setClips(next);
    try { localStorage.setItem(key, JSON.stringify(next)); }
    catch { setMessage("Browser storage is full or disabled. Download this track before closing."); }
  }
  function keep(track: CameraTrack) {
    show(track);
    store([track, ...clips.filter(c => c.created !== track.created)]);
    setOpen(true);
  }
  function stopRecording() {
    const session = recording.current;
    if (!session) return;
    recording.current = null;
    const { track, start } = session;
    const end = Math.max(1, Math.min(MAX_TIME, Math.round(performance.now() - start)));
    const view = current.current.read();
    const sample = view ? sampleFrame(end, view) : track.frames[track.frames.length - 1].slice() as typeof track.frames[number];
    sample[0] = end;
    appendFrame(track.frames, sample);
    keep(track);
  }
  function record() {
    const view = read();
    if (!view) { setMessage("Wait for the camera to load."); return; }
    const track: CameraTrack = {
      schema: "spheredim-camera-track-v1", project, artifact, created: new Date().toISOString(),
      up: view.up[1] === 1 ? "Y" : "Z", aspect: view.aspect, frames: [sampleFrame(0, view)],
    };
    const start = performance.now();
    recording.current = { start, track };
    setMode("record"); setOpen(false); setTime(0); setMessage(""); setManual("");
    function tick() {
      if (!recording.current) return;
      const ms = Math.round(performance.now() - start);
      const v = current.current.read();
      if (!v || ms >= MAX_TIME) { stopRecording(); return; }
      if (ms - duration(track) >= INTERVAL) {
        appendFrame(track.frames, sampleFrame(ms, v));
        setTime(ms);
      }
      animation.current = requestAnimationFrame(tick);
    }
    animation.current = requestAnimationFrame(tick);
  }
  function scrub(ms: number) {
    cancelAnimationFrame(animation.current);
    setMode("idle"); setTime(ms);
    if (clip) seek(frameAt(clip, ms), true);
  }
  function play() {
    if (!clip) return;
    if (playing) { scrub(time); return; }
    const view = read();
    if (!view) { setMessage("Wait for the camera to load."); return; }
    if (view.up[clip.up === "Z" ? 2 : 1] !== 1) {
      setMessage("Set the up axis to " + clip.up + " in Camera options first.");
      return;
    }
    const track = clip;
    const start = performance.now() - (time >= duration(track) ? 0 : time);
    setMode("play"); setMessage("");
    function tick() {
      const ms = Math.min(duration(track), performance.now() - start);
      const done = ms >= duration(track);
      current.current.seek(frameAt(track, ms), done);
      setTime(ms);
      if (done) setMode("idle");
      else animation.current = requestAnimationFrame(tick);
    }
    tick();
  }
  useEffect(() => {
    function background() {
      if (document.hidden && recording.current) stopRecording();
    }
    document.addEventListener("visibilitychange", background);
    return () => {
      document.removeEventListener("visibilitychange", background);
      cancelAnimationFrame(animation.current);
      if (recording.current) stopRecording();
    };
  }, [project, artifact, clips]);
  useEffect(() => {
    let disposed = false;
    async function load() {
      if (!location.hash.startsWith("#flight=")) return;
      try {
        const t = await readFragment(location.hash, project);
        if (!disposed && !recording.current) { show(t); setOpen(true); }
      } catch {
        if (!disposed) { setMessage("Unable to read this track link."); setOpen(true); }
      }
    }
    load();
    window.addEventListener("hashchange", load);
    return () => { disposed = true; window.removeEventListener("hashchange", load); };
  }, [project]);
  async function share(track: CameraTrack) {
    try {
      const url = new URL(link(frameAt(track, 0)));
      url.hash = await trackFragment(track);
      const ok = await copyText(url.href);
      setManual(ok ? "" : url.href);
      setMessage(ok ? "Replay link copied" : "Copy the replay link below.");
    } catch { setMessage("Save the JSON file to share this track."); }
  }
  function download(track: CameraTrack) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([JSON.stringify(track)], {type:"application/json"}));
    a.download = "camera-track-" + track.created.replaceAll(":", "-") + ".json";
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 30000);
  }
  return <>
    <button type="button" aria-label={active ? "Stop recording" : "Camera tracks"}
      className="track-toggle" aria-expanded={open} data-live={active}
      title={active ? "Stop recording" : "Record or replay a camera track"}
      onClick={() => {
        if (active) stopRecording();
        else { if (playing) scrub(time); setOpen(!open); }
      }}>
      {active ? <><Square size={12} fill="currentColor"/>{clock(time)}</> : <CircleDot size={15}/>}
    </button>
    {open && <section className="track-recorder" aria-label="Camera tracks">
      <header><strong>Camera tracks</strong>
        <button type="button" aria-label="Close tracks" onClick={() => { if (playing) scrub(time); setOpen(false); }}><X size={15}/></button>
      </header>
      <div>
        <button type="button" disabled={playing} onClick={record}><CircleDot size={15}/>Record path</button>
        <button type="button" disabled={playing} onClick={() => file.current?.click()}><Upload size={14}/>Open JSON</button>
        <input ref={file} hidden type="file" accept=".json,application/json" onChange={async e => {
          const f = e.currentTarget.files?.[0]; e.currentTarget.value = "";
          if (!f) return;
          try {
            if (f.size > 512000) throw Error();
            keep(parseTrack(JSON.parse(await f.text()), project));
          } catch { setMessage("Choose a valid camera track from this project."); }
        }}/>
      </div>
      <p>Records camera movement and zoom for up to 2 minutes. Saved in this browser.</p>
      {clip && <>
        <select aria-label="Saved camera tracks" value={clip.created}
          onChange={e => show(clips.find(c => c.created === e.target.value))}>
          {(!clips.some(c => c.created === clip.created) ? [clip,...clips] : clips).map(c =>
            <option key={c.created} value={c.created}>{new Date(c.created).toLocaleString()} · {clock(duration(c))}</option>)}
        </select>
        {clip.artifact !== artifact && <p>Different source. Replay uses the model on screen.</p>}
        <div>
          <button type="button" onClick={play} aria-label={playing ? "Pause track" : "Play track"}>
            {playing ? <Pause size={15}/> : <Play size={15}/>}
          </button>
          <input type="range" aria-label="Track position" min={0} max={duration(clip)} step={1}
            value={Math.round(time)} onChange={e => scrub(e.currentTarget.valueAsNumber)}/>
          <output>{clock(time)} / {clock(duration(clip))}</output>
        </div>
        <div>
          <button type="button" onClick={() => share(clip)}><Link2 size={14}/>Copy replay link</button>
          <button type="button" onClick={() => download(clip)}><Download size={14}/>Save JSON</button>
        </div>
      </>}
      {message && <p role="status">{message}</p>}
      {manual && <input readOnly aria-label="Replay link" value={manual} onFocus={e=>e.target.select()}/>}
    </section>}
  </>;
}
