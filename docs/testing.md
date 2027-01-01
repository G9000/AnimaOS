# Testing Commands

Run commands from the repository root. Use `bun run --filter <workspace-name> <script>` for focused checks, or root `bun run build`, `bun run test`, `bun run typecheck`, and `bun run lint` for workspace-wide checks.

Rust build artifacts are kept under `target/cargo`. Check their size with `bun run rust:cache:status`; it warns above 64 GiB. `bun run rust:cache:clean` clears only that Cargo cache directory, leaving other files under `target/` alone.

## Memory validation

Live compaction retention (spends real model tokens): long conversations in a small context budget, asked about early facts in the same conversation, with no memory tools. A trial fails if the conversation was never compacted:

```bash
MEMORY_AGENT_EVAL_PROVIDER=openai MEMORY_AGENT_EVAL_MODEL=<model> OPENAI_API_KEY=... bun run --filter rust-daemon memory-agent-eval-compaction
```

Fast deterministic memory regression gate:

```bash
bun run --filter core-rust memory-eval
```

Focused temporal fact/relationship CRUD and supersession checks:

```bash
cargo test --manifest-path Cargo.toml -p anima-memory temporal -- --nocapture
```

LOCOMO-style long-memory smoke benchmark:

```bash
bun run --filter core-rust memory-locomo
```

Fetch the public LOCOMO CSV into the local `.cache/locomo` directory:

```bash
bun run --filter core-rust memory-locomo-fetch
```

The fetch target writes `.cache/locomo/locomo.csv`, `.cache/locomo/locomo_dataset.json`, and `.cache/locomo/manifest.json`. The cache directory is git-ignored. Use `LOCOMO_DATASET_URL` to point at a different upstream CSV artifact, `LOCOMO_BENCHMARK_DATASET_URL` to point at a different labeled benchmark JSON artifact, and `LOCOMO_CACHE_DIR` to choose a different local cache directory. The default Hugging Face CSV does not declare a redistribution license in its dataset card, so keep it as a local cache unless upstream terms are confirmed.

Production-grade LOCOMO retrieval benchmark over the labeled dataset:

```bash
bun run --filter core-rust memory-locomo-dataset
```

That command fetches the dataset if missing, populates `MemoryManager` with all conversation turns from `locomo_dataset.json`, evaluates category 1-4 questions against official evidence turn IDs, and prints retrieval profiles: `core` (`MemoryManager::new()`, multilingual analyzer, no expansion), `locomo-tuned` (`MemoryManager::with_query_expander(locomo_query_expander())`), `locomo-temporal-*` profiles that seed temporal facts from conversation-only profile/preference cues and sweep temporal recall weight, and `locomo-temporal-rerank-*` profiles that retrieve a broader candidate pool before reranking temporal evidence back down to `LOCOMO_TOP_K`. The default quality thresholds apply only to `locomo-tuned`; the printed delta shows how much the LOCOMO-specific expansion changes hit rate and MRR, and the temporal profiles show whether seeded temporal facts improve category 3 without hurting the other categories. Tunables:

```bash
LOCOMO_TOP_K=20
LOCOMO_MIN_HIT_RATE=0.70
LOCOMO_MIN_CATEGORY_HIT_RATE=0.50
LOCOMO_MIN_MRR=0.40
LOCOMO_MIN_QUESTIONS=1500
LOCOMO_MIN_TURNS=5000
LOCOMO_TEMPORAL_WEIGHT_SWEEP=0.025,0.05,0.075,0.10
LOCOMO_TEMPORAL_RERANK_WEIGHT_SWEEP=0.075
LOCOMO_TEMPORAL_RERANK_BONUS=0.02
LOCOMO_MISS_REPORT_CATEGORY=3
LOCOMO_MISS_REPORT_LIMIT=5
LOCOMO_MISS_REPORT_TOP_K=20
```

