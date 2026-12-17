/**
 * ClinicQueue — Cloudflare Worker Client Adapter (Web Portal)
 *
 * Provides a strongly-typed API client for Cloudflare D1/DO backend services:
 *   - First-party authentication (PATIENT self-registration, login, single-flight token rotation, password reset, staff invitations, OIDC claim)
 *   - Master Licence status verification (/v1/licence/status)
 *   - Full clinic, doctor, receptionist, availability, patient directory, campaign & voice alert endpoints
 *   - Authoritative queue transitions and bookings routed through ClinicQueueRoom Durable Objects
 *   - Authenticated hibernated WebSocket live queue subscription with REAUTHENTICATE & auto-reconnect
 *   - Zero mock data or Firebase fallback (fails closed on network/auth/licence errors)
 */

import {
  Appointment,
  AuditLog,
  AvailabilityPlan,
  AvailabilityStatus,
  BookingSource,
  Clinic,
  ConsultationStatus,
  DoctorAvailabilityPlan,
  DoctorLocationStatus,
  DoctorProfile,
  MobileOwnership,
  OverrideType,
  PatientProfileRecord,
  PaymentMethod,
  PaymentStatus,
  QueueStatus,
  ReceptionistProfile,
  VoiceAlertLogRecord,
} from '../domain/models';

export interface AuthTokens {
  accessToken: string;
  refreshToken?: string;
  expiresIn?: number;
}

export interface UserProfile {
  uid: string;
  email: string;
  role: 'PATIENT' | 'DOCTOR' | 'RECEPTIONIST' | 'ADMIN';
  clinicId?: string | null;
}

export interface AuthSessionResponse {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  user: UserProfile;
}

export interface CloudflareApiConfig {
  baseUrl?: string;
  wsBaseUrl?: string;
  onUnauthorized?: () => void;
}

const CF_SESSION_STORAGE_KEY = 'clinicqueue_cf_web_session_v1';

interface StoredSessionPayload {
  accessToken: string;
  refreshToken: string;
  user: UserProfile;
}

export class CloudflareClinicApi {
  private baseUrl: string;
  private wsBaseUrl: string;
  private accessToken: string | null = null;
  private refreshToken: string | null = null;
  private currentUser: UserProfile | null = null;
  private refreshInFlight: Promise<boolean> | null = null;
  private onUnauthorized?: () => void;

  constructor(config: CloudflareApiConfig = {}) {
    const rawBase = config.baseUrl || (import.meta.env?.VITE_CLOUDFLARE_API_URL as string) || '';
    this.baseUrl = rawBase.replace(/\/+$/, '');
    const wsDefault = this.baseUrl.replace(/^http:/, 'ws:').replace(/^https:/, 'wss:');
    this.wsBaseUrl = (config.wsBaseUrl || (import.meta.env?.VITE_CLOUDFLARE_WS_URL as string) || wsDefault).replace(/\/+$/, '');
    this.onUnauthorized = config.onUnauthorized;
    this.restoreFromStorage();
  }

  private assertConfigured() {
    if (!this.baseUrl) {
      throw new Error('CLOUDFLARE_API_URL_NOT_CONFIGURED');
    }
  }

  private persistToStorage() {
    try {
      if (typeof localStorage === 'undefined') return;
      if (this.accessToken && this.refreshToken && this.currentUser) {
        const payload: StoredSessionPayload = {
          accessToken: this.accessToken,
          refreshToken: this.refreshToken,
          user: this.currentUser,
        };
        localStorage.setItem(CF_SESSION_STORAGE_KEY, JSON.stringify(payload));
      } else {
        localStorage.removeItem(CF_SESSION_STORAGE_KEY);
      }
    } catch {
      // Ignore storage quota / privacy mode restrictions
    }
  }

