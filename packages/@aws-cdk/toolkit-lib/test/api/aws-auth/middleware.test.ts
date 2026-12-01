import { throttlingErrorContextMiddleware } from '../../../lib/api/aws-auth/middleware';

const context = { clientName: 'CloudFormationClient', commandName: 'DescribeStacksCommand' };

function failingWith(error: Error) {
  return throttlingErrorContextMiddleware(() => Promise.reject(error), context)({});
}

test('names the API call in a throttling error', async () => {
  const error = Object.assign(new Error('Rate exceeded'), { name: 'Throttling', $metadata: { attempts: 7, totalRetryDelay: 41580 } });

  await expect(failingWith(error)).rejects.toThrow('Rate exceeded (CloudFormation.DescribeStacks, 7 attempts, 41580ms retry)');
});

test('leaves other errors unchanged', async () => {
  // deploy-stack.ts compares this message exactly
  const error = Object.assign(new Error('No updates are to be performed.'), { name: 'ValidationError', $metadata: { attempts: 1 } });

  await expect(failingWith(error)).rejects.toThrow(/^No updates are to be performed\.$/);
});
