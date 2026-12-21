use std::time::Duration;

use anima_core::CancelSignal;
use anima_service_adapters::document_content::DocumentFormat;
use base64::{engine::general_purpose::STANDARD, Engine};
use tokio::time::Instant;

use super::{FirstTaskFile, FirstTaskKind, FirstTaskSource, Selected, Source};
use crate::{
    attachments::documents::worker::{DocumentExtractor, DocumentWorker},
    tools::{handoff, quotes::source::from_document},
};

const TEXT_LIMIT: usize = 32 * 1024;
const DOCUMENT_LIMIT: usize = 2 * 1024 * 1024;
const NAME: &str =
    "Use distinct file names without folders. Choose TXT, MD, CSV, DOCX, PDF or XLSX files.";
const SIZE: &str = "Select nonempty text files up to 32 KiB or documents up to 2 MiB each.";
const INVALID: &str =
    "I couldn't read this selection. Check the files or save the text as UTF-8 and try again.";
const NO_TEXT: &str =
    "No readable text was found. Provide plain text or a document with selectable text.";

const QUARTZ: &str = "Quartz Print | Q-103 | Mira\nItem: programs\nQuantity: 80\nUnit price: RM 6.80 each\nDelivery: RM38\nTax: included\nExpiry: 2099-03-01";
const CEDAR: &str = "Cedar Press | C-906 | Pat\n80 programs at MYR 7.04 each.\nFree delivery from 75 units, otherwise RM29 per order.\nTax included.\nValid through 2099-12-10";
const LAUNCH: &str = "# Launch planning\nDecision: Start the launch with a small customer pilot.\nAction: Nina will share the invitation list by Friday.\nOpen question: Who will review accessibility before invitations go out?";

impl From<Selected> for FirstTaskSource {
    fn from(file: Selected) -> Self {
        let text = file
            .source
            .lines
            .into_iter()
            .map(|(at, text)| format!("{at} | {text}"))
            .collect::<Vec<_>>()
            .join("\n");
        Self {
            name: file.name,
            version: file.source.sha256,
            text,
        }
    }
}

fn text_source(bytes: &[u8]) -> Result<Source, &'static str> {
    let text = std::str::from_utf8(bytes).map_err(|_| INVALID)?;
    let lines = text
        .trim_start_matches('\u{feff}')
        .lines()
        .enumerate()
        .filter(|(_, line)| !line.trim().is_empty())
        .map(|(i, line)| (format!("line {}", i + 1), line.to_string()))
        .collect();
    Ok(Source {
        sha256: handoff::digest(bytes),
        lines,
        partial: false,
    })
}

fn format_for(name: &str) -> Result<Option<DocumentFormat>, &'static str> {
    let (stem, extension) = name.rsplit_once('.').ok_or(NAME)?;
    if name.len() > 220
        || stem.is_empty()
        || stem.trim() != stem
        || stem.starts_with('.')
        || stem.ends_with('.')
        || !stem
            .chars()
            .all(|c| c.is_alphanumeric() || " .-_()".contains(c))
    {
        return Err(NAME);
    }
    match extension.to_ascii_lowercase().as_str() {
        "txt" | "md" | "csv" => Ok(None),
        "pdf" => Ok(Some(DocumentFormat::Pdf)),
        "docx" => Ok(Some(DocumentFormat::Docx)),
        "xlsx" => Ok(Some(DocumentFormat::Xlsx)),
        _ => Err(NAME),
    }
}

async fn extract(file: FirstTaskFile) -> Result<Selected, &'static str> {
    let format = format_for(&file.name)?;
    let limit = if format.is_some() {
        DOCUMENT_LIMIT
    } else {
        TEXT_LIMIT
    };
    if file.data_base64.is_empty() || file.data_base64.len() > limit.div_ceil(3) * 4 {
        return Err(SIZE);
    }
    let bytes = STANDARD.decode(file.data_base64).map_err(|_| INVALID)?;
    if bytes.len() > limit {
        return Err(SIZE);
    }
    let source = if let Some(format) = format {
        let sha = handoff::digest(&bytes);
        let deadline = Instant::now() + Duration::from_secs(5);
        let doc = DocumentWorker
            .extract(format, bytes, CancelSignal::new(), Some(deadline))
            .await
            .map_err(|_| INVALID)?;
        from_document(&file.name, sha, doc).ok_or(INVALID)?
    } else {
        text_source(&bytes)?
    };
    if source.lines.is_empty() {
        return Err(NO_TEXT);
    }
    if source.lines.iter().any(|(_, text)| text.chars().any(|c|
        (c.is_control() && c != '\t') ||
        matches!(c, '\u{200b}'..='\u{200f}'|'\u{2028}'..='\u{202e}'|'\u{2066}'..='\u{2069}'|'\u{feff}')
    )) {
        return Err(INVALID);
    }
    Ok(Selected {
        name: file.name,
        source,
    })
}

pub(super) async fn select(
    task: FirstTaskKind,
    example: bool,
    files: Vec<FirstTaskFile>,
) -> Result<Vec<Selected>, &'static str> {
    if example {
        if !files.is_empty() {
            return Err("Choose the local example or your own files, not both.");
        }
        let fixtures: &[(&str, &str)] = match task {
            FirstTaskKind::Quotes => &[("quartz.txt", QUARTZ), ("cedar.txt", CEDAR)],
            FirstTaskKind::Meeting => &[("launch-notes.md", LAUNCH)],
        };
        return fixtures
            .iter()
            .map(|(name, text)| {
                Ok(Selected {
                    name: (*name).to_owned(),
                    source: text_source(text.as_bytes())?,
                })
            })
            .collect();
    }
    match task {
        FirstTaskKind::Quotes if files.len() != 2 => {
            return Err("Choose exactly two supplier quotes.")
        }
        FirstTaskKind::Meeting if !(1..=3).contains(&files.len()) => {
            return Err("Choose one to three meeting notes files.")
        }
        _ => {}
    }
    let mut selection = Vec::new();
    for file in files {
        if selection
            .iter()
            .any(|s: &Selected| s.name.to_lowercase() == file.name.to_lowercase())
        {
            return Err(NAME);
        }
        selection.push(extract(file).await?);
    }
    Ok(selection)
}
