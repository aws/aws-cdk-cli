import * as http from 'node:http';
import * as https from 'node:https';
import { HttpProxyAgent } from 'http-proxy-agent';
import { HttpsProxyAgent } from 'https-proxy-agent';
import { SocksProxyAgent } from 'socks-proxy-agent';
import { ProxyAgent } from '../../lib/cli/env-proxy-agent';

function connect(agent: ProxyAgent, secureEndpoint: boolean) {
  const req = { path: '/', getHeader: () => 'example.com' } as any;
  return agent.connect(req, { secureEndpoint } as any);
}

describe('ProxyAgent', () => {
  test.each([
    ['http://proxy:8080', false, HttpProxyAgent],
    ['http://proxy:8080', true, HttpsProxyAgent],
    ['https://proxy:8080', true, HttpsProxyAgent],
    ['socks5://proxy:1080', true, SocksProxyAgent],
    ['socks4a://proxy:1080', false, SocksProxyAgent],
  ])('routes through %s (secure=%s) with the right agent', async (proxy, secure, expected) => {
    const agent = new ProxyAgent({ getProxyForUrl: () => proxy });
    const result = await connect(agent, secure);
    expect(result).toBeInstanceOf(expected);
    // The same proxy agent is reused for subsequent requests
    await expect(connect(agent, secure)).resolves.toBe(result);
    agent.destroy();
  });

  test('connects directly when no proxy applies', async () => {
    const agent = new ProxyAgent({ getProxyForUrl: () => '' });
    expect(await connect(agent, false)).toBeInstanceOf(http.Agent);
    expect(await connect(agent, true)).toBeInstanceOf(https.Agent);
    agent.destroy();
  });

  test('passes the request URL to getProxyForUrl', async () => {
    const getProxyForUrl = jest.fn().mockReturnValue('');
    await connect(new ProxyAgent({ getProxyForUrl }), true);
    expect(getProxyForUrl).toHaveBeenCalledWith('https://example.com/');
  });

  test('rejects a PAC proxy', async () => {
    const agent = new ProxyAgent({ getProxyForUrl: () => 'pac+http://localhost/proxy.pac' });
    await expect(connect(agent, true)).rejects.toThrow(/unsupported protocol/);
  });
});
