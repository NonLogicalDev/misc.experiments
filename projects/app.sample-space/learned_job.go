package main

import (
	"bufio"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

// Bump whenever preprocessing or embedding generation changes, to invalidate caches.
const learnedPipelineRevision = "sample-space-clap-preprocessing-v2"

// A small batch limits lost work on cancellation without a transaction for
// every sound. The model remains loaded in the sidecar between batches.
const learnedCheckpointBatchSize = 16

// LearnedStatus describes a local analysis job. Completed counts files attempted, not successes.
type LearnedStatus struct {
	State     string   `json:"state"`
	Message   string   `json:"message"`
	Completed int      `json:"completed"`
	Total     int      `json:"total"`
	Errors    []string `json:"errors"`
}

type SimilarityMatch struct {
	SampleID string  `json:"sampleId"`
	Name     string  `json:"name"`
	Score    float64 `json:"score"`
}

type jobEntry struct {
	ID          string    `json:"id"`
	Path        string    `json:"path"`
	Fingerprint string    `json:"fingerprint"`
	Embedding   []float64 `json:"embedding,omitempty"`
}

func (a *App) GetLearnedStatus() LearnedStatus {
	a.awaitReady()
	a.learnedMu.Lock()
	defer a.learnedMu.Unlock()
	s := a.learnedState
	if s.State == "" {
		s.State = "idle"
	}
	s.Errors = append([]string{}, s.Errors...)
	return s
}
func (a *App) setLearnedStatus(s LearnedStatus) {
	a.learnedMu.Lock()
	defer a.learnedMu.Unlock()
	if a.learnedState.State == "cancelling" && s.State == "running" {
		return
	}
	a.learnedState = s
}

// CancelAnalysis requests cancellation and leaves the job busy until its child exits.
func (a *App) CancelAnalysis() error {
	a.awaitReady()
	a.learnedMu.Lock()
	defer a.learnedMu.Unlock()
	if a.learnedState.State == "cancelling" {
		return nil
	}
	if a.learnedState.State != "running" || a.learnedCancel == nil {
		return nil
	}
	a.learnedState.State = "cancelling"
	a.learnedState.Message = "Stopping local analysis"
	a.learnedCancel()
	return nil
}

// StartLearnedAnalysis starts a local job; it never sends sample audio to a service.
func (a *App) StartLearnedAnalysis() error {
	a.awaitReady()
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.scan.Running {
		return fmt.Errorf("wait for the library scan to finish")
	}
	a.learnedMu.Lock()
	defer a.learnedMu.Unlock()
	if a.learnedState.State == "running" || a.learnedState.State == "cancelling" {
		return fmt.Errorf("analysis is already running")
	}
	if len(a.library.Samples) == 0 {
		return fmt.Errorf("add samples before running analysis")
	}
	samples := append([]Sample(nil), a.library.Samples...)
	ctx, cancel := context.WithCancel(context.Background())
	a.learnedCancel = cancel
	a.learnedState = LearnedStatus{State: "running", Message: "Preparing local model and analysis environment", Total: len(samples), Errors: []string{}}
	go a.runLearnedAnalysis(ctx, samples)
	return nil
}

func findAnalysisDirectory() (string, error) {
	if p := os.Getenv("SAMPLE_SPACE_ANALYSIS_DIR"); p != "" {
		if _, err := os.Stat(filepath.Join(p, "sample_space_analysis", "__main__.py")); err != nil {
			return "", fmt.Errorf("invalid SAMPLE_SPACE_ANALYSIS_DIR: %w", err)
		}
		return p, nil
	}
	var roots []string
	if wd, err := os.Getwd(); err == nil {
		roots = append(roots, wd)
	}
	if exe, err := os.Executable(); err == nil {
		roots = append(roots, filepath.Dir(exe), filepath.Join(filepath.Dir(exe), "..", "Resources"))
	}
	if home, err := os.UserHomeDir(); err == nil {
		roots = append(roots, filepath.Join(home, "Projects", "remote", "github.com", "NonLogicalDev", "misc.experiments", "projects", "app.sample-space"))
	}
	for _, root := range roots {
		p := filepath.Join(root, "analysis")
		if _, err := os.Stat(filepath.Join(p, "sample_space_analysis", "__main__.py")); err == nil {
			return p, nil
		}
	}
	return "", fmt.Errorf("audio analysis files not found; set SAMPLE_SPACE_ANALYSIS_DIR to the project's analysis directory")
}

func findUV() (string, error) {
	if p, err := exec.LookPath("uv"); err == nil {
		return p, nil
	}
	if home, err := os.UserHomeDir(); err == nil {
		for _, p := range []string{filepath.Join(home, ".local", "bin", "uv"), filepath.Join(home, ".nix-profile", "bin", "uv"), "/opt/homebrew/bin/uv"} {
			if info, err := os.Stat(p); err == nil && info.Mode().IsRegular() && info.Mode()&0111 != 0 {
				return p, nil
			}
		}
	}
	return "", fmt.Errorf("uv was not found; install uv to prepare local audio analysis")
}

// Hash model weights as well as config so a changed model cannot reuse old embeddings.
func learnedModelKey(ctx context.Context, dir, revision string) (string, error) {
	h := sha256.New()
	_, _ = io.WriteString(h, revision)
	weights := "model.safetensors"
	if _, err := os.Stat(filepath.Join(dir, weights)); os.IsNotExist(err) {
		weights = "pytorch_model.bin"
	}
	for _, name := range []string{"config.json", weights} {
		f, err := os.Open(filepath.Join(dir, name))
		if err != nil {
			return "", fmt.Errorf("local CLAP model is missing %s: %w", name, err)
		}
		_, err = io.Copy(h, &contextReader{ctx: ctx, reader: f})
		closeErr := f.Close()
		if err != nil {
			return "", err
		}
		if closeErr != nil {
			return "", closeErr
		}
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

type contextReader struct {
	ctx    context.Context
	reader io.Reader
}

func (r *contextReader) Read(p []byte) (int, error) {
	if err := r.ctx.Err(); err != nil {
		return 0, err
	}
	return r.reader.Read(p)
}

func analysisCommand(ctx context.Context, name string, args ...string) *exec.Cmd {
	cmd := exec.CommandContext(ctx, name, args...)
	configureAnalysisProcess(cmd)
	cmd.WaitDelay = 2 * time.Second
	return cmd
}

func (a *App) runLearnedAnalysis(ctx context.Context, samples []Sample) {
	fail := func(err error) {
		a.mu.Lock()
		defer a.mu.Unlock()
		a.learnedMu.Lock()
		defer a.learnedMu.Unlock()
		s := a.learnedState
		if ctx.Err() != nil {
			s.State = "cancelled"
			s.Message = "Local analysis cancelled"
		} else {
			s.State = "error"
			s.Message = err.Error()
		}
		a.learnedState = s
		a.learnedCancel = nil
	}
	dir, err := findAnalysisDirectory()
	if err != nil {
		fail(err)
		return
	}
	model := os.Getenv("SAMPLE_SPACE_MODEL_DIR")
	if model == "" {
		model = filepath.Join(dir, "models", "larger_clap_music_and_speech")
	}
	key, err := learnedModelKey(ctx, model, learnedPipelineRevision)
	if err != nil {
		fail(err)
		return
	}
	uv, err := findUV()
	if err != nil {
		fail(err)
		return
	}
	entries := make([]jobEntry, 0, len(samples))
	for _, s := range samples {
		e := jobEntry{ID: s.ID, Path: s.Path, Fingerprint: s.Fingerprint}
		if s.embeddingVersion == key && len(s.embedding) > 0 {
			e.Embedding = s.embedding
		}
		entries = append(entries, e)
	}
	tmp, err := os.MkdirTemp("", "sample-space-analysis-*")
	if err != nil {
		fail(err)
		return
	}
	defer os.RemoveAll(tmp)
	input := filepath.Join(tmp, "input.json")
	output := filepath.Join(tmp, "output.json")
	b, err := json.Marshal(struct {
		Samples []jobEntry `json:"samples"`
	}{entries})
	if err != nil {
		fail(err)
		return
	}
	if err := os.WriteFile(input, b, 0600); err != nil {
		fail(err)
		return
	}
	// The package runs from the analysis directory; it need not be installed as an
	// editable project, which would otherwise trigger a build on every checkout move.
	env := append(os.Environ(), "TOKENIZERS_PARALLELISM=false", "NUMBA_NUM_THREADS=1")
	syncCmd := analysisCommand(ctx, uv, "sync", "--locked", "--no-install-project", "--directory", dir)
	syncCmd.Env = env
	if out, err := syncCmd.CombinedOutput(); err != nil {
		const maxDetail = 4096
		if len(out) > maxDetail {
			out = out[len(out)-maxDetail:]
		}
		fail(fmt.Errorf("could not prepare local analysis environment: %s", strings.TrimSpace(string(out))))
		return
	}
	cmd := analysisCommand(ctx, uv, "run", "--locked", "--no-sync", "--directory", dir, "python", "-m", "sample_space_analysis", "--input", input, "--output", output, "--model", model)
	cmd.Env = env
	stderr, err := cmd.StderrPipe()
	if err != nil {
		fail(err)
		return
	}
	cmd.Stdout = io.Discard
	if err := cmd.Start(); err != nil {
		fail(err)
		return
	}
	var tail []string
	var pending []learnedSample
	var checkpointErr error
	scanner := bufio.NewScanner(stderr)
	scanner.Buffer(make([]byte, 4096), 1024*1024)
	for scanner.Scan() {
		line := scanner.Text()
		if strings.HasPrefix(line, "SAMPLE_SPACE_EMBEDDING ") {
			var entry learnedSample
			if err := json.Unmarshal([]byte(strings.TrimPrefix(line, "SAMPLE_SPACE_EMBEDDING ")), &entry); err != nil {
				checkpointErr = fmt.Errorf("invalid incremental analysis output: %w", err)
			} else {
				pending = append(pending, entry)
				if len(pending) >= learnedCheckpointBatchSize {
					checkpointErr = a.saveLearnedBatch(ctx, pending, key)
					pending = nil
				}
			}
			if checkpointErr != nil {
				_ = cmd.Cancel()
				break
			}
		} else if strings.HasPrefix(line, "SAMPLE_SPACE_PROGRESS ") {
			var p struct {
				Completed int `json:"completed"`
				Total     int `json:"total"`
			}
			if json.Unmarshal([]byte(strings.TrimPrefix(line, "SAMPLE_SPACE_PROGRESS ")), &p) == nil {
				// The sidecar reports the last file before it starts the UMAP fit.
				// Persist the tail so a failed fit does not discard those vectors.
				if p.Completed == p.Total && len(pending) > 0 {
					checkpointErr = a.saveLearnedBatch(ctx, pending, key)
					pending = nil
					if checkpointErr != nil {
						_ = cmd.Cancel()
						break
					}
				}
				s := a.GetLearnedStatus()
				s.Completed = p.Completed
				s.Message = "Analyzing local audio"
				a.setLearnedStatus(s)
			}
		} else {
			tail = append(tail, line)
			if len(tail) > 12 {
				tail = tail[len(tail)-12:]
			}
		}
	}
	scanErr := scanner.Err()
	waitErr := cmd.Wait()
	if checkpointErr != nil {
		fail(checkpointErr)
		return
	}
	if scanErr != nil {
		fail(scanErr)
		return
	}
	if waitErr != nil {
		fail(fmt.Errorf("local analysis failed: %s", strings.Join(tail, "\n")))
		return
	}
	// Flush a short final batch only after the sidecar has completed. Earlier
	// batches remain durable if cancellation or the later UMAP fit fails.
	if len(pending) > 0 {
		if err := a.saveLearnedBatch(ctx, pending, key); err != nil {
			fail(err)
			return
		}
	}
	data, err := os.ReadFile(output)
	if err != nil {
		fail(err)
		return
	}
	var result learnedOutput
	if err := json.Unmarshal(data, &result); err != nil {
		fail(fmt.Errorf("invalid analysis output: %w", err))
		return
	}
	warnings, err := a.applyLearnedOutputForJob(ctx, result, key, len(samples))
	if err != nil {
		fail(err)
		return
	}
	_ = warnings
}

// saveLearnedBatch checkpoints newly computed vectors without modifying the
// current map. Validate against the current file content before every write.
// The catalog save is transactional; on failure the in-memory batch is rolled back.
func (a *App) saveLearnedBatch(ctx context.Context, batch []learnedSample, key string) error {
	if key == "" {
		return fmt.Errorf("missing model version")
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return err
	}
	byID := make(map[string]int, len(a.library.Samples))
	for i := range a.library.Samples {
		byID[a.library.Samples[i].ID] = i
	}
	seen := make(map[string]bool, len(batch))
	for _, v := range batch {
		i, ok := byID[v.ID]
		if !ok || seen[v.ID] || v.Fingerprint == "" || v.Fingerprint != a.library.Samples[i].Fingerprint {
			return fmt.Errorf("incremental analysis no longer matches the library")
		}
		seen[v.ID] = true
		if len(v.Embedding) != 512 {
			return fmt.Errorf("invalid CLAP embedding size")
		}
		norm := 0.0
		for _, value := range v.Embedding {
			if math.IsNaN(value) || math.IsInf(value, 0) {
				return fmt.Errorf("invalid CLAP embedding")
			}
			norm += value * value
		}
		if norm == 0 {
			return fmt.Errorf("zero CLAP embedding")
		}
		f, err := os.Open(a.library.Samples[i].Path)
		if err != nil {
			return fmt.Errorf("sample unavailable: %s", a.library.Samples[i].Name)
		}
		h := sha256.New()
		_, err = io.Copy(h, &contextReader{ctx: ctx, reader: f})
		closeErr := f.Close()
		if err != nil || closeErr != nil || hex.EncodeToString(h.Sum(nil)) != v.Fingerprint {
			return fmt.Errorf("sample changed since analysis: %s", a.library.Samples[i].Name)
		}
	}
	old := make([]Sample, len(batch))
	updated := make([]Sample, len(batch))
	for j, v := range batch {
		i := byID[v.ID]
		old[j] = a.library.Samples[i]
		a.library.Samples[i].embedding = append([]float64(nil), v.Embedding...)
		a.library.Samples[i].embeddingVersion = key
		updated[j] = a.library.Samples[i]
	}
	if err := a.saveEmbeddingsLocked(updated); err != nil {
		for j, v := range batch {
			a.library.Samples[byID[v.ID]] = old[j]
		}
		return fmt.Errorf("save incremental analysis: %w", err)
	}
	return nil
}

// FindSimilar compares full CLAP vectors, rather than distances distorted by the 2D map.
func (a *App) FindSimilar(id string, limit int) ([]SimilarityMatch, error) {
	a.awaitReady()
	a.mu.RLock()
	defer a.mu.RUnlock()
	var source *Sample
	for i := range a.library.Samples {
		if a.library.Samples[i].ID == id {
			source = &a.library.Samples[i]
			break
		}
	}
	if source == nil {
		return nil, fmt.Errorf("sample not found")
	}
	if len(source.embedding) == 0 || source.embeddingVersion == "" {
		return nil, fmt.Errorf("run sound analysis to find similar samples")
	}
	if limit < 1 {
		limit = 20
	}
	if limit > 200 {
		limit = 200
	}
	matches := []SimilarityMatch{}
	for _, s := range a.library.Samples {
		if s.ID == id || s.embeddingVersion != source.embeddingVersion || len(s.embedding) != len(source.embedding) {
			continue
		}
		var dot, aa, bb float64
		for i, v := range source.embedding {
			dot += v * s.embedding[i]
			aa += v * v
			bb += s.embedding[i] * s.embedding[i]
		}
		if aa == 0 || bb == 0 {
			continue
		}
		score := dot / math.Sqrt(aa*bb)
		if !math.IsNaN(score) && !math.IsInf(score, 0) {
			matches = append(matches, SimilarityMatch{s.ID, s.Name, score})
		}
	}
	sort.Slice(matches, func(i, j int) bool { return matches[i].Score > matches[j].Score })
	if len(matches) > limit {
		matches = matches[:limit]
	}
	return matches, nil
}

// applyLearnedOutput rejects stale or malformed results before updating the catalog.
// A partial result retains the baseline layout to avoid mixing unrelated coordinate systems.
func (a *App) applyLearnedOutput(result learnedOutput, key string) ([]string, error) {
	return a.applyLearnedOutputForJob(nil, result, key, 0)
}

func (a *App) applyLearnedOutputForJob(ctx context.Context, result learnedOutput, key string, total int) ([]string, error) {
	if result.SchemaVersion != 1 || result.Provenance.ModelType != "CLAP" || key == "" {
		return nil, fmt.Errorf("unsupported local analysis output")
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if ctx != nil {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
	}
	byID := make(map[string]*Sample, len(a.library.Samples))
	for i := range a.library.Samples {
		byID[a.library.Samples[i].ID] = &a.library.Samples[i]
	}
	seen := make(map[string]bool, len(byID))
	warnings := []string{}
	dims := 0
	minX, minY := math.Inf(1), math.Inf(1)
	maxX, maxY := math.Inf(-1), math.Inf(-1)
	for _, v := range result.Samples {
		s, ok := byID[v.ID]
		if !ok || seen[v.ID] || v.Fingerprint == "" || v.Fingerprint != s.Fingerprint {
			return nil, fmt.Errorf("analysis no longer matches the current library")
		}
		seen[v.ID] = true
		if len(v.Embedding) == 0 {
			return nil, fmt.Errorf("empty audio embedding for %s", s.Name)
		}
		if dims == 0 {
			dims = len(v.Embedding)
		}
		if len(v.Embedding) != dims {
			return nil, fmt.Errorf("inconsistent audio embedding dimensions")
		}
		var norm float64
		for _, n := range v.Embedding {
			if math.IsNaN(n) || math.IsInf(n, 0) {
				return nil, fmt.Errorf("invalid embedding for %s", s.Name)
			}
			norm += n * n
		}
		if norm == 0 {
			return nil, fmt.Errorf("zero embedding for %s", s.Name)
		}
		f, err := os.Open(s.Path)
		if err != nil {
			return nil, fmt.Errorf("sample changed or became inaccessible: %s", s.Name)
		}
		h := sha256.New()
		var reader io.Reader = f
		if ctx != nil {
			reader = &contextReader{ctx: ctx, reader: f}
		}
		_, err = io.Copy(h, reader)
		closeErr := f.Close()
		if err != nil || closeErr != nil || hex.EncodeToString(h.Sum(nil)) != s.Fingerprint {
			return nil, fmt.Errorf("sample changed since analysis: %s", s.Name)
		}
		if len(result.Samples) >= 3 {
			if v.X == nil || v.Y == nil || math.IsNaN(*v.X) || math.IsNaN(*v.Y) || math.IsInf(*v.X, 0) || math.IsInf(*v.Y, 0) {
				return nil, fmt.Errorf("invalid learned map coordinate")
			}
			minX = math.Min(minX, *v.X)
			maxX = math.Max(maxX, *v.X)
			minY = math.Min(minY, *v.Y)
			maxY = math.Max(maxY, *v.Y)
		}
	}
	for _, e := range result.Errors {
		s, ok := byID[e.ID]
		if !ok || seen[e.ID] {
			return nil, fmt.Errorf("invalid analysis error entry")
		}
		seen[e.ID] = true
		warnings = append(warnings, fmt.Sprintf("%s: %s", s.Name, e.Error))
	}
	if len(seen) != len(byID) {
		return nil, fmt.Errorf("analysis does not cover the current library")
	}
	if len(result.Samples) == 0 {
		return nil, fmt.Errorf("no audio files could be analyzed: %s", strings.Join(warnings, "; "))
	}
	if ctx != nil {
		a.learnedMu.Lock()
		defer a.learnedMu.Unlock()
		if err := ctx.Err(); err != nil {
			return nil, err
		}
	}
	original := append([]Sample(nil), a.library.Samples...)
	oldProjection := a.library.Projection
	for _, v := range result.Samples {
		s := byID[v.ID]
		s.embedding = append([]float64(nil), v.Embedding...)
		s.embeddingVersion = key
		if len(warnings) == 0 && len(result.Samples) >= 3 {
			s.X, s.Y = 0.5, 0.5
			if maxX > minX {
				s.X = (*v.X - minX) / (maxX - minX)
			}
			if maxY > minY {
				s.Y = (*v.Y - minY) / (maxY - minY)
			}
		}
	}
	if len(warnings) == 0 && len(result.Samples) >= 3 {
		a.library.Projection = "CLAP embeddings projected with UMAP"
	}
	if err := a.saveLibraryLocked(); err != nil {
		a.library.Samples = original
		a.library.Projection = oldProjection
		return nil, fmt.Errorf("save analysis: %w", err)
	}
	if ctx != nil {
		a.learnedState.State = "complete"
		a.learnedCancel = nil
		a.learnedState.Completed = total
		a.learnedState.Errors = warnings
		if len(warnings) > 0 {
			a.learnedState.Message = fmt.Sprintf("Analysis finished with %d skipped files", len(warnings))
		} else {
			a.learnedState.Message = "Local sound analysis complete"
		}
	}
	return warnings, nil
}
