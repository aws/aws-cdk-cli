import type { CdkJsonSettings } from '../lib/json-schema-gen';
import { renderJsonSchema } from '../lib/json-schema-gen';
import type { CliConfig } from '../lib/yargs-types';

const config: CliConfig = {
  globalOptions: {
    app: { type: 'string', desc: 'Command-line for executing your app' },
    debug: { type: 'boolean', desc: 'Debug mode', default: false },
    verbose: { type: 'boolean', desc: 'Verbose output', count: true },
    plugin: { type: 'array', desc: 'Plugins to load' },
    notices: { type: 'boolean', desc: 'Show relevant notices' },
  },
  commands: {
    deploy: {
      description: 'Deploy stacks',
      options: {
        'require-approval': { type: 'string', choices: ['never', 'any-change', 'broadening'], desc: 'Approval level' },
        'rollback': { type: 'boolean', desc: 'Rollback on failure' },
        'concurrency': { type: 'number', desc: 'Parallel deploys', default: 1 },
        'parameters': { type: 'array', desc: 'Parameters', default: {} },
        'only': { type: 'array', desc: 'Things to deploy', choices: ['stacks', 'assets'], default: ['stacks'] },
        'execute': { type: 'boolean', desc: 'Execute change set', deprecated: true },
        'old-name': { type: 'string', desc: 'Old name', deprecated: 'use --new-name' },
        'undocumented': { type: 'string', deprecated: true },
        'undescribed': { type: 'string' },
        'hotswap-ecs-minimum-healthy-percent': { type: 'number', desc: 'Lower limit of running tasks' },
      },
    },
    // Share their name with a setting. Settings win, commands never become keys.
    notices: {
      description: 'Returns a list of relevant notices',
      options: { unacknowledged: { type: 'boolean', desc: 'Only unacknowledged notices' } },
    },
    rollback: {
      description: 'Rolls back stacks',
      options: { force: { type: 'boolean', desc: 'Force the rollback' } },
    },
  },
};

function render(settings: CdkJsonSettings) {
  return JSON.parse(renderJsonSchema(config, settings));
}

test('the schema is a draft-07 object schema that allows custom keys', () => {
  const schema = render({});

  expect(schema.$schema).toEqual('http://json-schema.org/draft-07/schema#');
  expect(schema.type).toEqual('object');
  expect(schema.additionalProperties).toEqual(true);
});

test('the schema says where it is generated from', () => {
  expect(render({}).$comment).toContain('Generated from packages/aws-cdk/lib/cli/cli-config.ts');
});

test('$schema is always a valid key', () => {
  expect(render({}).properties.$schema.type).toEqual('string');
});

test('only keys listed as settings become properties', () => {
  const schema = render({
    app: { option: 'app' },
    requireApproval: { command: 'deploy', option: 'require-approval' },
  });

  expect(Object.keys(schema.properties)).toEqual(['$schema', 'app', 'requireApproval']);
});

test('properties are sorted by name', () => {
  const schema = render({
    rollback: { command: 'deploy', option: 'rollback' },
    app: { option: 'app' },
    debug: { option: 'debug' },
  });

  expect(Object.keys(schema.properties)).toEqual(['$schema', 'app', 'debug', 'rollback']);
});

test('a setting is named by its key, not by the option it comes from', () => {
  const schema = render({
    toolkitBucket: {
      description: 'The toolkit bucket',
      properties: { name: { command: 'deploy', option: 'old-name' } },
    },
  });

  expect(schema.properties.toolkitBucket.properties.name.type).toEqual('string');
  expect(schema.properties.oldName).toBeUndefined();
});

test('a setting with the same name as a command takes the type of the option', () => {
  const schema = render({
    notices: { option: 'notices' },
    rollback: { command: 'deploy', option: 'rollback' },
  });

  expect(schema.properties.notices).toEqual({
    type: 'boolean',
    description: 'Show relevant notices',
  });
  expect(schema.properties.rollback.type).toEqual('boolean');
});

test('type, description and default come from the option', () => {
  const schema = render({ debug: { option: 'debug' } });

  expect(schema.properties.debug).toEqual({
    type: 'boolean',
    description: 'Debug mode',
    default: false,
  });
});

test('a setting can replace the description of its option', () => {
  const schema = render({ app: { option: 'app', description: 'The command that runs the app' } });

  expect(schema.properties.app.description).toEqual('The command that runs the app');
});

test('a setting can name the commands that read it', () => {
  const schema = render({
    rollback: { command: 'deploy', option: 'rollback', readBy: ['deploy', 'rollback'] },
    debug: { option: 'debug', description: 'Debug the app.', readBy: ['deploy'] },
    undescribed: { command: 'deploy', option: 'undescribed', readBy: ['deploy'] },
  });

  expect(schema.properties.rollback.description).toEqual('Rollback on failure. Read by "cdk deploy", "cdk rollback"');
  expect(schema.properties.debug.description).toEqual('Debug the app. Read by "cdk deploy"');
  expect(schema.properties.undescribed.description).toEqual('Read by "cdk deploy"');
});

