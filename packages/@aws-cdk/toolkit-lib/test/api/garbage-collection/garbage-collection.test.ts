import type {
  Stack,
} from '@aws-sdk/client-cloudformation';
import {
  GetTemplateCommand,
  GetTemplateSummaryCommand,
  ListStacksCommand,
} from '@aws-sdk/client-cloudformation';
import {
  BatchDeleteImageCommand,
  BatchGetImageCommand,
  DescribeImagesCommand,
  ListImagesCommand,
  PutImageCommand,
} from '@aws-sdk/client-ecr';
import {
  DeleteObjectsCommand,
  DeleteObjectTaggingCommand,
  GetObjectTaggingCommand,
  ListObjectsV2Command,
  PutObjectTaggingCommand,
} from '@aws-sdk/client-s3';
import type { Tag } from '@aws-sdk/client-s3';
import { ECR_ISOLATED_TAG, GarbageCollector, S3_ISOLATED_TAG, ToolkitInfo } from '../../../lib/api';
import type { BackgroundStackRefreshProps } from '../../../lib/api/garbage-collection';
import {
  ActiveAssetCache,
  BackgroundStackRefresh,
  ProgressPrinter,
} from '../../../lib/api/garbage-collection';
import { mockBootstrapStack, mockCloudFormationClient, mockECRClient, mockS3Client, MockSdk, MockSdkProvider } from '../../_helpers/mock-sdk';
import { TestIoHost } from '../../_helpers/test-io-host';

let garbageCollector: GarbageCollector;

let stderrMock: jest.SpyInstance;
const cfnClient = mockCloudFormationClient;
const s3Client = mockS3Client;
const ecrClient = mockECRClient;
const ioHost = new TestIoHost();

const DAY = 24 * 60 * 60 * 1000; // Number of milliseconds in a day

beforeEach(() => {
  ioHost.notifySpy.mockClear();
  ioHost.requestSpy.mockClear();

  // By default, we'll return a non-found toolkit info
  jest.spyOn(ToolkitInfo, 'lookup').mockResolvedValue(ToolkitInfo.bootstrapStackNotFoundInfo('GarbageStack'));

  // Suppress stderr to not spam output during tests
  stderrMock = jest.spyOn(process.stderr, 'write').mockImplementation(() => {
    return true;
  });

  prepareDefaultCfnMock();
  prepareDefaultS3Mock();
  prepareDefaultEcrMock();
});

afterEach(() => {
  stderrMock.mockReset();
});

function mockTheToolkitInfo(stackProps: Partial<Stack>) {
  jest.spyOn(ToolkitInfo, 'lookup').mockResolvedValue(ToolkitInfo.fromStack(mockBootstrapStack(stackProps)));
}

function gc(props: {
  type: 's3' | 'ecr' | 'all';
  rollbackBufferDays?: number;
  createdAtBufferDays?: number;
  action: 'full' | 'print' | 'tag' | 'delete-tagged';
}): GarbageCollector {
  return new GarbageCollector({
    sdkProvider: new MockSdkProvider(),
    ioHelper: ioHost.asHelper('gc'),
    action: props.action,
    resolvedEnvironment: {
      account: '123456789012',
      region: 'us-east-1',
      name: 'mock',
    },
    bootstrapStackName: 'GarbageStack',
    rollbackBufferDays: props.rollbackBufferDays ?? 0,
    createdBufferDays: props.createdAtBufferDays ?? 0,
    type: props.type,
    confirm: false,
  });
}

