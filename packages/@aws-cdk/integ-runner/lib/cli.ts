// Exercise all integ stacks and if they deploy, update the expected synth files
import { promises as fs, readFileSync } from 'fs';
import * as path from 'path';
import chalk from 'chalk';
import * as workerpool from 'workerpool';
import * as logger from './logger';
import type { IntegTest, IntegTestInfo } from './runner/integration-tests';
import { IntegrationTests } from './runner/integration-tests';
import { processUnstableFeatures, availableFeaturesDescription } from './unstable-features';
import type { IntegRunnerMetrics, IntegTestWorkerConfig, DestructiveChange } from './workers';
import { runSnapshotTests, runIntegrationTests, printEnvironmentsSummary } from './workers';
import { watchIntegrationTest } from './workers/integ-watch-worker';

// https://github.com/yargs/yargs/issues/1929
// https://github.com/evanw/esbuild/issues/1492
// eslint-disable-next-line @typescript-eslint/no-require-imports
const yargs = require('yargs');

export async function parseCliArgs(args: string[] = []) {
  const argv = yargs
    .usage('Usage: integ-runner [TEST...]')
    .option('config', {
      config: true,
      configParser: configFromFile,
      default: 'integ.config.json',
      desc: 'Load options from a JSON config file. Options provided as CLI arguments take precedent.',
    })
    .option('watch', { type: 'boolean', default: false, desc: 'Perform integ tests in watch mode' })
    .option('list', { type: 'boolean', default: false, desc: 'List tests instead of running them' })
    .option('clean', { type: 'boolean', default: true, desc: 'Clean up and delete stack after test is completed (use --no-clean to negate)' })
    .option('verbose', { type: 'boolean', default: false, alias: 'v', count: true, desc: 'Verbose logs and metrics on integration tests durations (specify multiple times to increase verbosity)' })
    .option('quiet', { type: 'boolean', default: false, alias: 'q', count: true, desc: 'Less output. -q counts unchanged snapshots in the summary instead of listing them, -qq only prints errors and the summary' })
    .option('dry-run', { type: 'boolean', default: false, desc: 'do not actually deploy the stack. just update the snapshot (not recommended!)' })
    .option('update-on-failed', { type: 'boolean', default: false, desc: 'rerun integration tests and update snapshots for failed tests.' })
    .option('force', { type: 'boolean', default: false, desc: 'Rerun all integration tests even if tests are passing' })
    .option('parallel-regions', { type: 'array', desc: 'Tests are run in parallel across these regions. To prevent tests from running in parallel, provide only a single region', default: [], coerce: splitByComma })
    .options('directory', { type: 'string', default: 'test', desc: 'starting directory to discover integration tests. Tests will be discovered recursively from this directory' })
    .options('profiles', { type: 'array', desc: 'list of AWS profiles to use. Tests will be run in parallel across each profile+regions', default: [], coerce: splitByComma })
    .options('max-workers', { type: 'number', desc: 'The max number of workerpool workers to use when running integration tests in parallel', default: 16 })
    .options('exclude', { type: 'boolean', desc: 'Run all tests in the directory, except the specified TESTs', default: false })
    .option('strict', { type: 'boolean', default: false, desc: 'Fail if any specified tests are not found' })
    .options('from-file', { type: 'string', desc: 'Read TEST names from a file (one TEST per line)' })
    .options('failed-to-file', { type: 'string', desc: 'Write failed test names to a file, for easy re-running of failed tests' })
    .option('inspect-failures', { type: 'boolean', desc: 'Keep the integ test cloud assembly if a failure occurs for inspection', default: false })
    .option('disable-update-workflow', { type: 'boolean', default: undefined, desc: 'DEPRECATED, use --[no]-update-workflow instead' })
    .option('update-workflow', { type: 'boolean', default: undefined, desc: 'Deploys the committed snapshot before the updated application. Only works if snapshots are region-agnostic.' })
    .option('language', {
      alias: 'l',
      default: ['javascript', 'typescript', 'python', 'go'],
      choices: ['javascript', 'typescript', 'python', 'go'],
      type: 'array',
      nargs: 1,
      desc: 'Use these presets to run integration tests for the selected languages',
    })
    .option('app', { type: 'string', default: undefined, desc: 'The custom CLI command that will be used to run the test files. You can include {filePath} to specify where in the command the test file path should be inserted. Example: --app="python3.8 {filePath}".' })
    .option('test-regex', { type: 'array', desc: 'Detect integration test files matching this JavaScript regex pattern. If used multiple times, all files matching any one of the patterns are detected.', default: [] })
    .option('proxy', { type: 'string', desc: 'Use the indicated proxy. Will read from HTTPS_PROXY environment variable if not specified', requiresArg: true })
    .option('ca-bundle-path', { type: 'string', desc: 'Path to CA certificate to use when validating HTTPS requests. Will read from AWS_CA_BUNDLE environment variable if not specified', requiresArg: true })
    .option('unstable', { type: 'array', desc: `Opt-in to using unstable features. By using these flags you acknowledge that scope and API of unstable features may change without notice. Specify multiple times for each unstable feature you want to opt-in to. ${availableFeaturesDescription()}`, nargs: 1, default: [] })
    .option('role-arn', { type: 'string', desc: 'ARN of the IAM role for CloudFormation to assume during deploy/destroy', requiresArg: true })
    .option('allow-delete-failures', { type: 'boolean', default: false, desc: 'Do not fail the test when resources fail to delete during a stack update' })
    .option('update-from-tags', { type: 'string', desc: 'Deploy snapshots from the given git tags in sequence before deploying the current code. Implies --force. Only works if snapshots are region-agnostic.', requiresArg: true })
    .strict()
    .parse(args);

  const tests: string[] = argv._;
  const parallelRegions = arrayFromYargs(argv['parallel-regions']);
  const testRegions: string[] = parallelRegions ?? ['us-east-1', 'us-east-2', 'us-west-2'];
  const profiles = arrayFromYargs(argv.profiles);
  const fromFile: string | undefined = argv['from-file'];
  const failedToFile: string | undefined = argv['failed-to-file'];
  const maxWorkers: number = argv['max-workers'];
  if (argv.verbose > 0 && argv.quiet > 0) {
    throw new Error('--verbose and --quiet cannot be used together');
  }
  // Positive for each --verbose, negative for each --quiet
  const verbosity: number = argv.verbose - argv.quiet;
  const verbose: boolean = verbosity >= 1;

  if (tests.length > 0 && fromFile) {
    throw new Error('A list of tests cannot be provided if "--from-file" is provided');
  }

  if (argv.strict && argv.exclude) {
    throw new Error('Cannot use --strict with --exclude');
  }

  const requestedTests = fromFile
    ? (await fs.readFile(fromFile, { encoding: 'utf8' }))
      .replace(/^\uFEFF/, '') // Windows editors can add a byte order mark
      .split(/\r?\n/)
      .filter(x => x)
      .filter(x => !x.startsWith('#'))
    : (tests.length > 0 ? tests : undefined); // 'undefined' means no request

  if (argv['disable-update-workflow'] !== undefined && argv['update-workflow'] !== undefined) {
    throw new Error('--disable-update-workflow and --[no-]update-workflow cannot be used together');
  }

  // No update workflow by default
  let updateWorkflow = argv['update-workflow'] !== undefined ? !!argv['update-workflow'] : false;

  const updateFromTags: string[] | undefined = argv['update-from-tags']
    ? argv['update-from-tags'].split(',').map((t: string) => t.trim())
    : undefined;

  if (updateFromTags && argv['update-workflow'] === false) {
    throw new Error('--update-from-tags and --no-update-workflow cannot be used together');
  }

  return {
    tests: requestedTests,
    app: argv.app as (string | undefined),
    testRegex: arrayFromYargs(argv['test-regex']),
    testRegions,
    originalRegions: parallelRegions,
    profiles,
    runUpdateOnFailed: (argv['update-on-failed'] ?? false) as boolean,
    fromFile,
    failedToFile,
    exclude: argv.exclude as boolean,
    maxWorkers,
    list: argv.list as boolean,
    directory: argv.directory as string,
    inspectFailures: argv['inspect-failures'] as boolean,
    verbosity,
    verbose,
    clean: argv.clean as boolean,
    force: argv.force as boolean,
    dryRun: argv['dry-run'] as boolean,
    updateWorkflow,
    language: arrayFromYargs(argv.language),
    watch: argv.watch as boolean,
    strict: argv.strict as boolean,
    unstable: arrayFromYargs(argv.unstable) ?? [],
    proxy: argv.proxy as (string | undefined),
    caBundlePath: argv['ca-bundle-path'] as (string | undefined),
    roleArn: argv['role-arn'] as (string | undefined),
    allowDeleteFailures: argv['allow-delete-failures'] as boolean,
    updateFromTags,
  };
}

