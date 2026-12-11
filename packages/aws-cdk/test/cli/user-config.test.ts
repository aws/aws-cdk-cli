/* eslint-disable import/order */
import * as os from 'os';
import * as fs_path from 'path';
import * as fs from 'fs-extra';
import type { Arguments, Command } from '../../lib/cli/user-configuration';
import {
  Configuration,
  PROJECT_CONFIG,
  PROJECT_CONFIG_YAML,
  PROJECT_CONTEXT,
  USER_DEFAULTS_YAML,
} from '../../lib/cli/user-configuration';
import { parseCommandLineArguments } from '../../lib/cli/parse-command-line-arguments';
import { TestIoHost, expectIoMsg } from '../_helpers/io-host';

// mock fs deeply
jest.mock('fs-extra');
const mockedFs = jest.mocked(fs, { shallow: true });

const USER_CONFIG = fs_path.join(os.homedir(), '.cdk.json');

const ioHost = new TestIoHost();
const ioHelper = ioHost.asHelper();

test('correctly parses hotswap overrides', async () => {
  const GIVEN_CONFIG: Map<string, any> = new Map([
    [PROJECT_CONFIG, {
      project: 'foobar',
    }],
    [USER_CONFIG, {
      project: 'foo',
      test: 'bar',
    }],
  ]);

  // WHEN
  mockedFs.pathExists.mockImplementation(path => {
    return GIVEN_CONFIG.has(path);
  });
  mockedFs.readJSON.mockImplementation(((path: string) => {
    return GIVEN_CONFIG.get(path);
  }) as any);

  const config = await Configuration.fromArgsAndFiles(ioHelper, {
    commandLineArguments: {
      _: ['deploy'] as unknown as [Command, ...string[]],
      hotswapEcsMinimumHealthyPercent: 50,
      hotswapEcsMaximumHealthyPercent: 250,
      hotswapEcsStabilizationTimeoutSeconds: 20,
    },
  });
  expect(config.settings.get(['hotswap', 'ecs', 'minimumHealthyPercent'])).toEqual(50);
  expect(config.settings.get(['hotswap', 'ecs', 'maximumHealthyPercent'])).toEqual(250);
  expect(config.settings.get(['hotswap', 'ecs', 'stabilizationTimeoutSeconds'])).toEqual(20);
});

test('load settings from both files if available', async () => {
  // GIVEN
  const GIVEN_CONFIG: Map<string, any> = new Map([
    [PROJECT_CONFIG, {
      project: 'foobar',
    }],
    [USER_CONFIG, {
      project: 'foo',
      test: 'bar',
    }],
  ]);

  // WHEN
  mockedFs.pathExists.mockImplementation(path => {
    return GIVEN_CONFIG.has(path);
  });
  mockedFs.readJSON.mockImplementation(((path: string) => {
    return GIVEN_CONFIG.get(path);
  }) as any);

  const config = await Configuration.fromArgsAndFiles(ioHelper);

  // THEN
  expect(config.settings.get(['project'])).toBe('foobar');
  expect(config.settings.get(['test'])).toBe('bar');
});

test('load context from all 3 files if available', async () => {
  // GIVEN
  const GIVEN_CONFIG: Map<string, any> = new Map([
    [PROJECT_CONFIG, {
      context: {
        project: 'foobar',
      },
    }],
    [PROJECT_CONTEXT, {
      foo: 'bar',
    }],
    [USER_CONFIG, {
      context: {
        test: 'bar',
      },
    }],
  ]);

  // WHEN
  mockedFs.pathExists.mockImplementation(path => {
    return GIVEN_CONFIG.has(path);
  });
  mockedFs.readJSON.mockImplementation(((path: string) => {
    return GIVEN_CONFIG.get(path);
  }) as any);

  const config = await Configuration.fromArgsAndFiles(ioHelper);

  // THEN
  expect(config.context.get('project')).toBe('foobar');
  expect(config.context.get('foo')).toBe('bar');
  expect(config.context.get('test')).toBe('bar');
});

test('contextSourceFiles lists all files that contain context values', async () => {
  // GIVEN
  const GIVEN_CONFIG: Map<string, any> = new Map([
    [PROJECT_CONFIG, {
      context: {
        project: 'foobar',
      },
    }],
    [PROJECT_CONTEXT, {
      foo: 'bar',
    }],
    [USER_CONFIG, {
      context: {
        test: 'bar',
      },
    }],
  ]);

  // WHEN
  mockedFs.pathExists.mockImplementation(path => {
    return GIVEN_CONFIG.has(path);
  });
  mockedFs.readJSON.mockImplementation(((path: string) => {
    return GIVEN_CONFIG.get(path);
  }) as any);

  const config = await Configuration.fromArgsAndFiles(ioHelper);

  // THEN
  expect(config.contextSourceFiles).toEqual([PROJECT_CONFIG, PROJECT_CONTEXT, '~/.cdk.json']);
});

