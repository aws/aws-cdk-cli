import { fullDiff, ResourceImpact } from '@aws-cdk/cloudformation-diff';
import { ChangeAllowance, formatAllowedChange, parseAllowChange } from '../../../lib/api/diff/allow-change';
import { findDestructiveChanges } from '../../../lib/api/diff/destructive-changes';
import { DiffFormatter } from '../../../lib/api/diff/diff-formatter';
import { AnyChangeApprovalReason, PermissionChangeType } from '../../../lib/payloads';

const path = (p: string) => ({ 'aws:cdk:path': p });

function policy(actions: string[]) {
  return {
    Version: '2012-10-17',
    Statement: [{ Effect: 'Allow', Action: actions, Resource: '*' }],
  };
}

describe('parseAllowChange', () => {
  test('a selector without checks is allowed for all checks', () => {
    expect(parseAllowChange('AWS::ApiGateway::Deployment')).toEqual({
      text: 'AWS::ApiGateway::Deployment',
      checks: ['any-change', 'broadening', 'destructive'],
      matchesType: true,
      resource: 'AWS::ApiGateway::Deployment',
    });
  });

  test('checks, construct path and property', () => {
    expect(parseAllowChange('destructive,broadening=MyStack/MyFunction/**#Code.S3Key')).toEqual({
      text: 'destructive,broadening=MyStack/MyFunction/**#Code.S3Key',
      checks: ['destructive', 'broadening'],
      matchesType: false,
      resource: 'MyStack/MyFunction/**',
      property: 'Code.S3Key',
    });
  });

  test('leading and trailing slashes of a construct path are ignored', () => {
    expect(parseAllowChange('/MyStack/MyApi/').resource).toEqual('MyStack/MyApi');
  });

  test('text before "=" that is not a list of lowercase words is part of the selector', () => {
    expect(parseAllowChange('MyStack/a=b')).toEqual(expect.objectContaining({
      checks: ['any-change', 'broadening', 'destructive'],
      resource: 'MyStack/a=b',
    }));
  });

  test.each([
    ['', 'the value is empty'],
    [' AWS::S3::Bucket', 'whitespace'],
    ['destrucitve=AWS::S3::Bucket', "unknown check 'destrucitve'"],
    ['destructive=', 'it must select a resource type or a construct path'],
    ['/', 'it must select a resource type or a construct path'],
    ['#Tags', 'it must select a resource type or a construct path'],
    ['!MyStack/**', 'negated selectors are not supported'],
    ['MyStack/MyFunction#', 'the property after "#"'],
    ['MyStack/MyFunction#.Code', 'the property after "#"'],
    ['MyStack/MyFunction#!Code', 'the property after "#"'],
    ['destructive = AWS::S3::Bucket', 'whitespace around the checks'],
    ['destructive= AWS::S3::Bucket', 'whitespace around the checks'],
    ['destructive, broadening=AWS::S3::Bucket', 'whitespace around the checks'],
  ])('rejects %j', (text, message) => {
    expect(() => parseAllowChange(text)).toThrow(message);
  });
});

