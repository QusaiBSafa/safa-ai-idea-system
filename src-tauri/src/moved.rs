//! Brings over what the app kept while it was called Safa. The old data stays
//! where it is, so Safa still works until it is removed.

use std::{fs, io, path::Path, path::PathBuf};

const OLD_NAME: &str = "io.github.qusaibsafa.safa";

/// The data folder of Safa, beside the one of Snow.
pub fn old_dir(dir: &Path) -> PathBuf {
    dir.with_file_name(OLD_NAME)
}

/// Copies the data folder of Safa the first time that Snow opens. It must run
/// before the window opens, because the window makes the new folder.
pub fn bring_over(dir: &Path) -> Result<(), String> {
    let old = old_dir(dir);
    if dir.exists() || !old.is_dir() {
        return Ok(());
    }
    // The new folder appears in one step, so a crash does not leave half of it.
    let part = dir.with_extension("part");
    let copy = || {
        if part.exists() {
            fs::remove_dir_all(&part)?;
        }
        // "reviews" has folders that git made for a moment, tied to their place.
        copy_dir(&old, &part, &["reviews"])?;
        fs::rename(&part, dir)
    };
    copy().map_err(|e| {
        let _ = fs::remove_dir_all(&part);
        format!(
            "Snow could not bring over your data from Safa: {e}. It is still in {}. To try again, quit Snow, delete {} and open Snow.",
            old.display(),
            dir.display()
        )
    })
}

fn copy_dir(from: &Path, to: &Path, skip: &[&str]) -> io::Result<()> {
    fs::create_dir_all(to)?;
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        let (kind, source, target) = (entry.file_type()?, entry.path(), to.join(entry.file_name()));
        if skip.iter().any(|s| entry.file_name() == *s) {
            continue;
        }
        if kind.is_dir() {
            copy_dir(&source, &target, &[])?;
        } else if kind.is_file() {
            fs::copy(&source, &target)?;
            // The time of a screenshot or document is shown. Windows copies it by itself.
            #[cfg(unix)]
            fs::File::open(&target)?.set_modified(entry.metadata()?.modified()?)?;
        } else if kind.is_symlink() {
            #[cfg(unix)]
            std::os::unix::fs::symlink(fs::read_link(&source)?, &target)?;
        }
    }
    fs::set_permissions(to, fs::metadata(from)?.permissions())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, SystemTime};

    #[test]
    fn the_first_start_brings_over_the_data_of_safa_once() {
        let tmp = tempfile::tempdir().unwrap();
        let (dir, old) = (tmp.path().join("io.github.qusaibsafa.snow"), tmp.path().join(OLD_NAME));
        bring_over(&dir).unwrap();
        assert!(!dir.exists(), "there was no Safa");

        let day_ago = SystemTime::now() - Duration::from_secs(24 * 3600);
        fs::create_dir_all(old.join("sessions/PAY-1/x/output")).unwrap();
        fs::create_dir_all(old.join("reviews/safa-review-1")).unwrap();
        fs::write(old.join("settings.json"), "{}").unwrap();
        let shot = old.join("sessions/PAY-1/x/output/a.png");
        fs::write(&shot, "png").unwrap();
        fs::File::options().write(true).open(&shot).unwrap().set_modified(day_ago).unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink("nowhere", old.join("broken")).unwrap();
        fs::create_dir_all(tmp.path().join("io.github.qusaibsafa.part/left")).unwrap();

        bring_over(&dir).unwrap();
        assert_eq!(fs::read_to_string(dir.join("settings.json")).unwrap(), "{}");
        let copied = dir.join("sessions/PAY-1/x/output/a.png");
        assert_eq!(fs::metadata(copied).unwrap().modified().unwrap(), fs::metadata(&shot).unwrap().modified().unwrap());
        assert!(!dir.join("reviews").exists() && !dir.join("left").exists());
        assert!(old.join("settings.json").exists(), "Safa keeps its data");

        fs::write(old.join("settings.json"), "later").unwrap();
        bring_over(&dir).unwrap();
        assert_eq!(fs::read_to_string(dir.join("settings.json")).unwrap(), "{}", "only once");
    }
}
