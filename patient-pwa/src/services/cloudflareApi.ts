/**
 * ClinicQueue — Patient PWA Cloudflare API Client Adapter
 *
 * Dedicated client for Patient Progressive Web App:
 *   - First-party patient authentication (register, login, password reset, single-flight token refresh, logout)
 *   - Persistent localStorage session restoration across reloads
 *   - Public directory, doctor schedules, and batch clinic/doctor availability lookups
 *   - Master Licence status verification via Cloudflare Worker (/v1/licence/status)
 *   - Idempotent online appointment bookings with requestId pass-through
 *   - Payment initiation & patient self-service cancellation
 *   - Authenticated real-time PII-scrubbed live queue synchronization over WebSockets with REAUTHENTICATE & polling fallback
 */

export interface PublicClinic {
  id: string;
  clinicName: string;
  townOrCity: string;
  logoImageData?: string;
  address?: string;
  contactNumber?: string;
  whatsappNumber?: string;
  email?: string;
  workingDays?: number[];
  workingHours?: string;
  clinicInfo?: string;
  setupCompleted?: boolean;
  doctorName?: string;
  doctorSpecialization?: string;
  upiId: string;
  upiPayeeName: string;
  upiQrImageData?: string;
  minAdvanceInr: number;
  dailyCapacity?: number;
  sundayClosed?: boolean;
  active: boolean;
  themeId?: string;
  consultationStatus?: string;
  currentQueueNumber?: number;
  currentAppointmentId?: string;
}

export interface PublicDoctor {
  id: string;
  doctorId: string;
  name: string;
  designation?: string;
  specialization?: string;
  qualification?: string;
  contactNumber?: string;
  photoImageData?: string;
  description?: string;
  active: boolean;
  isRemoved?: boolean;
  workingDays?: number[];
  startTime?: string;
  endTime?: string;
  currentLocationStatus?: string;
  consultationStatus?: string;
  activeOperatingDate?: string;
  currentQueueNumber?: number;
  currentAppointmentId?: string;
  extendedHoursNote?: string;
}

export interface CfAvailabilityPlan {
  id?: string;
  doctorId?: string;
  dateKey?: string;
  status: string;
  returnDate?: string;
  note?: string;
}

export interface CfAppointment {
  id: string;
  queueNumber: number;
  queueLabel?: string;
  queueStatus: string;
  paymentStatus: string;
  paymentMethod?: string;
  patientName: string;
  operatingDate: string;
  bookingRef?: string;
  doctorId?: string;
  doctorName?: string;
  doctorSpecialization?: string;
  arrived?: boolean;
  paidAmountInr?: number;
}

export interface OnlineBookingInput {
  clinicId: string;
  doctorId: string;
  operatingDate: string;
  patientName: string;
  mobileNumber: string;
  villageOrTown: string;
  mobileOwnership?: 'PATIENT_OWN' | 'FAMILY_MEMBER';
  requestId: string;
}

export interface LiveQueueUpdate {
  type: string;
  clinicId: string;
  doctorId: string;
  operatingDate: string;
  currentQueueNumber?: number;
  currentQueueLabel?: string;
  waitingCount?: number;
}

export interface PwaAuthSession {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  user: {
    uid: string;
    email: string;
    role: string;
    clinicId?: string | null;
  };
}

const SESSION_STORAGE_KEY = 'clinicqueue_cf_pwa_session_v1';

function parseWorkingDays(value: unknown): number[] | undefined {
  if (Array.isArray(value)) {
    return value.map((item) => Number(item)).filter((n) => Number.isFinite(n));
  }
  if (typeof value === 'string' && value.trim()) {
    try {
      const parsed = JSON.parse(value);
      if (Array.isArray(parsed)) {
        return parsed.map((item) => Number(item)).filter((n) => Number.isFinite(n));
      }
    } catch {
      const parts = value
        .split(',')
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isFinite(n));
      if (parts.length > 0) return parts;
    }
  }
  return undefined;
}

