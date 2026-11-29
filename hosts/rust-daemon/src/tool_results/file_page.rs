use anima_core::{Content, DataValue, TaskResult, ToolCall};
use sha2::{Digest, Sha256};

use super::MAX_PAGE_BYTES;

pub(super) fn native_range(call: &ToolCall, result: &TaskResult<Content>) -> bool {
    call.name == "read_file"
        && result.error.is_none()
        && result.data.as_ref().is_some_and(|data| {
            data.attachments.as_ref().is_none_or(Vec::is_empty)
                && matches!(
                    data.metadata
                        .as_ref()
                        .and_then(|meta| meta.get("readFileNextLine")),
                    Some(DataValue::Null | DataValue::Number(_))
                )
        })
}

pub(super) fn next_range(data: &Content) -> Option<String> {
    match data.metadata.as_ref()?.get("readFileNextLine")? {
        DataValue::Number(line) => Some(format!("More file lines available. Call read_file with offset={line} and a positive limit, omitting cursor.")),
        _ => None,
    }
}

// Page the already sanitized numbered range, never a fragment of raw secret data.
// Hash only the live range and its arguments, independent of this run/call ID.
pub(super) fn page(
    call: &ToolCall,
    data: &mut Content,
    cursor: &str,
    retention: &str,
) -> Result<(), String> {
    let mut hash = Sha256::new();
    let next = next_range(data);
    let args = &call.args;
    hash.update(
        serde_json::to_vec(&(
            args.get("file_path"),
            args.get("offset"),
            args.get("limit"),
            &next,
        ))
        .expect("range arguments serialize"),
    );
    hash.update(data.text.as_bytes());
    let digest = hex::encode(hash.finalize());
    let start = if cursor == "start" {
        0
    } else {
        let (signature, position) = cursor.split_once(':').ok_or("Invalid read_file cursor")?;
        if signature != digest {
            return Err(
                "The file range or its arguments changed. Restart read_file with cursor=start."
                    .into(),
            );
        }
        position
            .parse::<usize>()
            .map_err(|_| "Invalid read_file cursor position")?
    };
    let rest = data
        .text
        .get(start..)
        .ok_or("Invalid read_file cursor byte boundary")?;
    // Budget the escaped wire size as well as the plain UTF-8 size. Even control-heavy
    // text must leave room for the status header and normal dispatch scope metadata.
    let mut end = start;
    let mut cost = 0;
    for ch in rest.chars() {
        cost += match ch {
            '"' | '\\' | '\n' | '\r' | '\t' | '\x08' | '\x0c' => 2,
            '\x00'..='\x1f' => 6,
            _ => ch.len_utf8(),
        };
        if cost > MAX_PAGE_BYTES {
            break;
        }
        end += ch.len_utf8();
    }
    let (status, next_cursor) = if end < data.text.len() {
        let token = format!("{digest}:{end}");
        (
            format!(
                "Partial range. Continue read_file with the same arguments and cursor=\"{token}\"."
            ),
            DataValue::String(token),
        )
    } else {
        (
            next.unwrap_or_else(|| "End of file.".into()),
            DataValue::Null,
        )
    };
    data.metadata
        .get_or_insert_with(Default::default)
        .insert("readFileNextCursor".into(), next_cursor);
    data.text = format!(
        "[read_file bytes {start}..{end} of {}. {status}]\n{retention}{}",
        data.text.len(),
        &data.text[start..end]
    );
    Ok(())
}

pub(crate) fn explicit_page(call: &ToolCall, result: &mut TaskResult<Content>) {
    if !native_range(call, result) {
        return;
    }
    let Some(value) = call.args.get("cursor") else {
        return;
    };
    let error = match value {
        DataValue::String(cursor) => page(call, result.data.as_mut().unwrap(), cursor, "").err(),
        _ => Some("read_file cursor must be a string".into()),
    };
    if let Some(error) = error {
        *result = TaskResult::error(error, result.duration_ms);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn read_file_exact_page_boundary_and_invalid_byte_cursor() {
        let call = ToolCall {
            name: "read_file".into(),
            id: "call".into(),
            args: Default::default(),
        };
        let mut data = Content {
            text: "x".repeat(MAX_PAGE_BYTES),
            ..Default::default()
        };
        page(&call, &mut data, "start", "").unwrap();
        assert_eq!(
            data.metadata.unwrap()["readFileNextCursor"],
            DataValue::Null
        );
        assert!(data
            .text
            .starts_with("[read_file bytes 0..8192 of 8192. End of file.]"));

        let range = format!("{}🦊end", "x".repeat(MAX_PAGE_BYTES - 1));
        let mut data = Content {
            text: range.clone(),
            ..Default::default()
        };
        page(&call, &mut data, "start", "").unwrap();
        let meta = data.metadata.unwrap();
        let DataValue::String(cursor) = &meta["readFileNextCursor"] else {
            panic!("expected continuation")
        };
        let digest = cursor.split_once(':').unwrap().0;
        for invalid in [MAX_PAGE_BYTES, range.len() + 1] {
            let mut data = Content {
                text: range.clone(),
                ..Default::default()
            };
            assert!(page(&call, &mut data, &format!("{digest}:{invalid}"), "").is_err());
        }
    }
}
