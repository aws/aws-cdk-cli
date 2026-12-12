const fs = require('fs');
const os = require('os');
const path = require('path');
const cdk = require('aws-cdk-lib/core');
const lambda = require('aws-cdk-lib/aws-lambda');

const stackPrefix = process.env.STACK_NAME_PREFIX;
if (!stackPrefix) {
  throw new Error(`the STACK_NAME_PREFIX environment variable is required`);
}

/**
 * Used to test `--allow-change` for a Lambda function whose code is an asset.
 *
 * The ALLOW_CHANGE_CODE_VERSION environment variable changes the code, which changes the asset: the `Code`
 * property and the `aws:asset:*` metadata of the function.
 */
class AllowChangeAssetStack extends cdk.Stack {
  constructor(scope, id, props) {
    super(scope, id, props);
    const version = process.env.ALLOW_CHANGE_CODE_VERSION ?? '1';
    const codeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'allow-change-asset-'));
    fs.writeFileSync(path.join(codeDir, 'index.js'), `exports.handler = async () => ${JSON.stringify(version)};\n`);
    new lambda.Function(this, 'Handler', {
      runtime: lambda.Runtime.NODEJS_LATEST,
      handler: 'index.handler',
      code: lambda.Code.fromAsset(codeDir),
    });
  }
}

const app = new cdk.App();
new AllowChangeAssetStack(app, `${stackPrefix}-allow-change-asset`);

app.synth();