function mapClinic(c: any): PublicClinic {
  return {
    id: String(c.id || ''),
    clinicName: String(c.clinic_name || c.clinicName || ''),
    townOrCity: String(c.town_or_city || c.townOrCity || ''),
    logoImageData: c.logo_image_data || c.logoImageData || undefined,
    address: c.address || undefined,
    contactNumber: c.contact_number || c.contactNumber || undefined,
    whatsappNumber: c.whatsapp_number || c.whatsappNumber || undefined,
    email: c.email || undefined,
    workingDays: parseWorkingDays(c.working_days_json ?? c.working_days ?? c.workingDays),
    workingHours: c.working_hours || c.workingHours || undefined,
    clinicInfo: c.clinic_info || c.clinicInfo || undefined,
    setupCompleted: Boolean(c.setup_completed ?? c.setupCompleted ?? true),
    doctorName: c.doctor_name || c.doctorName || undefined,
    doctorSpecialization: c.doctor_specialization || c.doctorSpecialization || undefined,
    upiId: String(c.upi_id || c.upiId || ''),
    upiPayeeName: String(c.upi_payee_name || c.upiPayeeName || ''),
    upiQrImageData: c.upi_qr_image_data || c.upiQrImageData || undefined,
    minAdvanceInr: Number(c.min_advance_inr ?? c.minAdvanceInr ?? 0),
    dailyCapacity: Number(c.daily_capacity ?? c.dailyCapacity ?? 80),
    sundayClosed: Boolean(c.sunday_closed ?? c.sundayClosed),
    active: c.active === undefined ? true : Boolean(c.active),
    themeId: c.theme_id || c.themeId || 'teal',
    consultationStatus: c.consultation_status || c.consultationStatus || 'NOT_STARTED',
    currentQueueNumber: Number(c.current_queue_number ?? c.currentQueueNumber ?? 0),
    currentAppointmentId: c.current_appointment_id || c.currentAppointmentId || undefined
  };
}

function mapDoctor(d: any): PublicDoctor {
  return {
    id: String(d.id || d.doctor_id || ''),
    doctorId: String(d.doctor_id || d.doctorId || d.id || ''),
    name: String(d.name || ''),
    designation: d.designation || undefined,
    specialization: d.specialization || undefined,
    qualification: d.qualification || undefined,
    contactNumber: d.contact_number || d.contactNumber || undefined,
    photoImageData: d.photo_image_data || d.photoImageData || undefined,
    description: d.description || undefined,
    active: d.active === undefined ? true : Boolean(d.active),
    isRemoved: Boolean(d.is_removed ?? d.isRemoved ?? false),
    workingDays: parseWorkingDays(d.working_days_json ?? d.working_days ?? d.workingDays) || [],
    startTime: d.start_time || d.startTime || undefined,
    endTime: d.end_time || d.endTime || undefined,
    currentLocationStatus: d.current_location_status || d.currentLocationStatus || 'IN_CLINIC',
    consultationStatus: d.consultation_status || d.consultationStatus || 'NOT_STARTED',
    activeOperatingDate: d.active_operating_date || d.activeOperatingDate || undefined,
    currentQueueNumber: Number(d.current_queue_number ?? d.currentQueueNumber ?? 0),
    currentAppointmentId: d.current_appointment_id || d.currentAppointmentId || undefined,
    extendedHoursNote: d.extended_hours_note || d.extendedHoursNote || undefined
  };
}

function mapAppointment(a: any): CfAppointment {
  return {
    id: String(a.id || ''),
    queueNumber: Number(a.queue_number ?? a.queueNumber ?? 0),
    queueLabel: a.queue_label || a.queueLabel || undefined,
    queueStatus: String(a.queue_status || a.queueStatus || 'WAITING'),
    paymentStatus: String(a.payment_status || a.paymentStatus || 'PENDING'),
    paymentMethod: a.payment_method || a.paymentMethod || undefined,
    patientName: String(a.patient_name || a.patientName || ''),
    operatingDate: String(a.operating_date || a.operatingDate || ''),
    bookingRef: a.booking_ref || a.bookingRef || undefined,
    doctorId: a.doctor_id || a.doctorId || undefined,
    doctorName: a.doctor_name || a.doctorName || undefined,
    doctorSpecialization: a.doctor_specialization || a.doctorSpecialization || undefined,
    arrived: Boolean(a.arrived ?? false),
    paidAmountInr: a.paid_amount_inr !== undefined || a.paidAmountInr !== undefined
      ? Number(a.paid_amount_inr ?? a.paidAmountInr ?? 0)
      : undefined
  };
}

