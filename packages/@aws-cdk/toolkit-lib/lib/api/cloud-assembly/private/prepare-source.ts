import '../../../private/dispose-polyfill';
import * as os from 'node:os';
import * as path from 'node:path';
import { format } from 'node:util';
import { CloudAssembly } from '@aws-cdk/cloud-assembly-api';
import * as cxschema from '@aws-cdk/cloud-assembly-schema';
import * as cxapi from '@aws-cdk/cx-api';
import * as fs from 'fs-extra';
import { lte } from 'semver';
import type { ToolkitServices } from '../../../toolkit/private';
import { ToolkitError } from '../../../toolkit/toolkit-error';
import { splitBySize, versionNumber } from '../../../util';
import type { SdkProvider } from '../../aws-auth/private';
import type { IoHelper } from '../../io/private';
import { IO } from '../../io/private';
import type { IReadLock, IWriteLock } from '../../rwlock';
import { RWLock } from '../../rwlock';
import { Settings } from '../../settings';
import type { ConstructTreeNode } from '../../tree';
import { loadTree, some } from '../../tree';
import type { Context, Env } from '../environment';
import { prepareDefaultEnvironment, spaceAvailableForContext, guessExecutable, synthParametersFromSettings } from '../environment';
import type { AppSynthOptions, LoadAssemblyOptions } from '../source-builder';

export interface ExecutionEnvironmentOptions {
  /**
   * The directory the cloud assembly will be written to.
   *
   * @default - use a temporary directory as output directory, this will be cleaned up when this object is disposed
   */
  readonly outdir?: string;

  /**
   * Resolve and add environment variables for the app's default environment.
   *
   * This will make a call to STS, which is not always desirable e.g. if the env is explicitly specified.
   */
  readonly resolveDefaultAppEnv: boolean;

  /**
   * Keep a temporary outdir after a successful execution
   *
   * @default false
   */
  readonly keepTemporaryOutdir?: boolean;
}

