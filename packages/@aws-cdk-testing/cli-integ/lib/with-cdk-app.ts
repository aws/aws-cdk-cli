/* eslint-disable no-console */
import assert from 'assert';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { CloudFormationClient, Stack, StackResourceSummary } from '@aws-sdk/client-cloudformation';
import { DescribeStacksCommand, ListStackResourcesCommand } from '@aws-sdk/client-cloudformation';
import type { ECRPUBLICClient } from '@aws-sdk/client-ecr-public';
import { GetAuthorizationTokenCommand } from '@aws-sdk/client-ecr-public';
import * as semver from 'semver';
import type { AwsClients, CleanupResource } from './aws';
import { outputFromStack, sleep } from './aws';
import { type TestContext } from './integ-test';
import { readInstalledPackageJson } from './package-sources/preinstalled';
import type { ITestCliSource, ITestLibrarySource } from './package-sources/source';
import { testSource } from './package-sources/subprocess';
import { isWindows } from './platform';
import { RESOURCES_DIR } from './resources';
import type { ShellOptions } from './shell';
import { shell, ShellHelper, rimraf } from './shell';
import type { AwsContext, AwsContextOptions } from './with-aws';
import { atmosphereEnabled, withAws } from './with-aws';
import { withTimeout } from './with-timeout';
import { XpMutexPool } from './xpmutex';
import { findYarnPackages } from './yarn';

export const DEFAULT_TEST_TIMEOUT_S = 20 * 60;
export const EXTENDED_TEST_TIMEOUT_S = 30 * 60;

/**
 * Spread into the `modEnv` of a cdk command that must send telemetry to an endpoint, or that tests
 * the default telemetry setting.
 *
 * `cdkShellEnv()` turns network telemetry off for every cdk command. This unsets that variable again:
 * a normal spawn does not pass a variable whose value is `undefined`. A `tty` or `interact` spawn
 * passes the string 'undefined' instead, which the CLI also reads as not disabled.
 */
export const CLI_TELEMETRY_NOT_DISABLED = {
  CDK_DISABLE_CLI_TELEMETRY: undefined,
} as const;

export interface CdkAppContextOptions {
  /**
   * Configure the AWS context of the app.
   */
  readonly aws?: AwsContextOptions;

  /**
   * Turn individual fixture setup steps on or off for this test.
   */
  readonly setup?: FixtureSetupOptions;
}

/**
 * Per-test switches for the shared CDK app fixture setup.
 *
 * All steps except the ECR login run by default. A test that neither
 * synthesizes nor deploys an app (for example a bootstrap test that only
 * inspects the bootstrap stack) can skip the steps it does not use.
 */
export interface FixtureSetupOptions {
  /**
   * Clone the CDK app into the test directory.
   *
   * @default true
   */
  readonly cloneApp?: boolean;

  /**
   * Install `aws-cdk-lib` and `constructs` into the test directory.
   *
   * @default true
   */
  readonly installPackages?: boolean;

  /**
   * Log in to the public ECR gallery.
   *
   * Set this to true for tests that build or pull images from public.ecr.aws,
   * to avoid anonymous pull rate limits.
   *
   * @default false
   */
  readonly ecrLogin?: boolean;
}

/**
 * Higher order function to execute a block with a CDK app fixture
 *
 * Requires an AWS client to be passed in.
 *
 * For backwards compatibility with existing tests (so we don't have to change
 * too much) the inner block is expected to take a `TestFixture` object.
 */
export function withSpecificCdkApp(
  appName: string,
  block: (context: TestFixture) => Promise<void>,
  setup: FixtureSetupOptions = {},
): (context: TestContext & AwsContext & DisableBootstrapContext) => Promise<void> {
  const cloneApp = setup.cloneApp ?? true;
  const installPackages = setup.installPackages ?? true;
  const ecrLogin = setup.ecrLogin ?? false;

  return async (context: TestContext & AwsContext & DisableBootstrapContext) => {
    const randy = context.randomString;
    const stackNamePrefix = `cdktest-${randy}`;
    const integTestDir = path.join(os.tmpdir(), `cdk-integ-${randy}`);

    context.output.write(` Stack prefix:   ${stackNamePrefix}\n`);
    context.output.write(` Test directory: ${integTestDir}\n`);
    context.output.write(` Region:         ${context.aws.region}\n`);

    if (cloneApp) {
      await cloneDirectory(path.join(RESOURCES_DIR, 'cdk-apps', appName), integTestDir, context.output);
    } else {
      // The fixture still needs the directory to exist to run commands in.
      await fs.promises.mkdir(integTestDir, { recursive: true });
    }
    const fixture = new TestFixture(
      integTestDir,
      stackNamePrefix,
      context.output,
      context.aws,
      context.randomString,
      context.testTags,
    );
    if (cloneApp) {
      if (context.disableBootstrap) {
        // Tests that disable the default bootstrap manage their own bootstrap
        // stack (name, qualifier, template) and pass the matching context and
        // arguments explicitly. Don't preconfigure a qualifier for them; e.g.
        // the legacy bootstrap refuses to run with any qualifier set.
        await fixture.removeAppContext('@aws-cdk/core:bootstrapQualifier');
      } else {
        await fixture.writeAppContext();
      }
    }
    if (ecrLogin) {
      await fixture.ecrPublicLogin();

      // `fixture.shell()` sets `DOCKER_CONFIG` for every command it starts, but tests that
      // use toolkit-lib in-process start `docker` from this process, which needs it too.
      // Not restored: a timed-out attempt can still be running when its retry starts, and
      // jest gives every test file its own copy of `process.env` anyway.
      process.env.DOCKER_CONFIG = fixture.dockerConfigDir;
    }

    let success = true;
    try {
      if (installPackages) {
        const installationVersion = fixture.library.requestedVersion();

        await installNpmPackages(fixture, {
          'aws-cdk-lib': installationVersion,
          'constructs': '^10',
        });
      }

      if (!context.disableBootstrap) {
        await ensureBootstrapped(fixture);
      }

      await block(fixture);
    } catch (e) {
      success = false;
      throw e;
    } finally {
      if (process.env.INTEG_NO_CLEAN) {
        context.log(`Left test directory in '${integTestDir}' ($INTEG_NO_CLEAN)\n`);
      } else {
        await fixture.dispose(success);
      }
    }
  };
}

/**
 * Like `withSpecificCdkApp`, but uses the default integration testing app with a million stacks in it
 */
