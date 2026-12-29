// We need to mock the chokidar library, used by 'cdk watch'
// This needs to happen ABOVE the import statements due to quirks with how jest works
// Apparently, they hoist jest.mock commands just below the import statements so we
// need to make sure that the constants they access are initialized before the imports.
const mockChokidarWatcherOn = jest.fn();
const mockChokidarWatcherClose = jest.fn();
const fakeChokidarWatcher = {
  on: mockChokidarWatcherOn,
  close: mockChokidarWatcherClose,
// eslint-disable-next-line @typescript-eslint/consistent-type-imports
} satisfies Partial<ReturnType<typeof import('chokidar')['watch']>>;
const fakeChokidarWatcherOn = {
  get readyCallback(): () => Promise<void> {
    expect(mockChokidarWatcherOn.mock.calls.length).toBeGreaterThanOrEqual(1);
    // The call to the first 'watcher.on()' in the production code is the one we actually want here.
    // This is a pretty fragile, but at least with this helper class,
    // we would have to change it only in one place if it ever breaks
    const firstCall = mockChokidarWatcherOn.mock.calls[0];
    // let's make sure the first argument is the 'ready' event,
    // just to be double safe
    expect(firstCall[0]).toBe('ready');
    // the second argument is the callback
    return firstCall[1];
  },

  get fileEventCallback(): (
  event: 'add' | 'addDir' | 'change' | 'unlink' | 'unlinkDir',
  path: string,
  ) => Promise<void> {
    expect(mockChokidarWatcherOn.mock.calls.length).toBeGreaterThanOrEqual(2);
    const secondCall = mockChokidarWatcherOn.mock.calls[1];
    // let's make sure the first argument is not the 'ready' event,
    // just to be double safe
    expect(secondCall[0]).not.toBe('ready');
    // the second argument is the callback
    return secondCall[1];
  },
};

const mockChokidarWatch = jest.fn();
jest.mock('chokidar', () => ({
  watch: mockChokidarWatch,
}));

import type { Stats } from 'node:fs';
import * as path from 'node:path';
import type { DeploymentMethod } from '../../lib/actions/deploy';
import { Toolkit } from '../../lib/toolkit';
import { builderFixture, disposableCloudAssemblySource, TestIoHost } from '../_helpers';

// Chokidar v4 invokes the `ignored` callback with the file system stats of the
// entry being considered, which the matcher uses to distinguish files from
// directories.
const FILE = { isFile: () => true, isDirectory: () => false } as unknown as Stats;
const DIR = { isFile: () => false, isDirectory: () => true } as unknown as Stats;

const ioHost = new TestIoHost();
const toolkit = new Toolkit({ ioHost });
const deploySpy = jest.spyOn(toolkit as any, '_deploy').mockResolvedValue({});

beforeEach(() => {
  ioHost.notifySpy.mockClear();
  ioHost.requestSpy.mockClear();
  jest.clearAllMocks();

  mockChokidarWatch.mockReturnValue(fakeChokidarWatcher);
  // on() in chokidar's Watcher returns 'this'
  mockChokidarWatcherOn.mockReturnValue(fakeChokidarWatcher);
});

