import { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Loader2, XCircle } from 'lucide-react';
import { fetchHealthStatus } from './api';

const HEALTH_POLL_INTERVAL_MS = 30000;

function relativeTime(date) {
  if (!date) return 'never';
  const diffSec = Math.max(0, Math.round((Date.now() - date.getTime()) / 1000));
  if (diffSec < 5) return 'just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.round(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  return `${Math.round(diffMin / 60)}h ago`;
}

function formatUptime(seconds) {
  if (seconds == null || Number.isNaN(Number(seconds))) return '';
  const total = Math.round(Number(seconds));
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m ${total % 60}s`;
  return `${total}s`;
}

function useHealth(path, enabled) {
  const [result, setResult] = useState({ state: 'loading', data: null, checkedAt: null });

  useEffect(() => {
    if (!enabled || !path) return undefined;
    let active = true;
    let controller;

    const load = async () => {
      controller?.abort();
      controller = new AbortController();
      try {
        const next = await fetchHealthStatus(path, { signal: controller.signal });
        if (active) setResult(next);
      } catch (error) {
        if (active && error?.name !== 'AbortError') {
          setResult({ state: 'error', data: null, checkedAt: new Date() });
        }
      }
    };

    load();
    const interval = window.setInterval(load, HEALTH_POLL_INTERVAL_MS);
    return () => {
      active = false;
      controller?.abort();
      window.clearInterval(interval);
    };
  }, [path, enabled]);

  return result;
}

function apiHealthTooltip({ state, data, checkedAt }) {
  if (state === 'loading') return 'API health: checking';
  if (state === 'error') return 'API health: unreachable';
  const parts = [`API: ${data?.status || 'unknown'}`];
  const uptime = formatUptime(data?.uptime_seconds);
  if (uptime) parts.push(`up ${uptime}`);
  parts.push(`checked ${relativeTime(checkedAt)}`);
  return parts.join(', ');
}

function tickrHealthTooltip({ state, data, checkedAt }) {
  if (state === 'loading') return 'Tickets health: checking';
  if (state === 'error') return 'Tickets health: unreachable';
  const parts = [`Tickets: ${data?.status || 'unknown'}`];
  if (data?.reason) parts.push(data.reason.replace(/_/g, ' '));
  if (typeof data?.event_fresh === 'boolean') {
    parts.push(`events ${data.event_fresh ? 'fresh' : 'stale'}`);
  }
  if (typeof data?.listing_fresh === 'boolean') {
    parts.push(`listings ${data.listing_fresh ? 'fresh' : 'stale'}`);
  }
  parts.push(`checked ${relativeTime(checkedAt)}`);
  return parts.join(', ');
}

const STATUS_META = {
  loading: {
    Icon: Loader2,
    iconClass: 'size-3.5 animate-spin motion-reduce:animate-none text-muted-foreground',
    textClass: 'text-muted-foreground',
    label: 'Checking',
  },
  ok: {
    Icon: CheckCircle2,
    iconClass: 'size-3.5 text-[color:var(--accent-text)]',
    textClass: 'text-[color:var(--accent-text)]',
    label: 'OK',
  },
  unhealthy: {
    Icon: AlertTriangle,
    iconClass: 'size-3.5 text-[color:var(--danger-text)]',
    textClass: 'text-[color:var(--danger-text)]',
    label: 'Unhealthy',
  },
  error: {
    Icon: XCircle,
    iconClass: 'size-3.5 text-[color:var(--danger-text)]',
    textClass: 'text-[color:var(--danger-text)]',
    label: 'Offline',
  },
};

function HealthItem({ name, status, tooltip }) {
  const { Icon, iconClass, textClass, label } = STATUS_META[status] || STATUS_META.loading;
  return (
    <span
      title={tooltip}
      aria-label={`${name} ${label}`}
      className="inline-flex items-center gap-1.5 text-xs"
    >
      <Icon aria-hidden="true" className={iconClass} />
      <span className="font-medium text-foreground">{name}</span>
      <span className={`font-(family-name:--font-mono) uppercase ${textClass}`}>{label}</span>
    </span>
  );
}

export default function HealthIndicators({ enabled = true }) {
  const api = useHealth('/health', enabled);
  const tickets = useHealth('/tickrhealth', enabled);

  return (
    <div role="group" aria-label="Service health" className="flex flex-wrap items-center gap-4">
      <HealthItem name="API" status={api.state} tooltip={apiHealthTooltip(api)} />
      <HealthItem name="Tickets" status={tickets.state} tooltip={tickrHealthTooltip(tickets)} />
    </div>
  );
}
