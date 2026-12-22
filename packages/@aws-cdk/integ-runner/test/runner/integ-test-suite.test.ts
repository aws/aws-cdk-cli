import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { IntegTestSuite, LegacyIntegTestSuite, intersectTestCaseRegions } from '../../lib/runner/integ-test-suite';
import type { MockCdkMocks } from '../helpers';
import { MockCdkProvider } from '../helpers';

describe('Integration test cases', () => {
  let tmpDir: string;
  let testsFile: string;
  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'integ-test-suite-test-'));
    testsFile = path.join(tmpDir, 'integ.json');
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('basic manifest', () => {
    // GIVEN
    fs.writeFileSync(testsFile, JSON.stringify({
      version: 'v1.0.0',
      testCases: {
        test1: {
          stacks: [
            'test-stack',
          ],
        },
      },
    }));
    // WHEN
    const testCases = IntegTestSuite.fromPath(path.dirname(testsFile));

    // THEN
    expect(testCases.enableLookups).toEqual(false);
    expect(testCases.getStacksWithoutUpdateWorkflow().length).toEqual(0);
    expect(testCases.testSuite).toEqual({
      test1: {
        stacks: [
          'test-stack',
        ],
      },
    });
  });

  test('manifest with non defaults', () => {
    // GIVEN
    fs.writeFileSync(testsFile, JSON.stringify({
      version: 'v1.0.0',
      enableLookups: true,
      testCases: {
        test1: {
          stackUpdateWorkflow: false,
          diffAssets: true,
          allowDestroy: ['AWS::IAM::Role'],
          stacks: [
            'test-stack',
          ],
        },
      },
    }));
    // WHEN
    const testCases = IntegTestSuite.fromPath(path.dirname(testsFile));

    // THEN
    expect(testCases.enableLookups).toEqual(true);
    expect(testCases.getStacksWithoutUpdateWorkflow().length).toEqual(1);
    expect(testCases.testSuite).toEqual({
      test1: {
        stackUpdateWorkflow: false,
        diffAssets: true,
        allowDestroy: ['AWS::IAM::Role'],
        stacks: [
          'test-stack',
        ],
      },
    });
  });

  test('get options for stack', () => {
    // GIVEN
    fs.writeFileSync(testsFile, JSON.stringify({
      version: 'v1.0.0',
      enableLookups: true,
      testCases: {
        test1: {
          stackUpdateWorkflow: false,
          diffAssets: true,
          allowDestroy: ['AWS::IAM::Role'],
          stacks: [
            'test-stack1',
          ],
        },
        test2: {
          diffAssets: false,
          stacks: [
            'test-stack2',
          ],
        },
      },
    }));
    // WHEN
    const testCases = IntegTestSuite.fromPath(path.dirname(testsFile));

    // THEN
    expect(testCases.getOptionsForStack('test-stack1')).toEqual({
      diffAssets: true,
      regions: undefined,
      hooks: undefined,
      cdkCommandOptions: undefined,
      stackUpdateWorkflow: false,
      allowDestroy: ['AWS::IAM::Role'],
    });
    expect(testCases.getOptionsForStack('test-stack2')).toEqual({
      diffAssets: false,
      allowDestroy: undefined,
      regions: undefined,
      hooks: undefined,
      stackUpdateWorkflow: true,
      cdkCommandOptions: undefined,
    });
    expect(testCases.getOptionsForStack('test-stack-does-not-exist')).toBeUndefined();
  });
});