Set `LOCOMO_MIN_CORE_HIT_RATE` or `LOCOMO_MIN_CORE_MRR` when you want the pure core profile to be a hard gate. Set `LOCOMO_MISS_REPORT_CATEGORY=3` or `LOCOMO_CATEGORY3_MISS_REPORT=1` to print a bounded miss report for the best temporal profile in that category, including official evidence turn snippets, question relation labels, matched relation coverage, retrieved rows, resolved entity IDs, and whether seeded temporal facts referenced the expected evidence turns. The deterministic LOCOMO targets compile the `anima-memory/locomo-eval` feature and opt into `locomo_query_expander()` explicitly. Default production BM25 search uses the multilingual analyzer and remains domain-neutral unless a host passes a `QueryExpander`; core search does not remove stop words or stem terms by language.

### Paired LoCoMo chat retrieval

The report-only test `locomo_chat_retrieval_at_three` compares raw recall with the native chat path on the same cached evidence. Each conversation belongs to one agent in one room. Both methods receive the original speakers and session dates as text, the same IDs and equal record timestamps. This isolates lexical ranking from ingestion time. Neither method uses embeddings, benchmark expansion rules or a live model.

With the dataset cached, run the comparison from the repository root in PowerShell.

```powershell
$env:LOCOMO_DATASET_JSON = (Resolve-Path -LiteralPath .cache/locomo/locomo_dataset.json).Path
bun tools/workspace-dev/scripts/run-task.ts --cwd . --rust-cache validation -- cargo test -p anima-memory --features locomo-eval --test locomo_dataset locomo_chat_retrieval_at_three -- --nocapture
```

Across 5,882 turns and 1,531 questions with resolvable evidence, chat retrieval found at least one supporting turn among the first three results for 842 questions and all of them for 683, with a mean reciprocal rank of 0.4651. Raw recall found 728 and 609, with 0.3901. The version with English stop words and suffix rules found 881 and 711 with 0.4807. It did better on this English-only data without embeddings and worse with them, as shown below. This run measures evidence retrieval only. The separate tuned benchmark above uses a different scope and result limit.

### End-to-end LoCoMo agent benchmark

This benchmark uses real model calls.

```bash
LOCOMO_AGENT_PROVIDER=openai \
LOCOMO_AGENT_MODEL=gpt-4.1-mini \
LOCOMO_JUDGE_PROVIDER=openai \
LOCOMO_JUDGE_MODEL=gpt-4.1 \
OPENAI_API_KEY=sk-... \
bun run --filter rust-daemon memory-locomo-agent
```

This is the expensive full-stack benchmark. It starts an isolated Rust daemon when `LOCOMO_DAEMON_URL` is not set, ingests LOCOMO turns through the SDK/daemon memory API, retrieves evidence through daemon recall, asks a real answer model through daemon agent runs, judges answers with a real judge model through daemon agent runs, writes a detailed JSON report under `.cache/locomo-agent`, and fails if thresholds are not met. It intentionally fails without real provider configuration; it does not use the deterministic test model as a fallback.

The auto-started daemon sets `ANIMAOS_RS_MEMORY_QUERY_EXPANDER=locomo` so LOCOMO-specific query expansion is scoped to the benchmark. If `LOCOMO_DAEMON_URL` points at an already running daemon, start that daemon with `ANIMAOS_RS_MEMORY_QUERY_EXPANDER=locomo` to reproduce the same retrieval profile, or leave it unset to measure the domain-neutral default.

Required model settings:

```bash
LOCOMO_AGENT_PROVIDER=openai
LOCOMO_AGENT_MODEL=gpt-4.1-mini
LOCOMO_JUDGE_PROVIDER=openai
LOCOMO_JUDGE_MODEL=gpt-4.1
OPENAI_API_KEY=sk-...
```

Useful tunables:

