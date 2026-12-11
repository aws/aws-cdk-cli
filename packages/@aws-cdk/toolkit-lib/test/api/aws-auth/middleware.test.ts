import { Readable } from 'stream';
import { type CloudFormationClientConfig, CloudFormationClient, CloudFormationServiceException, ListStacksCommand } from '@aws-sdk/client-cloudformation';
import { STSServiceException } from '@aws-sdk/client-sts';
import { ConfiguredRetryStrategy } from '@smithy/util-retry';
import { applyMiddleware } from '../../../lib/api/aws-auth/middleware';

/**
 * A CloudFormation client whose every request fails with the given error
 */
function failingClient(code: string, message: string, credentials: CloudFormationClientConfig['credentials'] = async () => ({ accessKeyId: 'a', secretAccessKey: 's' })) {
  const body = `<ErrorResponse><Error><Type>Sender</Type><Code>${code}</Code><Message>${message}</Message></Error><RequestId>1</RequestId></ErrorResponse>`;
  return applyMiddleware(new CloudFormationClient({
    region: 'us-east-1',
    credentials,
    retryStrategy: new ConfiguredRetryStrategy(3, () => 0),
    requestHandler: {
      handle: async () => ({
        response: { statusCode: 400, headers: { 'content-type': 'text/xml' }, body: Readable.from([Buffer.from(body)]) },
      }),
    },
  }), CloudFormationServiceException);
}

test('names the API call in a throttling error, with the attempts of all retries', async () => {
  await expect(failingClient('Throttling', 'Rate exceeded').send(new ListStacksCommand({})))
    .rejects.toThrow(/^Rate exceeded \(CloudFormation\.ListStacks, 3 attempts, 0ms retry\)$/);
});

test('leaves other errors unchanged', async () => {
  // deploy-stack.ts compares this message exactly
  await expect(failingClient('ValidationError', 'No updates are to be performed.').send(new ListStacksCommand({})))
    .rejects.toThrow(/^No updates are to be performed\.$/);
});

test('leaves throttling errors from resolving credentials unchanged', async () => {
  // For example, a throttled STS AssumeRole when refreshing assumed role credentials
  const credentials = async () => {
    throw new STSServiceException({ name: 'Throttling', message: 'Rate exceeded', $fault: 'client', $metadata: { attempts: 3 } });
  };

  await expect(failingClient('Throttling', 'Rate exceeded', credentials).send(new ListStacksCommand({})))
    .rejects.toThrow(/^Rate exceeded$/);
});
