import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Bell, CheckCheck, ShieldAlert, CalendarCheck, Cpu, ArrowRight } from 'lucide-react';
import { useApp } from '@/context/AppContext';
import { EmptyState, PageHeader } from '@/components/ui/PageHeader';
import { Badge } from '@/components/ui/Badge';

export const NotificationsPage: React.FC = () => {
  const { notifications, markNotificationRead, markAllNotificationsRead } = useApp();
  const navigate = useNavigate();
  const [filter, setFilter] = useState<'all' | 'unread'>('all');

  const items = filter === 'unread' ? notifications.filter((n) => !n.read) : notifications;

  const getIcon = (type: string) => {
    if (type === 'emergency') return <ShieldAlert className="h-4 w-4 text-[#D94848]" />;
    if (type === 'appointment') return <CalendarCheck className="h-4 w-4 text-[#159D98]" />;
    return <Cpu className="h-4 w-4 text-[#203D58] dark:text-sky-400" />;
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Notifications Centre"
        subtitle="Real-time clinical escalation alerts, staff handoff acknowledgements, and system telemetry notices."
        actions={
          <button
            type="button"
            onClick={markAllNotificationsRead}
            className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-canvas-surface px-3.5 py-2 text-xs font-semibold text-ink-primary hover:bg-canvas-subtle"
          >
            <CheckCheck className="h-4 w-4 text-[#159D98]" />
            Mark All Read
          </button>
        }
      />

      <div className="flex gap-2">
        {(['all', 'unread'] as const).map((f) => (
          <button
            key={f}
            type="button"
            onClick={() => setFilter(f)}
            className={`rounded-lg border px-3.5 py-1.5 text-xs font-semibold capitalize ${
              filter === f
                ? 'border-[#142C45] bg-[#142C45] text-white dark:border-[#159D98] dark:bg-[#159D98]'
                : 'border-line bg-canvas-surface text-ink-secondary hover:text-ink-primary'
            }`}
          >
            {f}
          </button>
        ))}
      </div>

      {items.length === 0 ? (
        <EmptyState
          icon={Bell}
          title="All caught up"
          description="No unread notifications in your hospital command queue."
        />
      ) : (
        <div className="space-y-2.5">
          {items.map((n) => (
            <div
              key={n.id}
              className={`surface-card flex flex-wrap items-center justify-between gap-4 rounded-xl p-4 ${
                !n.read ? 'border-l-4 border-l-[#159D98]' : ''
              }`}
            >
              <div className="flex items-start gap-3">
                <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-canvas-subtle">
                  {getIcon(n.type)}
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <p className="text-sm font-bold text-ink-primary">{n.title}</p>
                    {!n.read && <Badge variant="teal">Unread</Badge>}
                  </div>
                  <p className="mt-1 text-xs text-ink-secondary">{n.description}</p>
                  <p className="mt-1 text-[11px] text-ink-muted">{n.timestamp}</p>
                </div>
              </div>

              <div className="flex items-center gap-2">
                {!n.read && (
                  <button
                    type="button"
                    onClick={() => markNotificationRead(n.id)}
                    className="rounded-lg border border-line px-3 py-1.5 text-xs font-semibold text-ink-secondary hover:bg-canvas-subtle hover:text-ink-primary"
                  >
                    Mark Read
                  </button>
                )}
                {n.route && (
                  <button
                    type="button"
                    onClick={() => {
                      markNotificationRead(n.id);
                      navigate(n.route!);
                    }}
                    className="inline-flex items-center gap-1 rounded-lg bg-[#142C45] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#203D58]"
                  >
                    Open
                    <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
