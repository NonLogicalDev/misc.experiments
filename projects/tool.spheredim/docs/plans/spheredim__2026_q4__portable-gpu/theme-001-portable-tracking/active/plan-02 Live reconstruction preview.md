# Live reconstruction preview

Build a local React Three Fiber preview that reads the existing progress, camera poses, and sparse point cloud while tracking runs. Show processing status and trajectory in 3D, handle incomplete or unavailable snapshots, and avoid uploading recordings or generated data. Reuse the existing SphereDim pipeline and keep frontend build dependencies procurable rather than committing binaries or generated bundles. Verify the running preview against the real recording outputs and document how to start it.

- Status: active.
- Worker: `/root/terra_viewer_quality` owns viewer implementation; `/root/terra_splat_perf` is active on read-only performance diagnosis. The owner integrates and verifies their results.

- 2026-11-15: React Three Fiber preview runs locally with tracking and training progress, logs, real Gaussian rendering and a representation selector. Added robust relative-speed and percentile-bounds filtering while retaining the raw trajectory. The user requested point sizing, WASD, tracked-camera timeline, resizable original-frame picture-in-picture, and adjustable pivot with presets. User feedback: the initial UI exposes debug data and lacks a pleasant product experience; redesign around the scene, clear exploration controls, restrained status, and optional diagnostics. `/root/live_tracking` owns viewer work and visual verification.

- 2026-11-15: The user refined the camera interaction into three distinct dimensions: movement (Free Roam / Follow Track), rotation (Free Orbit / Turntable), and center (Point View / Pivot View). Follow Track selects Point View; the manual path slider remains visible and changes position without changing current orientation. Panning or translating switches to Free Roam. Keep shortcuts coherent, disable autoplay, preserve original-frame resizable PiP, docked space-partitioning drawers, compact layout, prominent progress, and Leva settings.

- 2026-11-15: User corrected the reference-video choice: the picture-in-picture must use horizon-leveled footage with camera yaw preserved. An initial viewer reference used the unstabilized panorama, contrary to that requirement. Use the stabilized masked panorama by default and label the reference; preserve matching timestamps and never turn on direction lock.

- 2026-11-15: Active `/root/terra_viewer_quality`: replace named run-specific status fields and viewer-derived filtering with a generic state schema and a separate producer/adapter. Viewer consumes state-driven stage, artifact, log and filter descriptors; paths resolve from state directory; state updates reload without restarting. Validate two unrelated runs and preserve live scene/navigation. No generic disclaimer banners.

- 2026-11-15: User requests a separate details view/tab and reports poor splat performance. Active `/root/terra_viewer_quality`: implement Scene/Activity navigation, retain one compact explicitly state-selected current activity summary, and move completed/historical job rows and detailed metrics into Activity. Active `/root/terra_splat_perf`: measure and diagnose render/sort/reload costs read-only, then coordinate scoped fixes through the viewer writer. Preserve static rendering quality and live preview; do not substitute progress UI for reconstruction quality work.

- 2026-11-15: Viewer refactor and bounded performance fixes verified by `/root`: state/quality/artifact regressions pass; worker reports full viewer suite and Vite build passed. Generic state survives partial writes and switches artifacts across directories. Scene/Activity navigation checked live; main scene keeps selected paused job, 992/2162 progress and reason. Historical comparisons and logs moved to Activity. Point cloud parsing uses stat-based cache, unchanged geometry retains identity, MSAA is disabled, and the hidden scene stops rendering. Owner measured warm snapshots 2.41/1.67/1.53 ms (cold97.17 ms; serialization excluded), replacing prior uncached51–82 ms. Browser interaction rate still needs matched measurement; no claim that splat performance or reconstruction quality is solved.

- 2026-11-15: Matched visible Gaussian scene at one unchanged camera/CSSviewport measured25.0rAF callbacks/s atDPR2,72.6 atDPR1,and25.4 afterDPR2restoration (5seconds each, no navigation). This supports pixel-dependent render cost. Active `/root/terra_viewer_quality` will implement bounded reduced pixel ratio only while camera moves, restoring full settled resolution. No reduction of splat population or static reconstruction quality.

- 2026-11-15: Adaptive DPR runtime verified by `/root/terra_splat_perf` in a separate loaded-splat tab: canvas3366×2031 settled,1683×1015 duringWmovement, restored3366×2031; no splat asset requests during transition. Full resolution observed608msafterkeyup; actual last camera motion was not timed. `/root` visually verified Scene/Activity and saved screenshots in the configured Codex visualization directory. Source changes complete for this UI/performance increment; reconstruction fidelity remains a separate active task.

- 2026-11-15: User selects Turntable as default Rotation mode. Active `/root/terra_viewer_quality` changes the initial fallback while retaining Free Orbit as an explicit choice.

