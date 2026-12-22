import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Manifest } from '../lib/manifest';

describe('Manifest.loadValidationReport', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'validation-report-test-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('loads a valid report', () => {
    const reportPath = path.join(tmpDir, 'validation-report.json');
    fs.writeFileSync(reportPath, JSON.stringify({
      version: '1.0.0',
      pluginReports: [{
        pluginName: 'TestPlugin',
        conclusion: 'failure',
        violations: [{
          ruleName: 'no-public-buckets',
          description: 'S3 Buckets must not be publicly accessible',
          severity: 'error',
          violatingConstructs: [{
            constructPath: 'MyStack/MyBucket/Resource',
            cloudFormationResource: {
              templatePath: 'MyStack.template.json',
              logicalId: 'MyBucketF68F3FF0',
            },
          }],
        }],
      }],
    }));

    const report = Manifest.loadValidationReport(reportPath);

    expect(report.pluginReports).toHaveLength(1);
    expect(report.pluginReports[0].pluginName).toBe('TestPlugin');
    expect(report.pluginReports[0].conclusion).toBe('failure');
    expect(report.pluginReports[0].violations[0].ruleName).toBe('no-public-buckets');
    expect(report.pluginReports[0].violations[0].violatingConstructs[0].constructPath).toBe('MyStack/MyBucket/Resource');
  });

  test('loads a report with optional fields', () => {
    const reportPath = path.join(tmpDir, 'validation-report.json');
    fs.writeFileSync(reportPath, JSON.stringify({
      version: '1.0.0',
      title: 'Validation Report',
      pluginReports: [{
        pluginName: 'TestPlugin',
        pluginVersion: '1.0.0',
        conclusion: 'success',
        metadata: { environment: 'production' },
        violations: [],
      }],
    }));

    const report = Manifest.loadValidationReport(reportPath);

    expect(report.title).toBe('Validation Report');
    expect(report.pluginReports[0].pluginVersion).toBe('1.0.0');
    expect(report.pluginReports[0].metadata).toEqual({ environment: 'production' });
  });

  test.each([
    ['version', { title: 'Validation Report', pluginReports: [] }],
    ['pluginReports', { title: 'Validation Report', version: '1.0.0' }],
    ['version and pluginReports', { title: 'Validation Report' }],
  ])('throws on missing required field %s', (_field, report) => {
    const reportPath = path.join(tmpDir, 'validation-report.json');
    fs.writeFileSync(reportPath, JSON.stringify(report));

    expect(() => Manifest.loadValidationReport(reportPath)).toThrow();
  });

  test('throws on invalid conclusion value', () => {
    const reportPath = path.join(tmpDir, 'validation-report.json');
    fs.writeFileSync(reportPath, JSON.stringify({
      version: '1.0.0',
      pluginReports: [{
        pluginName: 'TestPlugin',
        conclusion: 'maybe',
        violations: [],
      }],
    }));

    expect(() => Manifest.loadValidationReport(reportPath)).toThrow();
  });

  test('loads a report with suppressed violations', () => {
    const reportPath = path.join(tmpDir, 'validation-report.json');
    fs.writeFileSync(reportPath, JSON.stringify({
      version: '1.0.0',
      pluginReports: [{
        pluginName: 'TestPlugin',
        conclusion: 'success',
        violations: [],
        suppressedViolations: [{
          ruleName: 'no-public-buckets',
          description: 'S3 Buckets must not be publicly accessible',
          severity: 'warning',
          violatingConstructs: [{
            constructPath: 'MyStack/MyBucket/Resource',
          }],
          acknowledgedId: 'TestPlugin::no-public-buckets',
          reason: 'This bucket is intentionally public for static website hosting',
          acknowledgedAt: 'MyStack',
        }],
      }],
    }));

    const report = Manifest.loadValidationReport(reportPath);

    expect(report.pluginReports[0].suppressedViolations).toHaveLength(1);
    expect(report.pluginReports[0].suppressedViolations![0].ruleName).toBe('no-public-buckets');
    expect(report.pluginReports[0].suppressedViolations![0].acknowledgedId).toBe('TestPlugin::no-public-buckets');
    expect(report.pluginReports[0].suppressedViolations![0].reason).toBe('This bucket is intentionally public for static website hosting');
    expect(report.pluginReports[0].suppressedViolations![0].acknowledgedAt).toBe('MyStack');
  });

  test('loads a report with suppressed violations without optional fields', () => {
    const reportPath = path.join(tmpDir, 'validation-report.json');
    fs.writeFileSync(reportPath, JSON.stringify({
      version: '1.0.0',
      pluginReports: [{
        pluginName: 'TestPlugin',
        conclusion: 'success',
        violations: [],
        suppressedViolations: [{
          ruleName: 'no-public-buckets',
          description: 'S3 Buckets must not be publicly accessible',
          severity: 'warning',
          violatingConstructs: [{
            constructPath: 'MyStack/MyBucket/Resource',
          }],
          acknowledgedId: 'TestPlugin::no-public-buckets',
        }],
      }],
    }));

    const report = Manifest.loadValidationReport(reportPath);

    expect(report.pluginReports[0].suppressedViolations).toHaveLength(1);
    expect(report.pluginReports[0].suppressedViolations![0].reason).toBeUndefined();
    expect(report.pluginReports[0].suppressedViolations![0].acknowledgedAt).toBeUndefined();
  });

  test('throws on suppressed violation missing acknowledgedId when schema validation is enabled', () => {
    const prev = process.env.TESTING_CDK;
    process.env.TESTING_CDK = '1';
    try {
      const reportPath = path.join(tmpDir, 'validation-report.json');
      fs.writeFileSync(reportPath, JSON.stringify({
        version: '1.0.0',
        pluginReports: [{
          pluginName: 'TestPlugin',
          conclusion: 'success',
          violations: [],
          suppressedViolations: [{
            ruleName: 'no-public-buckets',
            description: 'S3 Buckets must not be publicly accessible',
            severity: 'warning',
            violatingConstructs: [{
              constructPath: 'MyStack/MyBucket/Resource',
            }],
          }],
        }],
      }));

      expect(() => Manifest.loadValidationReport(reportPath)).toThrow();
    } finally {
      if (prev === undefined) {
        delete process.env.TESTING_CDK;
      } else {
        process.env.TESTING_CDK = prev;
      }
    }
  });

  test('throws on invalid severity value', () => {
    const reportPath = path.join(tmpDir, 'validation-report.json');
    fs.writeFileSync(reportPath, JSON.stringify({
      version: '1.0.0',
      pluginReports: [{
        pluginName: 'TestPlugin',
        conclusion: 'failure',
        violations: [{
          ruleName: 'test-rule',
          description: 'test',
          severity: 'not-a-severity',
          violatingConstructs: [],
        }],
      }],
    }));

    expect(() => Manifest.loadValidationReport(reportPath)).toThrow();
  });
});
