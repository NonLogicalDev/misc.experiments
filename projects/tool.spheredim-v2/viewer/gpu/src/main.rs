use spheredim_view::{Scene, desktop};
use std::{env, error::Error, fs};

fn main() -> Result<(), Box<dyn Error>> {
    let mut args = env::args().skip(1);
    let usage = "Usage: spheredim-view <points.ply> <poses.json> [title [track|photos]]";
    let points = args.next().ok_or(usage)?;
    let poses = args.next().ok_or(usage)?;
    let title = args.next().unwrap_or_else(|| "SphereDim".into());
    let layout = match args.next().as_deref() {
        None | Some("track") => desktop::CameraLayout::Track,
        Some("photos") => desktop::CameraLayout::Photos,
        _ => return Err(usage.into()),
    };
    if args.next().is_some() {
        return Err(usage.into());
    }
    let ply = if points == "-" {
        b"ply\nformat ascii 1.0\nelement vertex 0\nproperty float x\nproperty float y\nproperty float z\nend_header\n".to_vec()
    } else {
        fs::read(points)?
    };
    let path = if poses == "-" {
        br#"{"positions":[]}"#.to_vec()
    } else {
        fs::read(poses)?
    };
    let scene = Scene::parse(&ply, &path)?;
    desktop::run(scene, title, layout);
    Ok(())
}
