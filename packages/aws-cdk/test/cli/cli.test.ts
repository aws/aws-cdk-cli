import { ExpandStackSelection, StackSelectionStrategy, Toolkit } from '@aws-cdk/toolkit-lib';
import { Notices } from '../../lib/api/notices';
import { guessAgent } from '../../lib/api-private';
import * as cdkToolkitModule from '../../lib/cli/cdk-toolkit';
import { exec } from '../../lib/cli/cli';
import { CliIoHost } from '../../lib/cli/io-host';
import { parseCommandLineArguments } from '../../lib/cli/parse-command-line-arguments';
import { Configuration } from '../../lib/cli/user-configuration';
import { StackActivityProgress } from '../../lib/commands/deploy';
import { TestIoHost } from '../_helpers/io-host';

// Store original version module exports so we don't conflict with other tests
const originalVersion = jest.requireActual('../../lib/cli/version');

const ioHost = new TestIoHost();
const ioHelper = ioHost.asHelper();

jest.mock('@aws-cdk/cloud-assembly-api');
jest.mock('../../lib/cli/platform-warnings', () => ({
  checkForPlatformWarnings: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('../../../@aws-cdk/toolkit-lib/lib/toolkit/ai-agents', () => ({
  ...jest.requireActual('../../../@aws-cdk/toolkit-lib/lib/toolkit/ai-agents'),
  guessAgent: jest.fn(),
}));
const guessAgentMock = jest.mocked(guessAgent);

jest.mock('../../lib/cli/user-configuration', () => ({
  Configuration: jest.fn().mockImplementation(() => ({
    loadConfigFiles: jest.fn().mockResolvedValue(undefined),
    settings: {
      get: jest.fn().mockReturnValue(undefined),
    },
    context: {
      get: jest.fn().mockReturnValue([]),
    },
  })),
}));

const actualUserConfig = jest.requireActual('../../lib/cli/user-configuration');
Configuration.fromArgs = jest.fn().mockImplementation(() => actualUserConfig.Configuration.fromArgs(ioHelper));
Configuration.fromArgsAndFiles = jest.fn().mockImplementation(() => actualUserConfig.Configuration.fromArgs(ioHelper));

jest.mock('../../lib/cli/parse-command-line-arguments', () => ({
  parseCommandLineArguments: jest.fn().mockImplementation((args) => {
    let result = {};

    // Handle commands
    if (args.includes('version')) {
      result = { ...result, _: ['version'] };
    } else if (args.includes('migrate')) {
      result = {
        ...result,
        '_': ['migrate'],
        'language': 'typescript',
        'stack-name': 'sampleStack',
      };

      // Handle language aliases for migrate command
      if (args.includes('ts')) {
        result = { ...result, language: 'typescript' };
      }
    } else if (args.includes('gc')) {
      result = { ...result, _: ['gc'] };

      // Handle role-arn flag for gc command validation testing
      // This simulates parser behavior to test that the CLI properly rejects roleArn
      if (args.includes('--role-arn')) {
        result = { ...result, roleArn: 'arn:aws:iam::123456789012:role/TestRole' };
      }
    } else if (args.includes('deploy')) {
      result = {
        ...result,
        _: ['deploy'],
        parameters: [],
      };
    } else if (args.includes('diff')) {
      result = { ...result, _: ['diff'], STACKS: [], parameters: [] };
      const allowChangeIndex = args.indexOf('--allow-change');
      if (allowChangeIndex !== -1) {
        result = { ...result, allowChange: [args[allowChangeIndex + 1]] };
      }
    } else if (args.includes('publish-assets')) {
      result = { ...result, _: ['publish-assets'] };

      // Handle publish-specific flags
      if (args.includes('--exclusively')) {
        result = { ...result, exclusively: true };
      }
      if (args.includes('--force')) {
        result = { ...result, force: true };
      }
      const concurrencyIndex = args.findIndex((arg: string) => arg === '--concurrency');
      if (concurrencyIndex !== -1 && args[concurrencyIndex + 1]) {
        result = { ...result, concurrency: parseInt(args[concurrencyIndex + 1], 10) };
      }
    } else if (args.includes('flags')) {
      result = { ...result, _: ['flags'] };
    } else if (args.includes('bootstrap')) {
      result = {
        ...result,
        _: ['bootstrap'],
        ENVIRONMENTS: args.filter((arg: string) => arg.startsWith('aws://')),
        destroy: args.includes('--destroy'),
      };
    }

    // Handle notices flags
    if (args.includes('--notices')) {
      result = { ...result, notices: true };
    } else if (args.includes('--no-notices')) {
      result = { ...result, notices: false };
    }

    // Handle verbose flags
    const verboseCount = args.filter((arg: string) => arg === '-v').length;
    if (verboseCount > 0) {
      result = { ...result, verbose: verboseCount };
    }

    const verboseIndex = args.findIndex((arg: string) => arg === '--verbose');
    if (verboseIndex !== -1 && args[verboseIndex + 1]) {
      result = { ...result, verbose: parseInt(args[verboseIndex + 1], 10) };
    }

    // Handle debug flags
    if (args.includes('--debug-cli')) {
      result = { ...result, debugCli: true };
    }

    // Handle progress flag
    const progressIndex = args.findIndex((arg: string) => arg === '--progress');
    if (progressIndex !== -1 && args[progressIndex + 1]) {
      result = { ...result, progress: args[progressIndex + 1] };
    }

    if (args.includes('--yes')) {
      result = { ...result, yes: true };
    }

    // Handle color flags
    if (args.includes('--no-color')) {
      result = { ...result, noColor: true };
    }
    if (args.includes('--color')) {
      result = { ...result, color: true };
    }

    return Promise.resolve(result);
  }),
}));

// Mock FlagCommandHandler to capture constructor calls
const mockFlagCommandHandlerConstructor = jest.fn();
const mockProcessFlagsCommand = jest.fn().mockResolvedValue(undefined);

jest.mock('../../lib/commands/flags/flags', () => {
  return {
    FlagCommandHandler: jest.fn().mockImplementation((...args) => {
      mockFlagCommandHandlerConstructor(...args);
      return {
        processFlagsCommand: mockProcessFlagsCommand,
      };
    }),
  };
});

describe('exec verbose flag tests', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    // Set up version module for our tests
    jest.mock('../../lib/cli/version', () => ({
      ...originalVersion,
      DISPLAY_VERSION: 'test-version',
      displayVersionMessage: jest.fn().mockResolvedValue(undefined),
    }));
  });

  afterEach(() => {
    // Restore the version module to its original state
    jest.resetModules();
    jest.setMock('../../lib/cli/version', originalVersion);
  });

  test('should not set log level when no verbose flag is present', async () => {
    await exec(['version']);
    expect(CliIoHost.instance().logLevel).toBe('info');
  });

  test('should set DEBUG level with single -v flag', async () => {
    await exec(['-v', 'version']);
    expect(CliIoHost.instance().logLevel).toBe('debug');
  });

  test('should set TRACE level with double -v flag', async () => {
    await exec(['-v', '-v', 'version']);
    expect(CliIoHost.instance().logLevel).toBe('trace');
  });

  test('should set DEBUG level with --verbose=1', async () => {
    await exec(['--verbose', '1', 'version']);
    expect(CliIoHost.instance().logLevel).toBe('debug');
  });

  test('should set TRACE level with --verbose=2', async () => {
    await exec(['--verbose', '2', 'version']);
    expect(CliIoHost.instance().logLevel).toBe('trace');
  });

  test('should set TRACE level with verbose level > 2', async () => {
    await exec(['--verbose', '3', 'version']);
    expect(CliIoHost.instance().logLevel).toBe('trace');
  });

  test('should set DEBUG level with --debug-cli and no verbose flag', async () => {
    await exec(['--debug-cli', 'version']);
    expect(CliIoHost.instance().logLevel).toBe('debug');
  });

  test('should keep TRACE level when --debug-cli is combined with -v -v', async () => {
    await exec(['-v', '-v', '--debug-cli', 'version']);
    expect(CliIoHost.instance().logLevel).toBe('trace');
  });
});

