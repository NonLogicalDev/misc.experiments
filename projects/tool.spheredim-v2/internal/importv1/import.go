// Package importv1 creates a portable project from a V1 viewer snapshot.
package importv1

import (
	"bytes"
	"cmp"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
)

type object = map[string]any

// Preserve numeric literals in camera metadata and unknown template extensions.
func readObject(path string) (object, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	if !json.Valid(data) {
		return nil, fmt.Errorf("%s: invalid JSON", path)
	}
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.UseNumber()
	var value object
	if err := dec.Decode(&value); err != nil {
		return nil, fmt.Errorf("%s: %w", path, err)
	}
	return value, nil
}

func triples(raw any, name string) ([][3]float64, error) {
	flat, _ := raw.([]any)
	if len(flat) == 0 || len(flat)%3 != 0 {
		return nil, fmt.Errorf("expected nonempty triples in %s", name)
	}
	values := make([][3]float64, len(flat)/3)
	for i, value := range flat {
		number, _ := value.(json.Number)
		v, err := number.Float64()
		if err != nil {
			return nil, fmt.Errorf("invalid number in %s at index %d", name, i)
		}
		values[i/3][i%3] = v
	}
	return values, nil
}

func cloudPLY(vertices, colors [][3]float64) ([]byte, error) {
	if len(vertices) != len(colors) {
		return nil, errors.New("expected one RGB triple per vertex")
	}
	var buf bytes.Buffer
	fmt.Fprintf(&buf, "ply\nformat ascii 1.0\nelement vertex %d\n", len(vertices))
	buf.WriteString("property float x\nproperty float y\nproperty float z\n")
	buf.WriteString("property uchar red\nproperty uchar green\nproperty uchar blue\nend_header\n")
	for i, point := range vertices {
		var rgb [3]uint8
		for k, v := range colors[i] {
			if v < 0 || v > 1 {
				return nil, fmt.Errorf("color outside [0,1] at vertex %d", i)
			}
			rgb[k] = uint8(math.RoundToEven(255 * v))
		}
		fmt.Fprintln(&buf, point[0], point[1], point[2], rgb[0], rgb[1], rgb[2])
	}
	return buf.Bytes(), nil
}

func runNames(scores []byte) ([]string, error) {
	var pair struct {
		Runs, Metrics []string
		Avg           [][]*float64
	}
	if err := json.Unmarshal(scores, &pair); err != nil {
		return nil, fmt.Errorf("paired scores: %w", err)
	}
	column := slices.Index(pair.Metrics, "edge_mse")
	if column < 0 || len(pair.Runs) != 2 || len(pair.Avg) != 2 {
		return nil, errors.New("expected two V1 runs with edge_mse scores")
	}
	for i, row := range pair.Avg {
		if len(row) <= column || row[column] == nil {
			return nil, fmt.Errorf("invalid edge_mse for %s", pair.Runs[i])
		}
		score := *row[column]
		// The comparison divides by the first run's score.
		if score < 0 || (i == 0 && score == 0) {
			return nil, fmt.Errorf("invalid edge_mse for %s", pair.Runs[i])
		}
	}
	return pair.Runs, nil
}

func first(value any) object {
	items, _ := value.([]any)
	if len(items) == 0 {
		return nil
	}
	item, _ := items[0].(object)
	return item
}

var invalidID = regexp.MustCompile("[^a-zA-Z0-9_-]+")

func configure(project, state object, file string, runs []string, cameras, points int) error {
	cp := first(project["checkpoints"])
	scene, _ := first(cp["views"])["typedConfig"].(object)
	if scene == nil {
		return errors.New("template needs a checkpoint with a scene view")
	}
	id, _ := state["sceneId"].(string)
	name := cmp.Or(id, strings.TrimSuffix(filepath.Base(file), filepath.Ext(file)))
	title := name
	scenes, _ := state["scenes"].([]any)
	for _, entry := range scenes {
		s, _ := entry.(object)
		if id != "" && s["id"] == id {
			label, _ := s["label"].(string)
			title = cmp.Or(label, name)
			break
		}
	}
	slug := invalidID.ReplaceAllString(name, "-")
	project["id"] = cmp.Or(strings.Trim(slug[:min(160, len(slug))], "-"), "import")
	project["title"], cp["title"] = title, title
	cp["notes"] = fmt.Sprintf(
		"V1 preview with %d visible camera positions and %d sparse points. "+
			"Paired scores compare %s against %s.",
		cameras, points, runs[1], runs[0],
	)

	// Keep oblique vectors in poses.json rather than guessing the nearest axis.
	delete(scene, "up")
	if state["up"] != nil {
		up, err := triples(state["up"], "up")
		if err != nil || len(up) != 1 {
			return errors.New("expected exactly one up vector")
		}
		var axis string
		for i, v := range up[0] {
			if math.Abs(v) > 1e-8 {
				if axis != "" {
					return nil
				}
				axis = string("XYZ"[i])
				if v < 0 {
					axis = "-" + axis
				}
			}
		}
		if axis != "" {
			scene["up"] = axis
		}
	}
	return nil
}

// Convert validates a full snapshot and paired scores, then creates a new
// directory. The project manifest is written last so incomplete data stays hidden.
func Convert(templateDir, stateFile, scoresFile, outDir string) error {
	state, err := readObject(stateFile)
	if err != nil {
		return err
	}
	scores, err := os.ReadFile(scoresFile)
	if err != nil {
		return err
	}
	runs, err := runNames(scores)
	if err != nil {
		return err
	}
	positions, err := triples(state["trajectory"], "trajectory")
	if err != nil {
		return err
	}
	points, _ := state["points"].(object)
	vertices, err := triples(points["vertices"], "points.vertices")
	if err != nil {
		return err
	}
	colors, err := triples(points["colors"], "points.colors")
	if err != nil {
		return err
	}
	ply, err := cloudPLY(vertices, colors)
	if err != nil {
		return err
	}
	poses := object{"positions": positions}
	for _, field := range []string{"cameraPoses", "up", "trajectoryFilter", "rawTrajectory", "sceneId"} {
		if v, ok := state[field]; ok {
			poses[field] = v
		}
	}
	project, err := readObject(filepath.Join(templateDir, "project.proto.json"))
	if err != nil {
		return err
	}
	if err := configure(project, state, stateFile, runs, len(positions), len(vertices)); err != nil {
		return err
	}
	program, err := os.ReadFile(filepath.Join(templateDir, "edge.jq"))
	if err != nil {
		return err
	}
	poseData, err := json.Marshal(poses)
	if err != nil {
		return err
	}
	manifest, err := json.MarshalIndent(project, "", "  ")
	if err != nil {
		return err
	}
	outDir = filepath.Clean(outDir)
	if err := os.MkdirAll(filepath.Dir(outDir), 0755); err != nil {
		return err
	}
	if err := os.Mkdir(outDir, 0755); err != nil {
		return err
	}
	files := map[string][]byte{
		"points.ply":  ply,
		"poses.json":  poseData,
		"scores.json": scores,
		"edge.jq":     program,
	}
	for name, data := range files {
		if err := os.WriteFile(filepath.Join(outDir, name), data, 0644); err != nil {
			return err
		}
	}
	return os.WriteFile(filepath.Join(outDir, "project.proto.json"), append(manifest, '\n'), 0644)
}
