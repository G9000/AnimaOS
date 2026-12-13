use std::fs;
use std::path::Path;

use ra_ap_rustc_lexer::{strip_shebang, tokenize, FrontmatterAllowed, TokenKind};

const BLOCK_LIMIT: &str = "shorten this comment to two lines and 160 characters";
const DENSITY_LIMIT: &str = "keep at most four comment lines in any 20 lines";

fn violations(source: &str) -> Vec<(usize, &'static str)> {
    let mut errors = Vec::new();
    let mut lines = Vec::new();
    let mut line = 1;
    let mut block = None;
    let mut rest = &source[strip_shebang(source).unwrap_or(0)..];
    for token in tokenize(rest, FrontmatterAllowed::Yes) {
        let (text, tail) = rest.split_at(token.len as usize);
        rest = tail;
        let start = line;
        line += text.bytes().filter(|&byte| byte == b'\n').count();
        let body = match token.kind {
            TokenKind::LineComment { doc_style: None } => &text[2..],
            TokenKind::BlockComment {
                doc_style: None, ..
            } => text[2..].strip_suffix("*/").unwrap_or(&text[2..]),
            TokenKind::Whitespace if line - start <= 1 => continue,
            _ => {
                block = None;
                continue;
            }
        };
        let (first, chars) = block.get_or_insert((start, 0usize));
        *chars += body
            .lines()
            .map(|s| s.trim().chars().count())
            .sum::<usize>();
        if (line - *first >= 2 || *chars > 160) && errors.last() != Some(&(*first, BLOCK_LIMIT)) {
            errors.push((*first, BLOCK_LIMIT));
        }
        lines.extend(start..=line);
    }
    lines.dedup();
    if let Some(window) = lines.windows(5).find(|w| w[4] - w[0] < 20) {
        errors.push((window[4], DENSITY_LIMIT));
    }
    errors
}

fn check_tree(dir: &Path, errors: &mut Vec<String>) {
    for entry in fs::read_dir(dir).unwrap() {
        let entry = entry.unwrap();
        let path = entry.path();
        let kind = entry.file_type().unwrap();
        if kind.is_dir() {
            check_tree(&path, errors);
        } else if kind.is_file() && path.extension().is_some_and(|ext| ext == "rs") {
            for (line, reason) in violations(&fs::read_to_string(&path).unwrap()) {
                errors.push(format!("{}:{line}: {reason}", path.display()));
            }
        }
    }
}

#[test]
fn allows_short_explanations_and_ignores_literals_and_rustdoc() {
    let source = r###"
        //! Module documentation.
        /// A long example.
        /// More documentation.
        /** More
         * API
         * docs */
        let url = "https://example.org/*";
        let sample = br##"
            // first
            // second
            // third
        "##;
        // Preserve pairs across retries.
        // Results can arrive out of order.
        let _ = '"';
        /* one /* nested */ note */
    "###;
    assert!(violations(source).is_empty());
}

#[test]
fn rejects_long_blocks_and_reports_the_first_line() {
    for source in [
        "fn f() {}\r\n// one\r\n// two\r\n// three",
        "\n/* one\n   /* nested */\n   three */",
        "\n//// one\n//// two\n//// three",
        "\n// one\n/* two */\n// three",
    ] {
        assert_eq!(violations(source), [(2, BLOCK_LIMIT)], "{source}");
    }
    assert!(violations(&format!("// {}", "語".repeat(160))).is_empty());
    assert_eq!(
        violations(&format!("let n = 1; // {}", "語".repeat(161))),
        [(1, BLOCK_LIMIT)]
    );
}

#[test]
fn rejects_a_running_commentary_even_when_code_separates_the_notes() {
    let notes = "let n = 1; // next\n".repeat(4);
    assert!(violations(&notes).is_empty());
    assert_eq!(violations(&format!("{notes}// next")), [(5, DENSITY_LIMIT)]);
    assert!(violations(&format!("{notes}{}// next", "\n".repeat(16))).is_empty());
}

#[test]
fn core_comments_are_concise() {
    let root = std::env::current_dir().unwrap();
    assert!(
        root.join("tests/comment_budget.rs").is_file(),
        "run the comment check from the anima-core crate"
    );
    let mut errors = Vec::new();
    check_tree(&root, &mut errors);
    errors.sort();
    assert!(errors.is_empty(), "\n{}", errors.join("\n"));
}
