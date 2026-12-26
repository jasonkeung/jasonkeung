import { useCallback, useEffect, useMemo, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogTitle,
} from '@jasonkeung/design-system/alert-dialog';
import { Badge } from '@jasonkeung/design-system/badge';
import { Button } from '@jasonkeung/design-system/button';
import { Checkbox } from '@jasonkeung/design-system/checkbox';
import { Field, FieldLabel } from '@jasonkeung/design-system/field';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@jasonkeung/design-system/select';
import { toast } from '@jasonkeung/design-system/toast';
import {
  fetchAdminBreakdown,
  fetchAdminEvents,
  fetchAdminJobLogs,
  fetchAdminJobs,
  fetchAdminSummary,
  fetchAdminUsers,
  runAdminJob,
} from './api';

const heading = 'font-(family-name:--font-display) font-semibold tracking-tight uppercase';
const mono = 'font-(family-name:--font-mono)';

const ALL_VALUE = '__all__';
const EVENTS_PAGE_SIZE = 50;
const INITIAL_USERS_LIMIT = 10;
const JOBS_POLL_INTERVAL_MS = 5000;

const RANGE_OPTIONS = [
  { value: '7', label: 'Last 7 days' },
  { value: '30', label: 'Last 30 days' },
  { value: '90', label: 'Last 90 days' },
];

const numberFormatter = new Intl.NumberFormat();
const axisDateFormatter = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
const tooltipDateFormatter = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' });
const rowDateFormatter = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

