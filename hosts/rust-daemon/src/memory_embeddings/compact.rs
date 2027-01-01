//! Shrinks the word table of a local ONNX model.
//!
//! Most of a small multilingual model is one table with a row for every word
//! piece. Storing it as bytes, with one scale per row, takes a quarter of the
//! memory. The layers that do the work keep their full precision, so results
//! stay the same on every processor.

use std::fs;
use std::io::{self, BufWriter, Write};
use std::ops::Range;
use std::path::Path;

use fastembed::{
    InitOptionsUserDefined, Pooling, TextEmbedding, TokenizerFiles, UserDefinedEmbeddingModel,
};

/// The shrunk copy, kept beside the download it was made from. Raise the
/// number when [`write`] changes what it makes.
pub(super) const COPY: &str = "anima-compact-1.onnx";

const FLOAT: u64 = 1;
const INT8: u64 = 3;

/// Field numbers from onnx.proto, down to [`TENSOR_DATA`].
const MODEL_GRAPH: u64 = 7;
const GRAPH_NODE: u64 = 1;
const GRAPH_INITIALIZER: u64 = 5;
const NODE_INPUT: u64 = 1;
const NODE_OUTPUT: u64 = 2;
const NODE_OPERATION: u64 = 4;
const NODE_ATTRIBUTE: u64 = 5;
const ATTRIBUTE_NAME: u64 = 1;
const ATTRIBUTE_INTEGER: u64 = 3;
const ATTRIBUTE_KIND: u64 = 20;
const ATTRIBUTE_KIND_INTEGER: u64 = 2;
const TENSOR_DIMENSION: u64 = 1;
const TENSOR_KIND: u64 = 2;
const TENSOR_NAME: u64 = 8;
const TENSOR_DATA: u64 = 9;

/// Opens the downloaded multilingual E5 model at `original` from its shrunk
/// copy, which is made on first use.
///
/// # Errors
/// When the copy cannot be made or opened. A copy that does not open is
/// removed, so the next attempt makes a new one.
pub(super) fn open(original: &Path, options: InitOptionsUserDefined) -> io::Result<TextEmbedding> {
    let snapshot = original
        .ancestors()
        .nth(2)
        .ok_or_else(|| unexpected("it is not in a download folder"))?;
    let copy = original.with_file_name(COPY);
    if !copy.exists() {
        make_copy(original, &copy)?;
    }
    open_bytes(fs::read(&copy)?, snapshot, options).inspect_err(|_| {
        let _ = fs::remove_file(&copy);
    })
}

fn make_copy(original: &Path, copy: &Path) -> io::Result<()> {
    let model = fs::read(original)?;
    atomicwrites::AtomicFile::new(copy, atomicwrites::AllowOverwrite)
        .write(|file| {
            let mut out = BufWriter::new(file);
            write(&model, &mut out)?;
            out.flush()
        })
        .map_err(io::Error::from)
}

/// Opens an E5 model already in memory with the word splitter in `snapshot`.
pub(super) fn open_bytes(
    model: Vec<u8>,
    snapshot: &Path,
    options: InitOptionsUserDefined,
) -> io::Result<TextEmbedding> {
    let read = |name: &str| fs::read(snapshot.join(name));
    let files = TokenizerFiles {
        tokenizer_file: read("tokenizer.json")?,
        config_file: read("config.json")?,
        special_tokens_map_file: read("special_tokens_map.json")?,
        tokenizer_config_file: read("tokenizer_config.json")?,
    };
    let model = UserDefinedEmbeddingModel::new(model, files).with_pooling(Pooling::Mean);
    TextEmbedding::try_new_from_user_defined(model, options).map_err(super::fastembed_error)
}