export async function main(args: string[]) {
  try {
    const options = await parseCliArgs(args);
    logger.setVerbosity(options.verbosity);

    // Process unstable features and emit appropriate warnings
    options.unstable = processUnstableFeatures(options.unstable);

    await run(options);
  } catch (err: any) {
    logger.error(err);
    throw err;
  }
}

async function run(options: Awaited<ReturnType<typeof parseCliArgs>>) {
  const numTests = options.testRegions.length * (options.profiles ?? [1]).length;
  if (options.maxWorkers < numTests) {
    logger.warning('You are attempting to run %s tests in parallel, but only have %s workers. Not all of your profiles+regions will be utilized', numTests, options.maxWorkers);
  }
  // --update-from-tags implies --force (always deploy all matched tests)
  if (options.updateFromTags) {
    options.force = true;
  }

  const testsFromArgs = await new IntegrationTests(path.resolve(options.directory)).fromCliOptions(options);

  // List only prints the discovered tests
  if (options.list) {
    process.stdout.write(testsFromArgs.map(t => t.discoveryRelativeFileName).join('\n') + '\n');
    return;
  }

  const pool = workerpool.pool(path.join(__dirname, '..', 'lib', 'workers', 'extract', 'index.js'), {
    maxWorkers: options.watch ? 1 : options.maxWorkers,
  });

  const testsToRun: IntegTestWorkerConfig[] = [];
  let destructiveChanges: boolean = false;
  let failedSnapshots: IntegTestWorkerConfig[] = [];
  let testsSucceeded = false;
  validateWatchArgs({
    ...options,
    testRegions: options.originalRegions,
    tests: testsFromArgs,
  });

  try {
    if (!options.watch) {
      // always run snapshot tests, but if '--force' is passed then
      // run integration tests on all failed tests, not just those that
      // failed snapshot tests
      failedSnapshots = await runSnapshotTests(pool, testsFromArgs, {
        retain: options.inspectFailures,
        verbose: options.verbose,
        verbosity: options.verbosity,
      });
      for (const failure of failedSnapshots) {
        logger.always.warning(`Failed: ${failure.fileName}`);
        if (failure.destructiveChanges && failure.destructiveChanges.length > 0) {
          printDestructiveChanges(failure.destructiveChanges);
          destructiveChanges = true;
        }
      }

      if (options.failedToFile) {
        // At this point, "failed" means "failed its snapshot test"
        await fs.writeFile(options.failedToFile, failedSnapshots.map(t => `${t.fileName}\n`).join(''));
      }

      if (!options.force) {
        testsToRun.push(...failedSnapshots);
      } else {
        // if any of the test failed snapshot tests, keep those results
        // and merge with the rest of the tests from args
        testsToRun.push(...mergeTests(testsFromArgs.map(t => t.info), failedSnapshots));
      }
    } else {
      testsToRun.push(...testsFromArgs.map(t => t.info));
    }

    // run integration tests if `--update-on-failed` OR `--force` is used
    if (options.runUpdateOnFailed || options.force) {
      const { success, metrics, testEnvironments, failedTests } = await runIntegrationTests({
        pool,
        tests: testsToRun,
        regions: options.testRegions,
        profiles: options.profiles,
        clean: options.clean,
        dryRun: options.dryRun,
        verbosity: options.verbosity,
        updateWorkflow: options.updateWorkflow,
        updateFromTags: options.updateFromTags,
        watch: options.watch,
        proxy: options.proxy,
        caBundlePath: options.caBundlePath,
        roleArn: options.roleArn,
        allowDeleteFailures: options.allowDeleteFailures,
      });
      testsSucceeded = success;

      if (options.failedToFile) {
        // At this point, "failed" means "everything that failed its snapshot test that didn't succeed"
        await fs.writeFile(options.failedToFile, failedTests.map(t => `${t.fileName}\n`).join(''));
      }

      // Report environments that were removed during the run (e.g. not
      // bootstrapped), with the command needed to make them usable again
      printEnvironmentsSummary(testEnvironments);

      if (options.clean === false) {
        logger.warning('Not cleaning up stacks since "--no-clean" was used');
      }

      if (Boolean(options.verbose)) {
        printMetrics(metrics);
      }

      if (!success) {
        throw new Error('Some integration tests failed!');
      }
    } else if (options.watch) {
      await watchIntegrationTest(pool, {
        watch: true,
        verbosity: options.verbosity,
        ...testsToRun[0],
        profile: options.profiles ? options.profiles[0] : undefined,
        region: options.testRegions[0],
        proxy: options.proxy,
        caBundlePath: options.caBundlePath,
        roleArn: options.roleArn,
      });
    }
  } finally {
    void pool.terminate();
  }

  if (destructiveChanges) {
    throw new Error('Some changes were destructive!');
  }
  if (failedSnapshots.length > 0) {
    let message = '';
    if (!options.runUpdateOnFailed) {
      message = 'To re-run failed tests run: integ-runner --update-on-failed';
    }
    if (!testsSucceeded) {
      throw new Error(`Some tests failed!\n${message}`);
    }
  }
}

