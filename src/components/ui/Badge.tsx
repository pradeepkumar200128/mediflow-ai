import React from 'react';

export type BadgeVariant = 'teal' | 'navy' | 'neutral' | 'amber' | 'emergency' | 'success';

interface BadgeProps {
  children: React.ReactNode;
  variant?: BadgeVariant;
  dot?: boolean;
  className?: string;
}

const VARIANT_CLASSES: Record<BadgeVariant, string> = {
  teal: 'bg-[#E7F5F2] text-[#0E7470] border-[#BDE5DF] dark:bg-[#159D98]/15 dark:text-[#5EEAD4] dark:border-[#159D98]/30',
  success: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/30',
  navy: 'bg-[#142C45]/8 text-[#142C45] border-[#142C45]/15 dark:bg-[#203D58]/50 dark:text-slate-200 dark:border-slate-600',
  neutral: 'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700',
  amber: 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-[#E8A23A]/15 dark:text-[#FCD34D] dark:border-[#E8A23A]/30',
  emergency: 'bg-red-50 text-[#B91C1C] border-red-200 dark:bg-[#D94848]/20 dark:text-[#FCA5A5] dark:border-[#D94848]/40',
};

const DOT_CLASSES: Record<BadgeVariant, string> = {
  teal: 'bg-[#159D98]',
  success: 'bg-emerald-500',
  navy: 'bg-[#142C45] dark:bg-slate-300',
  neutral: 'bg-slate-400',
  amber: 'bg-[#E8A23A]',
  emergency: 'bg-[#D94848]',
};

export const Badge: React.FC<BadgeProps> = ({
  children,
  variant = 'neutral',
  dot = false,
  className = '',
}) => {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-[11px] font-semibold tracking-tight whitespace-nowrap ${VARIANT_CLASSES[variant]} ${className}`}
    >
      {dot && <span className={`h-1.5 w-1.5 rounded-full ${DOT_CLASSES[variant]}`} />}
      {children}
    </span>
  );
};