/// Writes `model` with its word table stored as bytes.
///
/// # Errors
/// `InvalidData` when the model is not laid out as expected; nothing useful
/// was written then.
pub(super) fn write(model: &[u8], out: &mut impl Write) -> io::Result<()> {
    let graph_field = fields(model)?
        .into_iter()
        .find(|field| field.number == MODEL_GRAPH)
        .ok_or_else(|| unexpected("it has no graph"))?;
    let graph = &model[graph_field.payload.clone()];
    let parts = fields(graph)?;
    let (table_part, table) = largest_table(graph, &parts)?;
    let (lookup_part, ids, output) = only_lookup(graph, &parts, table.name)?;

    let nodes = [
        node("Gather", &["anima_table", ids], "anima_bytes", Some(0)),
        node("Gather", &["anima_scale", ids], "anima_row_scale", Some(0)),
        node("Cast", &["anima_bytes"], "anima_floats", None),
        node("Mul", &["anima_floats", "anima_row_scale"], output, None),
    ]
    .concat();
    let scales: Vec<f32> = table.rows().map(row_scale).collect();
    let bytes_head = tensor_head("anima_table", INT8, table.width, table.height);
    let bytes_size = table.width * table.height;
    let scales_head = tensor_head("anima_scale", FLOAT, 1, table.height);
    let scales_size = table.height * size_of::<f32>();
    let initializer = |head: &[u8], size: usize| {
        let mut data = Vec::new();
        put_key(&mut data, TENSOR_DATA, size);
        let mut field = Vec::new();
        put_key(
            &mut field,
            GRAPH_INITIALIZER,
            head.len() + data.len() + size,
        );
        field.extend_from_slice(head);
        field.extend_from_slice(&data);
        field
    };
    let bytes_field = initializer(&bytes_head, bytes_size);
    let scales_field = initializer(&scales_head, scales_size);

    let kept: usize = parts
        .iter()
        .enumerate()
        .filter(|(index, _)| *index != table_part && *index != lookup_part)
        .map(|(_, part)| part.whole.len())
        .sum();
    let graph_size =
        kept + nodes.len() + bytes_field.len() + bytes_size + scales_field.len() + scales_size;
    let mut graph_key = Vec::new();
    put_key(&mut graph_key, MODEL_GRAPH, graph_size);

    out.write_all(&model[..graph_field.whole.start])?;
    out.write_all(&graph_key)?;
    for (index, part) in parts.iter().enumerate() {
        if index == lookup_part {
            // Why: nodes run in file order, so the new ones take the old one's place.
            out.write_all(&nodes)?;
        } else if index != table_part {
            out.write_all(&graph[part.whole.clone()])?;
        }
    }
    out.write_all(&bytes_field)?;
    let mut line = Vec::with_capacity(table.width);
    for (row, scale) in table.rows().zip(&scales) {
        line.clear();
        line.extend(floats(row).map(|value| (value / scale).round() as i8 as u8));
        out.write_all(&line)?;
    }
    out.write_all(&scales_field)?;
    for scale in &scales {
        out.write_all(&scale.to_le_bytes())?;
    }
    out.write_all(&model[graph_field.whole.end..])
}

struct Table<'a> {
    name: &'a str,
    height: usize,
    width: usize,
    data: &'a [u8],
}

impl Table<'_> {
    fn rows(&self) -> impl Iterator<Item = &[u8]> {
        self.data.chunks_exact(self.width * size_of::<f32>())
    }
}

fn floats(row: &[u8]) -> impl Iterator<Item = f32> + '_ {
    row.chunks_exact(size_of::<f32>())
        .map(|bytes| f32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]))
}

fn row_scale(row: &[u8]) -> f32 {
    let largest = floats(row).fold(0.0_f32, |largest, value| largest.max(value.abs()));
    if largest > 0.0 {
        largest / 127.0
    } else {
        1.0
    }
}

