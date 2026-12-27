# Independent tool evaluation

From the repository root, verify the generator and graders offline with

```sh
node --test tools/tool-eval/independent/index.test.mjs
```

For a count-only smoke check, run

```sh
node --input-type=module -e "import { loadIndependentCases } from './tools/tool-eval/independent/index.mjs'; console.log((await loadIndependentCases('smoke-1')).length)"
```

Inside the runner's explicit opt-in branch, load this array on its own.

```js
const { loadIndependentCases } = await import('./independent/index.mjs');
const cases = await loadIndependentCases(seed);
```

Supply a nonblank string. Case and whitespace matter. There is no default seed.
Choose a fresh seed after freezing both versions and reuse that exact string
with the same generator for the pair. IDs stay stable across seeds, so record
the seed separately. Keep case objects and detailed grader output private until
both scores are frozen.

The generator constructs and validates eight synthetic cases in memory. The
tests use local traces and the existing graders. Neither command runs a model
or loads the default benchmark.
