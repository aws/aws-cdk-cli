import child_process from 'child_process';
import builtinFs from 'fs';
import * as path from 'path';
import fs from 'fs-extra';
import { CdkTestApp, IntegTest } from '../../lib/runner';
import { DiagnosticReason } from '../../lib/workers/common';
import { MockCdkProvider } from '../helpers';

let cdkMock: MockCdkProvider;

const currentCwd = process.cwd();
beforeAll(() => {
  process.chdir(path.join(__dirname, '..', '..'));
});
afterAll(() => {
  process.chdir(currentCwd);
});

beforeEach(() => {
  cdkMock = new MockCdkProvider({ directory: 'test/test-data' });
  cdkMock.mockList(jest.fn().mockImplementation(() => ['stackabc']));

  jest.spyOn(child_process, 'spawnSync').mockImplementation();
  jest.spyOn(process.stderr, 'write').mockImplementation(() => {
    return true;
  });
  jest.spyOn(process.stdout, 'write').mockImplementation(() => {
    return true;
  });
  jest.spyOn(fs, 'moveSync').mockImplementation(() => {
    return true;
  });
  jest.spyOn(fs, 'removeSync').mockImplementation(() => {
    return true;
  });

  // fs-extra delegates to the built-in one, this also catches calls done directly
  jest.spyOn(builtinFs, 'writeFileSync').mockImplementation(() => {
    return true;
  });
  jest.spyOn(builtinFs, 'rmdirSync').mockImplementation(() => {
    return true;
  });
});

afterEach(() => {
  jest.clearAllMocks();
  jest.resetAllMocks();
  jest.restoreAllMocks();
});