describe('notices configuration tests', () => {
  let mockNoticesCreate: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();

    // Mock the Notices.create method
    mockNoticesCreate = jest.spyOn(Notices, 'create').mockReturnValue({
      refresh: jest.fn().mockResolvedValue(undefined),
      display: jest.fn(),
    } as any);

    // Set up version module for our tests
    jest.mock('../../lib/cli/version', () => ({
      ...originalVersion,
      DISPLAY_VERSION: 'test-version',
      displayVersionMessage: jest.fn().mockResolvedValue(undefined),
    }));
  });

  afterEach(() => {
    mockNoticesCreate.mockRestore();
    // Restore the version module to its original state
    jest.resetModules();
    jest.setMock('../../lib/cli/version', originalVersion);
  });

  test('should send notices to "stderr" when passing --notices flag in CLI', async () => {
    await exec(['--notices', 'version']);

    expect(mockNoticesCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        ioHost: expect.objectContaining({
          noticesDestination: 'stderr',
        }),
      }),
    );
  });

  test('should send notices to "drop" when passing --no-notices in CLI', async () => {
    await exec(['--no-notices', 'version']);

    expect(mockNoticesCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        ioHost: expect.objectContaining({
          noticesDestination: 'drop',
        }),
      }),
    );
  });

  test('should send notices to "drop" when notices: false in settings and no CLI flag is provided', async () => {
    // Mock configuration to return notices: false
    const mockConfig = {
      loadConfigFiles: jest.fn().mockResolvedValue(undefined),
      settings: {
        get: jest.fn().mockImplementation((key: string[]) => {
          if (key[0] === 'notices') return false;
          return undefined;
        }),
      },
      context: {
        get: jest.fn().mockReturnValue([]),
      },
    };

    (Configuration as any).mockImplementation(() => mockConfig);
    Configuration.fromArgsAndFiles = jest.fn().mockImplementation(() => mockConfig);

    await exec(['version']);

    expect(mockNoticesCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        ioHost: expect.objectContaining({
          noticesDestination: 'drop',
        }),
      }),
    );
  });

  test.each([
    {
      envVar: 'TEAMCITY_VERSION',
      description: 'TeamCity',
      scenarios: [
        {
          name: 'should send notices to "drop" by default when no settings or CLI flags are provided',
          configNotices: undefined,
          cliArgs: ['version'],
          expectedDestination: 'drop',
        },
        {
          name: 'should send notices to "stderr" when config setting notices=true',
          configNotices: true,
          cliArgs: ['version'],
          expectedDestination: 'stderr',
        },
        {
          name: 'should send notices to "stderr" when passing --notices CLI flag',
          configNotices: undefined,
          cliArgs: ['--notices', 'version'],
          expectedDestination: 'stderr',
        },
        {
          name: 'should send notices to "drop"  when passing --no-notices CLI flag, even when config has notices=true',
          configNotices: true,
          cliArgs: ['--no-notices', 'version'],
          expectedDestination: 'drop',
        },
      ],
    },
    {
      envVar: 'TF_BUILD',
      description: 'Azure DevOps',
      scenarios: [
        {
          name: 'should send notices to "drop" when no settings or CLI flags are provided',
          configNotices: undefined,
          cliArgs: ['version'],
          expectedDestination: 'drop',
        },
        {
          name: 'should send notices to "stderr" config setting notices=true',
          configNotices: true,
          cliArgs: ['version'],
          expectedDestination: 'stderr',
        },
        {
          name: 'should send notices to "stderr" --notices CLI flag',
          configNotices: undefined,
          cliArgs: ['--notices', 'version'],
          expectedDestination: 'stderr',
        },
        {
          name: 'should send notices to "drop" when passing --no-notices CLI flag, even when config has notices=true',
          configNotices: true,
          cliArgs: ['--no-notices', 'version'],
          expectedDestination: 'drop',
        },
      ],
    },
  ])('CI environment with $description', async ({ envVar, scenarios }) => {
    for (const scenario of scenarios) {
      // Store original environment variables
      const originalCI = process.env.CI;
      const originalEnvVar = process.env[envVar];

      // Set CI environment variables
      process.env.CI = '1';
      process.env[envVar] = '1';

      try {
        // Mock configuration
        const mockConfig = {
          loadConfigFiles: jest.fn().mockResolvedValue(undefined),
          settings: {
            get: jest.fn().mockImplementation((key: string[]) => {
              if (key[0] === 'notices') return scenario.configNotices;
              return undefined;
            }),
          },
          context: {
            get: jest.fn().mockReturnValue([]),
          },
        };

        (Configuration as any).mockImplementation(() => mockConfig);
        Configuration.fromArgsAndFiles = jest.fn().mockImplementation(() => mockConfig);

        await exec(scenario.cliArgs);

        expect(mockNoticesCreate).toHaveBeenCalledWith(
          expect.objectContaining({
            ioHost: expect.objectContaining({
              noticesDestination: scenario.expectedDestination,
            }),
          }),
        );
      } finally {
        // Restore original environment variables
        if (originalCI !== undefined) {
          process.env.CI = originalCI;
        } else {
          delete process.env.CI;
        }
        if (originalEnvVar !== undefined) {
          process.env[envVar] = originalEnvVar;
        } else {
          delete process.env[envVar];
        }
      }
    }
  });

  test('should read notices=true setting from configuration', async () => {
    // Mock configuration to return notices: true
    const mockConfig = {
      loadConfigFiles: jest.fn().mockResolvedValue(undefined),
      settings: {
        get: jest.fn().mockImplementation((key: string) => {
          if (key[0] === 'notices') return true;
          return undefined;
        }),
      },
      context: {
        get: jest.fn().mockReturnValue([]),
      },
    };

    (Configuration as any).mockImplementation(() => mockConfig);
    Configuration.fromArgsAndFiles = jest.fn().mockImplementation(() => mockConfig);

    await exec(['version']);

    expect(mockNoticesCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        ioHost: expect.objectContaining({
          noticesDestination: 'stderr',
        }),
      }),
    );
  });

  test('should send notices to "drop" when passing --no-notices in CLI and config set to notices: false', async () => {
    // Mock configuration to return notices: true, but CLI flag should override
    const mockConfig = {
      loadConfigFiles: jest.fn().mockResolvedValue(undefined),
      settings: {
        get: jest.fn().mockImplementation((key: string) => {
          if (key[0] === 'notices') return true;
          return undefined;
        }),
      },
      context: {
        get: jest.fn().mockReturnValue([]),
      },
    };

    (Configuration as any).mockImplementation(() => mockConfig);
    Configuration.fromArgsAndFiles = jest.fn().mockImplementation(() => mockConfig);

    await exec(['--no-notices', 'version']);

    expect(mockNoticesCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        ioHost: expect.objectContaining({
          noticesDestination: 'drop',
        }),
      }),
    );
  });

  test.each([
    { value: undefined, expected: 'stderr', description: 'undefined (autodetection)' },
    { value: false, expected: 'drop', description: 'boolean false' },
    { value: true, expected: 'stderr', description: 'boolean true' },
    // support string "false" as false
    { value: 'false', expected: 'drop', description: 'string "false"' },
    { value: 'truthy', expected: 'stderr', description: 'string "truthy"' },
    { value: 0, expected: 'drop', description: 'numeric 0' },
    { value: 1, expected: 'stderr', description: 'numeric 1' },
    { value: '', expected: 'drop', description: 'empty string' },
    { value: null, expected: 'drop', description: 'null' },
  ])('should send notices to "$expected" config value: $description', async ({ value, expected }) => {
    // Mock configuration to return the test value
    const mockConfig = {
      loadConfigFiles: jest.fn().mockResolvedValue(undefined),
      settings: {
        get: jest.fn().mockImplementation((key: string[]) => {
          if (key[0] === 'notices') return value;
          return undefined;
        }),
      },
      context: {
        get: jest.fn().mockReturnValue([]),
      },
    };

    (Configuration as any).mockImplementation(() => mockConfig);
    Configuration.fromArgsAndFiles = jest.fn().mockImplementation(() => mockConfig);

    await exec(['version']);

    expect(mockNoticesCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        ioHost: expect.objectContaining({
          noticesDestination: expected,
        }),
      }),
    );
  });

  test('should convert language alias to full language name', async () => {
    const migrateSpy = jest.spyOn(cdkToolkitModule.CdkToolkit.prototype, 'migrate').mockResolvedValue();

    await exec(['migrate', '--language', 'ts', '--stack-name', 'sampleStack']);

    expect(migrateSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        language: 'typescript',
      }),
    );
  });
});