export function withCdkApp(
  block: (context: TestFixture) => Promise<void>,
  setup: FixtureSetupOptions = {},
): (context: TestContext & AwsContext & DisableBootstrapContext) => Promise<void> {
  // 'app' is the name of the default integration app in the `cdk-apps` directory
  return withSpecificCdkApp('app', block, setup);
}

export function withCdkMigrateApp(
  language: string,
  block: (context: TestFixture) => Promise<void>,
): (context: TestContext & AwsContext & DisableBootstrapContext) => Promise<void> {
  return async (context: TestContext & AwsContext & DisableBootstrapContext) => {
    const stackName = `cdk-migrate-${language}-integ-${context.randomString}`;
    const integTestDir = path.join(os.tmpdir(), `cdk-migrate-${language}-integ-${context.randomString}`);

    context.output.write(` Stack name:   ${stackName}\n`);
    context.output.write(` Test directory: ${integTestDir}\n`);

    fs.mkdirSync(integTestDir);
    const fixture = new TestFixture(
      integTestDir,
      stackName,
      context.output,
      context.aws,
      context.randomString,
      context.testTags,
    );

    await ensureBootstrapped(fixture);

    await fixture.cdkMigrate(language, stackName);

    const testFixture = new TestFixture(
      path.join(integTestDir, stackName),
      stackName,
      context.output,
      context.aws,
      context.randomString,
      context.testTags,
    );
    await testFixture.writeAppContext();

    let success = true;
    try {
      await block(testFixture);
    } catch (e) {
      success = false;
      throw e;
    } finally {
      if (process.env.INTEG_NO_CLEAN) {
        context.log(`Left test directory in '${integTestDir}' ($INTEG_NO_CLEAN)`);
      } else {
        await fixture.dispose(success);
      }
    }
  };
}

/**
 * Default test fixture for most (all?) integ tests
 *
 * It's a composition of withAws/withCdkApp, expecting the test block to take a `TestFixture`
 * object.
 *
 * We could have put `withAws(withCdkApp(fixture => { /... actual test here.../ }))` in every
 * test declaration but centralizing it is going to make it convenient to modify in the future.
 */
export function withDefaultFixture(block: (context: TestFixture) => Promise<void>, options: CdkAppContextOptions = {}) {
  return withAws(withTimeout(DEFAULT_TEST_TIMEOUT_S, withCdkApp(block, options.setup)), options.aws);
}

export function withSpecificFixture(appName: string, block: (context: TestFixture) => Promise<void>, options: CdkAppContextOptions = {}) {
  return withAws(withTimeout(DEFAULT_TEST_TIMEOUT_S, withSpecificCdkApp(appName, block, options.setup)), options.aws);
}

export function withExtendedTimeoutFixture(block: (context: TestFixture) => Promise<void>, options: CdkAppContextOptions = {}) {
  return withAws(withTimeout(EXTENDED_TEST_TIMEOUT_S, withCdkApp(block, options.setup)), options.aws);
}

export function withCDKMigrateFixture(language: string, block: (content: TestFixture) => Promise<void>, options: CdkAppContextOptions = {}) {
  return withAws(withTimeout(DEFAULT_TEST_TIMEOUT_S, withCdkMigrateApp(language, block)), options.aws);
}

/**
 * Higher order function to add context values to the test app
 *
 * The context is written to the app's `cdk.json`, merged with the
 * framework-provided defaults (like the random bootstrap qualifier) and any
 * context added by enclosing `withAppContext` blocks. May be nested any
 * number of times; inner blocks override outer blocks on key conflicts.
 *
 * Example:
 *
 * ```ts
 * integTest('my test', withDefaultFixture(withAppContext({
 *   '@aws-cdk/core:newStyleStackSynthesis': 'true',
 * }, async (fixture) => {
 *   // ...
 * })));
 * ```
 */
export function withAppContext(
  context: Record<string, string>,
  block: (fixture: TestFixture) => Promise<void>,
): (fixture: TestFixture) => Promise<void> {
  return async (fixture: TestFixture) => {
    await fixture.addAppContext(context);
    await block(fixture);
  };
}

/**
 * Retry wrapper that executes a test callback up to maxAttempts times
 *
 * If any attempt succeeds, it returns immediately. If all attempts fail,
 * it throws the last error encountered.
 */

export function withRetry<T extends TestContext>(
  callback: (context: T) => Promise<void>,
  maxAttempts: number = 2,
): (context: T) => Promise<void> {
  return async (context: T) => {
    let lastError;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        await callback(context);
        return;
      } catch (error) {
        lastError = error;
        if (attempt < maxAttempts) {
          context.log(`Attempt ${attempt}/${maxAttempts} failed: ${error}. Retrying...`);
        }
      }
    }

    throw lastError;
  };
}

export interface DisableBootstrapContext {
  /**
   * Whether to disable creating the default bootstrap
   * stack prior to running the test
   *
   * This should be set to true when running tests that
   * explicitly create a bootstrap stack
   *
   * @default false
   */
  readonly disableBootstrap?: boolean;
}

/**
 * To be used in place of `withDefaultFixture` when the test
 * should not create the default bootstrap stack
 */
export function withoutBootstrap(block: (context: TestFixture) => Promise<void>, options: CdkAppContextOptions = {}) {
  return withAws(withCdkApp(block, options.setup), {
    ...options.aws,
    disableBootstrap: true,
  });
}

export interface CdkCliOptions extends ShellOptions {
  options?: string[];
  neverRequireApproval?: boolean;
  verbose?: boolean;
  verboseLevel?: number;
  telemetryFile?: string;
}

export interface CdkDestroyCliOptions extends CdkCliOptions {
  readonly force?: boolean;
}

/**
 * Prepare a target dir byreplicating a source directory
 */
export async function cloneDirectory(source: string, target: string, output?: NodeJS.WritableStream) {
  output?.write(`Cloning ${source} into ${target}\n`);
  await fs.promises.rm(target, { recursive: true, force: true });
  await fs.promises.mkdir(target, { recursive: true });
  await fs.promises.cp(source, target, { recursive: true });
}

interface CommonCdkBootstrapCommandOptions {
  /**
   * Path to a custom bootstrap template.
   *
   * @default - the default CDK bootstrap template.
   */
  readonly bootstrapTemplate?: string;

  readonly toolkitStackName: string;

  /**
   * @default false
   */
  readonly verbose?: boolean;

  /**
   * @default - auto-generated CloudFormation name
   */
  readonly bootstrapBucketName?: string;

  readonly cliOptions?: CdkCliOptions;

  /**
   * @default - none
   */
  readonly tags?: string;

  /**
   * @default - the default CDK qualifier
   */
  readonly qualifier?: string;
}

