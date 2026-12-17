/**
 * ClinicQueue — Patient PWA Cloudflare API Client Adapter
 *
 * Dedicated client for Patient Progressive Web App:
 *   - First-party patient authentication (register, login, single-flight token refresh, logout)
 *   - Public directory & doctor schedule lookups
 *   - Idempotent online appointment bookings with requestId pass-through
 *   - Authenticated real-time PII-scrubbed live queue synchronization over WebSockets with REAUTHENTICATE & polling fallback
 */

export interface PublicClinic {
  id: string;
  clinicName: string;
  townOrCity: string;
  address?: string;
  contactNumber?: string;
  whatsappNumber?: string;
  workingDays?: string;
  workingHours?: string;
  minAdvanceInr?: number;
  dailyCapacity?: number;
  sundayClosed?: boolean;
}

export interface PublicDoctor {
  id: string;
  doctorId: string;
  name: string;
  designation?: string;
  specialization: string;
  qualification?: string;
  workingDays?: number[];
  startTime?: string;
  endTime?: string;
  currentLocationStatus?: string;
  consultationStatus?: string;
  currentQueueNumber?: number;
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
  };
}

export class PatientCloudflareApi {
  private baseUrl: string;
  private wsBaseUrl: string;
  private accessToken: string | null = null;
  private refreshToken: string | null = null;
  private refreshInFlight: Promise<boolean> | null = null;
  private onUnauthorized?: () => void;

  constructor(customBaseUrl?: string, onUnauthorized?: () => void) {
    const raw = customBaseUrl || (import.meta.env?.VITE_CLOUDFLARE_API_URL as string) || '';
    this.baseUrl = raw.replace(/\/+$/, '');
    const wsDefault = this.baseUrl.replace(/^http:/, 'ws:').replace(/^https:/, 'wss:');
    this.wsBaseUrl = ((import.meta.env?.VITE_CLOUDFLARE_WS_URL as string) || wsDefault).replace(/\/+$/, '');
    this.onUnauthorized = onUnauthorized;
  }

  private assertConfigured() {
    if (!this.baseUrl) {
      throw new Error('CLOUDFLARE_API_URL_NOT_CONFIGURED');
    }
  }

  setTokens(accessToken: string, refreshToken?: string) {
    if (!accessToken || typeof accessToken !== 'string') {
      throw new Error('INVALID_AUTH_TOKENS');
    }
    this.accessToken = accessToken;
    if (refreshToken) {
      this.refreshToken = refreshToken;
    }
  }

  clearTokens() {
    this.accessToken = null;
    this.refreshToken = null;
  }

  private async request<T>(endpoint: string, options: RequestInit = {}, requireAuth = false): Promise<T> {
    this.assertConfigured();
    const url = `${this.baseUrl}${endpoint.startsWith('/') ? '' : '/'}${endpoint}`;
    const headers = new Headers(options.headers || {});
    headers.set('Content-Type', 'application/json');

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
    this.setTokens(res.accessToken, res.refreshToken);
    return res;
  }

  async logout(): Promise<void> {
    try {
      await this.request('/v1/auth/logout', {
        method: 'POST',
        body: JSON.stringify({ refreshToken: this.refreshToken || '' })
      });
    } finally {
      this.clearTokens();
    }
  }

  async getClinics(): Promise<PublicClinic[]> {
    const data = await this.request<{ clinics: any[] }>('/v1/clinics');
    return (data.clinics || []).map((c) => ({
      id: c.id,
      clinicName: c.clinic_name || c.clinicName,
      townOrCity: c.town_or_city || c.townOrCity,
      address: c.address,
      contactNumber: c.contact_number || c.contactNumber,
      whatsappNumber: c.whatsapp_number || c.whatsappNumber,
      workingDays: c.working_days || c.workingDays,
      workingHours: c.working_hours || c.workingHours,
      minAdvanceInr: c.min_advance_inr || c.minAdvanceInr,
      dailyCapacity: c.daily_capacity || c.dailyCapacity,
      sundayClosed: Boolean(c.sunday_closed ?? c.sundayClosed)
    }));
  }

  async getDoctors(clinicId: string): Promise<PublicDoctor[]> {
    const data = await this.request<{ doctors: any[] }>(`/v1/clinics/${encodeURIComponent(clinicId)}/doctors`);
    return (data.doctors || []).map((d) => ({
      id: d.id || d.doctor_id,
      doctorId: d.doctor_id || d.doctorId || d.id,
      name: d.name,
      designation: d.designation,
      specialization: d.specialization,
      qualification: d.qualification,
      workingDays: Array.isArray(d.workingDays) ? d.workingDays : [],
      startTime: d.start_time || d.startTime,
      endTime: d.end_time || d.endTime,
      currentLocationStatus: d.current_location_status || d.currentLocationStatus,
      consultationStatus: d.consultation_status || d.consultationStatus,
      currentQueueNumber: d.current_queue_number || d.currentQueueNumber || 0
    }));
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

  async getAppointment(clinicId: string, appointmentId: string): Promise<any> {
    const data = await this.request<{ appointment: any }>(
      `/v1/clinics/${encodeURIComponent(clinicId)}/appointments/${encodeURIComponent(appointmentId)}`,
      {},
      true
    );
    return data.appointment;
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
        reconnectTimer = setTimeout(connect, 3500);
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