describe('gc command tests', () => {
  let originalCliIoHostInstance: any;

  beforeEach(() => {
    jest.clearAllMocks();
    originalCliIoHostInstance = CliIoHost.instance;
  });

  afterEach(() => {
    CliIoHost.instance = originalCliIoHostInstance;
  });

  test('should warn when --role-arn is used with gc command', async () => {
    const gcSpy = jest.spyOn(cdkToolkitModule.CdkToolkit.prototype, 'garbageCollect').mockResolvedValue();

    // Make exec use our TestIoHost and adds properties to TestIoHost to match CliIoHost
    const warnSpy = jest.fn();
    (ioHost as any).defaults = { warn: warnSpy, debug: jest.fn(), result: jest.fn() };
    (ioHost as any).asIoHelper = () => ioHelper;
    (ioHost as any).logLevel = 'info';
    jest.spyOn(CliIoHost, 'instance').mockReturnValue(ioHost as any);

    const mockConfig = {
      loadConfigFiles: jest.fn().mockResolvedValue(undefined),
      settings: {
        get: jest.fn().mockImplementation((key: string[]) => {
          if (key[0] === 'unstable') return ['gc'];
          return [];
        }),
      },
      context: {
        get: jest.fn().mockReturnValue([]),
      },
    };

    Configuration.fromArgsAndFiles = jest.fn().mockResolvedValue(mockConfig);

    await exec(['gc', '--unstable=gc', '--role-arn', 'arn:aws:iam::123456789012:role/TestRole']);

    expect(warnSpy).toHaveBeenCalledWith(
      'The --role-arn option is not supported for the gc command and will be ignored.',
    );
    expect(gcSpy).toHaveBeenCalled();
  });
});

