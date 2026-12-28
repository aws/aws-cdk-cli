import * as fs from 'fs-extra';
// eslint-disable-next-line import/no-extraneous-dependencies
import { renderYargs, renderUserInputType, renderUserInputFuncs, renderJsonSchema } from '@aws-cdk/user-input-gen';
import { CDK_JSON_SETTINGS } from '../lib/cli/cdk-json-settings';
import { makeConfig, YARGS_HELPERS } from '../lib/cli/cli-config';

async function main() {
  const config = await makeConfig();
  fs.writeJSONSync('./lib/cli/cli-type-registry.json', config, { spaces: 2 });
  fs.writeFileSync('./lib/cli/parse-command-line-arguments.ts', await renderYargs(config, YARGS_HELPERS));
  fs.writeFileSync('./lib/cli/user-input.ts', await renderUserInputType(config));
  fs.writeFileSync('./lib/cli/convert-to-user-input.ts', await renderUserInputFuncs(config));
  fs.mkdirpSync('./schema');
  fs.writeFileSync('./schema/cdk-config.schema.json', renderJsonSchema(config, CDK_JSON_SETTINGS));
}

main().then(() => {
}).catch((e) => {
  throw e;
});