describe('ChangeAllowance', () => {
  test('appliesTo tells whether any rule is for a check', () => {
    const allowance = new ChangeAllowance(['destructive,broadening=AWS::SNS::Topic']);

    expect(allowance.appliesTo('destructive')).toBe(true);
    expect(allowance.appliesTo('any-change')).toBe(false);
    expect(new ChangeAllowance(['AWS::SNS::Topic']).appliesTo('any-change')).toBe(true);
  });

  test('without rules, the diff is returned as is', () => {
    const diff = fullDiff({ Resources: {} }, { Resources: { Topic: { Type: 'AWS::SNS::Topic' } } });
    const allowance = new ChangeAllowance([]);

    expect(allowance.isEmpty).toBe(true);
    expect(allowance.apply(diff, 'MyStack', {}, 'any-change')).toEqual({ diff, allowed: [] });
  });

  test('a resource type rule leaves all changes to resources of that type out', () => {
    const diff = fullDiff(
      { Resources: { Deployment: { Type: 'AWS::ApiGateway::Deployment', Properties: { RestApiId: 'a' } } } },
      {
        Resources: {
          Deployment2: { Type: 'AWS::ApiGateway::Deployment', Properties: { RestApiId: 'a' }, Metadata: path('MyStack/MyApi/Deployment/Resource') },
          Topic: { Type: 'AWS::SNS::Topic' },
        },
      },
    );

    const result = new ChangeAllowance(['AWS::ApiGateway::*']).apply(diff, 'MyStack', {}, 'any-change');

    expect(result.diff.resources.logicalIds).toEqual(['Topic']);
    expect(result.allowed).toEqual([
      { stackName: 'MyStack', logicalId: 'Deployment', resourceType: 'AWS::ApiGateway::Deployment', rule: 'AWS::ApiGateway::*' },
      {
        stackName: 'MyStack',
        logicalId: 'Deployment2',
        resourceType: 'AWS::ApiGateway::Deployment',
        constructPath: 'MyStack/MyApi/Deployment/Resource',
        rule: 'AWS::ApiGateway::*',
      },
    ]);
    // The original diff is not modified
    expect(diff.resources.logicalIds).toHaveLength(3);
  });

  test('a resource whose type changes is only allowed by a type rule that matches both types', () => {
    const diff = fullDiff(
      { Resources: { X: { Type: 'AWS::S3::Bucket' } } },
      { Resources: { X: { Type: 'AWS::IAM::Policy', Properties: { PolicyDocument: policy(['*']), PolicyName: 'p', Roles: ['r'] } } } },
    );

    for (const check of ['any-change', 'broadening', 'destructive'] as const) {
      expect(new ChangeAllowance(['AWS::S3::Bucket']).apply(diff, 'MyStack', {}, check).diff.resources.logicalIds).toEqual(['X']);
      expect(new ChangeAllowance(['AWS::IAM::Policy']).apply(diff, 'MyStack', {}, check).diff.resources.logicalIds).toEqual(['X']);
      expect(new ChangeAllowance(['AWS::{S3,IAM}::*']).apply(diff, 'MyStack', {}, check).diff.resources.logicalIds).toEqual([]);
    }
  });

  test('a construct path rule matches the full path, with or without the default child, but not without the stack', () => {
    const diff = fullDiff(
      { Resources: {} },
      {
        Resources: {
          Deployment: { Type: 'AWS::ApiGateway::Deployment', Metadata: path('/MyStack/MyApi/Deployment/Resource') },
          Stage: { Type: 'AWS::ApiGateway::Stage', Metadata: path('/MyStack/MyApi/Stage/Resource') },
        },
      },
    );

    for (const rule of ['MyStack/MyApi/Deployment', 'MyStack/MyApi/Deployment/Resource', 'MyStack/*/Deployment']) {
      expect(new ChangeAllowance([rule]).apply(diff, 'MyStack', {}, 'any-change').diff.resources.logicalIds).toEqual(['Stage']);
    }
    expect(new ChangeAllowance(['MyApi/Deployment']).apply(diff, 'MyStack', {}, 'any-change').diff.resources.logicalIds)
      .toEqual(['Deployment', 'Stage']);
    expect(new ChangeAllowance(['MyStack/MyApi/**']).apply(diff, 'MyStack', {}, 'any-change').diff.isEmpty).toBe(true);
  });

  test('construct paths passed in take precedence over the metadata', () => {
    const diff = fullDiff({ Resources: {} }, { Resources: { Topic: { Type: 'AWS::SNS::Topic', Metadata: path('MyStack/Old') } } });

    const result = new ChangeAllowance(['MyStack/New']).apply(diff, 'MyStack', { Topic: '/MyStack/New' }, 'any-change');

    expect(result.diff.isEmpty).toBe(true);
    expect(result.allowed).toEqual([expect.objectContaining({ constructPath: '/MyStack/New' })]);
  });

  test('a rule is only applied to the checks it lists', () => {
    const diff = fullDiff({ Resources: {} }, { Resources: { Topic: { Type: 'AWS::SNS::Topic' } } });
    const allowance = new ChangeAllowance(['destructive,broadening=AWS::SNS::Topic']);

    expect(allowance.apply(diff, 'MyStack', {}, 'any-change').diff.isEmpty).toBe(false);
    expect(allowance.apply(diff, 'MyStack', {}, 'destructive').diff.isEmpty).toBe(true);
    expect(allowance.apply(diff, 'MyStack', {}, 'broadening').diff.isEmpty).toBe(true);
  });

  describe('property rules', () => {
    const oldFunction = {
      Type: 'AWS::Lambda::Function',
      Properties: { Code: { S3Bucket: 'bucket', S3Key: 'old.zip' }, Timeout: 3 },
      Metadata: path('MyStack/MyFunction/Resource'),
    };

    test('leave a property change out when all of its differences are allowed', () => {
      const diff = fullDiff(
        { Resources: { Fn: oldFunction } },
        { Resources: { Fn: { ...oldFunction, Properties: { ...oldFunction.Properties, Code: { S3Bucket: 'bucket', S3Key: 'new.zip' } } } } },
      );

      for (const rule of ['AWS::Lambda::Function#Code', 'MyStack/MyFunction#Code.S3Key', 'MyStack/MyFunction#Code.*', '**#Code']) {
        const result = new ChangeAllowance([rule]).apply(diff, 'MyStack', {}, 'any-change');
        expect(result.diff.isEmpty).toBe(true);
        expect(result.allowed).toEqual([expect.objectContaining({ logicalId: 'Fn', property: 'Code', rule })]);
      }
    });

    test('keep a property change when some of its differences are not allowed', () => {
      const diff = fullDiff(
        { Resources: { Fn: oldFunction } },
        { Resources: { Fn: { ...oldFunction, Properties: { ...oldFunction.Properties, Code: { S3Bucket: 'other', S3Key: 'new.zip' } } } } },
      );

      const result = new ChangeAllowance(['MyStack/MyFunction#Code.S3Key']).apply(diff, 'MyStack', {}, 'any-change');

      expect(result.diff.resources.get('Fn').propertyUpdates).toHaveProperty('Code');
      expect(result.allowed).toEqual([]);
    });

    test('keep the changes to other properties', () => {
      const diff = fullDiff(
        { Resources: { Fn: oldFunction } },
        { Resources: { Fn: { ...oldFunction, Properties: { Code: { S3Bucket: 'bucket', S3Key: 'new.zip' }, Timeout: 10 } } } },
      );

      const result = new ChangeAllowance(['AWS::Lambda::Function#Code']).apply(diff, 'MyStack', {}, 'any-change');

      expect(Object.keys(result.diff.resources.get('Fn').propertyUpdates)).toEqual(['Timeout']);
    });

    test('do not apply to added or removed resources', () => {
      const diff = fullDiff({ Resources: {} }, { Resources: { Fn: oldFunction } });

      const result = new ChangeAllowance(['AWS::Lambda::Function#Code']).apply(diff, 'MyStack', {}, 'any-change');

      expect(result.diff.resources.logicalIds).toEqual(['Fn']);
      expect(result.allowed).toEqual([]);
    });

    test('a replacement caused only by allowed properties is not destructive', () => {
      const oldTable = { Type: 'AWS::DynamoDB::Table', Properties: { TableName: 'old', BillingMode: 'PROVISIONED' } };
      const diff = fullDiff(
        { Resources: { Table: oldTable } },
        { Resources: { Table: { ...oldTable, Properties: { TableName: 'new', BillingMode: 'PAY_PER_REQUEST' } } } },
      );
      expect(diff.resources.get('Table').changeImpact).toEqual(ResourceImpact.WILL_REPLACE);

      const result = new ChangeAllowance(['AWS::DynamoDB::Table#TableName']).apply(diff, 'MyStack', {}, 'destructive');

      expect(result.diff.resources.get('Table').changeImpact).toEqual(ResourceImpact.WILL_UPDATE);
      expect(findDestructiveChanges({ MyStack: result.diff })).toEqual([]);
      expect(result.allowed).toEqual([expect.objectContaining({ logicalId: 'Table', property: 'TableName' })]);
    });

    test('a replacement that is not caused by an allowed property stays destructive and is not reported', () => {
      const oldTable = { Type: 'AWS::DynamoDB::Table', Properties: { TableName: 'old', BillingMode: 'PROVISIONED' } };
      const diff = fullDiff(
        { Resources: { Table: oldTable } },
        { Resources: { Table: { ...oldTable, Properties: { TableName: 'new', BillingMode: 'PAY_PER_REQUEST' } } } },
      );

      const result = new ChangeAllowance(['AWS::DynamoDB::Table#BillingMode']).apply(diff, 'MyStack', {}, 'destructive');

      expect(result.diff.resources.get('Table').changeImpact).toEqual(ResourceImpact.WILL_REPLACE);
      expect(result.allowed).toEqual([]);
    });

    test('allowed property changes are reset in the new template, so they are left out of security changes', () => {
      const role = (actions: string[]) => ({
        Type: 'AWS::IAM::Role',
        Properties: {
          AssumeRolePolicyDocument: policy(['sts:AssumeRole']),
          Policies: [{ PolicyName: 'Inline', PolicyDocument: policy(actions) }],
        },
      });
      const diff = fullDiff({ Resources: { Role: role(['s3:GetObject']) } }, { Resources: { Role: role(['s3:*']) } });
      expect(diff.permissionsBroadened).toBe(true);

      const result = new ChangeAllowance(['AWS::IAM::Role#Policies']).apply(diff, 'MyStack', {}, 'broadening');

      expect(result.diff.permissionsAnyChanges).toBe(false);
      expect(result.allowed).toEqual([expect.objectContaining({ logicalId: 'Role', property: 'Policies' })]);
      expect(diff.permissionsBroadened).toBe(true);
    });

    test('keep Definition change when nested Result.DependsOn changes alongside allowed Comment', () => {
      const workflow = (comment: string, dependsOn: string[]) => ({
        Type: 'AWS::StepFunctions::StateMachine',
        Properties: {
          RoleArn: 'arn:aws:iam::123456789012:role/WorkflowRole',
          Definition: {
            StartAt: 'Emit',
            States: {
              Emit: { Type: 'Pass', Comment: comment, Result: { DependsOn: dependsOn }, End: true },
            },
          },
        },
      });
      const commentRule = 'AWS::StepFunctions::StateMachine#Definition.States.Emit.Comment';
      const bothChanged = fullDiff(
        { Resources: { Workflow: workflow('v1', ['Build', 'Test']) } },
        { Resources: { Workflow: workflow('v2', ['Test', 'Build']) } },
      );

      const blocked = new ChangeAllowance([commentRule]).apply(bothChanged, 'MyStack', {}, 'any-change');
      expect(blocked.diff.resources.get('Workflow').propertyUpdates).toHaveProperty('Definition');
      expect(blocked.allowed).toEqual([]);

      const bothAllowed = new ChangeAllowance([
        commentRule,
        'AWS::StepFunctions::StateMachine#Definition.States.Emit.Result.DependsOn',
      ]).apply(bothChanged, 'MyStack', {}, 'any-change');
      expect(bothAllowed.diff.isEmpty).toBe(true);
      expect(bothAllowed.allowed).toEqual([expect.objectContaining({ logicalId: 'Workflow', property: 'Definition' })]);

      const commentOnly = fullDiff(
        { Resources: { Workflow: workflow('v1', ['Build', 'Test']) } },
        { Resources: { Workflow: workflow('v2', ['Build', 'Test']) } },
      );
      const allowed = new ChangeAllowance([commentRule]).apply(commentOnly, 'MyStack', {}, 'any-change');
      expect(allowed.diff.isEmpty).toBe(true);
      expect(allowed.allowed).toEqual([expect.objectContaining({ logicalId: 'Workflow', property: 'Definition', rule: commentRule })]);
    });
  });

  describe('reporting', () => {
    test('destructive: only changes that would have been destructive', () => {
      const diff = fullDiff(
        { Resources: { Replaced: { Type: 'AWS::S3::Bucket', Properties: { BucketName: 'a' } }, Updated: { Type: 'AWS::SQS::Queue', Properties: { DelaySeconds: 1 } } } },
        { Resources: { Replaced: { Type: 'AWS::S3::Bucket', Properties: { BucketName: 'b' } }, Updated: { Type: 'AWS::SQS::Queue', Properties: { DelaySeconds: 2 } } } },
      );

      const result = new ChangeAllowance(['AWS::S3::Bucket', 'AWS::SQS::Queue']).apply(diff, 'MyStack', {}, 'destructive');

      expect(result.diff.isEmpty).toBe(true);
      expect(result.allowed.map(c => c.logicalId)).toEqual(['Replaced']);
    });

    test('broadening: not a property change that leaves the security changes as they are', () => {
      const role = (description: string, service: string) => ({
        Type: 'AWS::IAM::Role',
        Properties: {
          Description: description,
          AssumeRolePolicyDocument: { Version: '2012-10-17', Statement: [{ Effect: 'Allow', Action: 'sts:AssumeRole', Principal: { Service: service } }] },
        },
      });
      const diff = fullDiff(
        { Resources: { Role: role('old', 'lambda.amazonaws.com') } },
        { Resources: { Role: role('new', 'ec2.amazonaws.com') } },
      );
      expect(diff.permissionsBroadened).toBe(true);

      const result = new ChangeAllowance(['AWS::IAM::Role#Description']).apply(diff, 'MyStack', {}, 'broadening');

      expect(result.diff.permissionsBroadened).toBe(true);
      expect(result.allowed).toEqual([]);
    });

    test('broadening: only changes with security changes', () => {
      const diff = fullDiff(
        { Resources: { Policy: { Type: 'AWS::IAM::Policy', Properties: { PolicyName: 'p', Roles: ['MyRole'], PolicyDocument: policy(['s3:GetObject']) } } } },
        {
          Resources: {
            Policy: { Type: 'AWS::IAM::Policy', Properties: { PolicyName: 'p', Roles: ['MyRole'], PolicyDocument: policy(['s3:*']) } },
            Topic: { Type: 'AWS::SNS::Topic' },
          },
        },
      );

      expect(diff.permissionsBroadened).toBe(true);

      const result = new ChangeAllowance(['AWS::IAM::Policy', 'AWS::SNS::Topic']).apply(diff, 'MyStack', {}, 'broadening');

      expect(result.diff.permissionsAnyChanges).toBe(false);
      expect(result.allowed.map(c => c.logicalId)).toEqual(['Policy']);
    });
  });

  test('unmatchedRules lists the rules that select no resource of the recorded templates', () => {
    const allowance = new ChangeAllowance(['AWS::SNS::Topic', 'MyStack/MyApi/**', 'MyApi/**', 'AWS::SQS::Queue#DelaySeconds']);
    allowance.recordResources([
      { Resources: { Topic: { Type: 'AWS::SNS::Topic' } } },
      { Resources: { Deployment: { Type: 'AWS::ApiGateway::Deployment', Metadata: path('MyStack/MyApi/Deployment/Resource') } } },
    ], {});

    expect(allowance.unmatchedRules).toEqual(['MyApi/**', 'AWS::SQS::Queue#DelaySeconds']);
  });
});

