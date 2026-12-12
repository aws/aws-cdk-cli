import chalk from 'chalk';
import type { RuleJson } from './security-group-rule';
import { SecurityGroupRule } from './security-group-rule';
import type { PropertyChange, ResourceChange } from '../diff/types';
import { DiffableCollection } from '../diffable';
import { renderIntrinsics } from '../render-intrinsics';
import { deepRemoveUndefined, definedIn, definedInHeader, dropIfEmpty, makeComparator } from '../util';

export interface SecurityGroupChangesProps {
  ingressRulePropertyChanges: PropertyChange[];
  ingressRuleResourceChanges: ResourceChange[];
  egressRuleResourceChanges: ResourceChange[];
  egressRulePropertyChanges: PropertyChange[];
}

/**
 * Changes to IAM statements
 */
export class SecurityGroupChanges {
  public readonly ingress = new DiffableCollection<SecurityGroupRule>();
  public readonly egress = new DiffableCollection<SecurityGroupRule>();

  constructor(props: SecurityGroupChangesProps) {
    // Group rules
    for (const ingressProp of props.ingressRulePropertyChanges) {
      this.ingress.addOldFrom(ingressProp.resourceLogicalId, ...this.readInlineRules(ingressProp.oldValue, ingressProp.resourceLogicalId));
      this.ingress.addNewFrom(ingressProp.resourceLogicalId, ...this.readInlineRules(ingressProp.newValue, ingressProp.resourceLogicalId));
    }
    for (const egressProp of props.egressRulePropertyChanges) {
      this.egress.addOldFrom(egressProp.resourceLogicalId, ...this.readInlineRules(egressProp.oldValue, egressProp.resourceLogicalId));
      this.egress.addNewFrom(egressProp.resourceLogicalId, ...this.readInlineRules(egressProp.newValue, egressProp.resourceLogicalId));
    }

    // Rule resources
    for (const ingressRes of props.ingressRuleResourceChanges) {
      this.ingress.addOldFrom(ingressRes.resourceLogicalId, ...this.readRuleResource(ingressRes.oldProperties));
      this.ingress.addNewFrom(ingressRes.resourceLogicalId, ...this.readRuleResource(ingressRes.newProperties));
    }
    for (const egressRes of props.egressRuleResourceChanges) {
      this.egress.addOldFrom(egressRes.resourceLogicalId, ...this.readRuleResource(egressRes.oldProperties));
      this.egress.addNewFrom(egressRes.resourceLogicalId, ...this.readRuleResource(egressRes.newProperties));
    }

    this.ingress.calculateDiff();
    this.egress.calculateDiff();
  }

  public get hasChanges() {
    return this.ingress.hasChanges || this.egress.hasChanges;
  }

  /**
   * Return a summary table of changes
   *
   * @param describeSource - how to show the resource that defines a rule, given its logical ID.
   *   When given, the table has a `Defined in` column with it.
   */
  public summarize(describeSource?: (logicalId: string) => string): string[][] {
    const ret: string[][] = [];

    const header = ['', 'Group', 'Dir', 'Protocol', 'Peer', ...definedInHeader(describeSource)];

    const inWord = 'In';
    const outWord = 'Out';

    // Render a single rule to the table (curried function so we can map it across rules easily--thank you JavaScript!)
    const renderRule = (plusMin: string, inOut: string) => (rule: SecurityGroupRule) => {
      const logicalId = (inOut === inWord ? this.ingress : this.egress).sourceOf(rule);
      return [
        plusMin,
        rule.groupId,
        inOut,
        rule.describeProtocol(),
        rule.describePeer(),
        ...definedIn(logicalId, describeSource),
      ].map(s => plusMin === '+' ? chalk.green(s) : chalk.red(s));
    };

    // First generate all lines, sort later
    ret.push(...this.ingress.additions.map(renderRule('+', inWord)));
    ret.push(...this.egress.additions.map(renderRule('+', outWord)));
    ret.push(...this.ingress.removals.map(renderRule('-', inWord)));
    ret.push(...this.egress.removals.map(renderRule('-', outWord)));

    // Sort by group name then ingress/egress (ingress first)
    ret.sort(makeComparator((row: string[]) => [row[1], row[2].indexOf(inWord) > -1 ? 0 : 1]));

    ret.splice(0, 0, header);

    return ret;
  }

  public toJson(): SecurityGroupChangesJson {
    return deepRemoveUndefined({
      ingressRuleAdditions: dropIfEmpty(this.ingress.additions.map(s => s.toJson())),
      ingressRuleRemovals: dropIfEmpty(this.ingress.removals.map(s => s.toJson())),
      egressRuleAdditions: dropIfEmpty(this.egress.additions.map(s => s.toJson())),
      egressRuleRemovals: dropIfEmpty(this.egress.removals.map(s => s.toJson())),
    });
  }

  public get rulesAdded(): boolean {
    return this.ingress.hasAdditions
        || this.egress.hasAdditions;
  }

  private readInlineRules(rules: any, logicalId: string): SecurityGroupRule[] {
    if (!rules || !Array.isArray(rules)) {
      return [];
    }

    // UnCloudFormation so the parser works in an easier domain

    const ref = '${' + logicalId + '.GroupId}';
    return rules.flatMap((r: any) => {
      const rendered = renderIntrinsics(r);
      // SecurityGroupRule is not robust against unparsed objects
      return typeof rendered === 'object' ? [new SecurityGroupRule(rendered, ref)] : [];
    });
  }

  private readRuleResource(resource: any): SecurityGroupRule[] {
    if (!resource) {
      return [];
    }

    // UnCloudFormation so the parser works in an easier domain

    return [new SecurityGroupRule(renderIntrinsics(resource))];
  }
}

export interface SecurityGroupChangesJson {
  ingressRuleAdditions?: RuleJson[];
  ingressRuleRemovals?: RuleJson[];
  egressRuleAdditions?: RuleJson[];
  egressRuleRemovals?: RuleJson[];
}
