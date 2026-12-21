import * as os from 'os';
import * as path from 'path';
import * as fs from 'fs-extra';
import {
  PROJECT_CONFIG,
  PROJECT_CONFIG_YAML,
  isYamlConfigFile,
  readConfigFile,
  readConfigFileIfExists,
  resolveConfigFile,
  resolveProjectConfigFile,
  setConfigValues,
} from '../../lib/util/config-file';

let tmpDir: string;

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cdk-config-file-test-'));
});

afterEach(async () => {
  await fs.remove(tmpDir);
});

function p(fileName: string) {
  return path.join(tmpDir, fileName);
}

describe('isYamlConfigFile', () => {
  test.each([
    ['cdk.yaml', true],
    ['cdk.yml', true],
    ['cdk.YML', true],
    ['cdk.YAML', true],
    ['cdk.json', false],
    ['cdk.context.json', false],
  ])('%s -> %s', (fileName, expected) => {
    expect(isYamlConfigFile(fileName)).toBe(expected);
  });
});

describe('resolveConfigFile', () => {
  test('returns the JSON name when only the JSON file exists', async () => {
    await fs.writeFile(p(PROJECT_CONFIG), '{}');

    await expect(resolveProjectConfigFile(tmpDir)).resolves.toEqual({ fileName: p(PROJECT_CONFIG) });
  });

  test('returns the YAML name when only the YAML file exists', async () => {
    await fs.writeFile(p(PROJECT_CONFIG_YAML), 'app: cdk-app');

    await expect(resolveProjectConfigFile(tmpDir)).resolves.toEqual({ fileName: p(PROJECT_CONFIG_YAML) });
  });

  test('returns the JSON name when neither file exists, so messages keep naming cdk.json', async () => {
    await expect(resolveProjectConfigFile(tmpDir)).resolves.toEqual({ fileName: p(PROJECT_CONFIG) });
  });

  test('JSON keeps winning when both files exist, and the YAML one is reported as ignored', async () => {
    // A project that has both files today is read from the JSON one; that must
    // not change into an error.
    await fs.writeFile(p(PROJECT_CONFIG), '{}');
    await fs.writeFile(p(PROJECT_CONFIG_YAML), 'app: cdk-app');

    await expect(resolveProjectConfigFile(tmpDir)).resolves.toEqual({
      fileName: p(PROJECT_CONFIG),
      ignored: [p(PROJECT_CONFIG_YAML)],
    });
  });

  test('returns the .yml name when only the .yml file exists', async () => {
    await fs.writeFile(p('cdk.yml'), 'app: cdk-app');

    await expect(resolveProjectConfigFile(tmpDir)).resolves.toEqual({ fileName: p('cdk.yml') });
  });

  test('.yaml wins over .yml, and the .yml one is reported as ignored', async () => {
    await fs.writeFile(p(PROJECT_CONFIG_YAML), 'app: from yaml');
    await fs.writeFile(p('cdk.yml'), 'app: from yml');

    await expect(resolveProjectConfigFile(tmpDir)).resolves.toEqual({
      fileName: p(PROJECT_CONFIG_YAML),
      ignored: [p('cdk.yml')],
    });
  });

  test('JSON wins over both YAML spellings, and both are reported as ignored', async () => {
    await fs.writeFile(p(PROJECT_CONFIG), '{}');
    await fs.writeFile(p(PROJECT_CONFIG_YAML), 'app: from yaml');
    await fs.writeFile(p('cdk.yml'), 'app: from yml');

    await expect(resolveProjectConfigFile(tmpDir)).resolves.toEqual({
      fileName: p(PROJECT_CONFIG),
      ignored: [p(PROJECT_CONFIG_YAML), p('cdk.yml')],
    });
  });

  test('expands a home directory reference before testing for existence', async () => {
    // `~/.cdk.json` is not expected to exist in the test environment, but the
    // call must not treat the literal `~` as a directory name either.
    await expect(resolveConfigFile('~/.cdk.json', '~/.cdk.yaml')).resolves.toEqual({ fileName: '~/.cdk.json' });
  });
});

