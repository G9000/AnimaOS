use std::fs;
use std::io::{BufRead, BufReader, Cursor, Read, Seek};
use std::path::Path;

use regex::Regex;
use sha2::{Digest, Sha256};

use super::super::completion::FileObservation;
use super::super::workspace::{
    canonical_workspace_root, ensure_path_within_workspace, normalized_relative_path,
    resolve_input_path, resolve_workspace_search_path, resolve_workspace_search_root,
    walk_search_tree, workspace_root_path,
};

#[derive(Debug, PartialEq)]
pub(in super::super) struct FileRange {
    pub text: String,
    pub next_line: Option<usize>,
}

pub(in super::super) async fn read_workspace_file(
    configured_root: Option<&Path>,
    attachments: Option<&crate::attachments::model::TextAttachmentReads>,
    file_path: &str,
    offset: isize,
    limit: usize,
    selected: bool,
    observation: Option<&FileObservation>,
) -> Result<(FileRange, Option<String>), String> {
    let workspace_root = workspace_root_path("read_file", configured_root)?;
    let path = resolve_read_path(&workspace_root, file_path)?;
    let from_snapshot = |bytes: Vec<u8>, observed: Option<&FileObservation>| {
        let version = selected.then(|| super::super::handoff::digest(&bytes));
        read_observed_range(
            Cursor::new(bytes),
            file_path,
            offset,
            limit,
            selected,
            observed,
        )
        .map(|range| (range, version))
    };
    if let Some(attachments) = attachments {
        let root = canonical_workspace_root(&workspace_root, "read_file")?;
        if let Some(bytes) = attachments.read(&root, Path::new(file_path), &path).await? {
            // Serve the exact checked bytes. Reopening the path could read a replacement.
            return from_snapshot(bytes, None);
        }
    }
    if selected {
        let bytes = super::super::handoff::snapshot(&workspace_root, file_path)?;
        return from_snapshot(bytes, observation);
    }
    read_path_range(&path, file_path, offset, limit, observation).map(|range| (range, None))
}

#[cfg(test)]
pub(in super::super) fn read_workspace_file_from_root(
    workspace_root: &Path,
    file_path: &str,
    offset: isize,
    limit: usize,
) -> Result<FileRange, String> {
    let path = resolve_read_path(workspace_root, file_path)?;
    read_path_range(&path, file_path, offset, limit, None)
}

pub(in super::super) fn resolve_read_path(
    workspace_root: &Path,
    file_path: &str,
) -> Result<std::path::PathBuf, String> {
    super::super::credential_paths::check_path(workspace_root, file_path)?;
    super::super::workspace::resolve_existing_workspace_file(workspace_root, file_path, "read_file")
}

fn read_path_range(
    path: &Path,
    file_path: &str,
    offset: isize,
    limit: usize,
    observation: Option<&FileObservation>,
) -> Result<FileRange, String> {
    let file = fs::File::open(path)
        .map_err(|err| format!("read_file failed to read {file_path}: {err}"))?;
    read_observed_range(
        BufReader::new(file),
        file_path,
        offset,
        limit,
        false,
        observation,
    )
}

pub(in super::super) fn read_range(
    input: impl BufRead + Seek,
    file_path: &str,
    offset: isize,
    limit: usize,
    selected: bool,
) -> Result<FileRange, String> {
    read_observed_range(input, file_path, offset, limit, selected, None)
}