export interface CdkLegacyBootstrapCommandOptions extends CommonCdkBootstrapCommandOptions {
  /**
   * @default false
   */
  readonly noExecute?: boolean;

  /**
   * @default true
   */
  readonly publicAccessBlockConfiguration?: boolean;
}

export interface CdkModernBootstrapCommandOptions extends CommonCdkBootstrapCommandOptions {
  /**
   * @default false
   */
  readonly force?: boolean;

  /**
   * @default - none
   */
  readonly cfnExecutionPolicy?: string;

  /**
   * @default false
   */
  readonly showTemplate?: boolean;

  readonly template?: string;

  /**
   * @default false
   */
  readonly terminationProtection?: boolean;

  /**
   * @default undefined
   */
  readonly examplePermissionsBoundary?: boolean;

  /**
   * @default undefined
   */
  readonly customPermissionsBoundary?: string;

  /**
   * @default true
   */
  readonly denyExternalId?: boolean;

  /**
   * @default undefined
   */
  readonly usePreviousParameters?: boolean;

  readonly trust?: string[];

  readonly untrust?: string[];
}

export interface CdkGarbageCollectionCommandOptions {
  /**
   * The amount of days an asset should stay isolated before deletion, to
   * guard against some pipeline rollback scenarios
   *
   * @default 0
   */
  readonly rollbackBufferDays?: number;

  /**
   * The type of asset that is getting garbage collected.
   *
   * @default 'all'
   */
  readonly type?: 'ecr' | 's3' | 'all';

  /**
   * The name of the bootstrap stack
   *
   * @default 'CdkToolkit'
   */
  readonly bootstrapStackName?: string;
}

export class TestFixture extends ShellHelper {
  public readonly qualifier: string;
  public readonly cli: ITestCliSource;
  public readonly cdkAssets: ITestCliSource;
  public readonly library: ITestLibrarySource;
  private readonly appContext: Record<string, string>;

  constructor(
    public readonly integTestDir: string,
    public readonly stackNamePrefix: string,
    public readonly output: NodeJS.WritableStream,
    public readonly aws: AwsClients,
    public readonly randomString: string,
    public readonly testTags: Record<string, string>,
  ) {
    super(integTestDir, output);

    this.qualifier = this.randomString.slice(0, 10);
    this.cli = testSource('cli');
    this.cdkAssets = testSource('cdkAssets');
    this.library = testSource('library');

    // Every test bootstraps its environment with a random qualifier (instead
    // of the fixed default qualifier), so that bootstrap bucket names are
    // unique across (potentially recycled) test environments. Putting the
    // qualifier into the app context makes sure that:
    //
    // - Synthesized apps automatically use the matching bootstrap resources
    //   (`DefaultStackSynthesizer` reads `@aws-cdk/core:bootstrapQualifier`).
    // - `cdk bootstrap` invocations that don't pass an explicit `--qualifier`
    //   default to it as well.
    this.appContext = {
      '@aws-cdk/core:bootstrapQualifier': this.qualifier,
    };
  }

  public log(s: string) {
    this.output.write(`${s}\n`);
  }

  /**
   * Add context values for the test app, and write them to the app's `cdk.json`
   *
   * Values passed here accumulate with earlier calls, and override the
   * framework-provided defaults (like the bootstrap qualifier). Command-line
   * `--context` arguments still take precedence over all of these.
   */
  public async addAppContext(context: Record<string, string>, dir?: string) {
    Object.assign(this.appContext, context);
    await this.writeAppContext(dir);
  }

  /**
   * Remove a context value for the test app, and update the app's `cdk.json`
   *
   * Note: this only prevents the key from being written by this fixture;
   * a value already present in the app's own `cdk.json` is left alone.
   */
  public async removeAppContext(key: string, dir?: string) {
    delete this.appContext[key];
    await this.writeAppContext(dir);
  }

  /**
   * Merge the accumulated app context into the app's `cdk.json`
   *
   * Also points `toolkitStackName` at the fixture's bootstrap stack, so that
   * commands that look up the bootstrap stack by name (e.g. large-template
   * deploys and refactors that need the staging bucket) find it without the
   * test having to pass `--toolkit-stack-name` everywhere. Command-line
   * arguments still take precedence.
   *
   * Called by the fixture factories as soon as the app directory exists;
   * tests normally don't need to call this directly (use `addAppContext`
   * or wrap the test block in `withAppContext` instead).
   */
  public async writeAppContext(dir?: string) {
    const cdkJsonPath = path.join(dir ?? this.integTestDir, 'cdk.json');

    let cdkJson: any = {};
    try {
      cdkJson = JSON.parse(await fs.promises.readFile(cdkJsonPath, { encoding: 'utf-8' }));
    } catch (e: any) {
      if (e.code !== 'ENOENT') {
        throw e;
      }
    }

    cdkJson.toolkitStackName = this.bootstrapStackName;
    cdkJson.context = {
      ...cdkJson.context,
      ...this.appContext,
    };

    await fs.promises.writeFile(cdkJsonPath, JSON.stringify(cdkJson, undefined, 2), { encoding: 'utf-8' });
  }

  /**
   * Login to the public ECR gallery using the current AWS credentials.
   * Use this if your test needs to directly pull images outside of a `cdk` or `cdk-assets` command.
   */
  public async ecrPublicLogin() {
    await ecrPublicLogin(this, this.aws.ecrPublic);
  }

  /**
   * @returns the captured output of the deploy command.
   * !!! DO NOT assume this is the stack's ARN. It will contain other output. !!!
   */
  public async cdkDeploy(stackNames: string | string[], options: CdkCliOptions = {}, skipStackRename?: boolean) {
    return this.cdk(this.cdkDeployCommandLine(stackNames, options, skipStackRename), options);
  }

  public cdkDeployCommandLine(stackNames: string | string[], options: CdkCliOptions = {}, skipStackRename?: boolean) {
    stackNames = typeof stackNames === 'string' ? [stackNames] : stackNames;
    const neverRequireApproval = options.neverRequireApproval ?? true;

    return [
      'deploy',
      ...(neverRequireApproval ? ['--require-approval=never'] : []), // Default to no approval in an unattended test
      ...(options.options ?? []),
      // use events because bar renders bad in tests
      '--progress', 'events',
      ...(skipStackRename ? stackNames : this.fullStackName(stackNames)),
      ...(options.telemetryFile ? [`--telemetry-file=${options.telemetryFile}`] : []),
      ...Object.entries(this.testTags).map(([k, v]) => `--tags=${k}=${v}`),
    ];
  }

