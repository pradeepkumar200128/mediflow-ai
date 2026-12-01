import React, { useMemo, useState } from 'react';
import {
  AlertOctagon,
  CheckCircle2,
  Clock,
  Eye,
  EyeOff,
  Lock,
  Phone,
  ShieldAlert,
  UserCheck,
} from 'lucide-react';
import { useApp } from '@/context/AppContext';
import { EmptyState, PageHeader } from '@/components/ui/PageHeader';
import { Badge } from '@/components/ui/Badge';
import { Modal } from '@/components/ui/Modal';
import { EmergencyEscalation } from '@/types/mediflow';

export const EscalationsPage: React.FC = () => {
  const {
    escalations,
    hasPhiAccess,
    setHasPhiAccess,
    operatorProfile,
    acknowledgeEscalation,
    resolveEscalation,
  } = useApp();

  const [tab, setTab] = useState<'active' | 'resolved'>('active');
  const [resolvingCase, setResolvingCase] = useState<EmergencyEscalation | null>(null);
  const [resolutionNotes, setResolutionNotes] = useState('');

  const activeCases = useMemo(
    () => escalations.filter((e) => e.handoffStatus !== 'Resolved'),
    [escalations]
  );
  const resolvedCases = useMemo(
    () => escalations.filter((e) => e.handoffStatus === 'Resolved'),
    [escalations]
  );

  const displayedCases = tab === 'active' ? activeCases : resolvedCases;

  const handleResolveSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!resolvingCase) return;
    resolveEscalation(
      resolvingCase.id,
      resolutionNotes.trim() || 'Clinical triage completed; patient routed safely.'
    );
    setResolvingCase(null);
    setResolutionNotes('');
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Emergency Escalation Centre"
        subtitle="High-visibility clinical safety dashboard for acute symptom triggers and warm staff handoffs."
        badge="Safety Engine Active"
        actions={
          <button
            type="button"
            onClick={() => setHasPhiAccess(!hasPhiAccess)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-canvas-surface px-3.5 py-2 text-xs font-semibold text-ink-primary transition-colors hover:bg-canvas-subtle"
          >
            {hasPhiAccess ? (
              <>
                <Eye className="h-3.5 w-3.5 text-[#159D98]" />
                PHI Contact Access: Authorized
              </>
            ) : (
              <>
                <EyeOff className="h-3.5 w-3.5 text-[#E8A23A]" />
                PHI Contact Access: Masked
              </>
            )}
          </button>
        }
      />

      {/* High-Visibility Safety Summary Banner */}
      <div
        className={`rounded-xl border p-4 ${
          activeCases.some((c) => c.severity === 'Critical')
            ? 'border-[#D94848] bg-red-50/80 dark:bg-[#D94848]/15'
            : 'border-line bg-canvas-surface'
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#D94848] text-white">
              <AlertOctagon className="h-5 w-5" />
            </div>
            <div>
              <p className="font-display text-sm font-bold text-ink-primary">
                {activeCases.length} Active Urgent Escalation{activeCases.length === 1 ? '' : 's'} ·{' '}
                {activeCases.filter((c) => c.handoffStatus === 'Active').length} Awaiting Acknowledgement
              </p>
              <p className="text-xs text-ink-secondary">
                Automated scheduling is suspended on escalated calls until a clinician claims or resolves the handoff.
              </p>
            </div>
          </div>

          <div className="flex rounded-lg border border-line bg-canvas-surface p-0.5">
            <button
              type="button"
              onClick={() => setTab('active')}
              className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
                tab === 'active'
                  ? 'bg-[#D94848] text-white'
                  : 'text-ink-secondary hover:text-ink-primary'
              }`}
            >
              Active ({activeCases.length})
            </button>
            <button
              type="button"
              onClick={() => setTab('resolved')}
              className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
                tab === 'resolved'
                  ? 'bg-[#142C45] text-white dark:bg-[#159D98]'
                  : 'text-ink-secondary hover:text-ink-primary'
              }`}
            >
              Resolved ({resolvedCases.length})
            </button>
          </div>
        </div>
      </div>

      {/* Escalation Cards */}
      {displayedCases.length === 0 ? (
        <EmptyState
          icon={ShieldAlert}
          title={tab === 'active' ? 'No active urgent escalations' : 'No resolved escalations'}
          description="All incoming clinical red-flag triggers appear here immediately."
        />
      ) : (
        <div className="space-y-4">
          {displayedCases.map((esc) => {
            const isCritical = esc.severity === 'Critical' && esc.handoffStatus !== 'Resolved';
            return (
              <div
                key={esc.id}
                className={`surface-card rounded-xl p-5 ${
                  isCritical ? 'border-l-4 border-l-[#D94848]' : ''
                }`}
              >
                <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
                  <div className="space-y-3 flex-1">
                    {/* Badges & Title */}
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge
                        variant={
                          esc.severity === 'Critical'
                            ? 'emergency'
                            : esc.severity === 'High'
                            ? 'amber'
                            : 'navy'
                        }
                        dot
                      >
                        {esc.severity} Severity
                      </Badge>
                      <Badge
                        variant={
                          esc.handoffStatus === 'Resolved'
                            ? 'teal'
                            : esc.handoffStatus === 'Active'
                            ? 'emergency'
                            : 'navy'
                        }
                      >
                        {esc.handoffStatus}
                      </Badge>
                      <span className="font-mono text-xs font-bold text-ink-secondary">
                        {esc.id.toUpperCase()} · {esc.callSessionId}
                      </span>
                    </div>

                    <div>
                      <h2 className="font-display text-base font-bold text-ink-primary">
                        {esc.reason}
                      </h2>
                      <p className="mt-1 text-xs font-medium text-ink-secondary">
                        Patient: <span className="font-bold text-ink-primary">{esc.patientName}</span>{' '}
                        ({esc.mrn}) · Department: {esc.department}
                      </p>
                    </div>

                    <p className="rounded-lg border border-line bg-canvas-subtle/40 p-3 text-xs leading-relaxed text-ink-primary">
                      {esc.callSummary}
                    </p>

                    {/* Trigger Keywords & Metadata */}
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[11px] font-semibold text-ink-secondary">
                        Safety Triggers:
                      </span>
                      {esc.triggerKeywords.map((kw) => (
                        <span
                          key={kw}
                          className="rounded border border-[#D94848]/30 bg-red-50 px-2 py-0.5 font-mono text-[10px] font-semibold text-[#B91C1C] dark:bg-[#D94848]/15 dark:text-red-300"
                        >
                          {kw}
                        </span>
                      ))}
                    </div>

                    {esc.resolutionNotes && (
                      <div className="rounded-lg border border-[#BDE5DF] bg-[#E7F5F2]/60 p-3 text-xs text-ink-primary dark:border-[#159D98]/30 dark:bg-[#159D98]/10">
                        <span className="font-bold">Resolution Note:</span> {esc.resolutionNotes}
                      </div>
                    )}
                  </div>

                  {/* Right Side: Contact (Permission-Gated), Staff, Timing & Actions */}
                  <div className="flex w-full flex-col justify-between gap-4 rounded-xl border border-line bg-canvas-subtle/35 p-4 lg:w-80 shrink-0">
                    <div className="space-y-2.5 text-xs">
                      <div className="flex items-center justify-between">
                        <span className="inline-flex items-center gap-1.5 text-ink-secondary">
                          <Clock className="h-3.5 w-3.5" />
                          Escalated At
                        </span>
                        <span className="font-mono font-semibold text-ink-primary">
                          {esc.escalatedAt.split(' ')[1]} ({esc.elapsedMinutes}m ago)
                        </span>
                      </div>

                      <div className="flex items-center justify-between">
                        <span className="inline-flex items-center gap-1.5 text-ink-secondary">
                          <UserCheck className="h-3.5 w-3.5" />
                          Assigned Staff
                        </span>
                        <span className="font-semibold text-ink-primary">{esc.assignedStaff}</span>
                      </div>

                      <div className="border-t border-line pt-2.5">
                        <div className="flex items-center justify-between">
                          <span className="inline-flex items-center gap-1.5 text-ink-secondary">
                            <Phone className="h-3.5 w-3.5" />
                            Patient Contact
                          </span>
                          {!hasPhiAccess && (
                            <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-[#E8A23A]">
                              <Lock className="h-3 w-3" />
                              Restricted
                            </span>
                          )}
                        </div>
                        <p className="mt-1 font-mono font-semibold text-ink-primary">
                          {hasPhiAccess ? esc.fullPhone : esc.maskedPhone}
                        </p>
                        <p className="font-mono text-[11px] text-ink-secondary">
                          {esc.maskedEmail}
                        </p>
                      </div>
                    </div>

                    {esc.handoffStatus !== 'Resolved' && (
                      <div className="flex flex-col gap-2 border-t border-line pt-3">
                        {esc.handoffStatus === 'Active' && (
                          <button
                            type="button"
                            onClick={() => acknowledgeEscalation(esc.id, operatorProfile.name)}
                            className="w-full rounded-lg bg-[#D94848] py-2 text-xs font-semibold text-white transition-colors hover:bg-red-700"
                          >
                            Acknowledge &amp; Claim Handoff
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setResolvingCase(esc)}
                          className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-[#142C45] py-2 text-xs font-semibold text-white transition-colors hover:bg-[#203D58]"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          Resolve Escalation
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Resolution Modal */}
      <Modal
        open={Boolean(resolvingCase)}
        onClose={() => setResolvingCase(null)}
        title="Resolve Emergency Escalation"
        subtitle={resolvingCase ? `${resolvingCase.patientName} (${resolvingCase.mrn})` : ''}
      >
        <form onSubmit={handleResolveSubmit} className="space-y-4 text-xs">
          <div>
            <label className="block font-semibold text-ink-primary">
              Clinical Handoff &amp; Resolution Summary *
            </label>
            <textarea
              required
              rows={3}
              value={resolutionNotes}
              onChange={(e) => setResolutionNotes(e.target.value)}
              placeholder="Document clinical triage outcome, callback completed, or ED diversion confirmation..."
              className="mt-1.5 w-full rounded-lg border border-line bg-canvas p-3 text-xs text-ink-primary focus:border-[#159D98] focus:outline-none"
            />
          </div>
          <div className="flex justify-end gap-2 border-t border-line pt-4">
            <button
              type="button"
              onClick={() => setResolvingCase(null)}
              className="rounded-lg border border-line px-4 py-2 text-xs font-semibold text-ink-primary hover:bg-canvas-subtle"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-lg bg-[#159D98] px-4 py-2 text-xs font-semibold text-white hover:bg-[#11837F]"
            >
              Confirm Resolution
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
};
