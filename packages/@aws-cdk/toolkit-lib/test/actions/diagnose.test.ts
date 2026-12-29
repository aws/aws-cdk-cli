import { Diagnosis } from '../../lib/api/diagnosing/diagnosis';
import { CloudFormationStackDiagnoser } from '../../lib/api/diagnosing/stack-diagnoser';
import { Toolkit } from '../../lib/toolkit';
import { builderFixture, TestIoHost } from '../_helpers';
import { mockSdkProvider, restoreSdkMocksToDefault, setDefaultSTSMocks } from '../_helpers/mock-sdk';

let ioHost: TestIoHost;
let toolkit: Toolkit;

beforeEach(() => {
  jest.restoreAllMocks();
  restoreSdkMocksToDefault();
  setDefaultSTSMocks();
  ioHost = new TestIoHost('info', true);
  toolkit = new Toolkit({ ioHost, unstableFeatures: ['diagnose'] });
  mockSdkProvider();
});

test('diagnose collects warnings', async () => {
  const includeWarnings: Array<boolean | undefined> = [];
  jest.spyOn(CloudFormationStackDiagnoser.prototype, 'diagnoseFromFresh').mockImplementation(async function (this: CloudFormationStackDiagnoser) {
    includeWarnings.push((this as any).props.includeWarnings);
    return Diagnosis.noProblem();
  });

  const cx = await builderFixture(toolkit, 'stack-with-bucket');
  await toolkit.diagnose(cx);

  expect(includeWarnings).toEqual([true]);
});