describe('S3 Garbage Collection', () => {
  test('rollbackBufferDays = 0 -- assets to be deleted', async () => {
    mockTheToolkitInfo({
      Outputs: [
        {
          OutputKey: 'BootstrapVersion',
          OutputValue: '999',
        },
      ],
    });

    garbageCollector = gc({
      type: 's3',
      rollbackBufferDays: 0,
      action: 'full',
    });
    await garbageCollector.garbageCollect();

    expect(cfnClient).toHaveReceivedCommandTimes(ListStacksCommand, 1);
    expect(s3Client).toHaveReceivedCommandTimes(ListObjectsV2Command, 2);

    // no tagging
    expect(s3Client).toHaveReceivedCommandTimes(GetObjectTaggingCommand, 0);
    expect(s3Client).toHaveReceivedCommandTimes(PutObjectTaggingCommand, 0);

    // assets are to be deleted
    expect(s3Client).toHaveReceivedCommandWith(DeleteObjectsCommand, {
      Bucket: 'BUCKET_NAME',
      Delete: {
        Objects: [
          { Key: 'asset1' },
          { Key: 'asset2' },
          { Key: 'asset3' },
        ],
        Quiet: true,
      },
    });
  });

  test('rollbackBufferDays > 0 -- assets to be tagged', async () => {
    mockTheToolkitInfo({
      Outputs: [
        {
          OutputKey: 'BootstrapVersion',
          OutputValue: '999',
        },
      ],
    });

    garbageCollector = gc({
      type: 's3',
      rollbackBufferDays: 3,
      action: 'full',
    });
    await garbageCollector.garbageCollect();

    expect(cfnClient).toHaveReceivedCommandTimes(ListStacksCommand, 1);
    expect(s3Client).toHaveReceivedCommandTimes(ListObjectsV2Command, 2);

    // assets tagged
    expect(s3Client).toHaveReceivedCommandTimes(GetObjectTaggingCommand, 3);
    expect(s3Client).toHaveReceivedCommandTimes(PutObjectTaggingCommand, 2);

    // no deleting
    expect(s3Client).toHaveReceivedCommandTimes(DeleteObjectsCommand, 0);
  });

  test('createdAtBufferDays > 0', async () => {
    mockTheToolkitInfo({
      Outputs: [
        {
          OutputKey: 'BootstrapVersion',
          OutputValue: '999',
        },
      ],
    });

    garbageCollector = gc({
      type: 's3',
      rollbackBufferDays: 0,
      createdAtBufferDays: 5,
      action: 'full',
    });
    await garbageCollector.garbageCollect();

    expect(s3Client).toHaveReceivedCommandWith(DeleteObjectsCommand, {
      Bucket: 'BUCKET_NAME',
      Delete: {
        Objects: [
          // asset1 not deleted because it is too young
          { Key: 'asset2' },
          { Key: 'asset3' },
        ],
        Quiet: true,
      },
    });
  });

  test('action = print -- does not tag or delete', async () => {
    mockTheToolkitInfo({
      Outputs: [
        {
          OutputKey: 'BootstrapVersion',
          OutputValue: '999',
        },
      ],
    });

    garbageCollector = gc({
      type: 's3',
      rollbackBufferDays: 3,
      action: 'print',
    });
    await garbageCollector.garbageCollect();

    expect(cfnClient).toHaveReceivedCommandTimes(ListStacksCommand, 1);
    expect(s3Client).toHaveReceivedCommandTimes(ListObjectsV2Command, 2);

    // get tags, but dont put tags
    expect(s3Client).toHaveReceivedCommandTimes(GetObjectTaggingCommand, 3);
    expect(s3Client).toHaveReceivedCommandTimes(PutObjectTaggingCommand, 0);

    // no deleting
    expect(s3Client).toHaveReceivedCommandTimes(DeleteObjectsCommand, 0);
  });

  test('action = tag -- does not delete', async () => {
    mockTheToolkitInfo({
      Outputs: [
        {
          OutputKey: 'BootstrapVersion',
          OutputValue: '999',
        },
      ],
    });

    garbageCollector = gc({
      type: 's3',
      rollbackBufferDays: 3,
      action: 'tag',
    });
    await garbageCollector.garbageCollect();

    expect(cfnClient).toHaveReceivedCommandTimes(ListStacksCommand, 1);
    expect(s3Client).toHaveReceivedCommandTimes(ListObjectsV2Command, 2);

    // tags objects
    expect(s3Client).toHaveReceivedCommandTimes(GetObjectTaggingCommand, 3);
    expect(s3Client).toHaveReceivedCommandTimes(PutObjectTaggingCommand, 2); // one object already has the tag

    // no deleting
    expect(s3Client).toHaveReceivedCommandTimes(DeleteObjectsCommand, 0);
  });

  test('action = delete-tagged -- does not tag', async () => {
    mockTheToolkitInfo({
      Outputs: [
        {
          OutputKey: 'BootstrapVersion',
          OutputValue: '999',
        },
      ],
    });

    garbageCollector = gc({
      type: 's3',
      rollbackBufferDays: 3,
      action: 'delete-tagged',
    });
    await garbageCollector.garbageCollect();

    expect(cfnClient).toHaveReceivedCommandTimes(ListStacksCommand, 1);
    expect(s3Client).toHaveReceivedCommandTimes(ListObjectsV2Command, 2);

    // get tags, but dont put tags
    expect(s3Client).toHaveReceivedCommandTimes(GetObjectTaggingCommand, 3);
    expect(s3Client).toHaveReceivedCommandTimes(PutObjectTaggingCommand, 0);
  });

  test('ignore objects that are modified after gc start', async () => {
    mockTheToolkitInfo({
      Outputs: [
        {
          OutputKey: 'BootstrapVersion',
          OutputValue: '999',
        },
      ],
    });

    s3Client.on(ListObjectsV2Command).resolves({
      Contents: [
        { Key: 'asset1', LastModified: new Date(0) },
        { Key: 'asset2', LastModified: new Date(0) },
        { Key: 'asset3', LastModified: new Date(new Date().setFullYear(new Date().getFullYear() + 1)) }, // future date ignored everywhere
      ],
      KeyCount: 3,
    });

    garbageCollector = gc({
      type: 's3',
      rollbackBufferDays: 0,
      action: 'full',
    });
    await garbageCollector.garbageCollect();

    // assets are to be deleted
    expect(s3Client).toHaveReceivedCommandWith(DeleteObjectsCommand, {
      Bucket: 'BUCKET_NAME',
      Delete: {
        Objects: [
          { Key: 'asset1' },
          { Key: 'asset2' },
          // no asset3
        ],
        Quiet: true,
      },
    });
  });

  test('fails on AccessDenied errors in DeleteObjects response without reporting deleted', async () => {
    ioHost.clear();
    mockTheToolkitInfo({
      Outputs: [
        {
          OutputKey: 'BootstrapVersion',
          OutputValue: '999',
        },
      ],
    });

    s3Client.on(ListObjectsV2Command).resolves({
      Contents: [
        { Key: 'asset1', Size: 1_048_576, LastModified: daysInThePast(10) },
        { Key: 'asset2', Size: 1_048_576, LastModified: daysInThePast(10) },
        { Key: 'asset3', Size: 1_048_576, LastModified: daysInThePast(10) },
      ],
      KeyCount: 3,
    });
    s3Client.on(DeleteObjectsCommand).resolves({
      Errors: [
        { Key: 'asset1', Code: 'AccessDenied', Message: 'Access Denied' },
        { Key: 'asset2', Code: 'AccessDenied', Message: 'Access Denied' },
        { Key: 'asset3', Code: 'AccessDenied', Message: 'Access Denied' },
      ],
    });

    garbageCollector = gc({
      type: 's3',
      rollbackBufferDays: 0,
      action: 'full',
    });

    await expect(garbageCollector.garbageCollect()).rejects.toThrow(/Access Denied|AccessDenied/);
    ioHost.expectMessage({ level: 'error', containing: 'asset1' });
    ioHost.expectMessage({ level: 'error', containing: 'AccessDenied' });
    expect(ioHost.messages.map(m => m.message).join('\n')).toContain('0 assets (0.00 MiB) deleted.');
  });

  test('fails when DeleteObjects rejects with AccessDenied', async () => {
    ioHost.clear();
    mockTheToolkitInfo({
      Outputs: [
        {
          OutputKey: 'BootstrapVersion',
          OutputValue: '999',
        },
      ],
    });

    const accessDenied = new Error('User is not authorized to perform: s3:DeleteObject');
    accessDenied.name = 'AccessDenied';
    s3Client.on(DeleteObjectsCommand).rejects(accessDenied);

    garbageCollector = gc({
      type: 's3',
      rollbackBufferDays: 0,
      action: 'full',
    });

    await expect(garbageCollector.garbageCollect()).rejects.toThrow(/s3:DeleteObject/);
    expect(ioHost.messages.map(m => m.message).join('\n')).toContain('0 assets (0.00 MiB) deleted.');
  });

  test('counts only succeeded objects and logs non-permission DeleteObjects errors', async () => {
    ioHost.clear();
    mockTheToolkitInfo({
      Outputs: [
        {
          OutputKey: 'BootstrapVersion',
          OutputValue: '999',
        },
      ],
    });

    s3Client.on(ListObjectsV2Command).resolves({
      Contents: [
        { Key: 'asset1', Size: 1_048_576, LastModified: daysInThePast(10) },
        { Key: 'asset2', Size: 1_048_576, LastModified: daysInThePast(10) },
        { Key: 'asset3', Size: 1_048_576, LastModified: daysInThePast(10) },
      ],
      KeyCount: 3,
    });
    s3Client.on(DeleteObjectsCommand).resolves({
      Errors: [
        { Key: 'asset2', Code: 'InternalError', Message: 'We encountered an internal error' },
      ],
    });

    garbageCollector = gc({
      type: 's3',
      rollbackBufferDays: 0,
      action: 'full',
    });
    await garbageCollector.garbageCollect();

    ioHost.expectMessage({ level: 'error', containing: 'asset2' });
    ioHost.expectMessage({ level: 'error', containing: 'InternalError' });
    expect(ioHost.messages.map(m => m.message).join('\n')).toContain('2 assets (2.00 MiB) deleted.');
  });

  test('logs thrown non-permission DeleteObjects error at error level without counting deleted', async () => {
    ioHost.clear();
    mockTheToolkitInfo({
      Outputs: [
        {
          OutputKey: 'BootstrapVersion',
          OutputValue: '999',
        },
      ],
    });

    s3Client.on(DeleteObjectsCommand).rejects(new Error('ServiceUnavailable'));

    garbageCollector = gc({
      type: 's3',
      rollbackBufferDays: 0,
      action: 'full',
    });
    await garbageCollector.garbageCollect();

    ioHost.expectMessage({ level: 'error', containing: 'ServiceUnavailable' });
    expect(ioHost.messages.map(m => m.message).join('\n')).toContain('0 assets (0.00 MiB) deleted.');
  });

  test('reports accurate deleted sizes across multiple S3 delete batches', async () => {
    ioHost.clear();
    mockTheToolkitInfo({
      Outputs: [
        {
          OutputKey: 'BootstrapVersion',
          OutputValue: '999',
        },
      ],
    });

    const contents = Array.from({ length: 1500 }, (_, i) => ({
      Key: `k${i}`,
      Size: i < 1000 ? 0 : 1_048_576,
      LastModified: daysInThePast(10),
    }));
    s3Client.on(ListObjectsV2Command).resolves({
      Contents: contents,
      KeyCount: contents.length,
    });

    garbageCollector = gc({
      type: 's3',
      rollbackBufferDays: 0,
      action: 'full',
    });
    await garbageCollector.garbageCollect();

    expect(s3Client).toHaveReceivedCommandTimes(DeleteObjectsCommand, 2);
    expect(ioHost.messages.map(m => m.message).join('\n')).toContain('1500 assets (500.00 MiB) deleted.');
  });
});

