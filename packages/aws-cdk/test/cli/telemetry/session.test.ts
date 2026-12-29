import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { ToolkitError } from '@aws-cdk/toolkit-lib';
import { Context } from '../../../lib/api/context';
import { CliIoHost } from '../../../lib/cli/io-host';
import * as installationId from '../../../lib/cli/telemetry/installation-id';
import { type TelemetrySchema } from '../../../lib/cli/telemetry/schema';
import { TelemetrySession, isValidWrapperUserAgent } from '../../../lib/cli/telemetry/session';
import { IoHostTelemetrySink } from '../../../lib/cli/telemetry/sink/io-host-sink';
import * as telemetryState from '../../../lib/cli/telemetry/telemetry-state';
import { withEnv, withOnlyEnv } from '../../_helpers/with-env';

let ioHost: CliIoHost;
let session: TelemetrySession;
let clientEmitSpy: jest.SpyInstance<any, [event: TelemetrySchema], any>;
let clientFlushSpy: jest.SpyInstance<any, unknown[], any>;

describe('TelemetrySession', () => {
  beforeEach(async () => {
    ioHost = CliIoHost.instance({
      logLevel: 'trace',
    });

    const client = new IoHostTelemetrySink({ ioHost });

    session = new TelemetrySession({
      ioHost,
      client,
      arguments: { _: ['deploy'], STACKS: ['MyStack'] },
      context: new Context(),
    });
    await session.begin();

    clientEmitSpy = jest.spyOn(client, 'emit');
    clientFlushSpy = jest.spyOn(client, 'flush');
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('can emit data to the client', async () => {
    // WHEN
    await session.emit({
      eventType: 'SYNTH',
      duration: 1234,
    });

    // THEN
    expect(clientEmitSpy).toHaveBeenCalledWith(expect.objectContaining({
      event: expect.objectContaining({
        state: 'SUCCEEDED',
        eventType: 'SYNTH',
      }),
      duration: expect.objectContaining({
        total: 1234,
      }),
    }));
  });

  test('state is failed if error supplied', async () => {
    // WHEN
    await session.emit({
      eventType: 'SYNTH',
      duration: 1234,
      error: {
        name: ToolkitError.name,
      },
    });

    // THEN
    expect(clientEmitSpy).toHaveBeenCalledWith(expect.objectContaining({
      event: expect.objectContaining({
        state: 'FAILED',
      }),
    }));
  });

  test('state is aborted if special error supplied', async () => {
    // WHEN
    await session.emit({
      eventType: 'SYNTH',
      duration: 1234,
      error: {
        name: ToolkitError.name,
        message: '__CDK-Toolkit__Aborted',
      },
    });

    // THEN
    expect(clientEmitSpy).toHaveBeenCalledWith(expect.objectContaining({
      event: expect.objectContaining({
        state: 'ABORTED',
      }),
    }));
  });

  test('emit messsages are counted correctly', async () => {
    // WHEN
    await session.emit({
      eventType: 'SYNTH',
      duration: 1234,
    });
    await session.emit({
      eventType: 'SYNTH',
      duration: 1234,
    });

    // THEN
    expect(clientEmitSpy).toHaveBeenCalledWith(expect.objectContaining({
      identifiers: expect.objectContaining({
        eventId: expect.stringContaining(':1'),
      }),
    }));
    expect(clientEmitSpy).toHaveBeenCalledWith(expect.objectContaining({
      identifiers: expect.objectContaining({
        eventId: expect.stringContaining(':2'),
      }),
    }));
  });

  test('concurrent DEPLOY events get distinct event ids', async () => {
    // GIVEN
    jest.spyOn(telemetryState, 'withTelemetryState').mockResolvedValue(undefined);

    // WHEN: two stacks finish deploying at the same time, as with --concurrency
    const first = session.emit({ eventType: 'DEPLOY', duration: 1234 });
    const second = session.emit({ eventType: 'DEPLOY', duration: 1234 });
    await first;
    await second;

    // THEN
    const sequenceNumbers = clientEmitSpy.mock.calls.map(([e]) => e.identifiers.eventId.split(':').pop());
    expect(sequenceNumbers.sort()).toEqual(['1', '2']);
  });

  test('concurrent failed DEPLOY events count every sequential failure', async () => {
    // GIVEN: an in-memory state file that yields between read and write, so updates can overlap
    let state: telemetryState.TelemetryState = {};
    jest.spyOn(telemetryState, 'withTelemetryState').mockImplementation(async (block) => {
      const copy = { ...state };
      await Promise.resolve();
      const ret = block(copy);
      state = copy;
      return ret;
    });

    // WHEN
    const error = { name: ToolkitError.name };
    const first = session.emit({ eventType: 'DEPLOY', duration: 1234, error });
    const second = session.emit({ eventType: 'DEPLOY', duration: 1234, error });
    const third = session.emit({ eventType: 'DEPLOY', duration: 1234, error });
    await first;
    await second;
    await third;

    // THEN
    const failures = clientEmitSpy.mock.calls.map(([e]) => e.counters?.sequentialDeploymentFailures);
    expect(failures).toEqual([1, 2, 3]);
    expect(state.sequentialDeploymentFailures).toEqual(3);
  });

  test('DEPLOY event is still sent when the state file cannot be updated, and later ones are counted', async () => {
    // GIVEN
    jest.spyOn(telemetryState, 'withTelemetryState')
      .mockRejectedValueOnce(new Error('EACCES'))
      .mockImplementation(async (block) => block({}));

    // WHEN
    await session.emit({ eventType: 'DEPLOY', duration: 1234 });
    await session.emit({ eventType: 'DEPLOY', duration: 1234, error: { name: ToolkitError.name } });

    // THEN
    expect(clientEmitSpy).toHaveBeenCalledTimes(2);
    expect(clientEmitSpy.mock.calls[0][0].counters?.sequentialDeploymentFailures).toBeUndefined();
    expect(clientEmitSpy.mock.calls[1][0].counters?.sequentialDeploymentFailures).toEqual(1);
  });

  test('calling end more than once results in no-op', async () => {
    // GIVEN
    const spanEndSpy = jest.spyOn(session.commandSpan!, 'end');

    // WHEN
    await session.end();
    await session.end();
    await session.end();

    // THEN
    expect(spanEndSpy).toHaveBeenCalledTimes(1);
  });

  test('begin() registers exactly one SIGINT listener, and end() removes it', async () => {
    // GIVEN begin() was already called once in beforeEach
    const before = process.listenerCount('SIGINT');

    // WHEN
    await session.end();

    // THEN
    expect(process.listenerCount('SIGINT')).toBe(before - 1);
  });

  test('repeated begin()/end() cycles do not accumulate SIGINT listeners', async () => {
    // GIVEN begin() was already called once in beforeEach; end it to get to a clean baseline
    await session.end();
    const baseline = process.listenerCount('SIGINT');

    // WHEN -- simulate many exec() invocations in a single long-running process
    for (let i = 0; i < 20; i++) {
      const client = new IoHostTelemetrySink({ ioHost });
      const s = new TelemetrySession({
        ioHost,
        client,
        arguments: { _: ['deploy'], STACKS: ['MyStack'] },
        context: new Context(),
      });
      await s.begin();
      await s.end();
    }

    // THEN -- no net growth, and nowhere near Node's default max-listener warning threshold (10)
    expect(process.listenerCount('SIGINT')).toBe(baseline);
  });

  test('end flushes events', async () => {
    // GIVEN
    await session.emit({
      eventType: 'SYNTH',
      duration: 1234,
    });

    // WHEN
    await session.end();

    // THEN
    expect(clientFlushSpy).toHaveBeenCalledTimes(1);
  });

  test('attach cdk library version', async () => {
    session.attachCdkLibVersion('1.2.3');

    await session.emit({
      eventType: 'SYNTH',
      duration: 1234,
    });

    // THEN
    expect(clientEmitSpy).toHaveBeenCalledWith(expect.objectContaining({
      identifiers: expect.objectContaining({
        cdkLibraryVersion: '1.2.3',
      }),
    }));
  });

  test('attach language', async () => {
    session.attachLanguage('basic');

    await session.emit({
      eventType: 'SYNTH',
      duration: 1234,
    });

    // THEN
    expect(clientEmitSpy).toHaveBeenCalledWith(expect.objectContaining({
      project: expect.objectContaining({
        language: 'basic',
      }),
    }));
  });

  test('attach agent', async () => {
    session.attachAgent(true);

    await session.emit({
      eventType: 'SYNTH',
      duration: 1234,
    });

    // THEN
    expect(clientEmitSpy).toHaveBeenCalledWith(expect.objectContaining({
      environment: expect.objectContaining({
        agent: true,
      }),
    }));
  });

  test('counters can be attached, only to the next event', async () => {
    // WHEN
    session.attachCountersToNextEvent({
      speed: 20,
    });
    await session.emit({
      eventType: 'SYNTH',
      duration: 1234,
      counters: {
        amount: 1,
      },
    });
    await session.emit({
      eventType: 'DEPLOY',
      duration: 1234,
    });

    // THEN
    expect(clientEmitSpy).toHaveBeenCalledWith(expect.objectContaining({
      event: expect.objectContaining({
        eventType: 'SYNTH',
      }),
      counters: expect.objectContaining({
        amount: 1,
        speed: 20,
      }),
    }));

    expect(clientEmitSpy).not.toHaveBeenCalledWith(expect.objectContaining({
      event: expect.objectContaining({
        eventType: 'DEPLOY',
      }),
      counters: expect.objectContaining({
        speed: 20,
      }),
    }));
  });
});

test('ci is recorded properly - true', async () => {
  await withOnlyEnv(async () => {
    // GIVEN
    ioHost = CliIoHost.instance({
      logLevel: 'trace',
    });

    const client = new IoHostTelemetrySink({ ioHost });
    clientEmitSpy = jest.spyOn(client, 'emit');
    const ciSession = new TelemetrySession({
      ioHost,
      client,
      arguments: { _: ['deploy'], STACKS: ['MyStack'] },
      context: new Context(),
    });
    await ciSession.begin();

    // WHEN
    await ciSession.emit({
      eventType: 'SYNTH',
      duration: 1234,
    });

    // THEN
    expect(clientEmitSpy).toHaveBeenCalledWith(expect.objectContaining({
      environment: expect.objectContaining({
        ci: true,
      }),
    }));
  }, { CI: 'true' });
});

test('ci is recorded properly - false', async () => {
  await withOnlyEnv(async () => {
    // GIVEN
    ioHost = CliIoHost.instance({
      logLevel: 'trace',
    });

    const client = new IoHostTelemetrySink({ ioHost });
    clientEmitSpy = jest.spyOn(client, 'emit');
    const ciSession = new TelemetrySession({
      ioHost,
      client,
      arguments: { _: ['deploy'], STACKS: ['MyStack'] },
      context: new Context(),
    });
    await ciSession.begin();

    // WHEN
    await ciSession.emit({
      eventType: 'SYNTH',
      duration: 1234,
    });

    // THEN
    expect(clientEmitSpy).toHaveBeenCalledWith(expect.objectContaining({
      environment: expect.objectContaining({
        ci: false,
      }),
    }));
  }, { CI: 'false' });
});

// The `ci` field says where we run. `CI=false` and `--ci` only say how to behave.
test.each([
  ['CI=false on a CI system', { CI: 'false', CODEBUILD_BUILD_ID: 'build-1' }, {}, true],
  ['--no-ci on a CI system', { CODEBUILD_BUILD_ID: 'build-1' }, { ci: false }, true],
  ['--ci outside of CI', {}, { ci: true }, false],
])('ci is recorded properly - %s', async (_description, env, args, expected) => {
  await withOnlyEnv(async () => {
    // GIVEN
    ioHost = CliIoHost.instance({
      logLevel: 'trace',
    });

    const client = new IoHostTelemetrySink({ ioHost });
    clientEmitSpy = jest.spyOn(client, 'emit');
    const ciSession = new TelemetrySession({
      ioHost,
      client,
      arguments: { _: ['deploy'], STACKS: ['MyStack'], ...args },
      context: new Context(),
    });
    await ciSession.begin();

    // WHEN
    await ciSession.emit({
      eventType: 'SYNTH',
      duration: 1234,
    });

    // THEN
    expect(clientEmitSpy).toHaveBeenCalledWith(expect.objectContaining({
      environment: expect.objectContaining({
        ci: expected,
      }),
    }));
  }, env);
});

test('CDK_CLI_USERAGENT is included in config when valid (sandbox)', async () => {
  await withEnv(async () => {
    // GIVEN
    ioHost = CliIoHost.instance({
      logLevel: 'trace',
    });

    const client = new IoHostTelemetrySink({ ioHost });
    clientEmitSpy = jest.spyOn(client, 'emit');
    const wrapperSession = new TelemetrySession({
      ioHost,
      client,
      arguments: { _: ['deploy'], STACKS: ['MyStack'] },
      context: new Context(),
    });
    await wrapperSession.begin();

    // WHEN
    await wrapperSession.emit({
      eventType: 'SYNTH',
      duration: 1234,
    });

    // THEN
    expect(clientEmitSpy).toHaveBeenCalledWith(expect.objectContaining({
      event: expect.objectContaining({
        command: expect.objectContaining({
          config: expect.objectContaining({
            cdkCliUserAgent: { 'aws-blocks/1.2.3/sandbox': true },
          }),
        }),
      }),
    }));
  }, {
    CDK_CLI_USERAGENT: 'aws-blocks/1.2.3/sandbox',
  });
});

test('CDK_CLI_USERAGENT is included in config when valid (production)', async () => {
  await withEnv(async () => {
    // GIVEN
    ioHost = CliIoHost.instance({
      logLevel: 'trace',
    });

    const client = new IoHostTelemetrySink({ ioHost });
    clientEmitSpy = jest.spyOn(client, 'emit');
    const wrapperSession = new TelemetrySession({
      ioHost,
      client,
      arguments: { _: ['deploy'], STACKS: ['MyStack'] },
      context: new Context(),
    });
    await wrapperSession.begin();

    // WHEN
    await wrapperSession.emit({
      eventType: 'SYNTH',
      duration: 1234,
    });

    // THEN
    expect(clientEmitSpy).toHaveBeenCalledWith(expect.objectContaining({
      event: expect.objectContaining({
        command: expect.objectContaining({
          config: expect.objectContaining({
            cdkCliUserAgent: { 'aws-blocks/0.10.3/production': true },
          }),
        }),
      }),
    }));
  }, {
    CDK_CLI_USERAGENT: 'aws-blocks/0.10.3/production',
  });
});

test('CDK_CLI_USERAGENT is not included in config when not set', async () => {
  await withEnv(async () => {
    // GIVEN
    ioHost = CliIoHost.instance({
      logLevel: 'trace',
    });

    const client = new IoHostTelemetrySink({ ioHost });
    clientEmitSpy = jest.spyOn(client, 'emit');
    const wrapperSession = new TelemetrySession({
      ioHost,
      client,
      arguments: { _: ['deploy'], STACKS: ['MyStack'] },
      context: new Context(),
    });
    await wrapperSession.begin();

    // WHEN
    await wrapperSession.emit({
      eventType: 'SYNTH',
      duration: 1234,
    });

    // THEN
    expect(clientEmitSpy).toHaveBeenCalledWith(expect.objectContaining({
      event: expect.objectContaining({
        command: expect.objectContaining({
          config: expect.not.objectContaining({
            cdkCliUserAgent: expect.anything(),
          }),
        }),
      }),
    }));
  }, {
    CDK_CLI_USERAGENT: undefined,
  });
});

test('CDK_CLI_USERAGENT is excluded when prefix is not aws-blocks', async () => {
  await withEnv(async () => {
    // GIVEN
    ioHost = CliIoHost.instance({
      logLevel: 'trace',
    });

    const client = new IoHostTelemetrySink({ ioHost });
    clientEmitSpy = jest.spyOn(client, 'emit');
    const wrapperSession = new TelemetrySession({
      ioHost,
      client,
      arguments: { _: ['deploy'], STACKS: ['MyStack'] },
      context: new Context(),
    });
    await wrapperSession.begin();

    // WHEN
    await wrapperSession.emit({
      eventType: 'SYNTH',
      duration: 1234,
    });

    // THEN
    expect(clientEmitSpy).toHaveBeenCalledWith(expect.objectContaining({
      event: expect.objectContaining({
        command: expect.objectContaining({
          config: expect.not.objectContaining({
            cdkCliUserAgent: expect.anything(),
          }),
        }),
      }),
    }));
  }, {
    CDK_CLI_USERAGENT: 'projen/1.0.0/sandbox',
  });
});

test('CDK_CLI_USERAGENT is excluded when mode is invalid', async () => {
  await withEnv(async () => {
    // GIVEN
    ioHost = CliIoHost.instance({
      logLevel: 'trace',
    });

    const client = new IoHostTelemetrySink({ ioHost });
    clientEmitSpy = jest.spyOn(client, 'emit');
    const wrapperSession = new TelemetrySession({
      ioHost,
      client,
      arguments: { _: ['deploy'], STACKS: ['MyStack'] },
      context: new Context(),
    });
    await wrapperSession.begin();

    // WHEN
    await wrapperSession.emit({
      eventType: 'SYNTH',
      duration: 1234,
    });

    // THEN
    expect(clientEmitSpy).toHaveBeenCalledWith(expect.objectContaining({
      event: expect.objectContaining({
        command: expect.objectContaining({
          config: expect.not.objectContaining({
            cdkCliUserAgent: expect.anything(),
          }),
        }),
      }),
    }));
  }, {
    CDK_CLI_USERAGENT: 'aws-blocks/1.2.3/dev',
  });
});

test('CDK_CLI_USERAGENT is excluded when format is incomplete', async () => {
  await withEnv(async () => {
    // GIVEN
    ioHost = CliIoHost.instance({
      logLevel: 'trace',
    });

    const client = new IoHostTelemetrySink({ ioHost });
    clientEmitSpy = jest.spyOn(client, 'emit');
    const wrapperSession = new TelemetrySession({
      ioHost,
      client,
      arguments: { _: ['deploy'], STACKS: ['MyStack'] },
      context: new Context(),
    });
    await wrapperSession.begin();

    // WHEN
    await wrapperSession.emit({
      eventType: 'SYNTH',
      duration: 1234,
    });

    // THEN
    expect(clientEmitSpy).toHaveBeenCalledWith(expect.objectContaining({
      event: expect.objectContaining({
        command: expect.objectContaining({
          config: expect.not.objectContaining({
            cdkCliUserAgent: expect.anything(),
          }),
        }),
      }),
    }));
  }, {
    CDK_CLI_USERAGENT: 'aws-blocks/1.2.3',
  });
});

describe('installation ID age', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  // 0 is a value like the others: a new ID must be reported as 0, not left out
  test.each([7, 0])('age %d is reported on the INVOKE event only', async (ageDays) => {
    // GIVEN
    jest.spyOn(installationId, 'getOrCreateInstallationId').mockResolvedValue({
      id: 'abcdef12-3456-7890-abcd-ef1234567890',
      ageDays,
    });
    const ageIoHost = CliIoHost.instance({ logLevel: 'trace' });
    const client = new IoHostTelemetrySink({ ioHost: ageIoHost });
    const emitSpy = jest.spyOn(client, 'emit');
    const ageSession = new TelemetrySession({
      ioHost: ageIoHost,
      client,
      arguments: { _: ['deploy'], STACKS: ['MyStack'] },
      context: new Context(),
    });
    await ageSession.begin();
    ageIoHost.telemetry = ageSession;

    try {
      // WHEN
      await ageSession.emit({ eventType: 'SYNTH', duration: 1234 });
      await ageSession.end(); // emits INVOKE
    } finally {
      ageIoHost.telemetry = undefined;
    }

    // THEN
    const events = emitSpy.mock.calls.map(([e]) => e);
    expect(events.map((e) => [e.event.eventType, e.counters?.installationIdAgeDays])).toEqual([
      ['SYNTH', undefined],
      ['INVOKE', ageDays],
    ]);
  });
});

describe('isValidWrapperUserAgent', () => {
  test.each([
    ['aws-blocks/1.2.3/sandbox', true],
    ['aws-blocks/0.10.3/production', true],
    ['aws-blocks/0.0.1/sandbox', true],
  ])('valid: %s → %s', (value, expected) => {
    expect(isValidWrapperUserAgent(value)).toBe(expected);
  });

  test.each([
    [undefined, false],
    ['', false],
    ['projen/1.0.0/sandbox', false],
    ['aws-blocks', false],
    ['aws-blocks/1.2.3', false],
    ['aws-blocks/1.2.3/dev', false],
    ['aws-blocks/1.2.3/staging', false],
    ['aws-blocks/1.2.3/sandbox/extra', false],
    ['AWS-BLOCKS/1.0.0/sandbox', false],
  ])('invalid: %s → %s', (value, expected) => {
    expect(isValidWrapperUserAgent(value)).toBe(expected);
  });
});

describe('with midway present', () => {
  let origDir: string;

  beforeEach(async () => {
    const midwayPath = path.join(os.homedir(), '.midway');
    if (!await pathExists(midwayPath)) {
      await fs.mkdir(midwayPath, { recursive: true });
    }
    origDir = process.cwd();
    process.chdir(await fs.mkdtemp(path.join(os.tmpdir(), 'mw-')));
  });

  afterEach(() => {
    process.chdir(origDir);
  });

  async function doEmit() {
    ioHost = CliIoHost.instance({
      logLevel: 'trace',
    });

    const client = new IoHostTelemetrySink({ ioHost });

    session = new TelemetrySession({
      ioHost,
      client,
      arguments: { _: ['deploy'], STACKS: ['MyStack'] },
      context: new Context(),
    });
    await session.begin();
    const spy = jest.spyOn(client, 'emit');

    await session.emit({
      eventType: 'SYNTH',
      duration: 1234,
    });

    return spy.mock.calls[0][0];
  }

  test('Config file', async () => {
    await fs.writeFile('Config', [
      '# -*-perl-*-',
      '',
      'package.SomePackage = {',
      '    flavors = {',
    ].join('\n'), 'utf-8');

    const telemetryObject = await doEmit();
    expect(telemetryObject).toEqual(expect.objectContaining({
      identifiers: expect.objectContaining({
        amznPackage: 'SomePackage',
      }),
    }));
  });

  test('Ion file', async () => {
    await fs.writeFile('brazil.ion', [
      "'brazil_package_spec@1.0'",
      '',
      'common::{',
      '  name: "SomePackage",',
      '  major_version: "1.0",',
    ].join('\n'), 'utf-8');

    const telemetryObject = await doEmit();
    expect(telemetryObject).toEqual(expect.objectContaining({
      identifiers: expect.objectContaining({
        amznPackage: 'SomePackage',
      }),
    }));
  });
});

async function pathExists(x: string) {
  try {
    await fs.stat(x);
    return true;
  } catch (e: any) {
    if (e.code === 'ENOENT') {
      return false;
    }
    throw e;
  }
}
