import { promises as fs } from 'fs';
import * as path from 'path';
import { CLI_TELEMETRY_NOT_DISABLED, integTest, withDefaultFixture } from '../../../lib';

integTest(
  'CLI Telemetry reports status',
  withDefaultFixture(async (fixture) => {
    const userContextFile = path.join(fixture.integTestDir, 'cdk.json');
    // The status must come from the default and from the context, not from the harness's
    // environment variable. With an empty endpoint the enabled run still sends nothing.
    const modEnv = { ...CLI_TELEMETRY_NOT_DISABLED, TELEMETRY_ENDPOINT: '' };
    try {
      // default status is enabled
      const output1 = await fixture.cdk(['cli-telemetry', '--status'], { modEnv });
      expect(output1).toContain('CLI Telemetry is enabled. See https://docs.aws.amazon.com/cdk/v2/guide/cli-telemetry.html for ways to disable.');

      // disable status
      await fs.writeFile(userContextFile, JSON.stringify({ context: { 'cli-telemetry': false } }));
      const output2 = await fixture.cdk(['cli-telemetry', '--status'], { modEnv });
      expect(output2).toContain('CLI Telemetry is disabled. See https://docs.aws.amazon.com/cdk/v2/guide/cli-telemetry.html for ways to enable.');
    } finally {
      await fs.unlink(userContextFile);
    }
  }),
);