describe('IntegTest runSnapshotTests', () => {
  test('does not bundle assets if no test case compares asset hashes', async () => {
    // WHEN
    await cdkMock.snapshotTest('xxxxx.test-with-snapshot-assets.js', 'xxxxx.test-with-snapshot-assets.js.snapshot');

    // THEN
    expect(cdkMock.mocks.synth).toHaveBeenCalledTimes(1);
    expect(cdkMock.mocks.synth).toHaveBeenCalledWith(expect.objectContaining({ bundling: false }));
  });

  test('synthesizes again with bundling if the snapshot without bundling has differences', async () => {
    // WHEN: the golden snapshot does not compare asset hashes, and the actual snapshot differs
    const results = await cdkMock.snapshotTest('xxxxx.test-with-nested-stack.js', 'xxxxx.test-with-nested-stack-changed.js.snapshot');

    // THEN: the differences are confirmed with bundling before they are reported
    expect(results.diagnostics.length).toBeGreaterThan(0);
    expect(cdkMock.mocks.synth).toHaveBeenCalledTimes(2);
    expect(cdkMock.mocks.synth).toHaveBeenNthCalledWith(1, expect.objectContaining({ bundling: false }));
    expect(cdkMock.mocks.synth).toHaveBeenNthCalledWith(2, expect.objectContaining({ bundling: true }));
  });

  test('synthesizes once with bundling if the snapshot compares asset hashes', async () => {
    // WHEN
    await cdkMock.snapshotTest('xxxxx.test-with-snapshot.js', 'xxxxx.test-with-snapshot.js.snapshot');

    // THEN
    expect(cdkMock.mocks.synth).toHaveBeenCalledTimes(1);
    expect(cdkMock.mocks.synth).toHaveBeenCalledWith(expect.objectContaining({ bundling: true }));
  });

  test('synthesizes again with bundling if the app starts comparing asset hashes', async () => {
    // WHEN: the golden snapshot does not compare asset hashes, but the actual app does
    await cdkMock.snapshotTest('xxxxx.test-with-snapshot-assets.js', 'xxxxx.test-with-snapshot.js.snapshot');

    // THEN
    expect(cdkMock.mocks.synth).toHaveBeenCalledTimes(2);
    expect(cdkMock.mocks.synth).toHaveBeenNthCalledWith(1, expect.objectContaining({ bundling: false }));
    expect(cdkMock.mocks.synth).toHaveBeenNthCalledWith(2, expect.objectContaining({ bundling: true }));
  });

  test('with defaults no diff', async () => {
    // WHEN
    const results = await cdkMock.snapshotTest('xxxxx.test-with-snapshot.js', 'xxxxx.test-with-snapshot.js.snapshot');

    // THEN
    expect(results.diagnostics).toEqual([]);
  });

  test('new stack in actual', async () => {
    // WHEN
    const results = await cdkMock.snapshotTest('xxxxx.test-with-snapshot.js');

    // THEN
    expect(results.diagnostics).toEqual(expect.arrayContaining([expect.objectContaining({
      reason: DiagnosticReason.SNAPSHOT_FAILED,
      testName: 'xxxxx.test-with-snapshot',
      message: 'new-test-stack does not exist in snapshot, but does in actual',
    })]));
  });

  test('with defaults and diff', async () => {
    // WHEN
    const results = await cdkMock.snapshotTest('xxxxx.test-with-snapshot.js', 'xxxxx.test-with-snapshot-diff.js.snapshot');

    // THEN
    expect(results.diagnostics).toEqual([
      expect.objectContaining({
        reason: DiagnosticReason.SNAPSHOT_FAILED,
        testName: 'xxxxx.test-with-snapshot',
        message: expect.stringContaining('foobar'),
        config: { diffAssets: true },
      }),
    ]);
    expect(results.destructiveChanges).not.toEqual([{
      impact: 'WILL_DESTROY',
      logicalId: 'MyFunction1ServiceRole9852B06B',
      stackName: 'test-stack',
    }]);
    expect(results.destructiveChanges).toEqual([{
      impact: 'WILL_DESTROY',
      logicalId: 'MyLambdaFuncServiceRoleDefaultPolicyBEB0E748',
      stackName: 'test-stack',
    }]);
  });

  test('dont diff new asset hashes', async () => {
    // WHEN
    const results = await cdkMock.snapshotTest('xxxxx.test-with-new-assets-diff.js', 'cdk-integ.out.xxxxx.test-with-new-assets.js.snapshot');

    // THEN
    expect(results.diagnostics).toEqual([]);
  });

  test('diff new asset hashes', async () => {
    // WHEN
    const results = await cdkMock.snapshotTest('xxxxx.test-with-new-assets.js', 'cdk-integ.out.xxxxx.test-with-new-assets-diff.js.snapshot');

    // THEN
    expect(results.diagnostics).toEqual(expect.arrayContaining([expect.objectContaining({
      reason: DiagnosticReason.SNAPSHOT_FAILED,
      testName: 'xxxxx.test-with-new-assets',
      message: expect.stringContaining('S3Key'),
      config: { diffAssets: true },
    }),
    expect.objectContaining({
      reason: DiagnosticReason.SNAPSHOT_FAILED,
      testName: 'xxxxx.test-with-new-assets',
      message: expect.stringContaining('TemplateURL'),
      config: { diffAssets: true },
    })]));
  });

  describe('Nested Stacks', () => {
    test('it will compare snapshots for nested stacks', async () => {
      // WHEN
      const results = await cdkMock.snapshotTest('xxxxx.test-with-nested-stack.js', 'xxxxx.test-with-nested-stack-changed.js.snapshot');

      // THEN
      expect(results.diagnostics).toEqual(expect.arrayContaining([expect.objectContaining({
        reason: DiagnosticReason.SNAPSHOT_FAILED,
        testName: 'xxxxx.test-with-nested-stack',
        stackName: expect.stringContaining('teststacknested'),
        message: expect.stringContaining('AWS::SNS::Topic'),
        config: { diffAssets: false },
      })]));
    });

    test('it will diff assets for nested stacks', async () => {
      // WHEN
      const results = await cdkMock.snapshotTest('xxxxx.test-with-nested-stack.js', 'xxxxx.test-with-asset-in-nested-stack.js.snapshot');

      // THEN
      expect(results.diagnostics).toEqual(expect.arrayContaining([expect.objectContaining({
        reason: DiagnosticReason.SNAPSHOT_FAILED,
        testName: 'xxxxx.test-with-nested-stack',
        stackName: expect.stringContaining('teststacknested'),
        message: expect.stringContaining('S3Key'),
        config: { diffAssets: true },
      })]));
    });
  });

  describe('Legacy parameter based assets ', () => {
    test('diff asset hashes', async () => {
      // WHEN
      const results = await cdkMock.snapshotTest('xxxxx.test-with-snapshot-assets.js', 'xxxxx.legacy-with-snapshot-assets-diff.js.snapshot');

      // THEN
      expect(results.diagnostics).toEqual(expect.arrayContaining([expect.objectContaining({
        reason: DiagnosticReason.SNAPSHOT_FAILED,
        testName: 'xxxxx.test-with-snapshot-assets',
        message: expect.stringContaining('Parameters'),
        config: { diffAssets: true },
      })]));
    });

    test('dont diff asset hashes', async () => {
      // WHEN
      const results = await cdkMock.snapshotTest('xxxxx.test-with-snapshot-assets-diff.js', 'xxxxx.test-with-snapshot-assets.js.snapshot');

      // THEN
      expect(results.diagnostics).toEqual([]);
    });
  });

  describe('Legacy Integ Tests', () => {
    test('determine test stack via pragma', async () => {
      // WHEN
      const test = await CdkTestApp.forComparison({
        cdk: cdkMock.cdk,
        test: new IntegTest({
          fileName: 'test/test-data/xxxxx.integ-test1.js',
          discoveryRoot: 'test',
        }),
        TESTING_forceReadLegacyTestSuite: true,
      });

      const suite = await test.loadExistingSuite();

      // THEN
      expect(suite?.testSuite).toEqual(expect.objectContaining({
        'xxxxx.integ-test1': {
          diffAssets: false,
          stackUpdateWorkflow: true,
          stacks: ['stack1'],
        },
      }));
      expect(cdkMock.mocks.list).toHaveBeenCalledTimes(0);
    });

    test('get stacks from list, no pragma', async () => {
      // WHEN
      const test = await CdkTestApp.forGoldenSnapshot({
        cdk: cdkMock.cdk,
        test: new IntegTest({
          fileName: 'test/test-data/xxxxx.integ-test2.js',
          discoveryRoot: 'test',
        }),
        TESTING_forceReadLegacyTestSuite: true,
      });

      const suite = await test.loadExistingSuite();

      // THEN
      expect(suite?.testSuite).toEqual(expect.objectContaining({
        'xxxxx.integ-test2': {
          diffAssets: false,
          stackUpdateWorkflow: true,
          stacks: ['stackabc'],
        },
      }));
    });
  });
});