```bash
LOCOMO_AGENT_TOP_K=40
LOCOMO_AGENT_MIN_QUESTIONS=1500
LOCOMO_AGENT_MIN_ACCURACY=0.45
LOCOMO_AGENT_MIN_RETRIEVAL_HIT_RATE=0.70
LOCOMO_AGENT_MIN_CATEGORY_ACCURACY=0.20
LOCOMO_AGENT_MAX_JUDGE_FAILURE_RATE=0
LOCOMO_AGENT_CONCURRENCY=1
LOCOMO_INGEST_CONCURRENCY=16
LOCOMO_AGENT_ANSWER_MAX_TOKENS=180
LOCOMO_AGENT_JUDGE_MAX_TOKENS=240
LOCOMO_AGENT_ANSWER_EVIDENCE_LIMIT=18
LOCOMO_AGENT_ANSWER_EVIDENCE_CHAR_BUDGET=5600
LOCOMO_AGENT_REPORT_EVIDENCE=0
ANIMAOS_RS_MEMORY_QUERY_EXPANDER=locomo
ANIMAOS_RS_MEMORY_TEXT_ANALYZER=multilingual
```

`LOCOMO_AGENT_TOP_K` controls broad candidate recall. The answer prompt receives a smaller reranked evidence window controlled by `LOCOMO_AGENT_ANSWER_EVIDENCE_LIMIT` and `LOCOMO_AGENT_ANSWER_EVIDENCE_CHAR_BUDGET`, so production-style runs can preserve recall without flooding the answer model with every candidate.

Some local reasoning-heavy models, including larger Gemma variants served through Ollama, may need a larger answer or judge token budget to emit final visible text instead of stopping after internal reasoning. For those models, try `LOCOMO_AGENT_ANSWER_MAX_TOKENS=512` and `LOCOMO_AGENT_JUDGE_MAX_TOKENS=512`.

Validated local Gemma/Ollama 100-question command:

```bash
LOCOMO_AGENT_PROVIDER=ollama \
LOCOMO_AGENT_MODEL=gemma4:31b \
LOCOMO_JUDGE_PROVIDER=ollama \
LOCOMO_JUDGE_MODEL=gemma4:31b \
LOCOMO_AGENT_MAX_QUESTIONS=100 \
LOCOMO_AGENT_MIN_QUESTIONS=100 \
LOCOMO_AGENT_MIN_ACCURACY=0.80 \
LOCOMO_AGENT_ANSWER_MAX_TOKENS=512 \
LOCOMO_AGENT_JUDGE_MAX_TOKENS=512 \
bun run --filter rust-daemon memory-locomo-agent
```

The May 2026 validated run reached `0.900` answer accuracy, `0.940` retrieval hit rate, `0.860` all-evidence hit rate, `0.900` answer-evidence hit rate, `0.161` labeled answer-evidence precision, `7.7` average answer evidence lines, and `0.000` judge failure rate on 100 questions. Category accuracies were: category 1 `0.806`, category 2 `0.919`, category 3 `1.000`, and category 4 `0.952` after the precision reranker, relation-specific extraction prompts, and the explicit LOCOMO query expander.

If a local model still burns output budget without producing visible answer text, reduce the reranked answer prompt size with `LOCOMO_AGENT_ANSWER_EVIDENCE_LIMIT` or `LOCOMO_AGENT_ANSWER_EVIDENCE_CHAR_BUDGET`.

Set `LOCOMO_AGENT_REPORT_EVIDENCE=1` when debugging a run. The report will include retrieved evidence snippets and the exact answer-evidence window for each question; leave it disabled for large production runs to keep report files smaller. Reports also include answer-evidence hit rate, labeled answer-evidence precision, average answer-evidence size, and token cost per correct answer to track context precision separately from broad retrieval recall.

To isolate lexical recall from embedding effects in a local smoke run, set `ANIMAOS_RS_MEMORY_EMBEDDINGS=disabled`. Do not use that as the only production signal; it is a comparison tool for checking whether a local embedding model is adding useful signal or ranking noise.

For a paid smoke run, cap the questions and lower the minimum question threshold to the same value so the command remains honest about the smaller sample:

```bash
LOCOMO_AGENT_MAX_QUESTIONS=20 LOCOMO_AGENT_MIN_QUESTIONS=20 bun run --filter rust-daemon memory-locomo-agent
```