  public async cdkSynth(options: CdkCliOptions = {}) {
    return this.cdk([
      'synth',
      ...(options.telemetryFile ? [`--telemetry-file=${options.telemetryFile}`] : []),
      ...(options.options ?? []),
    ], options);
  }

  public async cdkRefactor(options: CdkCliOptions = {}) {
    return this.cdk([
      'refactor',
      ...(options.options ?? []),
    ], options);
  }

  public async cdkDestroy(stackNames: string | string[], options: CdkDestroyCliOptions = {}) {
    stackNames = typeof stackNames === 'string' ? [stackNames] : stackNames;

    // default to true because most tests don't test user interaction
    const force = options.force ?? true;

    return this.cdk(['destroy',
      ...(force ? ['-f'] : []), // pass -f if user interaction is not desired
      ...(options.options ?? []),
      ...this.fullStackName(stackNames)], options);
  }

  public async cdkBootstrapLegacy(options: CdkLegacyBootstrapCommandOptions): Promise<string> {
    const args = ['bootstrap'];

    if (options.verbose) {
      args.push('-v');
    }
    args.push('--toolkit-stack-name', options.toolkitStackName);
    if (options.bootstrapBucketName) {
      args.push('--bootstrap-bucket-name', options.bootstrapBucketName);
    }
    if (options.noExecute) {
      args.push('--no-execute');
    }
    if (options.publicAccessBlockConfiguration !== undefined) {
      args.push('--public-access-block-configuration', options.publicAccessBlockConfiguration.toString());
    }
    if (options.tags) {
      args.push('--tags', options.tags);
    }

    return this.cdk(args, {
      ...options.cliOptions,
      modEnv: {
        ...options.cliOptions?.modEnv,
        // so that this works for V2,
        // where the "new" bootstrap is the default
        CDK_LEGACY_BOOTSTRAP: '1',
      },
    });
  }

  public async cdkBootstrapModern(options: CdkModernBootstrapCommandOptions): Promise<string> {
    const args = ['bootstrap'];

    if (options.verbose) {
      args.push('-v');
    }
    if (options.showTemplate) {
      args.push('--show-template');
    }
    if (options.template) {
      args.push('--template', options.template);
    }
    args.push('--toolkit-stack-name', options.toolkitStackName);
    if (options.bootstrapBucketName) {
      args.push('--bootstrap-bucket-name', options.bootstrapBucketName);
    }
    args.push('--qualifier', options.qualifier ?? this.qualifier);
    if (options.cfnExecutionPolicy) {
      args.push('--cloudformation-execution-policies', options.cfnExecutionPolicy);
    }
    if (options.terminationProtection !== undefined) {
      args.push('--termination-protection', options.terminationProtection.toString());
    }
    if (options.force) {
      args.push('--force');
    }
    if (options.tags) {
      args.push('--tags', options.tags);
    }
    if (options.customPermissionsBoundary !== undefined) {
      args.push('--custom-permissions-boundary', options.customPermissionsBoundary);
    } else if (options.examplePermissionsBoundary !== undefined) {
      args.push('--example-permissions-boundary');
    }
    if (options.denyExternalId !== undefined) {
      args.push(options.denyExternalId ? '--deny-external-id' : '--no-deny-external-id');
    }

    if (options.usePreviousParameters === false) {
      args.push('--no-previous-parameters');
    }
    if (options.bootstrapTemplate) {
      args.push('--template', options.bootstrapTemplate);
    }

    if (options.trust != null) {
      args.push('--trust', options.trust.join(','));
    }
    if (options.untrust != null) {
      args.push('--untrust', options.untrust.join(','));
    }

    return this.cdk(args, {
      ...options.cliOptions,
      modEnv: {
        ...options.cliOptions?.modEnv,
        // so that this works for V1,
        // where the "old" bootstrap is the default
        CDK_NEW_BOOTSTRAP: '1',
      },
    });
  }

  public async cdkGarbageCollect(options: CdkGarbageCollectionCommandOptions): Promise<string> {
    const args = [
      'gc',
      '--unstable=gc', // TODO: remove when stabilizing
      '--confirm=false',
      '--created-buffer-days=0', // Otherwise all assets created during integ tests are too young
    ];
    if (options.rollbackBufferDays) {
      args.push('--rollback-buffer-days', String(options.rollbackBufferDays));
    }
    if (options.type) {
      args.push('--type', options.type);
    }
    if (options.bootstrapStackName) {
      args.push('--bootstrapStackName', options.bootstrapStackName);
    }

    return this.cdk(args);
  }

  public async cdkMigrate(language: string, stackName: string, inputPath?: string, options?: CdkCliOptions) {
    return this.cdk([
      'migrate',
      '--language',
      language,
      '--stack-name',
      stackName,
      '--from-path',
      inputPath ?? path.join(__dirname, '..', 'resources', 'templates', 'sqs-template.json').toString(),
      ...(options?.options ?? []),
    ], options);
  }

  public async cdk(args: string[], options: CdkCliOptions = {}) {
    const verbose = options.verbose ?? true;

    if (!verbose && options.verboseLevel) {
      throw new Error(`Invalid verbose state: verbose is false and verboseLevel is ${options.verboseLevel}`);
    }

    const verboseLevel = options.verboseLevel ?? 1;

    // When '--json' is requested, the returned output must be valid JSON. CDK writes its data
    // output to stdout and its logs (verbose traces, notices, warnings) to stderr, so we require
    // 'captureStderr: false' to isolate stdout. Without it, the returned output is 'stdout + stderr'
    // and the interleaved logs would corrupt the JSON regardless of the command's actual behavior.
    const assertJson = hasJsonFlag(args) && !options.onlyStderr;
    if (assertJson && options.captureStderr !== false) {
      throw new Error(`'cdk ${args.join(' ')}' uses '--json' but does not pass 'captureStderr: false'; ` +
        'this is required so stdout (the JSON output) is isolated from logs written to stderr');
    }

    await this.cli.makeCliAvailable();

    const output = await this.shell([
      'cdk',
      ...(verbose ? [`-${'v'.repeat(verboseLevel)}`] : []),
      ...args,
    ], {
      ...options,
      modEnv: {
        ...this.cdkShellEnv(),
        ...options.modEnv,
      },
    });

    if (assertJson) {
      try {
        JSON.parse(output);
      } catch (e: any) {
        throw new Error(`Expected JSON output from 'cdk ${args.join(' ')}' but could not parse it: ${e.message}\nOutput was:\n${output}`);
      }
    }

    return output;
  }

