import * as path from 'path';
import eventually from '@aws-cdk-testing/cli-integ/lib/eventually';
import { RunnerCliNpmSource } from '@aws-cdk-testing/cli-integ/lib/package-sources/cli-npm-source';
import { RunnerCliRepoSource } from '@aws-cdk-testing/cli-integ/lib/package-sources/cli-repo-source';
import type { IPreparedRunnerSource, ITestCliSource } from '@aws-cdk-testing/cli-integ/lib/package-sources/source';
import { shell } from '@aws-cdk-testing/cli-integ/lib/shell';
import { INFRA_RETRY } from './aws-cdk-lib';
import type { PreparedCli } from './config';
import type { CliRole, CliSource } from './results';

const CLI_PACKAGE = 'aws-cdk';

/** What one of the CLI flag pairs asked for: an npm version or dist-tag, or a source */
export type CliRequest = { readonly version: string } | { readonly source: string };

export interface InstalledCli {
  readonly cli: PreparedCli;
  dispose(): Promise<void>;
}

/**
 * Install or locate a CLI, so it can be called by the absolute path of its entry point
 *
 * A source is a `.tgz` (installed into its own directory) or an aws-cdk-cli repo checkout.
 */
export async function prepareCli(role: CliRole, request: CliRequest): Promise<InstalledCli> {
  let source: CliSource;
  let location: string | undefined;
  let prepared: IPreparedRunnerSource<ITestCliSource>;

  if ('version' in request) {
    source = 'npm';
    prepared = await eventually(() => new RunnerCliNpmSource(CLI_PACKAGE, request.version).runnerPrepare(), INFRA_RETRY);
  } else if (request.source.endsWith('.tgz')) {
    source = 'tarball';
    location = path.resolve(request.source);
    prepared = await eventually(() => new RunnerCliNpmSource(CLI_PACKAGE, `file:${location}`).runnerPrepare(), INFRA_RETRY);
  } else {
    source = 'repo';
    location = path.resolve(request.source);
    prepared = await new RunnerCliRepoSource(CLI_PACKAGE, location).runnerPrepare();
  }

  const [Source, args] = prepared.serialize();
  let bin: string;
  // A build from source is version 0.0.0, so the build commit says what was measured
  let commit: string | undefined;
  try {
    bin = cdkBin(new Source(...args));
    commit = buildCommit(await shell([process.execPath, bin, '--version'], { show: 'error', captureStderr: false }));
  } catch (e) {
    await prepared.dispose();
    throw e;
  }
  return {
    cli: { role, version: prepared.version, source, ...(location ? { location } : {}), ...(commit ? { commit } : {}), cdkBin: bin },
    dispose: () => prepared.dispose(),
  };
}

/** The CLI's entry point */
export function cdkBin(source: ITestCliSource): string {
  const binDir = source.binDir?.();
  if (binDir === undefined) {
    throw new Error(`${source.constructor.name} does not implement binDir(), which the benchmark needs to run the CLI by its path`);
  }
  return path.join(binDir, 'cdk');
}

/** `cdk --version` prints `<version> (build <commit>)` */
export function buildCommit(versionOutput: string): string | undefined {
  return versionOutput.match(/\(build ([0-9a-f]+)\)/)?.[1];
}
