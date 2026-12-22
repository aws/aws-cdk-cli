import * as os from 'os';
import * as path from 'path';
import eventually from '@aws-cdk-testing/cli-integ/lib/eventually';
import { npmInstall, npmView } from '@aws-cdk-testing/cli-integ/lib/npm';
import * as fs from 'fs-extra';
import * as semver from 'semver';
import { RESOURCES_DIR } from './config';
import type { CliInfo } from './results';

export const INFRA_RETRY = { maxAttempts: 3, interval: 5000 };

const SCHEMA_DEPENDENCY = 'dependencies.@aws-cdk/cloud-assembly-schema';

/** Made with `cdk init app --language typescript`: its package.json pins constructs and the TypeScript toolchain */
const TYPESCRIPT_APP_PACKAGE = path.join(RESOURCES_DIR, 'apps', 'typescript-app', 'package.json');

export interface InstalledAwsCdkLib {
  /** Resolved, never a range or dist-tag */
  readonly version: string;
  /** Its node_modules has aws-cdk-lib, constructs and the TypeScript toolchain */
  readonly dir: string;
}

/** Installed once per run */
export async function installAwsCdkLib(version: string): Promise<InstalledAwsCdkLib> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cdk-bench-aws-cdk-lib-'));
  try {
    await eventually(() => npmInstall(dir, [`aws-cdk-lib@${version}`, ...appDependencies()]), INFRA_RETRY);
  } catch (e) {
    await fs.remove(dir);
    throw e;
  }
  return { version, dir };
}

/** The app's aws-cdk-lib is the run's, and its aws-cdk is left out: the CLIs are called by path */
function appDependencies(): string[] {
  const { dependencies, devDependencies } = fs.readJsonSync(TYPESCRIPT_APP_PACKAGE);
  return Object.entries<string>({ ...dependencies, ...devDependencies })
    .filter(([name]) => name !== 'aws-cdk-lib' && name !== 'aws-cdk')
    .map(([name, range]) => `${name}@${range}`);
}

/** The highest cloud assembly schema major a CLI reads, from the error it gives when it refuses an assembly */
export function maxSupportedSchema(output: string): number | undefined {
  const match = output.match(/Cloud assembly schema version mismatch: Maximum schema version supported is (\d+)\./);
  return match ? Number(match[1]) : undefined;
}

export interface AwsCdkLibSchema {
  readonly version: string;
  /** Major version of the cloud assembly schema it writes */
  readonly schema: number;
}

/** Releases from before the schema was its own package have no cloud-assembly-schema dependency and are left out */
export async function awsCdkLibSchemas(): Promise<AwsCdkLibSchema[]> {
  // With one field per entry npm unwraps the list to that field alone, so `name` keeps every entry an object
  const output = await eventually(() => npmView('aws-cdk-lib@>=2', ['name', 'version', SCHEMA_DEPENDENCY]), INFRA_RETRY) as Array<Record<string, string>>;
  return output
    .filter(entry => entry[SCHEMA_DEPENDENCY])
    .map(entry => ({ version: entry.version, schema: semver.minVersion(entry[SCHEMA_DEPENDENCY])!.major }));
}

export interface CliSchemaSupport {
  readonly cli: CliInfo;
  /** Undefined when the CLI accepted the requested aws-cdk-lib */
  readonly maxSchema?: number;
}

export interface AwsCdkLibChoice {
  readonly version: string;
  /** Why it is not the requested version */
  readonly note?: string;
}

/** The newest aws-cdk-lib, up to the requested version, whose schema every CLI reads */
export function chooseAwsCdkLib(requested: string, clis: CliSchemaSupport[], libs: AwsCdkLibSchema[]): AwsCdkLibChoice {
  const refusals = clis.filter(c => c.maxSchema !== undefined);
  if (refusals.length === 0) {
    return { version: requested };
  }

  const maxSchema = Math.min(...refusals.map(c => c.maxSchema!));
  const newest = libs
    .filter(lib => lib.schema <= maxSchema && semver.lte(lib.version, requested))
    .sort((a, b) => semver.rcompare(a.version, b.version))[0];
  const reasons = clis.map(c => c.maxSchema !== undefined ? supportsUpTo(c.cli, c.maxSchema) : undefined);
  if (!newest) {
    const support = reasons.map((reason, i) => reason ?? `${describe(clis[i].cli)} accepts aws-cdk-lib ${requested}`);
    throw new Error(`No aws-cdk-lib up to ${requested} works with ${clis.length > 1 ? 'both CLIs' : 'the CLI'}: ${support.join(', ')}`);
  }

  const requestedSchema = libs.find(lib => lib.version === requested)?.schema;
  return {
    version: newest.version,
    note: `instead of ${requested}: ${reasons.filter(r => r !== undefined).join(', ')}`
      + (requestedSchema !== undefined ? `, aws-cdk-lib ${requested} writes ${requestedSchema}` : ''),
  };
}

export function assertCompatible(cli: CliInfo, awsCdkLibVersion: string, output: string) {
  const maxSchema = maxSupportedSchema(output);
  if (maxSchema !== undefined) {
    throw new Error(`${supportsUpTo(cli, maxSchema)}, older than the one aws-cdk-lib ${awsCdkLibVersion} writes`);
  }
}

function supportsUpTo(cli: CliInfo, maxSchema: number) {
  return `${describe(cli)} supports cloud assembly schema up to ${maxSchema}`;
}

function describe(cli: CliInfo) {
  return `the ${cli.role} CLI ${cli.version}`;
}