describe('bootstrap --destroy routing', () => {
  let originalCliIoHostInstance: any;

  beforeEach(() => {
    jest.clearAllMocks();
    originalCliIoHostInstance = CliIoHost.instance;
  });

  afterEach(() => {
    CliIoHost.instance = originalCliIoHostInstance;
  });

  test('calls CdkToolkit.bootstrapDestroy with the qualifier, and not bootstrap', async () => {
    const bootstrapDestroySpy = jest.spyOn(cdkToolkitModule.CdkToolkit.prototype, 'bootstrapDestroy').mockResolvedValue();
    const bootstrapSpy = jest.spyOn(cdkToolkitModule.CdkToolkit.prototype, 'bootstrap').mockResolvedValue();

    (ioHost as any).defaults = { warn: jest.fn(), debug: jest.fn(), result: jest.fn() };
    (ioHost as any).asIoHelper = () => ioHelper;
    (ioHost as any).logLevel = 'info';
    jest.spyOn(CliIoHost, 'instance').mockReturnValue(ioHost as any);

    const mockConfig = {
      loadConfigFiles: jest.fn().mockResolvedValue(undefined),
      settings: {
        get: jest.fn().mockReturnValue([]),
      },
      context: {
        get: jest.fn().mockImplementation((key: string) => {
          if (key === '@aws-cdk/core:bootstrapQualifier') return 'myqualifier';
          return [];
        }),
      },
    };

    Configuration.fromArgsAndFiles = jest.fn().mockResolvedValue(mockConfig);

    await exec(['bootstrap', '--destroy', 'aws://123456789012/us-east-1']);

    expect(bootstrapDestroySpy).toHaveBeenCalledWith(['aws://123456789012/us-east-1'], { qualifier: 'myqualifier' });
    expect(bootstrapSpy).not.toHaveBeenCalled();
  });
});

