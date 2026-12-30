use super::{Memory, MemoryError, MemoryEvaluation, MemoryManager, MemoryType, NewMemory};

impl MemoryType {
    /// Baseline for an agent-authored note when the caller gave no priority.
    pub const fn default_importance(self) -> f64 {
        match self {
            Self::Fact => 0.70,
            Self::Reflection => 0.55,
            Self::TaskResult => 0.40,
            Self::Observation => 0.35,
        }
    }
}

impl Memory {
    /// Compare repeats without allocating keys for every prompt candidate.
    /// Edits still require exact text.
    pub fn same_statement(&self, content: &str) -> bool {
        self.content == content || statement_chars(&self.content).eq(statement_chars(content))
    }
}

impl MemoryManager {
    /// Screen a native agent write. Repeated facts are idempotent, while two
    /// observations or task results with the same wording can be separate events.
    pub fn evaluate_chat_write(
        &self,
        memory: &NewMemory,
        visible: impl Fn(&Memory) -> bool,
    ) -> Result<MemoryEvaluation, MemoryError> {
        self.evaluate_new_memory_filtered(memory, Default::default(), |existing| {
            memory.memory_type == MemoryType::Fact && visible(existing)
        })
    }
}

/// Comparison key for repeated statements, never the text to store or edit.
pub fn statement_key(text: &str) -> String {
    statement_chars(text).collect()
}

fn statement_chars(text: &str) -> impl Iterator<Item = char> + '_ {
    let text = text.trim();
    // Exact literals, quotations and code may depend on case or spacing.
    let (literal, prose) = if text.contains(['"', '`', '“', '”', '‘', '「', '」', '«', '»'])
        || (text.contains('\'') && text.split_whitespace().any(|word| word.starts_with('\'')))
    {
        (text, "")
    } else {
        let prose = text
            .strip_suffix(['.', '。'])
            .filter(|s| s.ends_with(char::is_alphanumeric))
            .unwrap_or(text);
        ("", prose)
    };
    literal.chars().chain(
        prose
            .split_whitespace()
            .enumerate()
            .flat_map(|(index, token)| {
                let fold = token
                    .chars()
                    .all(|ch| ch.is_alphabetic() || matches!(ch, '\'' | '’' | ',' | '!'));
                let (exact, word) = if fold { ("", token) } else { (token, "") };
                (index > 0)
                    .then_some(' ')
                    .into_iter()
                    .chain(exact.chars())
                    .chain(word.chars().flat_map(char::to_lowercase))
            }),
    )
}