test('contextSourceFiles does not list files without context values', async () => {
  // GIVEN cdk.json has settings but no context, and only cdk.context.json has context
  const GIVEN_CONFIG: Map<string, any> = new Map([
    [PROJECT_CONFIG, {
      project: 'foobar',
    }],
    [PROJECT_CONTEXT, {
      foo: 'bar',
    }],
  ]);

  // WHEN
  mockedFs.pathExists.mockImplementation(path => {
    return GIVEN_CONFIG.has(path);
  });
  mockedFs.readJSON.mockImplementation(((path: string) => {
    return GIVEN_CONFIG.get(path);
  }) as any);

  const config = await Configuration.fromArgsAndFiles(ioHelper);

  // THEN
  expect(config.contextSourceFiles).toEqual([PROJECT_CONTEXT]);
});

test('throws an error if the `build` key is specified in the user config', async () => {
  // GIVEN
  const GIVEN_CONFIG: Map<string, any> = new Map([
    [USER_CONFIG, {
      build: 'foobar',
    }],
  ]);

  // WHEN
  mockedFs.pathExists.mockImplementation(path => {
    return GIVEN_CONFIG.has(path);
  });
  mockedFs.readJSON.mockImplementation(((path: string) => {
    return GIVEN_CONFIG.get(path);
  }) as any);

  // THEN
  await expect(Configuration.fromArgsAndFiles(ioHelper)).rejects.toEqual(new Error('The `build` key cannot be specified in the user config (~/.cdk.json), specify it in the project config (cdk.json) instead'));
});

test('Can specify the `quiet` key in the user config', async () => {
  // GIVEN
  const GIVEN_CONFIG: Map<string, any> = new Map([
    [USER_CONFIG, {
      quiet: true,
    }],
  ]);

  // WHEN
  mockedFs.pathExists.mockImplementation(path => {
    return GIVEN_CONFIG.has(path);
  });
  mockedFs.readJSON.mockImplementation(((path: string) => {
    return GIVEN_CONFIG.get(path);
  }) as any);

  // THEN
  const config = await Configuration.fromArgsAndFiles(ioHelper);

  expect(config.settings.get(['quiet'])).toBe(true);
});

test('array settings are not overridden by yarg defaults', async () => {
  // GIVEN
  const GIVEN_CONFIG: Map<string, any> = new Map([
    [PROJECT_CONFIG, {
      plugin: ['dummy'],
    }],
  ]);
  const argsWithPlugin: Arguments = await parseCommandLineArguments(['ls', '--plugin', '[]']);
  const argsWithoutPlugin: Arguments= await parseCommandLineArguments(['ls']);

  // WHEN
  mockedFs.pathExists.mockImplementation(path => {
    return GIVEN_CONFIG.has(path);
  });
  mockedFs.readJSON.mockImplementation(((path: string) => {
    return GIVEN_CONFIG.get(path);
  }) as any);

  const configWithPlugin = await Configuration.fromArgsAndFiles(ioHelper, { commandLineArguments: argsWithPlugin });
  const configWithoutPlugin = await Configuration.fromArgsAndFiles(ioHelper, { commandLineArguments: argsWithoutPlugin });

  // THEN
  expect(configWithPlugin.settings.get(['plugin'])).toEqual(['[]']);
  expect(configWithoutPlugin.settings.get(['plugin'])).toEqual(['dummy']);
});

test('a `debug: true` config file setting implies both debug targets', async () => {
  // GIVEN
  const GIVEN_CONFIG: Map<string, any> = new Map([
    [PROJECT_CONFIG, {
      debug: true,
    }],
  ]);

  // WHEN
  mockedFs.pathExists.mockImplementation(path => {
    return GIVEN_CONFIG.has(path);
  });
  mockedFs.readJSON.mockImplementation(((path: string) => {
    return GIVEN_CONFIG.get(path);
  }) as any);

  const config = await Configuration.fromArgsAndFiles(ioHelper);

  // THEN
  expect(config.settings.get(['debugApp'])).toBe(true);
  expect(config.settings.get(['debugCli'])).toBe(true);
});

