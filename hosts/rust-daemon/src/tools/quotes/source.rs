//! Extract locations only from the native readers' acknowledged, sanitized results.
use anima_core::{Content, DataValue, ToolCall};
use anima_service_adapters::document_content::{
    validate_document_extraction, DocumentExtractionStatus as Status, DocumentFormat,
    DocumentLocator as Locator, DocumentOmission as Omission, ExtractedDocumentText,
    XlsxSheetVisibility, MAX_DOCUMENT_RENDERED_BYTES,
};

use super::super::handoff;

#[derive(Debug)]
pub(super) struct Source {
    pub(super) sha256: String,
    pub(super) lines: Vec<(String, String)>,
    pub(super) partial: bool,
}

pub(super) fn capture(call: &ToolCall, content: &Content) -> Option<Source> {
    let DataValue::String(path) = call.args.get("file_path")? else {
        return None;
    };
    if call.args.len() != 1
        || path.len() > 1024
        || path.trim() != path
        || path.contains(['\\', ':'])
        || path.chars().any(char::is_control)
        || path.split('/').any(|part| matches!(part, "" | "." | ".."))
        || content.attachments.is_some()
        || content.text.len() > MAX_DOCUMENT_RENDERED_BYTES
        || content.text.contains("[redacted")
        || content.text.contains("[Output incomplete:")
    {
        return None;
    }
    let source = match call.name.as_str() {
        "read_file" => numbered(content)?,
        "read_document" if content.metadata.is_none() => document(path, &content.text)?,
        _ => return None,
    };
    (!source.lines.is_empty()).then_some(source)
}

fn numbered(content: &Content) -> Option<Source> {
    let metadata = content.metadata.as_ref()?;
    let DataValue::String(version) = metadata.get("sourceVersion")? else {
        return None;
    };
    if metadata.len() != 1 || content.text.len() > handoff::MAX_RESULT {
        return None;
    }
    let mut bytes = String::new();
    let mut lines = Vec::new();
    for (i, line) in content.text.split('\n').enumerate() {
        let n = i + 1;
        let text = line.strip_prefix(&format!("{n:>6}| "))?;
        if i > 0 {
            bytes.push('\n');
        }
        bytes.push_str(text);
        let text = text.trim();
        if text.contains(['\r', '\0']) {
            return None;
        }
        if !text.is_empty() {
            lines.push((format!("line {n}"), text.into()));
        }
    }
    // The native line renderer can omit its final empty row at the byte bound.
    if handoff::digest(bytes.as_bytes()) != *version {
        if content.text.len() + "\n     1| ".len() <= handoff::MAX_RESULT {
            return None;
        }
        bytes.push('\n');
        if handoff::digest(bytes.as_bytes()) != *version {
            return None;
        }
    }
    Some(Source {
        sha256: version.clone(),
        lines,
        partial: false,
    })
}

fn document(path: &str, text: &str) -> Option<Source> {
    let mut envelope: serde_json::Value = serde_json::from_str(text).ok()?;
    if envelope["kind"] != "workspace_document"
        || envelope["trust"] != "untrusted_data"
        || envelope["source"]["path"] != path
    {
        return None;
    }
    let sha256 = envelope["source"]["sha256"].as_str()?.to_owned();
    let doc: ExtractedDocumentText =
        serde_json::from_value(envelope.get_mut("extraction")?.take()).ok()?;
    from_document(path, sha256, doc)
}