  /**
   * Return the environment variables with which to execute CDK
   */
  public cdkShellEnv() {
    // if tests are using an explicit aws identity already (i.e creds)
    // force every cdk command to use the same identity.
    const awsCreds = this.aws.identityEnv() ?? {};

    return {
      AWS_REGION: this.aws.region,
      AWS_DEFAULT_REGION: this.aws.region,
      STACK_NAME_PREFIX: this.stackNamePrefix,
      PACKAGE_LAYOUT_VERSION: '2',
      TESTING_CDK: 'true',
      // In these tests we want to make a distinction between stdout and sterr
      CI: 'false',
      // Because of CI=false, telemetry from these runs would be counted as interactive use. Don't
      // send it. '--telemetry-file' still works; tests that need the network sink opt back in with
      // CLI_TELEMETRY_NOT_DISABLED.
      CDK_DISABLE_CLI_TELEMETRY: 'true',
      ...awsCreds,
      // Point at a non-default endpoint, like a local emulator, if the clients use one
      ...this.aws.endpointEnv(),
    };
  }

  public template(stackName: string): any {
    const fullStackName = this.fullStackName(stackName);
    const templatePath = path.join(this.integTestDir, 'cdk.out', `${fullStackName}.template.json`);
    return JSON.parse(fs.readFileSync(templatePath, { encoding: 'utf-8' }).toString());
  }

  /**
   * Look up the ECR repository name of this fixture's bootstrap stack
   *
   * Expects the environment to have been bootstrapped already with
   * `toolkitStackName: fixture.bootstrapStackName` (or via `ensureBootstrapped`,
   * which uses that stack name by default).
   */
  public async bootstrapRepoName(): Promise<string> {
    const response = await this.aws.cloudFormation.send(new DescribeStacksCommand({}));

    const stack = (response.Stacks ?? [])
      .filter((s) => s.StackName && s.StackName == this.bootstrapStackName);
    assert(stack.length == 1);
    return outputFromStack('ImageRepositoryName', stack[0]) ?? '';
  }

  public get bootstrapStackName() {
    return this.fullStackName('bootstrap-stack');
  }

  public fullStackName(stackName: string): string;
  public fullStackName(stackNames: string[]): string[];
  public fullStackName(stackNames: string | string[]): string | string[] {
    if (typeof stackNames === 'string') {
      return `${this.stackNamePrefix}-${stackNames}`;
    } else {
      return stackNames.map(s => `${this.stackNamePrefix}-${s}`);
    }
  }

  /**
   * Cleanup leftover stacks and bootstrapped resources
   */
  public async dispose(success: boolean) {
    const stacksToDelete = await this.deleteableStacks(this.stackNamePrefix);
    this.sortBootstrapStacksToTheEnd(stacksToDelete);

    await this.fixCleanupQueue(stacksToDelete);

    // Cleanup resources that a stack deletion would not clean up.
    // The queued resources would get deleted when the 'aws' object is cleaned up anyway,
    // but we're doing it early so that bucket contents are emptied before we go to do
    // stacks.
    await this.aws.cleanupResources();

    // Cleanup stacks unless Atmosphere will do it
    if (!atmosphereEnabled()) {
      await this.aws.deleteStacks(
        ...stacksToDelete.map((s) => {
          if (!s.StackName) {
            throw new Error('Stack name is required to delete a stack.');
          }
          return s.StackName;
        }),
      );
    }

    // If the tests completed successfully, happily delete the fixture
    // (otherwise leave it for humans to inspect)
    if (success) {
      const cleaned = rimraf(this.integTestDir);
      if (!cleaned) {
        console.error(`Failed to clean up ${this.integTestDir} due to permissions issues (Docker running as root?)`);
      }
    }
  }

  /**
   * Fix the cleanup queue w.r.t. the given stacks
   *
   * - Resources that will be leaked if those stacks are deleted are queued for deletion.
   * - Resources that will be deleted along with those stacks are removed from the queue.
   *
   * Always queues cleaning of bucket contents for all buckets found; bucket contents
   * always considered "unmanaged".
   */
  private async fixCleanupQueue(stacks: Stack[]) {
    for (const stack of stacks) {
      const resources = await StackResources.load(this.aws.cloudFormation, stack.StackName!);

      // Queue all bucket contents for cleanup.
      for (const resource of resources.ofType('AWS::S3::Bucket')) {
        this.aws.queueResourceCleanup({ type: 'bucket-contents', bucketName: resource.physicalId });
      }

      // Queue all repository contents for cleanup. CloudFormation can't delete a
      // repository that still contains images.
      for (const resource of resources.ofType('AWS::ECR::Repository')) {
        this.aws.queueResourceCleanup({ type: 'ecr-repository-contents', repositoryName: resource.physicalId });
      }

      // Reconcile queue with stack resources; leakables and managed resources.
      const { leakable, managed } = await this.partitionStackResources(stack);

      this.aws.queueResourceCleanup(...resources.resolveLogical(leakable)
        .map(cleanableResourceFromPhysical)
        .filter(defined));
      this.aws.unqueueResourceCleanup(...resources.resolveLogical(managed)
        .map(cleanableResourceFromPhysical)
        .filter(defined));
    }
  }

  /**
   * Find resources in a stack that have a removal policy that causes it to be left behind if the stack is deleted.
   */
  private async partitionStackResources(stack: Stack) {
    interface Template {
      Resources?: {
        [logicalId: string]: {
          Type: string;
          DeletionPolicy?: 'Delete' | 'Retain' | 'Snapshot';
        };
      };
    }

    const managed: LogicalResource[] = [];
    const leakable: LogicalResource[] = [];

    const template: Template = await this.aws.stackTemplate(stack.StackName!);
    for (const [logicalId, resource] of Object.entries(template?.Resources ?? {})) {
      const logicalResource: LogicalResource = {
        cloudFormationType: resource.Type,
        logicalId,
      };

      if (resource.DeletionPolicy === 'Retain') {
        leakable.push(logicalResource);
      } else {
        managed.push(logicalResource);
      }
    }

    return { managed, leakable };
  }