describe('publish-assets command tests', () => {
  let originalCliIoHostInstance: any;

  beforeEach(() => {
    jest.clearAllMocks();
    originalCliIoHostInstance = CliIoHost.instance;
  });

  afterEach(() => {
    CliIoHost.instance = originalCliIoHostInstance;
  });

  test('throw error when unstable flag is not set', async () => {
    const publishSpy = jest.spyOn(cdkToolkitModule.CdkToolkit.prototype, 'publishAssets').mockResolvedValue(undefined);

    (ioHost as any).defaults = { warn: jest.fn(), debug: jest.fn(), result: jest.fn() };
    (ioHost as any).asIoHelper = () => ioHelper;
    (ioHost as any).logLevel = 'info';
    jest.spyOn(CliIoHost, 'instance').mockReturnValue(ioHost as any);

    const mockConfig = {
      loadConfigFiles: jest.fn().mockResolvedValue(undefined),
      settings: {
        get: jest.fn().mockImplementation((key: string[]) => {
          if (key[0] === 'unstable') return []; // No unstable flags set
          return [];
        }),
      },
      context: {
        get: jest.fn().mockReturnValue([]),
      },
    };

    Configuration.fromArgsAndFiles = jest.fn().mockResolvedValue(mockConfig);

    await expect(exec(['publish-assets'])).rejects.toThrow(/Unstable feature use.*publish-assets.*unstable/);
    expect(publishSpy).not.toHaveBeenCalled();
  });

  test('should pass options to publish method', async () => {
    const publishSpy = jest.spyOn(cdkToolkitModule.CdkToolkit.prototype, 'publishAssets').mockResolvedValue(undefined);

    (ioHost as any).defaults = { warn: jest.fn(), debug: jest.fn(), result: jest.fn(), info: jest.fn() };
    (ioHost as any).asIoHelper = () => ioHelper;
    (ioHost as any).logLevel = 'info';
    jest.spyOn(CliIoHost, 'instance').mockReturnValue(ioHost as any);

    const mockConfig = {
      loadConfigFiles: jest.fn().mockResolvedValue(undefined),
      settings: {
        get: jest.fn().mockImplementation((key: string[]) => {
          if (key[0] === 'unstable') return ['publish-assets'];
          return undefined;
        }),
      },
      context: {
        get: jest.fn().mockReturnValue([]),
      },
    };

    Configuration.fromArgsAndFiles = jest.fn().mockResolvedValue(mockConfig);

    await exec(['publish-assets', '--unstable=publish-assets', '--exclusively', '--force', '--concurrency', '4']);

    expect(publishSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        stacks: expect.objectContaining({
          expand: ExpandStackSelection.NONE,
          patterns: [],
          strategy: StackSelectionStrategy.ALL_STACKS,
        }),
        force: true,
        concurrency: 4,
      }),
    );
  });
});