pub(super) fn from_document(
    path: &str,
    sha256: String,
    doc: ExtractedDocumentText,
) -> Option<Source> {
    validate_document_extraction(&doc).ok()?;
    let extension = match doc.format {
        DocumentFormat::Docx => "docx",
        DocumentFormat::Pdf => "pdf",
        DocumentFormat::Xlsx => "xlsx",
    };
    if !path.rsplit_once('.')?.1.eq_ignore_ascii_case(extension)
        || sha256.len() != 64
        || !sha256
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
        || !matches!(doc.status, Status::Ready | Status::Partial)
    {
        return None;
    }
    // Stored cells are always reported as Partial, even with complete coverage.
    let partial = (doc.status == Status::Partial && doc.format != DocumentFormat::Xlsx)
        || doc.omissions.iter().any(|o| {
            !matches!(
                o,
                Omission::MainBodyOnly | Omission::TextLayerOnly | Omission::StoredCellsOnly
            )
        })
        || doc
            .pdf_coverage
            .is_some_and(|c| c.page_count != c.included_page_count)
        || doc.xlsx_coverage.as_ref().is_some_and(|c| {
            c.observed_cell_count != c.included_cell_count
                || c.sheets
                    .iter()
                    .any(|s| s.visibility != XlsxSheetVisibility::Visible)
        });
    let mut source = Source {
        sha256,
        lines: Vec::new(),
        partial,
    };
    let mut blocks = doc.blocks.iter().peekable();
    while let Some(block) = blocks.next() {
        let locator = match block.locator {
            Locator::DocxParagraph { paragraph } => format!("paragraph {paragraph}"),
            Locator::PdfPage { page } => format!("page {page}"),
            Locator::XlsxCell { sheet, row, column } => {
                let sheets = &doc.xlsx_coverage.as_ref()?.sheets;
                if sheets.get(sheet as usize - 1)?.visibility != XlsxSheetVisibility::Visible {
                    continue;
                }
                let first = format!("Sheet {sheet} {}{row}", column_name(column));
                let label = block.text.trim();
                let key = label.strip_suffix(':').unwrap_or(label).trim_end();
                let next = blocks.next_if(|other| {
                    !key.contains([':', '='])
                        && key.chars().any(char::is_alphabetic)
                        && other.locator
                            == Locator::XlsxCell {
                                sheet,
                                row,
                                column: column + 1,
                            }
                });
                if !literal(label) || next.is_some_and(|cell| !literal(cell.text.trim())) {
                    source.partial = true;
                } else if let Some(value) = next {
                    source.lines.push((
                        format!("{first}:{}{row}", column_name(column + 1)),
                        format!("{key}: {}", value.text.trim()),
                    ));
                } else {
                    source.lines.push((first, label.to_owned()));
                }
                continue;
            }
        };
        let mut text = block.text.as_str();
        if doc.format == DocumentFormat::Pdf
            && blocks.peek().is_none()
            && doc.omissions.contains(&Omission::TextLimit)
        {
            // A byte-limited PDF page can end halfway through a number.
            text = text.rsplit_once('\n').map_or("", |(complete, _)| complete);
        }
        for line in text.lines().map(str::trim).filter(|line| !line.is_empty()) {
            if line.contains('\r') {
                source.partial = true;
                continue;
            }
            source.lines.push((locator.clone(), line.to_owned()));
        }
    }
    Some(source)
}

fn literal(text: &str) -> bool {
    !text.contains(['\r', '\n'])
        && !text.starts_with(['=', '#'])
        && !text.starts_with("formula (not evaluated)=")
}