  private restoreFromStorage() {
    try {
      if (typeof localStorage === 'undefined') return;
      const raw = localStorage.getItem(CF_SESSION_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as Partial<StoredSessionPayload>;
      if (parsed?.accessToken && parsed?.refreshToken && parsed?.user?.uid) {
        this.accessToken = parsed.accessToken;
        this.refreshToken = parsed.refreshToken;
        this.currentUser = parsed.user;
      }
    } catch {
      // Ignore malformed storage
    }
  }

  setTokens(tokens: AuthTokens, user?: UserProfile | null) {
    if (!tokens?.accessToken || typeof tokens.accessToken !== 'string') {
      throw new Error('INVALID_AUTH_TOKENS');
    }
    this.accessToken = tokens.accessToken;
    if (tokens.refreshToken) {
      this.refreshToken = tokens.refreshToken;
    }
    if (user !== undefined) {
      this.currentUser = user;
    }
    this.persistToStorage();
  }

  clearTokens() {
    this.accessToken = null;
    this.refreshToken = null;
    this.currentUser = null;
    this.persistToStorage();
  }

  getAccessToken(): string | null {
    return this.accessToken;
  }

  getCachedUser(): UserProfile | null {
    return this.currentUser;
  }

  private async request<T>(endpoint: string, options: RequestInit = {}): Promise<T> {
    this.assertConfigured();
    const url = `${this.baseUrl}${endpoint.startsWith('/') ? '' : '/'}${endpoint}`;
    const headers = new Headers(options.headers || {});
    if (!headers.has('Content-Type') && options.body) {
      headers.set('Content-Type', 'application/json');
    }

    const sentAccessToken = this.accessToken;
    if (sentAccessToken && !headers.has('Authorization')) {
      headers.set('Authorization', `Bearer ${sentAccessToken}`);
    }

    const response = await fetch(url, { ...options, headers });

    if (response.status === 401) {
      if (
        this.refreshToken &&
        !endpoint.includes('/v1/auth/refresh') &&
        !endpoint.includes('/v1/auth/login') &&
        !endpoint.includes('/v1/licence/status')
      ) {
        const refreshed = await this.refreshSession(sentAccessToken);
        if (refreshed && this.accessToken) {
          headers.set('Authorization', `Bearer ${this.accessToken}`);
          const retryRes = await fetch(url, { ...options, headers });
          if (retryRes.ok) {
            return (await retryRes.json()) as T;
          }
        }
      }
      if (!endpoint.includes('/v1/licence/status')) {
        this.clearTokens();
        this.onUnauthorized?.();
      }
      throw new Error('UNAUTHORIZED');
    }

    if (!response.ok) {
      let errPayload: { error?: string } = {};
      try {
        errPayload = (await response.json()) as { error?: string };
      } catch {
        // Non-JSON error response
      }
      throw new Error(errPayload.error || `HTTP_ERROR_${response.status}`);
    }

    return (await response.json()) as T;
  }

  async refreshSession(failedAccessToken: string | null = null): Promise<boolean> {
    if (this.accessToken && failedAccessToken && this.accessToken !== failedAccessToken) {
      return true;
    }
    if (this.refreshInFlight) {
      return this.refreshInFlight;
    }

    const activeRefreshToken = this.refreshToken;
    if (!activeRefreshToken) return false;

    let promise: Promise<boolean> | null = null;
    promise = (async () => {
      try {
        const res = await fetch(`${this.baseUrl}/v1/auth/refresh`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ refreshToken: activeRefreshToken }),
        });
        if (!res.ok) return false;
        const data = (await res.json()) as Partial<AuthSessionResponse>;
        if (!data.accessToken || typeof data.accessToken !== 'string') {
          return false;
        }
        this.accessToken = data.accessToken;
        if (data.refreshToken && typeof data.refreshToken === 'string') {
          this.refreshToken = data.refreshToken;
        }
        if (data.user) {
          this.currentUser = data.user;
        }
        this.persistToStorage();
        return true;
      } catch {
        return false;
      } finally {
        if (this.refreshInFlight === promise) {
          this.refreshInFlight = null;
        }
      }
    })();

    this.refreshInFlight = promise;
    return promise;
  }

  // --------------------------------------------------------------------------
  // 1. Authentication, Password Reset, Account Claim & Licence
  // --------------------------------------------------------------------------
  async register(params: { email: string; password: string }) {
    return this.request<{ uid: string; email: string; role: 'PATIENT'; user: UserProfile }>('/v1/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        email: params.email,
        password: params.password,
        role: 'PATIENT',
      }),
    });
  }

  async login(params: { email: string; password: string }): Promise<AuthSessionResponse> {
    const res = await this.request<AuthSessionResponse>('/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify(params),
    });
    if (!res?.accessToken || !res?.refreshToken || !res?.user?.uid) {
      throw new Error('INVALID_AUTH_RESPONSE');
    }
    this.setTokens(
      {
        accessToken: res.accessToken,
        refreshToken: res.refreshToken,
        expiresIn: res.expiresIn,
      },
      res.user,
    );
    return res;
  }

  async logout() {
    try {
      if (this.baseUrl) {
        await this.request('/v1/auth/logout', {
          method: 'POST',
          body: JSON.stringify({ refreshToken: this.refreshToken || '' }),
        }).catch(() => {});
      }
    } finally {
      this.clearTokens();
    }
  }

  async getCurrentUser() {
    const res = await this.request<{ user: UserProfile; memberships?: any[] }>('/v1/auth/me');
    if (res?.user?.uid) {
      this.currentUser = res.user;
      this.persistToStorage();
    }
    return res;
  }

  async requestPasswordReset(email: string) {
    return this.request<{ success: boolean; resetToken?: string | null }>('/v1/auth/request-password-reset', {
      method: 'POST',
      body: JSON.stringify({ email }),
    });
  }

  async resetPassword(resetToken: string, newPassword: string) {
    return this.request<{ success: boolean }>('/v1/auth/reset-password', {
      method: 'POST',
      body: JSON.stringify({ resetToken, newPassword }),
    });
  }

  async createStaffInvitation(params: {
    clinicId: string;
    targetEmail: string;
    role: 'DOCTOR' | 'RECEPTIONIST';
    targetUid?: string;
    expiresInHours?: number;
  }) {
    return this.request<{
      inviteToken: string;
      clinicId: string;
      targetEmail: string;
      role: 'DOCTOR' | 'RECEPTIONIST';
      expiresAt: string;
    }>('/v1/auth/invitations', {
      method: 'POST',
      body: JSON.stringify(params),
    });
  }

  async acceptStaffInvitation(inviteToken: string) {
    return this.request<{
      success: boolean;
      clinicId: string;
      uid: string;
      email: string;
      role: 'DOCTOR' | 'RECEPTIONIST';
    }>('/v1/auth/invitations/accept', {
      method: 'POST',
      body: JSON.stringify({ inviteToken }),
    });
  }

  async claimAccount(params: {
    rawCompoundClaimToken: string;
    verifiedIdentityProofToken: string;
    newPassword: string;
  }) {
    return this.request<{ success: boolean; claimed: boolean; uid: string; email: string; role: string }>(
      '/v1/auth/claim-account',
      {
        method: 'POST',
        body: JSON.stringify(params),
      },
    );
  }

  async getLicenceStatus(): Promise<{ status: number; bodyText: string }> {
    this.assertConfigured();
    const res = await fetch(`${this.baseUrl}/v1/licence/status`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
    });
    const bodyText = await res.text();
    return { status: res.status, bodyText };
  }

  // --------------------------------------------------------------------------
  // 2. Clinics, State, Staff & Availability Endpoints
  // --------------------------------------------------------------------------
  async listClinics() {
    return this.request<{ clinics: any[] }>('/v1/clinics');
  }

  async getClinic(clinicId: string) {
    return this.request<{ clinic: any }>(`/v1/clinics/${encodeURIComponent(clinicId)}`);
  }

  async createClinic(body: Record<string, unknown>) {
    return this.request<{ clinicId: string; clinic: any }>('/v1/clinics', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  async updateClinic(clinicId: string, body: Record<string, unknown>) {
    return this.request<{ clinic: any }>(`/v1/clinics/${encodeURIComponent(clinicId)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  }

  async getClinicState(clinicId: string, operatingDate?: string) {
    const qs = operatingDate ? `?operatingDate=${encodeURIComponent(operatingDate)}` : '';
    return this.request<{
      clinic: any;
      membership: any;
      doctors: any[];
      receptionists: any[];
      clinicAvailability: any[];
      doctorAvailability: any[];
      myAppointments: any[];
      staffAppointments: any[];
      auditLogs: any[];
      patientDirectory: any[];
      voiceAlertLogs: any[];
      campaigns: any[];
      dailyClosures: any[];
    }>(`/v1/clinics/${encodeURIComponent(clinicId)}/state${qs}`);
  }

  async getMyAppointments() {
    return this.request<{ appointments: any[] }>('/v1/appointments/mine');
  }

  async getDoctors(clinicId: string) {
    return this.request<{ doctors: any[] }>(`/v1/clinics/${encodeURIComponent(clinicId)}/doctors`);
  }

  async saveDoctor(clinicId: string, body: Record<string, unknown>) {
    return this.request<{ doctor: any }>(`/v1/clinics/${encodeURIComponent(clinicId)}/doctors`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  async setDoctorActive(clinicId: string, doctorId: string, active: boolean) {
    return this.request<{ doctorId: string; active: boolean }>(
      `/v1/clinics/${encodeURIComponent(clinicId)}/doctors/${encodeURIComponent(doctorId)}/active`,
      {
        method: 'PATCH',
        body: JSON.stringify({ active }),
      },
    );
  }

  async removeDoctor(clinicId: string, doctorId: string) {
    return this.request<{ removed: boolean; doctorId: string }>(
      `/v1/clinics/${encodeURIComponent(clinicId)}/doctors/${encodeURIComponent(doctorId)}`,
      { method: 'DELETE' },
    );
  }

  async updateDoctorLocation(clinicId: string, doctorId: string, locationStatus: string) {
    return this.request<{ updated: any }>(
      `/v1/clinics/${encodeURIComponent(clinicId)}/doctors/${encodeURIComponent(doctorId)}/location`,
      {
        method: 'PATCH',
        body: JSON.stringify({ locationStatus }),
      },
    );
  }

  async saveDoctorAvailability(clinicId: string, doctorId: string, body: Record<string, unknown>) {
    return this.request<{ updated: number }>(
      `/v1/clinics/${encodeURIComponent(clinicId)}/doctors/${encodeURIComponent(doctorId)}/availability`,
      {
        method: 'PUT',
        body: JSON.stringify(body),
      },
    );
  }

  async resetDoctorAvailability(clinicId: string, doctorId: string, dates: string[]) {
    return this.request<{ deleted: number }>(
      `/v1/clinics/${encodeURIComponent(clinicId)}/doctors/${encodeURIComponent(doctorId)}/availability`,
      {
        method: 'DELETE',
        body: JSON.stringify({ dates }),
      },
    );
  }

  async saveReceptionist(clinicId: string, body: Record<string, unknown>) {
    return this.request<{ receptionist: any }>(`/v1/clinics/${encodeURIComponent(clinicId)}/receptionists`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  async setReceptionistActive(clinicId: string, receptionistId: string, active: boolean) {
    return this.request<{ receptionistId: string; active: boolean }>(
      `/v1/clinics/${encodeURIComponent(clinicId)}/receptionists/${encodeURIComponent(receptionistId)}/active`,
      {
        method: 'PATCH',
        body: JSON.stringify({ active }),
      },
    );
  }

  async getDoctorAvailability(clinicId: string, doctorId: string, dateKey: string) {
    return this.request<{ availability: any }>(
      `/v1/clinics/${encodeURIComponent(clinicId)}/doctors/${encodeURIComponent(doctorId)}/availability/${encodeURIComponent(dateKey)}`,
    );
  }

  // --------------------------------------------------------------------------
  // 3. Appointments, Queue Transitions, Outreach & Backups
  // --------------------------------------------------------------------------
  async getAppointment(clinicId: string, appointmentId: string) {
    return this.request<{ appointment: any }>(
      `/v1/clinics/${encodeURIComponent(clinicId)}/appointments/${encodeURIComponent(appointmentId)}`,
    );
  }

  async bookOnline(input: any) {
    return this.request<{ booking: any }>('/v1/bookings/online', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  async bookWalkIn(input: any) {
    return this.request<{ booking: any }>('/v1/bookings/walk-in', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  async reassignAppointment(input: any) {
    return this.request<{ reassignment: any }>('/v1/appointments/reassign', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  async callNextPatient(params: { clinicId: string; doctorId: string; operatingDate: string }) {
    return this.request<{ called: any }>('/v1/queue/call-next', {
      method: 'POST',
      body: JSON.stringify(params),
    });
  }

  async startConsultation(params: {
    clinicId: string;
    appointmentId: string;
    previousAppointmentId?: string;
    doctorId?: string;
  }) {
    return this.request<{ consultation: any }>('/v1/queue/start-consultation', {
      method: 'POST',
      body: JSON.stringify(params),
    });
  }

  async completeConsultation(params: { clinicId: string; appointmentId: string; doctorId?: string }) {
    return this.request<{ consultation: any }>('/v1/queue/complete-consultation', {
      method: 'POST',
      body: JSON.stringify(params),
    });
  }

  async updateSessionState(params: {
    clinicId: string;
    doctorId?: string;
    consultationStatus: string;
    operatingDate: string;
    extendedHoursNote?: string | null;
  }) {
    return this.request<{ session: any }>('/v1/queue/session-state', {
      method: 'POST',
      body: JSON.stringify(params),
    });
  }

  async markAbsent(params: { clinicId: string; appointmentId: string; doctorId?: string }) {
    return this.request<{ appointment: any }>('/v1/queue/mark-absent', {
      method: 'POST',
      body: JSON.stringify(params),
    });
  }

  async markAbsentReturned(params: { clinicId: string; appointmentId: string }) {
    return this.request<{ appointment: any }>('/v1/queue/mark-absent-returned', {
      method: 'POST',
      body: JSON.stringify(params),
    });
  }

  async toggleEmergency(params: { clinicId: string; appointmentId: string; emergencyPriority?: boolean }) {
    return this.request<{ appointment: any }>('/v1/queue/toggle-emergency', {
      method: 'POST',
      body: JSON.stringify(params),
    });
  }

  async verifyPayment(params: {
    clinicId: string;
    appointmentId: string;
    arrived: boolean;
    paymentStatus: string;
    paymentMethod: string;
    paidAmountInr: number;
    refundedAmountInr: number;
    paymentReference: string;
  }) {
    return this.request<{ appointment: any }>('/v1/appointments/verify-payment', {
      method: 'POST',
      body: JSON.stringify(params),
    });
  }

  async markUpiInitiated(clinicId: string, appointmentId: string) {
    return this.request<{ appointment: any }>('/v1/appointments/mark-upi-initiated', {
      method: 'POST',
      body: JSON.stringify({ clinicId, appointmentId }),
    });
  }

  async cancelAppointment(clinicId: string, appointmentId: string) {
    return this.request<{ appointment: any }>('/v1/appointments/cancel', {
      method: 'POST',
      body: JSON.stringify({ clinicId, appointmentId }),
    });
  }

  async restorePatients(clinicId: string, patients: any[]) {
    return this.request<{ restored: number }>(`/v1/clinics/${encodeURIComponent(clinicId)}/patients/restore`, {
      method: 'POST',
      body: JSON.stringify({ patients }),
    });
  }

  async sendCampaign(clinicId: string, body: Record<string, unknown>) {
    return this.request<{ campaignId: string; status: string }>(
      `/v1/clinics/${encodeURIComponent(clinicId)}/campaigns`,
      {
        method: 'POST',
        body: JSON.stringify(body),
      },
    );
  }

  async dispatchVoiceAlerts(clinicId: string, alerts: any[]) {
    return this.request<{ dispatched: number; alertIds: string[] }>(
      `/v1/clinics/${encodeURIComponent(clinicId)}/voice-alerts`,
      {
        method: 'POST',
        body: JSON.stringify({ alerts }),
      },
    );
  }

  async getLiveQueueSnapshot(clinicId: string, doctorId: string, operatingDate: string) {
    const q = new URLSearchParams({ clinicId, doctorId, operatingDate });
    return this.request<{ snapshot: any }>(`/v1/queue/live?${q.toString()}`);
  }

  // --------------------------------------------------------------------------
  // 4. Daily Close & Reporting
  // --------------------------------------------------------------------------
  async closeDailyRegister(clinicId: string, operatingDate: string) {
    return this.request<{ alreadyClosed: boolean; closure: any }>('/v1/daily-close', {
      method: 'POST',
      body: JSON.stringify({ clinicId, operatingDate }),
    });
  }

  async getDailyReport(clinicId: string, operatingDate: string) {
    const q = new URLSearchParams({ clinicId, operatingDate });
    return this.request<{ report: any }>(`/v1/reports/daily?${q.toString()}`);
  }

  // --------------------------------------------------------------------------
  // 5. Authenticated Real-time WebSocket Queue Subscription
  // --------------------------------------------------------------------------
  subscribeQueue(
    clinicId: string,
    doctorId: string,
    operatingDate: string,
    onMessage: (data: any) => void,
    onError?: (error: any) => void,
  ): () => void {
    this.assertConfigured();
    let ws: WebSocket | null = null;
    let closedExplicitly = false;
    let pingInterval: ReturnType<typeof setInterval> | null = null;
    let reconnectTimeout: ReturnType<typeof setTimeout> | null = null;

    const connect = () => {
      if (closedExplicitly) return;
      if (!this.accessToken) {
        onError?.(new Error('UNAUTHENTICATED_WEBSOCKET'));
        return;
      }

      const q = new URLSearchParams({ clinicId, doctorId, operatingDate });
      const socketUrl = `${this.wsBaseUrl}/v1/queue/ws?${q.toString()}`;

      try {
        ws = new WebSocket(socketUrl, [`bearer.${this.accessToken}`]);
      } catch (err) {
        onError?.(err);
        return;
      }

      ws.onopen = () => {
        pingInterval = setInterval(() => {
          if (ws?.readyState === WebSocket.OPEN) {
            ws.send('PING');
          }
        }, 30000);
      };

      ws.onmessage = async (event) => {
        try {
          const parsed = JSON.parse(event.data);
          if (parsed?.type === 'ERROR' && parsed?.error === 'TOKEN_EXPIRED') {
            const refreshed = await this.refreshSession(this.accessToken);
            if (refreshed && this.accessToken && ws?.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ type: 'REAUTHENTICATE', accessToken: this.accessToken }));
              return;
            }
          }
          if (parsed.type && parsed.type !== 'PONG' && parsed.type !== 'REAUTHENTICATED') {
            onMessage(parsed);
          }
        } catch {
          // Ignore unparseable frames
        }
      };

      ws.onerror = (err) => {
        onError?.(err);
      };

      ws.onclose = async (ev) => {
        if (pingInterval) {
          clearInterval(pingInterval);
          pingInterval = null;
        }
        if (closedExplicitly) return;
        if (ev.code === 4001) {
          await this.refreshSession(this.accessToken);
        }
        reconnectTimeout = setTimeout(connect, 3000);
      };
    };

    connect();

    return () => {
      closedExplicitly = true;
      if (pingInterval) clearInterval(pingInterval);
      if (reconnectTimeout) clearTimeout(reconnectTimeout);
      if (ws) {
        try {
          ws.close(1000, 'Client unsubscribed');
        } catch {
          // Ignore close error
        }
      }
    };
  }
}

// ============================================================================
// Domain Normalizers (D1 snake_case + Worker camelCase -> Web Domain Models)
// ============================================================================

export function mapCfClinic(raw: Record<string, any>): Clinic {
  let workingDays: number[] = [1, 2, 3, 4, 5, 6];
  if (Array.isArray(raw.workingDays)) {
    workingDays = raw.workingDays.map(Number);
  } else if (typeof raw.working_days_json === 'string') {
    try {
      const parsed = JSON.parse(raw.working_days_json);
      if (Array.isArray(parsed)) workingDays = parsed.map(Number);
    } catch {
      // default
    }
  }
  const ownerUid = String(raw.ownerUid ?? raw.owner_uid ?? '');
  return {
    id: String(raw.id ?? ''),
    ownerUid,
    staffUids: Array.isArray(raw.staffUids) ? raw.staffUids.map(String) : ownerUid ? [ownerUid] : [],
    doctorUids: Array.isArray(raw.doctorUids) ? raw.doctorUids.map(String) : ownerUid ? [ownerUid] : [],
    receptionistUids: Array.isArray(raw.receptionistUids) ? raw.receptionistUids.map(String) : ownerUid ? [ownerUid] : [],
    active: raw.active === undefined ? true : Boolean(Number(raw.active ?? 1)),
    clinicName: String(raw.clinicName ?? raw.clinic_name ?? ''),
    townOrCity: String(raw.townOrCity ?? raw.town_or_city ?? ''),
    doctorName: String(raw.doctorName ?? raw.doctor_name ?? ''),
    doctorSpecialization: String(raw.doctorSpecialization ?? raw.doctor_specialization ?? ''),
    logoImageData: String(raw.logoImageData ?? raw.logo_image_data ?? ''),
    address: String(raw.address ?? ''),
    contactNumber: String(raw.contactNumber ?? raw.contact_number ?? ''),
    whatsappNumber: String(raw.whatsappNumber ?? raw.whatsapp_number ?? ''),
    email: String(raw.email ?? ''),
    workingDays,
    workingHours: String(raw.workingHours ?? raw.working_hours ?? '09:00 AM - 07:00 PM'),
    clinicInfo: String(raw.clinicInfo ?? raw.clinic_info ?? ''),
    setupCompleted: raw.setupCompleted === undefined ? Boolean(Number(raw.setup_completed ?? 1)) : Boolean(raw.setupCompleted),
    upiId: String(raw.upiId ?? raw.upi_id ?? ''),
    upiPayeeName: String(raw.upiPayeeName ?? raw.upi_payee_name ?? ''),
    upiQrImageData: String(raw.upiQrImageData ?? raw.upi_qr_image_data ?? ''),
    minAdvanceInr: Number(raw.minAdvanceInr ?? raw.min_advance_inr ?? 100),
    dailyCapacity: Number(raw.dailyCapacity ?? raw.daily_capacity ?? 40),
    sundayClosed: raw.sundayClosed === undefined ? Boolean(Number(raw.sunday_closed ?? 1)) : Boolean(raw.sundayClosed),
    doctorLocationStatus: String(raw.doctorLocationStatus ?? raw.doctor_location_status ?? DoctorLocationStatus.IN_CLINIC),
    consultationStatus: String(raw.consultationStatus ?? raw.consultation_status ?? ConsultationStatus.NOT_STARTED),
    activeOperatingDate: String(raw.activeOperatingDate ?? raw.active_operating_date ?? ''),
    currentQueueNumber: Number(raw.currentQueueNumber ?? raw.current_queue_number ?? 0),
    currentAppointmentId: String(raw.currentAppointmentId ?? raw.current_appointment_id ?? ''),
    extendedHoursNote: String(raw.extendedHoursNote ?? raw.extended_hours_note ?? ''),
    driveConnected: Boolean(raw.driveConnected ?? raw.drive_connected),
    driveAccountEmail: String(raw.driveAccountEmail ?? raw.drive_account_email ?? ''),
    driveFolderName: String(raw.driveFolderName ?? raw.drive_folder_name ?? ''),
    driveLastBackupAt: String(raw.driveLastBackupAt ?? raw.drive_last_backup_at ?? ''),
    autoBackupEnabled: raw.autoBackupEnabled === undefined ? Boolean(Number(raw.auto_backup_enabled ?? 1)) : Boolean(raw.autoBackupEnabled),
    whatsappEnabled: Boolean(raw.whatsappEnabled ?? raw.whatsapp_enabled),
    whatsappApiKey: String(raw.whatsappApiKey ?? raw.whatsapp_api_key ?? ''),
    voiceAlertsEnabled: raw.voiceAlertsEnabled === undefined ? Boolean(Number(raw.voice_alerts_enabled ?? 1)) : Boolean(raw.voiceAlertsEnabled),
  };
}

export function mapCfDoctor(raw: Record<string, any>, clinicId: string): DoctorProfile {
  let workingDays: number[] = [1, 2, 3, 4, 5, 6];
  if (Array.isArray(raw.workingDays)) {
    workingDays = raw.workingDays.map(Number);
  } else if (typeof raw.working_days_json === 'string') {
    try {
      const parsed = JSON.parse(raw.working_days_json);
      if (Array.isArray(parsed)) workingDays = parsed.map(Number);
    } catch {
      // default
    }
  }
  const doctorId = String(raw.doctorId ?? raw.doctor_id ?? raw.id ?? '');
  return {
    id: String(raw.id ?? doctorId),
    clinicId: String(raw.clinicId ?? raw.clinic_id ?? clinicId),
    doctorId,
    uid: String(raw.uid ?? ''),
    email: String(raw.email ?? ''),
    name: String(raw.name ?? ''),
    designation: String(raw.designation ?? ''),
    specialization: String(raw.specialization ?? ''),
    qualification: String(raw.qualification ?? ''),
    contactNumber: String(raw.contactNumber ?? raw.contact_number ?? ''),
    photoImageData: String(raw.photoImageData ?? raw.photo_image_data ?? ''),
    description: String(raw.description ?? ''),
    active: raw.active === undefined ? true : Boolean(Number(raw.active ?? 1)),
    workingDays,
    startTime: String(raw.startTime ?? raw.start_time ?? '09:00'),
    endTime: String(raw.endTime ?? raw.end_time ?? '17:00'),
    currentLocationStatus: String(raw.currentLocationStatus ?? raw.current_location_status ?? DoctorLocationStatus.IN_CLINIC),
    consultationStatus: String(raw.consultationStatus ?? raw.consultation_status ?? ConsultationStatus.NOT_STARTED),
    activeOperatingDate: String(raw.activeOperatingDate ?? raw.active_operating_date ?? ''),
    currentQueueNumber: Number(raw.currentQueueNumber ?? raw.current_queue_number ?? 0),
    currentAppointmentId: String(raw.currentAppointmentId ?? raw.current_appointment_id ?? ''),
    extendedHoursNote: String(raw.extendedHoursNote ?? raw.extended_hours_note ?? ''),
    isRemoved: Boolean(raw.isRemoved ?? raw.is_removed),
    removedAt: String(raw.removedAt ?? raw.removed_at ?? ''),
  };
}

export function mapCfReceptionist(raw: Record<string, any>, clinicId: string): ReceptionistProfile {
  const recId = String(raw.receptionistId ?? raw.receptionist_id ?? raw.id ?? '');
  return {
    id: String(raw.id ?? recId),
    clinicId: String(raw.clinicId ?? raw.clinic_id ?? clinicId),
    receptionistId: recId,
    uid: String(raw.uid ?? ''),
    name: String(raw.name ?? ''),
    email: String(raw.email ?? ''),
    contactNumber: String(raw.contactNumber ?? raw.contact_number ?? ''),
    active: raw.active === undefined ? true : Boolean(Number(raw.active ?? 1)),
  };
}

export function mapCfAppointment(raw: Record<string, any>): Appointment {
  return {
    id: String(raw.id ?? raw.appointmentId ?? ''),
    clinicId: String(raw.clinicId ?? raw.clinic_id ?? ''),
    bookedByUid: String(raw.bookedByUid ?? raw.booked_by_uid ?? ''),
    staffUids: Array.isArray(raw.staffUids) ? raw.staffUids.map(String) : [],
    operatingDate: String(raw.operatingDate ?? raw.operating_date ?? ''),
    queueNumber: Number(raw.queueNumber ?? raw.queue_number ?? 0),
    queueLabel: String(raw.queueLabel ?? raw.queue_label ?? `Q-${raw.queueNumber ?? raw.queue_number ?? 0}`),
    bookingRef: String(raw.bookingRef ?? raw.booking_ref ?? ''),
    doctorId: String(raw.doctorId ?? raw.doctor_id ?? ''),
    doctorUid: String(raw.doctorUid ?? raw.doctor_uid ?? ''),
    doctorName: String(raw.doctorName ?? raw.doctor_name ?? ''),
    doctorSpecialization: String(raw.doctorSpecialization ?? raw.doctor_specialization ?? ''),
    bookingSource: String(raw.bookingSource ?? raw.booking_source ?? BookingSource.ONLINE),
    patientName: String(raw.patientName ?? raw.patient_name ?? ''),
    mobileNumber: String(raw.mobileNumber ?? raw.mobile_number ?? ''),
    villageOrTown: String(raw.villageOrTown ?? raw.village_or_town ?? ''),
    mobileOwnership: String(raw.mobileOwnership ?? raw.mobile_ownership ?? MobileOwnership.PATIENT_OWN),
    queueStatus: String(raw.queueStatus ?? raw.queue_status ?? QueueStatus.WAITING),
    paymentStatus: String(raw.paymentStatus ?? raw.payment_status ?? PaymentStatus.PENDING),
    paymentMethod: String(raw.paymentMethod ?? raw.payment_method ?? PaymentMethod.NONE),
    advanceAmountInr: Number(raw.advanceAmountInr ?? raw.advance_amount_inr ?? 0),
    paidAmountInr: Number(raw.paidAmountInr ?? raw.paid_amount_inr ?? 0),
    refundedAmountInr: Number(raw.refundedAmountInr ?? raw.refunded_amount_inr ?? 0),
    paymentReference: String(raw.paymentReference ?? raw.payment_reference ?? ''),
    paymentUpdatedByUid: String(raw.paymentUpdatedByUid ?? raw.payment_updated_by_uid ?? ''),
    arrived: Boolean(raw.arrived),
    emergencyPriority: Boolean(raw.emergencyPriority ?? raw.emergency_priority),
    absentReturnPriority: Boolean(raw.absentReturnPriority ?? raw.absent_return_priority),
    overrideUsed: Boolean(raw.overrideUsed ?? raw.override_used),
    overrideType: String(raw.overrideType ?? raw.override_type ?? OverrideType.NONE),
    overrideReason: String(raw.overrideReason ?? raw.override_reason ?? ''),
    overrideByUid: String(raw.overrideByUid ?? raw.override_by_uid ?? ''),
    idempotencyKey: String(raw.idempotencyKey ?? raw.idempotency_key ?? ''),
    lastVoiceAlertAtMillis: raw.last_voice_alert_at ? Date.parse(String(raw.last_voice_alert_at)) : null,
    voiceAlertPosition: Number(raw.voiceAlertPosition ?? raw.voice_alert_position ?? 0),
    voiceAlertEventId: String(raw.voiceAlertEventId ?? raw.voice_alert_event_id ?? ''),
    createdAtMillis: raw.created_at ? Date.parse(String(raw.created_at)) : undefined,
  };
}

export function mapCfAvailabilityPlan(raw: Record<string, any>, clinicId: string): AvailabilityPlan {
  return {
    id: String(raw.id ?? raw.date_key ?? raw.dateKey ?? ''),
    clinicId: String(raw.clinicId ?? raw.clinic_id ?? clinicId),
    dateKey: String(raw.dateKey ?? raw.date_key ?? ''),
    status: String(raw.status ?? AvailabilityStatus.IN_TOWN),
    returnDate: String(raw.returnDate ?? raw.return_date ?? ''),
    planGroupId: String(raw.planGroupId ?? raw.plan_group_id ?? ''),
    note: String(raw.note ?? ''),
    updatedByUid: String(raw.updatedByUid ?? raw.updated_by_uid ?? ''),
  };
}

export function mapCfDoctorAvailabilityPlan(raw: Record<string, any>, clinicId: string): DoctorAvailabilityPlan {
  return {
    id: String(raw.id ?? `${raw.doctor_id ?? raw.doctorId}_${raw.date_key ?? raw.dateKey}`),
    clinicId: String(raw.clinicId ?? raw.clinic_id ?? clinicId),
    doctorId: String(raw.doctorId ?? raw.doctor_id ?? ''),
    dateKey: String(raw.dateKey ?? raw.date_key ?? ''),
    status: String(raw.status ?? AvailabilityStatus.IN_CLINIC),
    returnDate: String(raw.returnDate ?? raw.return_date ?? ''),
    planGroupId: String(raw.planGroupId ?? raw.plan_group_id ?? ''),
    note: String(raw.note ?? ''),
    updatedByUid: String(raw.updatedByUid ?? raw.updated_by_uid ?? ''),
  };
}

export function mapCfAuditLog(raw: Record<string, any>, clinicId: string): AuditLog {
  return {
    id: String(raw.id ?? ''),
    clinicId: String(raw.clinicId ?? raw.clinic_id ?? clinicId),
    staffUids: Array.isArray(raw.staffUids) ? raw.staffUids.map(String) : [],
    actorUid: String(raw.actorUid ?? raw.actor_uid ?? ''),
    actorRole: String(raw.actorRole ?? raw.actor_role ?? 'SYSTEM'),
    action: String(raw.action ?? ''),
    targetId: String(raw.targetId ?? raw.target_id ?? ''),
    details: String(raw.details ?? ''),
    createdAtMillis: raw.created_at ? Date.parse(String(raw.created_at)) : undefined,
  };
}

export function mapCfPatient(raw: Record<string, any>, clinicId: string): PatientProfileRecord {
  return {
    id: String(raw.id ?? ''),
    clinicId: String(raw.clinicId ?? raw.clinic_id ?? clinicId),
    patientId: String(raw.patientId ?? raw.patient_id ?? ''),
    name: String(raw.name ?? ''),
    mobileNumber: String(raw.mobileNumber ?? raw.mobile_number ?? ''),
    village: String(raw.village ?? ''),
    registrationDate: String(raw.registrationDate ?? raw.registration_date ?? ''),
    lastVisitDate: String(raw.lastVisitDate ?? raw.last_visit_date ?? ''),
    whatsappConsent: Boolean(raw.whatsappConsent ?? raw.whatsapp_consent),
    whatsappConsentDate: String(raw.whatsappConsentDate ?? raw.whatsapp_consent_date ?? ''),
    recordStatus: String(raw.recordStatus ?? raw.record_status ?? 'ACTIVE'),
  };
}

export function mapCfVoiceAlert(raw: Record<string, any>, clinicId: string): VoiceAlertLogRecord {
  return {
    id: String(raw.id ?? ''),
    clinicId: String(raw.clinicId ?? raw.clinic_id ?? clinicId),
    appointmentId: String(raw.appointmentId ?? raw.appointment_id ?? ''),
    doctorId: String(raw.doctorId ?? raw.doctor_id ?? ''),
    patientName: String(raw.patientName ?? raw.patient_name ?? ''),
    mobileNumber: String(raw.mobileNumber ?? raw.mobile_number ?? ''),
    queueNumber: Number(raw.queueNumber ?? raw.queue_number ?? 0),
    queueLabel: String(raw.queueLabel ?? raw.queue_label ?? ''),
    queuePosition: Number(raw.queuePosition ?? raw.queue_position ?? 1),
    announcementText: String(raw.announcementText ?? raw.announcement_text ?? ''),
    deliveryStatus: String(raw.deliveryStatus ?? raw.delivery_status ?? 'SENT'),
    audioPlayedLocally: Boolean(raw.audioPlayedLocally ?? raw.audio_played_locally),
    fcmDispatched: Boolean(raw.fcmDispatched ?? raw.fcm_dispatched),
    timestamp: String(raw.timestamp ?? ''),
  };
}