  /**
   * Return the stacks starting with our testing prefix that should be deleted
   */
  private async deleteableStacks(prefix: string): Promise<Stack[]> {
    const statusFilter = [
      'CREATE_IN_PROGRESS', 'CREATE_FAILED', 'CREATE_COMPLETE',
      'ROLLBACK_IN_PROGRESS', 'ROLLBACK_FAILED', 'ROLLBACK_COMPLETE',
      'DELETE_FAILED',
      'UPDATE_IN_PROGRESS', 'UPDATE_COMPLETE_CLEANUP_IN_PROGRESS',
      'UPDATE_COMPLETE', 'UPDATE_ROLLBACK_IN_PROGRESS',
      'UPDATE_ROLLBACK_FAILED',
      'UPDATE_ROLLBACK_COMPLETE_CLEANUP_IN_PROGRESS',
      'UPDATE_ROLLBACK_COMPLETE', 'REVIEW_IN_PROGRESS',
      'IMPORT_IN_PROGRESS', 'IMPORT_COMPLETE',
      'IMPORT_ROLLBACK_IN_PROGRESS', 'IMPORT_ROLLBACK_FAILED',
      'IMPORT_ROLLBACK_COMPLETE',
    ];

    const response = await this.aws.cloudFormation.send(new DescribeStacksCommand({}));

    return (response.Stacks ?? [])
      .filter((s) => s.StackName && s.StackName.startsWith(prefix))
      .filter((s) => s.StackStatus && statusFilter.includes(s.StackStatus))
      .filter((s) => s.RootId === undefined); // Only delete parent stacks. Nested stacks are deleted in the process
  }

  private sortBootstrapStacksToTheEnd(stacks: Stack[]) {
    stacks.sort((a, b) => {
      if (!a.StackName || !b.StackName) {
        throw new Error('Stack names do not exists. These are required for sorting the bootstrap stacks.');
      }

      const aBs = a.StackName.startsWith(this.bootstrapStackName);
      const bBs = b.StackName.startsWith(this.bootstrapStackName);

      return aBs != bBs
        // '+' converts a boolean to 0 or 1
        ? (+aBs) - (+bBs)
        : a.StackName.localeCompare(b.StackName);
    });
  }
}

/**
 * Make sure that the given environment is bootstrapped
 *
 * Since we go striping across regions, it's going to suck doing this
 * by hand so let's just mass-automate it.
 */
export async function ensureBootstrapped(fixture: TestFixture) {
  // Always use the modern bootstrap stack, otherwise we may get the error
  // "refusing to downgrade from version 7 to version 0" when bootstrapping with default
  // settings using a v1 CLI.
  //
  // It doesn't matter for tests: when they want to test something about an actual legacy
  // bootstrap stack, they'll create a bootstrap stack with a non-default name to test that exact property.
  const envSpecifier = `aws://${await fixture.aws.account()}/${fixture.aws.region}`;
  // Every fixture bootstraps with its own random qualifier (and stack name),
  // so the cache key must include it: another fixture's bootstrap of the same
  // environment doesn't help us.
  const cacheKey = `${envSpecifier}/${fixture.qualifier}`;
  if (ALREADY_BOOTSTRAPPED_IN_THIS_RUN.has(cacheKey)) {
    return;
  }

  if (atmosphereEnabled()) {
    // when atmosphere is enabled, each test starts with an empty environment
    // and needs to deploy the bootstrap stack. in case environments are recycled too quickly,
    // cloudformation may think the bootstrap bucket still exists even though it doesnt (because of s3 eventual consistency).
    // so we retry on the specific error for a while.
    await bootstrapWithRetryOnBucketExists(envSpecifier, fixture);
  } else {
    await doBootstrap(envSpecifier, fixture, false);
  }

  // when using the atmosphere service, every test needs to bootstrap
  // its own environment.
  if (!atmosphereEnabled()) {
    ALREADY_BOOTSTRAPPED_IN_THIS_RUN.add(cacheKey);
  }
}

async function doBootstrap(envSpecifier: string, fixture: TestFixture, allowErrExit: boolean) {
  return fixture.cdk(['bootstrap',
    '--bootstrap-kms-key-id', 'AWS_MANAGED_KEY',
    // Use a random qualifier and a per-fixture stack name, so that bootstrap
    // resource names (in particular the bucket name) are unique across
    // (potentially recycled) test environments, and so that concurrent tests
    // in the same environment don't fight over a shared bootstrap stack.
    '--qualifier', fixture.qualifier,
    '--toolkit-stack-name', fixture.bootstrapStackName,
    envSpecifier], {
    modEnv: {
      // Even for v1, use new bootstrap
      CDK_NEW_BOOTSTRAP: '1',
      // when allowing error exit, we probably want to inspect
      // and compare output, which is better done without color characters.
      ...(allowErrExit ? { FORCE_COLOR: '0' } : {}),
    },
    allowErrExit,
  });
}

async function bootstrapWithRetryOnBucketExists(envSpecifier: string, fixture: TestFixture) {
  const account = await fixture.aws.account();
  const retryAfterSeconds = 30;
  const bootstrapBucket = `cdk-${fixture.qualifier}-assets-${account}-${fixture.aws.region}`;

  // s3 says that a bucket deletion can take up to an hour to be fully visible.
  // empirically we see that a few minutes is enough though. lets give 10 to be on the safe(r) side.
  const timeoutMinutes = 10;

  const timeoutDate = new Date(Date.now() + timeoutMinutes * 60 * 1000);
  while (true) {
    const out = await doBootstrap(envSpecifier, fixture, true);
    if (out.includes(`Environment ${envSpecifier} bootstrapped`)) {
      break;
    }
    if (out.includes(`${bootstrapBucket} already exists`) || out.includes('Service: S3, Status Code: 409')) {
      // might be an s3 eventualy consistency issue due to recycled environments.
      if (Date.now() < timeoutDate.getTime()) {
        fixture.log(`Bootstrap of ${envSpecifier} failed due to bucket existence check. Retrying in ${retryAfterSeconds} seconds...`);
        await sleep(retryAfterSeconds * 1000);
        continue;
      }
    }
    throw new Error(`Failed bootstrapping ${envSpecifier}`);
  }
}

function defined<A>(x: A): x is NonNullable<A> {
  return x !== undefined;
}

/**
 * Whether the '--json' flag appears anywhere in the CDK arguments.
 *
 * Arguments may be passed either as separate tokens (e.g. `['ls', '--json']`)
 * or as a single space-joined string (e.g. `['ls --show-dependencies --json']`),
 * so we match on word boundaries within each argument.
 */
function hasJsonFlag(args: string[]): boolean {
  return args.some((arg) => /(^|\s)--json(\s|=|$)/.test(arg));
}

