import chalk from 'chalk';
import { formatDifferences, fullDiff } from '../lib';

beforeAll(() => {
  chalk.level = 0;
});

function formatResources(logicalToPathMap: Record<string, string>, resources: Record<string, any>): string {
  const chunks: string[] = [];
  const stream = {
    write(chunk: string) {
      chunks.push(chunk);
      return true;
    },
  } as unknown as NodeJS.WritableStream;
  formatDifferences(stream, fullDiff({ Resources: {} }, { Resources: resources }), logicalToPathMap);
  return chunks.join('');
}

describe('resource lines', () => {
  test('show the construct path with the stack, without a trailing Resource or Default', () => {
    const output = formatResources(
      {
        Bucket: '/MyStack/MyBucket/Resource',
        Queue: 'MyStack/MyConstruct/Queue/Default',
        Topic: 'MyStack/MyTopic',
      },
      {
        Bucket: { Type: 'AWS::S3::Bucket' },
        Queue: { Type: 'AWS::SQS::Queue' },
        Topic: { Type: 'AWS::SNS::Topic' },
      },
    );

    expect(output).toContain('[+] AWS::S3::Bucket MyStack/MyBucket Bucket');
    expect(output).toContain('[+] AWS::SQS::Queue MyStack/MyConstruct/Queue Queue');
    expect(output).toContain('[+] AWS::SNS::Topic MyStack/MyTopic Topic');
  });

  test('keep a Resource component directly under the stack', () => {
    const output = formatResources({ Bucket: 'MyStack/Resource' }, { Bucket: { Type: 'AWS::S3::Bucket' } });

    expect(output).toContain('[+] AWS::S3::Bucket MyStack/Resource Bucket');
  });

  test('show only the logical ID without a construct path', () => {
    const output = formatResources({}, { Bucket: { Type: 'AWS::S3::Bucket' } });

    expect(output).toContain('[+] AWS::S3::Bucket Bucket');
  });
});
