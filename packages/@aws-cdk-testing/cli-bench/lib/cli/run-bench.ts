import * as os from 'os';
import * as path from 'path';
import eventually from '@aws-cdk-testing/cli-integ/lib/eventually';
import { npmMostRecentMatching } from '@aws-cdk-testing/cli-integ/lib/npm';
import { rimraf } from '@aws-cdk-testing/cli-integ/lib/shell';
import * as fs from 'fs-extra';
import * as jest from 'jest';
import * as yargs from 'yargs';
import type { InstalledAwsCdkLib } from '../aws-cdk-lib';
import { assertCompatible, awsCdkLibSchemas, chooseAwsCdkLib, INFRA_RETRY, installAwsCdkLib, maxSupportedSchema } from '../aws-cdk-lib';
import { prepareHome, withFixture } from '../bench-case';
import type { CliRequest, InstalledCli } from '../clis';
import { prepareCli } from '../clis';
import type { PreparedCli, RunConfig } from '../config';
import { benchmarkFilePattern, benchVersion, escapeRegex, nodeVersion, outputPaths, profileDir, readRecords, RESOURCES_DIR, RUN_CONFIG_ENV, writeRunConfig } from '../config';
import { npmVersion } from '../environment';
import { renderEmf } from '../report/emf';
import { renderSummary } from '../report/markdown';
import type { BenchRecord, CliRole, ResultsFile } from '../results';
import { CLI_ROLES, SCHEMA_VERSION, writeResults } from '../results';

async function main() {
  const args = await yargs
    .usage('$0 (--cli-version <version> | --cli-source <path>) [options]')
    .option('cli-version', { type: 'string', requiresArg: true, describe: 'CLI under test: an npm version or dist-tag (latest)' })
    .option('cli-source', { type: 'string', requiresArg: true, describe: 'CLI under test: a .tgz, or the root of an aws-cdk-cli checkout' })
    .option('baseline-cli-version', { type: 'string', requiresArg: true, describe: 'Baseline CLI, as --cli-version' })
    .option('baseline-cli-source', { type: 'string', requiresArg: true, describe: 'Baseline CLI, as --cli-source' })
    .option('aws-cdk-lib-version', { type: 'string', requiresArg: true, default: 'latest', describe: 'aws-cdk-lib for both CLIs' })
    .option('benchmark', { type: 'string', array: true, describe: 'Benchmark names (exact)' })
    .option('benchmark-file', { type: 'string', array: true, describe: '*.bench.ts file names or paths' })
    .option('iterations', { type: 'number', default: 20, describe: 'Measured iterations per CLI (even with a baseline, so each CLI runs first in half of them)' })
    .option('warmup-iterations', { type: 'number', default: 1, describe: 'Discarded iterations per CLI, before the measured ones' })
    .option('profiled-iteration', { type: 'boolean', default: false, describe: 'One extra untimed iteration per benchmark and CLI with --cpu-prof' })
    .option('nightly', { type: 'boolean', default: false, describe: 'Nightly suite: adds nightly-only benchmarks, implies --profiled-iteration, writes emf.log' })
    .option('output-dir', { type: 'string', requiresArg: true, default: './bench-results', describe: 'Everything the run writes' })
    .conflicts('cli-version', 'cli-source')
    .conflicts('baseline-cli-version', 'baseline-cli-source')
    .check(argv => argv['cli-version'] !== undefined || argv['cli-source'] !== undefined || 'Pass one of --cli-version or --cli-source')
    .check(argv => wholeNumberAtLeast(argv.iterations, 1) || '--iterations must be a whole number of at least 1')
    .check(argv => argv.iterations % 2 === 0 || (argv['baseline-cli-version'] === undefined && argv['baseline-cli-source'] === undefined)
      || '--iterations must be even with a baseline, so each CLI runs first in half of the iterations')
    .check(argv => wholeNumberAtLeast(argv['warmup-iterations'], 0) || '--warmup-iterations must be a whole number of at least 0')
    .strict()
    .parse();

  const outputDir = path.resolve(args['output-dir']);
  const paths = outputPaths(outputDir);
  // Only what a run writes, never the whole directory
  for (const p of [paths.results, paths.summary, paths.emf, paths.profiles, paths.raw]) {
    rimraf(p);
  }
  await prepareHome(paths.home);

  const startedAt = new Date().toISOString();
  const profiledIteration = args['profiled-iteration'] || args.nightly;
  const requests: Record<CliRole, CliRequest | undefined> = {
    baseline: request(args['baseline-cli-version'], args['baseline-cli-source']),
    candidate: request(args['cli-version'], args['cli-source']),
  };

  const clis = new Array<InstalledCli>();
  let awsCdkLibDir: string | undefined;
  try {
    for (const role of CLI_ROLES) {
      const req = requests[role];
      if (req) {
        const installed = await prepareCli(role, req);
        clis.push(installed);
        process.stdout.write(`${role} CLI: ${installed.cli.version} (${installed.cli.cdkBin})\n`);
      }
    }
    const runConfig = (lib: InstalledAwsCdkLib): RunConfig => ({
      clis: clis.map(c => c.cli),
      awsCdkLibVersion: lib.version,
      awsCdkLibDir: lib.dir,
      iterations: args.iterations,
      warmupIterations: args['warmup-iterations'],
      profiledIteration,
      nightly: args.nightly,
      outputDir,
    });
    const lib = await installCompatibleAwsCdkLib(args['aws-cdk-lib-version'], runConfig);
    awsCdkLibDir = lib.dir;
    process.stdout.write(`aws-cdk-lib: ${lib.version}${lib.note ? ` (${lib.note})` : ''}\n`);

    const config = runConfig(lib);
    const npm = await npmVersion();
    process.env[RUN_CONFIG_ENV] = writeRunConfig(config);

    // Fails the process (jest sets the exit code) when a benchmark throws; retries stay off
    // --config rather than a project path: testTimeout in the config is a global option
    // --passWithNoTests: without it jest exits the process when no file matches, skipping finally; main() fails a run with no records
    await jest.run([
      '--config', path.join(RESOURCES_DIR, 'jest.config.js'),
      '--passWithNoTests',
      ...args.benchmark ? ['--testNamePattern', `^(${args.benchmark.map(escapeRegex).join('|')})$`] : [],
      ...(args['benchmark-file'] ?? []).map(benchmarkFilePattern),
    ]);

    const records = readRecords(outputDir);
    const results: ResultsFile = {
      schemaVersion: SCHEMA_VERSION,
      run: {
        startedAt,
        finishedAt: new Date().toISOString(),
        benchVersion: benchVersion(),
        nodeVersion: nodeVersion(),
        npmVersion: npm,
        platform: {
          os: process.platform,
          kernel: os.release(),
          arch: process.arch,
          cpus: os.cpus().length,
          cpuModel: os.cpus()[0]?.model ?? 'unknown',
          totalMemoryMb: Math.round(os.totalmem() / 2 ** 20),
          ...(process.env.CODEBUILD_BUILD_IMAGE ? { codebuildImage: process.env.CODEBUILD_BUILD_IMAGE } : {}),
        },
        awsCdkLibVersion: lib.version,
        ...(lib.note ? { awsCdkLibNote: lib.note } : {}),
        clis: config.clis.map(({ cdkBin: _, ...info }) => info),
        iterations: config.iterations,
        warmupIterations: config.warmupIterations,
        profiledIteration,
        nightly: config.nightly,
      },
      records,
      profiles: profiledIteration ? findProfiles(outputDir, records, config.clis.map(c => c.role)) : [],
    };

    writeResults(paths.results, results);
    const summary = renderSummary(results);
    await fs.writeFile(paths.summary, summary);
    if (config.nightly) {
      await fs.writeFile(paths.emf, renderEmf(results).map(line => line + '\n').join(''));
    }
    process.stdout.write(`\n${summary}\nResults in ${outputDir}\n`);

    if (records.length === 0) {
      throw new Error('No benchmark produced a record');
    }
  } finally {
    for (const cli of clis) {
      await cli.dispose();
    }
    if (awsCdkLibDir) {
      rimraf(awsCdkLibDir);
    }
  }
}