export class PatientCloudflareApi {
  private baseUrl: string;
  private wsBaseUrl: string;
  private accessToken: string | null = null;
  private refreshToken: string | null = null;
  private currentUser: PwaAuthSession['user'] | null = null;
  private refreshInFlight: Promise<boolean> | null = null;
  private onUnauthorized?: () => void;

  constructor(customBaseUrl?: string, onUnauthorized?: () => void) {
    const raw = customBaseUrl || (import.meta.env?.VITE_CLOUDFLARE_API_URL as string) || '';
    this.baseUrl = raw.replace(/\/+$/, '');
    const wsDefault = this.baseUrl.replace(/^http:/, 'ws:').replace(/^https:/, 'wss:');
    this.wsBaseUrl = ((import.meta.env?.VITE_CLOUDFLARE_WS_URL as string) || wsDefault).replace(/\/+$/, '');
    this.onUnauthorized = onUnauthorized;
    this.loadStoredSession();
  }

  private assertConfigured() {
    if (!this.baseUrl) {
      throw new Error('CLOUDFLARE_API_URL_NOT_CONFIGURED');
    }
  }

  private loadStoredSession() {
    try {
      if (typeof window === 'undefined' || !window.localStorage) return;
      const raw = window.localStorage.getItem(SESSION_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as Partial<PwaAuthSession>;
      if (parsed.accessToken && parsed.user?.uid) {
        this.accessToken = parsed.accessToken;
        this.refreshToken = parsed.refreshToken || null;
        this.currentUser = parsed.user;
      }
    } catch {
      // Ignore corrupt local storage entries
    }
  }

  private persistSession() {
    try {
      if (typeof window === 'undefined' || !window.localStorage) return;
      if (!this.accessToken || !this.currentUser) {
        window.localStorage.removeItem(SESSION_STORAGE_KEY);
        return;
      }
      window.localStorage.setItem(
        SESSION_STORAGE_KEY,
        JSON.stringify({
          accessToken: this.accessToken,
          refreshToken: this.refreshToken || '',
          expiresIn: 900,
          user: this.currentUser
        })
      );
    } catch {
      // Ignore quota / storage restrictions
    }
  }

  isAuthenticated(): boolean {
    return Boolean(this.accessToken && this.currentUser?.uid);
  }

  getCurrentUser(): PwaAuthSession['user'] | null {
    return this.currentUser;
  }

  setTokens(accessToken: string, refreshToken?: string, user?: PwaAuthSession['user']) {
    if (!accessToken || typeof accessToken !== 'string') {
      throw new Error('INVALID_AUTH_TOKENS');
    }
    this.accessToken = accessToken;
    if (refreshToken !== undefined) {
      this.refreshToken = refreshToken || null;
    }
    if (user) {
      this.currentUser = user;
    }
    this.persistSession();
  }

  clearTokens() {
    this.accessToken = null;
    this.refreshToken = null;
    this.currentUser = null;
    this.persistSession();
  }

  private async request<T>(endpoint: string, options: RequestInit = {}, requireAuth = false): Promise<T> {
    this.assertConfigured();
    const url = `${this.baseUrl}${endpoint.startsWith('/') ? '' : '/'}${endpoint}`;
    const headers = new Headers(options.headers || {});
    if (!headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }

    const sentAccessToken = this.accessToken;
    if (sentAccessToken && !headers.has('Authorization')) {
      headers.set('Authorization', `Bearer ${sentAccessToken}`);
    } else if (requireAuth && !headers.has('Authorization')) {
      throw new Error('UNAUTHENTICATED');
    }

    const signal =
      options.signal ||
      (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
        ? AbortSignal.timeout(15000)
        : undefined);

    const res = await fetch(url, { ...options, headers, signal });

    if (res.status === 401 && this.refreshToken && !endpoint.includes('/v1/auth/refresh') && !endpoint.includes('/v1/auth/login')) {
      const refreshed = await this.refreshSession(sentAccessToken);
      if (refreshed && this.accessToken) {
        headers.set('Authorization', `Bearer ${this.accessToken}`);
        const retryRes = await fetch(url, { ...options, headers, signal });
        if (retryRes.ok) {
          return (await retryRes.json()) as T;
        }
      }
      this.clearTokens();
      this.onUnauthorized?.();
      throw new Error('UNAUTHORIZED');
    }

    if (!res.ok) {
      let errText = `HTTP_${res.status}`;
      try {
        const body = (await res.json()) as { error?: string };
        if (body?.error) errText = body.error;
      } catch {}
      throw new Error(errText);
    }
    return (await res.json()) as T;
  }

  async refreshSession(failedAccessToken: string | null = this.accessToken): Promise<boolean> {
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
          body: JSON.stringify({ refreshToken: activeRefreshToken })
        });
        if (!res.ok) return false;
        const data = (await res.json()) as Partial<PwaAuthSession>;
        if (!data.accessToken || typeof data.accessToken !== 'string') return false;
        this.accessToken = data.accessToken;
        if (data.refreshToken && typeof data.refreshToken === 'string') {
          this.refreshToken = data.refreshToken;
        }
        if (data.user) {
          this.currentUser = data.user;
        }
        this.persistSession();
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

