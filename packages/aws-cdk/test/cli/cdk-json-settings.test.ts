import * as os from 'os';
import * as path from 'path';
import * as fs from 'fs-extra';
import { CDK_JSON_SETTINGS } from '../../lib/cli/cdk-json-settings';
import { parseCommandLineArguments } from '../../lib/cli/parse-command-line-arguments';
import type { Arguments } from '../../lib/cli/user-configuration';
import { Command, commandLineArgumentsToSettings, Configuration } from '../../lib/cli/user-configuration';
import type { ConfigSchema } from '../../lib/cli/validate-config';
import { CONFIG_SCHEMA_PATH, findConfigurationProblems } from '../../lib/cli/validate-config';
import { TestIoHost } from '../_helpers/io-host';

// The home directory is where the CLI looks for the user configuration
jest.mock('os', () => ({ ...jest.requireActual('os'), homedir: jest.fn() }));

/**
 * The command that reads a setting, for the settings that not every command reads.
 */
const COMMAND_FOR: Record<string, string> = {
  browser: 'docs',
  language: 'init',
  quiet: 'synth',
  validation: 'synth',
  toolkitBucket: 'bootstrap',
};

/**
 * Settings the CLI reads from the merged settings, but that have no effect in
 * `cdk.json` today: their command line option has a default, and the default
 * always wins over the file. `notices` had the same problem, see
 * https://github.com/aws/aws-cdk-cli/issues/724.
 *
 * The value is what to put in `cdk.json` to see the default win.
 */
const OVERRIDDEN_BY_COMMAND_LINE_DEFAULT: Record<string, unknown> = {
  // In the schema, because the user guide documents them
  browser: 'firefox %u',
  lookups: false,
  staging: false,
  // Not in the schema
  assetBuildConcurrency: 4,
  assetPrebuild: false,
  debugApp: true,
  unstable: ['gc'],
  validation: false,
};

/**
 * Settings the command line arguments are converted to that `cdk.json` cannot set.
 */
const NOT_A_CDK_JSON_SETTING: Record<string, string> = {
  bundlingStacks: 'computed from the command and its stacks on every run',
  debugCli: 'the CLI reads --debug-cli from argv, only `cdk doctor` reports the setting',
  ignoreNoStacks: 'the CLI reads --ignore-no-stacks from argv',
  verbose: 'the CLI reads --verbose from argv, only `cdk doctor` reports the setting',
  assetBuildConcurrency: 'overridden by the default of --asset-build-concurrency',
  assetPrebuild: 'overridden by the default of --asset-prebuild',
  debugApp: 'overridden by the default of --debug-app',
  unstable: 'overridden by the default of --unstable',
  validation: 'overridden by the default of --validation',
};

let schema: ConfigSchema;
let settingNames: string[];
let workDir: string;
let originalDir: string;

beforeAll(async () => {
  schema = await fs.readJson(path.join(__dirname, '..', '..', CONFIG_SCHEMA_PATH));
  settingNames = Object.keys(schema.properties!).filter((name) => name !== '$schema');
});

beforeEach(async () => {
  // An empty directory that is both the project and the home directory, so no real configuration is read
  workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cdk-json-settings'));
  jest.mocked(os.homedir).mockReturnValue(workDir);
  originalDir = process.cwd();
  process.chdir(workDir);
});

afterEach(async () => {
  process.chdir(originalDir);
  await fs.remove(workDir);
});

/**
 * Load the configuration the way the CLI does when `command` runs without options
 */
async function loadConfiguration(command: string, cdkJson: object) {
  await fs.writeJson(path.join(workDir, 'cdk.json'), cdkJson);
  const ioHost = new TestIoHost();
  const configuration = await Configuration.fromArgsAndFiles(ioHost.asHelper(), {
    commandLineArguments: await parseCommandLineArguments([command]) as unknown as Arguments,
  });
  const warnings = ioHost.notifySpy.mock.calls.map(([msg]) => msg).filter((msg) => msg.level === 'warn').map((msg) => msg.message);
  return { settings: configuration.settings, warnings };
}

