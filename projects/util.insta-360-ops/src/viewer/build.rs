use std::{env, path::PathBuf, process::Command};

fn xcrun(args: &[&str]) -> PathBuf {
    let output = Command::new("xcrun")
        .args(args)
        .output()
        .expect("run xcrun");
    assert!(output.status.success(), "xcrun failed: {args:?}");
    PathBuf::from(String::from_utf8(output.stdout).unwrap().trim())
}

fn main() {
    #[cfg(target_os = "linux")]
    if env::var("CARGO_CFG_TARGET_OS").unwrap() == "linux" {
        let mut build = cc::Build::new();
        for name in [
            "libavformat",
            "libavcodec",
            "libavutil",
            "libswscale",
            "epoxy",
        ] {
            let lib = pkg_config::probe_library(name)
                .unwrap_or_else(|e| panic!("Install {name} development files: {e}"));
            build.includes(lib.include_paths);
        }
        println!("cargo:rerun-if-changed=native/linux.c");
        build.file("native/linux.c").compile("viewer_linux");
    }
    if env::var("CARGO_CFG_TARGET_OS").unwrap() != "macos" {
        return;
    }
    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    let arch = match env::var("CARGO_CFG_TARGET_ARCH").unwrap().as_str() {
        "aarch64" => "arm64",
        "x86_64" => "x86_64",
        other => panic!("unsupported Mac CPU: {other}"),
    };
    let sources = [
        "../core/apple/Camera.swift",
        "../core/apple/Video.swift",
        "../core/apple/Timeline.swift",
        "../core/apple/Viewport.swift",
        "native/Renderer.swift",
        "../core/apple/Gamepad.swift",
        "native/Input.swift",
        "native/Menu.swift",
        "native/Map.swift",
    ];
    let header = "../core/apple/bridge/x5.h";
    for input in
        sources
            .into_iter()
            .chain([header, "native/Lenses.metal", "native/Projection.metal"])
    {
        println!("cargo:rerun-if-changed={input}");
    }
    println!("cargo:rerun-if-env-changed=DEVELOPER_DIR");
    let swift = xcrun(&["--find", "swiftc"]);
    let sdk = xcrun(&["--show-sdk-path"]);
    let lenses = std::fs::read_to_string("native/Lenses.metal").unwrap();
    let shader = std::fs::read_to_string("native/Projection.metal").unwrap();
    let source = out.join("Projection.swift");
    std::fs::write(
        &source,
        format!("let projectionShader = #\"\"\"\n{lenses}\n{shader}\n\"\"\"#\n"),
    )
    .unwrap();
    let status = Command::new(&swift)
        .args([
            "-O",
            "-whole-module-optimization",
            "-parse-as-library",
            "-emit-library",
            "-static",
            "-target",
            &format!("{arch}-apple-macosx13.0"),
            "-module-name",
            "ViewerNative",
            "-sdk",
        ])
        .arg(&sdk)
        .arg("-module-cache-path")
        .arg(out.join("swift-cache"))
        .args(["-import-objc-header", header])
        .args(sources)
        .arg(source)
        .arg("-o")
        .arg(out.join("libViewerNative.a"))
        .status()
        .expect("run swiftc");
    assert!(
        status.success(),
        "Failed to build the viewer's Swift renderer"
    );
    let toolchain = swift.parent().unwrap().parent().unwrap();
    for path in [
        out,
        toolchain.join("lib/swift/macosx"),
        sdk.join("usr/lib/swift"),
    ] {
        println!("cargo:rustc-link-search=native={}", path.display());
    }
    println!("cargo:rustc-link-lib=static=ViewerNative");
    println!("cargo:rustc-link-arg=-Wl,-rpath,/usr/lib/swift");
}