test('a setting read by a command that does not exist fails', () => {
  expect(() => render({ rollback: { command: 'deploy', option: 'rollback', readBy: ['destroy'] } }))
    .toThrow(/'rollback' is read by command 'destroy'/);
});

test('the schema has no $id, so a copy of it is valid at any address', () => {
  expect(render({})).not.toHaveProperty('$id');
});

test('a count option is a number', () => {
  expect(render({ verbose: { option: 'verbose' } }).properties.verbose.type).toEqual('number');
  expect(renderJsonSchema(
    { globalOptions: { verbose: { type: 'count' } }, commands: {} },
    { verbose: { option: 'verbose' } },
  )).toContain('"type": "number"');
});

test('an array option is an array of strings', () => {
  const schema = render({ plugin: { option: 'plugin' } });

  expect(schema.properties.plugin.type).toEqual('array');
  expect(schema.properties.plugin.items).toEqual({ type: 'string' });
});

test('choices become an enum', () => {
  const schema = render({ requireApproval: { command: 'deploy', option: 'require-approval' } });

  expect(schema.properties.requireApproval.enum).toEqual(['never', 'any-change', 'broadening']);
});

test('choices of an array option apply to its items', () => {
  const schema = render({ only: { command: 'deploy', option: 'only' } });

  expect(schema.properties.only.enum).toBeUndefined();
  expect(schema.properties.only.items).toEqual({ type: 'string', enum: ['stacks', 'assets'] });
  expect(schema.properties.only.default).toEqual(['stacks']);
});

test('a default that JSON cannot express as a setting value is left out', () => {
  const schema = render({
    parameters: { command: 'deploy', option: 'parameters' },
    app: { option: 'app' },
  });

  expect(schema.properties.parameters).not.toHaveProperty('default');
  expect(schema.properties.app).not.toHaveProperty('default');
});

test('deprecation is part of the description', () => {
  const schema = render({
    execute: { command: 'deploy', option: 'execute' },
    oldName: { command: 'deploy', option: 'old-name' },
    undocumented: { command: 'deploy', option: 'undocumented' },
  });

  expect(schema.properties.execute.description).toEqual('(Deprecated) Execute change set');
  expect(schema.properties.oldName.description).toEqual('Old name. Deprecated: use --new-name');
  expect(schema.properties.undocumented.description).toEqual('Deprecated');
  // Not a draft-07 keyword
  expect(schema.properties.execute).not.toHaveProperty('deprecated');
});

test('an object setting only allows its own keys', () => {
  const schema = render({
    hotswap: {
      description: 'Hotswap settings',
      properties: {
        ecs: {
          description: 'ECS settings',
          properties: {
            minimumHealthyPercent: { command: 'deploy', option: 'hotswap-ecs-minimum-healthy-percent' },
          },
        },
      },
    },
  });

  expect(schema.properties.hotswap.type).toEqual('object');
  expect(schema.properties.hotswap.additionalProperties).toEqual(false);
  expect(schema.properties.hotswap.properties.ecs.additionalProperties).toEqual(false);
  expect(schema.properties.hotswap.properties.ecs.properties.minimumHealthyPercent).toEqual({
    type: 'number',
    description: 'Lower limit of running tasks',
  });
});

test('a hand-written schema is used as is', () => {
  const context = { type: 'object' as const, description: 'Context values', additionalProperties: true };

  expect(render({ context: { schema: context } }).properties.context).toEqual(context);
});

test('a setting for a global option that does not exist fails', () => {
  expect(() => render({ nope: { option: 'nope' } })).toThrow(/'nope' refers to global option 'nope'/);
});

test('a setting for a command option that does not exist fails', () => {
  expect(() => render({ nope: { command: 'deploy', option: 'nope' } })).toThrow(/'nope' refers to option 'nope' of command 'deploy'/);
  expect(() => render({ nope: { command: 'destroy', option: 'force' } })).toThrow(/'nope' refers to option 'force' of command 'destroy'/);
});

test('a missing option inside an object setting is reported with its full path', () => {
  expect(() => render({
    watch: { description: 'Watch settings', properties: { include: { option: 'nope' } } },
  })).toThrow(/'watch.include' refers to global option 'nope'/);
});

test('the output is formatted JSON that ends with a newline', () => {
  const output = renderJsonSchema(config, { app: { option: 'app' } });

  expect(output).toEqual(JSON.stringify(JSON.parse(output), null, 2) + '\n');
});

test('schema output matches snapshot', () => {
  expect(renderJsonSchema(config, {
    app: { option: 'app', description: 'The command that runs the app' },
    context: { schema: { type: 'object', description: 'Context values', additionalProperties: true } },
    execute: { command: 'deploy', option: 'execute' },
    notices: { option: 'notices' },
    plugin: { option: 'plugin' },
    requireApproval: { command: 'deploy', option: 'require-approval', readBy: ['deploy'] },
    toolkitBucket: {
      description: 'The toolkit bucket',
      properties: { name: { command: 'deploy', option: 'old-name' } },
    },
  })).toMatchSnapshot();
});
