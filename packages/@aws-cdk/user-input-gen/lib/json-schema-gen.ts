import { SOURCE_OF_TRUTH } from './util';
import type { CliConfig, CliOption } from './yargs-types';

/**
 * A `cdk.json` key that takes its type, description, choices and default from
 * an option in the CLI config.
 */
export interface CdkJsonOptionSetting {
  /**
   * The kebab-case name of the option in the CLI config.
   */
  readonly option: string;

  /**
   * The command that declares the option.
   *
   * @default - the option is a global option
   */
  readonly command?: string;

  /**
   * Replaces the option's description, for when the CLI wording only makes sense on the command line.
   *
   * @default - the description of the option
   */
  readonly description?: string;

  /**
   * The commands that read the setting, named at the end of the description.
   *
   * @default - no commands are named, for a setting that every command reads
   */
  readonly readBy?: string[];
}

/**
 * A `cdk.json` key that holds an object.
 */
export interface CdkJsonObjectSetting {
  readonly description: string;

  /**
   * The keys of the object.
   */
  readonly properties: { [name: string]: CdkJsonSetting };
}

/**
 * A `cdk.json` key with a hand-written schema, for values whose shape in the file
 * differs from the shape of the command line option.
 */
export interface CdkJsonSchemaSetting {
  readonly schema: JsonSchemaProperty;
}

export type CdkJsonSetting = CdkJsonOptionSetting | CdkJsonObjectSetting | CdkJsonSchemaSetting;

/**
 * The keys the CLI reads from `cdk.json`, by name.
 */
export interface CdkJsonSettings {
  readonly [name: string]: CdkJsonSetting;
}

/**
 * The subset of JSON Schema (draft-07) that the generator emits.
 */
export interface JsonSchemaProperty {
  readonly type?: JsonSchemaType | JsonSchemaType[];
  readonly description?: string;
  readonly enum?: Array<string | number | boolean>;
  readonly default?: unknown;
  readonly items?: JsonSchemaProperty;
  readonly properties?: { [name: string]: JsonSchemaProperty };
  readonly required?: string[];
  readonly additionalProperties?: boolean;
}

export type JsonSchemaType = 'string' | 'number' | 'boolean' | 'array' | 'object';

/**
 * Generate a JSON Schema (draft-07) for `cdk.json`.
 *
 * The CLI reads `cdk.json` as a flat bag of settings, so the schema is flat too:
 * one top-level property for every entry of `settings`. Custom top-level keys
 * stay valid, since users keep their own values in this file.
 */
export function renderJsonSchema(config: CliConfig, settings: CdkJsonSettings): string {
  const properties: { [name: string]: JsonSchemaProperty } = {
    $schema: {
      type: 'string',
      description: 'The JSON Schema this file is validated against. Used by editors, ignored by the CDK CLI.',
    },
  };

  for (const name of Object.keys(settings).sort()) {
    properties[name] = settingToSchema(config, name, settings[name]);
  }

  const schema = {
    $schema: 'http://json-schema.org/draft-07/schema#',
    $comment: `Generated from ${SOURCE_OF_TRUTH} and packages/aws-cdk/lib/cli/cdk-json-settings.ts. Do not edit by hand.`,
    title: 'CDK Configuration',
    description: 'Settings of the AWS CDK CLI, for cdk.json and ~/.cdk.json',
    type: 'object',
    additionalProperties: true,
    properties,
  };

  return JSON.stringify(schema, null, 2) + '\n';
}

function settingToSchema(config: CliConfig, path: string, setting: CdkJsonSetting): JsonSchemaProperty {
  if ('schema' in setting) {
    return setting.schema;
  }

  if ('properties' in setting) {
    const properties: { [name: string]: JsonSchemaProperty } = {};
    for (const name of Object.keys(setting.properties).sort()) {
      properties[name] = settingToSchema(config, `${path}.${name}`, setting.properties[name]);
    }
    return {
      type: 'object',
      description: setting.description,
      additionalProperties: false,
      properties,
    };
  }

  const option = findOption(config, path, setting);
  const schema = optionToSchema(setting.description ? { ...option, desc: setting.description } : option);
  if (!setting.readBy) {
    return schema;
  }
  return { ...schema, description: withReaders(config, path, schema.description, setting.readBy) };
}

/**
 * Name the commands that read a setting in its description. A setting that
 * names a missing command fails the build, like one that names a missing option.
 */
function withReaders(config: CliConfig, path: string, description: string | undefined, commands: string[]): string {
  for (const command of commands) {
    if (!config.commands[command]) {
      throw new Error(`cdk.json setting '${path}' is read by command '${command}', which is not in ${SOURCE_OF_TRUTH}`);
    }
  }

  const readers = `Read by ${commands.map((command) => `"cdk ${command}"`).join(', ')}`;
  if (!description) {
    return readers;
  }
  return `${description}${description.endsWith('.') ? '' : '.'} ${readers}`;
}

/**
 * Look up the option a setting refers to. A setting that names a missing option
 * fails the build, so the schema cannot keep a key the CLI config no longer has.
 */
function findOption(config: CliConfig, path: string, setting: CdkJsonOptionSetting): CliOption {
  if (setting.command === undefined) {
    const option = config.globalOptions[setting.option];
    if (!option) {
      throw new Error(`cdk.json setting '${path}' refers to global option '${setting.option}', which is not in ${SOURCE_OF_TRUTH}`);
    }
    return option;
  }

  const option = config.commands[setting.command]?.options?.[setting.option];
  if (!option) {
    throw new Error(
      `cdk.json setting '${path}' refers to option '${setting.option}' of command '${setting.command}', which is not in ${SOURCE_OF_TRUTH}`,
    );
  }
  return option;
}

function optionToSchema(option: CliOption): JsonSchemaProperty {
  const choices = (option.choices ?? []).filter((c): c is string | number | true => c !== undefined);
  const description = describe(option);

  return {
    ...typeOf(option, choices),
    ...(description ? { description } : {}),
    // Only values JSON can hold. Some options default to an object or a function for yargs.
    ...(isJsonDefault(option.default) ? { default: option.default } : {}),
  };
}

function typeOf(option: CliOption, choices: Array<string | number | true>): JsonSchemaProperty {
  const withChoices = choices.length > 0 ? { enum: choices } : {};

  // `count` can be set as the type or as a flag on another type
  const type = option.count ? 'count' : option.type;
  switch (type) {
    case 'string':
    case 'boolean':
    case 'number':
      return { type, ...withChoices };
    case 'count':
      return { type: 'number', ...withChoices };
    case 'array':
      return { type: 'array', items: { type: 'string', ...withChoices } };
  }
}

/**
 * Draft-07 has no `deprecated` keyword, so deprecation goes into the description.
 */
function describe(option: CliOption): string | undefined {
  if (!option.deprecated) {
    return option.desc;
  }
  if (typeof option.deprecated === 'string') {
    const note = `Deprecated: ${option.deprecated}`;
    return option.desc ? `${option.desc}. ${note}` : note;
  }
  return option.desc ? `(Deprecated) ${option.desc}` : 'Deprecated';
}

function isJsonDefault(value: unknown): boolean {
  return ['string', 'number', 'boolean'].includes(typeof value) || Array.isArray(value);
}
