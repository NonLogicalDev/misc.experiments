package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/signal"

	"github.com/alecthomas/kong"
	"google.golang.org/protobuf/encoding/protojson"

	pb "github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/spheredim/project/v1"

	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/internal/engine"
	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/internal/importv1"
	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/internal/project"
	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/internal/server"
	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/internal/worker"
)

type projectArg struct {
	Project string `arg:"" type:"existingdir"`
}

type nodeArg struct {
	Project   string `arg:"" type:"existingdir"`
	Node      string `arg:"" help:"Node ID or graph@revision/node."`
	Resources string `type:"existingfile" help:"Trusted JSON map from exact artifact IDs to worker resources (path, url, direct)."`
	Server    string `placeholder:"URL" help:"SphereDim API for reading and verifying resource: artifacts."`
}

func (a nodeArg) resolve() (*engine.Plan, error) {
	if a.Resources == "" {
		return engine.ResolveWithServer(a.Project, a.Node, nil, a.Server)
	}
	f, err := os.Open(a.Resources)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	decoder := json.NewDecoder(f)
	decoder.DisallowUnknownFields()
	var resources map[string]worker.Resource
	if err := decoder.Decode(&resources); err != nil {
		return nil, fmt.Errorf("--resources: %w", err)
	}
	if resources == nil || decoder.Decode(new(any)) != io.EOF {
		return nil, fmt.Errorf("--resources: expected one JSON object keyed by artifact ID")
	}
	for id := range resources {
		if !project.ValidID(id) {
			return nil, fmt.Errorf("--resources: invalid artifact ID %q", id)
		}
	}
	return engine.ResolveWithServer(a.Project, a.Node, resources, a.Server)
}

type Selection struct {
	Project string   `arg:"" type:"existingdir"`
	IDs     []string `arg:"" name:"artifact" help:"One or more exact artifact IDs."`
}

type cleanupArg struct {
	Selection      `embed:""`
	Apply          bool `help:"Apply the changes. Omit to preview."`
	IncludeImports bool `help:"Allow imported snapshots in assets/."`
}