describe('YAML config files', () => {
  const USER_CONFIG_YAML = fs_path.join(os.homedir(), '.cdk.yaml');

  /**
   * Serve the given files, parsing YAML ones for real and handing JSON ones
   * back as already-parsed objects, the way the tests above do.
   */
  function givenFiles(files: Map<string, any>) {
    mockedFs.pathExists.mockImplementation(path => {
      return files.has(path as string);
    });
    mockedFs.readJSON.mockImplementation(((path: string) => {
      return files.get(path);
    }) as any);
    mockedFs.readFile.mockImplementation(((path: string) => {
      return Promise.resolve(files.get(path));
    }) as any);
  }

  test('settings are read from cdk.yaml', async () => {
    // GIVEN
    givenFiles(new Map<string, any>([
      [PROJECT_CONFIG_YAML, [
        '# which app to synth',
        'app: node bin/app.js',
        'quiet: true',
      ].join('\n')],
    ]));

    // WHEN
    const config = await Configuration.fromArgsAndFiles(ioHelper);

    // THEN
    expect(config.settings.get(['app'])).toEqual('node bin/app.js');
    expect(config.settings.get(['quiet'])).toBe(true);
  });

  test('settings are read from cdk.yml, and cdk.yaml wins over it with a warning', async () => {
    // GIVEN
    givenFiles(new Map<string, any>([
      ['cdk.yml', 'app: from yml\n'],
    ]));

    // WHEN
    const onlyYml = await Configuration.fromArgsAndFiles(ioHelper);

    // THEN
    expect(onlyYml.settings.get(['app'])).toEqual('from yml');

    // GIVEN
    ioHost.notifySpy.mockClear();
    givenFiles(new Map<string, any>([
      [PROJECT_CONFIG_YAML, 'app: from yaml\n'],
      ['cdk.yml', 'app: from yml\n'],
    ]));

    // WHEN
    const both = await Configuration.fromArgsAndFiles(ioHelper);

    // THEN
    expect(both.settings.get(['app'])).toEqual('from yaml');
    expect(ioHost.notifySpy).toHaveBeenCalledWith(expectIoMsg(
      expect.stringMatching(/ignoring .*cdk\.yml because .*cdk\.yaml also exists/),
      'warn',
    ));
  });

  test('context is read from cdk.yaml and ~/.cdk.yaml', async () => {
    // GIVEN
    givenFiles(new Map<string, any>([
      [PROJECT_CONFIG_YAML, 'context:\n  # a comment\n  project-key: project-value\n'],
      [USER_CONFIG_YAML, 'context:\n  user-key: user-value\n'],
    ]));

    // WHEN
    const config = await Configuration.fromArgsAndFiles(ioHelper);

    // THEN
    expect(config.context.get('project-key')).toEqual('project-value');
    expect(config.context.get('user-key')).toEqual('user-value');
    // Reported under the name they are configured by, not the expanded path,
    // which is how the JSON spelling has always been reported.
    expect(config.contextSourceFiles).toEqual([PROJECT_CONFIG_YAML, USER_DEFAULTS_YAML]);
  });

  test('with both a JSON and a YAML project config, JSON still wins and the YAML one is called out', async () => {
    // GIVEN
    ioHost.notifySpy.mockClear();
    givenFiles(new Map<string, any>([
      [PROJECT_CONFIG, { app: 'from json' }],
      [PROJECT_CONFIG_YAML, 'app: from yaml\n'],
    ]));

    // WHEN
    const config = await Configuration.fromArgsAndFiles(ioHelper);

    // THEN
    expect(config.settings.get(['app'])).toEqual('from json');
    expect(ioHost.notifySpy).toHaveBeenCalledWith(expectIoMsg(
      expect.stringMatching(/ignoring .*cdk\.yaml because .*cdk\.json also exists/),
      'warn',
    ));
  });

  test('the `build` key error names the YAML file the user actually has', async () => {
    // GIVEN
    givenFiles(new Map<string, any>([
      [USER_CONFIG_YAML, 'build: foobar\n'],
    ]));

    // THEN
    await expect(Configuration.fromArgsAndFiles(ioHelper)).rejects.toThrow(
      'The `build` key cannot be specified in the user config (~/.cdk.yaml), specify it in the project config (cdk.json) instead',
    );
  });

  test('JSON is still read when no YAML file is present', async () => {
    // GIVEN
    givenFiles(new Map<string, any>([
      [PROJECT_CONFIG, { app: 'from json' }],
    ]));

    // WHEN
    const config = await Configuration.fromArgsAndFiles(ioHelper);

    // THEN
    expect(config.settings.get(['app'])).toEqual('from json');
  });
});
