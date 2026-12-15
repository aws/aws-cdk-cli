import * as os from 'os';
import * as path from 'path';
import * as fs from 'fs-extra';
import * as yaml from 'yaml';
import { ToolkitError } from '../toolkit/toolkit-error';

/**
 * The hand-authored project configuration file.
 *
 * May be written as YAML instead, so that it can carry comments -- which JSON
 * cannot. See https://github.com/aws/aws-cdk/issues/15529.
 */
export const PROJECT_CONFIG = 'cdk.json';

/**
 * The YAML spelling of the project configuration file.
 *
 * Interchangeable with `PROJECT_CONFIG`.
 */
export const PROJECT_CONFIG_YAML = 'cdk.yaml';

/**
 * The hand-authored per-user configuration file.
 */
export const USER_DEFAULTS = '~/.cdk.json';

/**
 * The YAML spelling of the per-user configuration file.
 *
 * Interchangeable with `USER_DEFAULTS`.
 */
export const USER_DEFAULTS_YAML = '~/.cdk.yaml';

const YAML_EXTENSIONS = ['.yaml', '.yml'];

/**
 * Which spelling of an interchangeable config file is in use.
 *
 * A config file may be spelled `.json`, `.yaml` or `.yml`.
 */
export interface ResolvedConfigFile {
  /**
   * The file to read.
   */
  readonly fileName: string;

  /**
   * The other spellings, which exist on disk but are not being read.
   *
   * Only set when more than one spelling is present.
   */
  readonly ignored?: string[];
}

/**
 * Whether a config file is to be parsed as YAML rather than as JSON.
 */
export function isYamlConfigFile(fileName: string): boolean {
  return YAML_EXTENSIONS.includes(path.extname(fileName).toLowerCase());
}

/**
 * Replace a leading `~` with the current user's home directory.
 */
export function expandHomeDir(x: string): string {
  if (x.startsWith('~')) {
    return path.join(os.homedir(), x.slice(1));
  }
  return x;
}

/**
 * Decide which spelling of an interchangeable config file to read.
 *
 * The order of precedence is `.json`, then `.yaml`, then `.yml`. JSON wins
 * because a project that already has more than one of them works today by
 * reading the JSON one, and that must keep working. The files that lose are
 * reported back as `ignored` so that callers which can reach the user are able
 * to say so.
 *
 * The JSON name is also returned when no file is present, so that messages
 * about an absent or default config keep naming `cdk.json`.
 *
 * `yamlFileName` is the `.yaml` spelling; its `.yml` sibling is derived from it.
 */
export async function resolveConfigFile(jsonFileName: string, yamlFileName: string): Promise<ResolvedConfigFile> {
  const ymlFileName = yamlFileName.replace(/\.yaml$/i, '.yml');

  const present: string[] = [];
  for (const candidate of [jsonFileName, yamlFileName, ymlFileName]) {
    // Sequential on purpose: three existence checks, and unbounded Promise.all is lint-forbidden here
    if (await fs.pathExists(expandHomeDir(candidate))) {
      present.push(candidate);
    }
  }

  if (present.length === 0) {
    return { fileName: jsonFileName };
  }

  const [fileName, ...ignored] = present;
  return ignored.length > 0 ? { fileName, ignored } : { fileName };
}

/**
 * Resolve the project config file in a directory, in whichever format it uses.
 */
export async function resolveProjectConfigFile(directory: string): Promise<ResolvedConfigFile> {
  return resolveConfigFile(path.join(directory, PROJECT_CONFIG), path.join(directory, PROJECT_CONFIG_YAML));
}

/**
 * Read and parse a config file, as JSON or as YAML according to its extension.
 *
 * The file is expected to exist; use `readConfigFileIfExists` when it may not.
 */
export async function readConfigFile(fileName: string): Promise<Record<string, unknown>> {
  const expanded = expandHomeDir(fileName);

  if (!isYamlConfigFile(expanded)) {
    return fs.readJson(expanded);
  }

  const text = await fs.readFile(expanded, { encoding: 'utf-8' });

  let data: unknown;
  try {
    data = yaml.parse(text);
  } catch (e: any) {
    throw new ToolkitError('InvalidConfigFile', `${path.resolve(expanded)} is not valid YAML: ${e.message}`);
  }

  // An empty document parses to null, which is the same thing as no settings
  if (data == null) {
    return {};
  }

  if (typeof data !== 'object' || Array.isArray(data)) {
    throw new ToolkitError(
      'InvalidConfigFile',
      `expected ${path.resolve(expanded)} to hold a map of settings, found ${Array.isArray(data) ? 'a list' : typeof data}`,
    );
  }

  return data as Record<string, unknown>;
}

/**
 * Read and parse a config file, returning `undefined` if it does not exist.
 */
export async function readConfigFileIfExists(fileName: string): Promise<Record<string, unknown> | undefined> {
  try {
    return await readConfigFile(fileName);
  } catch (e: any) {
    if (e.code === 'ENOENT') {
      return undefined;
    }
    throw e;
  }
}

/**
 * Set values underneath a key path of a config file, in place.
 *
 * Keeps the rest of the file as it was, which for YAML includes its comments --
 * the reason the format is accepted at all. Missing keys along `keyPath` are
 * created.
 */
export async function setConfigValues(
  fileName: string,
  keyPath: string[],
  values: Record<string, unknown>,
): Promise<void> {
  const expanded = expandHomeDir(fileName);
  const text = await fs.readFile(expanded, { encoding: 'utf-8' });

  if (isYamlConfigFile(expanded)) {
    const doc = yaml.parseDocument(text);
    // `context:` with all of its entries commented out parses as a null scalar,
    // which setIn cannot descend into
    const parent = doc.getIn(keyPath, true);
    if (yaml.isScalar(parent) && parent.value == null) {
      const replacement = doc.createNode({}) as yaml.YAMLMap;
      // Entries commented out under the key are attached to the null scalar, and would be lost with it
      replacement.comment = parent.comment;
      replacement.commentBefore = parent.commentBefore;
      doc.setIn(keyPath, replacement);
    }
    for (const [key, value] of Object.entries(values)) {
      doc.setIn([...keyPath, key], value);
    }
    await fs.writeFile(expanded, doc.toString(), 'utf-8');
    return;
  }

  const data = JSON.parse(text);
  let target: any = data;
  for (const key of keyPath) {
    target[key] ??= {};
    target = target[key];
  }
  Object.assign(target, values);
  await fs.writeFile(expanded, JSON.stringify(data, null, 2), 'utf-8');
}
