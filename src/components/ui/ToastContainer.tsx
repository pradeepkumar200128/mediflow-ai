import React from 'react';
import { CheckCircle2, Info, AlertTriangle, AlertOctagon, X } from 'lucide-react';
import { useApp } from '@/context/AppContext';
import { Modal } from './Modal';

export const ToastContainer: React.FC = () => {
  const { toasts, dismissToast, confirmState, closeConfirm } = useApp();

  const iconMap = {
    success: <CheckCircle2 className="h-4 w-4 text-[#159D98]" />,
    info: <Info className="h-4 w-4 text-[#203D58] dark:text-sky-400" />,
    warning: <AlertTriangle className="h-4 w-4 text-[#E8A23A]" />,
    error: <AlertOctagon className="h-4 w-4 text-[#D94848]" />,
  };

  return (
    <>
      <div
        aria-live="polite"
        className="pointer-events-none fixed bottom-4 right-4 z-[60] flex w-full max-w-sm flex-col gap-2"
      >
        {toasts.map((toast) => (
          <div
            key={toast.id}
            className="pointer-events-auto flex items-start gap-3 rounded-xl border border-line bg-canvas-surface p-3.5 shadow-elevated"
          >
            <div className="mt-0.5 shrink-0">{iconMap[toast.variant]}</div>
            <div className="min-w-0 flex-1">
              <p className="text-xs font-semibold text-ink-primary">{toast.title}</p>
              {toast.description && (
                <p className="mt-0.5 text-xs text-ink-secondary">{toast.description}</p>
              )}
            </div>
            <button
              type="button"
              onClick={() => dismissToast(toast.id)}
              aria-label="Dismiss notification"
              className="rounded p-0.5 text-ink-muted hover:text-ink-primary"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        ))}
      </div>

      {confirmState && (
        <Modal
          open={Boolean(confirmState)}
          onClose={closeConfirm}
          title={confirmState.title}
          size="sm"
          footer={
            <>
              <button
                type="button"
                onClick={closeConfirm}
                className="rounded-lg border border-line bg-canvas-surface px-3.5 py-2 text-xs font-semibold text-ink-primary hover:bg-canvas-subtle"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  confirmState.onConfirm();
                  closeConfirm();
                }}
                className={`rounded-lg px-3.5 py-2 text-xs font-semibold text-white transition-colors ${
                  confirmState.variant === 'danger'
                    ? 'bg-[#D94848] hover:bg-red-700'
                    : 'bg-[#142C45] hover:bg-[#203D58]'
                }`}
              >
                {confirmState.confirmLabel || 'Confirm'}
              </button>
            </>
          }
        >
          <p className="text-sm leading-relaxed text-ink-secondary">
            {confirmState.description}
          </p>
        </Modal>
      )}
    </>
  );
};