function validateWatchArgs(args: {
  tests: IntegTest[];
  testRegions?: string[];
  profiles?: string[];
  maxWorkers: number;
  force: boolean;
  dryRun: boolean;
  updateWorkflow: boolean;
  runUpdateOnFailed: boolean;
  watch: boolean;
}) {
  if (args.watch) {
    if (
      (args.testRegions && args.testRegions.length > 1)
        || (args.profiles && args.profiles.length > 1)
        || args.tests.length > 1) {
      throw new Error('Running with watch only supports a single test. Only provide a single option'+
        'to `--profiles` `--parallel-regions` `--max-workers');
    }

    if (args.runUpdateOnFailed || args.updateWorkflow || args.force || args.dryRun) {
      logger.warning('args `--update-on-failed`, `--update-workflow`, `--force`, `--dry-run` have no effect when running with `--watch`');
    }
  }
}

// Destructive changes fail the run, so they are printed at every verbosity
function printDestructiveChanges(changes: DestructiveChange[]): void {
  if (changes.length > 0) {
    logger.always.warning('!!! This test contains %s !!!', chalk.bold('destructive changes'));
    changes.forEach(change => {
      logger.always.warning('    Stack: %s - Resource: %s - Impact: %s', change.stackName, change.logicalId, change.impact);
    });
    logger.always.warning('!!! If these destructive changes are necessary, please indicate this on the PR !!!');
  }
}

