import React from 'react';
import { LucideIcon } from 'lucide-react';
import { Badge } from './Badge';

interface PageHeaderProps {
  title: string;
  subtitle: string;
  badge?: string;
  actions?: React.ReactNode;
}

export const PageHeader: React.FC<PageHeaderProps> = ({
  title,
  subtitle,
  badge = 'Synthetic Demo Data',
  actions,
}) => {
  return (
    <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <div>
        <div className="flex flex-wrap items-center gap-2.5">
          <h1 className="font-display text-xl font-bold text-ink-primary sm:text-2xl">
            {title}
          </h1>
          {badge && (
            <Badge variant="neutral" className="text-[10px] font-medium">
              {badge}
            </Badge>
          )}
        </div>
        <p className="mt-1 text-sm text-ink-secondary">{subtitle}</p>
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2.5">{actions}</div>}
    </div>
  );
};

interface EmptyStateProps {
  icon: LucideIcon;
  title: string;
  description: string;
  action?: React.ReactNode;
}

export const EmptyState: React.FC<EmptyStateProps> = ({
  icon: Icon,
  title,
  description,
  action,
}) => {
  return (
    <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-line-strong bg-canvas-surface/60 px-6 py-12 text-center">
      <div className="flex h-11 w-11 items-center justify-center rounded-lg bg-canvas-subtle text-ink-secondary">
        <Icon className="h-5 w-5" />
      </div>
      <h3 className="mt-3 font-display text-sm font-semibold text-ink-primary">{title}</h3>
      <p className="mt-1 max-w-sm text-xs text-ink-secondary">{description}</p>
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
};