describe('formatAllowedChange', () => {
  test('shows the change as a selector', () => {
    expect(formatAllowedChange({
      stackName: 'MyStack',
      logicalId: 'Fn',
      resourceType: 'AWS::Lambda::Function',
      constructPath: '/MyStack/MyFunction/Resource',
      property: 'Code',
      rule: 'AWS::Lambda::Function#Code',
    })).toEqual("MyStack/MyFunction#Code (allowed by 'AWS::Lambda::Function#Code')");
  });

  test('falls back to the stack, type and logical ID without a construct path', () => {
    expect(formatAllowedChange({ stackName: 'MyStack', logicalId: 'Topic', resourceType: 'AWS::SNS::Topic', rule: 'AWS::SNS::Topic' }))
      .toEqual("MyStack: AWS::SNS::Topic Topic (allowed by 'AWS::SNS::Topic')");
  });
});

describe('DiffFormatter with allowChange', () => {
  const role = (actions: string[]) => ({
    Type: 'AWS::IAM::Role',
    Properties: {
      AssumeRolePolicyDocument: policy(['sts:AssumeRole']),
      Policies: [{ PolicyName: 'Inline', PolicyDocument: policy(actions) }],
    },
    Metadata: path('MyStack/MyRole/Resource'),
  });
  const oldTemplate = {
    Resources: {
      Role: role(['s3:GetObject']),
      Bucket: { Type: 'AWS::S3::Bucket', Properties: { BucketName: 'old' }, Metadata: path('MyStack/MyBucket/Resource') },
    },
  };
  const newTemplate = {
    Resources: {
      Role: role(['s3:*']),
      Bucket: { Type: 'AWS::S3::Bucket', Properties: { BucketName: 'new' }, Metadata: path('MyStack/MyBucket/Resource') },
    },
  };
  const formatter = (allowChange?: string[]) => new DiffFormatter({
    templateInfo: {
      oldTemplate,
      newTemplate: { template: newTemplate, templateFile: 'template.json', stackName: 'MyStack', findMetadataByType: () => [] } as any,
    },
    allowChange: allowChange && new ChangeAllowance(allowChange),
  });

  test('without allowed changes, the checks see all changes', () => {
    const f = formatter();
    expect(f.formatStackDiff()).toEqual(expect.objectContaining({ numStacksWithChanges: 1, numStacksWithCheckedChanges: 1 }));
    expect(f.formatSecurityDiff().permissionChangeType).toEqual(PermissionChangeType.BROADENING);
    expect(findDestructiveChanges(f.diffsForCheck('destructive'))).toHaveLength(1);
    expect(f.allowedChanges('any-change')).toEqual([]);
  });

  test('allowed changes are shown in the diff, but left out of the checks', () => {
    const f = formatter(['MyStack/MyRole', 'MyStack/MyBucket']);

    const stackDiff = f.formatStackDiff();
    expect(stackDiff).toEqual(expect.objectContaining({ numStacksWithChanges: 1, numStacksWithCheckedChanges: 0 }));
    expect(stackDiff.formattedDiff).toContain('MyBucket');

    const securityDiff = f.formatSecurityDiff();
    expect(securityDiff).toEqual(expect.objectContaining({
      permissionChangeType: PermissionChangeType.BROADENING,
      numStacksWithChanges: 1,
      checkedPermissionChangeType: PermissionChangeType.NONE,
    }));
    expect(securityDiff.formattedDiff).toContain('s3:*');

    expect(findDestructiveChanges(f.diffsForCheck('destructive'))).toEqual([]);

    expect(f.allowedChanges('any-change').map(c => c.logicalId)).toEqual(['Role', 'Bucket']);
    expect(f.allowedChanges('broadening').map(c => c.logicalId)).toEqual(['Role']);
    expect(f.allowedChanges('destructive').map(c => c.logicalId)).toEqual(['Bucket']);
  });

  test('the security diff leaves out the changes allowed for the broadening check', () => {
    expect(formatter(['broadening=MyStack/MyRole']).formatSecurityDiff().checkedPermissionChangeType).toEqual(PermissionChangeType.NONE);
    expect(formatter(['any-change=MyStack/MyRole']).formatSecurityDiff().checkedPermissionChangeType).toEqual(PermissionChangeType.BROADENING);
  });

  test('allowed changes are only reported once, however often the diff is formatted', () => {
    const f = formatter(['MyStack/MyBucket']);
    f.formatStackDiff();
    f.formatStackDiff();
    f.diffsForCheck('destructive');
    f.diffsForCheck('destructive');

    expect(f.allowedChanges('any-change')).toHaveLength(1);
    expect(f.allowedChanges('destructive')).toHaveLength(1);
  });

  test('records the resources of the stack for unmatchedRules', () => {
    const allowance = new ChangeAllowance(['MyStack/MyBucket', 'MyStack/Missing']);
    new DiffFormatter({
      templateInfo: {
        oldTemplate,
        newTemplate: { template: newTemplate, templateFile: 'template.json', stackName: 'MyStack', findMetadataByType: () => [] } as any,
      },
      allowChange: allowance,
    }).formatStackDiff();

    expect(allowance.unmatchedRules).toEqual(['MyStack/Missing']);
  });
});