/**
 * Install the given NPM packages, identified by their names and versions
 *
 * Works by writing the packages to a `package.json` file, and then running NPM7's
 * "install" on it. The use of NPM7 will automatically install required
 * peerDependencies.
 *
 * The install itself is shared: because every test asks for the same handful of
 * packages at the same resolved versions, they are installed once per machine and
 * linked into each test directory. See `sharedPackageSetInstall`.
 *
 * If we're running in REPO mode and we find the package in the set of local
 * packages in the repository, we'll write the directory name to `package.json`
 * so that NPM will create a symlink (this allows running tests against
 * built-but-unpackaged modules, and saves dev cycle time).
 *
 * Be aware you MUST install all the packages you directly depend upon! In the case
 * of a repo/symlinking install, transitive dependencies WILL NOT be installed in the
 * current directory's `node_modules` directory, because they will already have been
 * symlinked from the TARGET directory's `node_modules` directory (which is sufficient
 * for Node's dependency lookup mechanism).
 *
 * If the run was started with `--framework-path`, nothing is installed: the packages
 * are linked from that directory instead (see `linkPreinstalledPackages`).
 */
export async function installNpmPackages(fixture: TestFixture, packages: Record<string, string>) {
  if (fixture.library.installRoot) {
    linkPreinstalledPackages(fixture.library.installRoot, fixture.integTestDir, packages, s => fixture.log(s));
    return;
  }

  let hasLocalPackages = false;

  if (process.env.REPO_ROOT) {
    const monoRepo = await findYarnPackages(process.env.REPO_ROOT);

    // Replace the install target with the physical location of this package
    for (const key of Object.keys(packages)) {
      if (key in monoRepo) {
        packages[key] = monoRepo[key];
        hasLocalPackages = true;
      }
    }
  }

  fs.writeFileSync(path.join(fixture.integTestDir, 'package.json'), JSON.stringify({
    name: 'cdk-integ-tests',
    private: true,
    version: '0.0.1',
    devDependencies: packages,
  }, undefined, 2), { encoding: 'utf-8' });

  if (hasLocalPackages) {
    // A local package is referenced by directory, so the package set no longer
    // identifies its own contents: rebuilding changes what is on disk without
    // changing the requested version. Install per test, so that the dev cycle
    // of 'rebuild, rerun the test' keeps working.
    await npmInstallWithRetry(fixture, fixture.integTestDir);
    return;
  }

  // Every test installs the same small set of packages, and `aws-cdk-lib` alone is
  // tens of thousands of files, so installing per test is pure duplicated work: it
  // is very slow on Windows (minutes instead of seconds), and on every platform it
  // means many concurrent `npm install` processes, which is a source of ECONNRESET
  // failures. Install each distinct package set once per machine and link it into
  // the test directory instead.
  const sharedNodeModules = await sharedPackageSetInstall(fixture, packages);
  fs.symlinkSync(
    sharedNodeModules,
    path.join(fixture.integTestDir, 'node_modules'),
    // Ignored on POSIX. On Windows a 'junction' works for unprivileged users,
    // where a 'dir' symlink needs elevation.
    isWindows() ? 'junction' : 'dir',
  );

  // `npm` writes the lock file next to the `package.json` it installed, which is now
  // the shared directory, so copy it back into the test directory. Constructs that
  // bundle (`NodejsFunction`) find their project root by searching upwards from the
  // app for a lock file, and bundle-mount that directory into Docker; without a lock
  // file here the search escapes the test directory and synth fails.
  fs.copyFileSync(
    path.join(sharedNodeModules, '..', 'package-lock.json'),
    path.join(fixture.integTestDir, 'package-lock.json'),
  );
}

/**
 * Link packages that are already installed in `<installRoot>/node_modules` into the
 * test directory, without touching the registry.
 *
 * Packages are linked to their real location, so packages that depend on each other
 * (such as `aws-cdk-lib` and `constructs`) keep resolving the same single copy, since
 * they are installed side by side.
 *
 * There is no fallback to npm: if any requested package is missing, this fails and
 * lists every missing package.
 */
export function linkPreinstalledPackages(
  installRoot: string,
  integTestDir: string,
  packages: Record<string, string>,
  log: (s: string) => void,
) {
  const resolved = new Array<{ name: string; requested: string; dir: string; version: string }>();
  const missing = new Array<string>();

  for (const [name, requested] of Object.entries(packages)) {
    let version: string;
    try {
      version = readInstalledPackageJson(installRoot, name).version;
    } catch {
      missing.push(name);
      continue;
    }
    resolved.push({ name, requested, dir: fs.realpathSync(path.join(installRoot, 'node_modules', name)), version });
  }

  if (missing.length > 0) {
    throw new Error(
      `This test requires packages that are not installed in ${installRoot}: ${missing.join(', ')}. ` +
      'With --framework-path, packages are never installed from the registry.',
    );
  }

  fs.writeFileSync(path.join(integTestDir, 'package.json'), JSON.stringify({
    name: 'cdk-integ-tests',
    private: true,
    version: '0.0.1',
    devDependencies: packages,
  }, undefined, 2), { encoding: 'utf-8' });

  for (const pkg of resolved) {
    if (semver.validRange(pkg.requested) && !semver.satisfies(pkg.version, pkg.requested, { includePrerelease: true })) {
      log(`Using preinstalled ${pkg.name}@${pkg.version}, which does not satisfy the requested '${pkg.requested}'`);
    }

    const linkPath = path.join(integTestDir, 'node_modules', pkg.name);
    fs.mkdirSync(path.dirname(linkPath), { recursive: true });
    fs.symlinkSync(pkg.dir, linkPath, isWindows() ? 'junction' : 'dir');
  }

  log(`Linked preinstalled packages: ${resolved.map(p => `${p.name}@${p.version}`).join(', ')}`);

  // Constructs that bundle (`NodejsFunction`) find their project root by searching
  // upwards from the app for a lock file. Write a minimal one so that search stops
  // at the test directory, as it does after a registry install.
  fs.writeFileSync(path.join(integTestDir, 'package-lock.json'), JSON.stringify({
    name: 'cdk-integ-tests',
    version: '0.0.1',
    lockfileVersion: 3,
    requires: true,
    packages: {},
  }, undefined, 2), { encoding: 'utf-8' });
}

/**
 * Mutex pool guarding the shared installs, created on first use.
 *
 * Constructing a pool starts an `fs.watch`, so don't do it for test runs that
 * never install anything.
 */
let installMutexPool: XpMutexPool | undefined;

/**
 * Install the given package set into a machine-shared directory, once.
 *
 * Concurrent callers (jest workers are separate processes) coordinate through a
 * cross-process mutex: whoever holds it installs, and everyone else waits and then
 * finds the completion marker already there. A worker that dies while installing
 * holds a lock nobody would ever release, so `XpMutex` reclaims it once the owning
 * pid is gone.
 *
 * The shared directory is keyed on the requested package set. Those versions are
 * always fully resolved by the time they get here (see `requestedVersion()` on the
 * library sources), so the key identifies the contents and the directory can be
 * reused across runs on the same machine.
 *
 * @returns the path of the installed `node_modules` directory.
 */
