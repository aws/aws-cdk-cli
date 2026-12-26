import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { npmInstall, npmMostRecentMatching, npmQueryInstalledVersion, npmView } from '../lib/npm';
import * as shell from '../lib/shell';

jest.setTimeout(60_000);

let tmp: string;
const originalEnv = { ...process.env };
beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'npm-test-'));
  // A local package needs no registry
  Object.assign(process.env, { npm_config_offline: 'true', npm_config_audit: 'false', npm_config_fund: 'false' });
});
afterEach(async () => {
  jest.restoreAllMocks();
  process.env = { ...originalEnv };
  await fs.rm(tmp, { recursive: true, force: true });
});

test('npmInstall installs packages into the node_modules of a directory, also inside another project', async () => {
  const pkg = path.join(tmp, 'pkg');
  const dir = path.join(tmp, 'dir');
  await fs.mkdir(pkg);
  await fs.mkdir(dir);
  await fs.writeFile(path.join(pkg, 'package.json'), JSON.stringify({ name: 'npm-test-fixture', version: '1.2.3' }));
  await fs.writeFile(path.join(tmp, 'package.json'), JSON.stringify({ name: 'outer-project' }));

  await npmInstall(dir, [pkg]);

  await expect(fs.stat(path.join(dir, 'node_modules', 'npm-test-fixture', 'package.json'))).resolves.toBeTruthy();
  expect(await npmQueryInstalledVersion('npm-test-fixture', dir)).toEqual('1.2.3');
});

test('npmView asks npm for the fields of a spec as JSON and parses the answer', async () => {
  const npm = jest.spyOn(shell, 'shell').mockResolvedValue('[{"version":"2.0.0","dependencies.x":"^48.0.0"}]');

  await expect(npmView('aws-cdk-lib@>=2', ['version', 'dependencies.x'])).resolves.toEqual([{ 'version': '2.0.0', 'dependencies.x': '^48.0.0' }]);
  expect(npm.mock.calls[0][0]).toEqual(['node', require.resolve('npm'), '--silent', 'view', 'aws-cdk-lib@>=2', 'version', 'dependencies.x', '--json']);
});

test('npmMostRecentMatching picks the highest version npm lists', async () => {
  const npm = jest.spyOn(shell, 'shell').mockResolvedValue('["1.10.0","1.9.0"]');

  await expect(npmMostRecentMatching('pkg', '^1')).resolves.toEqual('1.10.0');
  expect(npm.mock.calls[0][0]).toEqual(expect.arrayContaining(['pkg@^1', 'version']));
});