var cli struct {
	Tag struct {
		Project    string   `arg:"" type:"existingdir"`
		Tag        string   `arg:"" enum:"mainline,intermediate,temp,clear" help:"mainline, intermediate, temp, or clear to remove a tag."`
		Checkpoint []string `sep:"none" help:"Exact checkpoint ID. Repeat to select more."`
		Artifact   []string `sep:"none" help:"Exact artifact ID. Repeat to select more."`
		Apply      bool     `help:"Save classifications. Omit to preview."`
	} `cmd:"" help:"Classify selected checkpoints and artifacts without changing file availability."`

	Impact Selection  `cmd:"" help:"Show the effects and blockers of expiring or collecting artifacts."`
	Expire cleanupArg `cmd:"" help:"Mark artifacts unavailable for later garbage collection."`
	Retain cleanupArg `cmd:"" help:"Restore access to expired artifacts before collection."`
	GC     struct {
		Project        string   `arg:"" type:"existingdir"`
		IDs            []string `arg:"" name:"artifact" optional:"" help:"Limit collection to these expired IDs. Defaults to all expired artifacts."`
		Apply          bool     `help:"Remove expired files and keep their records. Omit to preview."`
		IncludeImports bool     `help:"Allow imported snapshots in assets/."`
	} `cmd:"" name:"gc" help:"Preview or collect explicitly expired artifact files."`
	AddAsset struct {
		Project         string   `arg:"" type:"existingdir"`
		File            string   `arg:"" type:"existingfile"`
		MediaType       string   `required:"" help:"MIME type of the stored bytes."`
		ContentType     string   `help:"Optional MIME type describing what the file represents."`
		MemberMediaType []string `sep:"none" help:"MIME type of a collection member. Repeat for additional types."`
	} `cmd:"" help:"Snapshot an additional project asset and print its content ID."`
	AssetsRename struct {
		Project string `arg:"" type:"existingdir"`
		Names   string `required:"" type:"existingfile" help:"JSON map from artifact IDs to original basenames."`
		Apply   bool   `help:"Apply the listed changes. Omit to preview."`
	} `cmd:"" help:"Preview or apply readable, hash-prefixed asset filenames."`
	AmendNode struct {
		Project  string `arg:"" type:"existingdir"`
		Node     string `arg:"" help:"Node ID or graph@revision/node."`
		Revision string `required:"" help:"New revision ID for the same graph."`
		Patch    string `required:"" type:"existingfile" help:"Partial Node ProtoJSON. Each supplied field replaces the entire field."`
		Apply    bool   `help:"Publish the new revision. Omit to preview."`
	} `cmd:"" help:"Amend a node in a new graph revision without running it."`
	Compose struct {
		Project string `arg:"" type:"existingdir"`
		Node    string `arg:"" help:"Viewer node ID or graph@revision/node."`
		ID      string `required:"" help:"New checkpoint ID."`
		Title   string `help:"Checkpoint title. Defaults to the viewer node title."`
	} `cmd:"" help:"Save a viewer's exact input bindings as a checkpoint without copying artifacts."`
	AddGraph struct {
		Project  string `arg:"" type:"existingdir"`
		Resource string `arg:"" type:"existingfile"`
	} `cmd:"" name:"add-graph" help:"Append a graph resource from a .proto.json file."`
	AddWorkspace struct {
		Project  string `arg:"" type:"existingdir"`
		Resource string `arg:"" type:"existingfile"`
	} `cmd:"" name:"add-workspace" help:"Append a workspace resource revision from a .proto.json file."`
	Init struct {
		Source      string `arg:"" type:"existingdir"`
		Destination string `arg:"" type:"path"`
	} `cmd:"" help:"Copy a portable project.proto.json and its declared files into a new project."`
	ImportV1 struct {
		State    string `required:"" type:"existingfile"`
		Scores   string `required:"" type:"existingfile"`
		Out      string `required:"" type:"path"`
		Template string `type:"existingdir" default:"examples/walk"`
	} `cmd:"" name:"import-v1" help:"Convert a v1 snapshot and paired scores to a portable folder."`
	Inspect  projectArg `cmd:"" help:"Print the current project as ProtoJSON."`
	Plan     nodeArg    `cmd:"" help:"Resolve input, output and tool bindings without executing."`
	Run      nodeArg    `cmd:"" help:"Execute a trusted project command and publish a checkpoint."`
	Attempts projectArg `cmd:"" help:"List attempts, newest first."`
	Locate   struct {
		Project  string `arg:"" type:"existingdir"`
		Artifact string `arg:""`
	} `cmd:"" help:"Print an artifact's local path or resource URI."`
	View struct {
		Project     string `arg:"" type:"existingdir"`
		Checkpoint  string `help:"Checkpoint ID. Defaults to the project's preferred checkpoint."`
		CameraLayer string `help:"Layer ID of a camera track or a set of photo poses."`
	} `cmd:"" help:"Open the point cloud and cameras in the native viewer."`
	Serve server.Options `cmd:"" help:"Serve the project API. Use spheredim-viewer for the browser interface."`
}

func printJSON(data []byte, err error) error {
	if err != nil {
		return err
	}
	fmt.Println(string(data))
	return nil
}

