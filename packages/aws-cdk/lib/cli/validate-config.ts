import * as path from 'path';
import * as fs from 'fs-extra';
import type { Settings } from '../api/settings';
import type { IoHelper } from '../api-private';
import { cliRootDir } from './root-dir';

/**
 * Where the generated JSON Schema for `cdk.json` lives, relative to the root of the CLI package.
 */
export const CONFIG_SCHEMA_PATH = path.join('schema', 'cdk-config.schema.json');

/**
 * The part of JSON Schema that the generated `cdk.json` schema uses.
 */
export interface ConfigSchema {
  readonly type?: string | string[];
  readonly enum?: unknown[];
  readonly items?: ConfigSchema;
  readonly properties?: { [name: string]: ConfigSchema };
  readonly required?: string[];
  readonly additionalProperties?: boolean;
}

/**
 * Check the settings loaded from a configuration file against the JSON Schema
 * for `cdk.json` and warn about everything that does not match.
 *
 * This only ever warns. A configuration file that worked before keeps working.
 */
export async function validateConfigurationFile(ioHelper: IoHelper, fileName: string, settings: Settings): Promise<void> {
  if (settings.empty) {
    return;
  }

  const schema = await loadConfigSchema(ioHelper);
  if (!schema) {
    return;
  }

  for (const problem of findConfigurationProblems(settings.all, schema)) {
    await ioHelper.defaults.warning(`${fileName}: ${problem}`);
  }
}

async function loadConfigSchema(ioHelper: IoHelper): Promise<ConfigSchema | undefined> {
  const rootDir = cliRootDir(false);
  if (!rootDir) {
    return undefined;
  }

  const schemaFile = path.join(rootDir, CONFIG_SCHEMA_PATH);
  try {
    return await fs.readJson(schemaFile);
  } catch (e: any) {
    // The schema ships with the CLI. If it cannot be read, running the command matters more than validating its configuration.
    await ioHelper.defaults.debug(`Not validating configuration, could not read ${schemaFile}: ${e.message}`);
    return undefined;
  }
}

/**
 * Compare a configuration object to the schema and describe every difference.
 *
 * Top-level keys that are not in the schema are reported, even though the schema
 * allows them: the CLI does not read them, which is worth knowing for a
 * misspelled setting. Keys starting with `//` are comments and stay quiet.
 */
export function findConfigurationProblems(config: unknown, schema: ConfigSchema): string[] {
  const problems: string[] = [];

  if (typeName(config) !== 'object') {
    return [`expected an object, got ${typeName(config)}`];
  }

  for (const [key, value] of Object.entries(config as object)) {
    if (key.startsWith('//')) {
      continue;
    }

    const propertySchema = schema.properties?.[key];
    if (!propertySchema) {
      problems.push(`unknown key '${key}' is not read by the CDK CLI. Put your own values under 'context'.`);
      continue;
    }

    checkValue(key, value, propertySchema, problems);
  }

  return problems;
}

function checkValue(name: string, value: unknown, schema: ConfigSchema, problems: string[]): void {
  const actualType = typeName(value);
  const allowedTypes = schema.type === undefined ? undefined : [schema.type].flat();
  if (allowedTypes && !allowedTypes.includes(actualType)) {
    problems.push(`'${name}' should be of type ${allowedTypes.join(' or ')}, got ${actualType}`);
    return;
  }

  if (schema.enum && !schema.enum.includes(value)) {
    problems.push(`'${name}' should be one of ${schema.enum.map((v) => `'${v}'`).join(', ')}, got '${value}'`);
    return;
  }

  if (Array.isArray(value) && schema.items) {
    for (const [index, item] of value.entries()) {
      checkValue(`${name}[${index}]`, item, schema.items, problems);
    }
  }

  if (actualType === 'object' && schema.properties) {
    checkObject(name, value as { [key: string]: unknown }, schema, problems);
  }
}

function checkObject(name: string, value: { [key: string]: unknown }, schema: ConfigSchema, problems: string[]): void {
  for (const required of schema.required ?? []) {
    if (!(required in value)) {
      problems.push(`'${name}' is missing the key '${required}'`);
    }
  }

  for (const [key, item] of Object.entries(value)) {
    const propertySchema = schema.properties?.[key];
    if (propertySchema) {
      checkValue(`${name}.${key}`, item, propertySchema, problems);
    } else if (schema.additionalProperties === false) {
      problems.push(`unknown key '${name}.${key}' is not read by the CDK CLI`);
    }
  }
}

/**
 * The JSON Schema name for the type of a value
 */
function typeName(value: unknown): string {
  if (value === null) {
    return 'null';
  }
  return Array.isArray(value) ? 'array' : typeof value;
}
