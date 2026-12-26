import * as os from 'os';
import * as path from 'path';
import * as fs from 'fs-extra';
import type { IRunnerSource, ITestCliSource, IPreparedRunnerSource } from './source';
import { npmInstall, npmQueryInstalledVersion } from '../npm';
import { addToShellPath, rimraf } from '../shell';

export class RunnerCliNpmSource implements IRunnerSource<ITestCliSource> {
  public readonly sourceDescription: string;

  constructor(private readonly packageName: string, private readonly range: string) {
    this.sourceDescription = `${this.range} (npm)`;
  }

  public async runnerPrepare(): Promise<IPreparedRunnerSource<ITestCliSource>> {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tmpcdk'));
    fs.mkdirSync(tempDir, { recursive: true });

    await npmInstall(tempDir, [`${this.packageName}@${this.range}`]);
    const installedVersion = await npmQueryInstalledVersion(this.packageName, tempDir);

    return {
      version: installedVersion,
      async dispose() {
        rimraf(tempDir);
      },
      serialize: () => {
        return [TestCliSource, [tempDir, this.range]];
      },
    };
  }
}

/**
 * A CLI installed under `<installRoot>/node_modules`, made available by adding its `.bin` directory to the `$PATH`.
 */
export class TestCliSource implements ITestCliSource {
  constructor(private readonly installRoot: string, private readonly range: string) {
  }

  public async makeCliAvailable() {
    addToShellPath(this.binDir());
  }

  public binDir() {
    return path.join(this.installRoot, 'node_modules', '.bin');
  }

  public requestedVersion() {
    return this.range;
  }
}