describe('property rules with a change set', () => {
  // The template diff does not show a change that comes from a parameter under a property that also changes in
  // the template, so the change set paths are checked too
  const changeSet = (logicalId: string, ...paths: string[]) => ({
    Changes: [{
      Type: 'Resource',
      ResourceChange: {
        Action: 'Modify',
        LogicalResourceId: logicalId,
        Details: paths.map(p => ({ Target: { Attribute: 'Properties', Name: p.split('/')[2], Path: p } })),
      },
    }],
  }) as any;

  test('any-change: a change from a parameter next to an allowed property is not allowed', () => {
    const fn = (s3Key: string) => ({ Type: 'AWS::Lambda::Function', Properties: { Code: { S3Bucket: { Ref: 'Bucket' }, S3Key: s3Key } } });
    const diff = fullDiff({ Resources: { Fn: fn('old.zip') } }, { Resources: { Fn: fn('new.zip') } });
    const allowance = new ChangeAllowance(['AWS::Lambda::Function#Code.S3Key']);

    expect(allowance.apply(diff, 'S', {}, 'any-change', changeSet('Fn', '/Properties/Code/S3Key')).diff.isEmpty).toBe(true);
    expect(allowance.apply(diff, 'S', {}, 'any-change', changeSet('Fn', '/Properties/Code/S3Key', '/Properties/Code/S3Bucket')).diff.isEmpty).toBe(false);
  });

  test('destructive: a replacement from a parameter next to an allowed property stays destructive', () => {
    const table = (keyType: string) => ({
      Type: 'AWS::DynamoDB::Table',
      Properties: { KeySchema: [{ AttributeName: { Ref: 'Key' }, KeyType: keyType }] },
    });
    const diff = fullDiff({ Resources: { T: table('HASH') } }, { Resources: { T: table('RANGE') } });
    const allowance = new ChangeAllowance(['AWS::DynamoDB::Table#KeySchema.*.KeyType']);

    expect(findDestructiveChanges({ S: allowance.apply(diff, 'S', {}, 'destructive', changeSet('T', '/Properties/KeySchema/0/KeyType')).diff }))
      .toEqual([]);
    expect(findDestructiveChanges({
      S: allowance.apply(diff, 'S', {}, 'destructive', changeSet('T', '/Properties/KeySchema/0/KeyType', '/Properties/KeySchema/0/AttributeName')).diff,
    })).toHaveLength(1);
  });

  test('broadening: a change from a parameter next to an allowed property keeps the security changes', () => {
    const role = (actions: string[]) => ({
      Type: 'AWS::IAM::Role',
      Properties: {
        AssumeRolePolicyDocument: policy(['sts:AssumeRole']),
        Policies: [{ PolicyName: 'Inline', PolicyDocument: { Version: '2012-10-17', Statement: [{ Effect: 'Allow', Action: actions, Resource: { Ref: 'Resource' } }] } }],
      },
    });
    const diff = fullDiff({ Resources: { Role: role(['s3:GetObject']) } }, { Resources: { Role: role(['s3:*']) } });
    const allowance = new ChangeAllowance(['AWS::IAM::Role#Policies.*.PolicyDocument.Statement.*.Action']);
    const actionPath = '/Properties/Policies/0/PolicyDocument/Statement/0/Action';
    const resourcePath = '/Properties/Policies/0/PolicyDocument/Statement/0/Resource';

    expect(allowance.apply(diff, 'S', {}, 'broadening', changeSet('Role', actionPath)).diff.permissionsAnyChanges).toBe(false);
    const result = allowance.apply(diff, 'S', {}, 'broadening', changeSet('Role', actionPath, resourcePath));
    expect(result.diff.permissionsBroadened).toBe(true);
    expect(result.allowed).toEqual([]);
  });

  test('a change set change to a property that the diff does not have keeps the whole resource', () => {
    const fn = (codeUri: string) => ({ Type: 'AWS::Serverless::Function', Properties: { CodeUri: codeUri } });
    const diff = fullDiff({ Resources: { Fn: fn('old') } }, { Resources: { Fn: fn('new') } });
    const allowance = new ChangeAllowance(['AWS::Serverless::Function#CodeUri']);

    expect(allowance.apply(diff, 'S', {}, 'any-change', changeSet('Fn', '/Properties/CodeUri')).diff.isEmpty).toBe(true);
    expect(allowance.apply(diff, 'S', {}, 'any-change', changeSet('Fn', '/Properties/CodeUri', '/Properties/Environment/Variables/A')).diff.isEmpty)
      .toBe(false);
  });

  test('a change set change to a property that the diff does not have can be allowed too', () => {
    const queue = (name: string) => ({ Type: 'AWS::SQS::Queue', Properties: { QueueName: name }, Metadata: path('S/Queue/Resource') });
    // Tags that the stack propagates to its resources are only in the change set, as a `Tags` attribute
    const withTags = {
      Changes: [{
        Type: 'Resource',
        ResourceChange: {
          Action: 'Modify',
          LogicalResourceId: 'Q',
          ResourceType: 'AWS::SQS::Queue',
          Replacement: 'True',
          Details: [
            { Target: { Attribute: 'Properties', Name: 'QueueName', RequiresRecreation: 'Always', Path: '/Properties/QueueName' } },
            { Target: { Attribute: 'Tags', RequiresRecreation: 'Never' } },
          ],
        },
      }],
    } as any;
    const diff = fullDiff({ Resources: { Q: queue('a') } }, { Resources: { Q: queue('b') } }, withTags);

    expect(new ChangeAllowance(['AWS::SQS::Queue#QueueName']).apply(diff, 'S', {}, 'destructive', withTags).allowed).toEqual([]);
    expect(new ChangeAllowance(['AWS::SQS::Queue#QueueName', '**#Tags']).apply(diff, 'S', {}, 'destructive', withTags).allowed)
      .toEqual([expect.objectContaining({ logicalId: 'Q', property: 'QueueName' })]);
  });

  test('change set paths are JSON pointers', () => {
    const method = (template: string) => ({ Type: 'AWS::ApiGateway::Method', Properties: { RequestTemplates: { 'application/json': template } } });
    const diff = fullDiff({ Resources: { M: method('a') } }, { Resources: { M: method('b') } });
    const allowance = new ChangeAllowance(['AWS::ApiGateway::Method#RequestTemplates.application/json']);

    expect(allowance.apply(diff, 'S', {}, 'any-change', changeSet('M', '/Properties/RequestTemplates/application~1json')).diff.isEmpty).toBe(true);
  });

  test('a change set detail without a path needs a rule for the whole property', () => {
    const fn = (s3Key: string) => ({ Type: 'AWS::Lambda::Function', Properties: { Code: { S3Bucket: 'b', S3Key: s3Key } } });
    const diff = fullDiff({ Resources: { Fn: fn('old.zip') } }, { Resources: { Fn: fn('new.zip') } });
    const withoutPath = { Changes: [{ Type: 'Resource', ResourceChange: { Action: 'Modify', LogicalResourceId: 'Fn', Details: [{ Target: { Attribute: 'Properties', Name: 'Code' } }] } }] } as any;

    expect(new ChangeAllowance(['AWS::Lambda::Function#Code.S3Key']).apply(diff, 'S', {}, 'any-change', withoutPath).diff.isEmpty).toBe(false);
    expect(new ChangeAllowance(['AWS::Lambda::Function#Code']).apply(diff, 'S', {}, 'any-change', withoutPath).diff.isEmpty).toBe(true);
  });

  test('the security diff shows the path of a removed resource', () => {
    const policy2 = {
      Type: 'AWS::IAM::Policy',
      Properties: { PolicyName: 'p', Roles: ['r'], PolicyDocument: { Version: '2012-10-17', Statement: [{ Effect: 'Deny', Action: 's3:*', Resource: '*' }] } },
      Metadata: path('S/MyPolicy/Resource'),
    };
    const f = new DiffFormatter({
      templateInfo: {
        oldTemplate: { Resources: { P: policy2 } },
        newTemplate: { template: { Resources: {} }, templateFile: 't.json', stackName: 'S', findMetadataByType: () => [] } as any,
      },
    });

    expect(f.formatSecurityDiff().formattedDiff).toContain('S/MyPolicy');
  });

  test('DiffFormatter passes the change set of a nested stack', () => {
    const fn = (s3Key: string) => ({ Type: 'AWS::Lambda::Function', Properties: { Code: { S3Bucket: { Ref: 'Bucket' }, S3Key: s3Key } } });
    const f = new DiffFormatter({
      templateInfo: {
        oldTemplate: { Resources: {} },
        newTemplate: { template: { Resources: {} }, templateFile: 't.json', stackName: 'S', findMetadataByType: () => [] } as any,
        nestedStacks: {
          Nested: {
            physicalName: 'Nested',
            deployedTemplate: { Resources: { Fn: fn('old.zip') } },
            generatedTemplate: { Resources: { Fn: fn('new.zip') } },
            nestedStackTemplates: {},
            changeSet: changeSet('Fn', '/Properties/Code/S3Key', '/Properties/Code/S3Bucket'),
          },
        },
      },
      allowChange: new ChangeAllowance(['AWS::Lambda::Function#Code.S3Key']),
    });

    expect(f.formatStackDiff().numStacksWithCheckedChanges).toBe(1);
  });

  test('DiffFormatter passes the change set of the stack', () => {
    const fn = (s3Key: string) => ({ Type: 'AWS::Lambda::Function', Properties: { Code: { S3Bucket: { Ref: 'Bucket' }, S3Key: s3Key } } });
    const f = new DiffFormatter({
      templateInfo: {
        oldTemplate: { Resources: { Fn: fn('old.zip') } },
        newTemplate: { template: { Resources: { Fn: fn('new.zip') } }, templateFile: 't.json', stackName: 'S', findMetadataByType: () => [] } as any,
        changeSet: changeSet('Fn', '/Properties/Code/S3Key', '/Properties/Code/S3Bucket'),
      },
      allowChange: new ChangeAllowance(['AWS::Lambda::Function#Code.S3Key']),
    });

    expect(f.formatStackDiff().numStacksWithCheckedChanges).toBe(1);
  });
});

