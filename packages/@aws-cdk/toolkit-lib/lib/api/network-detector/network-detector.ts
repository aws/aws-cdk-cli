import * as https from 'node:https';
import type { RequestOptions } from 'node:https';
import * as path from 'path';
import * as fs from 'fs-extra';
import { cdkCacheDir } from '../../util';

interface CachedConnectivity {
  expiration: number;
  hasConnectivity: boolean;
}

const TIME_TO_LIVE_SUCCESS = 60 * 60 * 1000; // 1 hour
// Keep failures short-lived so a single failed check does not disable connectivity-dependent features for long
const TIME_TO_LIVE_FAILURE = 30 * 1000; // 30 seconds
const CACHE_FILE_PATH = path.join(cdkCacheDir(), 'connection.json');

/**
 * Detects internet connectivity by making a lightweight request to the notices endpoint
 */
export class NetworkDetector {
  /**
   * Check if internet connectivity is available
   */
  public static async hasConnectivity(agent?: https.Agent): Promise<boolean> {
    const cachedData = await this.load();
    const expiration = cachedData.expiration ?? 0;

    if (Date.now() > expiration) {
      try {
        const connected = await this.ping(agent);
        const updatedData = {
          expiration: Date.now() + (connected ? TIME_TO_LIVE_SUCCESS : TIME_TO_LIVE_FAILURE),
          hasConnectivity: connected,
        };
        await this.save(updatedData);
        return connected;
      } catch {
        return false;
      }
    } else {
      return cachedData.hasConnectivity;
    }
  }

  // We are observing lots of timeouts when running in a massively parallel
  // integration test environment, so wait for a longer timeout there.
  //
  // In production, have a short timeout to not hold up the user experience.
  private static readonly TIMEOUT = process.env.TESTING_CDK ? 30_000 : 3_000;
  private static readonly URL = 'https://cli.cdk.dev-tools.aws.dev/notices.json';

  private static async load(): Promise<CachedConnectivity> {
    const defaultValue = {
      expiration: 0,
      hasConnectivity: false,
    };

    try {
      return fs.existsSync(CACHE_FILE_PATH)
        ? await fs.readJSON(CACHE_FILE_PATH) as CachedConnectivity
        : defaultValue;
    } catch {
      return defaultValue;
    }
  }

  private static async save(cached: CachedConnectivity): Promise<void> {
    try {
      await fs.ensureFile(CACHE_FILE_PATH);
      await fs.writeJSON(CACHE_FILE_PATH, cached);
    } catch {
      // Silently ignore cache save errors
    }
  }

  private static ping(agent?: https.Agent): Promise<boolean> {
    const options: RequestOptions = {
      method: 'HEAD',
      agent: agent,
      timeout: this.TIMEOUT,
    };

    return new Promise((resolve) => {
      const req = https.request(
        NetworkDetector.URL,
        options,
        (res) => {
          // Consume the response so the socket is released. With a keep-alive agent, an
          // unread response keeps the connection busy until the request times out.
          res.resume();
          resolve(res.statusCode !== undefined && res.statusCode < 500);
        },
      );
      req.on('error', () => resolve(false));
      req.on('timeout', () => {
        req.destroy();
        resolve(false);
      });

      req.end();
    });
  }
}
