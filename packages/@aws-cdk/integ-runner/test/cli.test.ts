import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { main, parseCliArgs } from '../lib/cli';

let stdoutMock: jest.SpyInstance;
let stderrMock: jest.SpyInstance;
beforeEach(() => {
  stdoutMock = jest.spyOn(process.stdout, 'write').mockImplementation(() => {
    return true;
  });
  stderrMock = jest.spyOn(process.stderr, 'write').mockImplementation(() => {
    return true;
  });
});
afterEach(() => {
  stdoutMock.mockReset();
  stderrMock.mockReset();
});
afterAll(() => {
  stdoutMock.mockRestore();
  stderrMock.mockRestore();
});

describe('Test discovery', () => {
  const currentCwd = process.cwd();
  beforeAll(() => {
    process.chdir(path.join(__dirname, '..'));
  });
  afterAll(() => {
    process.chdir(currentCwd);
  });

  const cli = (args: string[]) => main(args);

  test('find by default pattern', async () => {
    await cli(['--list', '--directory=test/test-data']);

    // Expect nothing to be found since this directory doesn't contain files with the default pattern
    expect(stdoutMock.mock.calls).toEqual([['\n']]);
  });

  test('find by custom pattern', async () => {
    await cli(['--list', '--directory=test/test-data', '--language=javascript', '--test-regex="^xxxxx\.integ-test[12]\.js$"']);

    expect(stdoutMock.mock.calls).toEqual([[
      [
        'xxxxx.integ-test1.js',
        'xxxxx.integ-test2.js',
        '',
      ].join('\n'),
    ]]);
  });

  test('list only shows explicitly provided tests', async () => {
    await cli([
      'xxxxx.integ-test1.js',
      'xxxxx.integ-test2.js',
      '--list',
      '--directory=test/test-data',
      '--language=javascript',
      '--test-regex="^xxxxx\..*\.js$"',
    ]);

    expect(stdoutMock.mock.calls).toEqual([[
      [
        'xxxxx.integ-test1.js',
        'xxxxx.integ-test2.js',
        '',
      ].join('\n'),
    ]]);
  });

  test('find only TypeScript files', async () => {
    await cli(['--list', '--language', 'typescript', '--directory=test']);

    expect(stdoutMock.mock.calls).toEqual([[
      'language-tests/integ.typescript-test.ts\n',
    ]]);
  });

  test('can run with no tests detected', async () => {
    await cli(['whatever.js', '--directory=test/test-data']);

    expect(stdoutMock.mock.calls).toEqual([]);
  });

  test('app and test-regex override default presets', async () => {
    await cli([
      '--list',
      '--directory=test/test-data',
      '--app="node {filePath}"',
      '--test-regex="^xxxxx\.integ-test[12]\.js$"',
    ]);

    expect(stdoutMock.mock.calls).toEqual([[
      [
        'xxxxx.integ-test1.js',
        'xxxxx.integ-test2.js',
        '',
      ].join('\n'),
    ]]);
  });

  test('cannot use --test-regex by itself with more than one language preset', async () => {
    await expect(() => cli([
      '--list',
      '--directory=test/test-data',
      '--language=javascript',
      '--language=typescript',
      '--test-regex="^xxxxx\.integ-test[12]\.js$"',
    ])).rejects.toThrow('Only a single "--language" can be used with "--test-regex". Alternatively provide both "--app" and "--test-regex" to fully customize the configuration.');
  });

  test('cannot use --app by itself with more than one language preset', async () => {
    await expect(() => cli([
      '--list',
      '--directory=test/test-data',
      '--language=javascript',
      '--language=typescript',
      '--app="node --prof {filePath}"',
    ])).rejects.toThrow('Only a single "--language" can be used with "--app". Alternatively provide both "--app" and "--test-regex" to fully customize the configuration.');
  });

  test('cannot use --strict with --exclude', async () => {
    await expect(() => cli([
      'xxxxx.integ-test1.js',
      '--language=javascript',
      '--strict',
      '--exclude',
    ])).rejects.toThrow('Cannot use --strict with --exclude');
  });
});