describe('assets', () => {
  // CDK records where the asset of a resource comes from in `aws:asset:*` metadata, which changes with the asset
  const fn = (key: string, metadata: Record<string, string> = {}) => ({
    Type: 'AWS::Lambda::Function',
    Properties: { Code: { S3Bucket: 'bucket', S3Key: `${key}.zip` }, Timeout: 3 },
    Metadata: { 'aws:cdk:path': 'MyStack/MyFunction/Resource', 'aws:asset:path': `asset.${key}`, 'aws:asset:property': 'Code', ...metadata },
  });
  const remaining = (allowChange: string[], newMetadata: Record<string, string> = {}) =>
    new ChangeAllowance(allowChange).apply(fullDiff({ Resources: { Fn: fn('old') } }, { Resources: { Fn: fn('new', newMetadata) } }), 'MyStack', {}, 'any-change')
      .diff.resources.logicalIds;

  test('the asset metadata change goes with the property that uses the asset', () => {
    expect(remaining(['AWS::Lambda::Function#Code'])).toEqual([]);
    expect(remaining(['MyStack/MyFunction#Code.S3Key'])).toEqual([]);
  });

  test('the asset metadata change is not allowed by a rule for another property', () => {
    expect(remaining(['AWS::Lambda::Function#Timeout'])).toEqual(['Fn']);
  });

  test('a rule for a property allows an asset of a property below it, as for a Docker image', () => {
    const image = (tag: string) => ({
      Type: 'AWS::Lambda::Function',
      Properties: { Code: { ImageUri: `repo:${tag}` } },
      Metadata: { 'aws:asset:path': `asset.${tag}`, 'aws:asset:property': 'Code.ImageUri' },
    });
    const diff = fullDiff({ Resources: { Fn: image('old') } }, { Resources: { Fn: image('new') } });

    for (const rule of ['AWS::Lambda::Function#Code', 'AWS::Lambda::Function#Code.ImageUri']) {
      expect(new ChangeAllowance([rule]).apply(diff, 'MyStack', {}, 'any-change').diff.resources.logicalIds).toEqual([]);
    }
    expect(new ChangeAllowance(['AWS::Lambda::Function#Code.Other']).apply(diff, 'MyStack', {}, 'any-change').diff.resources.logicalIds).toEqual(['Fn']);
  });

  test('other metadata changes are not allowed with the asset', () => {
    expect(remaining(['AWS::Lambda::Function#Code'], { other: 'value' })).toEqual(['Fn']);
  });

  const allowance = new ChangeAllowance(['AWS::Lambda::Function#Code']);
  const changeSet = (...targets: any[]) => ({
    Changes: [{
      Type: 'Resource',
      ResourceChange: { Action: 'Modify', LogicalResourceId: 'Fn', ResourceType: 'AWS::Lambda::Function', Details: targets.map(Target => ({ Target })) },
    }],
  } as any);
  const code = { Attribute: 'Properties', Name: 'Code', Path: '/Properties/Code/S3Key' };
  const assetPath = { Attribute: 'Metadata', Path: '/Metadata/aws:asset:path' };

  test.each([
    ['the asset metadata of the property that uses the asset', [code, assetPath], { Fn: 'Code' }, true],
    ['the asset metadata without knowing the property that uses the asset', [code, assetPath], {}, false],
    ['the asset metadata of another property', [code, assetPath], { Fn: 'Timeout' }, false],
    ['a metadata change without a path', [code, { Attribute: 'Metadata' }], { Fn: 'Code' }, false],
    ['other metadata', [code, { Attribute: 'Metadata', Path: '/Metadata/other' }], { Fn: 'Code' }, false],
  ])('change set: %s', (_: string, targets: any[], assetProperties: Record<string, string>, expected: boolean) => {
    expect(allowance.isChangeSetAllowed(changeSet(...targets), 'any-change', {}, assetProperties)).toBe(expected);
  });

  test('a deployment that only updates an allowed asset needs no approval for any-change', () => {
    const f = new DiffFormatter({
      templateInfo: {
        oldTemplate: { Resources: { Fn: fn('old') } },
        newTemplate: { template: { Resources: { Fn: fn('new') } }, templateFile: 'template.json', stackName: 'MyStack', findMetadataByType: () => [] } as any,
        changeSet: { Status: 'CREATE_COMPLETE', ...changeSet(code, assetPath) },
        nestedStacks: {},
      },
      allowChange: allowance,
    });

    expect(f.checkDeployResults(f.formatStackDiff())).toEqual(expect.objectContaining({ hasChanges: false, hasChangesReason: undefined }));
  });
});