fn column_name(mut n: u32) -> String {
    let mut name = String::new();
    while n > 0 {
        n -= 1;
        name.insert(0, char::from(b'A' + (n % 26) as u8));
        n /= 26;
    }
    name
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    fn call(name: &str, path: &str) -> ToolCall {
        ToolCall {
            id: "read".into(),
            name: name.into(),
            args: [("file_path".into(), DataValue::String(path.into()))].into(),
        }
    }

    fn envelope(path: &str, extraction: Value) -> Content {
        Content {
            text: json!({"kind":"workspace_document","trust":"untrusted_data",
                "source":{"path":path,"sha256":"a".repeat(64)},"extraction":extraction})
            .to_string(),
            ..Content::default()
        }
    }

    #[test]
    fn numbered_lines_require_an_unmodified_whole_snapshot() {
        let mut read = call("read_file", "a.txt");
        let mut content = Content {
            text: "     1| Offer\r\n     2| \r\n     3| Quantity: 80\r\n     4| ".into(),
            metadata: Some(handoff::version_metadata(handoff::digest(
                b"Offer\r\n\r\nQuantity: 80\r\n",
            ))),
            ..Content::default()
        };
        let source = capture(&read, &content).unwrap();
        assert_eq!(source.lines[1], ("line 3".into(), "Quantity: 80".into()));
        assert!(!source.partial);
        let original = content.text.clone();
        for changed in [original.replace("80", "81"), original.replace("3|", "7|")] {
            content.text = changed;
            assert!(capture(&read, &content).is_none());
        }
        content.text = original;
        read.args.insert("limit".into(), DataValue::Number(2.0));
        assert!(capture(&read, &content).is_none());
    }

    #[test]
    fn document_path_and_native_locations_bind_each_line() {
        let doc = envelope(
            "a.docx",
            json!({"version":2,"format":"docx","status":"ready",
            "omissions":["main_body_only"],"blocks":[{"locator":{"kind":"docx_paragraph","paragraph":3},
            "text":"Quantity: 80\nCurrency: MYR"}]}),
        );
        let source = capture(&call("read_document", "a.docx"), &doc).unwrap();
        assert_eq!(
            source.lines[1],
            ("paragraph 3".into(), "Currency: MYR".into())
        );
        assert!(!source.partial);
        assert!(capture(&call("read_document", "b.docx"), &doc).is_none());
        let pdf = envelope(
            "b.pdf",
            json!({"version":2,"format":"pdf","status":"partial",
            "omissions":["text_layer_only","text_limit"],"blocks":[{"locator":{"kind":"pdf_page","page":2},
            "text":"Currency: MYR\nUnit price: 1"}],
            "pdf_coverage":{"page_count":2,"text_page_count":1,"included_page_count":1}}),
        );
        let source = capture(&call("read_document", "b.pdf"), &pdf).unwrap();
        assert!(source.partial);
        assert_eq!(
            source.lines,
            [("page 2".to_owned(), "Currency: MYR".to_owned())]
        );
    }

    #[test]
    fn stored_cells_require_visible_literal_neighbors() {
        let read = call("read_document", "a.xlsx");
        let cell = |row, column, text: &str| {
            json!({
                "locator":{"kind":"xlsx_cell","sheet":1,"row":row,"column":column},"text":text
            })
        };
        let mut book = json!({"version":2,"format":"xlsx","status":"partial","omissions":["stored_cells_only"],
            "blocks":[cell(1,1,"Quantity:"),cell(1,2,"80"),cell(2,26,"Unit price"),cell(2,27,"50")],
            "xlsx_coverage":{"sheet_count":1,"observed_cell_count":4,"included_cell_count":4,
                "sheets":[{"index":1,"name":"Offer","visibility":"visible","observed_cell_count":4,"included_cell_count":4}]}});
        let source = capture(&read, &envelope("a.xlsx", book.clone())).unwrap();
        assert!(!source.partial);
        assert_eq!(
            source.lines,
            [
                ("Sheet 1 A1:B1".to_owned(), "Quantity: 80".to_owned()),
                ("Sheet 1 Z2:AA2".to_owned(), "Unit price: 50".to_owned()),
            ]
        );
        book["blocks"][3]["text"] =
            json!("formula (not evaluated)=1+2; cached (possibly stale)=50");
        let source = capture(&read, &envelope("a.xlsx", book.clone())).unwrap();
        assert!(source.partial);
        assert_eq!(source.lines.len(), 1);
        book["xlsx_coverage"]["sheets"][0]["visibility"] = json!("hidden");
        assert!(capture(&read, &envelope("a.xlsx", book)).is_none());
    }
}
