import React, { useState } from 'react';
import { Save, ShieldCheck, Server, Globe2 } from 'lucide-react';
import { useApp } from '@/context/AppContext';
import { PageHeader } from '@/components/ui/PageHeader';
import { Badge } from '@/components/ui/Badge';

export const SettingsPage: React.FC = () => {
  const { settings, updateSettings, theme, toggleTheme } = useApp();
  const [form, setForm] = useState(settings);

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    updateSettings(form);
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Platform & Hospital Settings"
        subtitle="Configure hospital identity, AI voice safety guardrails, theme preferences, and backend API endpoints."
        badge="API-Ready Architecture"
      />

      <form onSubmit={handleSave} className="space-y-6">
        <div className="grid gap-6 lg:grid-cols-2">
          {/* Facility & Language */}
          <div className="surface-card rounded-xl p-5 space-y-4 text-xs">
            <div className="flex items-center gap-2 border-b border-line pb-3">
              <Globe2 className="h-4 w-4 text-[#159D98]" />
              <h2 className="font-display text-sm font-bold text-ink-primary">
                Hospital Identity &amp; Localization
              </h2>
            </div>

            <div>
              <label className="block font-semibold text-ink-primary">Hospital Name</label>
              <input
                type="text"
                value={form.hospitalName}
                onChange={(e) => setForm({ ...form, hospitalName: e.target.value })}
                className="mt-1 h-9 w-full rounded-lg border border-line bg-canvas px-3 text-xs text-ink-primary focus:border-[#159D98] focus:outline-none"
              />
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className="block font-semibold text-ink-primary">Facility Code</label>
                <input
                  type="text"
                  value={form.facilityCode}
                  onChange={(e) => setForm({ ...form, facilityCode: e.target.value })}
                  className="mt-1 h-9 w-full rounded-lg border border-line bg-canvas px-3 font-mono text-xs text-ink-primary focus:border-[#159D98] focus:outline-none"
                />
              </div>
              <div>
                <label className="block font-semibold text-ink-primary">Timezone</label>
                <input
                  type="text"
                  value={form.timezone}
                  onChange={(e) => setForm({ ...form, timezone: e.target.value })}
                  className="mt-1 h-9 w-full rounded-lg border border-line bg-canvas px-3 text-xs text-ink-primary focus:border-[#159D98] focus:outline-none"
                />
              </div>
            </div>

            <div>
              <label className="block font-semibold text-ink-primary">Interface Theme</label>
              <div className="mt-1.5 flex items-center justify-between rounded-lg border border-line bg-canvas-subtle/40 px-3 py-2.5">
                <span className="text-ink-secondary">
                  Active Theme: <strong className="text-ink-primary capitalize">{theme}</strong>
                </span>
                <button
                  type="button"
                  onClick={toggleTheme}
                  className="rounded-md bg-[#142C45] px-3 py-1 text-[11px] font-semibold text-white hover:bg-[#203D58]"
                >
                  Switch to {theme === 'light' ? 'Dark' : 'Light'}
                </button>
              </div>
            </div>
          </div>

          {/* Safety Engine & Guardrails */}
          <div className="surface-card rounded-xl p-5 space-y-4 text-xs">
            <div className="flex items-center gap-2 border-b border-line pb-3">
              <ShieldCheck className="h-4 w-4 text-[#159D98]" />
              <h2 className="font-display text-sm font-bold text-ink-primary">
                Clinical Safety &amp; Verification Guardrails
              </h2>
            </div>

            <div>
              <label className="block font-semibold text-ink-primary">
                Emergency Auto-Escalation Threshold
              </label>
              <select
                value={form.autoEscalationThreshold}
                onChange={(e) =>
                  setForm({
                    ...form,
                    autoEscalationThreshold: e.target.value as
                      | 'Strict (Recommended)'
                      | 'Balanced',
                  })
                }
                className="mt-1 h-9 w-full rounded-lg border border-line bg-canvas px-3 text-xs text-ink-primary focus:border-[#159D98] focus:outline-none"
              >
                <option>Strict (Recommended)</option>
                <option>Balanced</option>
              </select>
            </div>

            <label className="flex cursor-pointer items-center justify-between rounded-lg border border-line p-3">
              <div>
                <p className="font-semibold text-ink-primary">Require DOB Verification</p>
                <p className="text-[11px] text-ink-secondary">
                  Enforce date-of-birth match before disclosing appointment or lab status.
                </p>
              </div>
              <input
                type="checkbox"
                checked={form.requireDobVerification}
                onChange={(e) => setForm({ ...form, requireDobVerification: e.target.checked })}
                className="h-4 w-4 accent-[#159D98]"
              />
            </label>

            <label className="flex cursor-pointer items-center justify-between rounded-lg border border-line p-3">
              <div>
                <p className="font-semibold text-ink-primary">PII Masking in Audit Logs</p>
                <p className="text-[11px] text-ink-secondary">
                  Automatically mask phone numbers and emails for non-privileged roles.
                </p>
              </div>
              <input
                type="checkbox"
                checked={form.piiMaskingInLogs}
                onChange={(e) => setForm({ ...form, piiMaskingInLogs: e.target.checked })}
                className="h-4 w-4 accent-[#159D98]"
              />
            </label>
          </div>
        </div>

        {/* Backend Integration Endpoints */}
        <div className="surface-card rounded-xl p-5 space-y-4 text-xs">
          <div className="flex items-center justify-between border-b border-line pb-3">
            <div className="flex items-center gap-2">
              <Server className="h-4 w-4 text-[#159D98]" />
              <h2 className="font-display text-sm font-bold text-ink-primary">
                Backend Integration Targets (No Secrets Stored in Client)
              </h2>
            </div>
            <Badge variant="teal">FastAPI + Gemini Live + Supabase</Badge>
          </div>

          <div className="grid gap-4 sm:grid-cols-3">
            <div>
              <label className="block font-semibold text-ink-primary">Python FastAPI Endpoint</label>
              <input
                type="text"
                value={form.fastApiEndpoint}
                onChange={(e) => setForm({ ...form, fastApiEndpoint: e.target.value })}
                className="mt-1 h-9 w-full rounded-lg border border-line bg-canvas px-3 font-mono text-[11px] text-ink-primary focus:border-[#159D98] focus:outline-none"
              />
            </div>
            <div>
              <label className="block font-semibold text-ink-primary">Supabase Project Ref</label>
              <input
                type="text"
                value={form.supabaseProjectRef}
                onChange={(e) => setForm({ ...form, supabaseProjectRef: e.target.value })}
                className="mt-1 h-9 w-full rounded-lg border border-line bg-canvas px-3 font-mono text-[11px] text-ink-primary focus:border-[#159D98] focus:outline-none"
              />
            </div>
            <div>
              <label className="block font-semibold text-ink-primary">Voice AI Profile</label>
              <input
                type="text"
                value={form.aiVoiceModel}
                onChange={(e) => setForm({ ...form, aiVoiceModel: e.target.value })}
                className="mt-1 h-9 w-full rounded-lg border border-line bg-canvas px-3 text-[11px] text-ink-primary focus:border-[#159D98] focus:outline-none"
              />
            </div>
          </div>
        </div>

        <div className="flex justify-end">
          <button
            type="submit"
            className="inline-flex items-center gap-2 rounded-lg bg-[#142C45] px-5 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-[#203D58]"
          >
            <Save className="h-4 w-4" />
            Save Platform Configuration
          </button>
        </div>
      </form>
    </div>
  );
};