describe('watch', () => {
  test.each(['initial deployment', 'file change'])('reports errors from %s and deploys again on the next change', async (failureOn) => {
    const cx = await builderFixture(toolkit, 'stack-with-role');
    const watcher = await toolkit.watch(cx, { include: [] });

    try {
      if (failureOn === 'file change') {
        await fakeChokidarWatcherOn.readyCallback();
      }
      deploySpy.mockRejectedValueOnce(new Error('deployment failed'));

      if (failureOn === 'initial deployment') {
        await fakeChokidarWatcherOn.readyCallback();
      } else {
        await fakeChokidarWatcherOn.fileEventCallback('change', 'app.ts');
      }

      expect(ioHost.notifySpy.mock.calls.map(([message]) => message).filter(message => message.level === 'error')).toEqual([
        expect.objectContaining({ action: 'watch', message: expect.stringContaining('deployment failed') }),
      ]);

      const deploymentsAfterFailure = deploySpy.mock.calls.length;
      await fakeChokidarWatcherOn.fileEventCallback('change', 'app.ts');
      expect(deploySpy).toHaveBeenCalledTimes(deploymentsAfterFailure + 1);
      expect(ioHost.notifySpy.mock.calls.filter(([message]) => message.level === 'error')).toHaveLength(1);
    } finally {
      await watcher.dispose();
    }
  });

  test('observes cwd as default rootdir', async () => {
    // WHEN
    const cx = await builderFixture(toolkit, 'stack-with-role');
    ioHost.level = 'debug';
    await toolkit.watch(cx, {
      include: [],
    });

    // THEN
    expect(ioHost.notifySpy).toHaveBeenCalledWith(expect.objectContaining({
      action: 'watch',
      level: 'debug',
      message: expect.stringContaining(`root directory used for 'watch' is: ${process.cwd()}`),
    }));
  });

  test('dot files, dot directories, node_modules by default', async () => {
    // WHEN
    const cx = await builderFixture(toolkit, 'stack-with-role');
    ioHost.level = 'debug';
    await toolkit.watch(cx, {
      exclude: [],
    });

    // THEN
    expect(ioHost.notifySpy).toHaveBeenCalledWith(expect.objectContaining({
      action: 'watch',
      level: 'debug',
      code: 'CDK_TOOLKIT_I5310',
      message: expect.stringContaining('\'exclude\' patterns for \'watch\': [".*","**/.*","**/.*/**","**/node_modules/**"]'),
    }));
  });

  test('ignores outdir when under the watch dir', async () => {
    // WHEN
    const cx = await builderFixture(toolkit, 'stack-with-role');
    const assembly = await toolkit.synth(cx);
    const outdir = (await assembly.produce()).cloudAssembly.directory;
    const watchDir = path.normalize(outdir + path.sep + '..');

    ioHost.level = 'debug';
    await toolkit.watch(assembly, {
      watchDir,
      exclude: [],
    });

    // THEN
    expect(ioHost.notifySpy).toHaveBeenCalledWith(expect.objectContaining({
      action: 'watch',
      level: 'debug',
      code: 'CDK_TOOLKIT_I5310',
      message: expect.stringContaining(`'exclude' patterns for 'watch': ["${path.basename(outdir)}/**",".*","**/.*","**/.*/**","**/node_modules/**"]`),
    }));
  });

  test('can include specific files', async () => {
    // WHEN
    const cx = await builderFixture(toolkit, 'stack-with-role');
    ioHost.level = 'debug';
    await toolkit.watch(cx, {
      include: ['index.ts'],
    });

    // THEN
    expect(ioHost.notifySpy).toHaveBeenCalledWith(expect.objectContaining({
      action: 'watch',
      level: 'debug',
      message: expect.stringContaining('\'include\' patterns for \'watch\': ["index.ts"]'),
    }));
  });

  test('can exclude specific files', async () => {
    // WHEN
    const cx = await builderFixture(toolkit, 'stack-with-role');
    ioHost.level = 'debug';
    await toolkit.watch(cx, {
      exclude: ['index.ts'],
    });

    // THEN
    expect(ioHost.notifySpy).toHaveBeenCalledWith(expect.objectContaining({
      action: 'watch',
      level: 'debug',
      message: expect.stringContaining('\'exclude\' patterns for \'watch\': ["index.ts"'),
    }));
  });

  test('can trace logs', async () => {
    // GIVEN
    const cx = await builderFixture(toolkit, 'stack-with-role');
    ioHost.level = 'debug';
    const watcher = await toolkit.watch(cx, {
      include: [],
      traceLogs: true,
    });

    // WHEN
    await fakeChokidarWatcherOn.readyCallback();

    // THEN
    expect(deploySpy).toHaveBeenCalledWith(expect.anything(), 'watch', expect.anything(), expect.objectContaining({
      cloudWatchLogMonitor: expect.anything(), // Not undefined
    }));

    const logMonitorSpy = jest.spyOn((deploySpy.mock.calls[0]?.[3] as any).cloudWatchLogMonitor, 'deactivate');

    // Deactivate the watcher and cloudWatchLogMonitor that we created, otherwise the tests won't exit
    await watcher.dispose();

    // ensure the log monitor has been closed
    expect(logMonitorSpy).toHaveBeenCalled();
  });

  test('watch returns an object that can be used to stop the watch', async () => {
    const cx = await builderFixture(toolkit, 'stack-with-role');

    const watcher = await toolkit.watch(cx, { include: [] });

    expect(mockChokidarWatcherClose).not.toHaveBeenCalled();

    // eslint-disable-next-line @cdklabs/promiseall-no-unbounded-parallelism
    await Promise.all([
      watcher.waitForEnd(),
      watcher.dispose(),
    ]);

    expect(mockChokidarWatcherClose).toHaveBeenCalled();
  });

  describe.each<[DeploymentMethod, string]>([
    [{ method: 'hotswap', fallback: { method: 'change-set' } }, 'on'],
    [{ method: 'hotswap' }, 'on'],
    [{ method: 'change-set' }, 'off'],
  ])('%p mode', (deploymentMethod, userAgent) => {
    test('passes through the correct hotswap mode to deployStack()', async () => {
      // GIVEN
      const cx = await builderFixture(toolkit, 'stack-with-role');
      ioHost.level = 'warn';
      await toolkit.watch(cx, {
        include: [],
        deploymentMethod,
      });

      // WHEN
      await fakeChokidarWatcherOn.readyCallback();

      // THEN
      expect(deploySpy).toHaveBeenCalledWith(expect.anything(), 'watch', expect.anything(), expect.objectContaining({
        deploymentMethod: deploymentMethod,
        userAgentMetadata: [{ key: 'watch', value: `hotswap-${userAgent}` }],
      }));
    });
  });

  test('defaults hotswap to hotswap only deployment', async () => {
    // WHEN
    const cx = await builderFixture(toolkit, 'stack-with-role');
    ioHost.level = 'warn';
    await toolkit.watch(cx, {
      include: [],
      deploymentMethod: undefined,
    });

    await fakeChokidarWatcherOn.readyCallback();

    // THEN
    expect(deploySpy).toHaveBeenCalledWith(expect.anything(), 'watch', expect.anything(), expect.objectContaining({
      deploymentMethod: { method: 'hotswap' },
      userAgentMetadata: [{ key: 'watch', value: 'hotswap-on' }],
    }));
  });

  test('action disposes of assembly produced by source', async () => {
    // GIVEN
    const [assemblySource, mockDispose, realDispose] = await disposableCloudAssemblySource(toolkit);

    // WHEN
    const watcher = await toolkit.watch(assemblySource, {
      include: [],
      deploymentMethod: undefined,
    });
    await watcher.dispose();

    // THEN
    expect(mockDispose).toHaveBeenCalled();
    await realDispose();
  });

  test('will use sensible defaults for include and exclude if not specified', async () => {
    // WHEN
    const cx = await builderFixture(toolkit, 'stack-with-role');
    ioHost.level = 'debug';
    await toolkit.watch(cx);

    // THEN
    expect(ioHost.notifySpy).toHaveBeenCalledWith(expect.objectContaining({
      action: 'watch',
      level: 'debug',
      message: expect.stringContaining('\'include\' patterns for \'watch\': ["**"]'),
    }));
    expect(ioHost.notifySpy).toHaveBeenCalledWith(expect.objectContaining({
      action: 'watch',
      level: 'debug',
      message: expect.stringContaining('\'exclude\' patterns for \'watch\': ["README.md",'),
    }));
  });
});

