//! Codes such as PRJ-41 or ticket_88. A question that names one needs the
//! same code, whatever language surrounds it.
pub(super) fn identifiers(text: &str) -> impl Iterator<Item = &str> {
    identifier_spans(text).map(|(_, word)| word)
}

pub(super) fn identifier_spans(text: &str) -> impl Iterator<Item = (usize, &str)> {
    let boundary =
        |c: char| crate::bm25::is_unspaced(c) || (!c.is_alphanumeric() && !matches!(c, '-' | '_'));
    let mut offset = 0;
    text.split_inclusive(boundary).filter_map(move |part| {
        let start = offset;
        offset += part.len();
        let token = part.trim_end_matches(boundary);
        let word = token.trim_start_matches(['-', '_']);
        let start = start + token.len() - word.len();
        let word = word.trim_end_matches(['-', '_']);
        let (prefix, suffix) = word.split_once(['-', '_'])?;
        let digits = suffix.bytes().filter(u8::is_ascii_digit).count();
        (prefix.starts_with(|c: char| c.is_ascii_alphabetic())
            && digits > 0
            && (prefix.len() <= 3 || digits > 1 || word.contains('_')))
        .then_some((start, word))
    })
}