function formatCompactDateTime(iso) {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat(undefined, {
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(date);
}

function relativeTime(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const diffSec = Math.max(0, Math.round((Date.now() - date.getTime()) / 1000));
  if (diffSec < 5) return 'just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.round(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHours = Math.round(diffMin / 60);
  if (diffHours < 24) return `${diffHours}h ago`;
  return `${Math.round(diffHours / 24)}d ago`;
}

function formatUtcDate(dateString, formatter) {
  const date = new Date(`${dateString}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return dateString;
  return formatter.format(date);
}

function DailyLineChart({ data }) {
  const [activeIndex, setActiveIndex] = useState(null);

  if (!data?.length) {
    return (
      <p className="py-10 text-center text-sm text-muted-foreground">
        No page views recorded for this range yet.
      </p>
    );
  }

  const width = 720;
  const height = 220;
  const padLeft = 40;
  const padRight = 16;
  const padTop = 14;
  const padBottom = 30;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const maxCount = Math.max(1, ...data.map((d) => d.count));
  const yTicks = [0, Math.ceil(maxCount / 2), maxCount];

  const points = data.map((point, index) => {
    const x = data.length === 1
      ? padLeft + plotW / 2
      : padLeft + (index / (data.length - 1)) * plotW;
    const y = padTop + plotH - (point.count / maxCount) * plotH;
    return { ...point, x, y, index };
  });

  const polyline = points.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');

  const xTickIndices = new Set([0, data.length - 1]);
  if (data.length >= 4) {
    xTickIndices.add(Math.floor((data.length - 1) / 3));
    xTickIndices.add(Math.floor(((data.length - 1) * 2) / 3));
  } else if (data.length === 3) {
    xTickIndices.add(1);
  }

  const activePoint = activeIndex !== null ? points[activeIndex] : null;

  return (
    <div className="space-y-2">
      <div className="flex min-h-5 items-center justify-between text-xs text-muted-foreground">
        <span>
          {activePoint
            ? `${formatUtcDate(activePoint.date, tooltipDateFormatter)}: ${numberFormatter.format(activePoint.count)} ${activePoint.count === 1 ? 'view' : 'views'}`
            : 'Hover or focus a point to inspect a day'}
        </span>
        <span className={`${mono} tabular-nums`}>
          Peak {numberFormatter.format(maxCount)}
        </span>
      </div>
      <div className="w-full overflow-x-auto">
        <svg
          role="img"
          aria-label="Pageviews per day"
          viewBox={`0 0 ${width} ${height}`}
          className="h-52 w-full min-w-[320px] select-none"
          onMouseLeave={() => setActiveIndex(null)}
        >
          {yTicks.map((tick) => {
            const y = padTop + plotH - (tick / maxCount) * plotH;
            return (
              <g key={tick}>
                <line
                  x1={padLeft}
                  y1={y}
                  x2={width - padRight}
                  y2={y}
                  stroke="var(--border-subtle)"
                  strokeDasharray={tick === 0 ? undefined : '3 3'}
                />
                <text
                  x={padLeft - 8}
                  y={y + 4}
                  textAnchor="end"
                  fill="var(--text-tertiary)"
                  fontSize="11"
                  fontFamily="var(--font-mono)"
                >
                  {tick}
                </text>
              </g>
            );
          })}

          {points.length > 1 && (
            <polyline
              fill="none"
              stroke="var(--accent-moss)"
              strokeWidth="2"
              points={polyline}
            />
          )}

          {points.map((point) => {
            const isSelected = activeIndex === point.index;
            const markSize = isSelected ? 8 : 5;
            return (
              <g key={point.date}>
                <rect
                  x={point.x - markSize / 2}
                  y={point.y - markSize / 2}
                  width={markSize}
                  height={markSize}
                  fill={isSelected ? 'var(--accent-moss-deep)' : 'var(--accent-moss)'}
                />
                <rect
                  x={point.x - 10}
                  y={padTop}
                  width={20}
                  height={plotH}
                  fill="transparent"
                  tabIndex={0}
                  role="button"
                  aria-label={`${formatUtcDate(point.date, tooltipDateFormatter)}: ${point.count} views`}
                  onMouseEnter={() => setActiveIndex(point.index)}
                  onFocus={() => setActiveIndex(point.index)}
                  onBlur={() => setActiveIndex(null)}
                />
              </g>
            );
          })}

          {[...xTickIndices].sort((a, b) => a - b).map((idx) => {
            const point = points[idx];
            if (!point) return null;
            return (
              <text
                key={point.date}
                x={point.x}
                y={height - 8}
                textAnchor={idx === 0 ? 'start' : idx === data.length - 1 ? 'end' : 'middle'}
                fill="var(--text-tertiary)"
                fontSize="11"
                fontFamily="var(--font-mono)"
              >
                {formatUtcDate(point.date, axisDateFormatter)}
              </text>
            );
          })}
        </svg>
      </div>
    </div>
  );
}

function BreakdownList({ items, emptyMessage, onSelect, selectedKey, barColor = 'var(--accent-clay)' }) {
  if (!items?.length) {
    return <p className="py-6 text-sm text-muted-foreground">{emptyMessage}</p>;
  }

  const maxCount = Math.max(1, ...items.map((item) => item.count));

  return (
    <ul className="divide-y divide-border border-t border-border">
      {items.map((item) => {
        const widthPct = Math.max(2, Math.round((item.count / maxCount) * 100));
        const isSelected = selectedKey === item.key;
        const rowContent = (
          <>
            <div className="flex min-w-0 flex-1 items-center gap-3">
              <span className="min-w-0 truncate text-sm text-foreground">{item.key}</span>
              <div className="hidden h-2 flex-1 overflow-hidden rounded-xs bg-muted sm:block" aria-hidden="true">
                <div className="h-full" style={{ width: `${widthPct}%`, backgroundColor: barColor }} />
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <span className={`${mono} text-sm tabular-nums text-foreground`}>
                {numberFormatter.format(item.count)}
              </span>
              {onSelect && (
                <ChevronRight aria-hidden="true" className="size-4 text-muted-foreground" />
              )}
            </div>
          </>
        );

        return (
          <li key={item.key}>
            {onSelect ? (
              <button
                type="button"
                onClick={() => onSelect(item.key)}
                aria-pressed={isSelected}
                className={`flex min-h-11 w-full items-center justify-between gap-4 px-2 py-2 text-left transition-colors duration-[var(--duration-fast)] [@media(hover:hover)]:hover:bg-muted/60 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring ${isSelected ? 'bg-muted/70' : ''}`}
              >
                {rowContent}
              </button>
            ) : (
              <div className="flex min-h-10 items-center justify-between gap-4 px-2 py-2">
                {rowContent}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function TrafficSkeleton() {
  return (
    <div aria-busy="true" role="status" aria-label="Loading traffic metrics" className="space-y-8">
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        {[0, 1, 2, 3].map((idx) => (
          <div key={idx} className="space-y-2 border-t border-border pt-3">
            <div className="h-3.5 w-20 rounded bg-muted/60" />
            <div className="h-8 w-16 rounded bg-muted/60" />
          </div>
        ))}
      </div>
      <div className="h-52 w-full rounded-md bg-muted/40" />
      <div className="space-y-2">
        <div className="h-10 w-full rounded bg-muted/50" />
        <div className="h-10 w-full rounded bg-muted/50" />
      </div>
    </div>
  );
}

export default function TrafficPanel({ token, days, app, label, onFilterChange, onAuthError }) {
  const [summary, setSummary] = useState(null);
  const [summaryLoading, setSummaryLoading] = useState(true);
  const [summaryError, setSummaryError] = useState('');
  const [reloadCount, setReloadCount] = useState(0);

  const [appBreakdown, setAppBreakdown] = useState(null);
  const [labelBreakdown, setLabelBreakdown] = useState(null);

  const [events, setEvents] = useState(null);
  const [eventsTotal, setEventsTotal] = useState(0);
  const [eventsOffset, setEventsOffset] = useState(0);
  const [eventsError, setEventsError] = useState('');
  const [excludeSelf, setExcludeSelf] = useState(false);

  const [users, setUsers] = useState(null);
  const [usersError, setUsersError] = useState('');
  const [showAllUsers, setShowAllUsers] = useState(false);

  const [jobs, setJobs] = useState([]);
  const [jobsError, setJobsError] = useState('');
  const [jobToRun, setJobToRun] = useState(null);
  const [triggeringJob, setTriggeringJob] = useState('');
  const [jobLogs, setJobLogs] = useState(null);
  const [loadingLogs, setLoadingLogs] = useState('');

  useEffect(() => {
    setEventsOffset(0);
  }, [days, app, label, excludeSelf]);

  const handlePossibleAuthError = useCallback((error) => {
    if (error?.status === 403) {
      onAuthError({ status: 403, message: error.detail || '' });
      return true;
    }
    return false;
  }, [onAuthError]);

  const formatPanelError = useCallback((error, fallback) => {
    if (error?.status === 401) {
      return 'Traffic analytics rejected authentication (401). Analytics may be disabled on the backend.';
    }
    return error?.detail || fallback;
  }, []);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    fetchAdminBreakdown(token, { days, signal: controller.signal })
      .then((data) => { if (active) setAppBreakdown(data); })
      .catch((error) => {
        if (!active || error?.name === 'AbortError') return;
        if (!handlePossibleAuthError(error)) {
          setSummaryError(formatPanelError(error, 'Could not load app breakdown.'));
        }
      });
    return () => { active = false; controller.abort(); };
  }, [token, days, reloadCount, handlePossibleAuthError, formatPanelError]);

  useEffect(() => {
    if (!app) {
      setLabelBreakdown(null);
      return undefined;
    }
    let active = true;
    const controller = new AbortController();
    fetchAdminBreakdown(token, { days, app, signal: controller.signal })
      .then((data) => { if (active) setLabelBreakdown(data); })
      .catch((error) => {
        if (!active || error?.name === 'AbortError') return;
        if (!handlePossibleAuthError(error)) {
          setSummaryError(error?.detail || 'Could not load label breakdown.');
        }
      });
    return () => { active = false; controller.abort(); };
  }, [token, days, app, handlePossibleAuthError]);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    setSummaryLoading((prev) => prev || !summary);
    setSummaryError('');
    fetchAdminSummary(token, { days, app, label, signal: controller.signal })
      .then((data) => {
        if (active) {
          setSummary(data);
          setSummaryLoading(false);
        }
      })
      .catch((error) => {
        if (!active || error?.name === 'AbortError') return;
        setSummaryLoading(false);
        if (!handlePossibleAuthError(error)) {
          setSummaryError(formatPanelError(error, 'Could not load traffic summary.'));
        }
      });
    return () => { active = false; controller.abort(); };
  }, [token, days, app, label, reloadCount, handlePossibleAuthError, formatPanelError]);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    setEventsError('');
    fetchAdminEvents(token, {
      days,
      app,
      label,
      limit: EVENTS_PAGE_SIZE,
      offset: eventsOffset,
      excludeSelf,
      signal: controller.signal,
    })
      .then((data) => {
        if (active) {
          setEvents(data.events || []);
          setEventsTotal(data.total || 0);
        }
      })
      .catch((error) => {
        if (!active || error?.name === 'AbortError') return;
        if (!handlePossibleAuthError(error)) {
          setEventsError(formatPanelError(error, 'Could not load recent events.'));
        }
      });
    return () => { active = false; controller.abort(); };
  }, [token, days, app, label, eventsOffset, excludeSelf, reloadCount, handlePossibleAuthError, formatPanelError]);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    setUsersError('');
    fetchAdminUsers(token, { signal: controller.signal })
      .then((data) => { if (active) setUsers(data.users || []); })
      .catch((error) => {
        if (!active || error?.name === 'AbortError') return;
        if (!handlePossibleAuthError(error)) {
          setUsersError(formatPanelError(error, 'Could not load users.'));
        }
      });
    return () => { active = false; controller.abort(); };
  }, [token, reloadCount, handlePossibleAuthError, formatPanelError]);

  useEffect(() => {
    let active = true;
    let controller;

    const loadJobs = async () => {
      controller?.abort();
      controller = new AbortController();
      try {
        const data = await fetchAdminJobs(token, { signal: controller.signal });
        if (active) {
          setJobs(data.jobs || []);
          setJobsError('');
        }
      } catch (error) {
        if (!active || error?.name === 'AbortError') return;
        if (error?.status === 404) {
          setJobs([]);
          return;
        }
        if (!handlePossibleAuthError(error)) {
          setJobsError(error?.detail || 'Could not load remote jobs.');
        }
      }
    };

    loadJobs();
    const interval = window.setInterval(loadJobs, JOBS_POLL_INTERVAL_MS);
    return () => {
      active = false;
      controller?.abort();
      window.clearInterval(interval);
    };
  }, [token, handlePossibleAuthError]);

  const appItems = useMemo(() => ([
    { value: ALL_VALUE, label: 'All apps' },
    ...(appBreakdown?.items || []).map((item) => ({
      value: item.key,
      label: `${item.key} (${numberFormatter.format(item.count)})`,
    })),
  ]), [appBreakdown]);

  const labelItems = useMemo(() => ([
    { value: ALL_VALUE, label: 'All labels' },
    ...(labelBreakdown?.items || []).map((item) => ({
      value: item.key,
      label: `${item.key} (${numberFormatter.format(item.count)})`,
    })),
  ]), [labelBreakdown]);

  const topSearches = useMemo(
    () => (summary?.top_searches || []).slice(0, 10).map((item) => ({ key: item.term, count: item.count })),
    [summary],
  );

  const visibleUsers = useMemo(() => {
    if (!users) return [];
    return showAllUsers ? users : users.slice(0, INITIAL_USERS_LIMIT);
  }, [users, showAllUsers]);

  async function confirmRunJob() {
    if (!jobToRun) return;
    setTriggeringJob(jobToRun.name);
    setJobsError('');
    setJobLogs(null);
    try {
      await runAdminJob(token, jobToRun.name);
      toast.success(`Started ${jobToRun.label}.`);
      setJobToRun(null);
    } catch (error) {
      setJobsError(error?.detail || 'Could not start remote job.');
      setJobToRun(null);
    } finally {
      setTriggeringJob('');
    }
  }

  async function toggleJobLogs(job) {
    const lastRun = job.last_run;
    if (!lastRun?.logs_path) return;
    if (jobLogs?.run_id === lastRun.run_id) {
      setJobLogs(null);
      return;
    }
    setLoadingLogs(lastRun.run_id);
    setJobsError('');
    try {
      const data = await fetchAdminJobLogs(token, lastRun.logs_path);
      setJobLogs(data);
    } catch (error) {
      setJobsError(error?.detail || 'Could not load job logs.');
    } finally {
      setLoadingLogs('');
    }
  }

  const hasPrevEvents = eventsOffset > 0;
  const hasNextEvents = eventsOffset + EVENTS_PAGE_SIZE < eventsTotal;

  return (
    <div className="space-y-10">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <h1 className={`${heading} text-4xl sm:text-5xl`}>Traffic</h1>
        <div className="flex flex-wrap items-end gap-3">
          <Field className="grid gap-1">
            <FieldLabel className="text-xs font-medium text-muted-foreground">App</FieldLabel>
            <Select
              items={appItems}
              value={app || ALL_VALUE}
              onValueChange={(next) => onFilterChange({
                app: next === ALL_VALUE ? '' : next,
                label: '',
              })}
            >
              <SelectTrigger className="w-44">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {appItems.map((item) => (
                  <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>

          {app && (
            <Field className="grid gap-1">
              <FieldLabel className="text-xs font-medium text-muted-foreground">Label</FieldLabel>
              <Select
                items={labelItems}
                value={label || ALL_VALUE}
                onValueChange={(next) => onFilterChange({
                  label: next === ALL_VALUE ? '' : next,
                })}
              >
                <SelectTrigger className="w-44">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {labelItems.map((item) => (
                    <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          )}

          <Field className="grid gap-1">
            <FieldLabel className="text-xs font-medium text-muted-foreground">Range</FieldLabel>
            <Select
              items={RANGE_OPTIONS}
              value={days}
              onValueChange={(next) => onFilterChange({ days: next })}
            >
              <SelectTrigger className="w-40">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {RANGE_OPTIONS.map((option) => (
                  <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
        </div>
      </div>

      {summaryError && (
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
          <p role="alert" className="text-sm text-[color:var(--danger-text)]">{summaryError}</p>
          <Button type="button" variant="outline" size="sm" onClick={() => setReloadCount((c) => c + 1)}>
            Try again
          </Button>
        </div>
      )}

      {summaryLoading && !summary ? (
        <TrafficSkeleton />
      ) : (
        <>
          {summary && (
            <section aria-label="Summary metrics" className="grid grid-cols-2 gap-6 sm:grid-cols-4">
              {[
                { label: `Pageviews (${days}d)`, value: summary.total_pageviews },
                { label: 'Unique sessions', value: summary.unique_sessions },
                { label: 'Unique users', value: summary.unique_users },
                { label: `Searches (${days}d)`, value: summary.total_searches },
              ].map((stat) => (
                <div key={stat.label} className="border-t border-border pt-3">
                  <div className="text-xs font-medium text-muted-foreground">{stat.label}</div>
                  <div className={`${heading} mt-1 text-3xl tabular-nums text-foreground`}>
                    {numberFormatter.format(stat.value ?? 0)}
                  </div>
                </div>
              ))}
            </section>
          )}

          <section aria-labelledby="daily-views-heading" className="space-y-3 border-t border-border pt-6">
            <h2 id="daily-views-heading" className={`${heading} text-2xl`}>
              Pageviews per day
            </h2>
            <DailyLineChart data={summary?.pageviews_per_day || []} />
          </section>

          {!app ? (
            <section aria-labelledby="views-by-app-heading" className="space-y-3 border-t border-border pt-6">
              <h2 id="views-by-app-heading" className={`${heading} text-2xl`}>
                Views by app
              </h2>
              <BreakdownList
                items={appBreakdown?.items || []}
                emptyMessage="No page views recorded for this range yet."
                onSelect={(selectedApp) => onFilterChange({ app: selectedApp, label: '' })}
              />
            </section>
          ) : (
            <section aria-labelledby="views-by-label-heading" className="space-y-3 border-t border-border pt-6">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 id="views-by-label-heading" className={`${heading} text-2xl`}>
                  Views in {app}
                </h2>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => onFilterChange({ app: '', label: '' })}
                >
                  All apps
                </Button>
              </div>
              <BreakdownList
                items={labelBreakdown?.items || []}
                emptyMessage="No page views recorded for this app yet."
                selectedKey={label}
                onSelect={(selectedLabel) => onFilterChange({
                  label: selectedLabel === label ? '' : selectedLabel,
                })}
              />
            </section>
          )}

          {topSearches.length > 0 && (
            <section aria-labelledby="top-searches-heading" className="space-y-3 border-t border-border pt-6">
              <h2 id="top-searches-heading" className={`${heading} text-2xl`}>
                Top searches
              </h2>
              <BreakdownList
                items={topSearches}
                emptyMessage="No searches recorded for this range yet."
                barColor="var(--accent-sky)"
              />
            </section>
          )}
        </>
      )}

      {jobs.length > 0 && (
        <section aria-labelledby="remote-jobs-heading" className="space-y-3 border-t border-border pt-6">
          <h2 id="remote-jobs-heading" className={`${heading} text-2xl`}>Remote jobs</h2>
          {jobsError && (
            <p role="alert" className="text-sm text-[color:var(--danger-text)]">{jobsError}</p>
          )}
          <ul className="divide-y divide-border border-t border-border">
            {jobs.map((job) => {
              const isRunning = job.status === 'queued' || job.status === 'running';
              const lastRun = job.last_run;
              const finishedAgo = lastRun?.finished_at ? relativeTime(lastRun.finished_at) : '';
              return (
                <li key={job.name} className="space-y-3 py-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium text-foreground">{job.label}</span>
                        {lastRun?.status === 'failed' && <Badge variant="destructive">Failed</Badge>}
                        {isRunning && <Badge variant="secondary">Running</Badge>}
                      </div>
                      <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
                        <span>{lastRun ? `Last run ${lastRun.status}` : 'Never run'}</span>
                        {finishedAgo && <span className={mono}>{finishedAgo}</span>}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      {lastRun && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={loadingLogs === lastRun.run_id}
                          onClick={() => toggleJobLogs(job)}
                        >
                          {loadingLogs === lastRun.run_id
                            ? 'Loading…'
                            : jobLogs?.run_id === lastRun.run_id ? 'Hide logs' : 'View logs'}
                        </Button>
                      )}
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={isRunning || triggeringJob === job.name}
                        onClick={() => setJobToRun(job)}
                      >
                        {isRunning || triggeringJob === job.name ? 'Running…' : 'Run now'}
                      </Button>
                    </div>
                  </div>
                  {jobLogs && lastRun && jobLogs.run_id === lastRun.run_id && (
                    <pre className={`${mono} max-h-64 overflow-auto rounded-md bg-muted p-3 text-xs whitespace-pre-wrap break-words text-foreground`}>
                      {jobLogs.logs || 'No output captured.'}
                    </pre>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}

      <section aria-labelledby="recent-events-heading" className="space-y-4 border-t border-border pt-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="recent-events-heading" className={`${heading} text-2xl`}>Recent events</h2>
          <label className="inline-flex cursor-pointer items-center gap-2 text-sm text-foreground">
            <Checkbox
              checked={excludeSelf}
              onCheckedChange={(next) => setExcludeSelf(Boolean(next))}
            />
            Exclude events from me
          </label>
        </div>

        {eventsError && eventsError !== summaryError && (
          <p role="alert" className="text-sm text-[color:var(--danger-text)]">{eventsError}</p>
        )}

        {!events ? (
          <p role="status" className="py-6 text-sm text-muted-foreground">Loading events…</p>
        ) : events.length === 0 ? (
          <p className="py-6 text-sm text-muted-foreground">No events for this filter yet.</p>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-sm">
                <thead>
                  <tr className="border-b border-border text-xs font-medium text-muted-foreground">
                    <th className="py-2 pr-4 font-medium">Time</th>
                    <th className="py-2 pr-4 font-medium">App</th>
                    <th className="py-2 pr-4 font-medium">Label</th>
                    <th className="py-2 font-medium">Who</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {events.map((event) => (
                    <tr key={event.id}>
                      <td className={`${mono} py-2.5 pr-4 text-xs whitespace-nowrap tabular-nums text-muted-foreground`}>
                        {formatCompactDateTime(event.created_at)}
                      </td>
                      <td className="py-2.5 pr-4 text-foreground">{event.app}</td>
                      <td className="py-2.5 pr-4 text-foreground">{event.label || '—'}</td>
                      <td className="py-2.5 text-muted-foreground">{event.email || 'anonymous'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="flex items-center justify-between gap-3 pt-1 text-xs text-muted-foreground">
              <span className={`${mono} tabular-nums`}>{numberFormatter.format(eventsTotal)} total</span>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={!hasPrevEvents}
                  onClick={() => setEventsOffset((prev) => Math.max(0, prev - EVENTS_PAGE_SIZE))}
                >
                  Previous
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={!hasNextEvents}
                  onClick={() => setEventsOffset((prev) => prev + EVENTS_PAGE_SIZE)}
                >
                  Next
                </Button>
              </div>
            </div>
          </>
        )}
      </section>

      <section aria-labelledby="users-heading" className="space-y-4 border-t border-border pt-6">
        <h2 id="users-heading" className={`${heading} text-2xl`}>Users</h2>
        {usersError && usersError !== summaryError && (
          <p role="alert" className="text-sm text-[color:var(--danger-text)]">{usersError}</p>
        )}
        {!users ? (
          <p role="status" className="py-6 text-sm text-muted-foreground">Loading users…</p>
        ) : users.length === 0 ? (
          <p className="py-6 text-sm text-muted-foreground">No users yet.</p>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-sm">
                <thead>
                  <tr className="border-b border-border text-xs font-medium text-muted-foreground">
                    <th className="py-2 pr-4 font-medium">Name</th>
                    <th className="py-2 pr-4 font-medium">Email</th>
                    <th className="py-2 font-medium">Created</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {visibleUsers.map((account) => (
                    <tr key={account.user_id}>
                      <td className="py-2.5 pr-4 text-foreground">{account.display_name || '—'}</td>
                      <td className="py-2.5 pr-4 text-foreground">{account.email || '—'}</td>
                      <td className={`${mono} py-2.5 text-xs whitespace-nowrap tabular-nums text-muted-foreground`}>
                        {account.created_at ? rowDateFormatter.format(new Date(account.created_at)) : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {users.length > INITIAL_USERS_LIMIT && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setShowAllUsers((prev) => !prev)}
              >
                {showAllUsers ? 'Show fewer' : `Show more (${users.length - INITIAL_USERS_LIMIT})`}
              </Button>
            )}
          </>
        )}
      </section>

      {jobToRun && (
        <AlertDialog
          defaultOpen
          container={document.getElementById('admin-app')}
          dismissible={!triggeringJob}
          onOpenChange={(open) => { if (!open) setJobToRun(null); }}
        >
          <AlertDialogContent initialFocus="#admin-cancel-job">
            <AlertDialogTitle>Run {jobToRun.label}?</AlertDialogTitle>
            <AlertDialogDescription>
              {jobToRun.description || 'This job runs in the background against production data.'}
            </AlertDialogDescription>
            <AlertDialogFooter>
              <AlertDialogCancel id="admin-cancel-job" disabled={Boolean(triggeringJob)}>
                Cancel
              </AlertDialogCancel>
              <AlertDialogAction disabled={Boolean(triggeringJob)} onClick={confirmRunJob}>
                Run job
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </div>
  );
}