### Run catalog and workflow activity

The recording's viewer-state.json is now the explicit catalog: currentScene plus scene id, label and stateFile records. All run labels, selections, outputs and stages come from state. The legacy run-state launchd service was stopped and its plist moved beside the recording, preventing old stages from being republished. Scene profiles resolve their own relative artifact paths; unknown selections fail rather than silently falling back.

The native progress publisher supports --activity-state for workflow stages and optional logs while preserving the latest geometry. It accepts activity only from the selected run directory and refreshes activity even if no new geometry arrives. The persistent rig-preview service passes this option. Six focused publisher tests passed. Browser verification shows the current 16-timestamp geometry with “Testing orientation constraints”; finishing SfM no longer labels the ongoing reconstruction complete. Reconstruction work continued during the UI repair.

During the next workflow transition, the producer was given status completed while the schema accepts complete. It rejected the activity override and fell back to the native whole-Reconstruction complete label. Root corrected the state immediately. /root/terra_handoff_check will harden this failure path: invalid explicitly configured activity must display unavailable/failed activity, never imply completed reconstruction; native fallback completion describes camera-pose estimation only. Add regression coverage and verify through the running API without stopping reconstruction.

Splat diagnostic progress will publish through an explicit --activity-state destination in the run data, not frontend edits. /root/terra_sample_quality owns guarded trainer progress/activity output; /root/terra_handoff_check owns optional artifact paths in the existing activity override, rebased relative to that state file, with no reuse across runs. Display only saved stable checkpoints and preserve the matching 138-pose scene. Training completion advances to pending image comparison, not overall completion.

- 2026-11-16: Canvas-only touch capture owns viewport gestures. One finger rotates using the active mode; two fingers pan the scene and leave Follow Track, with centroid reset on finger-count changes. Controls outside the canvas retain normal touch behavior. Automated gesture-state and viewer build checks cover transitions; physical phone verification remains pending.

### 2026-11-16: direct LAN access

The operator explicitly requested direct port access without pairing. Root restarted the existing viewer service with `SPHEREDIM_HOST=0.0.0.0`, verified HTTP200 on `10.173.10.174:5178` and localhost, stopped the obsolete pairing proxy, and removed its source/tests. Canvas-scoped touch handling remains the separate viewer worker change.

- 2026-11-16: Added simultaneous two-finger pinch and pan, canvas-origin non-passive touch scroll suppression, and the in-place viewport representation selector. Simulated Chrome touch input changed the view without page scroll; physical phone validation remains pending.

- 2026-11-16: Publish completed higher-resolution candidate checkpoints in the preview scene catalog for inspection, including candidates that did not win a quality comparison. Make the 8,000-step continuation the initial scene; preserve the prior 7,000-step and other scenes separately.

- 2026-11-16: Publish each completed 8,300-step loss comparison as its own scene, retaining the 8,000-step selection and live activity. Distinguish original loss from pixel loss and training completion from image comparison.

- 2026-11-16: Make Copy view info work on plain HTTP using a direct-gesture clipboard fallback, with honest failure handling and the existing payload intact.

- 2026-11-16: Verified Copy view info in Chrome on localhost and the LAN HTTP address. Clipboard readback contained the test scene and camera; physical phone verification remains pending. The synchronous fallback restores the previous focus and uses 16px text to avoid iOS focus zoom.

- 2026-11-16: Investigate and fix switching to earlier reconstruction scenes end to end; verify actual rendering and matching tracks across the catalog.

- 2026-11-16: Support an optional validated state-provided initial view so copied camera reports can be reproduced independently; use it to verify distinct scene artifacts and preserve ordinary camera behavior when absent.

- 2026-11-16: The isolated viewer reproduced the supplied orbit camera and rendered its clock/wall view; all six checked scenes initialized Spark with counts matching their PLY vertex headers and retained 412 track frames. A separate track import retained the supplied quaternion over subsequent polls and matched the selected track pose position. The temporary test server and profiles were removed; the screenshot remains at /private/tmp/spheredim-clock-view.png.

### Live job dock

The selected cutting room design keeps the active job in the header and reserves a bottom dock for measurements, stage history and logs. The scene selector describes the displayed artifact. The publisher provides measured splat counts, elapsed time, trainer ETA, device, resolution and preview schedule. The chart ends at the last observed step. A changed geometry version refreshes the full scene on the next poll.

Verified the live 3,000 and 6,000 step previews, a prior base model with a different camera path, sparse rendering, the timeline and controls, and the active log. Compared the desktop design with the live viewer at the same aspect ratio and tested narrow desktop and phone layouts in the browser. All 14 viewer test files, the state publisher test, the production build and 12 native runner and telemetry tests passed. Physical phone testing remains open.