fn read_observed_range(
    mut input: impl BufRead + Seek,
    file_path: &str,
    offset: isize,
    limit: usize,
    selected: bool,
    observation: Option<&FileObservation>,
) -> Result<FileRange, String> {
    let observation = observation.filter(|_| offset == 0 && limit > 0);
    let mut digest = observation.map(|_| Sha256::new());
    let read_error = |err| format!("read_file failed to read {file_path}: {err}");
    let start = if offset < 0 {
        let mut count = 0usize;
        while input.skip_until(b'\n').map_err(read_error)? != 0 {
            count += 1;
        }
        input.rewind().map_err(read_error)?;
        count.saturating_sub(offset.unsigned_abs())
    } else {
        offset as usize
    };
    for _ in 0..start {
        if input.skip_until(b'\n').map_err(read_error)? == 0 {
            break;
        }
    }

    let mut text = String::new();
    let mut line = Vec::new();
    let mut next_line = start;
    // Bound both the selected range and a single unterminated line before allocating.
    let max = if selected {
        super::super::handoff::MAX_RESULT
    } else {
        crate::tool_results::MAX_ARTIFACT_BYTES
    };
    while next_line - start < limit && !input.fill_buf().map_err(read_error)?.is_empty() {
        line.clear();
        let remaining = max - text.len();
        let n = (&mut input)
            .take((remaining + 1) as u64)
            .read_until(b'\n', &mut line)
            .map_err(read_error)?;
        let body = line.strip_suffix(b"\n").unwrap_or(&line);
        let prefix = format!("{:>6}| ", next_line + 1);
        if n > remaining || body.len() + prefix.len() + usize::from(!text.is_empty()) > remaining {
            if selected {
                return Err(super::super::handoff::INCOMPLETE.into());
            }
            if text.is_empty() {
                return Err(format!(
                    "read_file line {} exceeds the 4 MiB capture limit",
                    next_line + 1
                ));
            }
            return Ok(FileRange {
                text,
                next_line: Some(next_line),
            });
        }
        if !text.is_empty() {
            text.push('\n');
        }
        if let Some(digest) = &mut digest {
            digest.update(&line);
        }
        text.push_str(&prefix);
        text.push_str(
            std::str::from_utf8(body)
                .map_err(|_| format!("read_file invalid UTF-8 on line {}", next_line + 1))?,
        );
        next_line += 1;
    }
    let more = !input.fill_buf().map_err(read_error)?.is_empty();
    if let (false, Some(observed), Some(digest)) = (more, observation, digest) {
        observed.finish(digest.finalize().into());
    }
    // Forward numbered reads historically include the final empty line when
    // it fits in the requested range. A terminal newline needs no extra page.
    if !more && offset >= 0 && next_line - start < limit && line.ends_with(b"\n") {
        let terminator = format!("\n{:>6}| ", next_line + 1);
        if text.len() + terminator.len() <= max {
            text.push_str(&terminator);
        }
    }
    Ok(FileRange {
        text,
        next_line: more.then_some(next_line),
    })
}

pub(in super::super) fn list_workspace_dir(
    configured_root: Option<&Path>,
    path: &str,
) -> Result<String, String> {
    let workspace_root = workspace_root_path("list_dir", configured_root)?;
    list_workspace_dir_from_root(&workspace_root, path)
}

