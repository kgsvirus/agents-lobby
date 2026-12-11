// Reporting application - persistence port (read-only).
import type { Capability } from '../../tasks/domain/capabilities.js';
import type { ScrumsReport } from '../domain/report.js';

export interface ReportStore {
  scrums(project: string): ScrumsReport;
  roles(): Record<string, readonly Capability[]>;
}