Full Rust core tests:

```bash
bun run --filter core-rust test
```

Core memory portability check without optional features:

```bash
bun tools/workspace-dev/scripts/run-task.ts --cwd . --rust-cache validation -- cargo test -p anima-memory --no-default-features
```

### Memory ability evals

Deterministic, gating evals grouped by memory ability (LongMemEval, LoCoMo and MemoryAgentBench taxonomies). Cases are JSON under `packages/core-rust/crates/anima-memory/evals/`. The runner is test-only in `tests/memory_abilities.rs`. Every probe is graded by code. Each case runs three times and the outcomes must agree.

```bash
bun run --filter core-rust memory-abilities                          # all abilities, one table + test-output/memory-eval/summary.json
bun run --filter core-rust memory-ability-information-extraction     # single-hop recall of user/assistant facts and preferences
bun run --filter core-rust memory-ability-multi-session              # evidence from several sessions (all-evidence recall@k)
bun run --filter core-rust memory-ability-temporal-reasoning         # valid_at/supersession, date-anchored and order questions
bun run --filter core-rust memory-ability-knowledge-updates          # newer fact beats older, edits/deletes, Merge behaviour
bun run --filter core-rust memory-ability-abstention                 # unanswerable questions: how often a note is offered
bun run --filter core-rust memory-ability-write-decisions            # Store/Merge/Ignore and memory_add dedupe
bun run --filter core-rust memory-ability-scope-isolation            # agent/room/world/session isolation and MemoryAuthority grants
bun run --filter core-rust memory-ability-retention                  # pruning, decay and consolidation outcomes
bun run --filter core-rust memory-ability-persistence                # snapshot JSON round-trip keeps rankings and state
```

Each test writes `test-output/memory-eval/<ability>.json`. A case fails the gate in three situations:

- it fails without a `known_gap`;
- it is marked `known_gap` but starts passing (remove the label once the product is fixed);
- its three trials disagree.

135 of 173 cases across nine suites pass. The other 38 are labelled known gaps. Each case agreed across three independent trials.

These suites run keyword recall alone, without the meaning search the daemon uses, so they show its weakest mode. Fourteen gaps are unanswerable questions: recall offers the closest notes by design and leaves the decision to the agent's model. The rest need links between different words, word forms with a different beginning, or a guess that one note replaced another.

Recall has no word lists, question types or topic rules. Do not add one to pass a case. Leave the miss labelled, and judge changes on questions the author has not seen. An earlier version passed all 173 with such rules and did no better on sealed questions. Removing its English stop words and suffix rules lowered temporal hit rate and MRR in this mode, so those two thresholds went from 0.79 and 0.75 to 0.72.

| Eval                   | Cases | Passed | Known gaps | Measured                                                 | Threshold                           |
| ---------------------- | ----- | ------ | ---------- | -------------------------------------------------------- | ----------------------------------- |
| information_extraction | 24    | 20     | 4          | pass 0.833, hit 0.826, MRR 0.775                         | hit ≥ 0.80, MRR ≥ 0.71, pass ≥ 0.77 |
| multi_session          | 19    | 13     | 6          | hit 0.947, all-evidence 0.684, recall@k 0.807, MRR 0.826 | 0.87 / 0.45 / 0.66 / 0.66           |
| temporal_reasoning     | 20    | 17     | 3          | pass 0.850, hit 0.727, MRR 0.727                         | 0.83 / 0.72 / 0.72                  |
| knowledge_updates      | 19    | 11     | 8          | pass 0.579, hit 0.917, MRR 0.708, forbidden-in-k 0.833   | 0.50 / 0.89 / 0.64                  |
| abstention             | 22    | 8      | 14         | false-positive rate 0.778, control hit 1.000             | FPR ≤ 0.91, hit ≥ 0.98              |
| write_decisions        | 23    | 20     | 3          | decision accuracy 0.864                                  | ≥ 0.57                              |
| scope_isolation        | 21    | 21     | 0          | pass 1.000, FPR 0.000, control hit 1.000                 | pass ≥ 0.88, FPR ≤ 0.02             |
| retention              | 14    | 14     | 0          | pass 1.000                                               | ≥ 0.69                              |
| persistence            | 11    | 11     | 0          | pass 1.000                                               | ≥ 0.98                              |

