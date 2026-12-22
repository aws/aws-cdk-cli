import type { CloudFormationStackArtifact } from '@aws-cdk/cloud-assembly-api';
import { DescribeStackEventsCommand } from '@aws-sdk/client-cloudformation';
import * as cfnApi from '../../../lib/api/deployments/cfn-api';
import { deployStack, destroyStack } from '../../../lib/api/deployments/deploy-stack';
import type { DeployStackOptions as DeployStackApiOptions } from '../../../lib/api/deployments/deploy-stack';
import { CloudFormationStackDiagnoser } from '../../../lib/api/diagnosing/stack-diagnoser';
import { NoBootstrapStackEnvironmentResources } from '../../../lib/api/environment';
import { StackArtifactSourceTracer } from '../../../lib/api/source-tracing/private/stack-source-tracing';
import { StackActivityMonitor } from '../../../lib/api/stack-events';
import { testStack } from '../../_helpers/assembly';
import { FakeCloudFormation } from '../../_helpers/fake-aws/fake-cloudformation';
import { advanceTime } from '../../_helpers/fake-time';
import {
  mockCloudFormationClient,
  mockResolvedEnvironment,
  MockSdk,
  MockSdkProvider,
  restoreSdkMocksToDefault,
} from '../../_helpers/mock-sdk';
import { TestIoHost } from '../../_helpers/test-io-host';

jest.mock('../../../lib/api/stack-events', () => {
  const actual = jest.requireActual('../../../lib/api/stack-events');
  return {
    ...actual,
    StackActivityMonitor: jest.fn().mockImplementation((props) => new actual.StackActivityMonitor(props)),
  };
});

jest.mock('../../../lib/api/deployments/checks', () => ({
  determineAllowCrossAccountAssetPublishing: jest.fn().mockResolvedValue(true),
}));

jest.mock('../../../lib/api/deployments/cfn-api', () => {
  const actual = jest.requireActual('../../../lib/api/deployments/cfn-api');
  return {
    ...actual,
    waitForStackDeploy: jest.fn(actual.waitForStackDeploy),
    waitForStackDelete: jest.fn(actual.waitForStackDelete),
  };
});

const ioHost = new TestIoHost();
const ioHelper = ioHost.asHelper('deploy');

const FAKE_STACK = testStack({
  stackName: 'withouterrors',
  template: {
    Resources: {
      MyResource: {
        Type: 'Test::Resource::Type',
        Properties: {
          Bar: 'Bar',
        },
      },
    },
  },
});

let sdk: MockSdk;
let sdkProvider: MockSdkProvider;
const fakeCfn = new FakeCloudFormation();

beforeEach(() => {
  fakeCfn.reset();

  sdkProvider = new MockSdkProvider();
  sdk = new MockSdk();
  sdk.getUrlSuffix = () => Promise.resolve('amazonaws.com');
  (StackActivityMonitor as unknown as jest.Mock).mockClear();
  (cfnApi.waitForStackDeploy as jest.Mock).mockClear();
  (cfnApi.waitForStackDelete as jest.Mock).mockClear();

  restoreSdkMocksToDefault();
  fakeCfn.installUsingAwsMock(mockCloudFormationClient);

  jest.useFakeTimers();
});

afterEach(() => {
  jest.useRealTimers();
});

function standardDeployStackArguments(stack: CloudFormationStackArtifact = FAKE_STACK): DeployStackApiOptions {
  const resolvedEnvironment = mockResolvedEnvironment();
  return {
    stack,
    sdk,
    sdkProvider,
    resolvedEnvironment,
    envResources: new NoBootstrapStackEnvironmentResources(resolvedEnvironment, sdk, ioHelper),
    diagnoser: new CloudFormationStackDiagnoser({
      sdk,
      sourceTracer: new StackArtifactSourceTracer(stack),
      ioHelper,
      topLevelStackHierarchicalId: stack.hierarchicalId,
    }),
  };
}

function monitorConstructorProps() {
  const calls = (StackActivityMonitor as unknown as jest.Mock).mock.calls;
  expect(calls.length).toBeGreaterThan(0);
  return calls[0][0];
}

describe('deployStack', () => {
  test('passes stackEventPollingInterval to the StackActivityMonitor', async () => {
    // WHEN
    await advanceTime(deployStack({
      ...standardDeployStackArguments(),
      deploymentMethod: { method: 'direct' },
      stackEventPollingInterval: 10_000,
    }, ioHelper));

    // THEN
    expect(monitorConstructorProps()).toEqual(expect.objectContaining({
      pollingInterval: 10_000,
    }));
  });

  test('monitor polls stack events every 2 seconds when stackEventPollingInterval is not set', async () => {
    // WHEN
    await advanceTime(deployStack({
      ...standardDeployStackArguments(),
      deploymentMethod: { method: 'direct' },
    }, ioHelper));

    // THEN
    expect(monitorConstructorProps().pollingInterval).toBeUndefined();

    // A monitor built with the same props polls DescribeStackEvents 2 seconds after it starts
    const monitor = await new StackActivityMonitor(monitorConstructorProps()).start();
    const pollsAtStart = mockCloudFormationClient.commandCalls(DescribeStackEventsCommand).length;
    await jest.advanceTimersByTimeAsync(1_999);
    expect(mockCloudFormationClient.commandCalls(DescribeStackEventsCommand)).toHaveLength(pollsAtStart);
    await jest.advanceTimersByTimeAsync(1);
    expect(mockCloudFormationClient.commandCalls(DescribeStackEventsCommand)).toHaveLength(pollsAtStart + 1);
    await monitor.stop();
  });

  test('passes stackEventPollingInterval to waitForStackDeploy as the stabilization interval', async () => {
    // WHEN
    await advanceTime(deployStack({
      ...standardDeployStackArguments(),
      deploymentMethod: { method: 'direct' },
      stackEventPollingInterval: 10_000,
    }, ioHelper));

    // THEN
    expect(cfnApi.waitForStackDeploy).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.anything(),
      10_000,
    );
  });
});

describe('destroyStack', () => {
  test('passes stackEventPollingInterval to the StackActivityMonitor', async () => {
    // GIVEN
    fakeCfn.createStackSync({ StackName: 'withouterrors' });

    // WHEN
    await advanceTime(destroyStack({
      stack: FAKE_STACK,
      sdk,
      stackEventPollingInterval: 10_000,
    }, ioHelper));

    // THEN
    expect(monitorConstructorProps()).toEqual(expect.objectContaining({
      pollingInterval: 10_000,
    }));
  });

  test('passes no pollingInterval to the StackActivityMonitor when stackEventPollingInterval is not set', async () => {
    // GIVEN
    fakeCfn.createStackSync({ StackName: 'withouterrors' });

    // WHEN
    await advanceTime(destroyStack({
      stack: FAKE_STACK,
      sdk,
    }, ioHelper));

    // THEN
    // The monitor's own 2 second default applies, see the deployStack test above
    expect(monitorConstructorProps().pollingInterval).toBeUndefined();
  });

  test('passes stackEventPollingInterval to waitForStackDelete as the stabilization interval', async () => {
    // GIVEN
    fakeCfn.createStackSync({ StackName: 'withouterrors' });

    // WHEN
    await advanceTime(destroyStack({
      stack: FAKE_STACK,
      sdk,
      stackEventPollingInterval: 10_000,
    }, ioHelper));

    // THEN
    expect(cfnApi.waitForStackDelete).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.anything(),
      10_000,
    );
  });
});
