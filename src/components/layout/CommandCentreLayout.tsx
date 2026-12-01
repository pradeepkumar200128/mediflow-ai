import React, { useEffect, useMemo, useState } from 'react';
import { Link, NavLink, Outlet, useNavigate } from 'react-router-dom';
import {
  Activity,
  BarChart3,
  Bell,
  BookOpen,
  Building2,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  History,
  LayoutDashboard,
  Menu,
  Moon,
  PhoneCall,
  Search,
  Settings,
  ShieldAlert,
  Stethoscope,
  Sun,
  Users,
  Wifi,
  X,
} from 'lucide-react';
import { BrandLogo } from '@/components/ui/BrandLogo';
import { Modal } from '@/components/ui/Modal';
import { StaffRole, useApp } from '@/context/AppContext';
import { isSupabaseConfigured } from '@/lib/supabase';

export const CommandCentreLayout: React.FC = () => {
  const {
    theme,
    toggleTheme,
    sidebarCollapsed,
    setSidebarCollapsed,
    mobileNavOpen,
    setMobileNavOpen,
    operatorProfile,
    hasPhiAccess,
    setHasPhiAccess,
    staffRole,
    setStaffRole,
    authSession,
    signInWithSupabase,
    signUpWithSupabase,
    signOutFromSupabase,
    resetPasswordWithSupabase,
    backendMode,
    escalations,
    notifications,
    markNotificationRead,
    patients,
    doctors,
    settings,
  } = useApp();

  const navigate = useNavigate();
  const [searchQuery, setSearchQuery] = useState('');
  const [searchFocused, setSearchFocused] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authMode, setAuthMode] = useState<'login' | 'signup' | 'reset'>('login');
  const [authEmail, setAuthEmail] = useState('');
  const [authPassword, setAuthPassword] = useState('');
  const [authFullName, setAuthFullName] = useState('');
  const [authRole] = useState<StaffRole>('receptionist');
  const [authSubmitting, setAuthSubmitting] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [now, setNow] = useState(new Date());

  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 30000);
    const openAuth = () => {
      setAuthError(null);
      setAuthModalOpen(true);
    };
    window.addEventListener('mediflow:open-auth', openAuth);
    return () => {
      clearInterval(timer);
      window.removeEventListener('mediflow:open-auth', openAuth);
    };
  }, []);

  const activeEscalationsCount = useMemo(
    () => escalations.filter((e) => e.handoffStatus !== 'Resolved').length,
    [escalations]
  );

  const unreadNotifsCount = useMemo(
    () => notifications.filter((n) => !n.read).length,
    [notifications]
  );

  const navItems = [
    { to: '/app', label: 'Overview', icon: LayoutDashboard, end: true },
    { to: '/app/live-voice', label: 'Live Voice Calls', icon: PhoneCall, badge: 'LIVE', badgeColor: 'teal' },
    { to: '/app/patients', label: 'Patient Management', icon: Users },
    { to: '/app/appointments', label: 'Appointments', icon: CalendarDays },
    { to: '/app/doctors', label: 'Doctors & Departments', icon: Stethoscope },
    { to: '/app/journey', label: 'Patient Journey', icon: Activity },
    {
      to: '/app/escalations',
      label: 'Emergency Escalations',
      icon: ShieldAlert,
      badge: activeEscalationsCount > 0 ? String(activeEscalationsCount) : undefined,
      badgeColor: 'emergency',
    },
    { to: '/app/knowledge-base', label: 'Hospital Knowledge Base', icon: BookOpen },
    {
      to: '/app/notifications',
      label: 'Notifications',
      icon: Bell,
      badge: unreadNotifsCount > 0 ? String(unreadNotifsCount) : undefined,
      badgeColor: 'amber',
    },
    { to: '/app/analytics', label: 'Analytics & Reports', icon: BarChart3 },
    { to: '/app/audit', label: 'Audit History', icon: History },
    { to: '/app/settings', label: 'Settings', icon: Settings },
  ];

  const searchResults = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return [];
    const matchedPatients = patients
      .filter(
        (p) =>
          p.fullName.toLowerCase().includes(q) ||
          p.mrn.toLowerCase().includes(q) ||
          p.primaryDepartment.toLowerCase().includes(q)
      )
      .slice(0, 3)
      .map((p) => ({
        id: p.id,
        title: p.fullName,
        sub: `${p.mrn} · ${p.primaryDepartment}`,
        to: '/app/patients',
        tag: 'Patient',
      }));

    const matchedDoctors = doctors
      .filter(
        (d) =>
          d.name.toLowerCase().includes(q) ||
          d.departmentName.toLowerCase().includes(q)
      )
      .slice(0, 3)
      .map((d) => ({
        id: d.id,
        title: d.name,
        sub: `${d.departmentName} · ${d.room}`,
        to: '/app/doctors',
        tag: 'Doctor',
      }));

    return [...matchedPatients, ...matchedDoctors];
  }, [searchQuery, patients, doctors]);

  const formattedDate = now.toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
  const formattedTime = now.toLocaleTimeString('en-US', {
    hour: '2-digit',
    minute: '2-digit',
  });

  const SidebarContent = (
    <div className="flex h-full flex-col bg-[#142C45] text-slate-100">
      {/* Logo + Collapse */}
      <div className="flex h-16 items-center justify-between border-b border-white/10 px-4">
        <Link to="/" className="overflow-hidden">
          <BrandLogo compact={sidebarCollapsed} inverted />
        </Link>
        <button
          type="button"
          onClick={() => setSidebarCollapsed(!sidebarCollapsed)}
          aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          className="hidden rounded-lg p-1.5 text-slate-300 transition-colors hover:bg-white/10 hover:text-white lg:inline-flex"
        >
          {sidebarCollapsed ? (
            <ChevronRight className="h-4 w-4" />
          ) : (
            <ChevronLeft className="h-4 w-4" />
          )}
        </button>
        <button
          type="button"
          onClick={() => setMobileNavOpen(false)}
          aria-label="Close navigation menu"
          className="rounded-lg p-1.5 text-slate-300 hover:bg-white/10 lg:hidden"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Hospital Identity */}
      {!sidebarCollapsed && (
        <div className="mx-3 mt-3 rounded-lg border border-white/10 bg-white/5 px-3 py-2.5">
          <div className="flex items-center gap-2 text-[11px] font-semibold text-[#5EEAD4]">
            <Building2 className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">{settings.facilityCode}</span>
          </div>
          <p className="mt-0.5 truncate text-xs font-medium text-white">
            {settings.hospitalName}
          </p>
        </div>
      )}

      {/* Navigation */}
      <nav className="mt-3 flex-1 space-y-0.5 overflow-y-auto px-2.5 pb-4" aria-label="Hospital Command Navigation">
        {navItems.map((item) => {
          const Icon = item.icon;
          return (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              onClick={() => setMobileNavOpen(false)}
              title={sidebarCollapsed ? item.label : undefined}
              className={({ isActive }) =>
                `group flex items-center justify-between rounded-lg px-2.5 py-2 text-[13px] font-medium transition-colors ${
                  isActive
                    ? 'bg-[#159D98] text-white shadow-subtle'
                    : 'text-slate-300 hover:bg-white/10 hover:text-white'
                }`
              }
            >
              <div className="flex min-w-0 items-center gap-2.5">
                <Icon className="h-4 w-4 shrink-0" />
                {!sidebarCollapsed && <span className="truncate">{item.label}</span>}
              </div>
              {!sidebarCollapsed && item.badge && (
                <span
                  className={`ml-2 shrink-0 rounded px-1.5 py-0.5 text-[10px] font-bold ${
                    item.badgeColor === 'emergency'
                      ? 'bg-[#D94848] text-white'
                      : item.badgeColor === 'teal'
                      ? 'bg-white/20 text-white'
                      : 'bg-[#E8A23A] text-[#142C45]'
                  }`}
                >
                  {item.badge}
                </span>
              )}
            </NavLink>
          );
        })}
      </nav>

      {/* Bottom Profile & Landing Link */}
      <div className="border-t border-white/10 p-3">
        {!sidebarCollapsed && (
          <Link
            to="/"
            className="mb-2.5 flex items-center justify-between rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 text-[11px] font-medium text-slate-300 transition-colors hover:bg-white/10 hover:text-white"
          >
            <span>Public Showcase Site</span>
            <ExternalLink className="h-3 w-3" />
          </Link>
        )}
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#203D58] text-xs font-bold text-[#5EEAD4] ring-1 ring-white/15">
            {operatorProfile.initials}
          </div>
          {!sidebarCollapsed && (
            <div className="min-w-0 flex-1">
              <p className="truncate text-xs font-semibold text-white">{operatorProfile.name}</p>
              <p className="truncate text-[10px] text-slate-400">{operatorProfile.role}</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );

  return (
    <div className="flex h-screen overflow-hidden bg-canvas text-ink-primary">
      {/* Desktop Sidebar */}
      <aside
        className={`hidden shrink-0 border-r border-line transition-all duration-200 lg:block ${
          sidebarCollapsed ? 'w-[72px]' : 'w-64'
        }`}
      >
        {SidebarContent}
      </aside>

      {/* Mobile Drawer */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div
            className="fixed inset-0 bg-[#0E1F31]/60 backdrop-blur-xs"
            onClick={() => setMobileNavOpen(false)}
          />
          <aside className="relative z-10 w-64 shrink-0">{SidebarContent}</aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* Top Navigation Bar */}
        <header className="z-30 flex h-16 shrink-0 items-center justify-between gap-3 border-b border-line bg-canvas-surface px-4 sm:px-6">
          <div className="flex flex-1 items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              aria-label="Open navigation menu"
              className="rounded-lg border border-line p-2 text-ink-secondary hover:bg-canvas-subtle lg:hidden"
            >
              <Menu className="h-4 w-4" />
            </button>

            {/* Global Search */}
            <div className="relative w-full max-w-md">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onFocus={() => setSearchFocused(true)}
                onBlur={() => setTimeout(() => setSearchFocused(false), 180)}
                placeholder="Search patients, MRN, doctors, departments..."
                aria-label="Global hospital search"
                className="h-9 w-full rounded-lg border border-line bg-canvas-subtle/60 pl-9 pr-3 text-xs text-ink-primary placeholder:text-ink-muted focus:border-[#159D98] focus:bg-canvas-surface focus:outline-none"
              />
              {searchFocused && searchQuery.trim().length > 0 && (
                <div className="absolute left-0 right-0 top-11 z-40 rounded-xl border border-line bg-canvas-surface p-1.5 shadow-elevated">
                  {searchResults.length === 0 ? (
                    <p className="px-3 py-2.5 text-xs text-ink-secondary">
                      No matching patient or physician records.
                    </p>
                  ) : (
                    searchResults.map((res) => (
                      <button
                        key={res.id}
                        type="button"
                        onMouseDown={() => {
                          navigate(res.to);
                          setSearchQuery('');
                        }}
                        className="flex w-full items-center justify-between rounded-lg px-3 py-2 text-left transition-colors hover:bg-canvas-subtle"
                      >
                        <div>
                          <p className="text-xs font-semibold text-ink-primary">{res.title}</p>
                          <p className="text-[11px] text-ink-secondary">{res.sub}</p>
                        </div>
                        <span className="rounded bg-canvas-subtle px-2 py-0.5 text-[10px] font-semibold text-ink-secondary">
                          {res.tag}
                        </span>
                      </button>
                    ))
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Right Controls */}
          <div className="flex items-center gap-2 sm:gap-3">
            {/* Date & Time */}
            <div className="hidden text-right xl:block">
              <p className="text-xs font-semibold text-ink-primary tabular-nums-clinical">
                {formattedTime}
              </p>
              <p className="text-[10px] text-ink-secondary">{formattedDate}</p>
            </div>

            {/* Connection Status */}
            <div
              title={
                backendMode === 'fastapi-supabase'
                  ? 'FastAPI + Supabase PostgreSQL & Realtime active'
                  : backendMode === 'fastapi-sqlite'
                  ? 'FastAPI + SQLite transactional persistence active'
                  : 'Demonstration mode (offline fallback)'
              }
              className="hidden items-center gap-1.5 rounded-lg border border-[#BDE5DF] bg-[#E7F5F2] px-2.5 py-1.5 text-[11px] font-semibold text-[#0E7470] dark:border-[#159D98]/30 dark:bg-[#159D98]/15 dark:text-[#5EEAD4] sm:inline-flex"
            >
              <Wifi className="h-3.5 w-3.5" />
              <span>
                {backendMode === 'fastapi-supabase'
                  ? 'Supabase Live'
                  : backendMode === 'fastapi-sqlite'
                  ? 'FastAPI · DB Sync'
                  : 'Demo Mode'}
              </span>
            </div>

            {/* Notifications */}
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setNotifOpen(!notifOpen);
                  setProfileOpen(false);
                }}
                aria-label="Open notifications"
                className="relative flex h-9 w-9 items-center justify-center rounded-lg border border-line bg-canvas-surface text-ink-secondary transition-colors hover:bg-canvas-subtle hover:text-ink-primary"
              >
                <Bell className="h-4 w-4" />
                {unreadNotifsCount > 0 && (
                  <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-[#D94848] px-1 text-[10px] font-bold text-white">
                    {unreadNotifsCount}
                  </span>
                )}
              </button>

              {notifOpen && (
                <div className="absolute right-0 top-11 z-40 w-80 rounded-xl border border-line bg-canvas-surface p-3 shadow-elevated">
                  <div className="flex items-center justify-between border-b border-line pb-2">
                    <span className="text-xs font-bold text-ink-primary">Command Alerts</span>
                    <Link
                      to="/app/notifications"
                      onClick={() => setNotifOpen(false)}
                      className="text-[11px] font-semibold text-[#159D98] hover:underline"
                    >
                      View all
                    </Link>
                  </div>
                  <div className="mt-2 max-h-64 space-y-1.5 overflow-y-auto">
                    {notifications.slice(0, 4).map((n) => (
                      <button
                        key={n.id}
                        type="button"
                        onClick={() => {
                          markNotificationRead(n.id);
                          setNotifOpen(false);
                          if (n.route) navigate(n.route);
                        }}
                        className={`w-full rounded-lg p-2.5 text-left transition-colors hover:bg-canvas-subtle ${
                          !n.read ? 'bg-canvas-subtle/60' : ''
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-ink-primary">{n.title}</span>
                          {!n.read && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#159D98]" />}
                        </div>
                        <p className="mt-0.5 line-clamp-2 text-[11px] text-ink-secondary">
                          {n.description}
                        </p>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Theme Switch */}
            <button
              type="button"
              onClick={toggleTheme}
              aria-label="Toggle color theme"
              className="flex h-9 w-9 items-center justify-center rounded-lg border border-line bg-canvas-surface text-ink-secondary transition-colors hover:bg-canvas-subtle hover:text-ink-primary"
            >
              {theme === 'light' ? <Moon className="h-4 w-4" /> : <Sun className="h-4 w-4" />}
            </button>

            {/* Quick Sign-In Button when unauthenticated */}
            {isSupabaseConfigured && !authSession.isAuthenticated && (
              <button
                type="button"
                onClick={() => {
                  setAuthError(null);
                  setAuthModalOpen(true);
                }}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#142C45] px-3 text-xs font-semibold text-white transition-colors hover:bg-[#203D58]"
              >
                Sign In
              </button>
            )}

            {/* User Profile */}
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setProfileOpen(!profileOpen);
                  setNotifOpen(false);
                }}
                className="flex items-center gap-2 rounded-lg border border-line bg-canvas-surface px-2.5 py-1.5 text-left transition-colors hover:bg-canvas-subtle"
              >
                <div className="flex h-6 w-6 items-center justify-center rounded-md bg-[#142C45] text-[10px] font-bold text-white">
                  {operatorProfile.initials}
                </div>
                <span className="hidden text-xs font-semibold text-ink-primary md:inline">
                  {operatorProfile.name}
                </span>
              </button>

              {profileOpen && (
                <div className="absolute right-0 top-11 z-40 w-64 rounded-xl border border-line bg-canvas-surface p-3 shadow-elevated">
                  <p className="text-xs font-bold text-ink-primary">{operatorProfile.name}</p>
                  <p className="text-[11px] text-ink-secondary">{operatorProfile.role}</p>
                  <p className="mt-1 text-[10px] text-ink-muted">{operatorProfile.shift}</p>

                  <div className="mt-3 border-t border-line pt-3">
                    <label className="block text-[11px] font-semibold text-ink-primary">
                      Active Hospital Role (RBAC)
                    </label>
                    <select
                      value={staffRole}
                      onChange={(e) => setStaffRole(e.target.value as StaffRole)}
                      className="mt-1 h-8 w-full rounded-lg border border-line bg-canvas px-2 text-xs text-ink-primary focus:border-[#159D98] focus:outline-none"
                    >
                      <option value="supervisor">Supervisor</option>
                      <option value="admin">Administrator</option>
                      <option value="receptionist">Receptionist</option>
                      <option value="doctor">Doctor</option>
                      <option value="nurse">Nurse</option>
                    </select>
                  </div>

                  <div className="mt-3 border-t border-line pt-3">
                    <label className="flex cursor-pointer items-center justify-between text-xs">
                      <span className="font-medium text-ink-primary">Full PHI Contact Access</span>
                      <input
                        type="checkbox"
                        checked={hasPhiAccess}
                        onChange={(e) => setHasPhiAccess(e.target.checked)}
                        className="h-4 w-4 accent-[#159D98]"
                      />
                    </label>
                    <p className="mt-1 text-[10px] text-ink-secondary">
                      Toggle to preview permission-masked contact details in Escalation Centre.
                    </p>
                  </div>

                  {isSupabaseConfigured && (
                    <div className="mt-3 border-t border-line pt-3">
                      {authSession.isAuthenticated ? (
                        <div className="space-y-2">
                          <p className="text-[11px] font-semibold text-[#159D98]">
                            Signed in: {authSession.email}
                          </p>
                          <button
                            type="button"
                            onClick={() => {
                              setProfileOpen(false);
                              void signOutFromSupabase();
                            }}
                            className="w-full rounded-lg border border-line bg-canvas-subtle py-1.5 text-xs font-semibold text-ink-primary hover:bg-canvas"
                          >
                            Sign Out (Supabase Auth)
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            setProfileOpen(false);
                            setAuthError(null);
                            setAuthModalOpen(true);
                          }}
                          className="w-full rounded-lg bg-[#142C45] py-1.5 text-xs font-semibold text-white hover:bg-[#203D58]"
                        >
                          Staff Sign In / Sign Up
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </header>

        {/* Scrollable Workspace */}
        <main className="flex-1 overflow-y-auto p-4 sm:p-6">
          <div className="mx-auto max-w-[1440px]">
            <Outlet />
          </div>
        </main>
      </div>

      {/* Supabase Staff Auth Modal */}
      <Modal
        open={authModalOpen}
        onClose={() => setAuthModalOpen(false)}
        title={
          authMode === 'login'
            ? 'Hospital Staff Sign In'
            : authMode === 'signup'
            ? 'Create Account'
            : 'Reset Password'
        }
        subtitle="Authenticates via Supabase Auth and enforces database Row Level Security."
        size="sm"
      >
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            setAuthSubmitting(true);
            setAuthError(null);
            try {
              if (authMode === 'login') {
                await signInWithSupabase(authEmail, authPassword);
              } else if (authMode === 'signup') {
                await signUpWithSupabase(authEmail, authPassword, authFullName, authRole);
              } else {
                await resetPasswordWithSupabase(authEmail);
              }
              setAuthModalOpen(false);
            } catch (err) {
              setAuthError(err instanceof Error ? err.message : 'Authentication failed.');
            } finally {
              setAuthSubmitting(false);
            }
          }}
          className="space-y-3.5 text-xs"
        >
          <div className="flex rounded-lg border border-line bg-canvas p-0.5">
            {(
              [
                ['login', 'Sign In'],
                ['signup', 'Sign Up'],
                ['reset', 'Recover'],
              ] as const
            ).map(([m, lbl]) => (
              <button
                key={m}
                type="button"
                onClick={() => {
                  setAuthMode(m);
                  setAuthError(null);
                }}
                className={`flex-1 rounded-md py-1.5 text-xs font-semibold ${
                  authMode === m
                    ? 'bg-[#142C45] text-white dark:bg-[#159D98]'
                    : 'text-ink-secondary'
                }`}
              >
                {lbl}
              </button>
            ))}
          </div>

          {authError && (
            <div className="rounded-lg border border-[#D94848]/40 bg-red-50/70 p-2.5 text-[11px] text-[#B91C1C] dark:bg-[#D94848]/15 dark:text-red-200">
              {authError}
            </div>
          )}

          {authMode === 'signup' && (
            <>
              <div>
                <label className="block font-semibold text-ink-primary">Full Name</label>
                <input
                  required
                  type="text"
                  value={authFullName}
                  onChange={(e) => setAuthFullName(e.target.value)}
                  placeholder="Dr. Jordan Hale"
                  className="mt-1 h-9 w-full rounded-lg border border-line bg-canvas px-3 text-xs text-ink-primary focus:border-[#159D98] focus:outline-none"
                />
              </div>
              <div className="rounded-lg border border-line bg-canvas-subtle/60 p-2.5 text-[11px] text-ink-secondary">
                Self-registered accounts start with minimal privileges. Hospital staff roles must be granted by an Administrator.
              </div>
            </>
          )}

          <div>
            <label className="block font-semibold text-ink-primary">Work Email</label>
            <input
              required
              type="email"
              value={authEmail}
              onChange={(e) => setAuthEmail(e.target.value)}
              placeholder="staff@stjude-hospital.org"
              className="mt-1 h-9 w-full rounded-lg border border-line bg-canvas px-3 text-xs text-ink-primary focus:border-[#159D98] focus:outline-none"
            />
          </div>

          {authMode !== 'reset' && (
            <div>
              <label className="block font-semibold text-ink-primary">Password</label>
              <input
                required
                minLength={6}
                type="password"
                value={authPassword}
                onChange={(e) => setAuthPassword(e.target.value)}
                placeholder="Minimum 6 characters"
                className="mt-1 h-9 w-full rounded-lg border border-line bg-canvas px-3 text-xs text-ink-primary focus:border-[#159D98] focus:outline-none"
              />
            </div>
          )}

          <button
            type="submit"
            disabled={authSubmitting}
            className="w-full rounded-lg bg-[#159D98] py-2 text-xs font-semibold text-white hover:bg-[#11837F] disabled:opacity-50"
          >
            {authSubmitting
              ? 'Processing...'
              : authMode === 'login'
              ? 'Sign In to Command Centre'
              : authMode === 'signup'
              ? 'Create Account'
              : 'Send Password Reset Email'}
          </button>
        </form>
      </Modal>
    </div>
  );
};