func execute(c *kong.Context) error {
	switch c.Args[0] {
	case "tag":
		arg := cli.Tag
		tags := map[string]pb.RetentionTag{
			"mainline":     pb.RetentionTag_MAINLINE,
			"intermediate": pb.RetentionTag_INTERMEDIATE,
			"temp":         pb.RetentionTag_TEMP,
			"clear":        pb.RetentionTag_RETENTION_TAG_UNSPECIFIED,
		}
		tag, ok := tags[arg.Tag]
		if !ok {
			return fmt.Errorf("unknown retention tag %q", arg.Tag)
		}
		report, err := project.Tag(arg.Project, project.TagSelection{Checkpoints: arg.Checkpoint, Artifacts: arg.Artifact, Tag: tag}, arg.Apply)
		if err != nil {
			return err
		}
		return printJSON(json.MarshalIndent(report, "", "  "))
	case "impact", "expire", "retain", "gc":
		args := cleanupArg{Selection: cli.Impact}
		switch c.Args[0] {
		case "expire":
			args = cli.Expire
		case "retain":
			args = cli.Retain
		case "gc":
			args = cleanupArg{Selection: Selection{Project: cli.GC.Project, IDs: cli.GC.IDs}, Apply: cli.GC.Apply, IncludeImports: cli.GC.IncludeImports}
		}
		report, err := project.Cleanup(args.Project, project.CleanupOptions{Action: c.Args[0], IDs: args.IDs, Apply: args.Apply, IncludeImports: args.IncludeImports})
		if report != nil {
			if e := printJSON(json.MarshalIndent(report, "", "  ")); e != nil {
				return e
			}
		}
		return err
	case "add-asset":
		arg := cli.AddAsset
		id, err := project.AddTypedAsset(arg.Project, arg.File, project.MediaTypes{
			MediaType:        arg.MediaType,
			ContentType:      arg.ContentType,
			MemberMediaTypes: arg.MemberMediaType,
		})
		if err == nil {
			fmt.Println(id)
		}
		return err
	case "assets-rename":
		args := cli.AssetsRename
		data, err := os.ReadFile(args.Names)
		if err != nil {
			return err
		}
		var names map[string]string
		if err := json.Unmarshal(data, &names); err != nil {
			return err
		}
		changes, err := project.RenameAssets(args.Project, names, args.Apply)
		if err != nil {
			return err
		}
		return printJSON(json.MarshalIndent(changes, "", "  "))
	case "amend-node":
		args := cli.AmendNode
		patch, err := os.ReadFile(args.Patch)
		if err != nil {
			return err
		}
		change, err := engine.AmendNode(args.Project, args.Node, args.Revision, patch, args.Apply)
		if err != nil {
			return err
		}
		return printJSON(json.MarshalIndent(change, "", "  "))
	case "compose":
		arg := cli.Compose
		cp, err := engine.Compose(arg.Project, arg.Node, arg.ID, arg.Title)
		if err != nil {
			return err
		}
		return printJSON(protojson.Marshal(cp))
	case "add-graph":
		return project.AddGraph(cli.AddGraph.Project, cli.AddGraph.Resource)
	case "add-workspace":
		return project.AddWorkspace(cli.AddWorkspace.Project, cli.AddWorkspace.Resource)
	case "init":
		return project.Init(cli.Init.Source, cli.Init.Destination)
	case "import-v1":
		args := cli.ImportV1
		return importv1.Convert(args.Template, args.State, args.Scores, args.Out)
	case "inspect":
		return printJSON(project.JSON(cli.Inspect.Project))
	case "attempts":
		return printJSON(project.Attempts(cli.Attempts.Project))
	case "view":
		return openViewer(cli.View.Project, cli.View.Checkpoint, cli.View.CameraLayer)
	case "locate":
		path, err := project.AssetPath(cli.Locate.Project, cli.Locate.Artifact)
		var ref *project.ResourceLocation
		if errors.As(err, &ref) {
			fmt.Println(ref.URI())
			return nil
		}
		if err == nil {
			fmt.Println(path)
		}
		return err
	case "plan":
		p, err := cli.Plan.resolve()
		if err != nil {
			return err
		}
		return printJSON(json.MarshalIndent(p, "", "  "))
	case "run":
		p, err := cli.Run.resolve()
		if err != nil {
			return err
		}
		ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
		defer stop()
		rec, err := p.Run(ctx)
		if rec != nil {
			if e := printJSON(json.Marshal(project.Summary(rec))); e != nil {
				return e
			}
		}
		return err
	case "serve":
		return cli.Serve.Serve()
	default:
		return fmt.Errorf("unsupported command %q", c.Command())
	}
}

func main() {
	c := kong.Parse(&cli, kong.Name("spheredim"))
	c.FatalIfErrorf(execute(c))
}