export class ExecutionEnvironment implements AsyncDisposable {
  /**
   * Create an ExecutionEnvironment
   *
   * An ExecutionEnvironment holds a writer lock on the given directory which will
   * be cleaned up when the object is disposed.
   *
   * A temporary directory will be created if none is supplied, which will be cleaned
   * up when this object is disposed.
   *
   * If `markSuccessful()` is called, the writer lock is converted to a reader lock.
   * A temporary directory is then deleted when that reader lock is released,
   * unless `keepTemporaryOutdir` is set.
   */
  public static async create(services: ToolkitServices, options: ExecutionEnvironmentOptions) {
    let outDirIsTemporary = false;
    let outdir = options.outdir;
    if (!outdir) {
      outDirIsTemporary = true;
      outdir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'cdk.out'));
    } else {
      try {
        fs.mkdirpSync(outdir);
      } catch (e: any) {
        throw new ToolkitError('OutputDirectoryCreateFailed', `Could not create output directory at '${outdir}' (${e.message}).`);
      }
    }

    const lock = await new RWLock(outdir).acquireWrite();

    const opts = {
      outdir,
      resolveDefaultAppEnv: options.resolveDefaultAppEnv,
      keepTemporaryOutdir: options.keepTemporaryOutdir ?? false,
    };

    return new ExecutionEnvironment(services, opts, {
      lock,
      outDirIsTemporary,
    });
  }

  /**
   * Should the outdir be disposed of.
   *
   * After a successful execution, this object no longer disposes the outdir.
   */
  private get shouldDisposeOutDir(): boolean {
    return this.shouldClean && !this.successful;
  }

  /**
   * The directory the cloud assembly will be written to.
   */
  public readonly outdir: string;

  private readonly options: Required<ExecutionEnvironmentOptions>;
  private readonly ioHelper: IoHelper;
  private readonly sdkProvider: SdkProvider;
  private readonly debugFn: (msg: string) => Promise<void>;
  private lock: IWriteLock | undefined;
  private readonly shouldClean: boolean;
  private successful = false;

  private constructor(
    services: ToolkitServices,
    options: Required<ExecutionEnvironmentOptions>,
    { lock, outDirIsTemporary }: {
      readonly outDirIsTemporary: boolean;
      readonly lock: IWriteLock;
    },
  ) {
    this.ioHelper = services.ioHelper;
    this.sdkProvider = services.sdkProvider;
    this.debugFn = (msg: string) => this.ioHelper.defaults.debug(msg);
    this.lock = lock;
    this.shouldClean = outDirIsTemporary;
    this.outdir = options.outdir;
    this.options = options;
  }

  public async [Symbol.asyncDispose]() {
    await this.lock?.release();

    if (this.shouldDisposeOutDir) {
      await fs.rm(this.outdir, { recursive: true, force: true });
    }
  }

  /**
   * Mark the execution as successful, which stops the writer lock from being released upon disposal
   *
   * Releasing the returned reader lock deletes a temporary outdir, unless `keepTemporaryOutdir` is set.
   */
  public async markSuccessful() {
    if (!this.lock) {
      throw new TypeError('Cannot mark successful more than once');
    }
    const readLock = await this.lock.convertToReaderLock();
    this.lock = undefined;
    this.successful = true;

    if (this.shouldClean && !this.options.keepTemporaryOutdir) {
      return { readLock: deleteDirectoryOnRelease(readLock, this.outdir) };
    }
    return { readLock };
  }

  /**
   * Begin an execution in this environment
   *
   * This will acquire a write lock on the given environment. The write lock
   * will be released automatically when the return object is disposed, unless it
   * is converted to a reader lock.
   */
  public async beginExecution(): Promise<{ writeToReadLock(): Promise<IReadLock> } & AsyncDisposable> {
    const lock = await new RWLock(this.outdir).acquireWrite();

    let converted = false;
    return {
      async writeToReadLock() {
        converted = true;
        return lock.convertToReaderLock();
      },
      [Symbol.asyncDispose]: async () => {
        // Release if not converted
        if (!converted) {
          await lock.release();
        }
      },
    };
  }

  /**
   * Guess the executable from the command-line argument
   *
   * Only do this if the file is NOT marked as executable. If it is,
   * we'll defer to the shebang inside the file itself.
   *
   * If we're on Windows, we ALWAYS take the handler, since it's hard to
   * verify if registry associations have or have not been set up for this
   * file type, so we'll assume the worst and take control.
   */
  public guessExecutable(app: string): Promise<string> {
    return guessExecutable(app, this.debugFn);
  }

  /**
   * If we don't have region/account defined in context, we fall back to the default SDK behavior
   * where region is retrieved from ~/.aws/config and account is based on default credentials provider
   * chain and then STS is queried.
   *
   * This is done opportunistically: for example, if we can't access STS for some reason or the region
   * is not configured, the context value will be 'null' and there could failures down the line. In
   * some cases, synthesis does not require region/account information at all, so that might be perfectly
   * fine in certain scenarios.
   */
  public async defaultEnvVars(): Promise<Env> {
    const debugFn = (msg: string) => this.ioHelper.notify(IO.CDK_ASSEMBLY_I0010.msg(msg));
    const env = this.options.resolveDefaultAppEnv ? await prepareDefaultEnvironment(this.sdkProvider, debugFn) : {};

    env[cxapi.OUTDIR_ENV] = this.outdir;
    await debugFn(format('outdir:', this.outdir));

    // CLI version information
    env[cxapi.CLI_ASM_VERSION_ENV] = cxschema.Manifest.version();
    env[cxapi.CLI_VERSION_ENV] = versionNumber();

    await debugFn(format('env:', env));
    return env;
  }

  /**
   * Run code from a different working directory
   */
  public async changeDir<T>(block: () => Promise<T>, workingDir?: string) {
    const originalWorkingDir = process.cwd();
    try {
      if (workingDir) {
        process.chdir(workingDir);
      }

      return await block();
    } finally {
      if (workingDir) {
        process.chdir(originalWorkingDir);
      }
    }
  }
}

/**
 * Wrap a reader lock so that releasing it also deletes the locked directory
 */
function deleteDirectoryOnRelease(lock: IReadLock, directory: string): IReadLock {
  return {
    release: async () => {
      await lock.release();
      await fs.rm(directory, { recursive: true, force: true });
    },
  };
}

/**
 * Serializes the given context to a set if environment variables environment variables
 *
 * Needs to know the size of the rest of the env because that's necessary to do
 * an overflow computation on Windows. This function will mutate the given
 * environment in-place. It should be called as the very last operation on the
 * environment, because afterwards is might be at the maximum size.
 *
 * This *would* have returned an `IAsyncDisposable` but that requires messing
 * with TypeScript type definitions to use it in aws-cdk, so returning an
 * explicit cleanup function is easier.
 *
 * `completeness` indicates whether this `env` block represents the full `env`
 * that will be passed to a subprocess, or whether it will be mixed into
 * `process.env` later.
 */
