import * as path from 'path';
import * as fs from 'fs-extra';
import type { IContextStore } from '../../../lib';
import { CdkAppMultiContext, FileContext, MemoryContext } from '../../../lib';
import { TRANSIENT_CONTEXT_KEY } from '../../../lib/api';
import { autoCleanOutDir } from '../../_helpers';

type StoreFactory = (tmpDir: string) => IContextStore;

function memoryContext() {
  return new MemoryContext();
}

function fileContext(tmpDir: string) {
  return new FileContext(`${tmpDir}/file.json`);
}

function cdkAppMultiContext(tmpDir: string) {
  return new CdkAppMultiContext(tmpDir);
}

test.each([
  memoryContext,
  fileContext,
  cdkAppMultiContext,
])('%p provider does not persist transient errors', async (factory) => {
  // GIVEN
  await using tmpDir = autoCleanOutDir();
  const store1 = factory(tmpDir.dir);

  // WHEN
  await store1.update({
    'do-not-store': {
      [TRANSIENT_CONTEXT_KEY]: true,
      message: 'Something whent wrong',
    },
  });
  const store2 = factory(tmpDir.dir);
  const contents = await store2.read();

  // THEN
  expect(Object.keys(contents)).not.toContain('do-not-store');
});

test.each([
  fileContext,
  cdkAppMultiContext,
])('%p provider can retrieve persisted data', async (storeFactory: StoreFactory) => {
  // GIVEN
  await using tmpDir = autoCleanOutDir();
  const store1 = storeFactory(tmpDir.dir);

  // WHEN
  await store1.update({
    'some-key': 'some-value',
  });
  const store2 = storeFactory(tmpDir.dir);
  const contents = await store2.read();

  // THEN
  expect(contents['some-key']).toEqual('some-value');
});

describe('CdkAppMultiContext with YAML config', () => {
  test('reads context from cdk.yaml in the app directory', async () => {
    await using tmpDir = autoCleanOutDir();
    await fs.writeFile(path.join(tmpDir.dir, 'cdk.yaml'), 'context:\n  # why\n  yaml-key: yaml-value\n');

    const contents = await new CdkAppMultiContext(tmpDir.dir).read();

    expect(contents['yaml-key']).toEqual('yaml-value');
  });

  test('prefers cdk.json over cdk.yaml', async () => {
    await using tmpDir = autoCleanOutDir();
    await fs.writeFile(path.join(tmpDir.dir, 'cdk.json'), JSON.stringify({ context: { key: 'json' } }));
    await fs.writeFile(path.join(tmpDir.dir, 'cdk.yaml'), 'context:\n  key: yaml\n');

    const contents = await new CdkAppMultiContext(tmpDir.dir).read();

    expect(contents.key).toEqual('json');
  });

  test('reads context from cdk.yml in the app directory', async () => {
    await using tmpDir = autoCleanOutDir();
    await fs.writeFile(path.join(tmpDir.dir, 'cdk.yml'), 'context:\n  yml-key: yml-value\n');

    const contents = await new CdkAppMultiContext(tmpDir.dir).read();

    expect(contents['yml-key']).toEqual('yml-value');
  });
});
