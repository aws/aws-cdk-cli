import { humanHttpStatusError, humanNetworkError } from '../../lib/util/net';

const TLS_MESSAGE = 'SSL certificate validation failed. This could indicate a security issue or a misconfigured server.';

function networkError(props: Record<string, unknown>): NodeJS.ErrnoException {
  return Object.assign(new Error(), props) as NodeJS.ErrnoException;
}

describe('humanHttpStatusError', () => {
  test.each([
    [400, 'Bad request - the server could not understand the request'],
    [401, 'Unauthorized - authentication is required'],
    [403, 'Forbidden - you do not have permission to access this resource'],
    [404, 'Not found - the requested resource does not exist'],
    [408, 'Request timeout - the server timed out waiting for the request'],
    [429, 'Too many requests - you have sent too many requests in a given amount of time'],
    [500, 'Internal server error - something went wrong on the server'],
    [502, 'Bad gateway - the server received an invalid response from an upstream server'],
    [503, 'Service unavailable - the server is temporarily unable to handle the request'],
    [504, 'Gateway timeout - the server did not receive a timely response from an upstream server'],
    [418, 'Client error - something went wrong with the request'],
    [599, 'Server error - something went wrong on the server'],
  ])('for %i returns %s', (statusCode: number, expected: string) => {
    expect(humanHttpStatusError(statusCode)).toBe(expected);
  });
});

describe('humanNetworkError', () => {
  test.each([
    [{ code: 'ECONNRESET' }, 'Connection was suddenly closed by the server. Please try again later.'],
    [{ code: 'ETIMEDOUT' }, 'Connection timed out. The server took too long to respond.'],
    [{ code: 'CERT_HAS_EXPIRED' }, 'The SSL certificate of the server has expired. This could be a security risk.'],
    [{ code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' }, TLS_MESSAGE],
    [{ code: 'CERT_SIGNATURE_FAILURE' }, TLS_MESSAGE],
    [{ code: 'ERR_TLS_CERT_ALTNAME_INVALID' }, TLS_MESSAGE],
    [{ code: 'ENOTFOUND', hostname: 'example.invalid' }, 'Cannot reach the server. Please check your internet connection or the URL (example.invalid).'],
    [{ code: 'ECONNREFUSED', address: '127.0.0.1', port: 8080 }, 'Connection refused. The server at 127.0.0.1:8080 is not accepting connections.'],
    [{ code: 'EAI_AGAIN', message: 'getaddrinfo EAI_AGAIN' }, 'Network error: getaddrinfo EAI_AGAIN'],
    [{ code: 'EPIPE', message: '' }, 'Network error: EPIPE'],
    [{ message: '' }, 'Network error: Unknown error'],
  ])('for %j returns %s', (props: Record<string, unknown>, expected: string) => {
    expect(humanNetworkError(networkError(props))).toBe(expected);
  });
});