/**
 * A value that is valid for the schema and differs from the default of the option
 */
function sampleValue(property: ConfigSchema & { default?: unknown }): unknown {
  if (property.enum) {
    return property.enum[property.enum.length - 1];
  }
  switch ([property.type].flat()[0]) {
    case 'string':
      return 'sample';
    case 'number':
      return 7;
    case 'boolean':
      return property.default === undefined ? false : !property.default;
    case 'array':
      return [sampleValue(property.items ?? {})];
    case 'object':
      return Object.fromEntries(Object.entries(property.properties ?? { key: { type: 'string' } })
        .map(([name, nested]) => [name, sampleValue(nested)]));
    default:
      throw new Error(`No sample value for ${JSON.stringify(property)}`);
  }
}

test('the schema has a property for every setting in the table', () => {
  expect(settingNames).toEqual(Object.keys(CDK_JSON_SETTINGS).sort());
});

test('a value from cdk.json reaches the settings for every setting in the schema', async () => {
  const lost: string[] = [];

  for (const name of settingNames.filter((n) => !(n in OVERRIDDEN_BY_COMMAND_LINE_DEFAULT))) {
    const value = sampleValue(schema.properties![name]);
    const { settings, warnings } = await loadConfiguration(COMMAND_FOR[name] ?? 'deploy', { [name]: value });

    expect(findConfigurationProblems({ [name]: value }, schema)).toEqual([]);
    expect(warnings).toEqual([]);
    if (JSON.stringify(settings.get([name])) !== JSON.stringify(value)) {
      lost.push(name);
    }
  }

  expect(lost).toEqual([]);
}, 30_000);

// If one of these fails, the setting started to work: remove it from the list, and add it to CDK_JSON_SETTINGS.
test.each(Object.entries(OVERRIDDEN_BY_COMMAND_LINE_DEFAULT))('%s in cdk.json is overridden by the default of its option', async (name, value) => {
  const { settings } = await loadConfiguration(COMMAND_FOR[name] ?? 'deploy', { [name]: value });

  expect(settings.get([name])).not.toEqual(value);
});

test('every setting the command line arguments are converted to is in the schema, or cannot be set in cdk.json', async () => {
  const fromCommandLine = await commandLineArgumentsToSettings(new TestIoHost().asHelper(), { _: [Command.DEPLOY] });
  const names = Object.keys(fromCommandLine.all);

  expect(names).toContain('requireApproval');
  expect(names.filter((name) => !settingNames.includes(name)).sort()).toEqual(Object.keys(NOT_A_CDK_JSON_SETTING).sort());
});

test('settings that cannot be set in cdk.json are not in the schema', () => {
  expect(settingNames.filter((name) => name in NOT_A_CDK_JSON_SETTING)).toEqual([]);
});

test('debug in cdk.json switches on debugging of the app', async () => {
  const { settings } = await loadConfiguration('synth', { debug: true });

  expect(settings.get(['debugApp'])).toEqual(true);
});

test('a cdk.json with problems still loads, with a warning for each problem', async () => {
  const { settings, warnings } = await loadConfiguration('deploy', {
    app: 'node app.js',
    requireApproval: 'sometimes',
    deploy: { rollback: false },
  });

  expect(settings.get(['app'])).toEqual('node app.js');
  expect(settings.get(['requireApproval'])).toEqual('sometimes');
  expect(warnings).toEqual([
    "cdk.json: 'requireApproval' should be one of 'never', 'any-change', 'broadening', 'destructive', got 'sometimes'",
    "cdk.json: unknown key 'deploy' is not read by the CDK CLI. Put your own values under 'context'.",
  ]);
});

test('the user configuration is validated like cdk.json', async () => {
  await fs.writeJson(path.join(workDir, '.cdk.json'), { profile: 'dev', mine: true });

  const { settings, warnings } = await loadConfiguration('deploy', { app: 'node app.js' });

  expect(settings.get(['profile'])).toEqual('dev');
  expect(warnings).toEqual([
    "~/.cdk.json: unknown key 'mine' is not read by the CDK CLI. Put your own values under 'context'.",
  ]);
});
