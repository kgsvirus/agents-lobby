// Reporting application - persistence port (read-only).
import type { Capability } from '../../tasks/domain/capabilities.js';
import type { MetricsReport, ScrumsReport } from '../domain/report.js';

export interface ReportStore {
  scrums(project: string): ScrumsReport;
  /** Historical metrics pooled across a list of registered projects; an empty
   *  list is zero samples, never an error. */
  metricsFor(projects: readonly string[]): MetricsReport;
  roles(): Record<string, readonly Capability[]>;
}
