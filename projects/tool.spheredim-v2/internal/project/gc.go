package project

import (
	"database/sql"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"

	"google.golang.org/protobuf/types/known/timestamppb"

	pb "github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/spheredim/project/v1"
)

var ErrUnknownArtifact = errors.New("unknown artifact")

type CleanupOptions struct {
	Action         string // impact, expire, retain, gc
	IDs            []string
	Apply          bool
	IncludeImports bool
}
type CleanupReport struct {
	Action    string            `json:"action"`
	Applied   bool              `json:"applied"`
	Artifacts []*ArtifactImpact `json:"artifacts"`
	Bytes     int64             `json:"eligibleBytes"`
}

// Cleanup never infers garbage from age or lack of references. Only an explicit
// expiration permits collection. A failed unlink leaves the record expired so
// collection can retry after a partial filesystem operation or interrupted commit.
func Cleanup(root string, opts CleanupOptions) (*CleanupReport, error) {
	switch opts.Action {
	case "impact", "expire", "retain":
		if len(opts.IDs) == 0 {
			return nil, errors.New("select one or more artifact IDs")
		}
	case "gc":
	default:
		return nil, fmt.Errorf("unknown cleanup action %q", opts.Action)
	}
	if opts.Action == "impact" && opts.Apply {
		return nil, errors.New("impact is read-only")
	}
	plan := &cleanupPlan{CleanupReport: CleanupReport{Action: opts.Action, Artifacts: []*ArtifactImpact{}}}
	if err := plan.preview(root, opts); err != nil {
		return nil, err
	}
	if !opts.Apply || len(plan.Artifacts) == 0 {
		return &plan.CleanupReport, nil
	}
	if len(plan.blocked) > 0 {
		return &plan.CleanupReport, fmt.Errorf("blocked artifacts %v, no changes made", plan.blocked)
	}
	err := plan.apply(root, opts)
	plan.Applied = err == nil
	return &plan.CleanupReport, err
}

type cleanupPlan struct {
	CleanupReport
	blocked []string
	checked map[string]os.FileInfo
}

func (plan *cleanupPlan) preview(root string, opts CleanupOptions) error {
	db, err := openDB(root, "ro")
	if err != nil {
		return err
	}
	defer db.Close()
	tx, err := db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	p, err := readProject(tx)
	if err != nil {
		return err
	}
	return plan.inspect(root, tx, p, opts)
}

func (report *cleanupPlan) inspect(root string, tx *sql.Tx, p *pb.Project, opts CleanupOptions) error {
	if err := Validate(p); err != nil {
		return err
	}
	index := artifactIndex(p)
	ids := slices.Clone(opts.IDs)
	if len(ids) == 0 {
		for _, a := range p.Artifacts {
			if a.Availability == pb.Artifact_EXPIRED {
				ids = append(ids, a.Id)
			}
		}
	}
	slices.Sort(ids)
	selected := impacts{}
	for _, id := range slices.Compact(ids) {
		a := index[id]
		if a == nil {
			return fmt.Errorf("%w %q", ErrUnknownArtifact, id)
		}
		item := &ArtifactImpact{ID: id, Availability: a.Availability.String()}
		if a.RetentionTag != pb.RetentionTag_RETENTION_TAG_UNSPECIFIED {
			item.RetentionTag = a.RetentionTag.String()
		}
		selected[id] = item
		report.Artifacts = append(report.Artifacts, item)
	}
	if len(selected) == 0 {
		return nil
	}
	if err := selected.references(tx, p); err != nil {
		return err
	}
	dir, err := os.OpenRoot(root)
	if err != nil {
		return err
	}
	defer dir.Close()
	// Index other paths by resolved name too, including aliases via symlinks.
	owners := map[string][]string{}
	for _, a := range p.Artifacts {
		for _, rel := range a.Locations {
			if _, _, ok := ParseResource(rel); ok {
				continue
			}
			owners[rel] = append(owners[rel], a.Id)
			if resolved, err := resolve(root, rel); err == nil {
				owners[resolved] = append(owners[resolved], a.Id)
			}
		}
	}
	report.checked = map[string]os.FileInfo{}
	for _, item := range report.Artifacts {
		a := index[item.ID]
		if opts.Action == "retain" {
			item.Blockers = nil
			if a.Availability != pb.Artifact_EXPIRED || len(a.Locations) == 0 {
				item.Blockers = append(item.Blockers, "no expired files to retain")
			}
		}
		if a.Availability == pb.Artifact_EVICTED {
			item.Blockers = append(item.Blockers, "already evicted")
		}
		if opts.Action == "gc" && a.Availability != pb.Artifact_EXPIRED {
			item.Blockers = append(item.Blockers, "expire this artifact first")
		}
		for _, rel := range a.Locations {
			// Only local replicas contribute bytes or files to remove.
			if _, _, ok := ParseResource(rel); ok {
				continue
			}
			if strings.HasPrefix(rel, "assets/") && !opts.IncludeImports && opts.Action != "retain" {
				item.Blockers = append(item.Blockers, "imported asset "+rel+" requires --include-imports")
			}
			info, err := managedFile(dir, rel)
			if errors.Is(err, fs.ErrNotExist) {
				item.Missing = append(item.Missing, rel)
				if opts.Action == "retain" {
					item.Blockers = append(item.Blockers, "missing "+rel)
				}
				continue
			}
			if err != nil {
				item.Blockers = append(item.Blockers, err.Error())
				continue
			}
			item.Files = append(item.Files, rel)
			item.Bytes += info.Size()
			resolved, err := resolve(root, rel)
			if err != nil {
				return err
			}
			if (opts.Action == "gc" || opts.Action == "retain") && a.Digest == "" {
				item.Blockers = append(item.Blockers, "file appeared after expiration, verify before expiring again: "+rel)
			}
			if opts.Action != "retain" {
				for _, id := range owners[resolved] {
					if id != a.Id {
						item.Blockers = append(item.Blockers, "shared with "+id+": "+rel)
					}
				}
				if len(owners[rel]) > 1 {
					item.Blockers = append(item.Blockers, "duplicate path "+rel)
				}
			}
			if a.SizeBytes != nil && a.GetSizeBytes() != uint64(info.Size()) {
				item.Blockers = append(item.Blockers, "size changed: "+rel)
			}
			report.checked[rel] = info
		}
		for _, list := range []*[]string{&item.Checkpoints, &item.Graphs, &item.Tabs, &item.Attempts, &item.Blockers} {
			slices.Sort(*list)
			*list = slices.Compact(*list)
		}
		if len(item.Blockers) > 0 {
			report.blocked = append(report.blocked, item.ID)
		} else {
			report.Bytes += item.Bytes
		}
	}
	return nil
}