  async restoreSession(): Promise<PwaAuthSession['user'] | null> {
    if (!this.accessToken) return null;
    try {
      const me = await this.request<{ user: PwaAuthSession['user'] }>('/v1/auth/me', {}, true);
      if (me?.user?.uid) {
        this.currentUser = me.user;
        this.persistSession();
        return me.user;
      }
      return null;
    } catch {
      this.clearTokens();
      return null;
    }
  }

  async getLicenceStatus(): Promise<{ httpStatus: number; payload: Record<string, unknown> }> {
    this.assertConfigured();
    const res = await fetch(`${this.baseUrl}/v1/licence/status`, {
      cache: 'no-store',
      signal:
        typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
          ? AbortSignal.timeout(15000)
          : undefined
    });
    let payload: Record<string, unknown> = {};
    try {
      payload = (await res.json()) as Record<string, unknown>;
    } catch {
      payload = {};
    }
    return { httpStatus: res.status, payload };
  }

  async registerPatient(email: string, password: string): Promise<{ uid: string; email: string; role: string }> {
    return this.request('/v1/auth/register', {
      method: 'POST',
      body: JSON.stringify({ email, password, role: 'PATIENT' })
    });
  }

  async login(email: string, password: string): Promise<PwaAuthSession> {
    const res = await this.request<PwaAuthSession>('/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password })
    });
    if (!res?.accessToken || !res?.refreshToken || !res?.user?.uid) {
      throw new Error('INVALID_AUTH_RESPONSE');
    }
    this.setTokens(res.accessToken, res.refreshToken, res.user);
    return res;
  }

  async requestPasswordReset(email: string): Promise<void> {
    await this.request('/v1/auth/request-reset', {
      method: 'POST',
      body: JSON.stringify({ email })
    });
  }

  async resetPassword(token: string, newPassword: string): Promise<void> {
    await this.request('/v1/auth/reset-password', {
      method: 'POST',
      body: JSON.stringify({ token, newPassword })
    });
  }

  async logout(): Promise<void> {
    try {
      if (this.accessToken || this.refreshToken) {
        await this.request('/v1/auth/logout', {
          method: 'POST',
          body: JSON.stringify({ refreshToken: this.refreshToken || '' })
        });
      }
    } finally {
      this.clearTokens();
    }
  }

  async getClinics(): Promise<PublicClinic[]> {
    const data = await this.request<{ clinics: any[] }>('/v1/clinics');
    return (data.clinics || []).map(mapClinic);
  }

  async getClinic(clinicId: string): Promise<PublicClinic | null> {
    const data = await this.request<{ clinic?: any }>(`/v1/clinics/${encodeURIComponent(clinicId)}`);
    return data?.clinic ? mapClinic(data.clinic) : null;
  }

  async getDoctors(clinicId: string): Promise<PublicDoctor[]> {
    const data = await this.request<{ doctors: any[] }>(`/v1/clinics/${encodeURIComponent(clinicId)}/doctors`);
    return (data.doctors || []).map(mapDoctor);
  }

  async getAvailabilityBatch(clinicId: string): Promise<{
    clinicPlans: Record<string, CfAvailabilityPlan>;
    doctorPlans: Record<string, CfAvailabilityPlan>;
  }> {
    const data = await this.request<{ clinicPlans?: any[]; doctorPlans?: any[] }>(
      `/v1/clinics/${encodeURIComponent(clinicId)}/availability`
    );
    const clinicPlans: Record<string, CfAvailabilityPlan> = {};
    for (const row of data.clinicPlans || []) {
      const dateKey = String(row.date_key || row.dateKey || row.id || '');
      if (dateKey) {
        clinicPlans[dateKey] = {
          id: row.id || dateKey,
          dateKey,
          status: String(row.status || ''),
          returnDate: row.return_date || row.returnDate || '',
          note: row.note || ''
        };
      }
    }
    const doctorPlans: Record<string, CfAvailabilityPlan> = {};
    for (const row of data.doctorPlans || []) {
      const docKey = String(row.doctor_id || row.doctorId || '');
      const dateKey = String(row.date_key || row.dateKey || '');
      const composite = row.id || (docKey && dateKey ? `${docKey}__${dateKey}` : '');
      if (composite) {
        doctorPlans[composite] = {
          id: composite,
          doctorId: docKey,
          dateKey,
          status: String(row.status || ''),
          returnDate: row.return_date || row.returnDate || '',
          note: row.note || ''
        };
      }
    }
    return { clinicPlans, doctorPlans };
  }

  async getAvailability(clinicId: string, doctorId: string, dateKey: string): Promise<any> {
    const data = await this.request<{ availability: any }>(
      `/v1/clinics/${encodeURIComponent(clinicId)}/doctors/${encodeURIComponent(doctorId)}/availability/${encodeURIComponent(dateKey)}`
    );
    return data.availability;
  }

  async bookOnline(input: OnlineBookingInput): Promise<any> {
    const data = await this.request<{ booking: any }>(
      '/v1/bookings/online',
      {
        method: 'POST',
        body: JSON.stringify(input)
      },
      true
    );
    return data.booking;
  }

  async getAppointment(clinicId: string, appointmentId: string): Promise<CfAppointment> {
    const data = await this.request<{ appointment: any }>(
      `/v1/clinics/${encodeURIComponent(clinicId)}/appointments/${encodeURIComponent(appointmentId)}`,
      {},
      true
    );
    return mapAppointment(data.appointment);
  }

  async getMyAppointments(): Promise<CfAppointment[]> {
    const data = await this.request<{ appointments: any[] }>('/v1/appointments/mine', {}, true);
    return (data.appointments || []).map(mapAppointment);
  }

  async markUpiInitiated(clinicId: string, appointmentId: string): Promise<CfAppointment> {
    const data = await this.request<{ appointment: any }>(
      '/v1/appointments/mark-upi-initiated',
      {
        method: 'POST',
        body: JSON.stringify({ clinicId, appointmentId })
      },
      true
    );
    return mapAppointment(data.appointment);
  }

  async cancelAppointment(clinicId: string, appointmentId: string, reason?: string): Promise<void> {
    await this.request(
      '/v1/appointments/cancel',
      {
        method: 'POST',
        body: JSON.stringify({ clinicId, appointmentId, reason })
      },
      true
    );
  }

  async getLiveQueueSnapshot(clinicId: string, doctorId: string, operatingDate: string): Promise<LiveQueueUpdate> {
    const q = new URLSearchParams({ clinicId, doctorId, operatingDate });
    const data = await this.request<{ snapshot: any }>(`/v1/queue/live?${q.toString()}`);
    const snap = data.snapshot || {};
    return {
      type: 'SNAPSHOT',
      clinicId,
      doctorId,
      operatingDate,
      currentQueueNumber: snap.currentQueueNumber || 0,
      currentQueueLabel: snap.currentQueueLabel || '',
      waitingCount: snap.waitingCount || 0
    };
  }

  subscribeLiveQueue(
    clinicId: string,
    doctorId: string,
    operatingDate: string,
    onUpdate: (update: LiveQueueUpdate) => void,
    onError?: (error: any) => void
  ): () => void {
    this.assertConfigured();
    let ws: WebSocket | null = null;
    let isTerminated = false;
    let heartbeat: ReturnType<typeof setInterval> | null = null;
    let pollInterval: ReturnType<typeof setInterval> | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let reconnectAttempt = 0;

    const startPollingFallback = () => {
      if (pollInterval || isTerminated) return;
      const runPoll = async () => {
        if (isTerminated) return;
        try {
          const snapshot = await this.getLiveQueueSnapshot(clinicId, doctorId, operatingDate);
          onUpdate(snapshot);
        } catch (err) {
          onError?.(err);
        }
      };
      void runPoll();
      pollInterval = setInterval(() => {
        void runPoll();
      }, 15000);
    };

    const stopPollingFallback = () => {
      if (pollInterval) {
        clearInterval(pollInterval);
        pollInterval = null;
      }
    };

    const connect = () => {
      if (isTerminated) return;
      if (!this.accessToken) {
        startPollingFallback();
        return;
      }

      const q = new URLSearchParams({ clinicId, doctorId, operatingDate });
      const socketUrl = `${this.wsBaseUrl}/v1/queue/ws?${q.toString()}`;

      try {
        ws = new WebSocket(socketUrl, [`bearer.${this.accessToken}`]);
      } catch (err) {
        onError?.(err);
        startPollingFallback();
        return;
      }

      ws.onopen = () => {
        reconnectAttempt = 0;
        stopPollingFallback();
        heartbeat = setInterval(() => {
          if (ws?.readyState === WebSocket.OPEN) {
            ws.send('PING');
          }
        }, 25000);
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
            onUpdate(parsed);
          }
        } catch {}
      };

      ws.onerror = (err) => {
        onError?.(err);
        startPollingFallback();
      };

      ws.onclose = async (ev) => {
        if (heartbeat) {
          clearInterval(heartbeat);
          heartbeat = null;
        }
        if (isTerminated) return;
        if (ev.code === 4001) {
          await this.refreshSession(this.accessToken);
        }
        startPollingFallback();
        const delayMs = Math.min(3500 * Math.pow(1.6, reconnectAttempt), 30000);
        reconnectAttempt += 1;
        reconnectTimer = setTimeout(connect, delayMs);
      };
    };

    connect();

    return () => {
      isTerminated = true;
      if (heartbeat) clearInterval(heartbeat);
      if (reconnectTimer) clearTimeout(reconnectTimer);
      stopPollingFallback();
      if (ws) {
        try {
          ws.close(1000, 'Unsubscribed');
        } catch {}
      }
    };
  }
}

let sharedPwaCfApi: PatientCloudflareApi | null = null;
export function getPatientCloudflareApi(onUnauthorized?: () => void): PatientCloudflareApi {
  if (!sharedPwaCfApi) {
    sharedPwaCfApi = new PatientCloudflareApi(undefined, onUnauthorized);
  }
  return sharedPwaCfApi;
}
