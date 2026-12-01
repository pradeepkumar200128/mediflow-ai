import React, { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Building2,
  CalendarClock,
  Globe2,
  MapPin,
  Phone,
  Search,
  Stethoscope,
} from 'lucide-react';
import { useApp } from '@/context/AppContext';
import { PageHeader } from '@/components/ui/PageHeader';
import { Badge } from '@/components/ui/Badge';
import { Modal } from '@/components/ui/Modal';
import { Doctor } from '@/types/mediflow';

export const DoctorsPage: React.FC = () => {
  const { doctors, departments } = useApp();
  const navigate = useNavigate();
  const [selectedDept, setSelectedDept] = useState('All');
  const [search, setSearch] = useState('');
  const [selectedDoctor, setSelectedDoctor] = useState<Doctor | null>(null);

  const filteredDoctors = useMemo(() => {
    const q = search.trim().toLowerCase();
    return doctors.filter((d) => {
      const matchesDept = selectedDept === 'All' || d.departmentName === selectedDept;
      const matchesQuery =
        !q ||
        d.name.toLowerCase().includes(q) ||
        d.specialization.toLowerCase().includes(q) ||
        d.departmentName.toLowerCase().includes(q);
      return matchesDept && matchesQuery;
    });
  }, [doctors, selectedDept, search]);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Doctors & Departments"
        subtitle="Clinical department capacity, specialist credentials, languages, and live outpatient slot availability."
      />

      {/* Department Cards */}
      <div>
        <h2 className="mb-3 font-display text-xs font-bold uppercase tracking-wider text-ink-secondary">
          Hospital Clinical Departments ({departments.length})
        </h2>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {departments.map((dept) => (
            <button
              key={dept.id}
              type="button"
              onClick={() =>
                setSelectedDept(selectedDept === dept.name ? 'All' : dept.name)
              }
              className={`surface-card rounded-xl p-4 text-left transition-all hover:shadow-card ${
                selectedDept === dept.name ? 'ring-2 ring-[#159D98]' : ''
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="font-display text-sm font-bold text-ink-primary">{dept.name}</p>
                  <p className="mt-0.5 text-[11px] text-ink-secondary">{dept.floor}</p>
                </div>
                <Badge
                  variant={
                    dept.status === 'Critical Triage'
                      ? 'emergency'
                      : dept.status === 'High Demand'
                      ? 'amber'
                      : 'teal'
                  }
                >
                  {dept.status}
                </Badge>
              </div>
              <p className="mt-2.5 text-xs text-ink-secondary">
                Lead: <span className="font-medium text-ink-primary">{dept.headOfDepartment}</span>
              </p>
              <div className="mt-3 flex items-center justify-between text-[11px] text-ink-secondary">
                <span>{dept.activeDoctors} active doctors</span>
                <span>{dept.appointmentsToday} visits today</span>
                <span className="font-mono">{dept.extension}</span>
              </div>
              <div className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-canvas-subtle">
                <div
                  style={{ width: `${dept.utilizationPercent}%` }}
                  className={`h-full rounded-full ${
                    dept.utilizationPercent >= 90
                      ? 'bg-[#D94848]'
                      : dept.utilizationPercent >= 82
                      ? 'bg-[#E8A23A]'
                      : 'bg-[#159D98]'
                  }`}
                />
              </div>
            </button>
          ))}
        </div>
      </div>

      {/* Doctor Filter Bar */}
      <div className="surface-card flex flex-col gap-3 rounded-xl p-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative flex-1 max-w-md">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search physician name or clinical specialization..."
            className="h-9 w-full rounded-lg border border-line bg-canvas pl-9 pr-3 text-xs text-ink-primary focus:border-[#159D98] focus:outline-none"
          />
        </div>
        <div className="flex items-center gap-2">
          <span className="text-xs text-ink-secondary">Department:</span>
          <select
            value={selectedDept}
            onChange={(e) => setSelectedDept(e.target.value)}
            className="h-9 rounded-lg border border-line bg-canvas px-3 text-xs text-ink-primary focus:border-[#159D98] focus:outline-none"
          >
            <option value="All">All Departments</option>
            {departments.map((d) => (
              <option key={d.id} value={d.name}>
                {d.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Doctor Directory Grid */}
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        {filteredDoctors.map((doc) => {
          const capPct = Math.round((doc.bookedToday / doc.dailyCapacity) * 100);
          return (
            <div key={doc.id} className="surface-card flex flex-col justify-between rounded-xl p-5">
              <div>
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-3">
                    <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#142C45] text-xs font-bold text-[#5EEAD4]">
                      {doc.avatarInitials}
                    </div>
                    <div>
                      <p className="font-display text-sm font-bold text-ink-primary">{doc.name}</p>
                      <p className="text-[11px] text-ink-secondary">{doc.credentials}</p>
                    </div>
                  </div>
                </div>

                <div className="mt-3 flex flex-wrap items-center gap-1.5">
                  <Badge variant="navy">{doc.departmentName}</Badge>
                  <Badge
                    variant={
                      doc.availabilityStatus === 'Available'
                        ? 'teal'
                        : doc.availabilityStatus === 'Off Duty'
                        ? 'neutral'
                        : 'amber'
                    }
                    dot
                  >
                    {doc.availabilityStatus}
                  </Badge>
                </div>

                <p className="mt-3 text-xs font-medium text-ink-primary">{doc.specialization}</p>

                <div className="mt-3 space-y-1.5 text-[11px] text-ink-secondary">
                  <div className="flex items-center gap-1.5">
                    <MapPin className="h-3.5 w-3.5 text-[#159D98]" />
                    <span>{doc.room}</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <CalendarClock className="h-3.5 w-3.5 text-[#159D98]" />
                    <span>{doc.scheduleSummary}</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Globe2 className="h-3.5 w-3.5 text-[#159D98]" />
                    <span>{doc.languages.join(', ')}</span>
                  </div>
                </div>
              </div>

              <div className="mt-4 border-t border-line pt-3">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-ink-secondary">Today&apos;s Capacity</span>
                  <span className="font-semibold text-ink-primary tabular-nums-clinical">
                    {doc.bookedToday} / {doc.dailyCapacity} ({capPct}%)
                  </span>
                </div>
                <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-canvas-subtle">
                  <div
                    style={{ width: `${capPct}%` }}
                    className="h-full rounded-full bg-[#159D98]"
                  />
                </div>

                <button
                  type="button"
                  onClick={() => setSelectedDoctor(doc)}
                  className="mt-3.5 w-full rounded-lg border border-line bg-canvas-subtle/60 py-2 text-xs font-semibold text-ink-primary transition-colors hover:bg-canvas-subtle"
                >
                  Inspect Profile &amp; Slots
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {/* Doctor Profile Modal */}
      <Modal
        open={Boolean(selectedDoctor)}
        onClose={() => setSelectedDoctor(null)}
        title={selectedDoctor ? `${selectedDoctor.name}, ${selectedDoctor.credentials}` : ''}
        subtitle={selectedDoctor?.specialization}
      >
        {selectedDoctor && (
          <div className="space-y-4 text-xs">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="rounded-lg border border-line bg-canvas-subtle/40 p-3">
                <p className="text-ink-secondary">Department &amp; Suite</p>
                <p className="mt-1 flex items-center gap-1.5 font-semibold text-ink-primary">
                  <Building2 className="h-3.5 w-3.5 text-[#159D98]" />
                  {selectedDoctor.departmentName} · {selectedDoctor.room}
                </p>
              </div>
              <div className="rounded-lg border border-line bg-canvas-subtle/40 p-3">
                <p className="text-ink-secondary">Spoken Languages</p>
                <p className="mt-1 flex items-center gap-1.5 font-semibold text-ink-primary">
                  <Stethoscope className="h-3.5 w-3.5 text-[#159D98]" />
                  {selectedDoctor.languages.join(', ')}
                </p>
              </div>
            </div>

            <div>
              <p className="font-semibold text-ink-primary">Open Appointment Slots</p>
              <div className="mt-2 flex flex-wrap gap-2">
                {selectedDoctor.availableSlots.map((slot) => (
                  <span
                    key={slot}
                    className="rounded-md border border-[#BDE5DF] bg-[#E7F5F2] px-3 py-1.5 font-semibold text-[#0E7470] dark:border-[#159D98]/30 dark:bg-[#159D98]/15 dark:text-[#5EEAD4]"
                  >
                    {slot}
                  </span>
                ))}
              </div>
            </div>

            <div className="flex items-center justify-between border-t border-line pt-4">
              <span className="inline-flex items-center gap-1.5 text-ink-secondary">
                <Phone className="h-3.5 w-3.5" />
                Hospital Scheduling Sync Active
              </span>
              <button
                type="button"
                onClick={() => {
                  setSelectedDoctor(null);
                  navigate('/app/appointments');
                }}
                className="rounded-lg bg-[#142C45] px-4 py-2 text-xs font-semibold text-white hover:bg-[#203D58]"
              >
                Open Appointment Scheduler
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
};