describe('validate command tests', () => {
  let originalCliIoHostInstance: any;
  let validateSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    originalCliIoHostInstance = CliIoHost.instance;

    (ioHost as any).defaults = { warn: jest.fn(), debug: jest.fn(), result: jest.fn(), info: jest.fn() };
    (ioHost as any).asIoHelper = () => ioHelper;
    (ioHost as any).logLevel = 'info';
    jest.spyOn(CliIoHost, 'instance').mockReturnValue(ioHost as any);

    Configuration.fromArgsAndFiles = jest.fn().mockResolvedValue({
      loadConfigFiles: jest.fn().mockResolvedValue(undefined),
      settings: {
        get: jest.fn().mockImplementation((key: string[]) => {
          if (key[0] === 'unstable') return ['validate'];
          return undefined;
        }),
      },
      context: {
        get: jest.fn().mockReturnValue([]),
        set: jest.fn(),
      },
    });

    validateSpy = jest.spyOn(cdkToolkitModule.CdkToolkit.prototype, 'validate').mockResolvedValue(0);
  });

  afterEach(() => {
    CliIoHost.instance = originalCliIoHostInstance;
  });

  /**
   * Stand in for the yargs parser with a `validate` argv. The parser is mocked for this whole
   * suite, so the flag has to be handed to `exec` already parsed.
   */
  function givenValidateArgv(overrides: Record<string, unknown>) {
    jest.mocked(parseCommandLineArguments).mockResolvedValueOnce({
      _: ['validate'],
      STACKS: [],
      ...overrides,
    });
  }

  test.each([true, false])('--online-warnings=%p reaches the validate handler', async (shouldShow) => {
    givenValidateArgv({ 'online-warnings': shouldShow });

    await exec(['validate']);

    expect(validateSpy).toHaveBeenCalledWith(expect.objectContaining({ onlineWarnings: shouldShow }));
  });

  test('the other validate options still come through alongside it', async () => {
    givenValidateArgv({ 'online-warnings': true, 'online': false, 'watch': true, 'STACKS': ['MyStack'] });

    await exec(['validate']);

    expect(validateSpy).toHaveBeenCalledWith(expect.objectContaining({
      onlineWarnings: true,
      online: false,
      watch: true,
      stacks: expect.objectContaining({ patterns: ['MyStack'] }),
    }));
  });
});