describe('ECR Garbage Collection', () => {
  test('rollbackBufferDays = 0 -- assets to be deleted', async () => {
    mockTheToolkitInfo({
      Outputs: [
        {
          OutputKey: 'BootstrapVersion',
          OutputValue: '999',
        },
      ],
    });

    garbageCollector = gc({
      type: 'ecr',
      rollbackBufferDays: 0,
      action: 'full',
    });
    await garbageCollector.garbageCollect();

    expect(ecrClient).toHaveReceivedCommandTimes(DescribeImagesCommand, 1);
    expect(ecrClient).toHaveReceivedCommandTimes(ListImagesCommand, 2);

    // no tagging
    expect(ecrClient).toHaveReceivedCommandTimes(PutImageCommand, 0);

    // assets are to be deleted
    expect(ecrClient).toHaveReceivedCommandWith(BatchDeleteImageCommand, {
      repositoryName: 'REPO_NAME',
      imageIds: [
        { imageDigest: 'digest3' },
        { imageDigest: 'digest2' },
      ],
    });
  });

  test('rollbackBufferDays > 0 -- assets to be tagged', async () => {
    mockTheToolkitInfo({
      Outputs: [
        {
          OutputKey: 'BootstrapVersion',
          OutputValue: '999',
        },
      ],
    });

    garbageCollector = gc({
      type: 'ecr',
      rollbackBufferDays: 3,
      action: 'full',
    });
    await garbageCollector.garbageCollect();

    // assets tagged
    expect(ecrClient).toHaveReceivedCommandTimes(PutImageCommand, 2);

    // no deleting
    expect(ecrClient).toHaveReceivedCommandTimes(BatchDeleteImageCommand, 0);
  });

  test('rollbackBufferDays > 0 -- tagging fails on a permission error instead of silently continuing', async () => {
    mockTheToolkitInfo({
      Outputs: [
        {
          OutputKey: 'BootstrapVersion',
          OutputValue: '999',
        },
      ],
    });

    // The role is missing ecr:PutImage, so tagging raises AccessDeniedException.
    const accessDenied = new Error('User is not authorized to perform: ecr:PutImage');
    accessDenied.name = 'AccessDeniedException';
    mockECRClient.on(PutImageCommand).rejects(accessDenied);

    garbageCollector = gc({
      type: 'ecr',
      rollbackBufferDays: 3,
      action: 'full',
    });

    // gc must surface the permission error rather than silently no-op
    await expect(garbageCollector.garbageCollect()).rejects.toThrow(/ecr:PutImage/);
  });

  test('createdAtBufferDays > 0', async () => {
    mockTheToolkitInfo({
      Outputs: [
        {
          OutputKey: 'BootstrapVersion',
          OutputValue: '999',
        },
      ],
    });

    garbageCollector = gc({
      type: 'ecr',
      rollbackBufferDays: 0,
      createdAtBufferDays: 5,
      action: 'full',
    });
    await garbageCollector.garbageCollect();

    expect(ecrClient).toHaveReceivedCommandWith(BatchDeleteImageCommand, {
      repositoryName: 'REPO_NAME',
      imageIds: [
        // digest3 is too young to be deleted
        { imageDigest: 'digest2' },
      ],
    });
  });

  test('action = print -- does not tag or delete', async () => {
    mockTheToolkitInfo({
      Outputs: [
        {
          OutputKey: 'BootstrapVersion',
          OutputValue: '999',
        },
      ],
    });

    garbageCollector = gc({
      type: 'ecr',
      rollbackBufferDays: 3,
      action: 'print',
    });
    await garbageCollector.garbageCollect();

    expect(cfnClient).toHaveReceivedCommandTimes(ListStacksCommand, 1);

    // dont put tags
    expect(ecrClient).toHaveReceivedCommandTimes(PutImageCommand, 0);

    // no deleting
    expect(ecrClient).toHaveReceivedCommandTimes(BatchDeleteImageCommand, 0);
  });

  test('action = tag -- does not delete', async () => {
    mockTheToolkitInfo({
      Outputs: [
        {
          OutputKey: 'BootstrapVersion',
          OutputValue: '999',
        },
      ],
    });

    garbageCollector = gc({
      type: 'ecr',
      rollbackBufferDays: 3,
      action: 'tag',
    });
    await garbageCollector.garbageCollect();

    expect(cfnClient).toHaveReceivedCommandTimes(ListStacksCommand, 1);

    // tags objects
    expect(ecrClient).toHaveReceivedCommandTimes(PutImageCommand, 2);

    // no deleting
    expect(ecrClient).toHaveReceivedCommandTimes(BatchDeleteImageCommand, 0);
  });

  test('action = delete-tagged -- does not tag', async () => {
    mockTheToolkitInfo({
      Outputs: [
        {
          OutputKey: 'BootstrapVersion',
          OutputValue: '999',
        },
      ],
    });

    garbageCollector = gc({
      type: 'ecr',
      rollbackBufferDays: 3,
      action: 'delete-tagged',
    });
    await garbageCollector.garbageCollect();

    expect(cfnClient).toHaveReceivedCommandTimes(ListStacksCommand, 1);

    // dont put tags
    expect(ecrClient).toHaveReceivedCommandTimes(PutImageCommand, 0);
  });

  test('ignore images that are modified after gc start', async () => {
    mockTheToolkitInfo({
      Outputs: [
        {
          OutputKey: 'BootstrapVersion',
          OutputValue: '999',
        },
      ],
    });

    prepareDefaultEcrMock();
    ecrClient.on(DescribeImagesCommand).resolves({
      imageDetails: [
        {
          imageDigest: 'digest3',
          imageTags: ['klmno'],
          imagePushedAt: daysInThePast(2),
          imageSizeInBytes: 100,
        },
        {
          imageDigest: 'digest2',
          imageTags: ['fghij'],
          imagePushedAt: yearsInTheFuture(1),
          imageSizeInBytes: 300_000_000,
        },
        {
          imageDigest: 'digest1',
          imageTags: ['abcde'],
          imagePushedAt: daysInThePast(100),
          imageSizeInBytes: 1_000_000_000,
        },
      ],
    });
    prepareDefaultCfnMock();

    garbageCollector = gc({
      type: 'ecr',
      rollbackBufferDays: 0,
      action: 'full',
    });
    await garbageCollector.garbageCollect();

    // assets are to be deleted
    expect(ecrClient).toHaveReceivedCommandWith(BatchDeleteImageCommand, {
      repositoryName: 'REPO_NAME',
      imageIds: [
        { imageDigest: 'digest3' },
      ],
    });
  });

  test('succeeds when no images are present', async () => {
    mockTheToolkitInfo({
      Outputs: [
        {
          OutputKey: 'BootstrapVersion',
          OutputValue: '999',
        },
      ],
    });

    prepareDefaultEcrMock();
    ecrClient.on(ListImagesCommand).resolves({
      imageIds: [],
    });

    garbageCollector = gc({
      type: 'ecr',
      rollbackBufferDays: 0,
      action: 'full',
    });

    // succeeds without hanging
    await garbageCollector.garbageCollect();
  });

  test('tags are unique', async () => {
    mockTheToolkitInfo({
      Outputs: [
        {
          OutputKey: 'BootstrapVersion',
          OutputValue: '999',
        },
      ],
    });

    garbageCollector = gc({
      type: 'ecr',
      rollbackBufferDays: 3,
      action: 'tag',
    });
    await garbageCollector.garbageCollect();

    expect(cfnClient).toHaveReceivedCommandTimes(ListStacksCommand, 1);

    // tags objects
    expect(ecrClient).toHaveReceivedCommandTimes(PutImageCommand, 2);
    expect(ecrClient).toHaveReceivedCommandWith(PutImageCommand, {
      repositoryName: 'REPO_NAME',
      imageDigest: 'digest3',
      imageManifest: expect.any(String),
      imageTag: expect.stringContaining(`0-${ECR_ISOLATED_TAG}`),
    });
    expect(ecrClient).toHaveReceivedCommandWith(PutImageCommand, {
      repositoryName: 'REPO_NAME',
      imageDigest: 'digest2',
      imageManifest: expect.any(String),
      imageTag: expect.stringContaining(`1-${ECR_ISOLATED_TAG}`),
    });
  });

  test('listImagesCommand returns nextToken', async () => {
    // This test is to ensure that the garbage collector can handle paginated responses from the ECR API
    // If not handled correctly, the garbage collector will continue to make requests to the ECR API
    mockTheToolkitInfo({
      Outputs: [
        {
          OutputKey: 'BootstrapVersion',
          OutputValue: '999',
        },
      ],
    });

    prepareDefaultEcrMock();
    ecrClient.on(ListImagesCommand).resolves({ // default response
      imageIds: [
        {
          imageDigest: 'digest1',
          imageTag: 'abcde',
        },
        {
          imageDigest: 'digest2',
          imageTag: 'fghij',
        },
      ],
      nextToken: 'nextToken',
    }).on(ListImagesCommand, { // response when nextToken is provided
      repositoryName: 'REPO_NAME',
      nextToken: 'nextToken',
    }).resolves({
      imageIds: [
        {
          imageDigest: 'digest3',
          imageTag: 'klmno',
        },
      ],
    });
    ecrClient.on(BatchGetImageCommand).resolvesOnce({
      images: [
        { imageId: { imageDigest: 'digest1' } },
        { imageId: { imageDigest: 'digest2' } },
      ],
    }).resolvesOnce({
      images: [
        { imageId: { imageDigest: 'digest3' } },
      ],
    });
    ecrClient.on(DescribeImagesCommand).resolvesOnce({
      imageDetails: [
        {
          imageDigest: 'digest1',
          imageTags: ['abcde'],
          imagePushedAt: daysInThePast(100),
          imageSizeInBytes: 1_000_000_000,
        },
        { imageDigest: 'digest2', imageTags: ['fghij'], imagePushedAt: daysInThePast(10), imageSizeInBytes: 300_000_000 },
      ],
    }).resolvesOnce({
      imageDetails: [
        { imageDigest: 'digest3', imageTags: ['klmno'], imagePushedAt: daysInThePast(2), imageSizeInBytes: 100 },
      ],
    });
    prepareDefaultCfnMock();

    garbageCollector = gc({
      type: 'ecr',
      rollbackBufferDays: 0,
      action: 'full',
    });
    await garbageCollector.garbageCollect();

    expect(ecrClient).toHaveReceivedCommandTimes(DescribeImagesCommand, 2);
    expect(ecrClient).toHaveReceivedCommandTimes(ListImagesCommand, 4);

    // no tagging
    expect(ecrClient).toHaveReceivedCommandTimes(PutImageCommand, 0);

    expect(ecrClient).toHaveReceivedCommandWith(BatchDeleteImageCommand, {
      repositoryName: 'REPO_NAME',
      imageIds: [
        { imageDigest: 'digest2' },
        { imageDigest: 'digest3' },
      ],
    });
  });

  test('skips a listImages page that only contains untagged images', async () => {
    mockTheToolkitInfo({
      Outputs: [
        {
          OutputKey: 'BootstrapVersion',
          OutputValue: '999',
        },
      ],
    });

    prepareDefaultEcrMock();
    ecrClient.on(ListImagesCommand).resolves({ // default response
      imageIds: [
        { imageDigest: 'untagged1' },
        { imageDigest: 'untagged2' },
      ],
      nextToken: 'nextToken',
    }).on(ListImagesCommand, { // response when nextToken is provided
      repositoryName: 'REPO_NAME',
      nextToken: 'nextToken',
    }).resolves({
      imageIds: [
        {
          imageDigest: 'digest3',
          imageTag: 'klmno',
        },
      ],
    });
    ecrClient.on(BatchGetImageCommand).resolves({
      images: [
        { imageId: { imageDigest: 'digest3' } },
      ],
    });
    ecrClient.on(DescribeImagesCommand).resolves({
      imageDetails: [
        { imageDigest: 'digest3', imageTags: ['klmno'], imagePushedAt: daysInThePast(100), imageSizeInBytes: 100 },
      ],
    });
    prepareDefaultCfnMock();

    garbageCollector = gc({
      type: 'ecr',
      rollbackBufferDays: 0,
      action: 'full',
    });
    await garbageCollector.garbageCollect();

    // ECR rejects an empty imageIds list, so the untagged page must not be described
    expect(ecrClient).toHaveReceivedCommandTimes(ListImagesCommand, 4);
    expect(ecrClient).toHaveReceivedCommandTimes(DescribeImagesCommand, 1);
    expect(ecrClient).toHaveReceivedCommandTimes(BatchGetImageCommand, 1);
    expect(ecrClient).toHaveReceivedCommandWith(DescribeImagesCommand, {
      repositoryName: 'REPO_NAME',
      imageIds: [{ imageDigest: 'digest3' }],
    });

    expect(ecrClient).toHaveReceivedCommandWith(BatchDeleteImageCommand, {
      repositoryName: 'REPO_NAME',
      imageIds: [
        { imageDigest: 'digest3' },
      ],
    });
  });

  test('fails on permission failure in BatchDeleteImage response without counting failed images', async () => {
    ioHost.clear();
    mockTheToolkitInfo({
      Outputs: [
        {
          OutputKey: 'BootstrapVersion',
          OutputValue: '999',
        },
      ],
    });

    ecrClient.on(BatchDeleteImageCommand).resolves({
      imageIds: [{ imageDigest: 'digest3' }],
      failures: [
        {
          imageId: { imageDigest: 'digest2' },
          failureCode: 'UpstreamAccessDenied',
          failureReason: 'Access denied to upstream registry',
        },
      ],
    });

    garbageCollector = gc({
      type: 'ecr',
      rollbackBufferDays: 0,
      action: 'full',
    });

    await expect(garbageCollector.garbageCollect()).rejects.toThrow(/UpstreamAccessDenied|Access denied/);
    ioHost.expectMessage({ level: 'error', containing: 'digest2' });
    ioHost.expectMessage({ level: 'error', containing: 'UpstreamAccessDenied' });
    // digest3 (100 bytes) succeeded, digest2 (300 MB) failed
    expect(ioHost.messages.map(m => m.message).join('\n')).toContain('1 assets (0.00 MiB) deleted.');
  });

  test('fails when BatchDeleteImage rejects with AccessDeniedException', async () => {
    ioHost.clear();
    mockTheToolkitInfo({
      Outputs: [
        {
          OutputKey: 'BootstrapVersion',
          OutputValue: '999',
        },
      ],
    });

    const accessDenied = new Error('User is not authorized to perform: ecr:BatchDeleteImage');
    accessDenied.name = 'AccessDeniedException';
    ecrClient.on(BatchDeleteImageCommand).rejects(accessDenied);

    garbageCollector = gc({
      type: 'ecr',
      rollbackBufferDays: 0,
      action: 'full',
    });

    await expect(garbageCollector.garbageCollect()).rejects.toThrow(/ecr:BatchDeleteImage/);
    expect(ioHost.messages.map(m => m.message).join('\n')).toContain('0 assets (0.00 MiB) deleted.');
  });

  test('counts only succeeded images and logs non-permission BatchDeleteImage failures', async () => {
    ioHost.clear();
    mockTheToolkitInfo({
      Outputs: [
        {
          OutputKey: 'BootstrapVersion',
          OutputValue: '999',
        },
      ],
    });

    ecrClient.on(BatchDeleteImageCommand).resolves({
      imageIds: [{ imageDigest: 'digest3' }],
      failures: [
        {
          imageId: { imageDigest: 'digest2' },
          failureCode: 'ImageNotFound',
          failureReason: 'Image does not exist',
        },
      ],
    });

    garbageCollector = gc({
      type: 'ecr',
      rollbackBufferDays: 0,
      action: 'full',
    });
    await garbageCollector.garbageCollect();

    ioHost.expectMessage({ level: 'error', containing: 'digest2' });
    ioHost.expectMessage({ level: 'error', containing: 'ImageNotFound' });
    expect(ioHost.messages.map(m => m.message).join('\n')).toContain('1 assets (0.00 MiB) deleted.');
  });

  test('reports accurate deleted sizes across multiple ECR delete batches', async () => {
    ioHost.clear();
    mockTheToolkitInfo({
      Outputs: [
        {
          OutputKey: 'BootstrapVersion',
          OutputValue: '999',
        },
      ],
    });

    const count = 150;
    ecrClient.on(ListImagesCommand).resolves({
      imageIds: Array.from({ length: count }, (_, i) => ({
        imageDigest: `digest${i}`,
        imageTag: `tag${i}`,
      })),
    });
    ecrClient.on(BatchGetImageCommand).resolves({
      images: Array.from({ length: count }, (_, i) => ({
        imageId: { imageDigest: `digest${i}` },
      })),
    });
    ecrClient.on(DescribeImagesCommand).resolves({
      imageDetails: Array.from({ length: count }, (_, i) => ({
        imageDigest: `digest${i}`,
        imageTags: [`tag${i}`],
        imagePushedAt: daysInThePast(10),
        imageSizeInBytes: i < 100 ? 0 : 1_048_576,
      })),
    });

    garbageCollector = gc({
      type: 'ecr',
      rollbackBufferDays: 0,
      action: 'full',
    });
    await garbageCollector.garbageCollect();

    expect(ecrClient).toHaveReceivedCommandTimes(BatchDeleteImageCommand, 2);
    expect(ioHost.messages.map(m => m.message).join('\n')).toContain('150 assets (50.00 MiB) deleted.');
  });
});

