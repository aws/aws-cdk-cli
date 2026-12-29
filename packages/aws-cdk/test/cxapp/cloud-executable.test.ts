/* eslint-disable import/order */
import * as cxschema from '@aws-cdk/cloud-assembly-schema';
import { StackSelectionStrategy } from '../../lib/api';
import { registerContextProvider } from '../../lib/context-providers';
import { MockCloudExecutable } from '../_helpers/assembly';
import { TestIoHost } from '../_helpers/io-host';

let ioHost: TestIoHost;
beforeEach(() => {
  jest.restoreAllMocks();
  ioHost = new TestIoHost('trace');
});

describe('AWS::CDK::Metadata', () => {
  test('is not generated for new frameworks', async () => {
    const cx = await testCloudExecutable({
      env: 'aws://012345678912/us-east-1',
      versionReporting: true,
      schemaVersion: '8.0.0',
    });
    const cxasm = await cx.synthesize();

    const result = cxasm.stackById('withouterrors').firstStack;
    const metadata = result.template.Resources && result.template.Resources.CDKMetadata;
    expect(metadata).toBeUndefined();
  });
});

test('stop executing if context providers are not making progress', async () => {
  const getValue = jest.fn().mockResolvedValue('foo');
  registerContextProvider(cxschema.ContextProvider.AVAILABILITY_ZONE_PROVIDER, { getValue });

  const cloudExecutable = await MockCloudExecutable.create({
    stacks: [
      {
        stackName: 'thestack',
        template: { resource: 'noerrorresource' },
      },
    ],
    // Always return the same missing keys, synthesis should still finish.
    missing: [
      {
        key: 'abcdef',
        props: { account: '1324', region: 'us-east-1' },
        provider: cxschema.ContextProvider.AVAILABILITY_ZONE_PROVIDER,
      },
    ],
  });
  const cxasm = await cloudExecutable.synthesize();

  // WHEN
  const stacks = await cxasm.selectStacks({ patterns: ['thestack'], strategy: StackSelectionStrategy.PATTERN_MATCH });

  // THEN: the lookup is not repeated, and the stack is synthesized
  expect(getValue).toHaveBeenCalledTimes(1);
  expect(stacks.stackCount).toBe(1);
});

test('fails if lookups are disabled and missing context is synthesized', async () => {
  // GIVEN
  const cloudExecutable = await MockCloudExecutable.create({
    stacks: [
      {
        stackName: 'thestack',
        template: { resource: 'noerrorresource' },
      },
    ],
    // Always return the same missing keys, synthesis should still finish.
    missing: [
      {
        key: 'abcdef',
        props: { account: '1324', region: 'us-east-1' },
        provider: cxschema.ContextProvider.AVAILABILITY_ZONE_PROVIDER,
      },
    ],
  });
  cloudExecutable.configuration.settings.set(['lookups'], false);

  // WHEN
  await expect(cloudExecutable.synthesize()).rejects.toThrow(/Context lookups have been disabled/);
});

test('emits stack counters', async () => {
  const cx = await testCloudExecutable({
    env: 'aws://012345678912/us-east-1',
    versionReporting: true,
    schemaVersion: '8.0.0',
  });
  await cx.synthesize();

  // Separate tests as colorizing hampers detection
  expect(ioHost.notifySpy).toHaveBeenCalledWith(expect.objectContaining({
    data: expect.objectContaining({
      counters: expect.objectContaining({
        assemblies: 1,
        stacks: 2,
      }),
    }),
  }));
});

async function testCloudExecutable({
  env,
  versionReporting = true,
  schemaVersion,
}: { env?: string; versionReporting?: boolean; schemaVersion?: string } = {}) {
  const cloudExec = await MockCloudExecutable.create(
    {
      stacks: [
        {
          stackName: 'withouterrors',
          env,
          template: { resource: 'noerrorresource' },
        },
        {
          stackName: 'witherrors',
          env,
          template: { resource: 'errorresource' },
          metadata: {
            '/resource': [
              {
                type: cxschema.ArtifactMetadataEntryType.ERROR,
                data: 'this is an error',
              },
            ],
          },
        },
      ],
      schemaVersion,
    },
    undefined,
    ioHost,
  );
  cloudExec.configuration.settings.set(['versionReporting'], versionReporting);

  return cloudExec;
}
