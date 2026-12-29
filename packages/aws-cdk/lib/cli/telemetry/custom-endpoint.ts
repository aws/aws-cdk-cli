/**
 * The kinds of custom AWS endpoint we report.
 *
 * Must match `CDK_CLI_CUSTOM_ENDPOINT_KINDS` in the telemetry service schema:
 * the service rejects values it doesn't know.
 */
export type CustomEndpointKind = 'emulator' | 'localstack' | 'other';

const LOCALSTACK_PORT = '4566';

/**
 * Guess whether the CLI is pointed at a custom AWS endpoint, and which kind
 *
 * Only looks at environment variables, never contacts the endpoint. The URL
 * itself is never reported, only the kind.
 *
 * It's hard for us to say "no custom endpoint" for sure (a profile can set
 * `endpoint_url` too), so we respond with a kind or `undefined`.
 */
export function guessCustomEndpoint(env: NodeJS.ProcessEnv = process.env): CustomEndpointKind | undefined {
  // AWS_ENDPOINT_URL_S3_FOR_CLOUDFORMATION is a CDK-specific variable, not an SDK one
  const hasEndpoint = Object.keys(env).some((key) =>
    (key === 'AWS_ENDPOINT_URL' || key.startsWith('AWS_ENDPOINT_URL_'))
    && key !== 'AWS_ENDPOINT_URL_S3_FOR_CLOUDFORMATION'
    && env[key]);
  if (!hasEndpoint) {
    return undefined;
  }

  const url = parseUrl(env.AWS_ENDPOINT_URL);
  if (url === undefined) {
    return 'other';
  }

  // AWS Emulator documents `https://127.0.0.1:<port>`
  // https://docs.aws.amazon.com/emulator/latest/userguide/point-sdk-to-emulator.html
  if (url.protocol === 'https:' && url.hostname === '127.0.0.1') {
    return 'emulator';
  }

  // LocalStack documents `localhost:4566` and `localhost.localstack.cloud:4566`
  // https://docs.localstack.cloud/aws/getting-started/faq/
  if (url.hostname === 'localhost.localstack.cloud' || url.hostname.endsWith('.localhost.localstack.cloud')) {
    return 'localstack';
  }
  if ((url.hostname === 'localhost' || url.hostname === '127.0.0.1') && url.port === LOCALSTACK_PORT) {
    return 'localstack';
  }

  return 'other';
}

function parseUrl(value: string | undefined): URL | undefined {
  if (!value || !URL.canParse(value)) {
    return undefined;
  }
  return new URL(value);
}
