// A generated app of `stacks` stacks of L2 constructs of mixed services. Each `default` stack synthesizes to
// 25 resources and 193 constructs (aws-cdk-lib 2.278.0; the cli-bench README has the other patterns).
// Context: `stacks` (count), `pattern` (default | regions | cfn-include | aspects).
const path = require('path');
const cdk = require('aws-cdk-lib');
const cloudwatch = require('aws-cdk-lib/aws-cloudwatch');
const dynamodb = require('aws-cdk-lib/aws-dynamodb');
const iam = require('aws-cdk-lib/aws-iam');
const lambda = require('aws-cdk-lib/aws-lambda');
const sources = require('aws-cdk-lib/aws-lambda-event-sources');
const sns = require('aws-cdk-lib/aws-sns');
const subs = require('aws-cdk-lib/aws-sns-subscriptions');
const sqs = require('aws-cdk-lib/aws-sqs');
const sfn = require('aws-cdk-lib/aws-stepfunctions');
const tasks = require('aws-cdk-lib/aws-stepfunctions-tasks');
const cfninc = require('aws-cdk-lib/cloudformation-include');
const { Construct } = require('constructs');

// Workflow steps per service: 21 x 2 services x 3 states + 3 = 129 states per stack
const STEPS = 21;
const REGIONS = ['us-east-1', 'us-east-2', 'us-west-2', 'eu-west-1', 'eu-central-1', 'ap-northeast-1', 'ap-southeast-2', 'sa-east-1', 'ca-central-1', 'ap-south-1'];

/** 10 resources */
class Service extends Construct {
  constructor(scope, id) {
    super(scope, id);
    const queue = new sqs.Queue(this, 'Queue', { visibilityTimeout: cdk.Duration.seconds(60) });
    this.topic = new sns.Topic(this, 'Topic', { displayName: id });
    this.topic.addSubscription(new subs.SqsSubscription(queue));

    const table = new dynamodb.Table(this, 'Table', {
      partitionKey: { name: 'pk', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'sk', type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
    });

    this.handler = new lambda.Function(this, 'Handler', {
      runtime: lambda.Runtime.NODEJS_22_X,
      handler: 'index.handler',
      code: lambda.Code.fromInline('exports.handler = async () => ({ ok: true });'),
      environment: { TABLE: table.tableName, TOPIC: this.topic.topicArn },
    });
    this.handler.addEventSource(new sources.SqsEventSource(queue, { batchSize: 10 }));
    table.grantReadWriteData(this.handler);
    this.topic.grantPublish(this.handler);

    new cloudwatch.Alarm(this, 'Errors', { metric: this.handler.metricErrors(), threshold: 1, evaluationPeriods: 1 });

    new cdk.CfnOutput(this, 'QueueUrl', { value: queue.queueUrl });
    new cdk.CfnOutput(this, 'TableName', { value: table.tableName });
  }
}

class ServiceStack extends cdk.Stack {
  constructor(scope, id, props) {
    super(scope, id, props);
    this.services = ['Orders', 'Payments'].map(name => new Service(this, name));
    new iam.Role(this, 'OpsRole', {
      assumedBy: new iam.AccountRootPrincipal(),
      managedPolicies: [iam.ManagedPolicy.fromAwsManagedPolicyName('ReadOnlyAccess')],
    });

    new sfn.StateMachine(this, 'Workflow', {
      definitionBody: sfn.DefinitionBody.fromChainable(this.workflow()),
      timeout: cdk.Duration.minutes(5),
    });

    if (props.include) {
      new cfninc.CfnInclude(this, 'Included', { templateFile: path.join(__dirname, 'included.template.json') });
    }
  }

  /** Every service's handler, several times: the states are constructs without resources */
  workflow() {
    const failed = new sfn.Fail(this, 'Failed');
    const start = new sfn.Pass(this, 'Start');
    let last = start;
    for (let step = 0; step < STEPS; step++) {
      for (const [i, service] of this.services.entries()) {
        const invoke = new tasks.LambdaInvoke(this, `Invoke${i}-${step}`, { lambdaFunction: service.handler, payloadResponseOnly: true });
        const done = new sfn.Pass(this, `Done${i}-${step}`);
        last.next(invoke);
        invoke.next(new sfn.Choice(this, `Ok${i}-${step}`).when(sfn.Condition.booleanEquals('$.ok', true), done).otherwise(failed));
        last = done;
      }
    }
    last.next(new sfn.Succeed(this, 'Succeeded'));
    return start;
  }
}

/** Visits every construct, like a policy check */
class CheckEverything {
  visit(node) {
    if (cdk.CfnResource.isCfnResource(node) && node.cfnResourceType === '') {
      throw new Error(`${node.node.path} has no type`);
    }
  }
}

class RetainEverything {
  visit(node) {
    if (cdk.CfnResource.isCfnResource(node)) {
      node.applyRemovalPolicy(cdk.RemovalPolicy.RETAIN);
    }
  }
}

const app = new cdk.App();
const stacksContext = app.node.tryGetContext('stacks') ?? 1;
const count = Number(stacksContext);
if (!Number.isInteger(count) || count < 1) {
  throw new Error(`stacks must be a positive integer, got '${stacksContext}'`);
}
const pattern = app.node.tryGetContext('pattern') ?? 'default';

const stacks = [];
for (let i = 0; i < count; i++) {
  switch (pattern) {
    case 'default':
    case 'aspects':
    case 'cfn-include':
      stacks.push(new ServiceStack(app, `Service${i}`, { include: pattern === 'cfn-include' }));
      break;
    case 'regions':
      stacks.push(new ServiceStack(app, `Service${i}`, {
        env: { account: process.env.CDK_DEFAULT_ACCOUNT, region: REGIONS[i % REGIONS.length] },
      }));
      break;
    default:
      throw new Error(`unknown pattern: ${pattern}`);
  }

  // A cross-stack reference, and so a stack dependency, on the previous stack in the same region
  const previous = stacks[i - (pattern === 'regions' ? REGIONS.length : 1)];
  if (previous) {
    previous.services[0].topic.grantPublish(stacks[i].services[0].handler);
  }
}

if (pattern === 'aspects') {
  cdk.Aspects.of(app).add(new CheckEverything());
  cdk.Tags.of(app).add('team', 'bench');
  cdk.Aspects.of(app).add(new RetainEverything());
}

app.synth();
