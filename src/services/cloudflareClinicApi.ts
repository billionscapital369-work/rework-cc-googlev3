/**
 * ClinicQueue — Cloudflare Worker Client Adapter (Web Portal)
 *
 * Provides a strongly-typed API client for Cloudflare D1/DO backend services:
 *   - First-party authentication (PATIENT self-registration, login, single-flight token rotation, staff invitations, OIDC claim)
 *   - Clinics, doctors, and appointment REST endpoints
 *   - Live queue status and appointments management
 *   - Authenticated hibernated WebSocket live queue subscription with REAUTHENTICATE & auto-reconnect
 *   - Zero mock data fallback (fails closed with structured error objects)
 */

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

export class CloudflareClinicApi {
  private baseUrl: string;
  private wsBaseUrl: string;
  private accessToken: string | null = null;
  private refreshToken: string | null = null;
  private refreshInFlight: Promise<boolean> | null = null;
  private onUnauthorized?: () => void;

  constructor(config: CloudflareApiConfig = {}) {
    const rawBase = config.baseUrl || (import.meta.env?.VITE_CLOUDFLARE_API_URL as string) || '';
    this.baseUrl = rawBase.replace(/\/+$/, '');
    const wsDefault = this.baseUrl.replace(/^http:/, 'ws:').replace(/^https:/, 'wss:');
    this.wsBaseUrl = (config.wsBaseUrl || (import.meta.env?.VITE_CLOUDFLARE_WS_URL as string) || wsDefault).replace(/\/+$/, '');
    this.onUnauthorized = config.onUnauthorized;
  }

  private assertConfigured() {
    if (!this.baseUrl) {
      throw new Error('CLOUDFLARE_API_URL_NOT_CONFIGURED');
    }
  }

  setTokens(tokens: AuthTokens) {
    if (!tokens?.accessToken || typeof tokens.accessToken !== 'string') {
      throw new Error('INVALID_AUTH_TOKENS');
    }
    this.accessToken = tokens.accessToken;
    if (tokens.refreshToken) {
      this.refreshToken = tokens.refreshToken;
    }
  }

  clearTokens() {
    this.accessToken = null;
    this.refreshToken = null;
  }

  getAccessToken(): string | null {
    return this.accessToken;
  }

  private async request<T>(endpoint: string, options: RequestInit = {}): Promise<T> {
    this.assertConfigured();
    const url = `${this.baseUrl}${endpoint.startsWith('/') ? '' : '/'}${endpoint}`;
    const headers = new Headers(options.headers || {});
    headers.set('Content-Type', 'application/json');

    const sentAccessToken = this.accessToken;
    if (sentAccessToken && !headers.has('Authorization')) {
      headers.set('Authorization', `Bearer ${sentAccessToken}`);
    }

    const response = await fetch(url, { ...options, headers });

    if (response.status === 401) {
      if (this.refreshToken && !endpoint.includes('/v1/auth/refresh') && !endpoint.includes('/v1/auth/login')) {
        const refreshed = await this.refreshSession(sentAccessToken);
        if (refreshed && this.accessToken) {
          headers.set('Authorization', `Bearer ${this.accessToken}`);
          const retryRes = await fetch(url, { ...options, headers });
          if (retryRes.ok) {
            return (await retryRes.json()) as T;
          }
        }
      }
      this.clearTokens();
      this.onUnauthorized?.();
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

  private async refreshSession(failedAccessToken: string | null): Promise<boolean> {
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
        const data = (await res.json()) as Partial<AuthSessionResponse>;
        if (!data.accessToken || typeof data.accessToken !== 'string') {
          return false;
        }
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

  // --------------------------------------------------------------------------
  // 1. Authentication & Clinic Staff Invitations
  // --------------------------------------------------------------------------
  async register(params: { email: string; password: string }) {
    return this.request<{ uid: string; email: string; role: 'PATIENT'; user: UserProfile }>('/v1/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        email: params.email,
        password: params.password,
        role: 'PATIENT'
      })
    });
  }

  async login(params: { email: string; password: string }): Promise<AuthSessionResponse> {
    const res = await this.request<AuthSessionResponse>('/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify(params)
    });
    if (!res?.accessToken || !res?.refreshToken || !res?.user?.uid) {
      throw new Error('INVALID_AUTH_RESPONSE');
    }
    this.setTokens({
      accessToken: res.accessToken,
      refreshToken: res.refreshToken,
      expiresIn: res.expiresIn
    });
    return res;
  }

  async logout() {
    try {
      await this.request('/v1/auth/logout', {
        method: 'POST',
        body: JSON.stringify({ refreshToken: this.refreshToken || '' })
      });
    } finally {
      this.clearTokens();
    }
  }

  async getCurrentUser() {
    return this.request<{ user: UserProfile }>('/v1/auth/me');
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
      body: JSON.stringify(params)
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
      body: JSON.stringify({ inviteToken })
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
        body: JSON.stringify(params)
      }
    );
  }

  // --------------------------------------------------------------------------
  // 2. Clinics & Doctors Directory
  // --------------------------------------------------------------------------
  async listClinics() {
    return this.request<{ clinics: any[] }>('/v1/clinics');
  }

  async getClinic(clinicId: string) {
    return this.request<{ clinic: any }>(`/v1/clinics/${encodeURIComponent(clinicId)}`);
  }

  async getDoctors(clinicId: string) {
    return this.request<{ doctors: any[] }>(`/v1/clinics/${encodeURIComponent(clinicId)}/doctors`);
  }

  async getDoctorAvailability(clinicId: string, doctorId: string, dateKey: string) {
    return this.request<{ availability: any }>(
      `/v1/clinics/${encodeURIComponent(clinicId)}/doctors/${encodeURIComponent(doctorId)}/availability/${encodeURIComponent(dateKey)}`
    );
  }

  // --------------------------------------------------------------------------
  // 3. Appointments & Queue Management
  // --------------------------------------------------------------------------
  async getAppointment(clinicId: string, appointmentId: string) {
    return this.request<{ appointment: any }>(
      `/v1/clinics/${encodeURIComponent(clinicId)}/appointments/${encodeURIComponent(appointmentId)}`
    );
  }

  async bookOnline(input: any) {
    return this.request<{ booking: any }>('/v1/bookings/online', {
      method: 'POST',
      body: JSON.stringify(input)
    });
  }

  async bookWalkIn(input: any) {
    return this.request<{ booking: any }>('/v1/bookings/walk-in', {
      method: 'POST',
      body: JSON.stringify(input)
    });
  }

  async reassignAppointment(input: any) {
    return this.request<{ reassignment: any }>('/v1/appointments/reassign', {
      method: 'POST',
      body: JSON.stringify(input)
    });
  }

  async callNextPatient(params: { clinicId: string; doctorId: string; operatingDate: string }) {
    return this.request<{ called: any }>('/v1/queue/call-next', {
      method: 'POST',
      body: JSON.stringify(params)
    });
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
      body: JSON.stringify({ clinicId, operatingDate })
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
    onError?: (error: any) => void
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