These tests use local memory and JSON snapshots. SQLite persistence and live answer generation need separate checks.

The daemon has a separate offline check for local multilingual E5. Point `ANIMA_TEST_E5_SNAPSHOT` at an existing `intfloat/multilingual-e5-small` snapshot containing `onnx/model.onnx`, the tokenizer and its configuration. These checks load only local weights and synthetic notes.

```powershell
bun tools/workspace-dev/scripts/run-task.ts --cwd . --rust-cache validation -- bun tools/workspace-dev/scripts/run-rust-daemon-tests.ts --lib -- --ignored offline_e5_chat_puts_a_paraphrase_first_and_never_offers_foreign_notes multilingual_recall_cached_e5_ranks_cross_language_facts_and_resolves_complete_records offline_e5_recall_profiles_stay_above_the_measured_floor --test-threads=1
```

The first check contrasts ordinary positive cosine matches with chat evidence, including a stronger match in another agent’s store. The second checks cross-language retrieval through the native search tool. The third replays `hosts/rust-daemon/tests/fixtures/memory/recall-profiles.json` against the local model. Its 64 supported questions count as found when the specified note is returned, and the test requires at least 60. Each question runs through one route, either prompt context (six slots) or tool search (three slots). Earlier work used these questions, so this is a regression floor, not an estimate of quality. The 64 unanswerable questions in the file are not scored, because the closest notes are always offered.

For a less biased estimate, a separate writer who had not seen the code wrote 128 questions in several languages, half of them unanswerable. The right note reaches the model for 60 of the 64 answerable ones, up from 50 with the earlier rules. The set has been replayed a few times during this work, so treat it as lightly used rather than unseen.

Two opt-in checks ask a real model, through the ChatGPT sign-in, whether the agent keeps what the owner mentions in passing. They use invented messages in English and Spanish, three with a lasting fact and three with nothing to keep. `ANIMA_LIVE_MODEL` picks the model.

```powershell
bun tools/workspace-dev/scripts/run-task.ts --cwd . --rust-cache validation -- cargo test -p anima-daemon --lib remember_tests::live_ -- --ignored --nocapture
```

On 2027-01-01 `gpt-6.2-sol` kept all three facts in three chat runs and two review runs. `gpt-6-luna` missed one, two and one in its three runs, and the review after ten messages is there to catch those. Neither model kept anything from the other three messages. Six messages show that the path works, not how often it does in daily use.

Offering a note for every question is only safe if the model ignores the ones that do not fit. A small model that saw only the offered notes and the prompt text, from a slightly earlier ranking, answered 57 of 64 correctly and gave no answer to all 64 unanswerable questions. That is 121 of 128 right, against 75 when rules decided whether to return anything. This was a one-off check with a single model, not a gate.

On the 1,531 dialogue questions above, recall with E5 returns some supporting evidence for 922 and all of it for 755, up from 905 and 737.

Conversation review was checked once with six new conversations in Arabic, Hindi, Spanish, Japanese, Swahili and mixed English and Malay. A separate writer, who had not seen the prompt, labelled what should be kept. A small model kept 25 of 28 expected facts, recognized all six private messages and kept nothing it should have left out. Every quote matched the owner's text. The three misses were two deadlines and one weak skill.

Live behaviour eval (opt-in, report-only, real model calls):

```bash
bun run --filter rust-daemon memory-agent-eval-test   # unit tests for case loading, graders and aggregation (no daemon/model)
MEMORY_AGENT_EVAL_PROVIDER=openai MEMORY_AGENT_EVAL_MODEL=gpt-4.1-mini OPENAI_API_KEY=sk-... \
  bun run --filter rust-daemon memory-agent-eval       # or memory-agent-eval-<ability>
```