pub(in super::super) fn list_workspace_dir_from_root(
    workspace_root: &Path,
    path: &str,
) -> Result<String, String> {
    let canonical_root = canonical_workspace_root(workspace_root, "list_dir")?;
    let resolved = resolve_input_path(&canonical_root, path);
    if !resolved.exists() {
        return Err(format!("Directory not found: {path}"));
    }

    let canonical = resolved
        .canonicalize()
        .map_err(|error| format!("list_dir path could not be resolved: {path} ({error})"))?;
    ensure_path_within_workspace(&canonical_root, &canonical, "list_dir", path)?;

    if !fs::metadata(&canonical)
        .map_err(|error| format!("list_dir failed to inspect {path}: {error}"))?
        .is_dir()
    {
        return Err(format!("Directory not found: {path}"));
    }

    let mut entries = fs::read_dir(&canonical)
        .map_err(|error| format!("list_dir failed to read {path}: {error}"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| format!("list_dir failed to read {path}: {error}"))?;

    entries.sort_by_key(|entry| entry.file_name());

    let lines = entries
        .into_iter()
        .map(|entry| {
            let name = entry.file_name().to_string_lossy().into_owned();
            let prefix = match entry.file_type() {
                Ok(file_type) if file_type.is_dir() => "[dir]  ",
                Ok(_) => "[file] ",
                Err(_) => "[file] ",
            };
            format!("{prefix}{name}")
        })
        .collect::<Vec<_>>();

    Ok(lines.join("\n"))
}

pub(in super::super) fn glob_workspace_paths(
    configured_root: Option<&Path>,
    pattern: &str,
    path: &str,
) -> Result<String, String> {
    let workspace_root = workspace_root_path("glob", configured_root)?;
    glob_workspace_paths_from_root(&workspace_root, pattern, path)
}

pub(in super::super) fn glob_workspace_paths_from_root(
    workspace_root: &Path,
    pattern: &str,
    path: &str,
) -> Result<String, String> {
    let canonical_root = canonical_workspace_root(workspace_root, "glob")?;
    let search_root = resolve_workspace_search_root(&canonical_root, path, "glob")?;
    let matcher = compile_glob_matcher(pattern)
        .map_err(|error| format!("glob pattern is invalid: {error}"))?;
    let mut matches = Vec::new();

    walk_search_tree(&search_root, &mut |file_path| {
        let relative_path = normalized_relative_path(&canonical_root, file_path)?;
        if glob_matches_path(pattern, &matcher, &relative_path) {
            matches.push(relative_path);
        }
        Ok(())
    })?;

    matches.sort();

    if matches.is_empty() {
        Ok("No files found".to_string())
    } else {
        Ok(matches.join("\n"))
    }
}

pub(in super::super) fn grep_workspace_files(
    configured_root: Option<&Path>,
    pattern: &str,
    path: &str,
    include: Option<&str>,
) -> Result<String, String> {
    let workspace_root = workspace_root_path("grep", configured_root)?;
    grep_workspace_files_from_root(&workspace_root, pattern, path, include)
}

pub(in super::super) fn grep_workspace_files_from_root(
    workspace_root: &Path,
    pattern: &str,
    path: &str,
    include: Option<&str>,
) -> Result<String, String> {
    let canonical_root = canonical_workspace_root(workspace_root, "grep")?;
    let search_path = resolve_workspace_search_path(&canonical_root, path, "grep")?;
    let matcher =
        Regex::new(pattern).map_err(|error| format!("grep pattern is not valid regex: {error}"))?;
    let include_matcher = include
        .map(compile_glob_matcher)
        .transpose()
        .map_err(|error| format!("grep include glob is invalid: {error}"))?;
    let include_pattern = include.unwrap_or_default();
    let mut matches = Vec::new();

    if search_path.is_file() {
        grep_single_file(
            &canonical_root,
            &search_path,
            &matcher,
            include_pattern,
            include_matcher.as_ref(),
            &mut matches,
        )?;
    } else {
        walk_search_tree(&search_path, &mut |file_path| {
            grep_single_file(
                &canonical_root,
                file_path,
                &matcher,
                include_pattern,
                include_matcher.as_ref(),
                &mut matches,
            )
        })?;
    }

    if matches.is_empty() {
        Ok("No matches found".to_string())
    } else {
        Ok(truncate_chars(&matches.join("\n"), 50_000))
    }
}

fn grep_single_file(
    workspace_root: &Path,
    file_path: &Path,
    matcher: &Regex,
    include_pattern: &str,
    include_matcher: Option<&Regex>,
    matches: &mut Vec<String>,
) -> Result<(), String> {
    if super::super::credential_paths::check_path(workspace_root, &file_path.to_string_lossy())
        .is_err()
    {
        return Ok(());
    }
    let relative_path = normalized_relative_path(workspace_root, file_path)?;
    if !include_pattern.is_empty()
        && !path_matches_glob(include_pattern, include_matcher, &relative_path)
    {
        return Ok(());
    }

    let content = match fs::read_to_string(file_path) {
        Ok(content) => content,
        Err(_) => return Ok(()),
    };

    for (index, line) in content.lines().enumerate() {
        if matcher.is_match(line) {
            matches.push(format!("{}:{}:{}", relative_path, index + 1, line));
        }
    }

    Ok(())
}

pub(in super::super) fn compile_glob_matcher(pattern: &str) -> Result<Regex, regex::Error> {
    let mut regex = String::from("^");
    let chars = pattern.chars().collect::<Vec<_>>();
    let mut index = 0;

    while index < chars.len() {
        match chars[index] {
            '*' => {
                if chars.get(index + 1) == Some(&'*') {
                    index += 1;
                    if chars.get(index + 1) == Some(&'/') {
                        index += 1;
                        regex.push_str("(?:.*/)?");
                    } else {
                        regex.push_str(".*");
                    }
                } else {
                    regex.push_str("[^/]*");
                }
            }
            '?' => regex.push_str("[^/]"),
            '\\' | '.' | '+' | '(' | ')' | '|' | '^' | '$' | '{' | '}' | '[' | ']' => {
                regex.push('\\');
                regex.push(chars[index]);
            }
            '/' => regex.push('/'),
            character => regex.push(character),
        }

        index += 1;
    }

    regex.push('$');
    Regex::new(&regex)
}

fn glob_matches_path(pattern: &str, matcher: &Regex, relative_path: &str) -> bool {
    path_matches_glob(pattern, Some(matcher), relative_path)
}

fn path_matches_glob(pattern: &str, matcher: Option<&Regex>, relative_path: &str) -> bool {
    let Some(matcher) = matcher else {
        return true;
    };

    if matcher.is_match(relative_path) {
        return true;
    }

    if pattern.contains('/') {
        return false;
    }

    Path::new(relative_path)
        .file_name()
        .and_then(|name| name.to_str())
        .is_some_and(|file_name| matcher.is_match(file_name))
}

fn truncate_chars(input: &str, max_characters: usize) -> String {
    if input.chars().count() <= max_characters {
        return input.to_string();
    }

    format!(
        "{}...",
        input.chars().take(max_characters).collect::<String>()
    )
}