describe('AI agent progress auto-default', () => {
  let originalFromArgsAndFiles: typeof Configuration.fromArgsAndFiles;
  let deploySpy: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    guessAgentMock.mockReturnValue(undefined);
    // A Configuration mock that reflects the command line arguments, like the real one
    originalFromArgsAndFiles = Configuration.fromArgsAndFiles;
    Configuration.fromArgsAndFiles = jest.fn().mockImplementation((_ioHelper: any, props: any) => ({
      loadConfigFiles: jest.fn().mockResolvedValue(undefined),
      settings: {
        get: jest.fn().mockImplementation((key: string[]) =>
          key[0] === 'progress' ? props?.commandLineArguments?.progress : undefined),
      },
      context: {
        get: jest.fn().mockReturnValue([]),
      },
    }));
    deploySpy = jest.spyOn(cdkToolkitModule.CdkToolkit.prototype, 'deploy').mockResolvedValue();
  });

  afterEach(() => {
    Configuration.fromArgsAndFiles = originalFromArgsAndFiles;
    deploySpy.mockRestore();
  });

  test('defaults to errors-only progress when an agent is detected', async () => {
    guessAgentMock.mockReturnValue(true);

    await exec(['deploy']);

    expect(CliIoHost.instance().stackProgress).toBe(StackActivityProgress.ERRORS_ONLY);
  });

  test('does not change progress when no agent is detected', async () => {
    await exec(['deploy']);

    expect(CliIoHost.instance().stackProgress).not.toBe(StackActivityProgress.ERRORS_ONLY);
  });

  test('an explicit progress preference wins over agent detection', async () => {
    guessAgentMock.mockReturnValue(true);

    await exec(['deploy', '--progress', 'events']);

    expect(CliIoHost.instance().stackProgress).toBe(StackActivityProgress.EVENTS);
  });

  test('verbose mode wins over agent detection', async () => {
    guessAgentMock.mockReturnValue(true);

    await exec(['deploy', '-v']);

    expect(CliIoHost.instance().stackProgress).not.toBe(StackActivityProgress.ERRORS_ONLY);
  });
});

describe('--yes', () => {
  test('when --yes option is provided, CliIoHost is using autoRespond', async () => {
    // GIVEN
    const migrateSpy = jest.spyOn(cdkToolkitModule.CdkToolkit.prototype, 'deploy').mockResolvedValue();
    const execSpy = jest.spyOn(CliIoHost, 'instance');

    // WHEN
    await exec(['deploy', '--yes']);

    // THEN
    expect(execSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        autoRespond: true,
      }),
      true,
    );

    migrateSpy.mockRestore();
    execSpy.mockRestore();
  });
});

describe('flags command tests', () => {
  let mockConfig: any;
  let flagsSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    mockFlagCommandHandlerConstructor.mockClear();
    mockProcessFlagsCommand.mockClear();

    flagsSpy = jest.spyOn(Toolkit.prototype, 'flags').mockResolvedValue([]);

    mockConfig = {
      loadConfigFiles: jest.fn().mockResolvedValue(undefined),
      settings: {
        get: jest.fn().mockImplementation((key: string[]) => {
          if (key[0] === 'unstable') return ['flags'];
          return undefined;
        }),
      },
      context: {
        all: {
          myContextParam: 'testValue',
        },
        get: jest.fn().mockReturnValue([]),
      },
    };

    Configuration.fromArgsAndFiles = jest.fn().mockResolvedValue(mockConfig);
  });

  afterEach(() => {
    flagsSpy.mockRestore();
  });

  test('passes the app resolved from all configuration sources to FlagCommandHandler', async () => {
    // GIVEN
    const settings: Record<string, any> = { unstable: ['flags'], app: 'node resolved-app.js' };
    mockConfig.settings.get.mockImplementation(([key]: string[]) => settings[key]);

    // WHEN
    await exec(['flags', '--unstable=flags', '--set', '--recommended', '--all']);

    // THEN
    expect(mockFlagCommandHandlerConstructor.mock.calls[0][2]).toMatchObject({ app: 'node resolved-app.js' });
  });

  test('passes CLI context to FlagCommandHandler', async () => {
    // WHEN
    await exec([
      'flags',
      '--unstable=flags',
      '--set',
      '--recommended',
      '--all',
      '-c', 'myContextParam=testValue',
      '--yes',
    ]);

    // THEN
    expect(mockFlagCommandHandlerConstructor).toHaveBeenCalledWith(
      expect.anything(), // flagsData
      expect.anything(), // ioHelper
      expect.anything(), // args
      expect.anything(), // toolkit
      mockConfig.context.all, // cliContextValues
    );
    expect(mockProcessFlagsCommand).toHaveBeenCalled();
  });
});