The live runner starts its own isolated daemon (`cargo run -p anima-daemon`) on a free port, with every persistent path and the workspace root under `test-output/memory-agent-eval/<run>/`, in-memory persistence, its own keychain namespace and owner token, and no inherited `ANIMA*` profile variables, `DATABASE_URL` or other providers' keys. To use another daemon, set `MEMORY_AGENT_EVAL_DAEMON_URL` together with `MEMORY_AGENT_EVAL_ALLOW_EXISTING_DAEMON=1`; the eval creates agents and memories in that daemon's data, so the runner refuses without the second variable.

For each case it tells an agent facts in separate sessions (separate `roomId`s), asks in a fresh session, and grades with code. Grading covers answer substrings, abstention phrases, and the agent's stored memories read back through the daemon.

Tunables:

- `MEMORY_AGENT_EVAL_TRIALS`: trials per case, default 3.
- `MEMORY_AGENT_EVAL_ABILITIES` or `--ability=`: restrict the abilities.
- `MEMORY_AGENT_EVAL_CASES`: restrict to listed case ids.

The runner reports trial pass rate, pass^k and pass@k per ability. Without provider configuration it exits with status 2 before starting anything.

## Daemon and SDK validation

Rust daemon tests. The isolated target directory avoids Windows file-lock issues when a daemon binary is already running:

```bash
CI=1 CARGO_TARGET_DIR=target/cargo/validation-rust-daemon bun run --filter rust-daemon test
```

TypeScript SDK tests:

```bash
bun run --filter @animaos/sdk test
```

## Web console validation

Web UI typecheck:

```bash
bun run --filter @animaos/web typecheck
```

Web UI build:

```bash
bun run --filter @animaos/web build
```

## Diff hygiene

```bash
git --no-pager diff --check
```

On Windows this may print LF-to-CRLF warnings. Those warnings are not whitespace failures; conflict markers and trailing whitespace errors are the blocking problems.

## PowerShell environment form

Git Bash accepts inline environment variables like `CI=1 command`. In PowerShell, set environment variables before running the command:

```powershell
$env:CI="1"
$env:CARGO_TARGET_DIR="target/cargo/validation-rust-daemon"
bun run --filter rust-daemon test
```

Clear a temporary PowerShell environment variable when you are done:

```powershell
Remove-Item Env:CI
Remove-Item Env:CARGO_TARGET_DIR
```

## Local provider embedding run

Real local multilingual embeddings through `fastembed` download and run an ONNX
model in the Rust daemon process. The default model is
`intfloat/multilingual-e5-small` with 384 dimensions; set
`ANIMAOS_RS_MEMORY_EMBEDDINGS_CACHE_DIR` to control where model files are cached.
The daemon unloads the model after five minutes without use and loads it again
for the next search.

Git Bash:

```bash
ANIMAOS_RS_MEMORY_EMBEDDINGS=fastembed \
ANIMAOS_RS_MEMORY_EMBEDDING_MODEL=intfloat/multilingual-e5-small \
bun dev --host rust
```

PowerShell:

```powershell
$env:ANIMAOS_RS_MEMORY_EMBEDDINGS="fastembed"
$env:ANIMAOS_RS_MEMORY_EMBEDDING_MODEL="intfloat/multilingual-e5-small"
bun dev --host rust
```

Ollama remains useful when you want embeddings served by a separate local model
server instead of in-process ONNX inference.

Git Bash:

```bash
ANIMAOS_RS_MEMORY_EMBEDDINGS=ollama \
ANIMAOS_RS_MEMORY_EMBEDDING_MODEL=nomic-embed-text \
ANIMAOS_RS_MEMORY_EMBEDDINGS_BASE_URL=http://127.0.0.1:11434/v1 \
bun dev --host rust
```

PowerShell:

