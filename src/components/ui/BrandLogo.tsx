import React from 'react';

interface BrandLogoProps {
  compact?: boolean;
  inverted?: boolean;
}

export const BrandLogo: React.FC<BrandLogoProps> = ({ compact = false, inverted = false }) => {
  return (
    <div className="flex items-center gap-2.5 select-none">
      <div className="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#142C45] text-white shadow-subtle ring-1 ring-white/10">
        <svg
          width="20"
          height="20"
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
          className="text-[#159D98]"
        >
          <path
            d="M12 3v18M3 12h18"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            opacity="0.35"
          />
          <path
            d="M4.5 12h3l2-5 3 10 2.5-7 1.5 2h3"
            stroke="#FFFFFF"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </div>
      {!compact && (
        <div className="flex flex-col leading-none">
          <span
            className={`font-display text-[15px] font-bold tracking-tight ${
              inverted ? 'text-white' : 'text-ink-primary'
            }`}
          >
            MediFlow <span className="text-[#159D98]">AI</span>
          </span>
          <span
            className={`mt-0.5 text-[10px] font-medium uppercase tracking-[0.1em] ${
              inverted ? 'text-slate-300' : 'text-ink-secondary'
            }`}
          >
            Clinical Reception
          </span>
        </div>
      )}
    </div>
  );
};
