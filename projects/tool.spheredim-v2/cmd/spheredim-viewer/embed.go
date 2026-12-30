//go:build viewer_embed

package main

import (
	"embed"
	"io/fs"
)

//go:embed all:dist
var web embed.FS

func init() {
	var err error
	bundled, err = fs.Sub(web, "dist")
	if err != nil {
		panic(err)
	}
}
