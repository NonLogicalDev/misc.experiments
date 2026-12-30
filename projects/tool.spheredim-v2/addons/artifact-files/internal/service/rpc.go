package service

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"io"
	"path"
	"strings"

	"connectrpc.com/connect"

	pb "artifact-files/gen/spheredim/files/v1"
	"artifact-files/internal/store"
)

var (
	missing     = connect.NewError(connect.CodeNotFound, errors.New("resource not found"))
	unavailable = connect.NewError(connect.CodeUnavailable, errors.New("resource unavailable"))
)

func (m *Service) GetCacheInfo(context.Context, *connect.Request[pb.GetCacheInfoIn]) (*connect.Response[pb.GetCacheInfoOut], error) {
	limit, used := m.members.Cache.Usage()
	source, hits := m.members.Cache.ReadStats()
	return connect.NewResponse(&pb.GetCacheInfoOut{
		LimitBytes: limit, UsedBytes: used, SourceBytes: &source, HitBytes: &hits,
	}), nil
}

func (m *Service) ListResources(context.Context, *connect.Request[pb.ListResourcesIn]) (*connect.Response[pb.ListResourcesOut], error) {
	items, err := m.catalog.Snapshot()
	if err != nil {
		return nil, unavailable
	}
	out := &pb.ListResourcesOut{Resources: make(map[string]*pb.ResourceInfo, len(items))}
	for key, item := range items {
		row := &pb.ResourceInfo{ArtifactType: item.ArtifactType, Directory: item.Directory != ""}
		if !row.Directory {
			n, err := m.members.Size(item)
			if err != nil {
				return nil, unavailable
			}
			row.Bytes, row.ContentType = &n, item.ContentType
		}
		out.Resources[key] = row
	}
	return connect.NewResponse(out), nil
}

func (m *Service) file(key string) (store.Resource, error) {
	items, err := m.catalog.Snapshot()
	if err != nil {
		return store.Resource{}, unavailable
	}
	item, ok := items[key]
	if !ok || item.File == "" {
		return store.Resource{}, missing
	}
	return item, nil
}

func (m *Service) DescribeChunks(_ context.Context, r *connect.Request[pb.DescribeChunksIn]) (*connect.Response[pb.DescribeChunksOut], error) {
	item, err := m.file(r.Msg.Path)
	if err != nil {
		return nil, err
	}
	chunk := int64(65536)
	if r.Msg.Chunk != nil {
		chunk = *r.Msg.Chunk
	}
	if chunk <= 0 {
		return nil, connect.NewError(connect.CodeInvalidArgument, errors.New("expected positive chunk size"))
	}
	n, err := m.members.Size(item)
	if err != nil {
		return nil, unavailable
	}
	count := n / chunk
	if n%chunk != 0 {
		count++
	}
	return connect.NewResponse(&pb.DescribeChunksOut{Bytes: n, Chunk: chunk, Chunks: count}), nil
}

func (m *Service) ListDirectory(_ context.Context, r *connect.Request[pb.ListDirectoryIn]) (*connect.Response[pb.ListDirectoryOut], error) {
	items, err := m.catalog.Snapshot()
	if err != nil {
		return nil, unavailable
	}
	key := r.Msg.Path
	if !store.ValidPath(key) {
		return nil, missing
	}
	for root := key; root != "."; root = path.Dir(root) {
		item, ok := items[root]
		if !ok {
			continue
		}
		if item.Directory == "" {
			return nil, missing
		}
		rel := strings.TrimPrefix(strings.TrimPrefix(key, root), "/")
		out, err := listDirectory(item.Directory, rel)
		if err != nil {
			return nil, missing
		}
		return connect.NewResponse(out), nil
	}
	return nil, missing
}

func (m *Service) Inspect(ctx context.Context, r *connect.Request[pb.InspectIn]) (*connect.Response[pb.InspectOut], error) {
	item, err := m.file(r.Msg.Path)
	if err != nil {
		return nil, err
	}
	out, err := m.inspect(ctx, item, r.Msg.Path)
	if err != nil {
		return nil, err
	}
	return connect.NewResponse(out), nil
}

func (m *Service) inspect(ctx context.Context, item store.Resource, key string) (*pb.InspectOut, error) {
	f, err := m.members.Cache.OpenFile(item.File)
	if err != nil {
		return nil, unavailable
	}
	defer f.Close()
	ext := strings.ToLower(path.Ext(key))
	data, err := m.members.Section(ctx, f, store.EntryName(item), store.SectionOptions{MetadataOnly: ext != ".ply" && ext != ".json"})
	if err != nil {
		return nil, unavailable
	}
	defer data.Close()
	info := &pb.InspectOut{Bytes: data.Size(), ContentType: item.ContentType, ArtifactType: item.ArtifactType}
	switch ext {
	case ".zip", ".usdz":
		if item.Entry == nil {
			reader, err := m.members.OpenZip(ctx, data, data.Size())
			if err != nil {
				return nil, unavailable
			}
			info.Members = m.memberInfo(reader, ext == ".usdz")
		}
	case ".ply":
		lines := bufio.NewScanner(io.LimitReader(data, 64<<10))
		var header []string
		for lines.Scan() {
			if lines.Text() == "end_header" {
				info.Header = header
				break
			}
			header = append(header, lines.Text())
		}
	case ".json":
		rows, err := positionRows(data)
		if err != nil {
			return nil, err
		}
		if rows != nil {
			total := int64(len(rows))
			info.Positions = &total
		}
	}
	return info, nil
}

func positionRows(data *store.Reader) ([]json.RawMessage, error) {
	if data.Size() > 16<<20 {
		return nil, connect.NewError(connect.CodeResourceExhausted, errors.New("position table exceeds 16 MiB"))
	}
	raw, err := io.ReadAll(data)
	if err != nil || !json.Valid(raw) {
		return nil, unavailable
	}
	var table struct{ Positions []json.RawMessage }
	if json.Unmarshal(raw, &table) != nil {
		return nil, nil
	}
	return table.Positions, nil
}

func (m *Service) ReadPositions(ctx context.Context, r *connect.Request[pb.ReadPositionsIn]) (*connect.Response[pb.ReadPositionsOut], error) {
	item, err := m.file(r.Msg.Path)
	if err != nil {
		return nil, err
	}
	if !strings.EqualFold(path.Ext(r.Msg.Path), ".json") {
		return nil, missing
	}
	start, count := r.Msg.Start, int64(10)
	if r.Msg.Count != nil {
		count = *r.Msg.Count
	}
	if start < 0 || count < 1 || count > 999999999 {
		return nil, connect.NewError(connect.CodeInvalidArgument, errors.New("invalid position range"))
	}
	f, err := m.members.Cache.OpenFile(item.File)
	if err != nil {
		return nil, unavailable
	}
	defer f.Close()
	data, err := m.members.Section(ctx, f, store.EntryName(item), store.SectionOptions{})
	if err != nil {
		return nil, unavailable
	}
	defer data.Close()
	rows, err := positionRows(data)
	if err != nil {
		return nil, err
	}
	if rows == nil {
		return nil, missing
	}
	total := int64(len(rows))
	out := &pb.ReadPositionsOut{Start: start, Total: total}
	for i := start; i < total && i-start < count; i++ {
		var coords []float64
		if json.Unmarshal(rows[i], &coords) != nil || len(coords) == 0 {
			return nil, unavailable
		}
		out.Positions = append(out.Positions, &pb.ReadPositionsOut_Position{Coordinates: coords})
	}
	return connect.NewResponse(out), nil
}
