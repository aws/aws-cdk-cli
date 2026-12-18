import type { IDifference, ITemplateDiff, Move, ResourceImpact } from '@aws-cdk/cloudformation-diff';
import type { Duration, SingleStack } from './types';

/**
 * Different types of permission related changes in a diff
 */
export enum PermissionChangeType {
  /**
   * No permission changes
   */
  NONE = 'none',

  /**
   * Permissions are broadening
   */
  BROADENING = 'broadening',

  /**
   * Permissions are changed but not broadening
   */
  NON_BROADENING = 'non-broadening',
}

/**
 * Why a deployment needs approval for the `any-change` check, although some changes are allowed for it
 */
export enum AnyChangeApprovalReason {
  /**
   * The deployment does not use a change set, which is needed to check every change
   */
  NO_CHANGE_SET = 'no-change-set',

  /**
   * The stack has nested stacks, whose change sets are not checked
   */
  NESTED_STACKS = 'nested-stacks',

  /**
   * The diff has other changes that are not allowed
   */
  OTHER_CHANGES = 'other-changes',

  /**
   * The change set has changes that are not allowed
   */
  CHANGE_SET_CHANGES = 'change-set-changes',
}

/**
 * A resource change that replaces, deletes or orphans an existing physical resource
 */
export interface DestructiveChange {
  /**
   * The name of the stack (or nested stack) that contains the resource
   */
  readonly stackName: string;

  /**
   * The logical ID of the resource
   */
  readonly logicalId: string;

  /**
   * The CloudFormation resource type, if known
   */
  readonly resourceType?: string;

  /**
   * The construct path of the resource
   *
   * @default - no construct path is known for the resource
   */
  readonly constructPath?: string;

  /**
   * The impact of the change on the existing physical resource
   */
  readonly impact: ResourceImpact;

  /**
   * Where the resource was moved to, if the change was detected as a move between stacks
   *
   * A deployment still destroys or orphans the resource unless it is moved with `cdk refactor` first.
   *
   * @default - the resource was not moved
   */
  readonly move?: Move;
}

/**
 * A change that `allowChange` leaves out of a check
 */
export interface AllowedChange {
  /**
   * The name of the stack (or nested stack) that contains the resource
   */
  readonly stackName: string;

  /**
   * The logical ID of the resource
   */
  readonly logicalId: string;

  /**
   * The CloudFormation resource type, if known
   */
  readonly resourceType?: string;

  /**
   * The construct path of the resource
   *
   * @default - no construct path is known for the resource
   */
  readonly constructPath?: string;

  /**
   * The top-level property whose change was allowed
   *
   * @default - all changes to the resource were allowed
   */
  readonly property?: string;

  /**
   * The `allowChange` value that allowed the change
   */
  readonly rule: string;
}

/**
 * The changes that `allowChange` leaves out of each check
 */
export interface AllowedChanges {
  /**
   * The changes left out of the `any-change` check
   */
  readonly anyChange: AllowedChange[];

  /**
   * The changes left out of the `broadening` check
   */
  readonly broadening: AllowedChange[];

  /**
   * The changes left out of the `destructive` check
   */
  readonly destructive: AllowedChange[];
}

/**
 * What the `any-change`, `broadening` and `destructive` checks find, after the changes that `allowChange` allows
 * for each check are left out
 */
export interface ChangeCheckResults {
  /**
   * Whether the `any-change` check finds changes that are not allowed
   *
   * For a diff, this is whether the diff has changes that are not allowed. For a deployment, any update can need
   * approval, even one that the diff does not show, such as a new parameter value. So this is only `false` when
   * values of `allowChange` apply to the `any-change` check, the deployment has a change set, and every change in it
   * and in the diff is allowed. Otherwise it is `true`, even if the diff shows no change.
   */
  readonly hasChanges: boolean;

  /**
   * Why a deployment needs approval for the `any-change` check, although some changes are allowed for it
   *
   * This is only set for a deployment (the deploy confirmation request), not for a diff.
   *
   * @default - not a deployment, every change is allowed, or no value applies to the `any-change` check
   */
  readonly hasChangesReason?: AnyChangeApprovalReason;

  /**
   * The permission changes that are not allowed for the `broadening` check
   */
  readonly permissionChanges: PermissionChangeType;

  /**
   * The destructive changes that are not allowed for the `destructive` check, including in nested stacks
   */
  readonly destructiveChanges: DestructiveChange[];

  /**
   * The changes that are left out of each check
   */
  readonly allowedChanges: AllowedChanges;
}

/**
 * The diff formatted as different types of output
 */
export interface FormattedDiff {
  /**
   * The stack diff formatted as a string
   */
  readonly diff: string;
  /**
   * The security diff formatted as a string, if any
   */
  readonly security?: string;
}

/**
 * Diff information for a single stack
 */
export interface StackDiff extends SingleStack {
  /**
   * Total number of stacks that have changes
   * Can be higher than `1` if the stack has nested stacks.
   */
  readonly numStacksWithChanges: number;

  /**
   * Total number of stacks that have security-related changes.
   * Can be higher than `1` if the stack has nested stacks.
   */
  readonly numStacksWithSecurityChanges: number;

  /**
   * Structural diff of the stack
   * Can include more than a single diff if the stack has nested stacks.
   */
  readonly diffs: { [name: string]: ITemplateDiff };

  /**
   * The formatted diff
   */
  readonly formattedDiff: FormattedDiff;

  /**
   * Does the diff contain changes to permissions and what kind
   */
  readonly permissionChanges: PermissionChangeType;

  /**
   * The changes that replace, delete or orphan an existing resource, including in nested stacks
   */
  readonly destructiveChanges: DestructiveChange[];

  /**
   * The change in termination protection of the stack
   *
   * Termination protection is not part of the template, so this change is not included in `diffs`.
   * It is counted in `numStacksWithChanges`.
   *
   * @default undefined - termination protection does not change, or was not compared
   */
  readonly terminationProtectionChange?: IDifference<boolean>;

  /**
   * What the checks find after the changes allowed by `allowChange` are left out
   *
   * @default - `allowChange` was not given
   */
  readonly checks?: ChangeCheckResults;
}

/**
 * Output of the diff command
 */
export interface DiffResult extends Duration {
  /**
   * Total number of stacks that have changes
   */
  readonly numStacksWithChanges: number;
  /**
   * Total number of stacks that have security-related changes
   */
  readonly numStacksWithSecurityChanges: number;
  /**
   * Structural diff of all selected stacks
   */
  readonly diffs: { [name: string]: ITemplateDiff };

  /**
   * The `allowChange` values that do not select any resource of the selected stacks
   *
   * @default - `allowChange` was not given
   */
  readonly unmatchedAllowChange?: string[];
}
