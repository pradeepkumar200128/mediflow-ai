import React, { useEffect, useMemo, useState } from 'react';
import {
  Calendar,
  CheckCircle2,
  ClipboardList,
  Edit3,
  Globe2,
  Mail,
  MapPin,
  MessageSquareText,
  Phone,
  Search,
  ShieldCheck,
  UserPlus,
  Users,
} from 'lucide-react';
import { useApp } from '@/context/AppContext';
import { EmptyState, PageHeader } from '@/components/ui/PageHeader';
import { Badge } from '@/components/ui/Badge';
import { Modal } from '@/components/ui/Modal';
import { ConversationSummaryRecord, Patient, VerificationStatus } from '@/types/mediflow';
import { mediflowApi } from '@/services/api';

export const PatientsPage: React.FC = () => {
  const { patients, appointments, journeys, registerPatient, updatePatient, verifyPatient } = useApp();
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'All' | VerificationStatus>('All');
  const [selectedPatientId, setSelectedPatientId] = useState<string>(patients[0]?.id || '');
  const [activeProfileTab, setActiveProfileTab] = useState<
    'overview' | 'appointments' | 'conversations' | 'journey' | 'followups'
  >('overview');
  const [registerOpen, setRegisterOpen] = useState(false);
  const [editingPatient, setEditingPatient] = useState<Patient | null>(null);

  const [formState, setFormState] = useState({
    fullName: '',
    dateOfBirth: '1988-05-15',
    gender: 'Female' as Patient['gender'],
    phone: '',
    email: '',
    address: '',
    preferredLanguage: 'English',
    insuranceProvider: 'Blue Shield PPO',
    insuranceMemberId: '',
    verificationStatus: 'Pending Verification' as VerificationStatus,
    emergencyContact: '',
    primaryDepartment: 'Internal Medicine',
  });

  const filteredPatients = useMemo(() => {
    const q = search.trim().toLowerCase();
    return patients.filter((p) => {
      const matchesStatus =
        statusFilter === 'All' || p.verificationStatus === statusFilter;
      const matchesQuery =
        !q ||
        p.fullName.toLowerCase().includes(q) ||
        p.mrn.toLowerCase().includes(q) ||
        p.phone.toLowerCase().includes(q) ||
        p.primaryDepartment.toLowerCase().includes(q);
      return matchesStatus && matchesQuery;
    });
  }, [patients, search, statusFilter]);

  const selectedPatient = useMemo(
    () => patients.find((p) => p.id === selectedPatientId) || filteredPatients[0] || null,
    [patients, selectedPatientId, filteredPatients]
  );

  const [liveConversations, setLiveConversations] = useState<ConversationSummaryRecord[]>([]);

  useEffect(() => {
    let active = true;
    if (!selectedPatient?.id) {
      setLiveConversations([]);
      return;
    }
    void mediflowApi.patients
      .getDetail(selectedPatient.id)
      .then((res) => {
        if (!active || res.source !== 'fastapi' || !res.data) return;
        const convs = Array.isArray(res.data.conversations)
          ? (res.data.conversations as Record<string, unknown>[])
          : [];
        setLiveConversations(
          convs.map((c) => ({
            id: String(c.id),
            date: String(c.started_at || '').slice(0, 16).replace('T', ' '),
            duration: c.ended_at ? 'Completed' : 'Active',
            language: String(c.language || 'English'),
            intent: String(c.intent || 'Reception Call'),
            summary: String(c.summary || 'Voice session recorded in conversation memory.'),
            outcome: String(c.conversation_status || 'completed'),
          }))
        );
      })
      .catch(() => {
        if (active) setLiveConversations([]);
      });
    return () => {
      active = false;
    };
  }, [selectedPatient?.id]);

  const displayedConversations =
    liveConversations.length > 0
      ? liveConversations
      : selectedPatient?.conversationHistory || [];

  const patientAppointments = useMemo(
    () =>
      selectedPatient
        ? appointments.filter((a) => a.patientId === selectedPatient.id)
        : [],
    [appointments, selectedPatient]
  );

  const patientJourney = useMemo(
    () =>
      selectedPatient
        ? journeys.find((j) => j.patientId === selectedPatient.id)
        : undefined,
    [journeys, selectedPatient]
  );

  const handleRegisterSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formState.fullName.trim() || !formState.phone.trim()) return;
    const created = await registerPatient({
      ...formState,
      email: formState.email || 'patient@example.org',
      address: formState.address || 'San Francisco, CA',
      insuranceMemberId:
        formState.insuranceMemberId || `INS-${Math.floor(100000 + Math.random() * 899999)}`,
      emergencyContact: formState.emergencyContact || 'Pending on file',
    });
    if (created) setSelectedPatientId(created.id);
    setRegisterOpen(false);
    setFormState({
      fullName: '',
      dateOfBirth: '1988-05-15',
      gender: 'Female',
      phone: '',
      email: '',
      address: '',
      preferredLanguage: 'English',
      insuranceProvider: 'Blue Shield PPO',
      insuranceMemberId: '',
      verificationStatus: 'Pending Verification',
      emergencyContact: '',
      primaryDepartment: 'Internal Medicine',
    });
  };

  const getVerificationBadge = (status: VerificationStatus) => {
    if (status === 'Verified') return <Badge variant="teal" dot>Verified</Badge>;
    if (status === 'Pending Verification') return <Badge variant="amber" dot>Pending Verification</Badge>;
    return <Badge variant="emergency" dot>Unverified</Badge>;
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Patient Management"
        subtitle="Unified synthetic patient registry, identity verification, conversation logs, and follow-up history."
        actions={
          <button
            type="button"
            onClick={() => setRegisterOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#142C45] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#203D58]"
          >
            <UserPlus className="h-4 w-4" />
            Register New Patient
          </button>
        }
      />

      {/* Filter Bar */}
      <div className="surface-card flex flex-col gap-3 rounded-xl p-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative flex-1 max-w-md">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by patient name, MRN, phone, or department..."
            className="h-9 w-full rounded-lg border border-line bg-canvas pl-9 pr-3 text-xs text-ink-primary placeholder:text-ink-muted focus:border-[#159D98] focus:outline-none"
          />
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {(['All', 'Verified', 'Pending Verification', 'Unverified'] as const).map((st) => (
            <button
              key={st}
              type="button"
              onClick={() => setStatusFilter(st)}
              className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors ${
                statusFilter === st
                  ? 'border-[#142C45] bg-[#142C45] text-white dark:border-[#159D98] dark:bg-[#159D98]'
                  : 'border-line bg-canvas text-ink-secondary hover:text-ink-primary'
              }`}
            >
              {st}
            </button>
          ))}
        </div>
      </div>

      {/* Directory Split Grid */}
      <div className="grid gap-5 lg:grid-cols-12">
        {/* Left List */}
        <div className="surface-card overflow-hidden rounded-xl lg:col-span-5">
          <div className="border-b border-line px-4 py-3 text-xs font-bold text-ink-primary">
            Patient Directory ({filteredPatients.length})
          </div>
          {filteredPatients.length === 0 ? (
            <div className="p-4">
              <EmptyState
                icon={Users}
                title="No matching patients"
                description="Try clearing your search query or switching the verification filter."
              />
            </div>
          ) : (
            <div className="max-h-[640px] divide-y divide-line overflow-y-auto">
              {filteredPatients.map((p) => {
                const isSelected = selectedPatient?.id === p.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => setSelectedPatientId(p.id)}
                    className={`w-full px-4 py-3.5 text-left transition-colors ${
                      isSelected
                        ? 'bg-[#E7F5F2]/70 dark:bg-[#159D98]/15'
                        : 'hover:bg-canvas-subtle/50'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="text-sm font-bold text-ink-primary">{p.fullName}</p>
                        <p className="mt-0.5 font-mono text-[11px] text-ink-secondary">
                          {p.mrn} · {p.primaryDepartment}
                        </p>
                      </div>
                      {getVerificationBadge(p.verificationStatus)}
                    </div>
                    <div className="mt-2 flex flex-wrap items-center gap-3 text-[11px] text-ink-secondary">
                      <span>{p.preferredLanguage}</span>
                      <span>·</span>
                      <span>{p.phone}</span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Right Detailed Patient Inspector */}
        <div className="surface-card rounded-xl p-5 lg:col-span-7">
          {!selectedPatient ? (
            <EmptyState
              icon={Users}
              title="Select a patient"
              description="Choose a patient record from the directory to inspect verification status, appointments, and AI conversation logs."
            />
          ) : (
            <div className="space-y-5">
              {/* Profile Header */}
              <div className="flex flex-wrap items-start justify-between gap-4 border-b border-line pb-4">
                <div>
                  <div className="flex flex-wrap items-center gap-2.5">
                    <h2 className="font-display text-lg font-bold text-ink-primary">
                      {selectedPatient.fullName}
                    </h2>
                    {getVerificationBadge(selectedPatient.verificationStatus)}
                  </div>
                  <p className="mt-1 font-mono text-xs text-ink-secondary">
                    {selectedPatient.mrn} · DOB {selectedPatient.dateOfBirth} ·{' '}
                    {selectedPatient.gender}
                  </p>
                </div>

                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => setEditingPatient({ ...selectedPatient })}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-canvas-surface px-3 py-1.5 text-xs font-semibold text-ink-primary hover:bg-canvas-subtle"
                  >
                    <Edit3 className="h-3.5 w-3.5" />
                    Edit Record
                  </button>
                  {selectedPatient.verificationStatus !== 'Verified' && (
                    <button
                      type="button"
                      onClick={() => verifyPatient(selectedPatient.id, 'Verified')}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#159D98] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#11837F]"
                    >
                      <ShieldCheck className="h-3.5 w-3.5" />
                      Verify Identity
                    </button>
                  )}
                  {selectedPatient.verificationStatus === 'Verified' && (
                    <button
                      type="button"
                      onClick={() => verifyPatient(selectedPatient.id, 'Pending Verification')}
                      className="rounded-lg border border-line bg-canvas-subtle px-3 py-1.5 text-xs font-semibold text-ink-primary hover:bg-canvas"
                    >
                      Request Re-Verification
                    </button>
                  )}
                </div>
              </div>

              {/* Sub Tabs */}
              <div className="flex flex-wrap gap-1 border-b border-line pb-2">
                {[
                  { id: 'overview', label: 'Contact & Insurance' },
                  { id: 'appointments', label: `Appointments (${patientAppointments.length})` },
                  {
                    id: 'conversations',
                    label: `AI Conversations (${displayedConversations.length})`,
                  },
                  { id: 'journey', label: 'Journey Timeline' },
                  {
                    id: 'followups',
                    label: `Follow-Ups (${selectedPatient.followUpRecords.length})`,
                  },
                ].map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setActiveProfileTab(tab.id as typeof activeProfileTab)}
                    className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                      activeProfileTab === tab.id
                        ? 'bg-[#142C45] text-white dark:bg-[#159D98]'
                        : 'text-ink-secondary hover:bg-canvas-subtle hover:text-ink-primary'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              {/* Tab Content */}
              {activeProfileTab === 'overview' && (
                <div className="grid gap-4 sm:grid-cols-2 text-xs">
                  <div className="space-y-3 rounded-xl border border-line bg-canvas-subtle/35 p-4">
                    <p className="font-bold uppercase tracking-wider text-[10px] text-ink-secondary">
                      Contact Information
                    </p>
                    <div className="flex items-center gap-2 text-ink-primary">
                      <Phone className="h-3.5 w-3.5 text-[#159D98]" />
                      <span>{selectedPatient.phone}</span>
                    </div>
                    <div className="flex items-center gap-2 text-ink-primary">
                      <Mail className="h-3.5 w-3.5 text-[#159D98]" />
                      <span>{selectedPatient.email}</span>
                    </div>
                    <div className="flex items-start gap-2 text-ink-primary">
                      <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#159D98]" />
                      <span>{selectedPatient.address}</span>
                    </div>
                    <div className="flex items-center gap-2 text-ink-primary">
                      <Globe2 className="h-3.5 w-3.5 text-[#159D98]" />
                      <span>Preferred Language: {selectedPatient.preferredLanguage}</span>
                    </div>
                  </div>

                  <div className="space-y-3 rounded-xl border border-line bg-canvas-subtle/35 p-4">
                    <p className="font-bold uppercase tracking-wider text-[10px] text-ink-secondary">
                      Clinical &amp; Coverage Metadata
                    </p>
                    <div>
                      <span className="text-ink-secondary">Insurance Carrier:</span>
                      <p className="font-semibold text-ink-primary">
                        {selectedPatient.insuranceProvider}
                      </p>
                    </div>
                    <div>
                      <span className="text-ink-secondary">Member ID:</span>
                      <p className="font-mono font-semibold text-ink-primary">
                        {selectedPatient.insuranceMemberId}
                      </p>
                    </div>
                    <div>
                      <span className="text-ink-secondary">Primary Department:</span>
                      <p className="font-semibold text-ink-primary">
                        {selectedPatient.primaryDepartment}
                      </p>
                    </div>
                    <div>
                      <span className="text-ink-secondary">Emergency Contact:</span>
                      <p className="font-semibold text-ink-primary">
                        {selectedPatient.emergencyContact}
                      </p>
                    </div>
                  </div>
                </div>
              )}

              {activeProfileTab === 'appointments' && (
                <div className="space-y-2.5">
                  {patientAppointments.length === 0 ? (
                    <EmptyState
                      icon={Calendar}
                      title="No scheduled appointments"
                      description="This patient has no outpatient appointments in the current demo schedule."
                    />
                  ) : (
                    patientAppointments.map((apt) => (
                      <div
                        key={apt.id}
                        className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line p-3.5 text-xs"
                      >
                        <div>
                          <p className="font-bold text-ink-primary">
                            {apt.department} · {apt.doctorName}
                          </p>
                          <p className="mt-0.5 text-ink-secondary">
                            {apt.date} at {apt.timeSlot} ({apt.durationMinutes}m) · {apt.room}
                          </p>
                        </div>
                        <Badge variant={apt.status === 'Cancelled' ? 'emergency' : 'teal'}>
                          {apt.status}
                        </Badge>
                      </div>
                    ))
                  )}
                </div>
              )}

              {activeProfileTab === 'conversations' && (
                <div className="space-y-3">
                  {displayedConversations.length === 0 ? (
                    <EmptyState
                      icon={MessageSquareText}
                      title="No AI conversations logged"
                      description="Voice reception call summaries will appear here after the first call."
                    />
                  ) : (
                    displayedConversations.map((conv) => (
                      <div key={conv.id} className="rounded-xl border border-line p-4 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-bold text-ink-primary">{conv.intent}</span>
                          <span className="font-mono text-[11px] text-ink-secondary">
                            {conv.date} · {conv.duration}
                          </span>
                        </div>
                        <p className="mt-1.5 leading-relaxed text-ink-secondary">{conv.summary}</p>
                        <div className="mt-2.5 flex items-center justify-between border-t border-line pt-2 text-[11px]">
                          <span className="text-ink-secondary">Language: {conv.language}</span>
                          <Badge variant="navy">{conv.outcome}</Badge>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              )}

              {activeProfileTab === 'journey' && (
                <div>
                  {!patientJourney ? (
                    <EmptyState
                      icon={ClipboardList}
                      title="No active patient journey"
                      description="A 9-stage journey initializes automatically when a patient contacts reception."
                    />
                  ) : (
                    <div className="space-y-2.5">
                      {patientJourney.stages.map((st) => (
                        <div
                          key={st.id}
                          className="flex items-center justify-between rounded-lg border border-line px-3.5 py-2.5 text-xs"
                        >
                          <div className="flex items-center gap-2.5">
                            <span
                              className={`flex h-6 w-6 items-center justify-center rounded-full text-[11px] font-bold ${
                                st.status === 'completed'
                                  ? 'bg-[#159D98] text-white'
                                  : st.status === 'active'
                                  ? 'bg-[#142C45] text-white'
                                  : st.status === 'escalated'
                                  ? 'bg-[#D94848] text-white'
                                  : 'bg-canvas-subtle text-ink-muted'
                              }`}
                            >
                              {st.status === 'completed' ? (
                                <CheckCircle2 className="h-3.5 w-3.5" />
                              ) : (
                                st.order
                              )}
                            </span>
                            <div>
                              <p className="font-semibold text-ink-primary">{st.label}</p>
                              {st.notes && (
                                <p className="text-[11px] text-ink-secondary">{st.notes}</p>
                              )}
                            </div>
                          </div>
                          <Badge
                            variant={
                              st.status === 'completed'
                                ? 'teal'
                                : st.status === 'escalated'
                                ? 'emergency'
                                : st.status === 'active'
                                ? 'navy'
                                : 'neutral'
                            }
                          >
                            {st.status}
                          </Badge>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {activeProfileTab === 'followups' && (
                <div className="space-y-2.5">
                  {selectedPatient.followUpRecords.length === 0 ? (
                    <EmptyState
                      icon={ClipboardList}
                      title="No follow-up tasks scheduled"
                      description="Post-visit follow-up reminders appear here after clinical consultation."
                    />
                  ) : (
                    selectedPatient.followUpRecords.map((fu) => (
                      <div
                        key={fu.id}
                        className="flex items-center justify-between rounded-xl border border-line p-3.5 text-xs"
                      >
                        <div>
                          <p className="font-bold text-ink-primary">
                            {fu.channel} · {fu.date}
                          </p>
                          <p className="mt-0.5 text-ink-secondary">{fu.note}</p>
                        </div>
                        <Badge variant={fu.status === 'Completed' ? 'teal' : 'amber'}>
                          {fu.status}
                        </Badge>
                      </div>
                    ))
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Patient Registration Modal */}
      <Modal
        open={registerOpen}
        onClose={() => setRegisterOpen(false)}
        title="Register New Synthetic Patient"
        subtitle="Creates a new patient MRN record ready for verification and scheduling."
        size="lg"
      >
        <form onSubmit={handleRegisterSubmit} className="space-y-4 text-xs">
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="block font-semibold text-ink-primary">Full Name *</label>
              <input
                required
                type="text"
                value={formState.fullName}
                onChange={(e) => setFormState({ ...formState, fullName: e.target.value })}
                placeholder="e.g. Elena Vasquez"
                className="mt-1 h-9 w-full rounded-lg border border-line bg-canvas px-3 text-xs text-ink-primary focus:border-[#159D98] focus:outline-none"
              />
            </div>
            <div>
              <label className="block font-semibold text-ink-primary">Date of Birth *</label>
              <input
                required
                type="date"
                value={formState.dateOfBirth}
                onChange={(e) => setFormState({ ...formState, dateOfBirth: e.target.value })}
                className="mt-1 h-9 w-full rounded-lg border border-line bg-canvas px-3 text-xs text-ink-primary focus:border-[#159D98] focus:outline-none"
              />
            </div>
            <div>
              <label className="block font-semibold text-ink-primary">Phone Number *</label>
              <input
                required
                type="tel"
                value={formState.phone}
                onChange={(e) => setFormState({ ...formState, phone: e.target.value })}
                placeholder="+1 (415) 555-0192"
                className="mt-1 h-9 w-full rounded-lg border border-line bg-canvas px-3 text-xs text-ink-primary focus:border-[#159D98] focus:outline-none"
              />
            </div>
            <div>
              <label className="block font-semibold text-ink-primary">Email Address</label>
              <input
                type="email"
                value={formState.email}
                onChange={(e) => setFormState({ ...formState, email: e.target.value })}
                placeholder="patient@example.org"
                className="mt-1 h-9 w-full rounded-lg border border-line bg-canvas px-3 text-xs text-ink-primary focus:border-[#159D98] focus:outline-none"
              />
            </div>
            <div>
              <label className="block font-semibold text-ink-primary">Preferred Language</label>
              <select
                value={formState.preferredLanguage}
                onChange={(e) => setFormState({ ...formState, preferredLanguage: e.target.value })}
                className="mt-1 h-9 w-full rounded-lg border border-line bg-canvas px-3 text-xs text-ink-primary focus:border-[#159D98] focus:outline-none"
              >
                <option>English</option>
                <option>Spanish</option>
                <option>Hindi</option>
                <option>Mandarin</option>
                <option>Arabic</option>
                <option>French</option>
              </select>
            </div>
            <div>
              <label className="block font-semibold text-ink-primary">Primary Department</label>
              <select
                value={formState.primaryDepartment}
                onChange={(e) => setFormState({ ...formState, primaryDepartment: e.target.value })}
                className="mt-1 h-9 w-full rounded-lg border border-line bg-canvas px-3 text-xs text-ink-primary focus:border-[#159D98] focus:outline-none"
              >
                <option>Internal Medicine</option>
                <option>Cardiology</option>
                <option>Neurology</option>
                <option>Orthopedics &amp; Spine</option>
                <option>Pediatrics</option>
                <option>Pulmonology</option>
              </select>
            </div>
            <div>
              <label className="block font-semibold text-ink-primary">Insurance Provider</label>
              <input
                type="text"
                value={formState.insuranceProvider}
                onChange={(e) => setFormState({ ...formState, insuranceProvider: e.target.value })}
                className="mt-1 h-9 w-full rounded-lg border border-line bg-canvas px-3 text-xs text-ink-primary focus:border-[#159D98] focus:outline-none"
              />
            </div>
            <div>
              <label className="block font-semibold text-ink-primary">Emergency Contact</label>
              <input
                type="text"
                value={formState.emergencyContact}
                onChange={(e) => setFormState({ ...formState, emergencyContact: e.target.value })}
                placeholder="Name · Phone"
                className="mt-1 h-9 w-full rounded-lg border border-line bg-canvas px-3 text-xs text-ink-primary focus:border-[#159D98] focus:outline-none"
              />
            </div>
          </div>

          <div className="flex justify-end gap-2 border-t border-line pt-4">
            <button
              type="button"
              onClick={() => setRegisterOpen(false)}
              className="rounded-lg border border-line px-4 py-2 text-xs font-semibold text-ink-primary hover:bg-canvas-subtle"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-lg bg-[#142C45] px-4 py-2 text-xs font-semibold text-white hover:bg-[#203D58]"
            >
              Save Patient Record
            </button>
          </div>
        </form>
      </Modal>

      {/* Edit Patient Modal */}
      <Modal
        open={Boolean(editingPatient)}
        onClose={() => setEditingPatient(null)}
        title="Edit Patient Demographics"
        subtitle={editingPatient ? `${editingPatient.fullName} (${editingPatient.mrn})` : ''}
        size="lg"
      >
        {editingPatient && (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              await updatePatient(editingPatient.id, {
                fullName: editingPatient.fullName,
                phone: editingPatient.phone,
                email: editingPatient.email,
                address: editingPatient.address,
                preferredLanguage: editingPatient.preferredLanguage,
                insuranceProvider: editingPatient.insuranceProvider,
                primaryDepartment: editingPatient.primaryDepartment,
                emergencyContact: editingPatient.emergencyContact,
              });
              setEditingPatient(null);
            }}
            className="space-y-4 text-xs"
          >
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className="block font-semibold text-ink-primary">Full Name</label>
                <input
                  required
                  type="text"
                  value={editingPatient.fullName}
                  onChange={(e) =>
                    setEditingPatient({ ...editingPatient, fullName: e.target.value })
                  }
                  className="mt-1 h-9 w-full rounded-lg border border-line bg-canvas px-3 text-xs text-ink-primary focus:border-[#159D98] focus:outline-none"
                />
              </div>
              <div>
                <label className="block font-semibold text-ink-primary">Phone</label>
                <input
                  required
                  type="text"
                  value={editingPatient.phone}
                  onChange={(e) =>
                    setEditingPatient({ ...editingPatient, phone: e.target.value })
                  }
                  className="mt-1 h-9 w-full rounded-lg border border-line bg-canvas px-3 text-xs text-ink-primary focus:border-[#159D98] focus:outline-none"
                />
              </div>
              <div>
                <label className="block font-semibold text-ink-primary">Email</label>
                <input
                  type="email"
                  value={editingPatient.email}
                  onChange={(e) =>
                    setEditingPatient({ ...editingPatient, email: e.target.value })
                  }
                  className="mt-1 h-9 w-full rounded-lg border border-line bg-canvas px-3 text-xs text-ink-primary focus:border-[#159D98] focus:outline-none"
                />
              </div>
              <div>
                <label className="block font-semibold text-ink-primary">Preferred Language</label>
                <select
                  value={editingPatient.preferredLanguage}
                  onChange={(e) =>
                    setEditingPatient({ ...editingPatient, preferredLanguage: e.target.value })
                  }
                  className="mt-1 h-9 w-full rounded-lg border border-line bg-canvas px-3 text-xs text-ink-primary focus:border-[#159D98] focus:outline-none"
                >
                  <option>English</option>
                  <option>Spanish</option>
                  <option>Hindi</option>
                  <option>Mandarin</option>
                  <option>Arabic</option>
                  <option>French</option>
                </select>
              </div>
              <div>
                <label className="block font-semibold text-ink-primary">Insurance Provider</label>
                <input
                  type="text"
                  value={editingPatient.insuranceProvider}
                  onChange={(e) =>
                    setEditingPatient({ ...editingPatient, insuranceProvider: e.target.value })
                  }
                  className="mt-1 h-9 w-full rounded-lg border border-line bg-canvas px-3 text-xs text-ink-primary focus:border-[#159D98] focus:outline-none"
                />
              </div>
              <div>
                <label className="block font-semibold text-ink-primary">Primary Department</label>
                <select
                  value={editingPatient.primaryDepartment}
                  onChange={(e) =>
                    setEditingPatient({ ...editingPatient, primaryDepartment: e.target.value })
                  }
                  className="mt-1 h-9 w-full rounded-lg border border-line bg-canvas px-3 text-xs text-ink-primary focus:border-[#159D98] focus:outline-none"
                >
                  <option>Internal Medicine</option>
                  <option>Cardiology</option>
                  <option>Neurology</option>
                  <option>Orthopedics &amp; Spine</option>
                  <option>Pediatrics</option>
                  <option>Pulmonology</option>
                </select>
              </div>
              <div className="sm:col-span-2">
                <label className="block font-semibold text-ink-primary">Address</label>
                <input
                  type="text"
                  value={editingPatient.address}
                  onChange={(e) =>
                    setEditingPatient({ ...editingPatient, address: e.target.value })
                  }
                  className="mt-1 h-9 w-full rounded-lg border border-line bg-canvas px-3 text-xs text-ink-primary focus:border-[#159D98] focus:outline-none"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 border-t border-line pt-4">
              <button
                type="button"
                onClick={() => setEditingPatient(null)}
                className="rounded-lg border border-line px-4 py-2 text-xs font-semibold text-ink-primary hover:bg-canvas-subtle"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="rounded-lg bg-[#159D98] px-4 py-2 text-xs font-semibold text-white hover:bg-[#11837F]"
              >
                Save Changes
              </button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
};