test('a serverless application is never left out of the any-change check', () => {
  const app = (version: string) => ({ Type: 'AWS::Serverless::Application', Properties: { Location: { SemanticVersion: version } } });
  const diff = fullDiff({ Resources: { App: app('1.0.0') } }, { Resources: { App: app('2.0.0') } });

  expect(new ChangeAllowance(['AWS::Serverless::Application']).apply(diff, 'MyStack', {}, 'any-change').diff.resources.logicalIds).toEqual(['App']);
  expect(new ChangeAllowance(['AWS::Serverless::Application']).apply(diff, 'MyStack', {}, 'destructive').diff.resources.logicalIds).toEqual([]);
});

test('a nested stack resource is never left out of the any-change check, but can be for the others', () => {
  const nested = (url: string) => ({ Type: 'AWS::CloudFormation::Stack', Properties: { TemplateURL: url }, Metadata: path('MyStack/Shared/Resource') });
  const diff = fullDiff({ Resources: { Shared: nested('old') } }, { Resources: { Shared: nested('new') } });
  const allowance = new ChangeAllowance(['MyStack/Shared/**', 'AWS::CloudFormation::Stack']);

  expect(allowance.apply(diff, 'MyStack', {}, 'any-change').diff.resources.logicalIds).toEqual(['Shared']);
  expect(allowance.apply(diff, 'MyStack', {}, 'destructive').diff.resources.logicalIds).toEqual([]);
});

