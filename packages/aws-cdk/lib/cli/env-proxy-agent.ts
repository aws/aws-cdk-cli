import * as http from 'node:http';
import * as https from 'node:https';
import type { AgentConnectOpts } from 'agent-base';
import { Agent } from 'agent-base';
import { HttpProxyAgent } from 'http-proxy-agent';
import { HttpsProxyAgent } from 'https-proxy-agent';
import { getProxyForUrl as getProxyForUrlFromEnv } from 'proxy-from-env';
import { SocksProxyAgent } from 'socks-proxy-agent';
import { ToolkitError } from '../api-private-error';

/**
 * Supported proxy protocols, mapped to the agent for [http targets, https targets].
 *
 * The same set as the `proxy-agent` package, minus PAC: PAC support pulls in a JavaScript
 * sandbox with a steady stream of CVEs.
 */
export const proxies = {
  http: [HttpProxyAgent, HttpsProxyAgent],
  https: [HttpProxyAgent, HttpsProxyAgent],
  socks: [SocksProxyAgent, SocksProxyAgent],
  socks4: [SocksProxyAgent, SocksProxyAgent],
  socks4a: [SocksProxyAgent, SocksProxyAgent],
  socks5: [SocksProxyAgent, SocksProxyAgent],
  socks5h: [SocksProxyAgent, SocksProxyAgent],
} as const;

export interface ProxyAgentOptions extends https.AgentOptions {
  /**
   * Return the proxy URL to use for a request URL, or an empty string to connect directly.
   *
   * @default - read from the `HTTP(S)_PROXY` and `NO_PROXY` environment variables
   */
  readonly getProxyForUrl?: (url: string) => string | Promise<string>;
}

/**
 * An agent that routes each request through the proxy configured for its URL.
 *
 * A drop-in replacement for `ProxyAgent` from the `proxy-agent` package, without PAC support.
 */
export class ProxyAgent extends Agent {
  private readonly proxyAgents = new Map<string, http.Agent>();
  private readonly httpAgent: http.Agent;
  private readonly httpsAgent: https.Agent;
  private readonly getProxyForUrl: (url: string) => string | Promise<string>;

  public constructor(private readonly opts: ProxyAgentOptions = {}) {
    super(opts);
    this.httpAgent = new http.Agent(opts);
    this.httpsAgent = new https.Agent(opts);
    this.getProxyForUrl = opts.getProxyForUrl ?? getProxyForUrlFromEnv;
  }

  public async connect(req: http.ClientRequest, { secureEndpoint }: AgentConnectOpts): Promise<http.Agent> {
    const url = new URL(req.path, `${secureEndpoint ? 'https:' : 'http:'}//${req.getHeader('host')}`).href;
    const proxy = await this.getProxyForUrl(url);
    if (!proxy) {
      return secureEndpoint ? this.httpsAgent : this.httpAgent;
    }

    const key = `${secureEndpoint}+${proxy}`;
    let agent = this.proxyAgents.get(key);
    if (!agent) {
      const protocol = new URL(proxy).protocol.replace(/:$/, '');
      if (!(protocol in proxies)) {
        throw new ToolkitError('InvalidProxyAddress', `unsupported protocol in proxy URL '${proxy}': PAC (pac+) proxy URLs are not supported, set HTTPS_PROXY or --proxy to the address of the proxy itself, e.g. 'http://proxy.example.com:8080'`);
      }
      const Ctor = proxies[protocol as keyof typeof proxies][secureEndpoint ? 1 : 0];
      agent = new Ctor(proxy, this.opts);
      this.proxyAgents.set(key, agent);
    }
    return agent;
  }

  public destroy(): void {
    this.proxyAgents.forEach((agent) => agent.destroy());
    this.httpAgent.destroy();
    this.httpsAgent.destroy();
    super.destroy();
  }
}