fn largest_table<'a>(graph: &'a [u8], parts: &[Field]) -> io::Result<(usize, Table<'a>)> {
    let mut largest: Option<(usize, Table<'a>)> = None;
    for (index, part) in parts.iter().enumerate() {
        if part.number != GRAPH_INITIALIZER {
            continue;
        }
        let tensor = &graph[part.payload.clone()];
        let (mut shape, mut kind, mut name, mut data) = (Vec::new(), 0, "", &tensor[..0]);
        for field in fields(tensor)? {
            let payload = &tensor[field.payload.clone()];
            match field.number {
                TENSOR_DIMENSION if field.packed() => {
                    let mut at = 0;
                    while at < payload.len() {
                        shape.push(varint(payload, &mut at)?);
                    }
                }
                TENSOR_DIMENSION => shape.push(field.value),
                TENSOR_KIND => kind = field.value,
                TENSOR_NAME => name = text(payload)?,
                TENSOR_DATA => data = payload,
                _ => {}
            }
        }
        let [height, width] = shape[..] else {
            continue;
        };
        let (Ok(height), Ok(width)) = (usize::try_from(height), usize::try_from(width)) else {
            continue;
        };
        let size = height
            .checked_mul(width)
            .and_then(|count| count.checked_mul(size_of::<f32>()));
        if kind != FLOAT || width == 0 || size != Some(data.len()) {
            continue;
        }
        if largest
            .as_ref()
            .is_none_or(|(_, table)| table.data.len() < data.len())
        {
            largest = Some((
                index,
                Table {
                    name,
                    height,
                    width,
                    data,
                },
            ));
        }
    }
    largest.ok_or_else(|| unexpected("it has no word table"))
}

/// The one node that reads the table, with its row numbers and its output.
fn only_lookup<'a>(
    graph: &'a [u8],
    parts: &[Field],
    table: &str,
) -> io::Result<(usize, &'a str, &'a str)> {
    let mut found = None;
    for (index, part) in parts.iter().enumerate() {
        if part.number != GRAPH_NODE {
            continue;
        }
        let node = &graph[part.payload.clone()];
        let (mut inputs, mut outputs, mut operation, mut axis) = (Vec::new(), Vec::new(), "", 0);
        for field in fields(node)? {
            let payload = &node[field.payload.clone()];
            match field.number {
                NODE_INPUT => inputs.push(text(payload)?),
                NODE_OUTPUT => outputs.push(text(payload)?),
                NODE_OPERATION => operation = text(payload)?,
                NODE_ATTRIBUTE => {
                    for attribute in fields(payload)? {
                        if attribute.number == ATTRIBUTE_INTEGER {
                            axis = attribute.value;
                        }
                    }
                }
                _ => {}
            }
        }
        if !inputs.contains(&table) {
            continue;
        }
        match (operation, &inputs[..], &outputs[..]) {
            ("Gather", [first, ids], [output]) if *first == table && axis == 0 => {
                if found.replace((index, *ids, *output)).is_some() {
                    return Err(unexpected("its word table is read twice"));
                }
            }
            _ => return Err(unexpected("its word table is not a plain lookup")),
        }
    }
    found.ok_or_else(|| unexpected("nothing reads its word table"))
}

fn node(operation: &str, inputs: &[&str], output: &str, axis: Option<u64>) -> Vec<u8> {
    let mut body = Vec::new();
    for input in inputs {
        put_bytes(&mut body, NODE_INPUT, input.as_bytes());
    }
    put_bytes(&mut body, NODE_OUTPUT, output.as_bytes());
    put_bytes(&mut body, NODE_OPERATION, operation.as_bytes());
    let attribute = match (operation, axis) {
        ("Cast", _) => Some(("to", FLOAT)),
        (_, Some(axis)) => Some(("axis", axis)),
        _ => None,
    };
    if let Some((name, value)) = attribute {
        let mut field = Vec::new();
        put_bytes(&mut field, ATTRIBUTE_NAME, name.as_bytes());
        put_number(&mut field, ATTRIBUTE_INTEGER, value);
        put_number(&mut field, ATTRIBUTE_KIND, ATTRIBUTE_KIND_INTEGER);
        put_bytes(&mut body, NODE_ATTRIBUTE, &field);
    }
    let mut node = Vec::new();
    put_bytes(&mut node, GRAPH_NODE, &body);
    node
}

