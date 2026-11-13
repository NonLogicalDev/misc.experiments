package main

import (
	"context"
	"database/sql"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"math"
	"net/url"
	"os"
	"path/filepath"
	"sample-space/fingerprint"

	_ "modernc.org/sqlite"
)

// Legacy types are used only to migrate the original JSON catalog. The original
// remains untouched; a temporary database is installed only after verification.
type storedSample struct {
	Sample           Sample                 `json:"sample"`
	Features         []float64              `json:"features"`
	Embedding        []float64              `json:"embedding,omitempty"`
	EmbeddingVersion string                 `json:"embeddingVersion,omitempty"`
	Landmarks        []fingerprint.Landmark `json:"landmarks,omitempty"`
	LandmarkVersion  string                 `json:"landmarkVersion,omitempty"`
}
type storedLibrary struct {
	Version int            `json:"version"`
	Library Library        `json:"library"`
	Samples []storedSample `json:"samples"`
}

func defaultStorePath() string {
	dir, err := os.UserConfigDir()
	if err != nil {
		return ""
	}
	return filepath.Join(dir, "Sample Space", "catalog.sqlite")
}
func openCatalog(path string) (*sql.DB, error) {
	u := url.URL{Scheme: "file", Path: path}
	q := u.Query()
	// Opening an existing catalog must never create a replacement if it vanished.
	q.Set("mode", "rw")
	q.Set("_pragma", "busy_timeout(5000)")
	u.RawQuery = q.Encode()
	db, err := sql.Open("sqlite", u.String())
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	if err = db.Ping(); err != nil {
		db.Close()
		return nil, err
	}
	return db, nil
}

const schemaSQL = `
CREATE TABLE IF NOT EXISTS catalog (singleton INTEGER PRIMARY KEY CHECK(singleton=1), version INTEGER NOT NULL, revision INTEGER NOT NULL, library BLOB NOT NULL);
CREATE TABLE IF NOT EXISTS samples (id TEXT PRIMARY KEY, path TEXT NOT NULL UNIQUE, metadata BLOB NOT NULL, features BLOB NOT NULL, embedding BLOB NOT NULL, embedding_version TEXT NOT NULL, fingerprint TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS landmarks (sample_id TEXT PRIMARY KEY REFERENCES samples(id) ON DELETE CASCADE, fingerprint TEXT NOT NULL, version TEXT NOT NULL, count INTEGER NOT NULL, data BLOB NOT NULL);
CREATE INDEX IF NOT EXISTS samples_path_idx ON samples(path);
`

func floatsBlob(values []float64) []byte {
	out := make([]byte, 8*len(values))
	for i, v := range values {
		binary.LittleEndian.PutUint64(out[i*8:], math.Float64bits(v))
	}
	return out
}
func blobFloats(b []byte) ([]float64, error) {
	if len(b)%8 != 0 {
		return nil, fmt.Errorf("invalid float vector encoding")
	}
	out := make([]float64, len(b)/8)
	for i := range out {
		out[i] = math.Float64frombits(binary.LittleEndian.Uint64(b[i*8:]))
		if math.IsNaN(out[i]) || math.IsInf(out[i], 0) {
			return nil, fmt.Errorf("invalid float vector value")
		}
	}
	return out, nil
}
func landmarkBlob(values []fingerprint.Landmark) ([]byte, error) {
	out := make([]byte, len(values)*12)
	for i, v := range values {
		if v.Time < 0 || uint64(v.Time) > math.MaxUint32 {
			return nil, fmt.Errorf("landmark time out of range")
		}
		binary.LittleEndian.PutUint64(out[i*12:], v.Hash)
		binary.LittleEndian.PutUint32(out[i*12+8:], uint32(v.Time))
	}
	return out, nil
}
func blobLandmarks(b []byte) ([]fingerprint.Landmark, error) {
	if len(b)%12 != 0 {
		return nil, fmt.Errorf("invalid landmark encoding")
	}
	out := make([]fingerprint.Landmark, len(b)/12)
	for i := range out {
		out[i] = fingerprint.Landmark{Hash: binary.LittleEndian.Uint64(b[i*12:]), Time: int(binary.LittleEndian.Uint32(b[i*12+8:]))}
	}
	return out, nil
}

