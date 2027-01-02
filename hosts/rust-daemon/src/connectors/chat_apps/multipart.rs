//! The smallest `multipart/form-data` writer the two platforms need.

#[derive(Clone, Debug, Default, PartialEq)]
pub(crate) struct Form {
    parts: Vec<Part>,
}

#[derive(Clone, Debug, PartialEq)]
struct Part {
    name: String,
    file: Option<(String, &'static str)>,
    bytes: Vec<u8>,
}

/// Header values are quoted, so quotes and line breaks must not end them early.
fn quoted(value: &str) -> String {
    value
        .chars()
        .filter(|character| !character.is_control())
        .map(|character| match character {
            '"' | '\\' => '_',
            other => other,
        })
        .collect()
}

impl Form {
    pub(super) fn text(&mut self, name: &str, value: String) {
        self.parts.push(Part {
            name: name.into(),
            file: None,
            bytes: value.into_bytes(),
        });
    }

    pub(super) fn file(&mut self, name: &str, filename: String, bytes: Vec<u8>) {
        let mime = super::mime_of(&filename);
        self.parts.push(Part {
            name: name.into(),
            file: Some((filename, mime)),
            bytes,
        });
    }

    /// The content type to send and the encoded body.
    pub(crate) fn encode(&self) -> (String, Vec<u8>) {
        let boundary = format!("anima-{}", uuid::Uuid::new_v4().simple());
        let mut body = Vec::new();
        for part in &self.parts {
            let mut header = format!(
                "--{boundary}\r\nContent-Disposition: form-data; name=\"{}\"",
                quoted(&part.name)
            );
            if let Some((filename, mime)) = &part.file {
                header.push_str(&format!(
                    "; filename=\"{}\"\r\nContent-Type: {mime}",
                    quoted(filename)
                ));
            }
            header.push_str("\r\n\r\n");
            body.extend_from_slice(header.as_bytes());
            body.extend_from_slice(&part.bytes);
            body.extend_from_slice(b"\r\n");
        }
        body.extend_from_slice(format!("--{boundary}--\r\n").as_bytes());
        (format!("multipart/form-data; boundary={boundary}"), body)
    }
}