func (plan *cleanupPlan) apply(root string, opts CleanupOptions) error {
	// Hash large files outside the SQLite writer lock. Check the selected files
	// and all references again under the lock before unlinking anything.
	digests := map[string]string{}
	for rel, info := range plan.checked {
		path := filepath.Join(root, rel)
		_, hash, err := measureAsset(path)
		if err != nil {
			return err
		}
		if !unchanged(path, info) {
			return fmt.Errorf("file changed: %s", rel)
		}
		digests[rel] = "sha256:" + hash
	}
	return editManifest(root, func(tx *sql.Tx, p *pb.Project) error {
		current := cleanupPlan{CleanupReport: CleanupReport{Action: opts.Action, Artifacts: []*ArtifactImpact{}}}
		if err := current.inspect(root, tx, p, opts); err != nil {
			return err
		}
		if !reflect.DeepEqual(current.CleanupReport, plan.CleanupReport) {
			return errors.New("cleanup impact changed, preview again")
		}
		index := artifactIndex(p)
		for _, item := range plan.Artifacts {
			a := index[item.ID]
			for _, rel := range item.Files {
				if !unchanged(filepath.Join(root, rel), plan.checked[rel]) || (a.Digest != "" && a.Digest != digests[rel]) {
					return fmt.Errorf("file changed: %s", rel)
				}
				a.Digest = digests[rel]
			}
		}
		dir, err := os.OpenRoot(root)
		if err != nil {
			return err
		}
		defer dir.Close()
		for _, item := range plan.Artifacts {
			a := index[item.ID]
			switch opts.Action {
			case "expire":
				a.Availability = pb.Artifact_EXPIRED
			case "retain":
				a.Availability = pb.Artifact_AVAILABLE
			case "gc":
				for _, rel := range item.Files {
					if err := dir.Remove(rel); err != nil {
						return fmt.Errorf("partial collection possible, retry gc: %w", err)
					}
				}
				a.Evictions = append(a.Evictions, &pb.Artifact_Eviction{At: timestamppb.Now(), Locations: a.Locations})
				a.Locations = nil
				a.Availability = pb.Artifact_EVICTED
			}
		}
		return nil
	})
}

// Only unlink regular files at framework-owned paths. Never follow a symlink,
// remove an attempt directory or treat a logical media URI as a local path.
func managedFile(dir *os.Root, rel string) (os.FileInfo, error) {
	parts := strings.Split(rel, "/")
	if !fs.ValidPath(rel) || strings.ContainsAny(rel, ":\\") {
		return nil, fmt.Errorf("unsafe location %q", rel)
	}
	switch {
	case len(parts) == 2 && parts[0] == "assets":
	case len(parts) >= 4 && parts[0] == "attempts" && ValidID(parts[1]) && parts[2] == "outputs":
	default:
		return nil, fmt.Errorf("unmanaged location %q", rel)
	}
	for i := range parts {
		info, err := dir.Lstat(strings.Join(parts[:i+1], "/"))
		if err != nil {
			return nil, err
		}
		if i == len(parts)-1 && info.Mode().IsRegular() {
			return info, nil
		}
		if !info.IsDir() {
			break
		}
	}
	return nil, fmt.Errorf("unsafe file or symlink: %s", rel)
}