// writeCatalog writes one transaction. The upsert condition avoids rewriting
// unchanged feature and embedding records, while landmark blobs are only
// regenerated when the source fingerprint or landmark algorithm changes.
func writeCatalog(db *sql.DB, lib Library, revision int64) error {
	tx, err := db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err = tx.Exec(schemaSQL); err != nil {
		return err
	}
	metadata := cloneLibrary(lib)
	metadata.Samples = nil
	mb, err := json.Marshal(metadata)
	if err != nil {
		return err
	}
	var result sql.Result
	if revision == 0 {
		result, err = tx.Exec(`INSERT OR IGNORE INTO catalog VALUES(1,1,1,?)`, mb)
	} else {
		result, err = tx.Exec(`UPDATE catalog SET library=?,revision=revision+1 WHERE singleton=1 AND version=1 AND revision=?`, mb, revision)
	}
	if err != nil {
		return err
	}
	if count, e := result.RowsAffected(); e != nil || count != 1 {
		return fmt.Errorf("catalog changed in another app instance; reload before saving")
	}
	// Record IDs seen in this transaction, then delete only rows no longer present.
	if _, err = tx.Exec(`CREATE TEMP TABLE IF NOT EXISTS seen_samples(id TEXT PRIMARY KEY); DELETE FROM seen_samples`); err != nil {
		return err
	}
	stmt, err := tx.Prepare(`INSERT INTO samples(id,path,metadata,features,embedding,embedding_version,fingerprint) VALUES(?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET path=excluded.path,metadata=excluded.metadata,features=excluded.features,embedding=excluded.embedding,embedding_version=excluded.embedding_version,fingerprint=excluded.fingerprint WHERE samples.path!=excluded.path OR samples.metadata!=excluded.metadata OR samples.features!=excluded.features OR samples.embedding!=excluded.embedding OR samples.embedding_version!=excluded.embedding_version OR samples.fingerprint!=excluded.fingerprint`)
	if err != nil {
		return err
	}
	defer stmt.Close()
	landStmt, err := tx.Prepare(`INSERT INTO landmarks(sample_id,fingerprint,version,count,data) VALUES(?,?,?,?,?) ON CONFLICT(sample_id) DO UPDATE SET fingerprint=excluded.fingerprint,version=excluded.version,count=excluded.count,data=excluded.data`)
	if err != nil {
		return err
	}
	defer landStmt.Close()
	for _, s := range lib.Samples {
		if s.ID == "" || s.Path == "" {
			return fmt.Errorf("invalid sample identity")
		}
		b, e := json.Marshal(s)
		if e != nil {
			return e
		}
		if _, e = stmt.Exec(s.ID, s.Path, b, floatsBlob(s.features), floatsBlob(s.embedding), s.embeddingVersion, s.Fingerprint); e != nil {
			return e
		}
		if _, e = tx.Exec(`INSERT INTO seen_samples VALUES(?)`, s.ID); e != nil {
			return e
		}
		var fp, version string
		var count int
		e = tx.QueryRow(`SELECT fingerprint,version,count FROM landmarks WHERE sample_id=?`, s.ID).Scan(&fp, &version, &count)
		if e != nil && e != sql.ErrNoRows {
			return e
		}
		landmarkCount := s.landmarkCount
		if s.landmarks != nil {
			landmarkCount = len(s.landmarks)
		}
		if e == sql.ErrNoRows || fp != s.Fingerprint || version != s.landmarkVersion || count != landmarkCount {
			var data []byte
			if s.landmarkSpool != "" {
				data, e = os.ReadFile(s.landmarkSpool)
			} else {
				data, e = landmarkBlob(s.landmarks)
			}
			if e != nil {
				return e
			}
			if len(data) != landmarkCount*12 {
				return fmt.Errorf("landmark spool count mismatch for %s", s.Name)
			}
			if _, e = landStmt.Exec(s.ID, s.Fingerprint, s.landmarkVersion, landmarkCount, data); e != nil {
				return e
			}
		}
	}
	// Delete children explicitly; foreign_keys cannot be enabled after BEGIN.
	if _, err = tx.Exec(`DELETE FROM landmarks WHERE sample_id NOT IN (SELECT id FROM seen_samples); DELETE FROM samples WHERE id NOT IN (SELECT id FROM seen_samples)`); err != nil {
		return err
	}
	return tx.Commit()
}
func readCatalog(db *sql.DB) (Library, int64, error) {
	var check string
	if err := db.QueryRow(`PRAGMA quick_check`).Scan(&check); err != nil || check != "ok" {
		return Library{}, 0, fmt.Errorf("SQLite integrity check failed: %s %v", check, err)
	}
	tx, err := db.BeginTx(context.Background(), &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return Library{}, 0, err
	}
	defer tx.Rollback()
	var version int
	var revision int64
	var b []byte
	if err := tx.QueryRow(`SELECT version,revision,library FROM catalog WHERE singleton=1`).Scan(&version, &revision, &b); err != nil {
		return Library{}, 0, err
	}
	if version != 1 {
		return Library{}, 0, fmt.Errorf("unsupported catalog version %d", version)
	}
	var lib Library
	if err := json.Unmarshal(b, &lib); err != nil {
		return Library{}, 0, err
	}
	lib.Samples = []Sample{}
	rows, err := tx.Query(`SELECT s.metadata,s.features,s.embedding,s.embedding_version,coalesce(l.version,''),coalesce(l.count,0),coalesce(length(l.data),0) FROM samples s LEFT JOIN landmarks l ON l.sample_id=s.id ORDER BY s.path`)
	if err != nil {
		return Library{}, 0, err
	}
	defer rows.Close()
	for rows.Next() {
		var meta, fb, eb []byte
		var ev, lv string
		var count, bytes int
		if err = rows.Scan(&meta, &fb, &eb, &ev, &lv, &count, &bytes); err != nil {
			return Library{}, 0, err
		}
		var s Sample
		if err = json.Unmarshal(meta, &s); err != nil {
			return Library{}, 0, err
		}
		if s.ID == "" || s.Path == "" {
			return Library{}, 0, fmt.Errorf("invalid sample identity")
		}
		if s.features, err = blobFloats(fb); err != nil {
			return Library{}, 0, err
		}
		if s.embedding, err = blobFloats(eb); err != nil {
			return Library{}, 0, err
		}
		if count < 0 || count > math.MaxInt/12 || count*12 != bytes {
			return Library{}, 0, fmt.Errorf("invalid landmark count")
		}
		s.embeddingVersion, s.landmarkVersion, s.landmarkCount = ev, lv, count
		lib.Samples = append(lib.Samples, s)
	}
	if err = rows.Err(); err != nil {
		return Library{}, 0, err
	}
	if err = rows.Close(); err != nil {
		return Library{}, 0, err
	}
	if err = tx.Commit(); err != nil {
		return Library{}, 0, err
	}
	if lib.Roots == nil {
		lib.Roots = []string{}
	}
	if lib.Errors == nil {
		lib.Errors = []string{}
	}
	return lib, revision, nil
}
func newAppWithStore(path string) *App {
	a := &App{storePath: path, library: Library{Roots: []string{}, Samples: []Sample{}, Errors: []string{}, Projection: baselineProjection}}
	fail := func(err error) *App {
		a.storeLoadError = fmt.Sprintf("could not load catalog: %v", err)
		a.library.Errors = append(a.library.Errors, a.storeLoadError)
		return a
	}
	if path == "" {
		return fail(fmt.Errorf("catalog location unavailable"))
	}
	_, err := os.Stat(path)
	if os.IsNotExist(err) && filepath.Base(path) == "catalog.sqlite" {
		legacy := filepath.Join(filepath.Dir(path), "catalog.json")
		if _, e := os.Stat(legacy); e == nil {
			if e = migrateJSONCatalog(legacy, path); e != nil {
				return fail(e)
			}
		} else if !os.IsNotExist(e) {
			return fail(e)
		}
		_, err = os.Stat(path)
	}
	if os.IsNotExist(err) {
		return a
	}
	if err != nil {
		return fail(err)
	}
	db, err := openCatalog(path)
	if err != nil {
		return fail(err)
	}
	defer db.Close()
	a.library, a.storeRevision, err = readCatalog(db)
	if err != nil {
		a.library = Library{Roots: []string{}, Samples: []Sample{}, Errors: []string{}, Projection: baselineProjection}
		return fail(err)
	}
	return a
}
func (a *App) saveLibraryLocked() error {
	if a.storeLoadError != "" {
		return fmt.Errorf("%s; existing catalog was preserved", a.storeLoadError)
	}
	if a.storePath == "" {
		return fmt.Errorf("catalog location is unavailable")
	}
	if err := os.MkdirAll(filepath.Dir(a.storePath), 0700); err != nil {
		return err
	}
	if _, err := os.Stat(a.storePath); os.IsNotExist(err) {
		if a.storeRevision != 0 {
			return fmt.Errorf("catalog disappeared; refusing to replace it")
		}
		if err = installNewCatalog(a.library, a.storePath); err != nil {
			return err
		}
		a.storeRevision = 1
		return nil
	} else if err != nil {
		return err
	}
	db, err := openCatalog(a.storePath)
	if err != nil {
		return err
	}
	defer db.Close()
	if err = writeCatalog(db, a.library, a.storeRevision); err != nil {
		return err
	}
	a.storeRevision++
	return nil
}