describe('CloudFormation API calls', () => {
  test('bootstrap filters out other bootstrap versions', async () => {
    mockTheToolkitInfo({
      Parameters: [{
        ParameterKey: 'Qualifier',
        ParameterValue: 'zzzzzz',
      }],
      Outputs: [
        {
          OutputKey: 'BootstrapVersion',
          OutputValue: '999',
        },
      ],
    });

    garbageCollector = gc({
      type: 's3',
      rollbackBufferDays: 3,
      action: 'full',
    });
    await garbageCollector.garbageCollect();

    expect(cfnClient).toHaveReceivedCommandTimes(GetTemplateSummaryCommand, 2);
    expect(cfnClient).toHaveReceivedCommandTimes(GetTemplateCommand, 0);
  });

  test('parameter hashes are included', async () => {
    mockTheToolkitInfo({
      Outputs: [
        {
          OutputKey: 'BootstrapVersion',
          OutputValue: '999',
        },
      ],
    });

    cfnClient.on(GetTemplateSummaryCommand).resolves({
      Parameters: [{
        ParameterKey: 'AssetParametersasset1',
        DefaultValue: 'asset1',
      }],
    });

    garbageCollector = gc({
      type: 's3',
      rollbackBufferDays: 0,
      action: 'full',
    });
    await garbageCollector.garbageCollect();

    expect(cfnClient).toHaveReceivedCommandTimes(ListStacksCommand, 1);
    expect(s3Client).toHaveReceivedCommandTimes(ListObjectsV2Command, 2);

    // no tagging
    expect(s3Client).toHaveReceivedCommandTimes(GetObjectTaggingCommand, 0);
    expect(s3Client).toHaveReceivedCommandTimes(PutObjectTaggingCommand, 0);

    // assets are to be deleted
    expect(s3Client).toHaveReceivedCommandWith(DeleteObjectsCommand, {
      Bucket: 'BUCKET_NAME',
      Delete: {
        Objects: [
          // no 'asset1'
          { Key: 'asset2' },
          { Key: 'asset3' },
        ],
        Quiet: true,
      },
    });
  });
});

