import { formatDifferences, formatSecurityChanges, fullDiff, resourceReferencePath } from '../lib';

function stripAnsi(s: string): string {
  return s.replace(/\x1B\[[0-?]*[ -/]*[@-~]/g, '');
}

function formatResources(logicalToPathMap: Record<string, string>, resources: Record<string, any>): string {
  const chunks: string[] = [];
  const stream = {
    write(chunk: string) {
      chunks.push(chunk);
      return true;
    },
  } as unknown as NodeJS.WritableStream;
  formatDifferences(stream, fullDiff({ Resources: {} }, { Resources: resources }), logicalToPathMap);
  return stripAnsi(chunks.join(''));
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
    return stripAnsi(chunks.join(''));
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

describe('security change tables for each kind of resource', () => {
  function securityOutput(
    oldResources: Record<string, any>,
    newResources: Record<string, any>,
    logicalToPathMap: Record<string, string> = {},
  ): string {
    const chunks: string[] = [];
    const stream = {
      write(chunk: string) {
        chunks.push(chunk);
        return true;
      },
      columns: 400,
    } as unknown as NodeJS.WritableStream;
    formatSecurityChanges(stream, fullDiff({ Resources: oldResources }, { Resources: newResources }), logicalToPathMap);
    return stripAnsi(chunks.join(''));
  }
  const path = (p: string) => ({ 'aws:cdk:path': p });
  const document = (actions: string[]) => ({ Version: '2012-10-17', Statement: [{ Effect: 'Allow', Action: actions, Resource: '*', Principal: { AWS: 'arn:aws:iam::123456789012:root' } }] });

  test.each([
    ['an IAM policy', {
      Type: 'AWS::IAM::Policy',
      Properties: { PolicyName: 'p', Roles: ['r'], PolicyDocument: { Version: '2012-10-17', Statement: [{ Effect: 'Allow', Action: 's3:*', Resource: '*' }] } },
    }],
    ['a bucket policy', { Type: 'AWS::S3::BucketPolicy', Properties: { Bucket: 'b', PolicyDocument: document(['s3:GetObject']) } }],
    ['a Lambda permission', { Type: 'AWS::Lambda::Permission', Properties: { FunctionName: 'f', Action: 'lambda:InvokeFunction', Principal: 's3.amazonaws.com' } }],
    ['a security group ingress rule', {
      Type: 'AWS::EC2::SecurityGroupIngress',
      Properties: { GroupId: 'sg-1', IpProtocol: 'tcp', FromPort: 22, ToPort: 22, CidrIp: '0.0.0.0/0' },
    }],
  ])('%s that is added or removed', (_, resource) => {
    const withPath = { ...resource, Metadata: path('MyStack/MyConstruct/Thing/Resource') };

    expect(securityOutput({}, { Thing: withPath })).toContain('MyStack/MyConstruct/Thing');
    // A removed resource only has its path in the old template
    expect(securityOutput({ Thing: withPath }, {})).toContain('MyStack/MyConstruct/Thing');
  });

  test('the same statement defined by two resources', () => {
    const output = securityOutput({}, {
      A: { Type: 'AWS::S3::BucketPolicy', Properties: { Bucket: 'b', PolicyDocument: document(['s3:GetObject']) }, Metadata: path('MyStack/A/Resource') },
      B: { Type: 'AWS::S3::BucketPolicy', Properties: { Bucket: 'b', PolicyDocument: document(['s3:GetObject']) }, Metadata: path('MyStack/B/Resource') },
    });

    expect(output).toContain('MyStack/A');
    expect(output).toContain('MyStack/B');
  });
});

describe('resourceReferencePath', () => {
  test.each([
    ['/MyStack/MyBucket/Resource', 'MyStack/MyBucket'],
    ['/MyStack/MyTopic/Default', 'MyStack/MyTopic'],
    ['MyStack/MyBucket/Resource', 'MyStack/MyBucket'],
    ['/MyStack/Resource', 'MyStack/Resource'],
    ['/MyStack/MyBucket/Policy', 'MyStack/MyBucket/Policy'],
    ['/MyStack/Resource/Default', 'MyStack/Resource'],
  ])('%s is shown as %s', (constructPath: string, expected: string) => {
    expect(resourceReferencePath(constructPath)).toEqual(expected);
  });
});
