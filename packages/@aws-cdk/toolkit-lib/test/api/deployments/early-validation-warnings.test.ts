import { Deployments } from '../../../lib/api/deployments';
import { createDiffChangeSet } from '../../../lib/api/deployments/cfn-api';
import { testStack } from '../../_helpers/assembly';
import { FakeCloudFormation } from '../../_helpers/fake-aws/fake-cloudformation';
import { advanceTime } from '../../_helpers/fake-time';
import { mockCloudFormationClient, MockSdkProvider, restoreSdkMocksToDefault, setDefaultSTSMocks } from '../../_helpers/mock-sdk';
import { TestIoHost } from '../../_helpers/test-io-host';

jest.mock('../../../lib/api/deployments/checks', () => ({
  determineAllowCrossAccountAssetPublishing: jest.fn().mockResolvedValue(true),
}));

/**
 * Early validation warnings, from creating the change set through to what the user sees
 */

const STACK = testStack({
  stackName: 'warnstack',
  template: {
    Resources: {
      MyBucket: {
        Type: 'AWS::S3::Bucket',
        Metadata: { 'aws:cdk:path': 'warnstack/MyBucket/Resource' },
      },
    },
  },
});

const fakeCfn = new FakeCloudFormation();
let ioHost: TestIoHost;
let deployments: Deployments;

beforeEach(() => {
  fakeCfn.reset();
  restoreSdkMocksToDefault();
  setDefaultSTSMocks();
  fakeCfn.installUsingAwsMock(mockCloudFormationClient);
  ioHost = new TestIoHost();
  deployments = new Deployments({ sdkProvider: new MockSdkProvider(), ioHelper: ioHost.asHelper('deploy') });

  fakeCfn.overrideEarlyValidationWarnings = [{
    logicalId: 'MyBucket',
    resourceType: 'AWS::S3::Bucket',
    validationStatusReason: 'Bucket name may already be taken',
    validationPath: '/Resources/MyBucket',
  }];
  jest.useFakeTimers();
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

test('deploy reports early validation warnings, and deploys anyway', async () => {
  const result = await advanceTime(deployments.deployStack({
    stack: STACK,
    deploymentMethod: { method: 'change-set' },
  }));

  expect(result.type).toEqual('did-deploy-stack');
  const report = reportMessages();
  expect(report).toHaveLength(1);
  expect(report[0]).toContain('WARNING Bucket name may already be taken (CloudFormation)');
  expect(report[0]).toContain('warnstack/MyBucket/Resource');
});

test('diff does not report early validation warnings', async () => {
  await advanceTime(createDiffChangeSet(ioHost.asHelper('diff'), {
    deployments,
    stack: STACK,
    sdkProvider: new MockSdkProvider(),
    parameters: {},
    failOnError: true,
    uuid: 'uuid',
    deployedTemplate: {},
  }));

  expect(reportMessages()).toEqual([]);
  expect(ioHost.messages.map((m) => m.message).join('\n')).not.toContain('Bucket name may already be taken');
});

/**
 * The validation reports that went out to the user
 */
function reportMessages(): string[] {
  return ioHost.messages.filter((m) => m.code === 'CDK_TOOLKIT_E9600').map((m) => m.message);
}
