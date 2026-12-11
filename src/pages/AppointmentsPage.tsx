import React, { useMemo, useState } from 'react';
import {
  CalendarCheck,
  CalendarClock,
  CalendarDays,
  CheckCircle2,
  Clock,
  Plus,
  Search,
  XCircle,
} from 'lucide-react';
import { useApp } from '@/context/AppContext';
import { EmptyState, PageHeader } from '@/components/ui/PageHeader';
import { Badge } from '@/components/ui/Badge';
import { Modal } from '@/components/ui/Modal';
import { Appointment, AppointmentStatus } from '@/types/mediflow';

export const AppointmentsPage: React.FC = () => {
  const {
    appointments,
    doctors,
    departments,
    patients,
    createAppointment,
    updateAppointment,
    updateAppointmentStatus,
    openConfirm,
  } = useApp();

  const [viewMode, setViewMode] = useState<'daily' | 'weekly' | 'calendar'>('daily');
  const [selectedDate, setSelectedDate] = useState('2026-11-29');
  const [deptFilter, setDeptFilter] = useState('All');
  const [statusFilter, setStatusFilter] = useState<'All' | AppointmentStatus>('All');
  const [search, setSearch] = useState('');

  const [bookingOpen, setBookingOpen] = useState(false);
  const [editingApt, setEditingApt] = useState<Appointment | null>(null);

  const [bookingForm, setBookingForm] = useState({
    patientId: patients[0]?.id || '',
    doctorId: doctors[0]?.id || '',
    date: '2026-11-29',
    timeSlot: '10:30 AM',
    visitType: 'New Consultation' as Appointment['visitType'],
    notes: '',
  });

  const selectedDoctorForBooking = useMemo(
    () => doctors.find((d) => d.id === bookingForm.doctorId) || doctors[0],
    [doctors, bookingForm.doctorId]
  );

  const filteredAppointments = useMemo(() => {
    const q = search.trim().toLowerCase();
    return appointments.filter((a) => {
      const matchesDate = viewMode === 'daily' ? a.date === selectedDate : true;
      const matchesDept = deptFilter === 'All' || a.department === deptFilter;
      const matchesStatus = statusFilter === 'All' || a.status === statusFilter;
      const matchesSearch =
        !q ||
        a.patientName.toLowerCase().includes(q) ||
        a.doctorName.toLowerCase().includes(q) ||
        a.mrn.toLowerCase().includes(q);
      return matchesDate && matchesDept && matchesStatus && matchesSearch;
    });
  }, [appointments, viewMode, selectedDate, deptFilter, statusFilter, search]);

  const weekDates = [
    { date: '2026-11-29', label: 'Sun · Nov 29' },
    { date: '2026-11-30', label: 'Mon · Nov 30' },
    { date: '2026-12-01', label: 'Tue · Dec 01' },
    { date: '2026-12-02', label: 'Wed · Dec 02' },
    { date: '2026-12-03', label: 'Thu · Dec 03' },
  ];

  const getStatusBadgeVariant = (status: AppointmentStatus) => {
    switch (status) {
      case 'Checked-In':
      case 'Completed':
        return 'teal';
      case 'In Consultation':
      case 'Confirmed':
        return 'navy';
      case 'Rescheduled':
        return 'amber';
      case 'Cancelled':
      case 'No-Show':
        return 'emergency';
    }
  };

  const handleBookSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const patient = patients.find((p) => p.id === bookingForm.patientId) || patients[0];
    const doctor = doctors.find((d) => d.id === bookingForm.doctorId) || doctors[0];
    if (!patient || !doctor) return;

    const created = await createAppointment({
      patientId: patient.id,
      patientName: patient.fullName,
      mrn: patient.mrn,
      doctorId: doctor.id,
      doctorName: doctor.name,
      department: doctor.departmentName,
      date: bookingForm.date,
      timeSlot: bookingForm.timeSlot,
      durationMinutes: 30,
      visitType: bookingForm.visitType,
      status: 'Confirmed',
      room: doctor.room,
      bookedVia: 'Front Desk',
      notes: bookingForm.notes,
    });
    if (created) setBookingOpen(false);
  };

  const handleRescheduleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingApt) return;
    const ok = await updateAppointment(editingApt.id, {
      date: editingApt.date,
      timeSlot: editingApt.timeSlot,
      status: 'Rescheduled',
      notes: editingApt.notes,
    });
    if (ok) setEditingApt(null);
  };

  const openQuickSlotBooking = (doctorId: string, slot: string) => {
    setBookingForm((prev) => ({
      ...prev,
      doctorId,
      timeSlot: slot,
      date: selectedDate,
    }));
    setBookingOpen(true);
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Appointment Management"
        subtitle="Multi-department outpatient scheduling, physician slot availability, and real-time check-in status."
        actions={
          <button
            type="button"
            onClick={() => setBookingOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#142C45] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#203D58]"
          >
            <Plus className="h-4 w-4" />
            Book Appointment
          </button>
        }
      />

      {/* Controls Bar */}
      <div className="surface-card flex flex-col gap-3 rounded-xl p-4 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap items-center gap-2.5">
          {/* View Toggle */}
          <div className="flex rounded-lg border border-line bg-canvas p-0.5">
            {[
              { id: 'daily', label: 'Daily View' },
              { id: 'weekly', label: 'Weekly View' },
              { id: 'calendar', label: 'Calendar Grid' },
            ].map((v) => (
              <button
                key={v.id}
                type="button"
                onClick={() => setViewMode(v.id as typeof viewMode)}
                className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
                  viewMode === v.id
                    ? 'bg-[#142C45] text-white dark:bg-[#159D98]'
                    : 'text-ink-secondary hover:text-ink-primary'
                }`}
              >
                {v.label}
              </button>
            ))}
          </div>

          {viewMode === 'daily' && (
            <input
              type="date"
              value={selectedDate}
              onChange={(e) => setSelectedDate(e.target.value)}
              className="h-9 rounded-lg border border-line bg-canvas px-3 text-xs text-ink-primary focus:border-[#159D98] focus:outline-none"
            />
          )}

          <select
            value={deptFilter}
            onChange={(e) => setDeptFilter(e.target.value)}
            aria-label="Filter by department"
            className="h-9 rounded-lg border border-line bg-canvas px-3 text-xs text-ink-primary focus:border-[#159D98] focus:outline-none"
          >
            <option value="All">All Departments</option>
            {departments.map((d) => (
              <option key={d.id} value={d.name}>
                {d.name}
              </option>
            ))}
          </select>

          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as 'All' | AppointmentStatus)}
            aria-label="Filter by status"
            className="h-9 rounded-lg border border-line bg-canvas px-3 text-xs text-ink-primary focus:border-[#159D98] focus:outline-none"
          >
            <option value="All">All Statuses</option>
            <option value="Confirmed">Confirmed</option>
            <option value="Checked-In">Checked-In</option>
            <option value="In Consultation">In Consultation</option>
            <option value="Rescheduled">Rescheduled</option>
            <option value="Completed">Completed</option>
            <option value="Cancelled">Cancelled</option>
          </select>
        </div>

        <div className="relative w-full lg:w-64">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search patient, doctor, MRN..."
            className="h-9 w-full rounded-lg border border-line bg-canvas pl-9 pr-3 text-xs text-ink-primary focus:border-[#159D98] focus:outline-none"
          />
        </div>
      </div>

      {/* Doctor Available Slots Quick Strip */}
      <div className="surface-card rounded-xl p-4">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="font-display text-xs font-bold uppercase tracking-wider text-ink-secondary">
            Available Physician Time Slots (Click to Book)
          </h2>
          <span className="text-[11px] text-ink-secondary">Live Department Capacity</span>
        </div>
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
          {doctors
            .filter((d) => deptFilter === 'All' || d.departmentName === deptFilter)
            .slice(0, 4)
            .map((doc) => (
              <div key={doc.id} className="rounded-lg border border-line bg-canvas-subtle/40 p-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate text-xs font-bold text-ink-primary">{doc.name}</p>
                    <p className="truncate text-[11px] text-ink-secondary">
                      {doc.departmentName} · {doc.room}
                    </p>
                  </div>
                  <Badge variant={doc.availabilityStatus === 'Available' ? 'teal' : 'neutral'}>
                    {doc.availabilityStatus}
                  </Badge>
                </div>
                <div className="mt-2.5 flex flex-wrap gap-1.5">
                  {doc.availableSlots.map((slot) => (
                    <button
                      key={slot}
                      type="button"
                      onClick={() => openQuickSlotBooking(doc.id, slot)}
                      className="rounded-md border border-[#BDE5DF] bg-[#E7F5F2] px-2 py-1 text-[11px] font-semibold text-[#0E7470] transition-colors hover:bg-[#159D98] hover:text-white dark:border-[#159D98]/30 dark:bg-[#159D98]/15 dark:text-[#5EEAD4]"
                    >
                      {slot}
                    </button>
                  ))}
                </div>
              </div>
            ))}
        </div>
      </div>

      {/* Calendar Grid View OR Table View */}
      {viewMode === 'calendar' ? (
        <div className="grid gap-4 md:grid-cols-5">
          {weekDates.map((col) => {
            const colApts = filteredAppointments.filter((a) => a.date === col.date);
            return (
              <div key={col.date} className="surface-card flex flex-col rounded-xl p-3.5">
                <div className="flex items-center justify-between border-b border-line pb-2">
                  <span className="text-xs font-bold text-ink-primary">{col.label}</span>
                  <span className="rounded bg-canvas-subtle px-1.5 py-0.5 text-[10px] font-semibold text-ink-secondary">
                    {colApts.length}
                  </span>
                </div>
                <div className="mt-3 space-y-2">
                  {colApts.length === 0 ? (
                    <p className="py-6 text-center text-[11px] text-ink-muted">No slots</p>
                  ) : (
                    colApts.map((apt) => (
                      <div
                        key={apt.id}
                        className="rounded-lg border border-line bg-canvas p-2.5 text-xs"
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-mono text-[11px] font-bold text-[#159D98]">
                            {apt.timeSlot}
                          </span>
                          <Badge variant={getStatusBadgeVariant(apt.status)}>{apt.status}</Badge>
                        </div>
                        <p className="mt-1 font-semibold text-ink-primary">{apt.patientName}</p>
                        <p className="text-[11px] text-ink-secondary">{apt.doctorName}</p>
                      </div>
                    ))
                  )}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="surface-card overflow-hidden rounded-xl">
          {filteredAppointments.length === 0 ? (
            <div className="p-6">
              <EmptyState
                icon={CalendarDays}
                title="No appointments match your filter"
                description="Switch to Weekly View or clear filters to inspect upcoming consultations."
              />
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-line bg-canvas-subtle/60 text-[11px] font-semibold uppercase tracking-wider text-ink-secondary">
                  <tr>
                    <th className="px-4 py-3">Date &amp; Time</th>
                    <th className="px-4 py-3">Patient</th>
                    <th className="px-4 py-3">Physician &amp; Dept</th>
                    <th className="px-4 py-3">Channel</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {filteredAppointments.map((apt) => (
                    <tr key={apt.id} className="hover:bg-canvas-subtle/30">
                      <td className="px-4 py-3.5 whitespace-nowrap">
                        <p className="font-semibold text-ink-primary tabular-nums-clinical">
                          {apt.timeSlot}
                        </p>
                        <p className="text-[11px] text-ink-secondary">{apt.date}</p>
                      </td>
                      <td className="px-4 py-3.5">
                        <p className="font-semibold text-ink-primary">{apt.patientName}</p>
                        <p className="font-mono text-[11px] text-ink-secondary">{apt.mrn}</p>
                      </td>
                      <td className="px-4 py-3.5">
                        <p className="font-semibold text-ink-primary">{apt.doctorName}</p>
                        <p className="text-[11px] text-ink-secondary">
                          {apt.department} · {apt.room}
                        </p>
                      </td>
                      <td className="px-4 py-3.5 text-ink-secondary">{apt.bookedVia}</td>
                      <td className="px-4 py-3.5">
                        <Badge variant={getStatusBadgeVariant(apt.status)} dot>
                          {apt.status}
                        </Badge>
                      </td>
                      <td className="px-4 py-3.5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          {apt.status === 'Confirmed' || apt.status === 'Rescheduled' ? (
                            <button
                              type="button"
                              onClick={() => updateAppointmentStatus(apt.id, 'Checked-In')}
                              className="inline-flex items-center gap-1 rounded-md border border-[#BDE5DF] bg-[#E7F5F2] px-2.5 py-1 text-[11px] font-semibold text-[#0E7470] hover:bg-[#159D98] hover:text-white dark:border-[#159D98]/30 dark:bg-[#159D98]/15 dark:text-[#5EEAD4]"
                            >
                              <CheckCircle2 className="h-3 w-3" />
                              Check In
                            </button>
                          ) : null}

                          {apt.status !== 'Cancelled' && apt.status !== 'Completed' && (
                            <>
                              <button
                                type="button"
                                onClick={() => setEditingApt({ ...apt })}
                                className="inline-flex items-center gap-1 rounded-md border border-line bg-canvas-surface px-2.5 py-1 text-[11px] font-semibold text-ink-primary hover:bg-canvas-subtle"
                              >
                                <CalendarClock className="h-3 w-3" />
                                Reschedule
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  openConfirm({
                                    title: 'Cancel Appointment?',
                                    description: `Cancel ${apt.patientName}'s ${apt.timeSlot} slot with ${apt.doctorName}? This action will log to Audit History.`,
                                    confirmLabel: 'Cancel Appointment',
                                    variant: 'danger',
                                    onConfirm: () => updateAppointmentStatus(apt.id, 'Cancelled'),
                                  })
                                }
                                className="inline-flex items-center gap-1 rounded-md border border-line bg-canvas-surface px-2 py-1 text-[11px] font-semibold text-[#D94848] hover:bg-red-50 dark:hover:bg-[#D94848]/10"
                              >
                                <XCircle className="h-3 w-3" />
                                Cancel
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Book Appointment Modal */}
      <Modal
        open={bookingOpen}
        onClose={() => setBookingOpen(false)}
        title="Schedule Outpatient Appointment"
        subtitle="Creates a confirmed slot with real-time room and physician assignment."
      >
        <form onSubmit={handleBookSubmit} className="space-y-4 text-xs">
          <div>
            <label className="block font-semibold text-ink-primary">Patient</label>
            <select
              value={bookingForm.patientId}
              onChange={(e) => setBookingForm({ ...bookingForm, patientId: e.target.value })}
              className="mt-1 h-9 w-full rounded-lg border border-line bg-canvas px-3 text-xs text-ink-primary focus:border-[#159D98] focus:outline-none"
            >
              {patients.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.fullName} ({p.mrn})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block font-semibold text-ink-primary">Physician &amp; Department</label>
            <select
              value={bookingForm.doctorId}
              onChange={(e) => {
                const nextId = e.target.value;
                const nextDoc = doctors.find((d) => d.id === nextId);
                setBookingForm({
                  ...bookingForm,
                  doctorId: nextId,
                  timeSlot: nextDoc?.availableSlots?.[0] || bookingForm.timeSlot,
                });
              }}
              className="mt-1 h-9 w-full rounded-lg border border-line bg-canvas px-3 text-xs text-ink-primary focus:border-[#159D98] focus:outline-none"
            >
              {doctors.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name} · {d.departmentName} ({d.scheduleSummary})
                </option>
              ))}
            </select>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="block font-semibold text-ink-primary">Date</label>
              <input
                type="date"
                value={bookingForm.date}
                onChange={(e) => setBookingForm({ ...bookingForm, date: e.target.value })}
                className="mt-1 h-9 w-full rounded-lg border border-line bg-canvas px-3 text-xs text-ink-primary focus:border-[#159D98] focus:outline-none"
              />
            </div>
            <div>
              <label className="block font-semibold text-ink-primary">Available Slot</label>
              <select
                value={bookingForm.timeSlot}
                onChange={(e) => setBookingForm({ ...bookingForm, timeSlot: e.target.value })}
                className="mt-1 h-9 w-full rounded-lg border border-line bg-canvas px-3 text-xs text-ink-primary focus:border-[#159D98] focus:outline-none"
              >
                {Array.from(
                  new Set(
                    selectedDoctorForBooking?.availableSlots?.length
                      ? selectedDoctorForBooking.availableSlots
                      : [bookingForm.timeSlot]
                  )
                ).map((slot) => (
                  <option key={slot} value={slot}>
                    {slot}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div>
            <label className="block font-semibold text-ink-primary">Visit Type</label>
            <select
              value={bookingForm.visitType}
              onChange={(e) =>
                setBookingForm({
                  ...bookingForm,
                  visitType: e.target.value as Appointment['visitType'],
                })
              }
              className="mt-1 h-9 w-full rounded-lg border border-line bg-canvas px-3 text-xs text-ink-primary focus:border-[#159D98] focus:outline-none"
            >
              <option>New Consultation</option>
              <option>Follow-Up</option>
              <option>Diagnostic Review</option>
              <option>Urgent Slot</option>
            </select>
          </div>
          <div>
            <label className="block font-semibold text-ink-primary">Clinical / Intake Notes</label>
            <textarea
              rows={2}
              value={bookingForm.notes}
              onChange={(e) => setBookingForm({ ...bookingForm, notes: e.target.value })}
              placeholder="Optional preparation or interpreter notes..."
              className="mt-1 w-full rounded-lg border border-line bg-canvas p-2.5 text-xs text-ink-primary focus:border-[#159D98] focus:outline-none"
            />
          </div>
          <div className="flex justify-end gap-2 border-t border-line pt-4">
            <button
              type="button"
              onClick={() => setBookingOpen(false)}
              className="rounded-lg border border-line px-4 py-2 text-xs font-semibold text-ink-primary hover:bg-canvas-subtle"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#142C45] px-4 py-2 text-xs font-semibold text-white hover:bg-[#203D58]"
            >
              <CalendarCheck className="h-3.5 w-3.5" />
              Confirm Booking
            </button>
          </div>
        </form>
      </Modal>

      {/* Reschedule Modal */}
      <Modal
        open={Boolean(editingApt)}
        onClose={() => setEditingApt(null)}
        title="Reschedule Appointment"
        subtitle={editingApt ? `${editingApt.patientName} · ${editingApt.doctorName}` : ''}
      >
        {editingApt && (
          <form onSubmit={handleRescheduleSave} className="space-y-4 text-xs">
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className="block font-semibold text-ink-primary">New Date</label>
                <input
                  type="date"
                  value={editingApt.date}
                  onChange={(e) => setEditingApt({ ...editingApt, date: e.target.value })}
                  className="mt-1 h-9 w-full rounded-lg border border-line bg-canvas px-3 text-xs text-ink-primary focus:border-[#159D98] focus:outline-none"
                />
              </div>
              <div>
                <label className="block font-semibold text-ink-primary">New Time Slot</label>
                <input
                  type="text"
                  list="reschedule-slots-list"
                  value={editingApt.timeSlot}
                  onChange={(e) => setEditingApt({ ...editingApt, timeSlot: e.target.value })}
                  className="mt-1 h-9 w-full rounded-lg border border-line bg-canvas px-3 text-xs text-ink-primary focus:border-[#159D98] focus:outline-none"
                />
                <datalist id="reschedule-slots-list">
                  {(doctors.find((d) => d.id === editingApt.doctorId)?.availableSlots || []).map((slot) => (
                    <option key={slot} value={slot} />
                  ))}
                </datalist>
              </div>
            </div>
            <div>
              <label className="block font-semibold text-ink-primary">Reschedule Reason / Notes</label>
              <textarea
                rows={2}
                value={editingApt.notes || ''}
                onChange={(e) => setEditingApt({ ...editingApt, notes: e.target.value })}
                className="mt-1 w-full rounded-lg border border-line bg-canvas p-2.5 text-xs text-ink-primary focus:border-[#159D98] focus:outline-none"
              />
            </div>
            <div className="flex justify-end gap-2 border-t border-line pt-4">
              <button
                type="button"
                onClick={() => setEditingApt(null)}
                className="rounded-lg border border-line px-4 py-2 text-xs font-semibold text-ink-primary hover:bg-canvas-subtle"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#159D98] px-4 py-2 text-xs font-semibold text-white hover:bg-[#11837F]"
              >
                <Clock className="h-3.5 w-3.5" />
                Save Reschedule
              </button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
};
