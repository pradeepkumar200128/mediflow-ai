import React from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AppProvider } from '@/context/AppContext';
import { ToastContainer } from '@/components/ui/ToastContainer';
import { CommandCentreLayout } from '@/components/layout/CommandCentreLayout';
import { LandingPage } from '@/pages/LandingPage';
import { OverviewPage } from '@/pages/OverviewPage';
import { LiveVoicePage } from '@/pages/LiveVoicePage';
import { PatientsPage } from '@/pages/PatientsPage';
import { AppointmentsPage } from '@/pages/AppointmentsPage';
import { DoctorsPage } from '@/pages/DoctorsPage';
import { JourneyPage } from '@/pages/JourneyPage';
import { EscalationsPage } from '@/pages/EscalationsPage';
import { KnowledgeBasePage } from '@/pages/KnowledgeBasePage';
import { NotificationsPage } from '@/pages/NotificationsPage';
import { AnalyticsPage } from '@/pages/AnalyticsPage';
import { AuditHistoryPage } from '@/pages/AuditHistoryPage';
import { SettingsPage } from '@/pages/SettingsPage';

export function App() {
  return (
    <AppProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/" element={<LandingPage />} />

          <Route path="/app" element={<CommandCentreLayout />}>
            <Route index element={<OverviewPage />} />
            <Route path="live-voice" element={<LiveVoicePage />} />
            <Route path="patients" element={<PatientsPage />} />
            <Route path="appointments" element={<AppointmentsPage />} />
            <Route path="doctors" element={<DoctorsPage />} />
            <Route path="journey" element={<JourneyPage />} />
            <Route path="escalations" element={<EscalationsPage />} />
            <Route path="knowledge-base" element={<KnowledgeBasePage />} />
            <Route path="notifications" element={<NotificationsPage />} />
            <Route path="analytics" element={<AnalyticsPage />} />
            <Route path="audit" element={<AuditHistoryPage />} />
            <Route path="settings" element={<SettingsPage />} />
          </Route>

          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
      <ToastContainer />
    </AppProvider>
  );
}

export default App;
