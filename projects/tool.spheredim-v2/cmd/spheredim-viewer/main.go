// Command spheredim-viewer serves the read-only project viewer.
package main

import (
	"io/fs"

	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/internal/server"
	"github.com/alecthomas/kong"
)

// A source checkout can run against the Vite output without rebuilding Go.
var bundled fs.FS

func main() {
	var options server.Options
	ctx := kong.Parse(&options, kong.Name("spheredim-viewer"),
		kong.Description("Serve SphereDim projects and the browser viewer read-only."))
	ctx.FatalIfErrorf(options.Serve(bundled))
}