export function writeContextToEnv(env: Env, context: Context, completeness: 'add-process-env-later' | 'env-is-complete') {
  let contextOverflowLocation = null;

  // On Windows, all envvars together must fit in a 32k block (<https://devblogs.microsoft.com/oldnewthing/20100203-00>)
  // On Linux, a single entry may not exceed 131k; but we're treating it as all together because that's safe
  // and it's a single execution path for both platforms.
  const envVariableSizeLimit = os.platform() === 'win32' ? 32760 : 131072;

  const completeEnv = { ...completeness === 'add-process-env-later' ? process.env : {}, ...env };
  const [smallContext, overflow] = splitBySize(context, spaceAvailableForContext(completeEnv, envVariableSizeLimit));

  // Store the safe part in the environment variable
  env[cxapi.CONTEXT_ENV] = JSON.stringify(smallContext);

  // If there was any overflow, write it to a temporary file
  if (Object.keys(overflow ?? {}).length > 0) {
    const contextDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cdk-context'));
    contextOverflowLocation = path.join(contextDir, 'context-overflow.json');
    fs.writeJSONSync(contextOverflowLocation, overflow);
    env[cxapi.CONTEXT_OVERFLOW_LOCATION_ENV] = contextOverflowLocation;
  }

  return async () => {
    if (contextOverflowLocation) {
      await fs.promises.rm(path.dirname(contextOverflowLocation), { recursive: true, force: true });
    }
  };
}

/**
 * Checks if a given assembly supports context overflow, warn otherwise.
 *
 * @param assembly - the assembly to check
 */
async function checkContextOverflowSupport(tree: ConstructTreeNode | undefined, ioHelper: IoHelper): Promise<void> {
  // We're dealing with an old version of the framework here. It is unaware of the temporary
  // file, which means that it will ignore the context overflow.
  if (!frameworkSupportsContextOverflow(tree)) {
    await ioHelper.notify(IO.CDK_ASSEMBLY_W0010.msg('Part of the context could not be sent to the application. Please update the AWS CDK library to the latest version.'));
  }
}

/**
 * Find the `aws-cdk-lib` library version by inspecting construct tree debug information
 */
export function findConstructLibraryVersion(tree: ConstructTreeNode | undefined): string | undefined {
  let ret: string | undefined = undefined;

  some(tree, node => {
    const fqn = node.constructInfo?.fqn;
    const version = node.constructInfo?.version;
    if (fqn?.startsWith('aws-cdk-lib.') || fqn?.startsWith('@aws-cdk/core.')) {
      ret = version;
      return true;
    }
    return false;
  });

  return ret !== '0.0.0' ? ret : undefined;
}

/**
 * Checks if the framework supports context overflow
 */
export function frameworkSupportsContextOverflow(tree: ConstructTreeNode | undefined): boolean {
  const version = findConstructLibraryVersion(tree);

  return !version || !lte(version, '2.38.0');
}

/**
 * Safely create an assembly from a cloud assembly directory
 */
export async function assemblyFromDirectory(assemblyDir: string, ioHelper: IoHelper, loadOptions: LoadAssemblyOptions = {}) {
  try {
    const assembly = new CloudAssembly(assemblyDir, {
      skipVersionCheck: !(loadOptions.checkVersion ?? true),
      skipEnumCheck: !(loadOptions.checkEnums ?? true),
      // We sort as we deploy
      topoSort: false,
    });

    const tree = await loadTree(assembly, ioHelper.defaults.trace.bind(ioHelper.defaults));
    await checkContextOverflowSupport(tree, ioHelper);

    return assembly;
  } catch (err: any) {
    if (err.message.includes(cxschema.VERSION_MISMATCH)) {
      // this means the CLI version is too old.
      // we instruct the user to upgrade.
      const message = 'This AWS CDK Toolkit is not compatible with the AWS CDK library used by your application. Please upgrade to the latest version.';
      await ioHelper.notify(IO.CDK_ASSEMBLY_E1111.msg(message, { error: err }));
      throw new ToolkitError('AssemblyVersionMismatch', `${message}\n(${err.message}`);
    }
    throw err;
  }
}

/**
 * Convert a set of synthesis options into a `Settings` object.
 *
 * The `Settings` object mimics the structure of the `cdk.json` file, and will be
 * converted into appropriate context and environment variables for the CDK app
 * elsewhere.
 */
export function settingsFromSynthOptions(synthOpts: AppSynthOptions | undefined = {}, how: 'withDefaults' | 'onlyThese'): Settings {
  return new Settings({
    ...how === 'withDefaults' ? {
      debug: false,
      pathMetadata: true,
      versionReporting: true,
      assetMetadata: true,
      assetStaging: true,
      validation: true,
    } : {},
    ...synthOpts,
  }, true);
}

/**
 * Turn synthesis options into context/environment variables that will go to the CDK app
 *
 * These are parameters that control the synthesis operation, configurable by the user
 * from the outside of the app.
 */
export function parametersFromSynthOptions(synthOptions?: AppSynthOptions) {
  return synthParametersFromSettings(settingsFromSynthOptions(synthOptions ?? {}, 'withDefaults'));
}
