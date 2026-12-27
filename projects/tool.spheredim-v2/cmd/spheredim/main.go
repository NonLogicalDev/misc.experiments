package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"os/signal"
	"time"

	"github.com/alecthomas/kong"

	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/internal/engine"
	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/internal/importv1"
	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/internal/project"
	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/internal/server"
)

type projectArg struct {
	Project string `arg:"" type:"existingdir"`
}

type nodeArg struct {
	Project string `arg:"" type:"existingdir"`
	Node    string `arg:"" help:"Node ID or graph@revision/node."`
}

var cli struct {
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
	} `cmd:"" help:"Resolve a local artifact ID."`
	View struct {
		Project     string `arg:"" type:"existingdir"`
		Checkpoint  string `help:"Checkpoint ID. Defaults to the project's preferred checkpoint."`
		CameraLayer string `help:"Layer ID of a camera track or a set of photo poses."`
	} `cmd:"" help:"Open the point cloud and cameras in the native viewer."`
	Serve struct {
		Project string   `arg:"" type:"existingdir"`
		Also    []string `type:"existingdir" help:"Additional project directory in the viewer picker. Repeat to add more."`
		Machine string   `help:"Host name for artifact locations. Defaults to the system hostname."`
		Addr    string   `default:"127.0.0.1:5189"`
		Web     string   `default:"viewer/dist" type:"path" help:"Viewer directory or trusted ZIP with index.html at its root."`
		Viewer  []string `sep:"none" placeholder:"NAME=PATH" help:"Mount a trusted ZIP or directory at /viewers/NAME/. Repeat for additional viewers."`
	} `cmd:"" help:"Serve the project and viewer read-only."`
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
		if err == nil {
			fmt.Println(path)
		}
		return err
	case "plan":
		p, err := engine.Resolve(cli.Plan.Project, cli.Plan.Node)
		if err != nil {
			return err
		}
		return printJSON(json.MarshalIndent(p, "", "  "))
	case "run":
		p, err := engine.Resolve(cli.Run.Project, cli.Run.Node)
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
		s := cli.Serve
		handler, err := server.Catalog(append([]string{s.Project}, s.Also...), s.Web, s.Machine, s.Viewer...)
		if err != nil {
			return err
		}
		fmt.Fprintf(os.Stderr, "SphereDim v2 at http://%s/\n", s.Addr)
		srv := &http.Server{
			Addr:              s.Addr,
			Handler:           handler,
			ReadHeaderTimeout: 5 * time.Second,
		}
		return srv.ListenAndServe()
	default:
		return fmt.Errorf("unsupported command %q", c.Command())
	}
}

func main() {
	c := kong.Parse(&cli, kong.Name("spheredim"))
	c.FatalIfErrorf(execute(c))
}