fn tensor_head(name: &str, kind: u64, width: usize, height: usize) -> Vec<u8> {
    let mut head = Vec::new();
    put_number(&mut head, TENSOR_DIMENSION, height as u64);
    put_number(&mut head, TENSOR_DIMENSION, width as u64);
    put_number(&mut head, TENSOR_KIND, kind);
    put_bytes(&mut head, TENSOR_NAME, name.as_bytes());
    head
}

/// One protobuf field: where it is, and its number when it holds one.
struct Field {
    number: u64,
    wire: u64,
    value: u64,
    payload: Range<usize>,
    whole: Range<usize>,
}

impl Field {
    fn packed(&self) -> bool {
        self.wire == 2
    }
}

fn fields(message: &[u8]) -> io::Result<Vec<Field>> {
    let mut found = Vec::new();
    let mut at = 0;
    while at < message.len() {
        let start = at;
        let key = varint(message, &mut at)?;
        let (number, wire) = (key >> 3, key & 7);
        let mut value = 0;
        let mut payload = at..at;
        let size = match wire {
            0 => {
                value = varint(message, &mut at)?;
                0
            }
            1 => 8,
            2 => usize::try_from(varint(message, &mut at)?)
                .map_err(|_| unexpected("a field is too long"))?,
            5 => 4,
            _ => return Err(unexpected("a field has an unknown layout")),
        };
        if wire != 0 {
            let end = at
                .checked_add(size)
                .filter(|end| *end <= message.len())
                .ok_or_else(|| unexpected("it ends early"))?;
            payload = at..end;
            at = end;
        }
        found.push(Field {
            number,
            wire,
            value,
            payload,
            whole: start..at,
        });
    }
    Ok(found)
}

fn varint(bytes: &[u8], at: &mut usize) -> io::Result<u64> {
    let mut value = 0;
    for shift in (0..64).step_by(7) {
        let byte = *bytes.get(*at).ok_or_else(|| unexpected("it ends early"))?;
        *at += 1;
        value |= u64::from(byte & 0x7f) << shift;
        if byte < 0x80 {
            return Ok(value);
        }
    }
    Err(unexpected("a number is too long"))
}

fn put_varint(out: &mut Vec<u8>, mut value: u64) {
    while value >= 0x80 {
        out.push((value & 0x7f) as u8 | 0x80);
        value >>= 7;
    }
    out.push(value as u8);
}

fn put_number(out: &mut Vec<u8>, field: u64, value: u64) {
    put_varint(out, field << 3);
    put_varint(out, value);
}

fn put_key(out: &mut Vec<u8>, field: u64, size: usize) {
    put_varint(out, field << 3 | 2);
    put_varint(out, size as u64);
}

fn put_bytes(out: &mut Vec<u8>, field: u64, bytes: &[u8]) {
    put_key(out, field, bytes.len());
    out.extend_from_slice(bytes);
}

fn text(bytes: &[u8]) -> io::Result<&str> {
    std::str::from_utf8(bytes).map_err(|_| unexpected("a name is not text"))
}

