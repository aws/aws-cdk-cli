# CDK CLI synth benchmarks

This package measures how long `cdk synth` takes with a given CDK CLI, and compares it against a baseline CLI on the same machine. It runs benchmarks (`benchmarks/*.bench.ts`) against fixture apps (`resources/apps/`), writes a results file, and renders a markdown summary from it. It reuses the helpers of [`@aws-cdk-testing/cli-integ`](../cli-integ/README.md) and needs no AWS credentials.

## Running

Build the package and the packages it depends on first, from the repository root after `yarn install`:

```bash
npx nx run @aws-cdk-testing/cli-bench:build
```

Once those are built, `yarn build` in this directory rebuilds this package alone. Then:

```bash
# A published CLI against the latest release
bin/run-bench --cli-version <version> --baseline-cli-version latest

# A local build against the latest release
bin/run-bench --cli-source ../../aws-cdk/dist/js/aws-cdk-0.0.0.tgz --baseline-cli-version latest
```

`bin/run-bench --help` lists every flag with its default. Exactly one of `--cli-version` and `--cli-source` is required, and at most one of the baseline flags.

## Rows

Each measured iteration splits the wall time of the CLI command into seven rows that add up to it. The timestamps come from `lib/probe/probe.js`, which is preloaded into every Node process of the command. The app process is the one that runs aws-cdk-lib's `Stage.synth()` (`app.synth()`). Time in `require()` counts only in the two module load rows. The summary's CLI time is `cliModuleLoad` + `cliCommand`.

| row | time spent |
|---|---|
| `cliModuleLoad` | in `require()` in the CLI process, before it starts the app command and after that command ends |
| `cliCommand` | in the rest of the CLI process, before it starts the app command and after that command ends |
| `appModuleLoad` | in `require()` in the app process, after its entry file has loaded |
| `construction` | in the app process, from the end of Node startup until `Stage.synth()` starts |
| `synthesis` | in `Stage.synth()`, less the validation |
| `validation` | in aws-cdk-lib's template validation (its `validateTemplates` counter, 0 before aws-cdk-lib 2.262.0), plus everything from the end of the synth until the app command ends: the app's teardown, and for an `npx` command the exits of the processes in between |
| `processOverhead` | starting the CLI's Node process, everything from the CLI starting the app command until the app's Node process has started (shells, `npx`, a compile), and the CLI process's exit |

## Corpus

Each app in `resources/apps/` exercises named synth patterns. `benchmarks/<app>.bench.ts` holds its benchmarks, their configurations and which of them run only nightly.

- `simple-app`, `app` and `refactoring-large-template`: copies of the [cli-integ](../cli-integ/resources/cdk-apps) apps, so integ tests that change those apps don't move benchmark numbers. They match cli-integ at `8ae38568`, `a163dc33` and `1bdbaca1`, the last commits that changed each app. Refresh them on purpose. From `packages/@aws-cdk-testing/`, `diff -r cli-integ/resources/cdk-apps/<app> cli-bench/resources/apps/<app>` shows what changed, and prints only the `cdk.context.json` that `app` adds while the copies are current. That file holds `app`'s two lookups (availability zones and an SSM parameter for account `123456789012` in `us-east-1`). After a refresh, check it still covers them.
- `typescript-app`: the output of `cdk init app --language typescript --generate-only` with aws-cdk 2.1149.0, without its test (and so without `jest` in `tsconfig.json`). The runner installs its dependencies (except `aws-cdk-lib` and `aws-cdk`) next to aws-cdk-lib, for every app. They are pinned to exact versions so a toolchain or `constructs` release can't move nightly numbers; refresh them on purpose. `tsx` still takes `esbuild` from its own `~0.28.0` range. Its app command is `npx tsc && npx tsx bin/typescript-app.ts`. The compile and the `npx` and `tsx` startups come before the app process, so they count in `processOverhead`. tsx's loader setup and the transpile of `bin/typescript-app.ts` run in the app process while it loads its entry file, so they count in `construction`.
- `generated`: one plain-JS app. Context `stacks` sets the stack count, `pattern` the pattern:
  - `default`: each stack takes a cross-stack reference from the previous one.
  - `regions`: the stacks spread over 10 regions, each referencing the previous stack in its region.
  - `cfn-include`: `default`, plus `included.template.json` in every stack through `CfnInclude`.
  - `aspects`: `default`, plus an aspect that visits every construct, a tag and an aspect that sets a removal policy on every resource.
- Notices: `f.cdk(args, { notices: true })` passes `--notices`. The run's home has the CLI's notices cache pre-filled from `resources/notices/notices.json`, a snapshot of the [CLI notices feed](https://cli.cdk.dev-tools.aws.dev/notices.json) taken 2026-11-24, with an expiration the CLI never reaches. The CLI reads notices from the cache and never fetches them.

The `default` pattern runs at 10, 50 and 1000 stacks, three sizes over two orders of magnitude for the nightly growth slope. Sizes per stack of `generated`, from the synthesized templates and aws-cdk-lib's `count:Constructs` counter (aws-cdk-lib 2.278.0, one synth each):

| pattern | stacks | resources per stack | constructs per stack |
|---|---:|---:|---:|
| `default` | 10, 50, 1000 | 25 | 193 |
| `regions` | 50 | 25 | about 192 |
| `cfn-include` | 50 | 28 | 204 |
| `aspects` | 50 | 25 | 193 |

Most constructs without a resource are the states of each stack's Step Functions workflow (129 states).

## Adding a benchmark

A benchmark is a `benchCase` in `benchmarks/<app>.bench.ts`:

```ts
benchCase('synth simple-app', withBenchFixture('simple-app', async (f, bench) => {
  await bench.measure('synth', () => f.cdk(['synth']));
}));
```

`f.cdk()` takes `flags`, `context` and `notices` (`CdkOptions`), and `benchCase` takes `nightlyOnly` and `timeoutMs`. The name is the `benchmark` of its records and identifies its metrics in `emf.log`, so renaming a benchmark starts a new metric series.

A new app goes in `resources/apps/<app>/` with a `cdk.json`. Its `node_modules` has the run's aws-cdk-lib and the dependencies of `typescript-app`, nothing else. The CLI runs with `--no-lookups`, so the app's lookups must be in its `cdk.context.json`.

## Output

The output directory holds:

- `results.json`: every measured iteration, the input of all reports
- `summary.md`: the markdown summary (CLI time, wall time, the rows and peak memory per benchmark), also printed at the end of the run
- `emf.log`: CloudWatch embedded metric format lines (only with `--nightly`)
- `profiles/`: CPU profiles (only with `--profiled-iteration` or `--nightly`)
- `raw/`: the run configuration and per-iteration files, for debugging

`run-bench` exits non-zero when a benchmark fails to run or no result was recorded. A measured command that fails is recorded with its exit code and does not fail the run.

## In CI

- Pull requests: the `pr/synth-benchmark` label runs the `synth-benchmark` workflow, which builds the PR head and, as the baseline, its merge-base. It runs again on every push while the label is on. A bot comment on the PR shows the summary, or a note when the run failed. The comment workflow renders the summary from `results.json` with the default branch's code (`lib/cli/render-summary.ts`), so it never posts the run's own `summary.md`.
- By hand: the `synth-benchmark-manual` workflow measures the CLI built from `ref`, against the CLI built from `baseline_ref`, the released `baseline_version`, or neither. `benchmark` runs one benchmark by its exact name, `profiled_iteration` adds the CPU profiles, and `nightly` runs the nightly suite (a nightly-only `benchmark` needs it too). The results are the run's artifact and job summary.
