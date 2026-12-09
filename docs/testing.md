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

End-to-end LOCOMO agent benchmark with real model calls:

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
CARGO_TARGET_DIR=target/cargo/validation-memory-no-default cargo test -p anima-memory --no-default-features
```

### Memory ability evals

Deterministic, gating evals grouped by memory ability (LongMemEval, LoCoMo and MemoryAgentBench taxonomies). Cases are JSON under `packages/core-rust/crates/anima-memory/evals/`. The runner is test-only in `tests/memory_abilities.rs`. Every probe is graded by code. Each case runs three times and the outcomes must agree.

```bash
bun run --filter core-rust memory-abilities                          # all abilities, one table + test-output/memory-eval/summary.json
bun run --filter core-rust memory-ability-information-extraction     # single-hop recall of user/assistant facts and preferences
bun run --filter core-rust memory-ability-multi-session              # evidence from several sessions (all-evidence recall@k)
bun run --filter core-rust memory-ability-temporal-reasoning         # valid_at/supersession, date-anchored and order questions
bun run --filter core-rust memory-ability-knowledge-updates          # newer fact beats older, edits/deletes, Merge behaviour
bun run --filter core-rust memory-ability-abstention                 # unanswerable questions return nothing (false-positive rate)
bun run --filter core-rust memory-ability-write-decisions            # Store/Merge/Ignore and memory_add dedupe
bun run --filter core-rust memory-ability-scope-isolation            # agent/room/world/session isolation and MemoryAuthority grants
bun run --filter core-rust memory-ability-retention                  # pruning, decay and consolidation outcomes
bun run --filter core-rust memory-ability-persistence                # snapshot JSON round-trip keeps rankings and state
```

Each test writes `test-output/memory-eval/<ability>.json`. A case fails the gate in three situations:

- it fails without a `known_gap`;
- it is marked `known_gap` but starts passing (remove the label once the product is fixed);
- its three trials disagree.

Aggregate thresholds sit in each file's `thresholds`. They are set just below these measured values, which were identical across 10 runs:

| Eval | Cases | Passed | Known gaps | Measured | Threshold |
| --- | --- | --- | --- | --- | --- |
| information_extraction | 24 | 19 | 5 | hit 0.826, MRR 0.739, pass 0.792 | hit ≥ 0.80, MRR ≥ 0.71, pass ≥ 0.77 |
| multi_session | 19 | 9 | 10 | hit 0.895, all-evidence 0.474, recall@k 0.684, MRR 0.689 | 0.87 / 0.45 / 0.66 / 0.66 |
| temporal_reasoning | 20 | 17 | 3 | pass 0.850, hit 0.818, MRR 0.773 | 0.83 / 0.79 / 0.75 |
| knowledge_updates | 19 | 10 | 9 | pass 0.526, hit 0.917, MRR 0.667 | 0.50 / 0.89 / 0.64 |
| abstention | 22 | 6 | 16 | false-positive rate 0.889, control hit 1.000 | FPR ≤ 0.91, hit ≥ 0.98 |
| write_decisions | 23 | 14 | 9 | decision accuracy 0.591 | ≥ 0.57 |
| scope_isolation | 21 | 19 | 2 | pass 0.905, FPR 0.000 | pass ≥ 0.88, FPR ≤ 0.02 |
| retention | 14 | 10 | 4 | pass 0.714 | ≥ 0.69 |
| persistence | 11 | 11 | 0 | pass 1.000 | ≥ 0.98 |

The 58 known gaps are listed with their root causes in the contributor docs (`architecture/rust-core/anima-memory/evaluation`). In short:

- Recall has no relevance floor and keeps stop words, and type, scope and agent name are indexed, so abstention mostly fails.
- Recall has no recency or supersession preference. The temporal recall weight defaults to 0.
- `Merge` does not apply its importance, and Store never supersedes.
- Dedupe is exact. The `memory_add` tool has no value gate: it refuses hidden or flagged text but never calls the evaluator.
- Age and decay retention can delete critical facts.
- Archived consolidation sources stay in recall and prompt context.
- `memory_search` ignores room and world scope.

The sqlite store is not covered.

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

## Browser playground validation

Playground typecheck:

```bash
bun run --filter @animaos/playground typecheck
```

Playground build:

```bash
bun run --filter @animaos/playground build
```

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

## Tool-call evaluation

Two tiers, one runnable eval per use case. Tier 1 is deterministic and gating; no model is involved. Tier 2 drives a real model and is opt-in and report-only. The contributor docs page `workflow/tool-eval` explains each eval, its metrics and its known gaps.

Tier 1 (catalog and discovery write reports to `.cache/tool-eval/<eval>.json`; the runner fails if a selection runs fewer tests than expected, which happens when a shared `CARGO_TARGET_DIR` holds a test binary built from another checkout):

```bash
bun run --filter rust-daemon tool-eval            # graders, then catalog + discovery + harness in one build
bun run --filter rust-daemon tool-eval-catalog    # descriptor and schema contract over every native tool
bun run --filter rust-daemon tool-eval-discovery  # 103 labelled queries (35 held out) through the real search_tools ranking
bun run --filter rust-daemon tool-eval-harness    # scripted-model harness regression cases (not model tests)
bun run --filter rust-daemon tool-eval-graders    # node --test over the live tier's graders, aggregation and runner
```

- Catalog known gaps live in `hosts/rust-daemon/src/tools/tool_eval/catalog_known_gaps.json` (currently none). A new violation fails, and so does a known gap that no longer reproduces.
- Discovery thresholds and known gaps live in `hosts/rust-daemon/src/tools/tool_eval/discovery_cases.json`. Thresholds were set from the measured run, at the measured value minus 0.02, rounded down. Measured values: overall hit@3 0.914, MRR@5 0.836; exact names 1.0; name words 1.0; description terms hit@3 1.0; paraphrases hit@3 0.773; negative empty rate 0.4. The 35 held-out queries were written before the ranking change and are reported apart from overall: hit@3 0.679 (0.25 before), negative empty rate 0.429 (0.0 before). Ranking is explained in the contributor docs page `workflow/tool-eval`.

Tier 2 needs a real provider and spends money. It never falls back to the deterministic model, and it exits 2 when `TOOL_EVAL_PROVIDER`, `TOOL_EVAL_MODEL` or the provider key is missing. It starts its own daemon on a free loopback port with ephemeral state and never attaches to a running daemon:

```bash
TOOL_EVAL_PROVIDER=openai TOOL_EVAL_MODEL=<model> OPENAI_API_KEY=... bun run --filter rust-daemon tool-eval-live
bun tools/tool-eval/run-tool-eval.mjs --validate-cases   # check case files only; no daemon, no model
bun tools/tool-eval/run-tool-eval.mjs --help             # every TOOL_EVAL_* variable
```

`TOOL_EVAL_TRIALS` (default 3), `TOOL_EVAL_CATEGORIES`, `TOOL_EVAL_CASES`, `TOOL_EVAL_MIN_PASS_RATE` and `TOOL_EVAL_MIN_PASS_HAT_K=k:v` tune a run. Minimums are unset by default, so the run only reports. The report is written to `.cache/tool-eval/live/<run-id>/tool-eval-report.json`.