function prepareDefaultCfnMock() {
  const client = cfnClient;
  client.reset();

  client.on(ListStacksCommand).resolves({
    StackSummaries: [
      { StackName: 'Stack1', StackStatus: 'CREATE_COMPLETE', CreationTime: new Date() },
      { StackName: 'Stack2', StackStatus: 'UPDATE_COMPLETE', CreationTime: new Date() },
    ],
  });

  client.on(GetTemplateSummaryCommand).resolves({
    Parameters: [{
      ParameterKey: 'BootstrapVersion',
      DefaultValue: '/cdk-bootstrap/abcde/version',
    }],
  });

  client.on(GetTemplateCommand).resolves({
    TemplateBody: 'abcde',
  });

  return client;
}

function prepareDefaultS3Mock() {
  const client = s3Client;
  client.reset();

  client.on(ListObjectsV2Command).resolves({
    Contents: [
      { Key: 'asset1', LastModified: new Date(Date.now() - (2 * DAY)) },
      { Key: 'asset2', LastModified: new Date(Date.now() - (10 * DAY)) },
      { Key: 'asset3', LastModified: new Date(Date.now() - (100 * DAY)) },
    ],
    KeyCount: 3,
  });

  client.on(GetObjectTaggingCommand).callsFake((params) => ({
    TagSet: params.Key === 'asset2' ? [{ Key: S3_ISOLATED_TAG, Value: new Date().toISOString() }] : [],
  }));

  return client;
}