describe('--from-file comment filtering', () => {
  const currentCwd = process.cwd();
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'integ-runner-test-'));
    process.chdir(tempDir);
  });

  afterEach(() => {
    process.chdir(currentCwd);
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  test('filters out comment lines starting with #', async () => {
    // Create temp file with mix of comments and test names
    const testFile = path.join(tempDir, 'tests.txt');
    fs.writeFileSync(testFile, [
      '# This is a comment',
      'test1.js',
      '# Another comment',
      'test2.js',
      'test3.js',
      '# Final comment',
    ].join('\n'));

    const options = await parseCliArgs(['--from-file', testFile]);

    // Verify comments are excluded and test names are included
    expect(options.tests).toEqual(['test1.js', 'test2.js', 'test3.js']);
  });

  test('reads files with Windows line endings', async () => {
    const testFile = path.join(tempDir, 'crlf.txt');
    fs.writeFileSync(testFile, ['# This is a comment', 'test1.js', '', 'test2.js', ''].join('\r\n'));

    const options = await parseCliArgs(['--from-file', testFile]);

    expect(options.tests).toEqual(['test1.js', 'test2.js']);
  });

  test.each([
    ['a test name', ['test1.js', 'test2.js', '']],
    ['a comment', ['# This is a comment', 'test1.js', 'test2.js', '']],
  ])('ignores a byte order mark before %s', async (_, lines) => {
    const testFile = path.join(tempDir, 'bom.txt');
    fs.writeFileSync(testFile, '\uFEFF' + lines.join('\r\n'));

    const options = await parseCliArgs(['--from-file', testFile]);

    expect(options.tests).toEqual(['test1.js', 'test2.js']);
  });

  test('returns empty array for comment-only file', async () => {
    // Create temp file with only # lines
    const testFile = path.join(tempDir, 'comments-only.txt');
    fs.writeFileSync(testFile, [
      '# Comment 1',
      '# Comment 2',
      '# Comment 3',
    ].join('\n'));

    const options = await parseCliArgs(['--from-file', testFile]);

    // Verify empty array is returned
    expect(options.tests).toEqual([]);
  });

  test('preserves lines with # not at start (inline hash)', async () => {
    // Create temp file with lines like test#1.js
    const testFile = path.join(tempDir, 'inline-hash.txt');
    fs.writeFileSync(testFile, [
      'test#1.js',
      'my-test#feature.js',
      'another#test#file.js',
    ].join('\n'));

    const options = await parseCliArgs(['--from-file', testFile]);

    // Verify lines with # not at start are preserved
    expect(options.tests).toEqual(['test#1.js', 'my-test#feature.js', 'another#test#file.js']);
  });

  test('preserves lines with whitespace before # as test names', async () => {
    // Create temp file with lines like "  #not-a-comment"
    const testFile = path.join(tempDir, 'whitespace-hash.txt');
    fs.writeFileSync(testFile, [
      '  #not-a-comment',
      '\t#also-not-a-comment',
      '   #test-name',
    ].join('\n'));

    const options = await parseCliArgs(['--from-file', testFile]);

    // Verify lines with whitespace before # are preserved as test names
    expect(options.tests).toEqual(['  #not-a-comment', '\t#also-not-a-comment', '   #test-name']);
  });
});

describe('CLI config file', () => {
  const configFile = 'integ.config.json';
  const withConfig = (settings: any, fileName = configFile) => {
    fs.writeFileSync(fileName, JSON.stringify(settings, null, 2), { encoding: 'utf-8' });
  };

  const currentCwd = process.cwd();
  beforeEach(() => {
    process.chdir(os.tmpdir());
  });
  afterEach(() => {
    process.chdir(currentCwd);
  });

  test('options are read from config file', async () => {
    // WHEN
    withConfig({
      list: true,
      maxWorkers: 3,
      parallelRegions: [
        'eu-west-1',
        'ap-southeast-2',
      ],
    });
    const options = await parseCliArgs();

    // THEN
    expect(options.list).toBe(true);
    expect(options.maxWorkers).toBe(3);
    expect(options.testRegions).toEqual([
      'eu-west-1',
      'ap-southeast-2',
    ]);
  });

  test('parallel-regions parses comma-separated values', async () => {
    // WHEN
    const options = await parseCliArgs(['--parallel-regions=us-east-1,us-east-2']);

    // THEN
    expect(options.testRegions).toEqual([
      'us-east-1',
      'us-east-2',
    ]);
  });

  test('parallel-regions trims whitespace from comma-separated values', async () => {
    // WHEN
    const options = await parseCliArgs(['--parallel-regions=us-east-1, us-east-2']);

    // THEN
    expect(options.testRegions).toEqual([
      'us-east-1',
      'us-east-2',
    ]);
  });

  test('profiles parses comma-separated values', async () => {
    // WHEN
    const options = await parseCliArgs(['--profiles=dev,prod']);

    // THEN
    expect(options.profiles).toEqual(['dev', 'prod']);
  });

  test('cli options take precedent', async () => {
    // WHEN
    withConfig({ maxWorkers: 3 });
    const options = await parseCliArgs(['--max-workers', '20']);

    // THEN
    expect(options.maxWorkers).toBe(20);
  });
});

