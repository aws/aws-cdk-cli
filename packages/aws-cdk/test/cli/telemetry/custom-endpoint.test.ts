import { guessCustomEndpoint } from '../../../lib/cli/telemetry/custom-endpoint';

describe('guessCustomEndpoint', () => {
  test.each([
    ['https://127.0.0.1:9297', 'emulator'],
    ['https://127.0.0.1:4566', 'emulator'],
    ['http://localhost:4566', 'localstack'],
    ['http://127.0.0.1:4566', 'localstack'],
    ['https://localhost.localstack.cloud:4566', 'localstack'],
    ['http://s3.localhost.localstack.cloud:4566', 'localstack'],
    ['https://vpce-123.cloudformation.us-east-1.vpce.amazonaws.com', 'other'],
    ['http://localhost:8000', 'other'],
    ['http://127.0.0.1:9297', 'other'],
    ['not a url', 'other'],
  ])('AWS_ENDPOINT_URL=%s is %s', (url, expected) => {
    expect(guessCustomEndpoint({ AWS_ENDPOINT_URL: url })).toBe(expected);
  });

  test('nothing is reported without an endpoint variable', () => {
    expect(guessCustomEndpoint({})).toBeUndefined();
    expect(guessCustomEndpoint({ AWS_ENDPOINT_URL: '' })).toBeUndefined();
  });

  test('a service-specific endpoint is reported as other', () => {
    expect(guessCustomEndpoint({ AWS_ENDPOINT_URL_S3: 'https://127.0.0.1:9297' })).toBe('other');
  });

  test('the CDK-specific CloudFormation S3 variable is not an endpoint override', () => {
    expect(guessCustomEndpoint({ AWS_ENDPOINT_URL_S3_FOR_CLOUDFORMATION: 'https://s3.example.com' })).toBeUndefined();
  });
});