describe('Legacy Integration test cases', () => {
  let cdkMock: MockCdkProvider;
  let listMock: MockCdkMocks['list'];
  let tmpDir: string;
  let testsFile: string;
  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'integ-test-suite-test-'));
    testsFile = path.join(tmpDir, 'integ.test.js');
    cdkMock = new MockCdkProvider({ directory: 'test/test-data' });
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    jest.clearAllMocks();
    jest.resetAllMocks();
    jest.restoreAllMocks();
  });

  test('basic manifest', async () => {
    // GIVEN
    fs.writeFileSync(testsFile, '/// !cdk-integ test-stack');
    listMock = jest.fn().mockImplementation(() => {
      return ['stackabc'];
    });
    cdkMock.mockList(listMock);

    // WHEN
    const testCases = await LegacyIntegTestSuite.fromLegacy({
      cdk: cdkMock.cdk,
      testName: 'test',
      listOptions: {},
      integSourceFilePath: testsFile,
    });

    // THEN
    expect(listMock).not.toHaveBeenCalled();
    expect(testCases.enableLookups).toEqual(false);
    expect(testCases.getStacksWithoutUpdateWorkflow().length).toEqual(0);
    expect(testCases.testSuite).toEqual({
      test: {
        stackUpdateWorkflow: true,
        diffAssets: false,
        stacks: [
          'test-stack',
        ],
      },
    });
  });

  test('manifest with pragma', async () => {
    // GIVEN
    fs.writeFileSync(testsFile, '/// !cdk-integ test-stack pragma:enable-lookups pragma:disable-update-workflow pragma:include-assets-hashes');
    listMock = jest.fn().mockImplementation(() => {
      return ['stackabc'];
    });
    cdkMock.mockList(listMock);

    // WHEN
    const testCases = await LegacyIntegTestSuite.fromLegacy({
      cdk: cdkMock.cdk,
      testName: 'test',
      listOptions: {},
      integSourceFilePath: testsFile,
    });

    // THEN
    expect(listMock).not.toHaveBeenCalled();
    expect(testCases.enableLookups).toEqual(true);
    expect(testCases.getStacksWithoutUpdateWorkflow().length).toEqual(1);
    expect(testCases.testSuite).toEqual({
      test: {
        stackUpdateWorkflow: false,
        diffAssets: true,
        stacks: [
          'test-stack',
        ],
      },
    });
  });

  test('manifest with no pragma', async () => {
    // GIVEN
    fs.writeFileSync(testsFile, '');
    listMock = jest.fn().mockImplementation(() => {
      return ['stackabc'];
    });
    cdkMock.mockList(listMock);

    // WHEN
    const testCases = await LegacyIntegTestSuite.fromLegacy({
      cdk: cdkMock.cdk,
      testName: 'test',
      listOptions: {},
      integSourceFilePath: testsFile,
    });

    // THEN
    expect(listMock).toHaveBeenCalled();
    expect(testCases.enableLookups).toEqual(false);
    expect(testCases.getStacksWithoutUpdateWorkflow().length).toEqual(0);
    expect(testCases.testSuite).toEqual({
      test: {
        stackUpdateWorkflow: true,
        diffAssets: false,
        stacks: [
          'stackabc',
        ],
      },
    });
  });

  test('manifest with no pragma and multiple stack throws', async () => {
    // GIVEN
    fs.writeFileSync(testsFile, '');
    listMock = jest.fn().mockImplementation(() => {
      return ['stack1', 'stack2'];
    });
    cdkMock.mockList(listMock);

    // THEN
    await expect(() => LegacyIntegTestSuite.fromLegacy({
      cdk: cdkMock.cdk,
      testName: 'test',
      listOptions: {},
      integSourceFilePath: testsFile,
    })).rejects.toThrow();
  });

  test('can get context from pragma', () => {
    // GIVEN
    fs.writeFileSync(testsFile, '/// !cdk-integ test-stack pragma:set-context:@aws-cdk/core:newStyleStackSynthesis=true');

    // WHEN
    const context = LegacyIntegTestSuite.getPragmaContext(testsFile);

    // THEN
    expect(context).toEqual({
      '@aws-cdk/core:newStyleStackSynthesis': 'true',
    });
  });

  test('pragma context values can contain "="', () => {
    // GIVEN
    fs.writeFileSync(testsFile, '/// !cdk-integ test-stack pragma:set-context:my-context-key=a=b');

    // WHEN
    const context = LegacyIntegTestSuite.getPragmaContext(testsFile);

    // THEN
    expect(context).toEqual({
      'my-context-key': 'a=b',
    });
  });

  test('invalid pragma context throws', () => {
    // GIVEN
    fs.writeFileSync(testsFile, '/// !cdk-integ test-stack pragma:set-context:@aws-cdk/core:newStyleStackSynthesis true');

    // WHEN
    expect(() => {
      LegacyIntegTestSuite.getPragmaContext(testsFile);
    }).toThrow();
  });
});

describe('intersectTestCaseRegions', () => {
  test('returns undefined when no test case constrains regions', () => {
    expect(intersectTestCaseRegions({
      test1: { stacks: ['s1'] },
      test2: { stacks: ['s2'] },
    })).toBeUndefined();
  });

  test('returns undefined for an empty test suite', () => {
    expect(intersectTestCaseRegions({})).toBeUndefined();
  });

  test('returns the regions of the single constrained test case', () => {
    expect(intersectTestCaseRegions({
      test1: { stacks: ['s1'], regions: ['us-east-1', 'us-west-2'] },
    })).toEqual(['us-east-1', 'us-west-2']);
  });

  test('ignores test cases that declare no regions', () => {
    expect(intersectTestCaseRegions({
      test1: { stacks: ['s1'], regions: ['us-east-1', 'eu-west-1'] },
      test2: { stacks: ['s2'] },
    })).toEqual(['us-east-1', 'eu-west-1']);
  });

  test('intersects the allowlists of multiple constrained test cases', () => {
    expect(intersectTestCaseRegions({
      test1: { stacks: ['s1'], regions: ['us-east-1', 'eu-west-1'] },
      test2: { stacks: ['s2'], regions: ['eu-west-1', 'ap-south-1'] },
    })).toEqual(['eu-west-1']);
  });

  test('returns an empty array when constrained test cases have no region in common', () => {
    expect(intersectTestCaseRegions({
      test1: { stacks: ['s1'], regions: ['us-east-1'] },
      test2: { stacks: ['s2'], regions: ['eu-west-1'] },
    })).toEqual([]);
  });
});
