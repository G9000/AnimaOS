use super::*;

/// Real provider wording, each with a marker that must never be shown.
#[test]
fn failures_become_one_plain_sentence_without_the_provider_text() {
    use CheckReason::*;
    let here = Place::Local {
        this_computer: true,
    };
    let away = Place::Local {
        this_computer: false,
    };
    let cases = [
        (Place::Hosted, "OpenAI API error (401): LEAK", Auth),
        (
            Place::Hosted,
            "Google (Gemini) API error (400): API key not valid. LEAK",
            Auth,
        ),
        (
            Place::Hosted,
            "OPENAI_API_KEY is not configured for host-supplied LEAK models",
            Auth,
        ),
        (
            Place::ChatGpt,
            "ChatGPT is disconnected; sign in in settings LEAK",
            Auth,
        ),
        (
            Place::Hosted,
            "OpenAI API error (429): insufficient_quota LEAK",
            Quota,
        ),
        (Place::Hosted, "Groq API error (429): LEAK", Quota),
        (
            Place::ChatGpt,
            "ChatGPT subscription usage limit reached; LEAK",
            Quota,
        ),
        (Place::Hosted, "OpenAI API error (404): LEAK", Model),
        (
            Place::Hosted,
            "OpenRouter API error (400): LEAK is not a valid model ID",
            Model,
        ),
        (
            here,
            "Ollama API error (400): \"LEAK\" does not support chat",
            Model,
        ),
        (
            Place::ChatGpt,
            "ChatGPT subscription selected model is unsupported; LEAK",
            Model,
        ),
        (
            Place::Hosted,
            "OpenAI stream request failed: LEAK",
            Unreachable,
        ),
        (here, "Ollama stream request failed: LEAK", Unreachable),
        (away, "Ollama stream request failed: LEAK", Unreachable),
        (
            Place::Hosted,
            "OpenAI request failed: operation timed out LEAK",
            Timeout,
        ),
        (here, "Ollama API error (500): LEAK", Other),
        (Place::Hosted, "OpenAI API error (503): LEAK", Other),
        (Place::Hosted, "LEAK", Other),
    ];
    for (place, error, expected) in cases {
        let (reason, message) = describe("Example", place, &Problem::Failed(error.into()));
        assert_eq!(reason, expected, "{error}");
        assert!(!message.contains("LEAK"), "{message}");
        assert!(
            message.ends_with('.') && !message.contains('\n'),
            "{message}"
        );
    }
}

#[test]
fn only_a_loopback_address_is_called_this_computer() {
    for url in [
        "http://127.0.0.1:11434/v1",
        "http://localhost:8000",
        "http://[::1]:8000/v1",
    ] {
        assert!(is_loopback_url(url), "{url}");
    }
    for url in ["http://192.168.1.5:11434/v1", "https://box.example/v1", ""] {
        assert!(!is_loopback_url(url), "{url}");
    }
}