fn unexpected(problem: &str) -> io::Error {
    io::Error::new(
        io::ErrorKind::InvalidData,
        format!("the model cannot be shrunk: {problem}"),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tensor(name: &str, width: usize, values: &[f32]) -> Vec<u8> {
        let mut body = tensor_head(name, FLOAT, width, values.len() / width);
        let data: Vec<u8> = values
            .iter()
            .flat_map(|value| value.to_le_bytes())
            .collect();
        put_bytes(&mut body, TENSOR_DATA, &data);
        let mut field = Vec::new();
        put_bytes(&mut field, GRAPH_INITIALIZER, &body);
        field
    }

    fn model(parts: &[Vec<u8>]) -> Vec<u8> {
        let mut model = Vec::new();
        put_number(&mut model, 1, 8);
        put_bytes(&mut model, MODEL_GRAPH, &parts.concat());
        put_bytes(&mut model, 2, b"made for a test");
        model
    }

    const WORDS: [f32; 6] = [0.5, -1.0, 0.25, 0.0, 0.0, 0.0];

    fn small(lookup: &[Vec<u8>]) -> Vec<u8> {
        let before = node("Identity", &["input_ids"], "ids", None);
        let after = node("Identity", &["words_out"], "last", None);
        model(&[
            before,
            lookup.concat(),
            after,
            tensor("bias", 1, &[3.0]),
            tensor("words", 3, &WORDS),
        ])
    }

    fn shrink(model: &[u8]) -> io::Result<Vec<u8>> {
        let mut out = Vec::new();
        write(model, &mut out).map(|()| out)
    }

    #[test]
    fn only_the_word_table_and_its_lookup_change() {
        let lookup = node("Gather", &["words", "ids"], "words_out", Some(0));
        let original = small(&[lookup]);
        let shrunk = shrink(&original).unwrap();

        let top = fields(&shrunk).unwrap();
        assert_eq!(
            top.iter().map(|field| field.number).collect::<Vec<_>>(),
            [1, MODEL_GRAPH, 2]
        );
        assert_eq!(&shrunk[top[2].payload.clone()], b"made for a test");
        let graph = &shrunk[top[1].payload.clone()];
        let (mut operations, mut tensors) = (Vec::new(), Vec::new());
        for part in fields(graph).unwrap() {
            let body = &graph[part.payload.clone()];
            let pick = |number| {
                fields(body)
                    .unwrap()
                    .into_iter()
                    .filter(|field| field.number == number)
                    .map(|field| body[field.payload].to_vec())
                    .next_back()
                    .unwrap()
            };
            if part.number == GRAPH_NODE {
                operations.push((pick(NODE_OPERATION), pick(NODE_OUTPUT)));
            } else {
                tensors.push((pick(TENSOR_NAME), pick(TENSOR_DATA)));
            }
        }
        let named = |pairs: &[(&str, &str)]| {
            pairs
                .iter()
                .map(|(one, two)| (one.as_bytes().to_vec(), two.as_bytes().to_vec()))
                .collect::<Vec<_>>()
        };
        assert_eq!(
            operations,
            named(&[
                ("Identity", "ids"),
                ("Gather", "anima_bytes"),
                ("Gather", "anima_row_scale"),
                ("Cast", "anima_floats"),
                ("Mul", "words_out"),
                ("Identity", "last"),
            ])
        );
        assert_eq!(tensors[0], (b"bias".to_vec(), 3.0_f32.to_le_bytes().into()));
        assert_eq!(tensors[1].0, b"anima_table");
        assert_eq!(tensors[2].0, b"anima_scale");
        let scales: Vec<f32> = floats(&tensors[2].1).collect();
        for (index, value) in WORDS.iter().enumerate() {
            let scale = scales[index / 3];
            let restored = f32::from(tensors[1].1[index] as i8) * scale;
            assert!(
                (restored - value).abs() <= scale / 2.0,
                "{restored} {value}"
            );
        }
    }

    #[test]
    fn a_model_it_does_not_understand_is_refused() {
        let gather = |output| node("Gather", &["words", "ids"], output, Some(0));
        for lookup in [
            vec![],
            vec![gather("words_out"), gather("again")],
            vec![node("MatMul", &["words", "ids"], "words_out", None)],
            vec![node("Gather", &["words", "ids"], "words_out", Some(1))],
        ] {
            let error = shrink(&small(&lookup)).unwrap_err();
            assert_eq!(error.kind(), io::ErrorKind::InvalidData);
        }
        let whole = small(&[gather("words_out")]);
        assert!(shrink(&whole[..whole.len() - 1]).is_err());
        assert!(shrink(b"").is_err());
    }
}