test('a deployment of a stack with nested stack resources needs approval for any-change, even without their templates', () => {
  const template = { Resources: { Shared: { Type: 'AWS::CloudFormation::Stack', Properties: { TemplateURL: 'url' } } } };
  const f = new DiffFormatter({
    templateInfo: {
      oldTemplate: template,
      newTemplate: { template, templateFile: 'template.json', stackName: 'MyStack', findMetadataByType: () => [] } as any,
      changeSet: { Status: 'CREATE_COMPLETE', Changes: [] } as any,
      nestedStacks: {},
    },
    allowChange: new ChangeAllowance(['**']),
  });

  expect(f.checkDeployResults(f.formatStackDiff())).toEqual(expect.objectContaining({
    hasChanges: true,
    hasChangesReason: AnyChangeApprovalReason.NESTED_STACKS,
  }));
});

describe('ChangeAllowance.isChangeSetAllowed', () => {
  const allowance = new ChangeAllowance([
    'AWS::ApiGateway::Deployment',
    'MyStack/MyFunction#Code',
    'MyStack/MyFunction#Environment.Variables.B',
    '**#Tags',
    'AWS::CloudFormation::Stack#Parameters',
    'destructive=AWS::SNS::Topic',
    'MyStack/Shared/**',
  ]);
  const paths = { Fn: '/MyStack/MyFunction/Resource', Shared: '/MyStack/Shared/Resource' };
  type Target = { Attribute: any; Name?: string; Path?: string };
  const change = (logicalId: string, resourceType: string, targets?: Target[], action = 'Modify') => ({
    Type: 'Resource',
    ResourceChange: {
      Action: action,
      LogicalResourceId: logicalId,
      ResourceType: resourceType,
      Details: targets?.map(target => ({ Target: target })),
    },
  });
  const fnChange = (...targets: Target[]) => change('Fn', 'AWS::Lambda::Function', targets);

  const cases: Array<[string, unknown[], boolean]> = [
    ['a resource allowed as a whole, whatever changed', [change('Deployment', 'AWS::ApiGateway::Deployment', [], 'Remove')], true],
    ['an allowed top-level property', [fnChange({ Attribute: 'Properties', Name: 'Code', Path: '/Properties/Code/S3Key' })], true],
    ['an allowed top-level property without a path', [fnChange({ Attribute: 'Properties', Name: 'Code' })], true],
    ['an allowed nested property', [fnChange({ Attribute: 'Properties', Name: 'Environment', Path: '/Properties/Environment/Variables/B' })], true],
    ['tags allowed on any resource', [fnChange({ Attribute: 'Tags' })], true],
    ['the CDK metadata resource', [change('Deployment', 'AWS::ApiGateway::Deployment'), change('CDKMetadata', 'AWS::CDK::Metadata')], true],
    // A nested rule does not allow other changes under the same top-level property, such as one from a parameter
    ['another nested property', [fnChange(
      { Attribute: 'Properties', Name: 'Environment', Path: '/Properties/Environment/Variables/B' },
      { Attribute: 'Properties', Name: 'Environment', Path: '/Properties/Environment/Variables/A' },
    )], false],
    ['a nested rule without a path to compare', [fnChange({ Attribute: 'Properties', Name: 'Environment' })], false],
    ['another property', [fnChange({ Attribute: 'Properties', Name: 'Timeout', Path: '/Properties/Timeout' })], false],
    ...['Metadata', 'CreationPolicy', 'UpdatePolicy', 'DeletionPolicy', 'UpdateReplacePolicy', 'Condition'].map(attribute =>
      [`a change to ${attribute}`, [fnChange({ Attribute: attribute })], false] as [string, unknown[], boolean]),
    ['a resource change without details', [fnChange()], false],
    ['adding a resource that is only allowed by property', [change('Fn', 'AWS::Lambda::Function', [], 'Add')], false],
    // The contents of a nested stack are in its own change set
    ['a nested stack only allowed by property', [change('Nested', 'AWS::CloudFormation::Stack', [{ Attribute: 'Properties', Name: 'Parameters' }])], false],
    ['a nested stack allowed as a whole', [change('Shared', 'AWS::CloudFormation::Stack', [{ Attribute: 'Properties', Name: 'TemplateURL' }])], false],
    ['a resource only allowed for another check', [change('Topic', 'AWS::SNS::Topic', [], 'Remove')], false],
    ['a change that was not allowed', [change('Deployment', 'AWS::ApiGateway::Deployment'), change('Other', 'AWS::SQS::Queue')], false],
    ['no changes', [], false],
  ];
  test.each(cases)('%s', (_, changes, expected) => {
    expect(allowance.isChangeSetAllowed({ Changes: changes } as any, 'any-change', paths)).toBe(expected);
  });

  test('a change that is not a resource change', () => {
    expect(allowance.isChangeSetAllowed({ Changes: [{ Type: 'Other' }] } as any, 'any-change', paths)).toBe(false);
  });
});

test('DiffFormatter checks each diff of a stack separately, but reports its allowed changes once', () => {
  const metadata = (v: string) => ({ Type: 'AWS::CDK::Metadata', Properties: { Analytics: v } });
  const f = new DiffFormatter({
    templateInfo: {
      oldTemplate: { Resources: { CDKMetadata: metadata('a'), Bucket: { Type: 'AWS::S3::Bucket', Metadata: path('MyStack/MyBucket/Resource') } } },
      newTemplate: {
        template: { Resources: { CDKMetadata: metadata('b'), Bucket: { Type: 'AWS::S3::Bucket', Properties: { BucketName: 'x' }, Metadata: path('MyStack/MyBucket/Resource') } } },
        templateFile: 'template.json',
        stackName: 'MyStack',
        findMetadataByType: () => [],
      } as any,
    },
    allowChange: new ChangeAllowance(['MyStack/MyBucket']),
  });

  // The security diff checks the diff before the CDK metadata is left out, the stack diff after
  f.formatSecurityDiff();
  expect(f.formatStackDiff().numStacksWithCheckedChanges).toBe(0);
  expect(f.allowedChanges('any-change')).toHaveLength(1);
});
