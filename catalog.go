package main

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

const baselineProjection = "PCA of standardized audio descriptors (baseline)"

type ScanStatus struct {
	Running bool   `json:"running"`
	Scanned int    `json:"scanned"`
	Total   int    `json:"total"`
	Current string `json:"current"`
	Error   string `json:"error"`
}

func cloneLibrary(lib Library) Library {
	lib.Roots = append([]string{}, lib.Roots...)
	lib.Errors = append([]string{}, lib.Errors...)
	lib.Samples = append([]Sample{}, lib.Samples...)
	return lib
}
func supportedAudio(path string) bool {
	switch strings.ToLower(filepath.Ext(path)) {
	case ".wav", ".wave", ".aif", ".aiff", ".flac", ".mp3", ".m4a", ".ogg":
		return true
	}
	return false
}
func (a *App) GetScanStatus() ScanStatus {
	a.awaitReady()
	a.mu.RLock()
	defer a.mu.RUnlock()
	return a.scan
}
func (a *App) reserveScan() error {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.storeLoadError != "" {
		return fmt.Errorf("%s; existing catalog was preserved", a.storeLoadError)
	}
	a.learnedMu.Lock()
	defer a.learnedMu.Unlock()
	if a.scan.Running {
		return fmt.Errorf("a scan is already running")
	}
	if a.learnedState.State == "running" || a.learnedState.State == "cancelling" {
		return fmt.Errorf("audio analysis is already running")
	}
	a.scan = ScanStatus{Running: true}
	return nil
}
func validateRoot(root string) (string, error) {
	abs, err := filepath.Abs(root)
	if err != nil {
		return "", err
	}
	info, err := os.Stat(abs)
	if err != nil {
		return "", err
	}
	if !info.IsDir() {
		return "", fmt.Errorf("not a directory: %s", abs)
	}
	return filepath.Clean(abs), nil
}
func (a *App) StartScanDirectory(root string) error {
	return a.StartScanDirectories([]string{root})
}

// StartScanDirectories validates the whole batch before starting a single scan
// and learned-analysis job. An invalid root leaves the catalog untouched.
func (a *App) StartScanDirectories(roots []string) error {
	a.awaitReady()
	if len(roots) == 0 {
		return fmt.Errorf("choose at least one folder")
	}
	abs := make([]string, 0, len(roots))
	for _, root := range roots {
		path, err := validateRoot(root)
		if err != nil {
			return err
		}
		abs = append(abs, path)
	}
	if err := a.reserveScan(); err != nil {
		return err
	}
	go a.runScanWithMode(abs, false)
	return nil
}
func (a *App) StartRescan() error {
	a.awaitReady()
	if err := a.reserveScan(); err != nil {
		return err
	}
	go a.runScan("")
	return nil
}

// ScanDirectory provides the original synchronous API and adds the chosen folder.
func (a *App) ScanDirectory(root string) (Library, error) {
	a.awaitReady()
	abs, err := validateRoot(root)
	if err != nil {
		return Library{}, err
	}
	if err = a.reserveScan(); err != nil {
		return Library{}, err
	}
	a.runScan(abs)
	status := a.GetScanStatus()
	if status.Error != "" {
		return a.GetLibrary(), fmt.Errorf("%s", status.Error)
	}
	return a.GetLibrary(), nil
}
func (a *App) runScan(addRoot string) {
	var roots []string
	if addRoot != "" {
		roots = []string{addRoot}
	}
	a.runScanWithMode(roots, false)
}

// A descriptor-only upgrade does not need to rerun the learned model or move
// the user's existing map. New, changed or removed audio still requires it.
func (a *App) runCharacterMigration() { a.runScanWithMode(nil, true) }

