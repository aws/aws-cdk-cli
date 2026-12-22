// eslint-disable-next-line no-restricted-imports -- cli-integ is a test harness that spawns processes to exercise the CLI as a user would; it is test infrastructure, not shipped runtime.
import { spawnSync } from 'child_process';
import * as semver from 'semver';
import { shell } from './shell';

const MINIMUM_VERSION = '3.9';

/**
 * `npm view <spec> <fields...> --json`, parsed
 *
 * A spec that matches several versions gives an array with one entry per version. npm unwraps each
 * entry with a single field to that field's value, and the array itself when it has one entry.
 */
export async function npmView(spec: string, fields: string[]): Promise<unknown> {
  return JSON.parse(await shell(['node', require.resolve('npm'), '--silent', 'view', spec, ...fields, '--json'], {
    show: 'error',
    captureStderr: false,
  }));
}

export async function npmMostRecentMatching(packageName: string, range: string) {
  const output = await npmView(`${packageName}@${range}`, ['version']);

  if (typeof output === 'string') {
    return output;
  }
  if (!Array.isArray(output)) {
    throw new Error(`Expected array from npm, got: ${JSON.stringify(output)}`);
  }
  if (output.length === 0) {
    throw new Error(`Found no package matching ${packageName}@${range}`);
  }

  // Otherwise an array that may or may not be sorted. Sort it then get the top one.
  output.sort((a: string, b: string) => semver.compare(a, b));
  return output[output.length - 1];
}

/**
 * Install packages into `<dir>/node_modules`, with the npm this package depends on
 */
export async function npmInstall(dir: string, packages: string[]) {
  // Without --prefix, npm installs into the nearest parent directory that has a package.json or node_modules
  await shell(['node', require.resolve('npm'), 'install', '--prefix', dir, ...packages], {
    cwd: dir,
    show: 'error',
    outputs: [process.stderr],
  });
}

export async function npmQueryInstalledVersion(packageName: string, dir: string) {
  const reportStr = await shell(['node', require.resolve('npm'), 'list', '--json', '--depth', '0', packageName], {
    cwd: dir,
    show: 'error',
    captureStderr: false,
    outputs: [process.stderr],
  });
  const report = JSON.parse(reportStr);
  return report.dependencies[packageName].version;
}

/**
 * Use NPM preinstalled on the machine to look up a list of TypeScript versions
 */
export function typescriptVersionsSync(): string[] {
  // Invoke npm through Node: on Windows `npm` is a `.cmd` file, which spawnSync cannot execute directly
  const { stdout } = spawnSync(process.execPath, [require.resolve('npm'), '--silent', 'view', `typescript@>=${MINIMUM_VERSION}`, 'version', '--json'], { encoding: 'utf-8' });

  const versions: string[] = JSON.parse(stdout);
  return Array.from(new Set(versions.map(v => v.split('.').slice(0, 2).join('.'))));
}

/**
 * Use NPM preinstalled on the machine to query publish times of versions
 */
export function typescriptVersionsYoungerThanDaysSync(days: number, versions: string[]): string[] {
  const { stdout } = spawnSync(process.execPath, [require.resolve('npm'), '--silent', 'view', 'typescript', 'time', '--json'], { encoding: 'utf-8' });
  const versionTsMap: Record<string, string> = JSON.parse(stdout);

  const cutoffDate = new Date(Date.now() - (days * 24 * 3600 * 1000));
  const cutoffDateS = cutoffDate.toISOString();

  const recentVersions = Object.entries(versionTsMap)
    .filter(([_, dateS]) => dateS > cutoffDateS)
    .map(([v]) => v);

  // Input versions are of the form 3.9, 5.2, etc.
  // Actual versions are of the form `3.9.15`, `5.3.0-dev.20511311`.
  // Return only 2-digit versions for which there is a non-prerelease version in the set of recentVersions
  // So a 2-digit versions that is followed by `.<digits>` until the end of the string.
  return versions.filter((twoV) => {
    const re = new RegExp(`^${reQuote(twoV)}\\.\\d+$`);
    return recentVersions.some(fullV => fullV.match(re));
  });
}

function reQuote(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
