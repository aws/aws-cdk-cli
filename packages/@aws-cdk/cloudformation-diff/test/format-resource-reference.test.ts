import chalk from 'chalk';
import { formatDifferences, formatSecurityChanges, fullDiff } from '../lib';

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

describe('security change tables', () => {
  function formatSecurity(logicalToPathMap: Record<string, string>, oldResources: Record<string, any>, newResources: Record<string, any>): string {
    const chunks: string[] = [];
    const stream = {
      write(chunk: string) {
        chunks.push(chunk);
        return true;
      },
      columns: 400,
    } as unknown as NodeJS.WritableStream;
    formatSecurityChanges(stream, fullDiff({ Resources: oldResources }, { Resources: newResources }), logicalToPathMap);
    return chunks.join('');
  }

  const role = (actions: string[], managedPolicies: string[] = []) => ({
    Type: 'AWS::IAM::Role',
    Properties: {
      AssumeRolePolicyDocument: { Version: '2012-10-17', Statement: [{ Effect: 'Allow', Action: 'sts:AssumeRole', Principal: { Service: 'lambda.amazonaws.com' } }] },
      Policies: [{ PolicyName: 'Inline', PolicyDocument: { Version: '2012-10-17', Statement: [{ Effect: 'Allow', Action: actions, Resource: '*' }] } }],
      ManagedPolicyArns: managedPolicies,
    },
  });

  test('show the construct path of the resource that defines each change', () => {
    const output = formatSecurity(
      { Role: '/MyStack/MyFunction/ServiceRole/Resource', Group: 'MyStack/MyGroup/Resource' },
      { Role: role(['s3:GetObject']) },
      {
        Role: role(['s3:*'], ['arn:aws:iam::aws:policy/ReadOnlyAccess']),
        Group: {
          Type: 'AWS::EC2::SecurityGroup',
          Properties: { GroupDescription: 'g', SecurityGroupIngress: [{ IpProtocol: 'tcp', FromPort: 22, ToPort: 22, CidrIp: '0.0.0.0/0' }] },
        },
      },
    );

    expect(output).toMatch(/Defined in/);
    expect(output.match(/MyStack\/MyFunction\/ServiceRole(?!\/)/g)?.length).toBeGreaterThanOrEqual(2);
    expect(output).toContain('MyStack/MyGroup');
  });

  test('show the logical ID without a construct path', () => {
    const output = formatSecurity({}, { Role: role(['s3:GetObject']) }, { Role: role(['s3:*']) });

    expect(output).toMatch(/│ Role\s+│/);
  });
});
