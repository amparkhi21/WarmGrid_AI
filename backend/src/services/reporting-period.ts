import { AppError } from '../utils/app-error';
import type { AnalyticsQuery } from '../validators/dashboard';

const DAY = 86400000, OFFSET = 19800000;
export interface ReportingPeriod { start: string; endExclusive: string; timeZone: 'Asia/Kolkata'; groupBy: 'day' | 'week' | 'month'; currentPeriodPartial: boolean }
export const localDate = (ms: number) => new Date(ms + OFFSET).toISOString().slice(0, 10);
const midnight = (date: string) => Date.parse(`${date}T00:00:00+05:30`);
export function reportingPeriod(query: Pick<AnalyticsQuery, 'startDate' | 'endDate' | 'period' | 'groupBy'>, asOf = Date.now()): ReportingPeriod {
  const tomorrow = midnight(localDate(asOf)) + DAY;
  const start = query.startDate ? query.startDate.length === 10 ? midnight(query.startDate) : Date.parse(query.startDate) : tomorrow - Number((query.period ?? '30d').slice(0, -1)) * DAY;
  const end = query.endDate ? query.endDate.length === 10 ? midnight(query.endDate) + DAY : Date.parse(query.endDate) : tomorrow;
  if (!Number.isFinite(start) || !Number.isFinite(end) || start >= end || end - start > 366 * DAY || end > tomorrow || start < Date.parse('2000-01-01T00:00:00Z')) throw new AppError(400, 'INVALID_REPORTING_PERIOD', 'Use an ordered reporting window of at most 366 days, ending no later than today');
  return { start: new Date(start).toISOString(), endExclusive: new Date(end).toISOString(), timeZone: 'Asia/Kolkata', groupBy: query.groupBy, currentPeriodPartial: end > asOf };
}
export function bucketKey(timestamp: string, grouping: ReportingPeriod['groupBy']) {
  const shifted = new Date(Date.parse(timestamp) + OFFSET);
  if (grouping === 'month') return shifted.toISOString().slice(0, 7);
  if (grouping === 'week') shifted.setUTCDate(shifted.getUTCDate() - (shifted.getUTCDay() + 6) % 7);
  return shifted.toISOString().slice(0, 10);
}
export function periodBuckets(period: ReportingPeriod) {
  const labels: string[] = [];
  for (let t = midnight(localDate(Date.parse(period.start))); t < Date.parse(period.endExclusive); t += DAY) {
    const key = bucketKey(new Date(t).toISOString(), period.groupBy); if (labels.at(-1) !== key) labels.push(key);
  }
  return labels;
}
export const withinPeriod = (timestamp: string, period: ReportingPeriod) => Date.parse(timestamp) >= Date.parse(period.start) && Date.parse(timestamp) < Date.parse(period.endExclusive);