describe('readConfigFile', () => {
  test('parses JSON', async () => {
    await fs.writeFile(p('cdk.json'), JSON.stringify({ app: 'node bin/app.js', context: { foo: 'bar' } }));

    await expect(readConfigFile(p('cdk.json'))).resolves.toEqual({
      app: 'node bin/app.js',
      context: { foo: 'bar' },
    });
  });

  test('parses YAML, including comments which are simply dropped from the data', async () => {
    await fs.writeFile(p('cdk.yaml'), [
      '# the app to synth',
      'app: node bin/app.js',
      'context:',
      '  # why this flag is off',
      '  some-flag: false',
      '  nested:',
      '    list:',
      '      - a',
      '      - b',
    ].join('\n'));

    await expect(readConfigFile(p('cdk.yaml'))).resolves.toEqual({
      app: 'node bin/app.js',
      context: {
        'some-flag': false,
        'nested': { list: ['a', 'b'] },
      },
    });
  });

  test('an empty YAML file reads as no settings', async () => {
    await fs.writeFile(p('cdk.yaml'), '# nothing but a comment\n');

    await expect(readConfigFile(p('cdk.yaml'))).resolves.toEqual({});
  });

  test('invalid YAML is reported against the file name', async () => {
    await fs.writeFile(p('cdk.yaml'), 'app: [unclosed\n');

    await expect(readConfigFile(p('cdk.yaml'))).rejects.toThrow(/cdk\.yaml is not valid YAML/);
  });

  test('a YAML file that is not a map is rejected', async () => {
    await fs.writeFile(p('cdk.yaml'), '- one\n- two\n');

    await expect(readConfigFile(p('cdk.yaml'))).rejects.toThrow(/to hold a map of settings, found a list/);
  });

  test('readConfigFileIfExists returns undefined for an absent file', async () => {
    await expect(readConfigFileIfExists(p('cdk.yaml'))).resolves.toBeUndefined();
    await expect(readConfigFileIfExists(p('cdk.json'))).resolves.toBeUndefined();
  });
});

describe('setConfigValues', () => {
  test('writes JSON with two-space indentation', async () => {
    await fs.writeFile(p('cdk.json'), JSON.stringify({ app: 'node bin/app.js' }, null, 2));

    await setConfigValues(p('cdk.json'), ['context'], { 'a-flag': true });

    expect(await fs.readFile(p('cdk.json'), 'utf-8')).toEqual([
      '{',
      '  "app": "node bin/app.js",',
      '  "context": {',
      '    "a-flag": true',
      '  }',
      '}',
    ].join('\n'));
  });

  test('creates the parent key when it is missing', async () => {
    await fs.writeFile(p('cdk.json'), '{}');

    await setConfigValues(p('cdk.json'), ['context'], { 'a-flag': false });

    await expect(readConfigFile(p('cdk.json'))).resolves.toEqual({ context: { 'a-flag': false } });
  });

  test('keeps YAML comments when updating a value', async () => {
    await fs.writeFile(p('cdk.yaml'), [
      '# The app to synthesize.',
      'app: node bin/app.js',
      '',
      'context:',
      '  # Left off deliberately until the migration lands.',
      '  some-flag: false',
    ].join('\n') + '\n');

    await setConfigValues(p('cdk.yaml'), ['context'], { 'some-flag': true, 'other-flag': true });

    const after = await fs.readFile(p('cdk.yaml'), 'utf-8');
    expect(after).toContain('# The app to synthesize.');
    expect(after).toContain('# Left off deliberately until the migration lands.');
    expect(after).toContain('some-flag: true');
    expect(after).toContain('other-flag: true');
    await expect(readConfigFile(p('cdk.yaml'))).resolves.toEqual({
      app: 'node bin/app.js',
      context: { 'some-flag': true, 'other-flag': true },
    });
  });

  test('creates the parent key in YAML when it is missing', async () => {
    await fs.writeFile(p('cdk.yaml'), '# only an app\napp: node bin/app.js\n');

    await setConfigValues(p('cdk.yaml'), ['context'], { 'a-flag': true });

    const after = await fs.readFile(p('cdk.yaml'), 'utf-8');
    expect(after).toContain('# only an app');
    await expect(readConfigFile(p('cdk.yaml'))).resolves.toEqual({
      app: 'node bin/app.js',
      context: { 'a-flag': true },
    });
  });

  test('sets values in YAML when the parent key is present but empty', async () => {
    await fs.writeFile(p('cdk.yaml'), '# flags\ncontext:\n  # \"a-flag\": false\napp: node bin/app.js\n');

    await setConfigValues(p('cdk.yaml'), ['context'], { 'a-flag': true });

    await expect(readConfigFile(p('cdk.yaml'))).resolves.toEqual({
      app: 'node bin/app.js',
      context: { 'a-flag': true },
    });
    // The commented-out entries are the whole point of using YAML
    const after = await fs.readFile(p('cdk.yaml'), 'utf-8');
    expect(after).toContain('# flags');
    expect(after).toContain('# "a-flag": false');
  });
});
