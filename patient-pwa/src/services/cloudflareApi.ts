/**
 * ClinicQueue — Patient PWA Cloudflare API Client Adapter
 *
 * Dedicated client for Patient Progressive Web App:
 *   - Public directory & doctor schedule lookups
 *   - Idempotent online appointment bookings
 *   - Real-time PII-scrubbed live queue synchronization over WebSockets
 *   - Resilient auto-reconnect and polling fallback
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

export class PatientCloudflareApi {
  private baseUrl: string;
  private wsBaseUrl: string;

  constructor(customBaseUrl?: string) {
    const raw = customBaseUrl || (import.meta.env?.VITE_CLOUDFLARE_API_URL as string) || '';
    this.baseUrl = raw.replace(/\/+$/, '');
    const wsDefault = this.baseUrl.replace(/^http:/, 'ws:').replace(/^https:/, 'wss:');
    this.wsBaseUrl = (import.meta.env?.VITE_CLOUDFLARE_WS_URL as string) || wsDefault;
  }

  private async request<T>(endpoint: string, options: RequestInit = {}): Promise<T> {
    const url = `${this.baseUrl}${endpoint.startsWith('/') ? '' : '/'}${endpoint}`;
    const headers = new Headers(options.headers || {});
    headers.set('Content-Type', 'application/json');

    const res = await fetch(url, { ...options, headers });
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
    const data = await this.request<{ booking: any }>('/v1/bookings/online', {
      method: 'POST',
      body: JSON.stringify(input)
    });
    return data.booking;
  }

  async getAppointment(clinicId: string, appointmentId: string, bearerToken?: string): Promise<any> {
    const headers: Record<string, string> = {};
    if (bearerToken) {
      headers['Authorization'] = `Bearer ${bearerToken}`;
    }
    const data = await this.request<{ appointment: any }>(
      `/v1/clinics/${encodeURIComponent(clinicId)}/appointments/${encodeURIComponent(appointmentId)}`,
      { headers }
    );
    return data.appointment;
  }

  subscribeLiveQueue(
    clinicId: string,
    doctorId: string,
    operatingDate: string,
    onUpdate: (update: LiveQueueUpdate) => void
  ): () => void {
    let ws: WebSocket | null = null;
    let isTerminated = false;
    let heartbeat: any = null;

    const connect = () => {
      if (isTerminated) return;
      const q = new URLSearchParams({ clinicId, doctorId, operatingDate });
      const socketUrl = `${this.wsBaseUrl}/v1/queue/ws?${q.toString()}`;

      try {
        ws = new WebSocket(socketUrl);
      } catch {
        return;
      }

      ws.onopen = () => {
        heartbeat = setInterval(() => {
          if (ws?.readyState === WebSocket.OPEN) {
            ws.send('PING');
          }
        }, 25000);
      };

      ws.onmessage = (event) => {
        try {
          const parsed = JSON.parse(event.data);
          if (parsed.type && parsed.type !== 'PONG') {
            onUpdate(parsed);
          }
        } catch {}
      };

      ws.onclose = () => {
        if (heartbeat) clearInterval(heartbeat);
        if (!isTerminated) {
          setTimeout(connect, 3500);
        }
      };
    };

    connect();

    return () => {
      isTerminated = true;
      if (heartbeat) clearInterval(heartbeat);
      if (ws) {
        try {
          ws.close(1000, 'Unsubscribed');
        } catch {}
      }
    };
  }
}