async function sharedPackageSetInstall(fixture: TestFixture, packages: Record<string, string>): Promise<string> {
  const hash = crypto.createHash('sha256').update(JSON.stringify(packages)).digest('hex').slice(0, 16);
  const sharedDir = path.join(os.tmpdir(), `cdk-integ-shared-${hash}`);
  const nodeModules = path.join(sharedDir, 'node_modules');

  // Only ever written after a successful install, so a half-installed directory
  // (from a worker that was killed) is never handed out.
  const completeMarker = path.join(sharedDir, '.install-complete');

  if (fs.existsSync(completeMarker)) {
    return nodeModules;
  }

  if (!installMutexPool) {
    installMutexPool = XpMutexPool.fromName('cdk-integ-shared-install');
  }
  const lock = await installMutexPool.mutex(hash).acquire();
  try {
    if (fs.existsSync(completeMarker)) {
      return nodeModules;
    }

    fixture.log(`Installing shared package set into '${sharedDir}'`);
    fs.mkdirSync(sharedDir, { recursive: true });
    fs.copyFileSync(path.join(fixture.integTestDir, 'package.json'), path.join(sharedDir, 'package.json'));
    await npmInstallWithRetry(fixture, sharedDir);
    fs.writeFileSync(completeMarker, '');
    return nodeModules;
  } finally {
    await lock.release();
  }
}

async function npmInstallWithRetry(fixture: TestFixture, cwd: string) {
  // we often ECONNRESET from NPM so lets retry. this might be because of high concurrency
  // which overwhelmes system resources.
  const timeoutMinutes = 10;
  const timeoutDate = new Date(Date.now() + timeoutMinutes * 60 * 1000);
  const retryAfterSeconds = 30;

  while (true) {
    try {
      // Now install that `package.json` using NPM7
      await shell(['node', require.resolve('npm'), 'install'], {
        cwd,
        outputs: [fixture.output],
      });
      break;
    } catch (e: any) {
      if (Date.now() < timeoutDate.getTime() && fixture.output.toString().includes('ECONNRESET' )) {
        fixture.log(`npm install failed due to ECONNRESET. Retrying in ${retryAfterSeconds} seconds...`);
        await sleep(retryAfterSeconds * 1000);
        continue;
      }
      throw e;
    }
  }
}

const ALREADY_BOOTSTRAPPED_IN_THIS_RUN = new Set();

interface LogicalResource {
  readonly cloudFormationType: string;
  readonly logicalId: string;
}

interface PhysicalResource {
  readonly cloudFormationType: string;
  readonly physicalId: string;
}

class StackResources {
  public static async load(cloudFormation: CloudFormationClient, stackName: string): Promise<StackResources> {
    const ret: StackResourceSummary[] = [];

    let nextToken: string | undefined;
    do {
      const response = await cloudFormation.send(new ListStackResourcesCommand({
        StackName: stackName,
        NextToken: nextToken,
      }));
      ret.push(...response.StackResourceSummaries ?? []);

      nextToken = response.NextToken;
    } while (nextToken);

    return new StackResources(ret);
  }

  private readonly logicalMap: Record<string, string> = {};

  constructor(private readonly resources: StackResourceSummary[]) {
    this.logicalMap = Object.fromEntries(resources.map(r => [r.LogicalResourceId!, r.PhysicalResourceId!]));
  }

  public ofType(type: string): PhysicalResource[] {
    return this.resources
      .filter(r => r.ResourceType === type)
      .filter(r => r.PhysicalResourceId !== undefined && r.PhysicalResourceId !== '')
      .map(r => ({ cloudFormationType: type, physicalId: r.PhysicalResourceId! }));
  }

  public resolveLogical(logicalResources: LogicalResource[]): PhysicalResource[] {
    // Then look up the logical resources in the map and return the physical resources
    return logicalResources.flatMap(logical => {
      const physicalId = this.logicalMap[logical.logicalId];
      return physicalId ? [{ ...logical, physicalId }] : [];
    });
  }
}

function cleanableResourceFromPhysical(resource: PhysicalResource): CleanupResource | undefined {
  switch (resource.cloudFormationType) {
    case 'AWS::S3::Bucket':
      return { type: 'bucket', bucketName: resource.physicalId };

    case 'AWS::ECR::Repository':
      return { type: 'ecr-repository', repositoryName: resource.physicalId };

    default:
      return undefined;
  }
}

/**
 * Login to the public ECR gallery, for commands run through the given shell helper
 */
export async function ecrPublicLogin(shellHelper: ShellHelper, ecrPublic: ECRPUBLICClient) {
  const tokenResponse = await ecrPublic.send(new GetAuthorizationTokenCommand({}));
  const authData = tokenResponse.authorizationData?.authorizationToken;

  if (!authData) {
    throw new Error('Could not retrieve ECR public auth token.');
  }

  if (isWindows()) {
    // `docker login` on Windows stores credentials through the wincred credential
    // helper (auto-detected even if `credsStore` is empty in the config file), and
    // wincred cannot store ECR tokens: they exceed Windows Credential Manager's
    // 2560-byte limit ('The stub received bad data'). Write the auth directly into
    // the per-test Docker config file instead, which is exactly what `docker login`
    // produces on the Linux runners, where no credential helper is installed.
    // The plaintext `auths` entry takes precedence over any credential helper.
    await fs.promises.mkdir(shellHelper.dockerConfigDir, { recursive: true });
    await fs.promises.writeFile(
      path.join(shellHelper.dockerConfigDir, 'config.json'),
      JSON.stringify({ auths: { 'public.ecr.aws': { auth: authData } } }),
    );
    return;
  }

  const docker = process.env.CDK_DOCKER ?? 'docker';

  const decoded = Buffer.from(authData, 'base64').toString('utf-8');
  const [username, password] = decoded.split(':');

  // Reference the password via an environment variable so it doesn't leak into
  // process listings; the shell expands it.
  await shellHelper.shell([docker, 'login',
    '--username', username,
    '--password', '${ECR_PASSWORD}',
    'public.ecr.aws'], {
    // eslint-disable-next-line no-restricted-syntax -- cli-integ deliberately runs commands through a shell to mimic real terminal invocation in integ tests.
    shell: true,
    modEnv: {
      ECR_PASSWORD: password,
    },
  });
}