describe('watch re-synthesis', () => {
  test('deploys only the latest assembly when a change arrives during synthesis', async () => {
    const cx = await builderFixture(toolkit, 'stack-with-role');
    const produce = cx.produce.bind(cx);
    const produceSpy = jest.spyOn(cx, 'produce');
    const watcher = await toolkit.watchDeploy(cx);

    try {
      await fakeChokidarWatcherOn.readyCallback();
      deploySpy.mockClear();
      produceSpy.mockImplementationOnce(async (options) => {
        await fakeChokidarWatcherOn.fileEventCallback('change', 'latest.ts');
        return produce(options);
      });

      await fakeChokidarWatcherOn.fileEventCallback('change', 'app.ts');

      expect(produceSpy).toHaveBeenCalledTimes(3); // startup, stale, latest
      const latest = await produceSpy.mock.results[2].value;
      expect(deploySpy).toHaveBeenCalledTimes(1);
      expect(deploySpy.mock.calls[0][0]).toHaveProperty('cloudAssembly', latest.cloudAssembly);
      expect(ioHost.notifySpy).toHaveBeenCalledWith(expect.objectContaining({
        action: 'watch',
        code: 'CDK_TOOLKIT_I5316',
        level: 'info',
      }));
    } finally {
      await watcher.dispose();
    }
  });

  test('re-produces the assembly on each file-change iteration', async () => {
    const cx = await builderFixture(toolkit, 'stack-with-role');
    const produceSpy = jest.spyOn(cx, 'produce');

    await toolkit.watch(cx, { include: [] });

    // Initial deployment (ready event)
    await fakeChokidarWatcherOn.readyCallback();
    const producesAfterReady = produceSpy.mock.calls.length;

    // Two file-change iterations
    await fakeChokidarWatcherOn.fileEventCallback('change', 'app.ts');
    await fakeChokidarWatcherOn.fileEventCallback('change', 'lib.ts');

    const producesTotal = produceSpy.mock.calls.length;

    // 3 deployments: the initial one (ready event) reuses the assembly
    // produced at watch startup (fresh by definition), while every
    // file-change iteration must re-produce so the changes are picked up.
    expect(deploySpy).toHaveBeenCalledTimes(3);
    expect(producesAfterReady).toBe(1); // startup produce, reused by the initial deployment
    expect(producesTotal).toBe(3); // startup + one per file-change iteration
  });
});