func (a *App) runScanWithMode(addRoots []string, migration bool) {
	changed, err := a.scanRoots(addRoots)
	a.mu.Lock()
	a.scan.Running = false
	a.scan.Current = ""
	if err != nil {
		a.scan.Error = err.Error()
	}
	shouldAnalyze := a.autoLearn && err == nil && len(a.library.Samples) > 0 && (!migration || changed)
	a.mu.Unlock()
	if shouldAnalyze {
		_ = a.StartLearnedAnalysis()
	}
}
func (a *App) scanRoots(addRoots []string) (bool, error) {
	a.mu.RLock()
	old := cloneLibrary(a.library)
	a.mu.RUnlock()
	roots := append([]string{}, old.Roots...)
	for _, addRoot := range addRoots {
		found := false
		for _, r := range roots {
			if r == addRoot {
				found = true
			}
		}
		if !found {
			roots = append(roots, addRoot)
		}
	}
	previous := map[string]Sample{}
	for _, s := range old.Samples {
		previous[s.Path] = s
	}
	discovered := map[string]os.FileInfo{}
	failures := []string{}
	failedRoots := map[string]bool{}
	for _, root := range roots {
		err := filepath.WalkDir(root, func(path string, entry os.DirEntry, walkErr error) error {
			if walkErr != nil {
				failures = append(failures, fmt.Sprintf("%s: %v", path, walkErr))
				failedRoots[root] = true
				return nil
			}
			if entry.IsDir() || entry.Type()&os.ModeSymlink != 0 || !supportedAudio(path) {
				return nil
			}
			info, err := entry.Info()
			if err != nil {
				failures = append(failures, fmt.Sprintf("%s: %v", path, err))
				failedRoots[root] = true
				return nil
			}
			discovered[path] = info
			return nil
		})
		if err != nil {
			failures = append(failures, fmt.Sprintf("%s: %v", root, err))
			failedRoots[root] = true
		}
	}
	paths := make([]string, 0, len(discovered))
	for path := range discovered {
		paths = append(paths, path)
	}
	sort.Strings(paths)
	a.mu.Lock()
	a.scan.Total = len(paths)
	a.mu.Unlock()
	samples := make([]Sample, 0, len(paths))
	// Spool new landmarks per file, not for the entire library in RAM. The
	// temporary files stay private and live until the SQLite transaction ends.
	spoolDir := ""
	defer func() {
		if spoolDir != "" {
			_ = os.RemoveAll(spoolDir)
		}
	}()
	spool := func(s *Sample) error {
		if s.landmarks == nil {
			return nil
		}
		s.landmarkCount = len(s.landmarks)
		if s.landmarkCount > 0 {
			if spoolDir == "" {
				var err error
				spoolDir, err = os.MkdirTemp("", "sample-space-landmarks-")
				if err != nil {
					return err
				}
			}
			path, err := spoolLandmarks(spoolDir, s.landmarks)
			if err != nil {
				return err
			}
			s.landmarkSpool = path
		}
		s.landmarks = nil
		return nil
	}
	changed := len(roots) != len(old.Roots)
	for _, path := range paths {
		a.mu.Lock()
		a.scan.Current = path
		a.mu.Unlock()
		info := discovered[path]
		prior, ok := previous[path]
		if ok && prior.Size == info.Size() && prior.ModTime == info.ModTime().UnixNano() && len(prior.features) > 0 && prior.landmarkVersion == currentLandmarkVersion {
			if prior.Character == nil || prior.Character.Version != soundCharacterVersion {
				character, err := measureCharacterFile(path, prior.Fingerprint)
				if errors.Is(err, errCharacterSourceChanged) {
					updated, analyzeErr := analyzeFile(path)
					if analyzeErr != nil {
						failures = append(failures, fmt.Sprintf("%s: character analysis: %v", path, analyzeErr))
					} else {
						prior = updated
						changed = true
					}
				} else if err != nil {
					failures = append(failures, fmt.Sprintf("%s: character analysis: %v", path, err))
				} else {
					prior.Character = character
				}
			}
			if err := spool(&prior); err != nil {
				return false, fmt.Errorf("spool landmarks: %w", err)
			}
			samples = append(samples, prior)
		} else {
			s, err := analyzeFile(path)
			if err != nil {
				failures = append(failures, fmt.Sprintf("%s: %v", path, err))
				if ok {
					samples = append(samples, prior)
				}
			} else {
				if err := spool(&s); err != nil {
					return false, fmt.Errorf("spool landmarks: %w", err)
				}
				samples = append(samples, s)
				changed = true
			}
		}
		delete(previous, path)
		a.mu.Lock()
		a.scan.Scanned++
		a.mu.Unlock()
	}
	// An unreadable folder is not proof of deletion. Keep its old entries until a successful scan.
	for path, s := range previous {
		preserve := false
		for root := range failedRoots {
			rel, err := filepath.Rel(root, path)
			if err == nil && rel != ".." && !strings.HasPrefix(rel, ".."+string(os.PathSeparator)) {
				preserve = true
				break
			}
		}
		if preserve {
			samples = append(samples, s)
		} else {
			changed = true
		}
	}
	sort.Slice(samples, func(i, j int) bool { return samples[i].Path < samples[j].Path })
	lib := Library{Roots: roots, Samples: samples, Errors: failures, Projection: old.Projection}
	if len(roots) > 0 {
		lib.Root = roots[0]
	}
	if changed || lib.Projection == "" {
		project(lib.Samples)
		lib.Projection = baselineProjection
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	previousLibrary := a.library
	a.library = lib
	if err := a.saveLibraryLocked(); err != nil {
		a.library = previousLibrary
		return false, fmt.Errorf("saving library: %w", err)
	}
	for i := range a.library.Samples {
		a.library.Samples[i].landmarkSpool = ""
	}
	return changed, nil
}
func (a *App) RemoveRoot(root string) (Library, error) {
	a.awaitReady()
	a.mu.Lock()
	a.learnedMu.Lock()
	lib, err := a.removeRootLocked(root)
	shouldAnalyze := err == nil && a.autoLearn && len(lib.Samples) > 0
	a.learnedMu.Unlock()
	a.mu.Unlock()
	if shouldAnalyze {
		_ = a.StartLearnedAnalysis()
	}
	return lib, err
}

// removeRootLocked holds both a.mu and a.learnedMu, in that order.
func (a *App) removeRootLocked(root string) (Library, error) {
	if a.storeLoadError != "" {
		return cloneLibrary(a.library), fmt.Errorf("%s; existing catalog was preserved", a.storeLoadError)
	}
	if a.scan.Running {
		return cloneLibrary(a.library), fmt.Errorf("a scan is running")
	}
	if a.learnedState.State == "running" || a.learnedState.State == "cancelling" {
		return cloneLibrary(a.library), fmt.Errorf("audio analysis is running")
	}
	roots := make([]string, 0, len(a.library.Roots))
	found := false
	for _, r := range a.library.Roots {
		if r == root {
			found = true
		} else {
			roots = append(roots, r)
		}
	}
	if !found {
		return cloneLibrary(a.library), fmt.Errorf("folder is not in library")
	}
	// Keep samples belonging to another selected root, including nested roots.
	samples := make([]Sample, 0, len(a.library.Samples))
	for _, s := range a.library.Samples {
		for _, r := range roots {
			rel, err := filepath.Rel(r, s.Path)
			if err == nil && rel != ".." && !strings.HasPrefix(rel, ".."+string(os.PathSeparator)) {
				samples = append(samples, s)
				break
			}
		}
	}
	previousLibrary := cloneLibrary(a.library)
	a.library.Roots = roots
	a.library.Samples = samples
	a.library.Root = ""
	if len(roots) > 0 {
		a.library.Root = roots[0]
	}
	project(a.library.Samples)
	a.library.Projection = baselineProjection
	if err := a.saveLibraryLocked(); err != nil {
		a.library = previousLibrary
		return cloneLibrary(a.library), err
	}
	return cloneLibrary(a.library), nil
}
