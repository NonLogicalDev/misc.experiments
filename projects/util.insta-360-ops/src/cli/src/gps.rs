//! Never patch a live file. Stage and read back both representations before publishing.
use anyhow::{Context, Result, ensure};
use clap::Subcommand;
use insta360_core::gps::{CameraTag, Format, Location};
use serde_json::json;
use std::{
    fs::{self, File},
    io::{self, Write},
    path::{Path, PathBuf},
};
use tempfile::Builder;

#[derive(Subcommand)]
pub enum Command {
    /// Read the static camera location, EXIF or QuickTime tag and timed track presence.
    Show {
        #[arg(required = true)]
        files: Vec<PathBuf>,
    },
    /// Set one static location in each X5 file. Choose a new copy or a backed-up local edit.
    Set {
        #[arg(long, alias = "latitude", allow_negative_numbers = true)]
        lat: f64,
        #[arg(long, alias = "longitude", allow_negative_numbers = true)]
        lon: f64,
        /// Metres above sea level. Omit to retain the existing altitude.
        #[arg(long, allow_negative_numbers = true)]
        altitude: Option<f64>,
        /// Directory for new files with their original names.
        #[arg(
            long,
            short,
            required_unless_present = "in_place",
            conflicts_with = "in_place"
        )]
        out: Option<PathBuf>,
        /// Replace a standalone file after saving a .bak copy. Refuses camera directories.
        #[arg(long)]
        in_place: bool,
        #[arg(required = true)]
        files: Vec<PathBuf>,
    },
}

fn standalone(dir: &Path) -> Result<()> {
    for parent in dir.canonicalize()?.ancestors() {
        ensure!(
            !parent
                .file_name()
                .is_some_and(|n| n.eq_ignore_ascii_case("dcim"))
                && !parent.join("fileinfo_list.list").try_exists()?,
            "edit standalone files outside DCIM to avoid stale camera indexes"
        );
    }
    Ok(())
}

fn edit(source: &Path, out: Option<&Path>, mut fix: Location) -> Result<PathBuf> {
    let format = Format::for_path(source)?;
    let original = fs::symlink_metadata(source)?;
    ensure!(original.is_file(), "expected regular file");
    let tag = CameraTag::read(source)?;
    ensure!(
        !tag.has_track,
        "timed GPS track present, refusing a conflicting static edit"
    );
    let mut input = File::open(source)?;
    let old = format.read(&mut input)?;
    fix.altitude = fix
        .altitude
        .or_else(|| tag.location.or(old).and_then(|loc| loc.altitude));
    let name = source.file_name().context("missing filename")?;
    let dir = out.unwrap_or_else(|| {
        source
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or(Path::new("."))
    });
    let target = dir.join(name);
    let mut backup = target.as_os_str().to_owned();
    backup.push(".bak");
    let backup = PathBuf::from(backup);
    if out.is_some() {
        let ancestor = dir
            .ancestors()
            .find(|p| p.is_dir())
            .unwrap_or(Path::new("."));
        standalone(ancestor)?;
        fs::create_dir_all(dir)?;
        ensure!(
            !target.try_exists()?,
            "destination exists: {}",
            target.display()
        );
    } else {
        ensure!(!backup.try_exists()?, "backup exists: {}", backup.display());
    }
    standalone(dir)?;
    // Retain the extension so verification uses the same container checks.
    let mut temp = Builder::new()
        .prefix(".gps-")
        .suffix(&format!(
            ".{}",
            source.extension().unwrap().to_string_lossy()
        ))
        .tempfile_in(dir)?;
    use std::io::Seek;
    input.rewind()?;
    ensure!(
        io::copy(&mut input, &mut temp)? == original.len(),
        "source size changed"
    );
    let staged = CameraTag::read(temp.path())?;
    ensure!(
        staged.location == tag.location,
        "source GPS changed during copy"
    );
    format.set(temp.as_file_mut(), fix)?;
    staged.write(temp.as_file_mut(), fix)?;
    temp.as_file().sync_all()?;
    let saved = CameraTag::read(temp.path())?;
    ensure!(
        saved.location
            == Some(Location {
                altitude: Some(fix.altitude.unwrap_or_default()),
                ..fix
            }),
        "camera GPS readback failed"
    );
    if out.is_some() {
        temp.persist_noclobber(&target)?;
    } else {
        // A hard link keeps the old inode and all its attributes after the atomic rename.
        // If links are unavailable, leave the original alone and recommend --out.
        temp.as_file().set_permissions(original.permissions())?;
        fs::hard_link(source, &backup)
            .context("cannot back up by hard link here, use --out on local storage")?;
        let latest = fs::symlink_metadata(&backup)?;
        ensure!(
            latest.is_file()
                && latest.len() == original.len()
                && latest.modified()? == original.modified()?,
            "source changed, leaving original and backup in place"
        );
        temp.persist(&target)?;
    }
    Ok(target)
}

impl Command {
    pub fn run(self, output: &mut impl Write) -> Result<()> {
        let (files, changes) = match self {
            Self::Show { files } => (files, None),
            Self::Set {
                lat,
                lon,
                altitude,
                out,
                files,
                ..
            } => {
                let fix = Location {
                    latitude: lat,
                    longitude: lon,
                    altitude,
                };
                fix.validate()?;
                (files, Some((out, fix)))
            }
        };
        for file in files {
            let path = if let Some((dir, fix)) = &changes {
                edit(&file, dir.as_deref(), *fix).with_context(|| file.display().to_string())?
            } else {
                file
            };
            let tag = CameraTag::read(&path).with_context(|| path.display().to_string())?;
            let format = Format::for_path(&path)?;
            let standard = format.read(&mut File::open(&path)?)?;
            writeln!(
                output,
                "{}",
                json!({
                    "file":path, "camera":tag.location, "timed_track":tag.has_track,
                    "format":match format { Format::Exif=>"EXIF", Format::QuickTime=>"QuickTime" },
                    "standard":standard,
                })
            )?;
        }
        Ok(())
    }
}