/**
 * Counts how many calls are in flight at the same time. Each call stays in flight
 * until a later microtask, so calls that are awaited one at a time never overlap.
 * It does not use timers, because other tests in this file leave fake timers on.
 */
function trackConcurrency() {
  const tracker = {
    inFlight: 0,
    max: 0,
    async call<T>(result: T): Promise<T> {
      tracker.inFlight++;
      tracker.max = Math.max(tracker.max, tracker.inFlight);
      await Promise.resolve();
      tracker.inFlight--;
      return result;
    },
  };
  return tracker;
}

function prepareDefaultEcrMock() {
  const client = ecrClient;
  client.reset();

  client.on(BatchGetImageCommand).resolves({
    images: [
      { imageId: { imageDigest: 'digest1' } },
      { imageId: { imageDigest: 'digest2' } },
      { imageId: { imageDigest: 'digest3' } },
    ],
  });

  client.on(DescribeImagesCommand).resolves({
    imageDetails: [
      { imageDigest: 'digest3', imageTags: ['klmno'], imagePushedAt: daysInThePast(2), imageSizeInBytes: 100 },
      { imageDigest: 'digest2', imageTags: ['fghij'], imagePushedAt: daysInThePast(10), imageSizeInBytes: 300_000_000 },
      {
        imageDigest: 'digest1',
        imageTags: ['abcde'],
        imagePushedAt: daysInThePast(100),
        imageSizeInBytes: 1_000_000_000,
      },
    ],
  });

  client.on(ListImagesCommand).resolves({
    imageIds: [
      { imageDigest: 'digest1', imageTag: 'abcde' }, // inuse
      { imageDigest: 'digest2', imageTag: 'fghij' },
      { imageDigest: 'digest3', imageTag: 'klmno' },
    ],
  });

  return client;
}