describe('color output flag tests', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    delete process.env.FORCE_COLOR;
    jest.mock('../../lib/cli/version', () => ({
      ...originalVersion,
      DISPLAY_VERSION: 'test-version',
      displayVersionMessage: jest.fn().mockResolvedValue(undefined),
    }));
  });

  afterEach(() => {
    delete process.env.FORCE_COLOR;
    jest.resetModules();
    jest.setMock('../../lib/cli/version', originalVersion);
  });

  test('should disable colors when --no-color is passed', async () => {
    await exec(['--no-color', 'version']);
    expect(process.env.FORCE_COLOR).toBe('0');
  });

  test('should enable colors when --color is passed', async () => {
    await exec(['--color', 'version']);
    expect(process.env.FORCE_COLOR).toBe('3');
  });

  test('--no-color should take priority over --color', async () => {
    await exec(['--color', '--no-color', 'version']);
    expect(process.env.FORCE_COLOR).toBe('0');
  });
});

describe('allowChange', () => {
  let originalFromArgsAndFiles: typeof Configuration.fromArgsAndFiles;
  let deploySpy: jest.SpyInstance;
  let diffSpy: jest.SpyInstance;

  // A Configuration mock whose settings hold the given `allowChange` value, as if read from cdk.json
  function mockAllowChangeSetting(value: unknown) {
    Configuration.fromArgsAndFiles = jest.fn().mockImplementation(() => ({
      loadConfigFiles: jest.fn().mockResolvedValue(undefined),
      settings: {
        get: jest.fn().mockImplementation((key: string[]) => (key[0] === 'allowChange' ? value : undefined)),
      },
      context: {
        get: jest.fn().mockReturnValue([]),
      },
    }));
  }

  beforeEach(() => {
    jest.clearAllMocks();
    originalFromArgsAndFiles = Configuration.fromArgsAndFiles;
    deploySpy = jest.spyOn(cdkToolkitModule.CdkToolkit.prototype, 'deploy').mockResolvedValue();
    diffSpy = jest.spyOn(cdkToolkitModule.CdkToolkit.prototype, 'diff').mockResolvedValue(0);
  });

  afterEach(() => {
    Configuration.fromArgsAndFiles = originalFromArgsAndFiles;
    deploySpy.mockRestore();
    diffSpy.mockRestore();
  });

  test('is passed to deploy', async () => {
    mockAllowChangeSetting(['destructive=AWS::ApiGateway::Deployment']);

    await exec(['deploy']);

    expect(deploySpy).toHaveBeenCalledWith(expect.objectContaining({ allowChange: ['destructive=AWS::ApiGateway::Deployment'] }));
  });

  test('is passed to diff', async () => {
    mockAllowChangeSetting(['destructive=AWS::ApiGateway::Deployment']);

    await exec(['diff']);

    expect(diffSpy).toHaveBeenCalledWith(expect.objectContaining({ allowChange: ['destructive=AWS::ApiGateway::Deployment'] }));
  });

  test('passes the values from the command line to diff, to warn about values that select nothing', async () => {
    mockAllowChangeSetting(['AWS::ApiGateway::Deployment', 'MyStack/MyApi']);

    await exec(['diff', '--allow-change', 'MyStack/MyApi']);

    expect(diffSpy).toHaveBeenCalledWith(expect.objectContaining({
      allowChange: ['AWS::ApiGateway::Deployment', 'MyStack/MyApi'],
      allowChangeFromCommandLine: ['MyStack/MyApi'],
    }));
  });

  test('passes no values from the command line to diff when they only come from cdk.json', async () => {
    mockAllowChangeSetting(['AWS::ApiGateway::Deployment']);

    await exec(['diff']);

    expect(diffSpy).toHaveBeenCalledWith(expect.objectContaining({ allowChangeFromCommandLine: undefined }));
  });

  test.each([['deploy'], ['diff']])('rejects an invalid value before running %s', async (command) => {
    mockAllowChangeSetting(['destrucitve=AWS::ApiGateway::Deployment']);

    await expect(exec([command])).rejects.toThrow("unknown check 'destrucitve'");
    expect(deploySpy).not.toHaveBeenCalled();
    expect(diffSpy).not.toHaveBeenCalled();
  });
});
