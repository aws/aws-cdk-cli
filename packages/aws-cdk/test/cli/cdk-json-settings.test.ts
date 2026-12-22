import * as os from 'os';
import * as path from 'path';
import type { JsonSchemaProperty } from '@aws-cdk/user-input-gen';
import * as fs from 'fs-extra';
import { CDK_JSON_SETTINGS } from '../../lib/cli/cdk-json-settings';
import { makeConfig } from '../../lib/cli/cli-config';
import { parseCommandLineArguments } from '../../lib/cli/parse-command-line-arguments';
import type { Arguments } from '../../lib/cli/user-configuration';
import { Command, commandLineArgumentsToSettings, Configuration } from '../../lib/cli/user-configuration';
import { TestIoHost } from '../_helpers/io-host';

// The home directory is where the CLI looks for the user configuration
jest.mock('os', () => ({ ...jest.requireActual('os'), homedir: jest.fn() }));

/**
 * The command to load the configuration for when checking a setting, for the
 * settings that `deploy` does not read.
 */
const COMMAND_FOR: Record<string, string> = {
  language: 'init',
  quiet: 'synth',
  toolkitBucket: 'bootstrap',
};

/**
 * Settings the CLI reads from the merged settings, but that have no effect in
 * `cdk.json` when the given command runs: their command line option has a
 * default, and the default always wins over the file. `notices` had the same
 * problem, see https://github.com/aws/aws-cdk-cli/issues/724.
 *
 * [setting, command, a value for cdk.json that differs from the default]
 */
const OVERRIDDEN_BY_COMMAND_LINE_DEFAULT: Array<[string, string, unknown]> = [
  // Global options, overridden for every command. `lookups` and `staging` are in the user guide.
  ['debugApp', 'deploy', true],
  ['lookups', 'deploy', false],
  ['staging', 'deploy', false],
  ['unstable', 'deploy', ['gc']],
  // Overridden for the only command that reads them. `browser` is in the user guide.
  ['assetBuildConcurrency', 'deploy', 4],
  ['assetPrebuild', 'deploy', false],
  ['browser', 'docs', 'firefox %u'],
  // Overridden for `synth` only, every other command passes the setting on to the app. In the schema.
  ['validation', 'synth', false],
];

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
  browser: 'overridden by the default of --browser',
  debugApp: 'overridden by the default of --debug-app',
  lookups: 'overridden by the default of --lookups',
  staging: 'overridden by the default of --staging',
  unstable: 'overridden by the default of --unstable',
};

/**
 * The settings that share their name with a command. They were settings before
 * command names were kept free for settings of that command, and keep their meaning.
 */
const NAMED_LIKE_A_COMMAND = ['context', 'notices', 'rollback', 'watch'];

let schema: JsonSchemaProperty;
let settingNames: string[];
let workDir: string;
let originalDir: string;

beforeAll(async () => {
  schema = await fs.readJson(path.join(__dirname, '..', '..', 'schema', 'cdk-config.schema.json'));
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
function sampleValue(property: JsonSchemaProperty): unknown {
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

  for (const name of settingNames) {
    const value = sampleValue(schema.properties![name]);
    const { settings, warnings } = await loadConfiguration(COMMAND_FOR[name] ?? 'deploy', { [name]: value });

    expect(warnings).toEqual([]);
    if (JSON.stringify(settings.get([name])) !== JSON.stringify(value)) {
      lost.push(name);
    }
  }

  expect(lost).toEqual([]);
});

// If one of these fails, the setting started to work for that command. Remove it from the list,
// and add it to CDK_JSON_SETTINGS if it is not there yet.
test.each(OVERRIDDEN_BY_COMMAND_LINE_DEFAULT)('%s in cdk.json is overridden by the default of its option for cdk %s', async (name, command, value) => {
  const { settings } = await loadConfiguration(command, { [name]: value });

  expect(settings.get([name])).not.toEqual(value);
});

test('validation in cdk.json is passed on to the app by commands other than synth', async () => {
  const { settings } = await loadConfiguration('deploy', { validation: false });

  expect(settings.get(['validation'])).toEqual(false);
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

// A top-level key named after a command is kept free for settings of that command
test('no setting is named after a command or its alias, except the four that already are', async () => {
  const letters = (name: string) => name.replace(/-/g, '').toLowerCase();
  const commands = Object.entries((await makeConfig()).commands).flatMap(([name, command]) => [name, ...command.aliases ?? []]).map(letters);

  expect(commands).toContain('publishassets');
  expect(settingNames.filter((name) => commands.includes(letters(name)))).toEqual(NAMED_LIKE_A_COMMAND);
});

test('a cdk.json with problems still loads, with a warning for each problem', async () => {
  const { settings, warnings } = await loadConfiguration('deploy', {
    app: 'node app.js',
    requireApproval: 'sometimes',
    toolkitStackNam: 'MyToolkit',
    team: 'platform',
  });

  expect(settings.get(['app'])).toEqual('node app.js');
  expect(settings.get(['requireApproval'])).toEqual('sometimes');
  expect(settings.get(['team'])).toEqual('platform');
  expect(warnings).toEqual([
    "cdk.json: 'requireApproval' should be one of 'never', 'any-change', 'broadening', 'destructive', got 'sometimes'",
    "cdk.json: unknown key 'toolkitStackNam', did you mean 'toolkitStackName'?",
  ]);
});

test('the user configuration is validated like cdk.json', async () => {
  await fs.writeJson(path.join(workDir, '.cdk.json'), { profile: 'dev', notices: 0 });

  const { settings, warnings } = await loadConfiguration('deploy', { app: 'node app.js' });

  expect(settings.get(['profile'])).toEqual('dev');
  expect(warnings).toEqual(["~/.cdk.json: 'notices' should be of type boolean or string, got number"]);
});