function printMetrics(metrics: IntegRunnerMetrics[]): void {
  logger.highlight('   --- Integration test metrics ---');
  const sortedMetrics = metrics.sort((a, b) => a.duration - b.duration);
  sortedMetrics.forEach(metric => {
    logger.print('Profile %s + Region %s total time: %s', metric.profile, metric.region, metric.duration);
    const sortedTests = Object.entries(metric.tests).sort((a, b) => a[1] - b[1]);
    sortedTests.forEach(test => logger.print('  %s: %s', test[0], test[1]));
  });
}

/**
 * Translate a Yargs input array to something that makes more sense in a programming language
 * model (telling the difference between absence and an empty array)
 *
 * - An empty array is the default case, meaning the user didn't pass any arguments. We return
 *   undefined.
 * - If the user passed a single empty string, they did something like `--array=`, which we'll
 *   take to mean they passed an empty array.
 */
function arrayFromYargs(xs: string[]): string[] | undefined {
  if (xs.length === 0) {
    return undefined;
  }
  return xs.filter(x => x !== '');
}

/**
 * Merge the tests we received from command line arguments with
 * tests that failed snapshot tests. The failed snapshot tests have additional
 * information that we want to keep so this should override any test from args
 */
function mergeTests(testFromArgs: IntegTestInfo[], failedSnapshotTests: IntegTestWorkerConfig[]): IntegTestWorkerConfig[] {
  const failedTestNames = new Set(failedSnapshotTests.map(test => test.fileName));
  const final: IntegTestWorkerConfig[] = failedSnapshotTests;
  final.push(...testFromArgs.filter(test => !failedTestNames.has(test.fileName)));
  return final;
}

export function cli(args: string[] = process.argv.slice(2)) {
  main(args).then().catch(() => {
    process.exitCode = 1;
  });
}

/**
 * Read CLI options from a config file if provided.
 *
 * @returns parsed CLI config options
 */
function configFromFile(fileName?: string): Record<string, any> {
  if (!fileName) {
    return {};
  }

  try {
    return JSON.parse(readFileSync(fileName, { encoding: 'utf-8' }));
  } catch {
    return {};
  }
}

/**
 * Coerce function for yargs array options to support comma-separated values.
 * Yargs doesn't natively split `--option=a,b,c` into ['a', 'b', 'c'].
 */
function splitByComma(xs: string[]): string[] {
  return xs.flatMap(x => x.split(',')).map(x => x.trim());
}