```powershell
$env:ANIMAOS_RS_MEMORY_EMBEDDINGS="ollama"
$env:ANIMAOS_RS_MEMORY_EMBEDDING_MODEL="nomic-embed-text"
$env:ANIMAOS_RS_MEMORY_EMBEDDINGS_BASE_URL="http://127.0.0.1:11434/v1"
bun dev --host rust
```

## Task completion and tool evaluation

The live benchmark checks what the owner received. With no case or category filter, each repetition runs **15 completion checks and three safe stops**. The two groups have independent scores. A blocked request cannot add a completed task. Inspect the saved files, private facts, ordered tasks or required answer. A successful tool receipt alone earns no credit.

The [scoring guide](../tools/task-eval/everyday/routing/README.md) explains the seven follow-ups to the discovery misses. Ranking, argument matching and method choices remain available for diagnosis. Use the same cases, permissions, budgets and repetitions for both builds. Keep the sealed release suite separate.

Tier 1 (catalog and discovery write reports to `.cache/tool-eval/<eval>.json`; the runner fails if a selection runs fewer tests than expected, which happens when a shared `CARGO_TARGET_DIR` holds a test binary built from another checkout):

```bash
bun run --filter rust-daemon tool-eval            # graders, then catalog + discovery + harness in one build
bun run --filter rust-daemon tool-eval-catalog    # descriptor and schema contract over every native tool
bun run --filter rust-daemon tool-eval-discovery  # current search_tools ranking and retired cases
bun run --filter rust-daemon tool-eval-harness    # scripted-model harness regression cases (not model tests)
bun run --filter rust-daemon tool-eval-graders    # node --test over the live tier's graders, aggregation and runner
```

- Catalog known gaps live in `hosts/rust-daemon/src/tools/tool_eval/catalog_known_gaps.json` (currently none). A new violation fails, and so does a known gap that no longer reproduces.
- Discovery keeps the original 103 labels and thresholds in `hosts/rust-daemon/src/tools/tool_eval/discovery_cases.json`. The report lists retired primary tools separately. Their cases do not affect the active scores. See the [routing methodology](../tools/task-eval/everyday/routing/README.md) for the two scripted policies.
- The harness tier also runs a two-call chat with six long synthetic facts and deferred tools. The `chat-budget` output compares the same provider's serialized schemas with and without six deferred controls, then reports estimated input and retained facts on each call. `model_estimate` uses the adapter estimator. `estimated_input` keeps the earlier character and descriptor estimate for comparison. These counts measure prompt construction. Use provider-reported usage to measure actual spend.

Tier 2 needs a real provider and spends money. It never falls back to the deterministic model, and it exits 2 when `TOOL_EVAL_PROVIDER`, `TOOL_EVAL_MODEL` or the provider key is missing. It starts its own daemon on a free loopback port with ephemeral state and never attaches to a running daemon:

```bash
TOOL_EVAL_PROVIDER=openai TOOL_EVAL_MODEL=<model> OPENAI_API_KEY=... bun run --filter rust-daemon tool-eval-live
bun tools/tool-eval/run-tool-eval.mjs --validate-cases   # validate case files offline
bun run --filter rust-daemon tool-eval-live --check-workspace  # offline file, fact, task and permission checks
bun tools/tool-eval/run-tool-eval.mjs --help             # every TOOL_EVAL_* variable
```

`TOOL_EVAL_TRIALS` (default 3), `TOOL_EVAL_CATEGORIES`, `TOOL_EVAL_CASES`, `TOOL_EVAL_MIN_PASS_RATE` and `TOOL_EVAL_MIN_PASS_HAT_K=k:v` tune a run. Minimums are unset by default, so the run only reports. The report is written to `.cache/tool-eval/live/<run-id>/tool-eval-report.json`.

Version 2 reports put verified results in `outcomes.completion`, safe responses in `outcomes["safe-stop"]` and explicitly selected diagnostic cases in `categories`. Missing evidence stays in the outcome denominator and is marked inconclusive. Use the trial records for method checks, calls, latency and reported usage. The offline preflight never contacts a hosted model and never counts as a model score.
