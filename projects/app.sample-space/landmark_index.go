package main

import (
	"fmt"
	"sample-space/fingerprint"
	"sort"
)

// Change this when the landmark algorithm changes; the next scan rebuilds stale entries.
const currentLandmarkVersion = "peak-pairs-16k-v2"

// matchLandmarks reads one file's complete fingerprint at a time. Keeping the
// index in SQLite avoids retaining all landmarks and their postings in RAM.
func (a *App) matchLandmarks(query []fingerprint.Landmark) ([]FingerprintMatch, error) {
	a.mu.RLock()
	defer a.mu.RUnlock()
	if a.storePath == "" || a.storeRevision == 0 || a.storeLoadError != "" {
		return nil, fmt.Errorf("catalog is not available for fingerprint matching")
	}
	db, err := openCatalog(a.storePath)
	if err != nil {
		return nil, fmt.Errorf("open fingerprint catalog: %w", err)
	}
	defer db.Close()
	tx, err := db.Begin()
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	var revision int64
	if err = tx.QueryRow(`SELECT revision FROM catalog WHERE singleton=1`).Scan(&revision); err != nil {
		return nil, err
	}
	if revision != a.storeRevision {
		return nil, fmt.Errorf("catalog changed in another app instance; reload before matching")
	}
	rows, err := tx.Query(`SELECT sample_id,fingerprint,count,data FROM landmarks WHERE version=? ORDER BY sample_id`, currentLandmarkVersion)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	type sampleInfo struct{ name, fingerprint string }
	names := make(map[string]sampleInfo, len(a.library.Samples))
	for _, s := range a.library.Samples {
		names[s.ID] = sampleInfo{s.Name, s.Fingerprint}
	}
	results := make([]FingerprintMatch, 0)
	for rows.Next() {
		var id, sourceFingerprint string
		var count int
		var data []byte
		if err = rows.Scan(&id, &sourceFingerprint, &count, &data); err != nil {
			return nil, err
		}
		info, ok := names[id]
		if !ok {
			return nil, fmt.Errorf("fingerprint catalog contains an unknown sample")
		}
		if sourceFingerprint != info.fingerprint {
			return nil, fmt.Errorf("fingerprint is stale for %s", info.name)
		}
		reference, err := blobLandmarks(data)
		if err != nil || count != len(reference) {
			return nil, fmt.Errorf("invalid fingerprint for %s", info.name)
		}
		match := fingerprint.Match(query, reference)
		if match.Votes > 0 {
			results = append(results, FingerprintMatch{SampleID: id, Name: info.name, OffsetSeconds: match.OffsetSeconds, Votes: match.Votes})
		}
	}
	if err = rows.Err(); err != nil {
		return nil, err
	}
	if err = rows.Close(); err != nil {
		return nil, err
	}
	if err = tx.Commit(); err != nil {
		return nil, err
	}
	sort.Slice(results, func(i, j int) bool {
		if results[i].Votes == results[j].Votes {
			return results[i].SampleID < results[j].SampleID
		}
		return results[i].Votes > results[j].Votes
	})
	if len(results) > 20 {
		results = results[:20]
	}
	return results, nil
}
