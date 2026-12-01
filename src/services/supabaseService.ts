import { RealtimeChannel } from '@supabase/supabase-js';
import { isSupabaseConfigured, supabase } from '@/lib/supabase';

export interface SupabaseAuthProfile {
  id: string;
  full_name: string;
  email: string;
  role: 'admin' | 'receptionist' | 'doctor' | 'nurse' | 'supervisor' | 'patient';
  department?: string;
}

export const supabaseService = {
  isConfigured: () => isSupabaseConfigured,

  async getSession() {
    if (!supabase) return null;
    const { data } = await supabase.auth.getSession();
    return data.session;
  },

  async signInWithPassword(email: string, password: string) {
    if (!supabase) throw new Error('Supabase client not configured.');
    const { data, error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) throw error;
    return data;
  },

  async signUp(email: string, password: string, fullName: string, role: string) {
    if (!supabase) throw new Error('Supabase client not configured.');
    const { data, error } = await supabase.auth.signUp({
      email,
      password,
      options: {
        data: {
          full_name: fullName,
          role,
        },
      },
    });
    if (error) throw error;
    return data;
  },

  async getAccessToken(): Promise<string | null> {
    if (!supabase) return null;
    const { data } = await supabase.auth.getSession();
    return data.session?.access_token || null;
  },

  async resetPasswordForEmail(email: string) {
    if (!supabase) throw new Error('Supabase client not configured.');
    const redirectTo = `${window.location.origin}/app`;
    const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo });
    if (error) throw error;
  },

  async signOut() {
    if (!supabase) return;
    await supabase.auth.signOut();
  },

  onAuthStateChange(callback: () => void) {
    if (!supabase) return null;
    const { data } = supabase.auth.onAuthStateChange(() => {
      callback();
    });
    return data.subscription;
  },

  async getCurrentProfile(userId: string): Promise<SupabaseAuthProfile | null> {
    if (!supabase) return null;
    const { data, error } = await supabase
      .from('profiles')
      .select('id, full_name, email, role, department')
      .eq('id', userId)
      .single();
    if (error) return null;
    return data as SupabaseAuthProfile;
  },

  // Reusable database helpers
  async fetchPatients() {
    if (!supabase) return [];
    const { data, error } = await supabase
      .from('patients')
      .select('*')
      .order('created_at', { ascending: false });
    if (error) throw error;
    return data || [];
  },

  async fetchDoctors() {
    if (!supabase) return [];
    const { data, error } = await supabase
      .from('doctors')
      .select('*, departments(department_name)')
      .order('full_name');
    if (error) throw error;
    return data || [];
  },

  async fetchDepartments() {
    if (!supabase) return [];
    const { data, error } = await supabase
      .from('departments')
      .select('*')
      .order('department_name');
    if (error) throw error;
    return data || [];
  },

  async fetchAppointments() {
    if (!supabase) return [];
    const { data, error } = await supabase
      .from('appointments')
      .select('*, patients(full_name, patient_code), doctors(full_name, room), departments(department_name)')
      .order('appointment_date', { ascending: true });
    if (error) throw error;
    return data || [];
  },

  async fetchJourneys() {
    if (!supabase) return [];
    const { data, error } = await supabase
      .from('patient_journeys')
      .select('*, patients(full_name, patient_code, primary_department), journey_events(*)')
      .order('updated_at', { ascending: false });
    if (error) throw error;
    return data || [];
  },

  async fetchEscalations() {
    if (!supabase) return [];
    const { data, error } = await supabase
      .from('emergency_escalations')
      .select('*, patients(full_name, patient_code, phone, email)')
      .order('created_at', { ascending: false });
    if (error) throw error;
    return data || [];
  },

  async fetchNotifications() {
    if (!supabase) return [];
    const { data, error } = await supabase
      .from('notifications')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(40);
    if (error) throw error;
    return data || [];
  },

  async fetchKnowledgeDocuments() {
    if (!supabase) return [];
    const { data, error } = await supabase
      .from('knowledge_documents')
      .select('*')
      .order('updated_at', { ascending: false });
    if (error) throw error;
    return data || [];
  },

  async fetchAuditLogs() {
    if (!supabase) return [];
    const { data, error } = await supabase
      .from('audit_logs')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(100);
    if (error) throw error;
    return data || [];
  },

  /**
   * Single consolidated Realtime subscription channel covering all command-centre tables.
   * Avoids redundant per-component subscriptions and excessive queries.
   */
  subscribeCommandCentreRealtime(onTableChange: (table: string) => void): RealtimeChannel | null {
    if (!supabase) return null;
    const channel = supabase
      .channel('mediflow-command-realtime')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'appointments' }, () =>
        onTableChange('appointments')
      )
      .on('postgres_changes', { event: '*', schema: 'public', table: 'patients' }, () =>
        onTableChange('patients')
      )
      .on('postgres_changes', { event: '*', schema: 'public', table: 'conversations' }, () =>
        onTableChange('conversations')
      )
      .on('postgres_changes', { event: '*', schema: 'public', table: 'patient_journeys' }, () =>
        onTableChange('patient_journeys')
      )
      .on('postgres_changes', { event: '*', schema: 'public', table: 'journey_events' }, () =>
        onTableChange('journey_events')
      )
      .on('postgres_changes', { event: '*', schema: 'public', table: 'emergency_escalations' }, () =>
        onTableChange('emergency_escalations')
      )
      .on('postgres_changes', { event: '*', schema: 'public', table: 'notifications' }, () =>
        onTableChange('notifications')
      )
      .subscribe();

    return channel;
  },

  unsubscribeChannel(channel: RealtimeChannel | null) {
    if (!supabase || !channel) return;
    void supabase.removeChannel(channel);
  },
};