describe('Garbage Collection with large # of objects', () => {
  const keyCount = 10000;

  test('tag only', async () => {
    mockTheToolkitInfo({
      Outputs: [
        {
          OutputKey: 'BootstrapVersion',
          OutputValue: '999',
        },
      ],
    });

    mockClientsForLargeObjects();

    garbageCollector = gc({
      type: 's3',
      rollbackBufferDays: 1,
      action: 'tag',
    });
    await garbageCollector.garbageCollect();

    expect(cfnClient).toHaveReceivedCommandTimes(ListStacksCommand, 1);
    expect(s3Client).toHaveReceivedCommandTimes(ListObjectsV2Command, 2);

    // tagging is performed
    expect(s3Client).toHaveReceivedCommandTimes(GetObjectTaggingCommand, keyCount);
    expect(s3Client).toHaveReceivedCommandTimes(DeleteObjectTaggingCommand, 1000); // 1000 in use assets are erroneously tagged
    expect(s3Client).toHaveReceivedCommandTimes(PutObjectTaggingCommand, 5000); // 8000-4000 assets need to be tagged, + 1000 (since untag also calls this)
  });

  test('delete-tagged only', async () => {
    mockTheToolkitInfo({
      Outputs: [
        {
          OutputKey: 'BootstrapVersion',
          OutputValue: '999',
        },
      ],
    });

    mockClientsForLargeObjects();

    garbageCollector = gc({
      type: 's3',
      rollbackBufferDays: 1,
      action: 'delete-tagged',
    });
    await garbageCollector.garbageCollect();

    expect(cfnClient).toHaveReceivedCommandTimes(ListStacksCommand, 1);
    expect(s3Client).toHaveReceivedCommandTimes(ListObjectsV2Command, 2);

    // delete previously tagged objects
    expect(s3Client).toHaveReceivedCommandTimes(GetObjectTaggingCommand, keyCount);
    expect(s3Client).toHaveReceivedCommandTimes(DeleteObjectsCommand, 4); // 4000 isolated assets are already tagged, deleted in batches of 1000
  });

  test('tag calls run concurrently, at most 50 at a time', async () => {
    mockTheToolkitInfo({
      Outputs: [
        {
          OutputKey: 'BootstrapVersion',
          OutputValue: '999',
        },
      ],
    });

    mockClientsForLargeObjects();
    const reads = trackConcurrency();
    const untags = trackConcurrency();
    const tags = trackConcurrency();
    s3Client.on(GetObjectTaggingCommand).callsFake((params) => reads.call(largeObjectTagging(params.Key)));
    s3Client.on(DeleteObjectTaggingCommand).callsFake(() => untags.call({}));
    // untagging also writes the remaining tags back, so only count writes of the isolated tag
    s3Client.on(PutObjectTaggingCommand).callsFake((params) =>
      params.Tagging.TagSet.some((tag: Tag) => tag.Key === S3_ISOLATED_TAG) ? tags.call({}) : {});

    garbageCollector = gc({
      type: 's3',
      rollbackBufferDays: 1,
      action: 'tag',
    });
    await garbageCollector.garbageCollect();

    expect(reads.max).toBe(50);
    expect(untags.max).toBe(50);
    expect(tags.max).toBe(50);
  });

  function mockClientsForLargeObjects() {
    cfnClient.on(ListStacksCommand).resolves({
      StackSummaries: [
        { StackName: 'Stack1', StackStatus: 'CREATE_COMPLETE', CreationTime: new Date() },
      ],
    });

    cfnClient.on(GetTemplateSummaryCommand).resolves({
      Parameters: [{
        ParameterKey: 'BootstrapVersion',
        DefaultValue: '/cdk-bootstrap/abcde/version',
      }],
    });

    // add every 5th asset hash to the mock template body: 8000 assets are isolated
    const mockTemplateBody: string[] = [];
    for (let i = 0; i < keyCount; i += 5) {
      mockTemplateBody.push(`asset${i}hash`);
    }
    cfnClient.on(GetTemplateCommand).resolves({
      TemplateBody: mockTemplateBody.join('-'),
    });

    const contents: { Key: string; LastModified: Date }[] = [];
    for (let i = 0; i < keyCount; i++) {
      contents.push({
        Key: `asset${i}hash`,
        LastModified: new Date(0),
      });
    }

    s3Client.on(ListObjectsV2Command).resolves({
      Contents: contents,
      KeyCount: keyCount,
    });

    s3Client.on(GetObjectTaggingCommand).callsFake((params) => largeObjectTagging(params.Key));
  }

  // every other object has the isolated tag: of the 8000 isolated assets, 4000 already are tagged.
  // of the 2000 in use assets, 1000 are tagged.
  function largeObjectTagging(key: string) {
    return {
      TagSet: Number(key[key.length - 5]) % 2 === 0
        ? [{ Key: S3_ISOLATED_TAG, Value: new Date(2000, 1, 1).getTime() }]
        : [],
    };
  }
});

