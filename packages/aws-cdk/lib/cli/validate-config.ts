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
 * Check the settings loaded from configuration files against the JSON Schema
 * for `cdk.json` and warn about everything that does not match.
 *
 * This only ever warns. A configuration file that worked before keeps working.
 *
 * @param files - the settings of each file, by the name to show for the file
 */
export async function validateConfigurationFiles(ioHelper: IoHelper, files: { [fileName: string]: Settings }): Promise<void> {
  const nonEmpty = Object.entries(files).filter(([_, settings]) => !settings.empty);
  if (nonEmpty.length === 0) {
    return;
  }

  const schema = await loadConfigSchema(ioHelper);
  if (!schema) {
    return;
  }

  for (const [fileName, settings] of nonEmpty) {
    for (const problem of findConfigurationProblems(settings.all, schema)) {
      await ioHelper.defaults.warning(`${fileName}: ${problem}`);
    }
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
 * Users keep their own values in these files, so a top-level key that is not
 * a setting is fine. It is only reported when it looks like a misspelled setting.
 * Keys starting with `//` are comments, and `null` means a setting is not set.
 */
export function findConfigurationProblems(config: unknown, schema: ConfigSchema): string[] {
  if (typeName(config) !== 'object') {
    return [`expected an object, got ${typeName(config)}`];
  }

  const problems: string[] = [];
  const settings = schema.properties ?? {};

  for (const [key, value] of Object.entries(config as object)) {
    if (isComment(key)) {
      continue;
    }

    if (Object.hasOwn(settings, key)) {
      checkValue(key, value, settings[key], problems);
      continue;
    }

    const intended = misspelledSetting(key, Object.keys(settings));
    if (intended) {
      problems.push(`unknown key '${key}', did you mean '${intended}'?`);
    }
  }

  return problems;
}

function checkValue(name: string, value: unknown, schema: ConfigSchema, problems: string[]): void {
  if (value === null) {
    return;
  }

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
    checkObject(name, value as { [key: string]: unknown }, schema, schema.properties, problems);
  }
}

function checkObject(
  name: string,
  value: { [key: string]: unknown },
  schema: ConfigSchema,
  properties: { [name: string]: ConfigSchema },
  problems: string[],
): void {
  for (const required of schema.required ?? []) {
    if (!Object.hasOwn(value, required)) {
      problems.push(`'${name}' is missing the key '${required}'`);
    }
  }

  for (const [key, item] of Object.entries(value)) {
    if (isComment(key)) {
      continue;
    }

    if (Object.hasOwn(properties, key)) {
      checkValue(`${name}.${key}`, item, properties[key], problems);
    } else if (schema.additionalProperties === false) {
      problems.push(`unknown key '${name}.${key}' is not read by the CDK CLI`);
    }
  }
}

function isComment(key: string): boolean {
  return key.startsWith('//');
}

/**
 * The shortest setting name that is guessed to be a misspelling
 */
const SHORTEST_GUESSED_SETTING = 8;

/**
 * The setting a key was most likely meant to be, if any.
 *
 * A key that only differs from a setting in case is a mistake. Other
 * differences are only trusted for long setting names: a custom key like
 * `regions` is not a misspelled `region`.
 */
function misspelledSetting(key: string, settings: string[]): string | undefined {
  const sameLetters = settings.find((setting) => setting.toLowerCase() === key.toLowerCase());
  if (sameLetters) {
    return sameLetters;
  }

  return settings.find((setting) => setting.length >= SHORTEST_GUESSED_SETTING && editDistance(key, setting) <= 2);
}

/**
 * The number of single-character insertions, deletions and substitutions that turn `a` into `b`
 */
function editDistance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j);

  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      const substitution = previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1);
      current.push(Math.min(substitution, previous[j] + 1, current[j - 1] + 1));
    }
    previous = current;
  }

  return previous[b.length];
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