describe('watch chokidar configuration', () => {
  test('watches root directory (.) instead of glob patterns', async () => {
    // WHEN
    const cx = await builderFixture(toolkit, 'stack-with-role');
    await toolkit.watch(cx, {
      include: ['**/*.ts', 'src/**'],
    });

    // THEN
    expect(mockChokidarWatch).toHaveBeenCalledWith(
      ['.'], // Should watch root directory, not glob patterns
      expect.objectContaining({
        cwd: expect.any(String),
      }),
    );
  });

  test('passes ignored option as a function', async () => {
    // WHEN
    const cx = await builderFixture(toolkit, 'stack-with-role');
    await toolkit.watch(cx, {
      include: ['**/*.ts'],
      exclude: ['**/node_modules/**'],
    });

    // THEN
    expect(mockChokidarWatch).toHaveBeenCalledWith(
      ['.'],
      expect.objectContaining({
        ignored: expect.any(Function),
      }),
    );
  });

  test('watches files outside of the root directory, except for the outdir', async () => {
    // WHEN
    const cx = await builderFixture(toolkit, 'stack-with-role');
    const assembly = await toolkit.synth(cx);
    const outdir = (await assembly.produce()).cloudAssembly.directory;
    const parentDir = path.dirname(outdir);
    await toolkit.watch(assembly, {
      watchDir: path.join(parentDir, 'infra'),
      include: ['../**/*.json'],
    });

    // THEN
    expect(mockChokidarWatch).toHaveBeenCalledWith(['.', '..'], expect.anything());
    const ignoredFn = mockChokidarWatch.mock.calls[0][1].ignored as (path: string, stats?: Stats) => boolean;
    expect(ignoredFn(path.join(parentDir, 'shared', 'config.json'), FILE)).toBe(false);
    expect(ignoredFn(path.join(outdir, 'manifest.json'), FILE)).toBe(true);
  });

  test('ignored function filters files based on include patterns', async () => {
    // WHEN
    const cx = await builderFixture(toolkit, 'stack-with-role');
    await toolkit.watch(cx, {
      include: ['**/*.ts'],
      exclude: [],
    });

    // Get the ignored function that was passed to chokidar. Chokidar v4 invokes
    // it with the file system stats of the entry being considered.
    const ignoredFn = mockChokidarWatch.mock.calls[0][1].ignored as (path: string, stats?: Stats) => boolean;

    // THEN - .ts files should NOT be ignored
    expect(ignoredFn('file.ts', FILE)).toBe(false);
    expect(ignoredFn('src/file.ts', FILE)).toBe(false);

    // Non-.ts files should be ignored
    expect(ignoredFn('file.js', FILE)).toBe(true);
    expect(ignoredFn('file.json', FILE)).toBe(true);
  });

  test('ignored function filters files based on exclude patterns', async () => {
    // WHEN
    const cx = await builderFixture(toolkit, 'stack-with-role');
    await toolkit.watch(cx, {
      include: ['**'],
      exclude: ['**/node_modules/**', '**/*.test.ts'],
    });

    // Get the ignored function that was passed to chokidar
    const ignoredFn = mockChokidarWatch.mock.calls[0][1].ignored as (path: string, stats?: Stats) => boolean;

    // THEN - excluded files should be ignored
    expect(ignoredFn('node_modules/pkg/index.js', FILE)).toBe(true);
    expect(ignoredFn('src/file.test.ts', FILE)).toBe(true);

    // Non-excluded files should NOT be ignored
    expect(ignoredFn('src/file.ts', FILE)).toBe(false);
    expect(ignoredFn('lib/index.ts', FILE)).toBe(false);
  });

  test('ignored function applies default excludes', async () => {
    // WHEN
    const cx = await builderFixture(toolkit, 'stack-with-role');
    await toolkit.watch(cx, {
      include: ['**'],
      // No explicit excludes - should use defaults
    });

    // Get the ignored function that was passed to chokidar
    const ignoredFn = mockChokidarWatch.mock.calls[0][1].ignored as (path: string, stats?: Stats) => boolean;

    // THEN - default excludes should be applied
    expect(ignoredFn('node_modules/pkg/index.js', FILE)).toBe(true);
    expect(ignoredFn('.gitignore', FILE)).toBe(true);
    expect(ignoredFn('.git/config', FILE)).toBe(true);

    // Regular files should NOT be ignored
    expect(ignoredFn('src/file.ts', FILE)).toBe(false);
  });

  test('ignored function descends into ancestor directories of a user-supplied file glob', async () => {
    // Regression test for https://github.com/aws/aws-cdk-cli/issues/1647:
    // a glob like 'src/**/*.ts' must not cause chokidar to prune the 'src'
    // directory, or the nested .ts files are never discovered.
    const cx = await builderFixture(toolkit, 'stack-with-role');
    await toolkit.watch(cx, {
      include: ['src/**/*.ts'],
      exclude: [],
    });

    const ignoredFn = mockChokidarWatch.mock.calls[0][1].ignored as (path: string, stats?: Stats) => boolean;

    // Ancestor directories of the glob must be traversed, not pruned.
    expect(ignoredFn('src', DIR)).toBe(false);
    expect(ignoredFn('src/nested', DIR)).toBe(false);

    // Directories that cannot contain a match are pruned.
    expect(ignoredFn('lib', DIR)).toBe(true);

    // The matching files are watched; non-matching files are ignored.
    expect(ignoredFn('src/file.ts', FILE)).toBe(false);
    expect(ignoredFn('src/nested/file.ts', FILE)).toBe(false);
    expect(ignoredFn('src/file.js', FILE)).toBe(true);
  });
});
