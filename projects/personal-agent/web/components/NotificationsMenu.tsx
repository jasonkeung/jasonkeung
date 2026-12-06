import { useEffect, useState } from 'react';
import { Badge } from '@jasonkeung/design-system/badge';
import { Button } from '@jasonkeung/design-system/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from '@jasonkeung/design-system/dialog';
import { Switch } from '@jasonkeung/design-system/switch';
import { Bell } from 'lucide-react';
import { threadUrl, type Notification } from '../../shared/domain.js';
import { errorMessage, type Client } from '../api.js';

type PushConfig = { enabled: boolean; publicKey?: string };
const time = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const supportsPush = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

function applicationServerKey(key: string) {
  const base64 = key.replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(base64), char => char.charCodeAt(0));
}

export function NotificationsMenu({ client, revision, navigate }: {
  client: Client; revision: number; navigate: (channel: string, thread?: string) => void;
}) {
  const [items, setItems] = useState<Notification[]>();
  const [config, setConfig] = useState<PushConfig>();
  const [open, setOpen] = useState(false);
  const [subscribed, setSubscribed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const unread = items?.filter(item => !item.readAt).length ?? 0;

  useEffect(() => {
    const controller = new AbortController();
    const signal = controller.signal;
    client.request<Notification[]>('/notifications', 'GET', undefined, signal).then(result => {
      if (!signal.aborted) setItems(result);
    }, failure => {
      if (!signal.aborted) setError(errorMessage(failure));
    });
    return () => controller.abort();
  }, [client, revision, reload]);

  useEffect(() => {
    if (!open || !supportsPush()) return;
    const controller = new AbortController();
    const signal = controller.signal;
    async function load() {
      const current = await client.request<PushConfig>('/push/config', 'GET', undefined, signal);
      if (signal.aborted) return;
      setConfig(current);
      if (current.enabled) {
        const registration = await navigator.serviceWorker.getRegistration();
        const subscription = await registration?.pushManager.getSubscription();
        if (!signal.aborted) setSubscribed(Boolean(subscription));
      }
    }
    void load().catch(failure => { if (!signal.aborted) setError(errorMessage(failure)); });
    return () => controller.abort();
  }, [client, open]);

  async function markRead(id?: string) {
    setError('');
    await client.request(id ? `/notifications/${encodeURIComponent(id)}/read` : '/notifications/read-all', 'POST');
    setItems(previous => previous?.map(item => item.readAt || id && item.id !== id
      ? item : { ...item, readAt: new Date().toISOString() }));
    setReload(value => value + 1);
  }

  async function changePush(enabled: boolean) {
    if (!config?.publicKey || busy) return;
    setBusy(true);
    setError('');
    try {
      if (enabled && await Notification.requestPermission() !== 'granted') throw new Error('Allow notifications in browser settings to receive push alerts.');
      const registration = await navigator.serviceWorker.getRegistration() ?? (enabled
        ? await navigator.serviceWorker.register('/sw.js') : undefined);
      const active = registration && (registration.active ? registration : await navigator.serviceWorker.ready);
      const existing = await active?.pushManager.getSubscription();
      if (enabled && active) {
        const subscription = existing ?? await active.pushManager.subscribe({
          userVisibleOnly: true, applicationServerKey: applicationServerKey(config.publicKey),
        });
        try {
          await client.request('/push/subscriptions', 'POST', subscription.toJSON());
        } catch (failure) {
          if (!existing) await subscription.unsubscribe().catch(() => {});
          throw failure;
        }
      } else if (existing) {
        await client.request('/push/subscriptions', 'DELETE', { endpoint: existing.endpoint });
        await existing.unsubscribe();
      }
      setSubscribed(enabled);
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  return <Dialog open={open} onOpenChange={next => { setOpen(next); if (next) setReload(value => value + 1); }}>
    <DialogTrigger render={<Button className="notifications-trigger" type="button" size="icon" variant="ghost"
      aria-label={unread ? `Notifications (${unread} unread)` : 'Notifications'} />}>
      <Bell aria-hidden="true" />{unread > 0 && <Badge className="notification-count" aria-hidden="true">{unread > 99 ? '99+' : unread}</Badge>}
    </DialogTrigger>
    <DialogContent className="notifications-panel">
      <DialogHeader className="notification-heading"><DialogTitle>Notifications</DialogTitle></DialogHeader>
      {(unread > 0 || config?.enabled) && <div className="notification-controls">
        {config?.enabled && <label className="widget-option">Push alerts
          <Switch className="notification-switch" checked={subscribed} disabled={busy} onCheckedChange={(checked: boolean) => void changePush(checked)} />
        </label>}
        {unread > 0 && <Button type="button" size="sm" variant="outline"
          onClick={() => void markRead().catch(failure => setError(errorMessage(failure)))}>Mark all read</Button>}
      </div>}
      {error && <p role="alert" className="widget-error">{error}</p>}
      {!items && !error && <p role="status">Loading notifications…</p>}
      {items?.length === 0 && <p className="notification-empty">You’re all caught up.</p>}
      {Boolean(items?.length) && <ul className="notification-list">{items?.map(item => <li key={item.id}>
        <a href={threadUrl(item.channelId, item.threadId)} data-unread={!item.readAt} onClick={event => {
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
          event.preventDefault();
          void (item.readAt ? Promise.resolve() : markRead(item.id)).then(() => {
            navigate(item.channelId, item.threadId);
            setOpen(false);
          }, failure => setError(errorMessage(failure)));
        }}>
          <div className="notification-meta"><strong>{item.title}</strong>{!item.readAt && <Badge>Unread</Badge>}</div>
          <p>{item.body}</p><time dateTime={item.createdAt}>{time.format(new Date(item.createdAt))}</time>
        </a>
      </li>)}</ul>}
    </DialogContent>
  </Dialog>;
}