describe('Proxy options', () => {
  test('--proxy is parsed', async () => {
    const options = await parseCliArgs(['--proxy', 'http://my-proxy:8080']);
    expect(options.proxy).toBe('http://my-proxy:8080');
  });

  test('--ca-bundle-path is parsed', async () => {
    const options = await parseCliArgs(['--ca-bundle-path', '/path/to/ca.pem']);
    expect(options.caBundlePath).toBe('/path/to/ca.pem');
  });

  test('proxy defaults to undefined', async () => {
    const options = await parseCliArgs([]);
    expect(options.proxy).toBeUndefined();
  });

  test('caBundlePath defaults to undefined', async () => {
    const options = await parseCliArgs([]);
    expect(options.caBundlePath).toBeUndefined();
  });

  test('proxy is read from config file', async () => {
    const configFile = 'integ.config.json';
    fs.writeFileSync(configFile, JSON.stringify({ proxy: 'http://config-proxy:3128' }));
    try {
      const options = await parseCliArgs([]);
      expect(options.proxy).toBe('http://config-proxy:3128');
    } finally {
      fs.unlinkSync(configFile);
    }
  });
});

describe('Role ARN option', () => {
  test('--role-arn is parsed', async () => {
    const options = await parseCliArgs(['--role-arn', 'arn:aws:iam::123456789012:role/MyRole']);
    expect(options.roleArn).toBe('arn:aws:iam::123456789012:role/MyRole');
  });

  test('role-arn defaults to undefined', async () => {
    const options = await parseCliArgs([]);
    expect(options.roleArn).toBeUndefined();
  });
});

describe('--update-from-tags option', () => {
  test('parses comma-separated tags', async () => {
    const options = await parseCliArgs(['--update-from-tags', 'v2.150.0,v2.151.0,v2.152.0']);
    expect(options.updateFromTags).toEqual(['v2.150.0', 'v2.151.0', 'v2.152.0']);
  });

  test('trims whitespace from tags', async () => {
    const options = await parseCliArgs(['--update-from-tags', 'v2.150.0, v2.151.0']);
    expect(options.updateFromTags).toEqual(['v2.150.0', 'v2.151.0']);
  });

  test('defaults to undefined', async () => {
    const options = await parseCliArgs([]);
    expect(options.updateFromTags).toBeUndefined();
  });

  test('cannot be used with --no-update-workflow', async () => {
    await expect(() => parseCliArgs(['--update-from-tags', 'v1.0.0', '--no-update-workflow']))
      .rejects.toThrow('--update-from-tags and --no-update-workflow cannot be used together');
  });
});
describe('--quiet option', () => {
  test('defaults to verbosity 0', async () => {
    const options = await parseCliArgs([]);
    expect(options.verbosity).toBe(0);
  });

  test.each([
    [['-q'], -1],
    [['--quiet'], -1],
    [['-qq'], -2],
    [['-q', '-q'], -2],
  ])('%s gives verbosity %s', async (args, verbosity) => {
    const options = await parseCliArgs(args);
    expect(options.verbosity).toBe(verbosity);
    expect(options.verbose).toBe(false);
  });

  test('cannot be used with --verbose', async () => {
    await expect(() => parseCliArgs(['-q', '-v']))
      .rejects.toThrow('--verbose and --quiet cannot be used together');
  });
});