/**
 * Install the newest aws-cdk-lib, up to the requested version, that every CLI accepts
 *
 * A CLI refuses an assembly with a newer schema than the one it bundles, and its error says which one that is.
 */
async function installCompatibleAwsCdkLib(
  requested: string,
  runConfig: (lib: InstalledAwsCdkLib) => RunConfig,
): Promise<InstalledAwsCdkLib & { readonly note?: string }> {
  const resolved = await eventually(() => npmMostRecentMatching('aws-cdk-lib', requested), INFRA_RETRY);
  let lib = await installAwsCdkLib(resolved);
  try {
    const support = (await synthWithEachCli(runConfig(lib))).map(({ cli, output }) => ({ cli, maxSchema: maxSupportedSchema(output) }));
    if (support.every(s => s.maxSchema === undefined)) {
      return lib;
    }

    const choice = chooseAwsCdkLib(resolved, support, await awsCdkLibSchemas());
    rimraf(lib.dir);
    lib = await installAwsCdkLib(choice.version);
    for (const { cli, output } of await synthWithEachCli(runConfig(lib))) {
      assertCompatible(cli, lib.version, output);
    }
    return { ...lib, note: choice.note };
  } catch (e) {
    rimraf(lib.dir);
    throw e;
  }
}

/** Synth simple-app untimed with each CLI: the output of a CLI that refuses the assembly says so */
async function synthWithEachCli(config: RunConfig): Promise<Array<{ cli: PreparedCli; output: string }>> {
  return withFixture('simple-app', 'aws-cdk-lib compatibility', config, async f => {
    const results = [];
    for (const cli of config.clis) {
      f.activeCli = cli;
      results.push({ cli, output: (await f.cdk(['synth'])).output });
    }
    return results;
  });
}

function wholeNumberAtLeast(n: number, min: number): boolean {
  return Number.isInteger(n) && n >= min;
}

function request(version: string | undefined, source: string | undefined): CliRequest | undefined {
  return version !== undefined ? { version } : source !== undefined ? { source } : undefined;
}

/** profiles/<benchmark slug>/<role>/*.cpuprofile, for the benchmarks that have records */
function findProfiles(outputDir: string, records: BenchRecord[], roles: CliRole[]): ResultsFile['profiles'] {
  const profiles: ResultsFile['profiles'] = [];
  for (const benchmark of new Set(records.map(r => r.benchmark))) {
    for (const role of roles) {
      const dir = profileDir(outputDir, benchmark, role);
      if (fs.existsSync(dir)) {
        const files = fs.readdirSync(dir).filter(f => f.endsWith('.cpuprofile')).sort();
        profiles.push({ benchmark, role, files: files.map(f => path.relative(outputDir, path.join(dir, f))) });
      }
    }
  }
  return profiles;
}

main().catch(e => {
  process.stderr.write(`${e?.stack ?? e}\n`);
  process.exitCode = 1;
});