// saveEmbeddingsLocked checkpoints only the supplied embeddings. The catalog
// must already exist, and the caller holds a.mu and restores memory on failure.
// Revision and fingerprint checks prevent stale jobs from saving against a
// changed library. The map and unrelated sample data are not modified.
func (a *App) saveEmbeddingsLocked(samples []Sample) error {
	if a.storeLoadError != "" || a.storePath == "" || a.storeRevision == 0 {
		return fmt.Errorf("catalog is not available for embedding checkpoint")
	}
	if len(samples) == 0 {
		return nil
	}
	db, err := openCatalog(a.storePath)
	if err != nil {
		return err
	}
	defer db.Close()
	tx, err := db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	result, err := tx.Exec(`UPDATE catalog SET revision=revision+1 WHERE singleton=1 AND version=1 AND revision=?`, a.storeRevision)
	if err != nil {
		return err
	}
	if n, e := result.RowsAffected(); e != nil || n != 1 {
		return fmt.Errorf("catalog changed in another app instance; reload before saving")
	}
	stmt, err := tx.Prepare(`UPDATE samples SET embedding=?, embedding_version=? WHERE id=? AND fingerprint=?`)
	if err != nil {
		return err
	}
	defer stmt.Close()
	seen := make(map[string]bool, len(samples))
	for _, s := range samples {
		if s.ID == "" || s.Fingerprint == "" || seen[s.ID] {
			return fmt.Errorf("invalid or duplicate embedding sample")
		}
		seen[s.ID] = true
		result, err = stmt.Exec(floatsBlob(s.embedding), s.embeddingVersion, s.ID, s.Fingerprint)
		if err != nil {
			return err
		}
		if n, e := result.RowsAffected(); e != nil || n != 1 {
			return fmt.Errorf("sample changed before embedding checkpoint: %s", s.Name)
		}
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	a.storeRevision++
	return nil
}
func migrateJSONCatalog(source, target string) error {
	raw, err := os.ReadFile(source)
	if err != nil {
		return fmt.Errorf("read legacy catalog: %w", err)
	}
	var old storedLibrary
	if err = json.Unmarshal(raw, &old); err != nil || old.Version != 1 {
		return fmt.Errorf("legacy catalog is invalid or unsupported")
	}
	lib := old.Library
	lib.Samples = make([]Sample, 0, len(old.Samples))
	for _, entry := range old.Samples {
		s := entry.Sample
		s.features, s.embedding, s.embeddingVersion = entry.Features, entry.Embedding, entry.EmbeddingVersion
		s.landmarks, s.landmarkVersion = entry.Landmarks, entry.LandmarkVersion
		lib.Samples = append(lib.Samples, s)
	}
	return installNewCatalog(lib, target)
}

// Install a complete, verified database without exposing a half-written file.
func installNewCatalog(lib Library, target string) error {
	dir := filepath.Dir(target)
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	f, err := os.CreateTemp(dir, ".catalog-migration-*.sqlite")
	if err != nil {
		return err
	}
	tmp := f.Name()
	defer os.Remove(tmp)
	if err = f.Close(); err != nil {
		return err
	}
	db, err := openCatalog(tmp)
	if err != nil {
		return err
	}
	if err = writeCatalog(db, lib, 0); err == nil {
		var restored Library
		restored, _, err = readCatalog(db)
		if err == nil && len(restored.Samples) != len(lib.Samples) {
			err = fmt.Errorf("migrated sample count mismatch")
		}
	}
	closeErr := db.Close()
	if err != nil {
		return fmt.Errorf("migrate catalog: %w", err)
	}
	if closeErr != nil {
		return closeErr
	}
	// Link gives atomic no-replace installation, unlike Rename which can overwrite
	// another process's catalog. Both files are on the same filesystem.
	if err = os.Link(tmp, target); err != nil {
		return fmt.Errorf("install migrated catalog: %w", err)
	}
	return nil
}
