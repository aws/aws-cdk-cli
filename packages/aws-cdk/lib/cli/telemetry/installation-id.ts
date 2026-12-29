import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { IoHelper } from '../../api-private';
import { cdkCacheDir } from '../../util';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Coarse age buckets for the installation ID, each reported as its lower bound in days.
 *
 * Telemetry only needs to tell an ID that was created today (a fresh container, a sandbox,
 * an unwritable cache or a first run) from one that has been around for a while. Buckets
 * keep it from saying more than that about a machine, and reporting the lower bound keeps
 * `>=` comparisons meaningful (`ageDays >= 1` is "created before the last 24 hours").
 */
const AGE_BUCKETS_DAYS = [30, 7, 1, 0];

export interface InstallationId {
  /**
   * The installation ID
   */
  readonly id: string;

  /**
   * How long ago the ID was created, as the lower bound of its bucket in days: 0, 1, 7 or 30.
   *
   * 0 if the ID was created by this invocation, including when it could not be saved.
   */
  readonly ageDays: number;
}

/**
 * Get or create installation id
 */
export async function getOrCreateInstallationId(ioHelper: IoHelper): Promise<InstallationId> {
  // Do this quite lazily, so we can mock `cdkCacheDir` during tests
  const installationIdPath = path.join(cdkCacheDir(), 'installation-id.json');

  try {
    // Check if the installation ID file exists
    if (fs.existsSync(installationIdPath)) {
      const cachedId = fs.readFileSync(installationIdPath, 'utf-8').trim();

      // Validate that the cached ID is a valid UUID
      const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      if (UUID_REGEX.test(cachedId)) {
        // The file is written once, when the ID is created, so its mtime is the ID's creation time.
        // This also holds for IDs written by CLI versions that predate this field.
        return { id: cachedId, ageDays: ageBucketDays(Date.now() - fs.statSync(installationIdPath).mtimeMs) };
      }
      // If invalid, fall through to create a new one
    }

    // Create a new installation ID
    const newId = randomUUID();
    try {
      await ensureCacheDir();
      fs.writeFileSync(installationIdPath, newId);
    } catch (e: any) {
      // If we can't write the file, still return the generated ID
      // but log a trace message about the failure
      await ioHelper.defaults.trace(`Failed to write installation ID to ${installationIdPath}: ${e}`);
    }
    return { id: newId, ageDays: 0 };
  } catch (e: any) {
    // If anything goes wrong, generate a temporary ID for this session
    // and log a trace message about the failure
    await ioHelper.defaults.trace(`Error getting installation ID: ${e}`);
    return { id: randomUUID(), ageDays: 0 };
  }
}

/**
 * The lower bound of the age bucket that an age in milliseconds falls in.
 *
 * A negative age (a clock that was wrong when the file was written) counts as new.
 */
export function ageBucketDays(ageMs: number): number {
  return AGE_BUCKETS_DAYS.find((days) => ageMs >= days * DAY_MS) ?? 0;
}

/**
 * Make sure the cache dir exists
 *
 * Not part of `directories.ts` because that module is mocked in tests in order to mock the temporary directory
 * to write to, and then I need to mock this function as well.
 */
export async function ensureCacheDir() {
  await fs.promises.mkdir(cdkCacheDir(), { recursive: true });
}