describe('BackgroundStackRefresh', () => {
  let backgroundRefresh: BackgroundStackRefresh;
  let refreshProps: BackgroundStackRefreshProps;
  let setTimeoutSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.useFakeTimers();
    setTimeoutSpy = jest.spyOn(global, 'setTimeout');

    const foo = new MockSdk();

    refreshProps = {
      cfn: foo.cloudFormation(),
      ioHelper: ioHost.asHelper('gc'),
      activeAssets: new ActiveAssetCache(),
    };

    backgroundRefresh = new BackgroundStackRefresh(refreshProps);
  });

  afterEach(() => {
    jest.clearAllTimers();
    setTimeoutSpy.mockRestore();
  });

  test('should start after a delay', () => {
    void backgroundRefresh.start();
    expect(setTimeoutSpy).toHaveBeenCalledTimes(1);
    expect(setTimeoutSpy).toHaveBeenLastCalledWith(expect.any(Function), 300000);
  });

  test('should refresh stacks and schedule next refresh', async () => {
    void backgroundRefresh.start();

    // Run the first timer (which should trigger the first refresh)
    await jest.runOnlyPendingTimersAsync();

    expect(cfnClient).toHaveReceivedCommandTimes(ListStacksCommand, 1);

    expect(setTimeoutSpy).toHaveBeenCalledTimes(2); // Once for start, once for next refresh
    expect(setTimeoutSpy).toHaveBeenLastCalledWith(expect.any(Function), 300000);

    // Run the first timer (which triggers the first refresh)
    await jest.runOnlyPendingTimersAsync();

    expect(cfnClient).toHaveReceivedCommandTimes(ListStacksCommand, 2);
    expect(setTimeoutSpy).toHaveBeenCalledTimes(3); // Two refreshes plus one more scheduled
  });

  test('should wait for the next refresh if called within time frame', async () => {
    void backgroundRefresh.start();

    // Run the first timer (which triggers the first refresh)
    await jest.runOnlyPendingTimersAsync();

    const waitPromise = backgroundRefresh.noOlderThan(180000); // 3 minutes
    jest.advanceTimersByTime(120000); // Advance time by 2 minutes

    await expect(waitPromise).resolves.toBeUndefined();
  });

  test('should wait for the next refresh if refresh lands before the timeout', async () => {
    void backgroundRefresh.start();

    // Run the first timer (which triggers the first refresh)
    await jest.runOnlyPendingTimersAsync();
    jest.advanceTimersByTime(24000); // Advance time by 4 minutes

    const waitPromise = backgroundRefresh.noOlderThan(300000); // 5 minutes
    jest.advanceTimersByTime(120000); // Advance time by 2 minutes, refresh should fire

    await expect(waitPromise).resolves.toBeUndefined();
  });

  test('should reject if the refresh takes too long', async () => {
    void backgroundRefresh.start();

    // Run the first timer (which triggers the first refresh)
    await jest.runOnlyPendingTimersAsync();
    jest.advanceTimersByTime(120000); // Advance time by 2 minutes

    const waitPromise = backgroundRefresh.noOlderThan(0); // 0 seconds
    jest.advanceTimersByTime(120000); // Advance time by 2 minutes

    await expect(waitPromise).rejects.toThrow('refreshStacks took too long; the background thread likely threw an error');
  });

  test('stop() prevents rescheduling even if called during an in-flight refresh', async () => {
    // Make listStacks return a promise we control, so refresh() stays in flight
    // while stop() is called.
    let resolveListStacks: (value: any) => void = () => {
    };
    cfnClient.on(ListStacksCommand).callsFake(() => new Promise((resolve) => {
      resolveListStacks = resolve;
    }));

    void backgroundRefresh.start();

    // Fire the initial 5-minute timer; refresh() begins and suspends awaiting listStacks.
    await jest.runOnlyPendingTimersAsync();

    // Caller decides to stop while refresh() is mid-await.
    setTimeoutSpy.mockClear();
    backgroundRefresh.stop();

    // Complete the in-flight refresh(). Without the stopped-flag guard, refresh()
    // would reinstall a setTimeout here and pin the event loop indefinitely.
    resolveListStacks({ StackSummaries: [] });
    // Drain microtasks thoroughly so the in-flight refresh() fully unwinds.
    for (let i = 0; i < 50; i++) {
      await Promise.resolve();
    }
    await jest.advanceTimersByTimeAsync(0);

    expect(setTimeoutSpy).not.toHaveBeenCalled();
    expect(jest.getTimerCount()).toBe(0);
  });

  test('noOlderThan() clears its timeout handle once the refresh lands (no leaked timer)', async () => {
    void backgroundRefresh.start();
    await jest.runOnlyPendingTimersAsync(); // first refresh lands; lastRefreshTime = T0, next refresh scheduled for T0+300000

    jest.advanceTimersByTime(299000); // T0+299000: 1s before the next background refresh fires

    const timerCountBefore = jest.getTimerCount();

    // 100s is shorter than the 299s elapsed since the last refresh, so this must take
    // the "wait for it" branch rather than resolving immediately -- and it's much
    // longer than the 1s until the next background refresh, so that refresh (not
    // this call's own timeout) is what resolves it.
    const waitPromise = backgroundRefresh.noOlderThan(100000);
    // A new timer was armed for this call's timeout race.
    expect(jest.getTimerCount()).toBeGreaterThan(timerCountBefore);

    jest.advanceTimersByTime(1000); // T0+300000: the next background refresh lands and resolves us
    await expect(waitPromise).resolves.toBeUndefined();

    // The timeout side of the race must have been cleared, not left pending.
    expect(jest.getTimerCount()).toBe(timerCountBefore);
  });

  test('noOlderThan() does not leave a dangling entry in queuedPromises after it times out', async () => {
    void backgroundRefresh.start();
    await jest.runOnlyPendingTimersAsync();
    jest.advanceTimersByTime(120000);

    const waitPromise = backgroundRefresh.noOlderThan(0);
    jest.advanceTimersByTime(120000);
    await expect(waitPromise).rejects.toThrow('refreshStacks took too long; the background thread likely threw an error');

    // A stale resolver left behind here would sit in the queue forever (only
    // justRefreshedStacks() drains it), growing unboundedly under repeated timeouts.
    expect((backgroundRefresh as any).queuedPromises).toHaveLength(0);
  });

  test('many concurrent noOlderThan() timeouts do not accumulate in queuedPromises', async () => {
    void backgroundRefresh.start();
    await jest.runOnlyPendingTimersAsync();
    jest.advanceTimersByTime(120000);

    const waitPromises = Array.from({ length: 25 }, () => backgroundRefresh.noOlderThan(0));
    jest.advanceTimersByTime(120000);
    await Promise.allSettled(waitPromises);

    expect((backgroundRefresh as any).queuedPromises).toHaveLength(0);
  });
});

describe('ProgressPrinter', () => {
  let progressPrinter: ProgressPrinter;
  let setInterval: jest.SpyInstance;
  let clearInterval: jest.SpyInstance;

  beforeEach(() => {
    jest.useFakeTimers();
    setInterval = jest.spyOn(global, 'setInterval');
    clearInterval = jest.spyOn(global, 'clearInterval');

    ioHost.clear();
    progressPrinter = new ProgressPrinter(ioHost.asHelper('gc'), 0, 1000);
  });

  afterEach(() => {
    jest.clearAllTimers();
    setInterval.mockRestore();
    clearInterval.mockRestore();
  });

  test('throws if start is called twice without stop', () => {
    progressPrinter.start();

    expect(setInterval).toHaveBeenCalledTimes(1);
    expect(() => progressPrinter.start()).toThrow('ProgressPrinter is already running. Stop it first using the stop() method before starting it again.');
  });

  test('does not report NaN% when there are no assets to scan (#625)', () => {
    // totalAssets is 0 (empty bucket/repo). The final flush would otherwise divide 0/0.
    progressPrinter = new ProgressPrinter(ioHost.asHelper('gc'), 0, 1000);

    progressPrinter.stop(); // prints one last time

    const printed = ioHost.messages.map(m => m.message).join('\n');
    expect(printed).not.toContain('NaN');
    expect(printed).toContain('[100.00%]');
  });

  test('reports a real percentage when total is known', () => {
    progressPrinter = new ProgressPrinter(ioHost.asHelper('gc'), 10, 1000);

    progressPrinter.reportScannedAsset(5);
    progressPrinter.stop();

    const printed = ioHost.messages.map(m => m.message).join('\n');
    expect(printed).not.toContain('NaN');
    expect(printed).toContain('[50.00%]');
  });

  test('print action reports assets eligible for deletion instead of "0 tagged, 0 deleted" (#625)', () => {
    progressPrinter = new ProgressPrinter(ioHost.asHelper('gc'), 2, 1000, 'print');

    // 2 isolated assets of 1 MiB each are eligible for garbage collection.
    progressPrinter.reportEligibleAsset([
      { size: 1_048_576 } as any,
      { size: 1_048_576 } as any,
    ]);
    progressPrinter.reportScannedAsset(2);
    progressPrinter.stop();

    const printed = ioHost.messages.map(m => m.message).join('\n');
    expect(printed).not.toContain('NaN');
    expect(printed).toContain('[100.00%]');
    expect(printed).toContain('2 assets');
    expect(printed).toContain('eligible for deletion');
    // The misleading "0 assets ... tagged, 0 assets ... deleted" line should not be shown for the print action.
    expect(printed).not.toContain('tagged');
  });
});

function daysInThePast(days: number): Date {
  const d = new Date();
  d.setDate(d.getDate() - days);
  return d;
}

function yearsInTheFuture(years: number): Date {
  const d = new Date();
  d.setFullYear(d.getFullYear() + years);
  return d;
}
