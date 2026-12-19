import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type Unsubscribe,
} from 'firebase/firestore';
import { signInWithCustomToken, signInWithPopup, signOut } from 'firebase/auth';
import {
  Appointment,
  AuditLog,
  AvailabilityPlan,
  AvailabilityStatus,
  BookingOutcome,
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
  clinicHasDoctorAccess,
  clinicHasReceptionAccess,
  isAvailabilityBookable,
  isPaymentRefundedOrReversed,
  safeAvailabilityStatus,
  safeConsultationStatus,
  safeDoctorLocation,
  safeQueueStatus,
} from '../domain/models';
import {
  buildOnlineIdempotencyKey,
  buildWalkInIdempotencyKey,
  evaluateDoctorDateAvailability,
  expandDateRange,
  findNextTwoEligiblePatients,
  generateBookingReference,
  generateNextDoctorId,
  generateNextReceptionistId,
  isValidDateKey,
  isValidIndianMobile,
  isValidPatientName,
  isValidVillageOrTown,
  normalizeMobile,
  sortDoctorsWithDoctor1First,
  todayIstDateKey,
} from '../domain/queueRules';
import {
  evaluateSessionHttpResponse,
  type LicenceVerificationOutcome,
  type LicensedSession,
} from '../domain/licenseEvaluator';
import { DEFAULT_KANNADA_ANNOUNCEMENT, playKannadaReadinessAlert } from '../utils/voiceAlert';
import { CLINIC_API_URL, firebaseAuth, firestoreDb, googleProvider, isFirebaseConfigured } from './firebaseClient';
import { isCloudflareBackendEnabled } from './backendConfig';
import {
  CloudflareClinicApi,
  mapCfAppointment,
  mapCfAuditLog,
  mapCfAvailabilityPlan,
  mapCfClinic,
  mapCfDoctor,
  mapCfDoctorAvailabilityPlan,
  mapCfPatient,
  mapCfReceptionist,
  mapCfVoiceAlert,
} from './cloudflareClinicApi';
import { validateClinicBackupJson } from '../utils/pdfExporter';

export const cloudflareApi = new CloudflareClinicApi();
const cfRefreshListeners = new Set<() => void>();
function triggerCloudflareRefresh() {
  cfRefreshListeners.forEach((fn) => fn());
}

export type DemoPersona = 'ADMIN_OWNER' | 'DOCTOR_TWO' | 'RECEPTIONIST' | 'PATIENT';

export interface AuthUserSession {
  mode: 'firebase' | 'cloudflare' | 'local';
  uid: string;
  email: string;
  displayName: string;
  role?: string;
  clinicId?: string | null;
  demoPersona?: DemoPersona;
}

export interface CreateClinicInput {
  clinicName: string;
  townOrCity: string;
  doctorName: string;
  doctorSpecialization: string;
  upiId: string;
  upiPayeeName: string;
  upiQrImageData: string;
  logoImageData: string;
  address: string;
  contactNumber: string;
  whatsappNumber: string;
  email: string;
  workingDays: number[];
  workingHours: string;
  clinicInfo: string;
  minAdvanceInr: number;
  dailyCapacity: number;
  sundayClosed: boolean;
  doctorDesignation: string;
  doctorQualification: string;
  linkOwnerAsDoctor: boolean;
}

export interface UpdateClinicInput {
  clinicId: string;
  clinicName: string;
  townOrCity: string;
  doctorName: string;
  doctorSpecialization: string;
  upiId: string;
  upiPayeeName: string;
  upiQrImageData: string;
  logoImageData: string;
  address: string;
  contactNumber: string;
  whatsappNumber: string;
  email: string;
  workingDays: number[];
  workingHours: string;
  clinicInfo: string;
  minAdvanceInr: number;
  dailyCapacity: number;
  sundayClosed: boolean;
  extraStaffUids: string[];
  extraDoctorUids: string[];
  extraReceptionistUids: string[];
  ownerUid: string;
}

export interface ClinicDataState {
  clinics: Clinic[];
  doctors: DoctorProfile[];
  receptionists: ReceptionistProfile[];
  availabilityPlans: AvailabilityPlan[];
  doctorAvailabilityPlans: DoctorAvailabilityPlan[];
  myAppointments: Appointment[];
  staffAppointments: Appointment[];
  auditLogs: AuditLog[];
  patientDirectory: PatientProfileRecord[];
  voiceAlertLogs: VoiceAlertLogRecord[];
}

export const DEMO_USERS: Record<DemoPersona, AuthUserSession> = {
  ADMIN_OWNER: {
    mode: 'local',
    uid: 'demo-owner-001',
    email: 'dr.ramesh@sanjeevlinic.in',
    displayName: 'Dr. Ramesh Kulkarni (Owner)',
    demoPersona: 'ADMIN_OWNER',
  },
  DOCTOR_TWO: {
    mode: 'local',
    uid: 'demo-doc-002',
    email: 'dr.anjali@sanjeevclinic.in',
    displayName: 'Dr. Anjali Deshmukh',
    demoPersona: 'DOCTOR_TWO',
  },
  RECEPTIONIST: {
    mode: 'local',
    uid: 'demo-rec-001',
    email: 'desk@sanjeevclinic.in',
    displayName: 'Kavita Patil (Reception)',
    demoPersona: 'RECEPTIONIST',
  },
  PATIENT: {
    mode: 'local',
    uid: 'demo-patient-001',
    email: 'patient.demo@gmail.com',
    displayName: 'Suresh Kumar (Patient)',
    demoPersona: 'PATIENT',
  },
};

const LOCAL_STORAGE_KEY = 'clinicqueue_local_sandbox_v1';

interface LocalDbPayload {
  clinics: Clinic[];
  doctors: DoctorProfile[];
  receptionists: ReceptionistProfile[];
  availabilityPlans: AvailabilityPlan[];
  doctorAvailabilityPlans: DoctorAvailabilityPlan[];
  appointments: Appointment[];
  auditLogs: AuditLog[];
  patientDirectory: PatientProfileRecord[];
  voiceAlertLogs: VoiceAlertLogRecord[];
}

function buildSeededLocalDb(): LocalDbPayload {
  const today = todayIstDateKey();
  const clinicId = 'clinic-sanjeevani-01';
  const ownerUid = DEMO_USERS.ADMIN_OWNER.uid;
  const doc2Uid = DEMO_USERS.DOCTOR_TWO.uid;
  const recUid = DEMO_USERS.RECEPTIONIST.uid;
  const patientUid = DEMO_USERS.PATIENT.uid;

  const clinics: Clinic[] = [
    {
      id: clinicId,
      ownerUid,
      staffUids: [ownerUid, doc2Uid, recUid],
      doctorUids: [ownerUid, doc2Uid],
      receptionistUids: [ownerUid, recUid],
      active: true,
      clinicName: 'Sanjeevani Health & Polyclinic',
      townOrCity: 'Dharwad, Karnataka',
      doctorName: 'Dr. Ramesh Kulkarni',
      doctorSpecialization: 'General Medicine & Diabetology',
      logoImageData: '',
      address: 'Station Road, Near Bus Stand, Dharwad 580001',
      contactNumber: '+91 98450 11223',
      whatsappNumber: '+91 98450 11223',
      email: 'care@sanjeevaniclinic.in',
      workingDays: [1, 2, 3, 4, 5, 6],
      workingHours: '09:00 AM - 07:00 PM',
      clinicInfo: 'Walk-in and online priority tokens with transparent UPI advance and live queue status.',
      setupCompleted: true,
      upiId: 'sanjeevani.clinic@upi',
      upiPayeeName: 'Sanjeevani Polyclinic',
      upiQrImageData: '',
      minAdvanceInr: 100,
      dailyCapacity: 40,
      sundayClosed: true,
      doctorLocationStatus: DoctorLocationStatus.IN_CLINIC,
      consultationStatus: ConsultationStatus.IN_PROGRESS,
      activeOperatingDate: today,
      currentQueueNumber: 1,
      currentAppointmentId: 'appt-seed-1',
      extendedHoursNote: '',
      driveConnected: false,
      driveAccountEmail: '',
      driveFolderName: '',
      driveLastBackupAt: '',
      autoBackupEnabled: true,
      whatsappEnabled: true,
      whatsappApiKey: '',
      voiceAlertsEnabled: true,
    },
  ];

  const doctors: DoctorProfile[] = [
    {
      id: 'DR001',
      clinicId,
      doctorId: 'DR001',
      uid: ownerUid,
      email: DEMO_USERS.ADMIN_OWNER.email,
      name: 'Dr. Ramesh Kulkarni',
      designation: 'Chief Consultant',
      specialization: 'General Medicine & Diabetology',
      qualification: 'MBBS, MD (Gen Med)',
      contactNumber: '+91 98450 11223',
      photoImageData: '',
      description: 'Chronic diabetes, hypertension, fever & acute primary care consultations.',
      active: true,
      workingDays: [1, 2, 3, 4, 5, 6],
      startTime: '09:00',
      endTime: '17:00',
      currentLocationStatus: DoctorLocationStatus.IN_CLINIC,
      consultationStatus: ConsultationStatus.IN_PROGRESS,
      activeOperatingDate: today,
      currentQueueNumber: 1,
      currentAppointmentId: 'appt-seed-1',
      extendedHoursNote: '',
      isRemoved: false,
      removedAt: '',
    },
    {
      id: 'doc_dr002',
      clinicId,
      doctorId: 'DR002',
      uid: doc2Uid,
      email: DEMO_USERS.DOCTOR_TWO.email,
      name: 'Dr. Anjali Deshmukh',
      designation: 'Senior Specialist',
      specialization: 'Paediatrics & Child Care',
      qualification: 'MBBS, DCH',
      contactNumber: '+91 98450 44556',
      photoImageData: '',
      description: 'Newborn & childhood immunization, growth tracking, and paediatric consultations.',
      active: true,
      workingDays: [1, 2, 3, 4, 5, 6],
      startTime: '10:00',
      endTime: '18:00',
      currentLocationStatus: DoctorLocationStatus.AVAILABLE_FOR_BOOKINGS,
      consultationStatus: ConsultationStatus.NOT_STARTED,
      activeOperatingDate: today,
      currentQueueNumber: 0,
      currentAppointmentId: '',
      extendedHoursNote: '',
      isRemoved: false,
      removedAt: '',
    },
  ];

  const receptionists: ReceptionistProfile[] = [
    {
      id: 'REC001',
      clinicId,
      receptionistId: 'REC001',
      uid: recUid,
      name: 'Kavita Patil',
      email: DEMO_USERS.RECEPTIONIST.email,
      contactNumber: '+91 98450 77889',
      active: true,
    },
  ];

  const appointments: Appointment[] = [
    {
      id: 'appt-seed-1',
      clinicId,
      bookedByUid: patientUid,
      staffUids: clinics[0].staffUids,
      operatingDate: today,
      queueNumber: 1,
      queueLabel: 'Q-1',
      bookingRef: 'CQ-8M4K2P7R',
      doctorId: 'DR001',
      doctorUid: ownerUid,
      doctorName: 'Dr. Ramesh Kulkarni',
      doctorSpecialization: 'General Medicine & Diabetology',
      bookingSource: BookingSource.ONLINE,
      patientName: 'Suresh Kumar',
      mobileNumber: '9845012345',
      villageOrTown: 'Navalur',
      mobileOwnership: MobileOwnership.PATIENT_OWN,
      queueStatus: QueueStatus.IN_CONSULTATION,
      paymentStatus: PaymentStatus.VERIFIED,
      paymentMethod: PaymentMethod.UPI,
      advanceAmountInr: 100,
      paidAmountInr: 100,
      refundedAmountInr: 0,
      paymentReference: 'UPI40921882',
      paymentUpdatedByUid: recUid,
      arrived: true,
      emergencyPriority: false,
      absentReturnPriority: false,
      overrideUsed: false,
      overrideType: OverrideType.NONE,
      overrideReason: '',
      overrideByUid: '',
      idempotencyKey: buildOnlineIdempotencyKey(clinicId, today, '9845012345', 'Suresh Kumar'),
      voiceAlertPosition: 0,
      voiceAlertEventId: '',
    },
    {
      id: 'appt-seed-2',
      clinicId,
      bookedByUid: recUid,
      staffUids: clinics[0].staffUids,
      operatingDate: today,
      queueNumber: 2,
      queueLabel: 'Q-2',
      bookingRef: 'CQ-3N9W5X2Q',
      doctorId: 'DR001',
      doctorUid: ownerUid,
      doctorName: 'Dr. Ramesh Kulkarni',
      doctorSpecialization: 'General Medicine & Diabetology',
      bookingSource: BookingSource.WALK_IN,
      patientName: 'Priya Sharma',
      mobileNumber: '9880054321',
      villageOrTown: 'Dharwad',
      mobileOwnership: MobileOwnership.PATIENT_OWN,
      queueStatus: QueueStatus.WAITING,
      paymentStatus: PaymentStatus.VERIFIED,
      paymentMethod: PaymentMethod.CASH,
      advanceAmountInr: 100,
      paidAmountInr: 100,
      refundedAmountInr: 0,
      paymentReference: '',
      paymentUpdatedByUid: recUid,
      arrived: true,
      emergencyPriority: false,
      absentReturnPriority: false,
      overrideUsed: false,
      overrideType: OverrideType.NONE,
      overrideReason: '',
      overrideByUid: '',
      idempotencyKey: buildWalkInIdempotencyKey(clinicId, today, '9880054321', 'Priya Sharma'),
      voiceAlertPosition: 1,
      voiceAlertEventId: 'turn_DR001_appt-seed-1',
    },
    {
      id: 'appt-seed-3',
      clinicId,
      bookedByUid: patientUid,
      staffUids: clinics[0].staffUids,
      operatingDate: today,
      queueNumber: 3,
      queueLabel: 'Q-3',
      bookingRef: 'CQ-7V2L9C4T',
      doctorId: 'DR001',
      doctorUid: ownerUid,
      doctorName: 'Dr. Ramesh Kulkarni',
      doctorSpecialization: 'General Medicine & Diabetology',
      bookingSource: BookingSource.ONLINE,
      patientName: 'Anil Joshi',
      mobileNumber: '9740098765',
      villageOrTown: 'Kalghatgi',
      mobileOwnership: MobileOwnership.FAMILY_MEMBER,
      queueStatus: QueueStatus.WAITING,
      paymentStatus: PaymentStatus.INITIATED,
      paymentMethod: PaymentMethod.UPI,
      advanceAmountInr: 100,
      paidAmountInr: 0,
      refundedAmountInr: 0,
      paymentReference: '',
      paymentUpdatedByUid: '',
      arrived: false,
      emergencyPriority: false,
      absentReturnPriority: false,
      overrideUsed: false,
      overrideType: OverrideType.NONE,
      overrideReason: '',
      overrideByUid: '',
      idempotencyKey: buildOnlineIdempotencyKey(clinicId, today, '9740098765', 'Anil Joshi'),
      voiceAlertPosition: 2,
      voiceAlertEventId: 'turn_DR001_appt-seed-1',
    },
    {
      id: 'appt-seed-4',
      clinicId,
      bookedByUid: recUid,
      staffUids: clinics[0].staffUids,
      operatingDate: today,
      queueNumber: 1,
      queueLabel: 'Q-1',
      bookingRef: 'CQ-5H8R6B2Y',
      doctorId: 'doc_dr002',
      doctorUid: doc2Uid,
      doctorName: 'Dr. Anjali Deshmukh',
      doctorSpecialization: 'Paediatrics & Child Care',
      bookingSource: BookingSource.WALK_IN,
      patientName: 'Kiran Patil',
      mobileNumber: '9900112233',
      villageOrTown: 'Hubballi',
      mobileOwnership: MobileOwnership.PATIENT_OWN,
      queueStatus: QueueStatus.WAITING,
      paymentStatus: PaymentStatus.VERIFIED,
      paymentMethod: PaymentMethod.CASH,
      advanceAmountInr: 100,
      paidAmountInr: 100,
      refundedAmountInr: 0,
      paymentReference: '',
      paymentUpdatedByUid: recUid,
      arrived: true,
      emergencyPriority: false,
      absentReturnPriority: false,
      overrideUsed: false,
      overrideType: OverrideType.NONE,
      overrideReason: '',
      overrideByUid: '',
      idempotencyKey: buildWalkInIdempotencyKey(clinicId, today, '9900112233', 'Kiran Patil'),
      voiceAlertPosition: 0,
      voiceAlertEventId: '',
    },
  ];

  const auditLogs: AuditLog[] = [
    {
      id: 'audit-seed-1',
      clinicId,
      staffUids: clinics[0].staffUids,
      actorUid: recUid,
      actorRole: 'RECEPTIONIST',
      action: 'PAYMENT_VERIFIED',
      targetId: 'appt-seed-1',
      details: 'Q-1 pay=VERIFIED/UPI paid=INR 100 ref=UPI40921882',
      createdAtMillis: Date.now() - 1800_000,
    },
    {
      id: 'audit-seed-2',
      clinicId,
      staffUids: clinics[0].staffUids,
      actorUid: ownerUid,
      actorRole: 'DOCTOR',
      action: 'CONSULTATION_STARTED',
      targetId: 'appt-seed-1',
      details: `Started Q-1 for Dr. Ramesh Kulkarni (${today})`,
      createdAtMillis: Date.now() - 1200_000,
    },
  ];

  const patientDirectory: PatientProfileRecord[] = [
    {
      id: 'pat_9845012345',
      clinicId,
      patientId: 'PAT-2345',
      name: 'Suresh Kumar',
      mobileNumber: '9845012345',
      village: 'Navalur',
      registrationDate: today,
      lastVisitDate: today,
      whatsappConsent: true,
      whatsappConsentDate: today,
      recordStatus: 'ACTIVE',
    },
    {
      id: 'pat_9880054321',
      clinicId,
      patientId: 'PAT-4321',
      name: 'Priya Sharma',
      mobileNumber: '9880054321',
      village: 'Dharwad',
      registrationDate: today,
      lastVisitDate: today,
      whatsappConsent: true,
      whatsappConsentDate: today,
      recordStatus: 'ACTIVE',
    },
    {
      id: 'pat_9740098765',
      clinicId,
      patientId: 'PAT-8765',
      name: 'Anil Joshi',
      mobileNumber: '9740098765',
      village: 'Kalghatgi',
      registrationDate: today,
      lastVisitDate: today,
      whatsappConsent: true,
      whatsappConsentDate: today,
      recordStatus: 'ACTIVE',
    },
  ];

  const voiceAlertLogs: VoiceAlertLogRecord[] = [
    {
      id: 'val-seed-1',
      clinicId,
      appointmentId: 'appt-seed-2',
      doctorId: 'DR001',
      patientName: 'Priya Sharma',
      mobileNumber: '9880054321',
      queueNumber: 2,
      queueLabel: 'Q-2',
      queuePosition: 1,
      announcementText: DEFAULT_KANNADA_ANNOUNCEMENT,
      deliveryStatus: 'SENT',
      audioPlayedLocally: false,
      fcmDispatched: true,
      timestamp: `${today} 10:15 IST`,
    },
  ];

  return {
    clinics,
    doctors,
    receptionists,
    availabilityPlans: [],
    doctorAvailabilityPlans: [],
    appointments,
    auditLogs,
    patientDirectory,
    voiceAlertLogs,
  };
}

class LocalStoreManager {
  private db: LocalDbPayload;
  private listeners = new Set<() => void>();

  constructor() {
    this.db = this.load();
  }

  private load(): LocalDbPayload {
    try {
      const raw = localStorage.getItem(LOCAL_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as LocalDbPayload;
        if (parsed && Array.isArray(parsed.clinics)) {
          return parsed;
        }
      }
    } catch {
      // ignore corrupted storage
    }
    const seeded = buildSeededLocalDb();
    this.saveRaw(seeded);
    return seeded;
  }

  private saveRaw(next: LocalDbPayload) {
    this.db = next;
    try {
      localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // ignore quota errors
    }
    this.listeners.forEach((fn) => fn());
  }

  getSnapshot(): LocalDbPayload {
    return this.db;
  }

  mutate(fn: (draft: LocalDbPayload) => void) {
    const clone = JSON.parse(JSON.stringify(this.db)) as LocalDbPayload;
    fn(clone);
    this.saveRaw(clone);
  }

  resetDemo() {
    const seeded = buildSeededLocalDb();
    this.saveRaw(seeded);
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}

export const localStore = new LocalStoreManager();

export async function signInWithGoogleFirebase(): Promise<AuthUserSession> {
  if (!isFirebaseConfigured || !firebaseAuth || !googleProvider) {
    throw new Error('Firebase Web config is not set in environment variables.');
  }
  const cred = await signInWithPopup(firebaseAuth, googleProvider);
  return {
    mode: 'firebase',
    uid: cred.user.uid,
    email: cred.user.email ?? '',
    displayName: cred.user.displayName ?? cred.user.email ?? 'User',
  };
}

export async function signOutFirebase(): Promise<void> {
  if (firebaseAuth) {
    await signOut(firebaseAuth);
  }
}

export async function signInWithCloudflarePassword(email: string, password: string): Promise<AuthUserSession> {
  const res = await cloudflareApi.login({ email: email.trim(), password });
  return {
    mode: 'cloudflare',
    uid: res.user.uid,
    email: res.user.email,
    displayName: res.user.email,
    role: res.user.role,
    clinicId: res.user.clinicId ?? null,
  };
}

export async function registerWithCloudflarePassword(email: string, password: string): Promise<AuthUserSession> {
  await cloudflareApi.register({ email: email.trim(), password });
  return signInWithCloudflarePassword(email, password);
}

export async function requestCloudflarePasswordReset(email: string): Promise<string | null> {
  const res = await cloudflareApi.requestPasswordReset(email.trim());
  return res.resetToken ?? null;
}

export async function resetCloudflarePassword(resetToken: string, newPassword: string): Promise<void> {
  await cloudflareApi.resetPassword(resetToken.trim(), newPassword);
}

export async function claimCloudflareAccount(params: {
  claimToken: string;
  idToken: string;
  newPassword: string;
}): Promise<void> {
  await cloudflareApi.claimAccount({
    rawCompoundClaimToken: params.claimToken.trim(),
    verifiedIdentityProofToken: params.idToken.trim(),
    newPassword: params.newPassword,
  });
}

export async function restoreCloudflareSession(): Promise<AuthUserSession | null> {
  if (!isCloudflareBackendEnabled() || !cloudflareApi.getAccessToken()) {
    return null;
  }
  try {
    const me = await cloudflareApi.getCurrentUser();
    if (!me?.user?.uid) return null;
    return {
      mode: 'cloudflare',
      uid: me.user.uid,
      email: me.user.email,
      displayName: me.user.email,
      role: me.user.role,
      clinicId: me.user.clinicId ?? null,
    };
  } catch {
    cloudflareApi.clearTokens();
    return null;
  }
}

export async function signOutCloudflare(): Promise<void> {
  await cloudflareApi.logout();
}

export async function verifyLicensedSession(user?: AuthUserSession | null): Promise<LicenceVerificationOutcome> {
  if (user?.mode === 'cloudflare' || (isCloudflareBackendEnabled() && user?.mode !== 'firebase' && user?.mode !== 'local')) {
    try {
      const { status, bodyText } = await cloudflareApi.getLicenceStatus();
      return evaluateSessionHttpResponse(status, bodyText);
    } catch (err) {
      return {
        kind: 'TEMPORARY_FAILURE',
        message:
          err instanceof Error
            ? err.message
            : 'Unable to reach ClinicQueue licence service right now. Please retry.',
      };
    }
  }

  if (!firebaseAuth?.currentUser) {
    return {
      kind: 'TEMPORARY_FAILURE',
      message: 'Sign in with Google before verifying the clinic licence.',
    };
  }

  const callApi = async (): Promise<LicenceVerificationOutcome> => {
    const token = await firebaseAuth!.currentUser!.getIdToken(false);
    const res = await fetch(`${CLINIC_API_URL}/v1/session`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: '{}',
    });
    const text = await res.text();
    return evaluateSessionHttpResponse(res.status, text);
  };

  try {
    const first = await callApi();
    if (first.kind === 'REFRESH_TOKEN_REQUIRED') {
      await signInWithCustomToken(firebaseAuth, first.customToken);
      await firebaseAuth.currentUser!.getIdToken(true);
      const second = await callApi();
      if (second.kind === 'REFRESH_TOKEN_REQUIRED') {
        return {
          kind: 'TEMPORARY_FAILURE',
          message: 'Clinic licence claims did not refresh cleanly. Please retry.',
        };
      }
      return second;
    }
    return first;
  } catch (err) {
    return {
      kind: 'TEMPORARY_FAILURE',
      message:
        err instanceof Error
          ? err.message
          : 'Unable to reach ClinicQueue licence service right now. Please retry.',
    };
  }
}

export function getDemoLicensedSession(): LicensedSession {
  return {
    active: true,
    status: 'ACTIVE',
    licenseType: 'LIFETIME',
    expiresAtMillis: null,
    expiresAtHasTime: false,
  };
}

function mapDocToClinic(id: string, data: Record<string, unknown>): Clinic {
  return {
    id,
    ownerUid: String(data.ownerUid ?? ''),
    staffUids: Array.isArray(data.staffUids) ? data.staffUids.map(String) : [],
    doctorUids: Array.isArray(data.doctorUids) ? data.doctorUids.map(String) : [],
    receptionistUids: Array.isArray(data.receptionistUids) ? data.receptionistUids.map(String) : [],
    active: data.active !== false,
    clinicName: String(data.clinicName ?? ''),
    townOrCity: String(data.townOrCity ?? ''),
    doctorName: String(data.doctorName ?? ''),
    doctorSpecialization: String(data.doctorSpecialization ?? ''),
    logoImageData: String(data.logoImageData ?? ''),
    address: String(data.address ?? ''),
    contactNumber: String(data.contactNumber ?? ''),
    whatsappNumber: String(data.whatsappNumber ?? ''),
    email: String(data.email ?? ''),
    workingDays: Array.isArray(data.workingDays) ? data.workingDays.map(Number) : [1, 2, 3, 4, 5, 6],
    workingHours: String(data.workingHours ?? '09:00 AM - 07:00 PM'),
    clinicInfo: String(data.clinicInfo ?? ''),
    setupCompleted: data.setupCompleted !== false,
    upiId: String(data.upiId ?? ''),
    upiPayeeName: String(data.upiPayeeName ?? ''),
    upiQrImageData: String(data.upiQrImageData ?? ''),
    minAdvanceInr: Number(data.minAdvanceInr ?? 100),
    dailyCapacity: Number(data.dailyCapacity ?? 40),
    sundayClosed: data.sundayClosed !== false,
    doctorLocationStatus: String(data.doctorLocationStatus ?? DoctorLocationStatus.IN_CLINIC),
    consultationStatus: String(data.consultationStatus ?? ConsultationStatus.NOT_STARTED),
    activeOperatingDate: String(data.activeOperatingDate ?? ''),
    currentQueueNumber: Number(data.currentQueueNumber ?? 0),
    currentAppointmentId: String(data.currentAppointmentId ?? ''),
    extendedHoursNote: String(data.extendedHoursNote ?? ''),
    driveConnected: Boolean(data.driveConnected),
    driveAccountEmail: String(data.driveAccountEmail ?? ''),
    driveFolderName: String(data.driveFolderName ?? ''),
    driveLastBackupAt: String(data.driveLastBackupAt ?? ''),
    autoBackupEnabled: data.autoBackupEnabled !== false,
    whatsappEnabled: Boolean(data.whatsappEnabled),
    whatsappApiKey: String(data.whatsappApiKey ?? ''),
    voiceAlertsEnabled: data.voiceAlertsEnabled !== false,
  };
}

function mapDocToDoctor(id: string, data: Record<string, unknown>, clinicId: string): DoctorProfile {
  return {
    id,
    clinicId: String(data.clinicId ?? clinicId),
    doctorId: String(data.doctorId ?? id),
    uid: String(data.uid ?? ''),
    email: String(data.email ?? ''),
    name: String(data.name ?? ''),
    designation: String(data.designation ?? ''),
    specialization: String(data.specialization ?? ''),
    qualification: String(data.qualification ?? ''),
    contactNumber: String(data.contactNumber ?? ''),
    photoImageData: String(data.photoImageData ?? ''),
    description: String(data.description ?? ''),
    active: data.active !== false,
    workingDays: Array.isArray(data.workingDays) ? data.workingDays.map(Number) : [1, 2, 3, 4, 5, 6],
    startTime: String(data.startTime ?? '09:00'),
    endTime: String(data.endTime ?? '17:00'),
    currentLocationStatus: String(data.currentLocationStatus ?? DoctorLocationStatus.IN_CLINIC),
    consultationStatus: String(data.consultationStatus ?? ConsultationStatus.NOT_STARTED),
    activeOperatingDate: String(data.activeOperatingDate ?? ''),
    currentQueueNumber: Number(data.currentQueueNumber ?? 0),
    currentAppointmentId: String(data.currentAppointmentId ?? ''),
    extendedHoursNote: String(data.extendedHoursNote ?? ''),
    isRemoved: Boolean(data.isRemoved),
    removedAt: String(data.removedAt ?? ''),
  };
}

function mapDocToAppointment(id: string, data: Record<string, unknown>): Appointment {
  return {
    id,
    clinicId: String(data.clinicId ?? ''),
    bookedByUid: String(data.bookedByUid ?? ''),
    staffUids: Array.isArray(data.staffUids) ? data.staffUids.map(String) : [],
    operatingDate: String(data.operatingDate ?? ''),
    queueNumber: Number(data.queueNumber ?? 0),
    queueLabel: String(data.queueLabel ?? ''),
    bookingRef: String(data.bookingRef ?? ''),
    doctorId: String(data.doctorId ?? ''),
    doctorUid: String(data.doctorUid ?? ''),
    doctorName: String(data.doctorName ?? ''),
    doctorSpecialization: String(data.doctorSpecialization ?? ''),
    bookingSource: String(data.bookingSource ?? BookingSource.ONLINE),
    patientName: String(data.patientName ?? ''),
    mobileNumber: String(data.mobileNumber ?? ''),
    villageOrTown: String(data.villageOrTown ?? ''),
    mobileOwnership: String(data.mobileOwnership ?? MobileOwnership.PATIENT_OWN),
    queueStatus: String(data.queueStatus ?? QueueStatus.WAITING),
    paymentStatus: String(data.paymentStatus ?? PaymentStatus.PENDING),
    paymentMethod: String(data.paymentMethod ?? PaymentMethod.NONE),
    advanceAmountInr: Number(data.advanceAmountInr ?? 0),
    paidAmountInr: Number(data.paidAmountInr ?? 0),
    refundedAmountInr: Number(data.refundedAmountInr ?? 0),
    paymentReference: String(data.paymentReference ?? ''),
    paymentUpdatedByUid: String(data.paymentUpdatedByUid ?? ''),
    arrived: Boolean(data.arrived),
    emergencyPriority: Boolean(data.emergencyPriority),
    absentReturnPriority: Boolean(data.absentReturnPriority),
    overrideUsed: Boolean(data.overrideUsed),
    overrideType: String(data.overrideType ?? OverrideType.NONE),
    overrideReason: String(data.overrideReason ?? ''),
    overrideByUid: String(data.overrideByUid ?? ''),
    idempotencyKey: String(data.idempotencyKey ?? ''),
    voiceAlertPosition: Number(data.voiceAlertPosition ?? 0),
    voiceAlertEventId: String(data.voiceAlertEventId ?? ''),
  };
}

export function subscribeToClinicState(
  user: AuthUserSession,
  selectedClinicId: string | null,
  isPlatformAdmin: boolean,
  onChange: (patch: Partial<ClinicDataState>) => void,
  onError: (msg: string) => void,
): () => void {
  if (user.mode === 'local') {
    const emitLocal = () => {
      const snap = localStore.getSnapshot();
      const clinics = [...snap.clinics].filter((c) => c.active).sort((a, b) => a.clinicName.localeCompare(b.clinicName));
      const clinic = clinics.find((c) => c.id === selectedClinicId) ?? clinics[0] ?? null;
      if (!clinic) {
        onChange({
          clinics,
          doctors: [],
          receptionists: [],
          availabilityPlans: [],
          doctorAvailabilityPlans: [],
          myAppointments: [],
          staffAppointments: [],
          auditLogs: [],
          patientDirectory: [],
          voiceAlertLogs: [],
        });
        return;
      }

      const staffAccess = clinic.ownerUid === user.uid || clinic.staffUids.includes(user.uid) || isPlatformAdmin;
      const receptionOrOwner =
        clinic.ownerUid === user.uid || clinicHasReceptionAccess(clinic, user.uid) || isPlatformAdmin;
      const doctorOnly = !receptionOrOwner && clinicHasDoctorAccess(clinic, user.uid);

      const allDoctors = sortDoctorsWithDoctor1First(snap.doctors.filter((d) => d.clinicId === clinic.id));
      const doctors = staffAccess ? allDoctors : allDoctors.filter((d) => d.active && !d.isRemoved);

      const allAppts = snap.appointments.filter((a) => a.clinicId === clinic.id);
      const staffAppointments = receptionOrOwner
        ? [...allAppts].sort((a, b) => a.operatingDate.localeCompare(b.operatingDate) || a.queueNumber - b.queueNumber)
        : doctorOnly
          ? allAppts
              .filter((a) => a.doctorUid === user.uid)
              .sort((a, b) => a.operatingDate.localeCompare(b.operatingDate) || a.queueNumber - b.queueNumber)
          : [];

      const myAppointments = allAppts
        .filter((a) => a.bookedByUid === user.uid)
        .sort((a, b) => b.operatingDate.localeCompare(a.operatingDate) || a.queueNumber - b.queueNumber);

      onChange({
        clinics,
        doctors,
        receptionists: staffAccess
          ? snap.receptionists.filter((r) => r.clinicId === clinic.id).sort((a, b) => a.name.localeCompare(b.name))
          : [],
        availabilityPlans: snap.availabilityPlans
          .filter((p) => p.clinicId === clinic.id)
          .sort((a, b) => a.dateKey.localeCompare(b.dateKey)),
        doctorAvailabilityPlans: snap.doctorAvailabilityPlans
          .filter((p) => p.clinicId === clinic.id)
          .sort((a, b) => a.dateKey.localeCompare(b.dateKey) || a.doctorId.localeCompare(b.doctorId)),
        myAppointments,
        staffAppointments,
        auditLogs: staffAccess
          ? snap.auditLogs
              .filter((l) => l.clinicId === clinic.id)
              .sort((a, b) => (b.createdAtMillis ?? 0) - (a.createdAtMillis ?? 0))
          : [],
        patientDirectory: staffAccess
          ? snap.patientDirectory.filter((p) => p.clinicId === clinic.id).sort((a, b) => a.name.localeCompare(b.name))
          : [],
        voiceAlertLogs: staffAccess
          ? snap.voiceAlertLogs.filter((v) => v.clinicId === clinic.id)
          : [],
      });
    };

    emitLocal();
    return localStore.subscribe(emitLocal);
  }

  if (user.mode === 'cloudflare') {
    let active = true;
    let wsUnsub: (() => void) | null = null;
    let subscribedClinicId = '';

    const loadCloudflareState = async () => {
      try {
        const listRes = await cloudflareApi.listClinics();
        if (!active) return;
        const clinics = (listRes.clinics || [])
          .map((row) => mapCfClinic(row))
          .filter((c) => c.active)
          .sort((a, b) => a.clinicName.localeCompare(b.clinicName));

        const chosen = clinics.find((c) => c.id === selectedClinicId) ?? clinics[0] ?? null;
        if (!chosen) {
          const mineRes = await cloudflareApi.getMyAppointments().catch(() => ({ appointments: [] }));
          if (!active) return;
          onChange({
            clinics,
            doctors: [],
            receptionists: [],
            availabilityPlans: [],
            doctorAvailabilityPlans: [],
            myAppointments: (mineRes.appointments || []).map(mapCfAppointment),
            staffAppointments: [],
            auditLogs: [],
            patientDirectory: [],
            voiceAlertLogs: [],
          });
          return;
        }

        const state = await cloudflareApi.getClinicState(chosen.id);
        if (!active) return;
        const doctors = sortDoctorsWithDoctor1First(
          (state.doctors || []).map((d) => mapCfDoctor(d, chosen.id)),
        );
        const receptionists = (state.receptionists || [])
          .map((r) => mapCfReceptionist(r, chosen.id))
          .sort((a, b) => a.name.localeCompare(b.name));

        const baseClinic = mapCfClinic(state.clinic || chosen);
        const enrichedClinic: Clinic = {
          ...baseClinic,
          doctorUids: Array.from(
            new Set([
              baseClinic.ownerUid,
              ...doctors.filter((d) => d.active && d.uid).map((d) => d.uid),
              ...(state.membership?.isDoctor ? [user.uid] : []),
            ].filter(Boolean)),
          ),
          receptionistUids: Array.from(
            new Set([
              baseClinic.ownerUid,
              ...receptionists.filter((r) => r.active && r.uid).map((r) => r.uid),
              ...(state.membership?.isReceptionist ? [user.uid] : []),
            ].filter(Boolean)),
          ),
          staffUids: Array.from(
            new Set([
              baseClinic.ownerUid,
              ...doctors.filter((d) => d.active && d.uid).map((d) => d.uid),
              ...receptionists.filter((r) => r.active && r.uid).map((r) => r.uid),
              ...(state.membership?.isStaff ? [user.uid] : []),
            ].filter(Boolean)),
          ),
        };
        const updatedClinics = clinics.map((c) => (c.id === enrichedClinic.id ? enrichedClinic : c));

        const receptionOrOwner = Boolean(state.membership?.isOwner || state.membership?.isReceptionist || isPlatformAdmin);
        const doctorOnly = !receptionOrOwner && Boolean(state.membership?.isDoctor);
        const allStaffAppts = (state.staffAppointments || []).map(mapCfAppointment);
        const filteredStaffAppts = receptionOrOwner
          ? allStaffAppts.sort((a, b) => a.operatingDate.localeCompare(b.operatingDate) || a.queueNumber - b.queueNumber)
          : doctorOnly
            ? allStaffAppts
                .filter((a) => a.doctorUid === user.uid || a.doctorId === state.membership?.doctorId)
                .sort((a, b) => a.operatingDate.localeCompare(b.operatingDate) || a.queueNumber - b.queueNumber)
            : [];

        onChange({
          clinics: updatedClinics,
          doctors: state.membership?.isStaff ? doctors : doctors.filter((d) => d.active && !d.isRemoved),
          receptionists,
          availabilityPlans: (state.clinicAvailability || [])
            .map((p) => mapCfAvailabilityPlan(p, chosen.id))
            .sort((a, b) => a.dateKey.localeCompare(b.dateKey)),
          doctorAvailabilityPlans: (state.doctorAvailability || [])
            .map((p) => mapCfDoctorAvailabilityPlan(p, chosen.id))
            .sort((a, b) => a.dateKey.localeCompare(b.dateKey) || a.doctorId.localeCompare(b.doctorId)),
          myAppointments: (state.myAppointments || [])
            .map(mapCfAppointment)
            .sort((a, b) => b.operatingDate.localeCompare(a.operatingDate) || a.queueNumber - b.queueNumber),
          staffAppointments: filteredStaffAppts,
          auditLogs: (state.auditLogs || []).map((l) => mapCfAuditLog(l, chosen.id)),
          patientDirectory: (state.patientDirectory || [])
            .map((p) => mapCfPatient(p, chosen.id))
            .sort((a, b) => a.name.localeCompare(b.name)),
          voiceAlertLogs: (state.voiceAlertLogs || []).map((v) => mapCfVoiceAlert(v, chosen.id)),
        });

        if (subscribedClinicId !== chosen.id) {
          subscribedClinicId = chosen.id;
          wsUnsub?.();
          wsUnsub = cloudflareApi.subscribeQueue(
            chosen.id,
            '',
            todayIstDateKey(),
            () => {
              if (active) void loadCloudflareState();
            },
            () => {
              // WebSocket reconnects automatically inside CloudflareClinicApi
            },
          );
        }
      } catch (err) {
        if (active) {
          onError(err instanceof Error ? err.message : 'Failed to load Cloudflare clinic state.');
        }
      }
    };

    const onLocalRefresh = () => {
      if (active) void loadCloudflareState();
    };
    cfRefreshListeners.add(onLocalRefresh);
    void loadCloudflareState();

    return () => {
      active = false;
      cfRefreshListeners.delete(onLocalRefresh);
      wsUnsub?.();
    };
  }

  if (!firestoreDb) {
    onError('Firestore is not configured.');
    return () => {};
  }

  const unsubs: Unsubscribe[] = [];
  let activeClinic: Clinic | null = null;
  let subClinicUnsubs: Unsubscribe[] = [];
  let doctorTimer: number | null = null;

  const clearClinicSubs = () => {
    subClinicUnsubs.forEach((u) => u());
    subClinicUnsubs = [];
    if (doctorTimer !== null) {
      window.clearInterval(doctorTimer);
      doctorTimer = null;
    }
  };

  const attachClinicSubs = (clinic: Clinic | null) => {
    clearClinicSubs();
    activeClinic = clinic;
    if (!clinic || !firestoreDb) {
      onChange({
        doctors: [],
        receptionists: [],
        availabilityPlans: [],
        doctorAvailabilityPlans: [],
        myAppointments: [],
        staffAppointments: [],
        auditLogs: [],
        patientDirectory: [],
        voiceAlertLogs: [],
      });
      return;
    }

    const db = firestoreDb;
    const clinicRef = doc(db, 'clinics', clinic.id);
    const staffAccess = clinic.ownerUid === user.uid || clinic.staffUids.includes(user.uid) || isPlatformAdmin;
    const receptionOrOwner =
      clinic.ownerUid === user.uid || clinicHasReceptionAccess(clinic, user.uid) || isPlatformAdmin;
    const doctorOnly = !receptionOrOwner && clinicHasDoctorAccess(clinic, user.uid);

    subClinicUnsubs.push(
      onSnapshot(
        query(collection(clinicRef, 'availability'), where('clinicId', '==', clinic.id)),
        (snap) => {
          onChange({
            availabilityPlans: snap.docs
              .map((d) => {
                const raw = d.data();
                return {
                  id: d.id,
                  clinicId: String(raw.clinicId ?? clinic.id),
                  dateKey: String(raw.dateKey ?? d.id),
                  status: String(raw.status ?? AvailabilityStatus.IN_TOWN),
                  returnDate: String(raw.returnDate ?? ''),
                  planGroupId: String(raw.planGroupId ?? ''),
                  note: String(raw.note ?? ''),
                  updatedByUid: String(raw.updatedByUid ?? ''),
                };
              })
              .sort((a, b) => a.dateKey.localeCompare(b.dateKey)),
          });
        },
        (err) => onError(err.message),
      ),
    );

    subClinicUnsubs.push(
      onSnapshot(
        query(collection(clinicRef, 'doctorAvailability'), where('clinicId', '==', clinic.id)),
        (snap) => {
          onChange({
            doctorAvailabilityPlans: snap.docs
              .map((d) => {
                const raw = d.data();
                return {
                  id: d.id,
                  clinicId: String(raw.clinicId ?? clinic.id),
                  doctorId: String(raw.doctorId ?? ''),
                  dateKey: String(raw.dateKey ?? ''),
                  status: String(raw.status ?? AvailabilityStatus.IN_CLINIC),
                  returnDate: String(raw.returnDate ?? ''),
                  planGroupId: String(raw.planGroupId ?? ''),
                  note: String(raw.note ?? ''),
                  updatedByUid: String(raw.updatedByUid ?? ''),
                };
              })
              .sort((a, b) => a.dateKey.localeCompare(b.dateKey) || a.doctorId.localeCompare(b.doctorId)),
          });
        },
        (err) => onError(err.message),
      ),
    );

    subClinicUnsubs.push(
      onSnapshot(
        query(collection(clinicRef, 'appointments'), where('bookedByUid', '==', user.uid)),
        (snap) => {
          onChange({
            myAppointments: snap.docs
              .map((d) => mapDocToAppointment(d.id, d.data()))
              .sort((a, b) => b.operatingDate.localeCompare(a.operatingDate) || a.queueNumber - b.queueNumber),
          });
        },
        (err) => onError(err.message),
      ),
    );

    if (staffAccess) {
      subClinicUnsubs.push(
        onSnapshot(
          collection(clinicRef, 'doctors'),
          (snap) => {
            onChange({
              doctors: sortDoctorsWithDoctor1First(
                snap.docs.map((d) => mapDocToDoctor(d.id, d.data(), clinic.id)),
              ),
            });
          },
          (err) => onError(err.message),
        ),
      );
      subClinicUnsubs.push(
        onSnapshot(
          collection(clinicRef, 'receptionists'),
          (snap) => {
            onChange({
              receptionists: snap.docs
                .map((d) => {
                  const raw = d.data();
                  return {
                    id: d.id,
                    clinicId: String(raw.clinicId ?? clinic.id),
                    receptionistId: String(raw.receptionistId ?? d.id),
                    uid: String(raw.uid ?? ''),
                    name: String(raw.name ?? ''),
                    email: String(raw.email ?? ''),
                    contactNumber: String(raw.contactNumber ?? ''),
                    active: raw.active !== false,
                  };
                })
                .sort((a, b) => a.name.localeCompare(b.name)),
            });
          },
          (err) => onError(err.message),
        ),
      );
      subClinicUnsubs.push(
        onSnapshot(
          query(collection(clinicRef, 'auditLogs'), where('clinicId', '==', clinic.id)),
          (snap) => {
            onChange({
              auditLogs: snap.docs.map((d) => {
                const raw = d.data();
                return {
                  id: d.id,
                  clinicId: String(raw.clinicId ?? clinic.id),
                  staffUids: Array.isArray(raw.staffUids) ? raw.staffUids.map(String) : [],
                  actorUid: String(raw.actorUid ?? ''),
                  actorRole: String(raw.actorRole ?? 'ADMIN'),
                  action: String(raw.action ?? ''),
                  targetId: String(raw.targetId ?? ''),
                  details: String(raw.details ?? ''),
                };
              }),
            });
          },
          (err) => onError(err.message),
        ),
      );
      subClinicUnsubs.push(
        onSnapshot(
          collection(clinicRef, 'patientDirectory'),
          (snap) => {
            onChange({
              patientDirectory: snap.docs
                .map((d) => {
                  const raw = d.data();
                  return {
                    id: d.id,
                    clinicId: String(raw.clinicId ?? clinic.id),
                    patientId: String(raw.patientId ?? ''),
                    name: String(raw.name ?? ''),
                    mobileNumber: String(raw.mobileNumber ?? ''),
                    village: String(raw.village ?? ''),
                    registrationDate: String(raw.registrationDate ?? ''),
                    lastVisitDate: String(raw.lastVisitDate ?? ''),
                    whatsappConsent: Boolean(raw.whatsappConsent),
                    whatsappConsentDate: String(raw.whatsappConsentDate ?? ''),
                    recordStatus: String(raw.recordStatus ?? 'ACTIVE'),
                  };
                })
                .sort((a, b) => a.name.localeCompare(b.name)),
            });
          },
          (err) => onError(err.message),
        ),
      );
      subClinicUnsubs.push(
        onSnapshot(
          collection(clinicRef, 'voiceAlertLogs'),
          (snap) => {
            onChange({
              voiceAlertLogs: snap.docs.map((d) => {
                const raw = d.data();
                return {
                  id: d.id,
                  clinicId: String(raw.clinicId ?? clinic.id),
                  appointmentId: String(raw.appointmentId ?? ''),
                  doctorId: String(raw.doctorId ?? ''),
                  patientName: String(raw.patientName ?? ''),
                  mobileNumber: String(raw.mobileNumber ?? ''),
                  queueNumber: Number(raw.queueNumber ?? 0),
                  queueLabel: String(raw.queueLabel ?? ''),
                  queuePosition: Number(raw.queuePosition ?? 1),
                  announcementText: String(raw.announcementText ?? DEFAULT_KANNADA_ANNOUNCEMENT),
                  deliveryStatus: String(raw.deliveryStatus ?? 'SENT'),
                  audioPlayedLocally: Boolean(raw.audioPlayedLocally),
                  fcmDispatched: Boolean(raw.fcmDispatched),
                  timestamp: String(raw.timestamp ?? ''),
                };
              }),
            });
          },
          (err) => onError(err.message),
        ),
      );
    } else {
      let publicDoctorFetchInFlight = false;
      const fetchPublicDoctors = async () => {
        if (document.visibilityState !== 'visible' || publicDoctorFetchInFlight) return;
        publicDoctorFetchInFlight = true;
        try {
          const token = await firebaseAuth?.currentUser?.getIdToken(false);
          if (!token) return;
          const res = await fetch(`${CLINIC_API_URL}/v1/clinics/${clinic.id}/doctors`, {
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
          });
          if (!res.ok) return;
          const payload = (await res.json()) as { doctors?: Record<string, unknown>[] };
          const list = (payload.doctors ?? [])
            .map((item) => mapDocToDoctor(String(item.id ?? ''), item, clinic.id))
            .filter((d) => d.id && d.active && !d.isRemoved);
          onChange({ doctors: sortDoctorsWithDoctor1First(list) });
        } catch {
          // ignore background refresh error
        } finally {
          publicDoctorFetchInFlight = false;
        }
      };
      void fetchPublicDoctors();
      doctorTimer = window.setInterval(fetchPublicDoctors, 120_000);
    }

    if (receptionOrOwner) {
      subClinicUnsubs.push(
        onSnapshot(
          query(collection(clinicRef, 'appointments'), where('clinicId', '==', clinic.id)),
          (snap) => {
            onChange({
              staffAppointments: snap.docs
                .map((d) => mapDocToAppointment(d.id, d.data()))
                .sort((a, b) => a.operatingDate.localeCompare(b.operatingDate) || a.queueNumber - b.queueNumber),
            });
          },
          (err) => onError(err.message),
        ),
      );
    } else if (doctorOnly) {
      subClinicUnsubs.push(
        onSnapshot(
          query(collection(clinicRef, 'appointments'), where('doctorUid', '==', user.uid)),
          (snap) => {
            onChange({
              staffAppointments: snap.docs
                .map((d) => mapDocToAppointment(d.id, d.data()))
                .sort((a, b) => a.operatingDate.localeCompare(b.operatingDate) || a.queueNumber - b.queueNumber),
            });
          },
          (err) => onError(err.message),
        ),
      );
    }
  };

  unsubs.push(
    onSnapshot(
      query(collection(firestoreDb, 'clinics'), where('active', '==', true)),
      (snap) => {
        const clinics = snap.docs
          .map((d) => mapDocToClinic(d.id, d.data()))
          .sort((a, b) => a.clinicName.localeCompare(b.clinicName));
        onChange({ clinics });
        const chosen = clinics.find((c) => c.id === selectedClinicId) ?? clinics[0] ?? null;
        if (chosen?.id !== activeClinic?.id) {
          attachClinicSubs(chosen);
        }
      },
      (err) => onError(err.message),
    ),
  );

  return () => {
    clearClinicSubs();
    unsubs.forEach((u) => u());
  };
}

// --- MUTATION OPERATIONS ---

async function syncFirebaseStaffRoster(clinicId: string) {
  if (!firestoreDb) return;
  const clinicRef = doc(firestoreDb, 'clinics', clinicId);
  const clinicSnap = await getDoc(clinicRef);
  if (!clinicSnap.exists()) return;
  const clinic = mapDocToClinic(clinicSnap.id, clinicSnap.data());
  const ownerUid = clinic.ownerUid;
  const docSnap = await getDocs(collection(clinicRef, 'doctors'));
  const recSnap = await getDocs(collection(clinicRef, 'receptionists'));
  const docs = docSnap.docs.map((d) => mapDocToDoctor(d.id, d.data(), clinicId));
  const recs = recSnap.docs.map((d) => ({
    uid: String(d.data().uid ?? ''),
    active: d.data().active !== false,
  }));

  const activeDocUids = docs.filter((d) => d.active && d.uid).map((d) => d.uid);
  const activeRecUids = recs.filter((r) => r.active && r.uid).map((r) => r.uid);
  const mergedDoctors = Array.from(new Set([ownerUid, ...clinic.doctorUids, ...activeDocUids].filter(Boolean))).slice(
    0,
    25,
  );
  const mergedRec = Array.from(
    new Set([ownerUid, ...clinic.receptionistUids, ...activeRecUids].filter(Boolean)),
  ).slice(0, 25);
  const mergedStaff = Array.from(
    new Set([ownerUid, ...clinic.staffUids, ...mergedDoctors, ...mergedRec].filter(Boolean)),
  ).slice(0, 50);

  await updateDoc(clinicRef, {
    doctorUids: mergedDoctors,
    receptionistUids: mergedRec,
    staffUids: mergedStaff,
    updatedAt: serverTimestamp(),
  });
}

export async function createClinic(user: AuthUserSession, input: CreateClinicInput): Promise<string> {
  if (input.clinicName.trim().length < 2) throw new Error('Clinic name must be at least 2 characters.');
  if (input.townOrCity.trim().length < 2) throw new Error('Town/city must be at least 2 characters.');
  if (input.doctorName.trim().length < 2) throw new Error('Doctor name must be at least 2 characters.');
  if (input.doctorSpecialization.trim().length < 2) throw new Error('Specialization must be at least 2 characters.');
  if (input.upiId.trim().length < 3 || !input.upiId.includes('@')) throw new Error('Enter a valid UPI ID.');

  const today = todayIstDateKey();
  const cleanWorkingDays = input.workingDays.filter((d) => d >= 0 && d <= 6);
  const finalDays = cleanWorkingDays.length > 0 ? Array.from(new Set(cleanWorkingDays)) : [1, 2, 3, 4, 5, 6];

  if (user.mode === 'local') {
    const clinicId = `clinic_${Date.now().toString(36)}`;
    localStore.mutate((draft) => {
      draft.clinics.push({
        id: clinicId,
        ownerUid: user.uid,
        staffUids: [user.uid],
        doctorUids: [user.uid],
        receptionistUids: [user.uid],
        active: true,
        clinicName: input.clinicName.trim(),
        townOrCity: input.townOrCity.trim(),
        doctorName: input.doctorName.trim(),
        doctorSpecialization: input.doctorSpecialization.trim(),
        logoImageData: input.logoImageData,
        address: input.address.trim().slice(0, 240),
        contactNumber: input.contactNumber.trim().slice(0, 24),
        whatsappNumber: input.whatsappNumber.trim().slice(0, 24),
        email: input.email.trim().slice(0, 120),
        workingDays: finalDays,
        workingHours: input.workingHours.trim() || '09:00 AM - 07:00 PM',
        clinicInfo: input.clinicInfo.trim().slice(0, 600),
        setupCompleted: true,
        upiId: input.upiId.trim(),
        upiPayeeName: input.upiPayeeName.trim() || input.clinicName.trim(),
        upiQrImageData: input.upiQrImageData,
        minAdvanceInr: input.minAdvanceInr,
        dailyCapacity: input.dailyCapacity,
        sundayClosed: input.sundayClosed,
        doctorLocationStatus: DoctorLocationStatus.IN_CLINIC,
        consultationStatus: ConsultationStatus.NOT_STARTED,
        activeOperatingDate: today,
        currentQueueNumber: 0,
        currentAppointmentId: '',
        extendedHoursNote: '',
        driveConnected: false,
        driveAccountEmail: '',
        driveFolderName: '',
        driveLastBackupAt: '',
        autoBackupEnabled: true,
        whatsappEnabled: false,
        whatsappApiKey: '',
        voiceAlertsEnabled: true,
      });
      draft.doctors.push({
        id: 'DR001',
        clinicId,
        doctorId: 'DR001',
        uid: input.linkOwnerAsDoctor ? user.uid : '',
        email: input.linkOwnerAsDoctor ? user.email.toLowerCase() : '',
        name: input.doctorName.trim(),
        designation: input.doctorDesignation.trim() || 'Consultant',
        specialization: input.doctorSpecialization.trim(),
        qualification: input.doctorQualification.trim(),
        contactNumber: input.contactNumber.trim(),
        photoImageData: '',
        description: '',
        active: true,
        workingDays: finalDays,
        startTime: '09:00',
        endTime: '17:00',
        currentLocationStatus: DoctorLocationStatus.IN_CLINIC,
        consultationStatus: ConsultationStatus.NOT_STARTED,
        activeOperatingDate: today,
        currentQueueNumber: 0,
        currentAppointmentId: '',
        extendedHoursNote: '',
        isRemoved: false,
        removedAt: '',
      });
    });
    return clinicId;
  }

  if (user.mode === 'cloudflare') {
    const res = await cloudflareApi.createClinic({
      clinicName: input.clinicName.trim(),
      townOrCity: input.townOrCity.trim(),
      doctorName: input.doctorName.trim(),
      doctorSpecialization: input.doctorSpecialization.trim(),
      upiId: input.upiId.trim(),
      upiPayeeName: input.upiPayeeName.trim() || input.clinicName.trim(),
      upiQrImageData: input.upiQrImageData,
      logoImageData: input.logoImageData,
      address: input.address.trim().slice(0, 240),
      contactNumber: input.contactNumber.trim().slice(0, 24),
      whatsappNumber: input.whatsappNumber.trim().slice(0, 24),
      email: input.email.trim().slice(0, 120),
      workingDays: finalDays,
      workingHours: input.workingHours.trim() || '09:00 AM - 07:00 PM',
      clinicInfo: input.clinicInfo.trim().slice(0, 600),
      minAdvanceInr: input.minAdvanceInr,
      dailyCapacity: input.dailyCapacity,
      sundayClosed: input.sundayClosed,
    });
    triggerCloudflareRefresh();
    return res.clinicId;
  }

  if (!firestoreDb) throw new Error('Firestore unavailable.');
  const docRef = doc(collection(firestoreDb, 'clinics'));
  await setDoc(docRef, {
    ownerUid: user.uid,
    staffUids: [user.uid],
    doctorUids: [user.uid],
    receptionistUids: [user.uid],
    active: true,
    clinicName: input.clinicName.trim(),
    townOrCity: input.townOrCity.trim(),
    doctorName: input.doctorName.trim(),
    doctorSpecialization: input.doctorSpecialization.trim(),
    logoImageData: input.logoImageData,
    address: input.address.trim().slice(0, 240),
    contactNumber: input.contactNumber.trim().slice(0, 24),
    whatsappNumber: input.whatsappNumber.trim().slice(0, 24),
    email: input.email.trim().slice(0, 120),
    workingDays: finalDays,
    workingHours: input.workingHours.trim().slice(0, 100),
    clinicInfo: input.clinicInfo.trim().slice(0, 600),
    setupCompleted: true,
    upiId: input.upiId.trim(),
    upiPayeeName: input.upiPayeeName.trim() || input.clinicName.trim(),
    upiQrImageData: input.upiQrImageData,
    minAdvanceInr: input.minAdvanceInr,
    dailyCapacity: input.dailyCapacity,
    sundayClosed: input.sundayClosed,
    doctorLocationStatus: DoctorLocationStatus.IN_CLINIC,
    consultationStatus: ConsultationStatus.NOT_STARTED,
    activeOperatingDate: today,
    currentQueueNumber: 0,
    currentAppointmentId: '',
    extendedHoursNote: '',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  await setDoc(doc(docRef, 'doctors', 'DR001'), {
    clinicId: docRef.id,
    doctorId: 'DR001',
    uid: input.linkOwnerAsDoctor ? user.uid : '',
    email: input.linkOwnerAsDoctor ? user.email.toLowerCase() : '',
    name: input.doctorName.trim(),
    designation: input.doctorDesignation.trim().slice(0, 80),
    specialization: input.doctorSpecialization.trim(),
    qualification: input.doctorQualification.trim().slice(0, 120),
    contactNumber: input.contactNumber.trim().slice(0, 24),
    photoImageData: '',
    description: '',
    active: true,
    isRemoved: false,
    removedAt: '',
    workingDays: finalDays,
    startTime: '09:00',
    endTime: '17:00',
    currentLocationStatus: DoctorLocationStatus.IN_CLINIC,
    consultationStatus: ConsultationStatus.NOT_STARTED,
    activeOperatingDate: today,
    currentQueueNumber: 0,
    currentAppointmentId: '',
    extendedHoursNote: '',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  return docRef.id;
}

export async function updateClinicSettings(user: AuthUserSession, input: UpdateClinicInput): Promise<void> {
  const cleanDays = Array.from(new Set(input.workingDays.filter((d) => d >= 0 && d <= 6)));
  const mergedDoctors = Array.from(new Set([input.ownerUid, ...input.extraDoctorUids].filter(Boolean))).slice(0, 25);
  const mergedReception = Array.from(
    new Set([input.ownerUid, ...input.extraReceptionistUids].filter(Boolean)),
  ).slice(0, 25);
  const mergedStaff = Array.from(
    new Set([input.ownerUid, ...input.extraStaffUids, ...mergedDoctors, ...mergedReception].filter(Boolean)),
  ).slice(0, 50);

  if (user.mode === 'local') {
    localStore.mutate((draft) => {
      const idx = draft.clinics.findIndex((c) => c.id === input.clinicId);
      if (idx >= 0) {
        draft.clinics[idx] = {
          ...draft.clinics[idx],
          clinicName: input.clinicName.trim(),
          townOrCity: input.townOrCity.trim(),
          doctorName: input.doctorName.trim(),
          doctorSpecialization: input.doctorSpecialization.trim(),
          logoImageData: input.logoImageData,
          address: input.address.trim().slice(0, 240),
          contactNumber: input.contactNumber.trim().slice(0, 24),
          whatsappNumber: input.whatsappNumber.trim().slice(0, 24),
          email: input.email.trim().slice(0, 120),
          workingDays: cleanDays,
          workingHours: input.workingHours.trim().slice(0, 100),
          clinicInfo: input.clinicInfo.trim().slice(0, 600),
          upiId: input.upiId.trim(),
          upiPayeeName: input.upiPayeeName.trim() || input.clinicName.trim(),
          upiQrImageData: input.upiQrImageData,
          minAdvanceInr: input.minAdvanceInr,
          dailyCapacity: input.dailyCapacity,
          sundayClosed: input.sundayClosed,
          doctorUids: mergedDoctors,
          receptionistUids: mergedReception,
          staffUids: mergedStaff,
        };
      }
    });
    return;
  }

  if (user.mode === 'cloudflare') {
    await cloudflareApi.updateClinic(input.clinicId, {
      clinicName: input.clinicName.trim(),
      townOrCity: input.townOrCity.trim(),
      doctorName: input.doctorName.trim(),
      doctorSpecialization: input.doctorSpecialization.trim(),
      logoImageData: input.logoImageData,
      address: input.address.trim().slice(0, 240),
      contactNumber: input.contactNumber.trim().slice(0, 24),
      whatsappNumber: input.whatsappNumber.trim().slice(0, 24),
      email: input.email.trim().slice(0, 120),
      workingDays: cleanDays,
      workingHours: input.workingHours.trim().slice(0, 100),
      clinicInfo: input.clinicInfo.trim().slice(0, 600),
      upiId: input.upiId.trim(),
      upiPayeeName: input.upiPayeeName.trim() || input.clinicName.trim(),
      upiQrImageData: input.upiQrImageData,
      minAdvanceInr: input.minAdvanceInr,
      dailyCapacity: input.dailyCapacity,
      sundayClosed: input.sundayClosed,
    });
    triggerCloudflareRefresh();
    return;
  }

  if (!firestoreDb) throw new Error('Firestore unavailable.');
  await updateDoc(doc(firestoreDb, 'clinics', input.clinicId), {
    clinicName: input.clinicName.trim(),
    townOrCity: input.townOrCity.trim(),
    doctorName: input.doctorName.trim(),
    doctorSpecialization: input.doctorSpecialization.trim(),
    logoImageData: input.logoImageData,
    address: input.address.trim().slice(0, 240),
    contactNumber: input.contactNumber.trim().slice(0, 24),
    whatsappNumber: input.whatsappNumber.trim().slice(0, 24),
    email: input.email.trim().slice(0, 120),
    workingDays: cleanDays,
    workingHours: input.workingHours.trim().slice(0, 100),
    clinicInfo: input.clinicInfo.trim().slice(0, 600),
    setupCompleted: true,
    upiId: input.upiId.trim(),
    upiPayeeName: input.upiPayeeName.trim() || input.clinicName.trim(),
    upiQrImageData: input.upiQrImageData,
    minAdvanceInr: input.minAdvanceInr,
    dailyCapacity: input.dailyCapacity,
    sundayClosed: input.sundayClosed,
    staffUids: mergedStaff,
    doctorUids: mergedDoctors,
    receptionistUids: mergedReception,
    updatedAt: serverTimestamp(),
  });
  await syncFirebaseStaffRoster(input.clinicId);
}

export async function saveDoctor(
  user: AuthUserSession,
  clinicId: string,
  doctor: DoctorProfile,
): Promise<string> {
  if (doctor.name.trim().length < 2) throw new Error('Doctor name must be at least 2 characters.');
  if (doctor.specialization.trim().length < 2) throw new Error('Specialisation must be at least 2 characters.');
  if (doctor.startTime >= doctor.endTime) throw new Error('Start time must be before end time.');

  if (user.mode === 'local') {
    let savedId = doctor.id;
    localStore.mutate((draft) => {
      const clinicDocs = draft.doctors.filter((d) => d.clinicId === clinicId);
      const nextCode = generateNextDoctorId(clinicDocs);
      const permanentCode = doctor.doctorId || (doctor.id === 'DR001' ? 'DR001' : nextCode);
      if (!savedId) {
        savedId = permanentCode === 'DR001' ? 'DR001' : `doc_${Date.now().toString(36)}`;
      }
      const existingIdx = draft.doctors.findIndex((d) => d.id === savedId && d.clinicId === clinicId);
      const nextDoc: DoctorProfile = {
        ...doctor,
        id: savedId,
        clinicId,
        doctorId: existingIdx >= 0 ? draft.doctors[existingIdx].doctorId : permanentCode,
        uid: doctor.uid.trim(),
        email: doctor.email.trim().toLowerCase(),
        name: doctor.name.trim(),
        specialization: doctor.specialization.trim(),
        isRemoved: false,
        removedAt: '',
      };
      if (existingIdx >= 0) {
        draft.doctors[existingIdx] = nextDoc;
      } else {
        draft.doctors.push(nextDoc);
        draft.auditLogs.push({
          id: `audit_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          clinicId,
          staffUids: [],
          actorUid: user.uid,
          actorRole: 'ADMIN',
          action: 'DOCTOR_ADDED',
          targetId: savedId,
          details: `Doctor ${nextDoc.doctorId} (${nextDoc.name}) added`,
          createdAtMillis: Date.now(),
        });
      }
      const cIdx = draft.clinics.findIndex((c) => c.id === clinicId);
      if (cIdx >= 0 && nextDoc.active && nextDoc.uid) {
        const c = draft.clinics[cIdx];
        c.doctorUids = Array.from(new Set([...c.doctorUids, nextDoc.uid]));
        c.staffUids = Array.from(new Set([...c.staffUids, nextDoc.uid]));
      }
    });
    return savedId;
  }

  if (user.mode === 'cloudflare') {
    const res = await cloudflareApi.saveDoctor(clinicId, {
      doctorId: doctor.doctorId || doctor.id || undefined,
      uid: doctor.uid.trim(),
      email: doctor.email.trim().toLowerCase(),
      name: doctor.name.trim(),
      designation: doctor.designation.trim(),
      specialization: doctor.specialization.trim(),
      qualification: doctor.qualification.trim(),
      contactNumber: doctor.contactNumber.trim(),
      photoImageData: doctor.photoImageData,
      description: doctor.description.trim(),
      active: doctor.active,
      workingDays: doctor.workingDays,
      startTime: doctor.startTime,
      endTime: doctor.endTime,
    });
    triggerCloudflareRefresh();
    return String(res.doctor?.doctorId || res.doctor?.id || doctor.id || '');
  }

  if (!firestoreDb) throw new Error('Firestore unavailable.');
  const clinicRef = doc(firestoreDb, 'clinics', clinicId);
  const doctorsCol = collection(clinicRef, 'doctors');
  const existingSnap = await getDocs(doctorsCol);
  const existingDoctors = existingSnap.docs.map((d) => mapDocToDoctor(d.id, d.data(), clinicId));
  const nextDocCode = generateNextDoctorId(existingDoctors);
  const targetId = doctor.id || (nextDocCode === 'DR001' ? 'DR001' : `doc_${crypto.randomUUID().slice(0, 12)}`);
  const docRef = doc(doctorsCol, targetId);
  const current = await getDoc(docRef);
  const permanentDoctorId =
    (current.exists() ? String(current.data().doctorId ?? '') : '') ||
    doctor.doctorId ||
    (targetId === 'DR001' ? 'DR001' : nextDocCode);

  await setDoc(
    docRef,
    {
      clinicId,
      doctorId: permanentDoctorId,
      uid: doctor.uid.trim(),
      email: doctor.email.trim().toLowerCase(),
      name: doctor.name.trim(),
      designation: doctor.designation.trim().slice(0, 80),
      specialization: doctor.specialization.trim(),
      qualification: doctor.qualification.trim().slice(0, 120),
      contactNumber: doctor.contactNumber.trim().slice(0, 24),
      photoImageData: doctor.photoImageData,
      description: doctor.description.trim().slice(0, 400),
      active: doctor.active,
      isRemoved: false,
      removedAt: '',
      workingDays: doctor.workingDays,
      startTime: doctor.startTime,
      endTime: doctor.endTime,
      currentLocationStatus: safeDoctorLocation(doctor.currentLocationStatus),
      consultationStatus: safeConsultationStatus(doctor.consultationStatus),
      activeOperatingDate: doctor.activeOperatingDate,
      currentQueueNumber: doctor.currentQueueNumber,
      currentAppointmentId: doctor.currentAppointmentId,
      extendedHoursNote: doctor.extendedHoursNote.trim().slice(0, 120),
      updatedAt: serverTimestamp(),
      ...(current.exists() ? {} : { createdAt: serverTimestamp() }),
    },
    { merge: true },
  );

  if (!current.exists()) {
    await setDoc(doc(collection(clinicRef, 'auditLogs')), {
      clinicId,
      staffUids: [user.uid],
      actorUid: user.uid,
      actorRole: 'ADMIN',
      action: 'DOCTOR_ADDED',
      targetId: docRef.id,
      details: `Doctor ${permanentDoctorId} (${doctor.name}) added`,
      createdAt: serverTimestamp(),
    });
  }
  await syncFirebaseStaffRoster(clinicId);
  return docRef.id;
}

export async function setDoctorActive(
  user: AuthUserSession,
  clinicId: string,
  doctorId: string,
  active: boolean,
): Promise<void> {
  if (user.mode === 'local') {
    localStore.mutate((draft) => {
      const idx = draft.doctors.findIndex((d) => d.clinicId === clinicId && d.id === doctorId);
      if (idx >= 0) draft.doctors[idx].active = active;
    });
    return;
  }
  if (user.mode === 'cloudflare') {
    await cloudflareApi.setDoctorActive(clinicId, doctorId, active);
    triggerCloudflareRefresh();
    return;
  }
  if (!firestoreDb) throw new Error('Firestore unavailable.');
  await updateDoc(doc(firestoreDb, 'clinics', clinicId, 'doctors', doctorId), {
    active,
    updatedAt: serverTimestamp(),
  });
  await syncFirebaseStaffRoster(clinicId);
}

export async function removeDoctor(
  user: AuthUserSession,
  clinicId: string,
  doctorId: string,
): Promise<void> {
  if (doctorId === 'DR001' || doctorId === 'legacy-primary') {
    throw new Error('Doctor No. 1 represents the clinic owner and primary doctor and cannot be removed.');
  }
  if (user.mode === 'local') {
    localStore.mutate((draft) => {
      const d = draft.doctors.find((item) => item.clinicId === clinicId && item.id === doctorId);
      if (!d) throw new Error('Doctor profile not found.');
      if (d.doctorId === 'DR001') {
        throw new Error('Doctor No. 1 represents the clinic owner and primary doctor and cannot be removed.');
      }
      const activeCount = draft.appointments.filter(
        (a) =>
          a.clinicId === clinicId &&
          (a.doctorId === doctorId || a.doctorId === d.doctorId) &&
          (safeQueueStatus(a.queueStatus) === QueueStatus.WAITING ||
            safeQueueStatus(a.queueStatus) === QueueStatus.IN_CONSULTATION),
      ).length;
      if (activeCount > 0) {
        throw new Error(
          `Dr. ${d.name} (${d.doctorId}) has ${activeCount} active appointment(s). Please reassign or conclude them first.`,
        );
      }
      d.active = false;
      d.isRemoved = true;
      d.removedAt = todayIstDateKey();
      draft.auditLogs.push({
        id: `audit_${Date.now()}`,
        clinicId,
        staffUids: [],
        actorUid: user.uid,
        actorRole: 'ADMIN',
        action: 'DOCTOR_REMOVED',
        targetId: doctorId,
        details: `Dr. ${d.name} (${d.doctorId}) removed. Number ${d.doctorId} released for recycling.`,
        createdAtMillis: Date.now(),
      });
    });
    return;
  }

  if (user.mode === 'cloudflare') {
    await cloudflareApi.removeDoctor(clinicId, doctorId);
    triggerCloudflareRefresh();
    return;
  }

  if (!firestoreDb) throw new Error('Firestore unavailable.');
  const clinicRef = doc(firestoreDb, 'clinics', clinicId);
  const docRef = doc(clinicRef, 'doctors', doctorId);
  const docSnap = await getDoc(docRef);
  if (!docSnap.exists()) throw new Error('Doctor profile not found.');
  const docName = String(docSnap.data().name ?? '');
  const docCode = String(docSnap.data().doctorId ?? doctorId);
  if (docCode === 'DR001') {
    throw new Error('Doctor No. 1 represents the clinic owner and primary doctor and cannot be removed.');
  }
  const apptSnap = await getDocs(query(collection(clinicRef, 'appointments'), where('clinicId', '==', clinicId)));
  const activeCount = apptSnap.docs.filter((d) => {
    const a = mapDocToAppointment(d.id, d.data());
    return (
      (a.doctorId === doctorId || a.doctorId === docCode) &&
      (safeQueueStatus(a.queueStatus) === QueueStatus.WAITING ||
        safeQueueStatus(a.queueStatus) === QueueStatus.IN_CONSULTATION)
    );
  }).length;
  if (activeCount > 0) {
    throw new Error(
      `Dr. ${docName} (${docCode}) has ${activeCount} active patient appointment(s). Please reassign or complete them first.`,
    );
  }
  await updateDoc(docRef, {
    active: false,
    isRemoved: true,
    removedAt: todayIstDateKey(),
    updatedAt: serverTimestamp(),
  });
  await setDoc(doc(collection(clinicRef, 'auditLogs')), {
    clinicId,
    staffUids: [user.uid],
    actorUid: user.uid,
    actorRole: 'ADMIN',
    action: 'DOCTOR_REMOVED',
    targetId: doctorId,
    details: `Dr. ${docName} (${docCode}) removed. Doctor number ${docCode} released for recycling.`,
    createdAt: serverTimestamp(),
  });
  await syncFirebaseStaffRoster(clinicId);
}

export async function saveReceptionist(
  user: AuthUserSession,
  clinicId: string,
  rec: ReceptionistProfile,
): Promise<string> {
  if (rec.name.trim().length < 2) throw new Error('Receptionist name must be at least 2 characters.');
  if (user.mode === 'local') {
    let savedId = rec.id;
    localStore.mutate((draft) => {
      const existingList = draft.receptionists.filter((r) => r.clinicId === clinicId);
      if (!savedId) savedId = generateNextReceptionistId(existingList);
      const idx = draft.receptionists.findIndex((r) => r.clinicId === clinicId && r.id === savedId);
      const payload: ReceptionistProfile = {
        ...rec,
        id: savedId,
        clinicId,
        receptionistId: rec.receptionistId || savedId,
        uid: rec.uid.trim(),
        name: rec.name.trim(),
        email: rec.email.trim().toLowerCase(),
        contactNumber: rec.contactNumber.trim(),
      };
      if (idx >= 0) draft.receptionists[idx] = payload;
      else draft.receptionists.push(payload);
      const cIdx = draft.clinics.findIndex((c) => c.id === clinicId);
      if (cIdx >= 0 && payload.active && payload.uid) {
        const c = draft.clinics[cIdx];
        c.receptionistUids = Array.from(new Set([...c.receptionistUids, payload.uid]));
        c.staffUids = Array.from(new Set([...c.staffUids, payload.uid]));
      }
    });
    return savedId;
  }

  if (user.mode === 'cloudflare') {
    const res = await cloudflareApi.saveReceptionist(clinicId, {
      receptionistId: rec.receptionistId || rec.id || undefined,
      uid: rec.uid.trim(),
      name: rec.name.trim(),
      email: rec.email.trim().toLowerCase(),
      contactNumber: rec.contactNumber.trim(),
      active: rec.active,
    });
    triggerCloudflareRefresh();
    return String(res.receptionist?.receptionist_id || res.receptionist?.receptionistId || rec.id || '');
  }

  if (!firestoreDb) throw new Error('Firestore unavailable.');
  const clinicRef = doc(firestoreDb, 'clinics', clinicId);
  const col = collection(clinicRef, 'receptionists');
  const snap = await getDocs(col);
  const existingList = snap.docs.map((d) => ({
    id: d.id,
    clinicId,
    receptionistId: String(d.data().receptionistId ?? d.id),
    uid: String(d.data().uid ?? ''),
    name: String(d.data().name ?? ''),
    email: String(d.data().email ?? ''),
    contactNumber: String(d.data().contactNumber ?? ''),
    active: d.data().active !== false,
  }));
  const targetId = rec.id || generateNextReceptionistId(existingList);
  const ref = doc(col, targetId);
  const current = await getDoc(ref);
  await setDoc(
    ref,
    {
      clinicId,
      receptionistId: rec.receptionistId || targetId,
      uid: rec.uid.trim(),
      name: rec.name.trim(),
      email: rec.email.trim().toLowerCase(),
      contactNumber: rec.contactNumber.trim().slice(0, 24),
      active: rec.active,
      updatedAt: serverTimestamp(),
      ...(current.exists() ? {} : { createdAt: serverTimestamp() }),
    },
    { merge: true },
  );
  await syncFirebaseStaffRoster(clinicId);
  return targetId;
}

export async function setReceptionistActive(
  user: AuthUserSession,
  clinicId: string,
  receptionistId: string,
  active: boolean,
): Promise<void> {
  if (user.mode === 'local') {
    localStore.mutate((draft) => {
      const idx = draft.receptionists.findIndex((r) => r.clinicId === clinicId && r.id === receptionistId);
      if (idx >= 0) draft.receptionists[idx].active = active;
    });
    return;
  }
  if (user.mode === 'cloudflare') {
    await cloudflareApi.setReceptionistActive(clinicId, receptionistId, active);
    triggerCloudflareRefresh();
    return;
  }
  if (!firestoreDb) throw new Error('Firestore unavailable.');
  await updateDoc(doc(firestoreDb, 'clinics', clinicId, 'receptionists', receptionistId), {
    active,
    updatedAt: serverTimestamp(),
  });
  await syncFirebaseStaffRoster(clinicId);
}

export async function bookOnlineAppointment(
  user: AuthUserSession,
  clinic: Clinic,
  doctor: DoctorProfile,
  operatingDate: string,
  patientName: string,
  mobileNumber: string,
  villageOrTown: string,
  mobileOwnership: MobileOwnership,
  upiAlreadyOpened: boolean,
): Promise<BookingOutcome> {
  const normalizedMobile = normalizeMobile(mobileNumber);
  if (!doctor.active || doctor.clinicId !== clinic.id) {
    throw new Error('The selected doctor is not active for bookings.');
  }
  if (!isValidDateKey(operatingDate)) throw new Error('Invalid appointment date.');
  if (!isValidPatientName(patientName)) throw new Error('Enter patient full name (2-80 chars).');
  if (!isValidIndianMobile(normalizedMobile)) throw new Error('Enter a valid 10-digit Indian mobile number.');
  if (!isValidVillageOrTown(villageOrTown)) throw new Error('Enter village, town, or place (2-80 chars).');

  if (user.mode === 'local') {
    let outcome: BookingOutcome | null = null;
    localStore.mutate((draft) => {
      const docPlans = Object.fromEntries(
        draft.doctorAvailabilityPlans
          .filter((p) => p.clinicId === clinic.id && p.doctorId === doctor.id)
          .map((p) => [p.dateKey, p]),
      );
      const clinicPlans = Object.fromEntries(
        draft.availabilityPlans.filter((p) => p.clinicId === clinic.id).map((p) => [p.dateKey, p]),
      );
      const dayDocAppts = draft.appointments.filter(
        (a) =>
          a.clinicId === clinic.id &&
          a.doctorId === doctor.id &&
          a.operatingDate === operatingDate &&
          safeQueueStatus(a.queueStatus) !== QueueStatus.CANCELLED,
      );
      const evalRes = evaluateDoctorDateAvailability(
        clinic,
        doctor,
        operatingDate,
        docPlans,
        clinicPlans,
        todayIstDateKey(),
        dayDocAppts.length,
      );
      if (!evalRes.bookableByPatient) {
        throw new Error('Selected doctor is unavailable on this date.');
      }

      const idempKey = buildOnlineIdempotencyKey(clinic.id, operatingDate, normalizedMobile, patientName);
      const existing = draft.appointments.find(
        (a) =>
          a.clinicId === clinic.id &&
          a.idempotencyKey === idempKey &&
          safeQueueStatus(a.queueStatus) !== QueueStatus.CANCELLED,
      );
      if (existing) {
        outcome = { appointment: existing, reusedExisting: true };
        return;
      }

      const nextNum =
        draft.appointments
          .filter((a) => a.clinicId === clinic.id && a.doctorId === doctor.id && a.operatingDate === operatingDate)
          .reduce((max, a) => Math.max(max, a.queueNumber), 0) + 1;

      const appt: Appointment = {
        id: `appt_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        clinicId: clinic.id,
        bookedByUid: user.uid,
        staffUids: clinic.staffUids,
        operatingDate,
        queueNumber: nextNum,
        queueLabel: `Q-${nextNum}`,
        bookingRef: generateBookingReference(),
        doctorId: doctor.id,
        doctorUid: doctor.uid,
        doctorName: doctor.name,
        doctorSpecialization: doctor.specialization,
        bookingSource: BookingSource.ONLINE,
        patientName: patientName.trim(),
        mobileNumber: normalizedMobile,
        villageOrTown: villageOrTown.trim(),
        mobileOwnership,
        queueStatus: QueueStatus.WAITING,
        paymentStatus: upiAlreadyOpened ? PaymentStatus.INITIATED : PaymentStatus.PENDING,
        paymentMethod: upiAlreadyOpened ? PaymentMethod.UPI : PaymentMethod.NONE,
        advanceAmountInr: clinic.minAdvanceInr,
        paidAmountInr: 0,
        refundedAmountInr: 0,
        paymentReference: '',
        paymentUpdatedByUid: '',
        arrived: false,
        emergencyPriority: false,
        absentReturnPriority: false,
        overrideUsed: false,
        overrideType: OverrideType.NONE,
        overrideReason: '',
        overrideByUid: '',
        idempotencyKey: idempKey,
        voiceAlertPosition: 0,
        voiceAlertEventId: '',
        createdAtMillis: Date.now(),
      };
      draft.appointments.push(appt);
      outcome = { appointment: appt, reusedExisting: false };
    });
    return outcome!;
  }

  if (user.mode === 'cloudflare') {
    const res = await cloudflareApi.bookOnline({
      clinicId: clinic.id,
      doctorId: doctor.doctorId || doctor.id,
      operatingDate,
      patientName: patientName.trim(),
      mobileNumber: normalizedMobile,
      villageOrTown: villageOrTown.trim(),
      mobileOwnership,
      requestId: crypto.randomUUID(),
    });
    const b = res.booking;
    const appointmentId = String(b.appointmentId ?? '');
    if (upiAlreadyOpened && appointmentId) {
      await cloudflareApi.markUpiInitiated(clinic.id, appointmentId).catch(() => {});
    }
    triggerCloudflareRefresh();
    return {
      reusedExisting: Boolean(b.reused),
      appointment: mapCfAppointment({
        ...b,
        id: appointmentId,
        clinicId: clinic.id,
        bookedByUid: user.uid,
        staffUids: clinic.staffUids,
        operatingDate,
        doctorId: doctor.doctorId || doctor.id,
        doctorUid: doctor.uid,
        patientName: patientName.trim(),
        mobileNumber: normalizedMobile,
        villageOrTown: villageOrTown.trim(),
        mobileOwnership,
        paymentStatus: upiAlreadyOpened ? PaymentStatus.INITIATED : b.paymentStatus || PaymentStatus.PENDING,
        paymentMethod: upiAlreadyOpened ? PaymentMethod.UPI : b.paymentMethod || PaymentMethod.NONE,
        advanceAmountInr: clinic.minAdvanceInr,
      }),
    };
  }

  if (!firebaseAuth?.currentUser) throw new Error('Sign in before booking.');
  const token = await firebaseAuth.currentUser.getIdToken(false);
  const res = await fetch(`${CLINIC_API_URL}/v1/bookings/online`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      clinicId: clinic.id,
      doctorId: doctor.id,
      operatingDate,
      patientName: patientName.trim(),
      mobileNumber: normalizedMobile,
      villageOrTown: villageOrTown.trim(),
      mobileOwnership,
      requestId: crypto.randomUUID(),
    }),
  });
  const bodyText = await res.text();
  if (!res.ok) {
    let code = '';
    try {
      code = String((JSON.parse(bodyText) as { error?: string }).error ?? '');
    } catch {
      code = '';
    }
    throw new Error(code || `Online booking failed (HTTP ${res.status}).`);
  }
  const parsed = JSON.parse(bodyText) as { booking: Record<string, unknown> };
  const b = parsed.booking;
  const appointmentId = String(b.appointmentId ?? '');
  if (upiAlreadyOpened && appointmentId && firestoreDb) {
    try {
      await updateDoc(doc(firestoreDb, 'clinics', clinic.id, 'appointments', appointmentId), {
        paymentStatus: PaymentStatus.INITIATED,
        paymentMethod: PaymentMethod.UPI,
        updatedAt: serverTimestamp(),
      });
    } catch {
      // ignore non-fatal status update
    }
  }
  return {
    reusedExisting: Boolean(b.reused),
    appointment: {
      id: appointmentId,
      clinicId: clinic.id,
      bookedByUid: user.uid,
      staffUids: clinic.staffUids,
      operatingDate,
      queueNumber: Number(b.queueNumber ?? 0),
      queueLabel: String(b.queueLabel ?? `Q-${b.queueNumber ?? 0}`),
      bookingRef: String(b.bookingRef ?? ''),
      doctorId: doctor.id,
      doctorUid: doctor.uid,
      doctorName: String(b.doctorName || doctor.name),
      doctorSpecialization: String(b.doctorSpecialization || doctor.specialization),
      bookingSource: BookingSource.ONLINE,
      patientName: patientName.trim(),
      mobileNumber: normalizedMobile,
      villageOrTown: villageOrTown.trim(),
      mobileOwnership,
      queueStatus: QueueStatus.WAITING,
      paymentStatus: upiAlreadyOpened ? PaymentStatus.INITIATED : PaymentStatus.PENDING,
      paymentMethod: upiAlreadyOpened ? PaymentMethod.UPI : PaymentMethod.NONE,
      advanceAmountInr: clinic.minAdvanceInr,
      paidAmountInr: 0,
      refundedAmountInr: 0,
      paymentReference: '',
      paymentUpdatedByUid: '',
      arrived: false,
      emergencyPriority: false,
      absentReturnPriority: false,
      overrideUsed: false,
      overrideType: OverrideType.NONE,
      overrideReason: '',
      overrideByUid: '',
      idempotencyKey: '',
      voiceAlertPosition: 0,
      voiceAlertEventId: '',
    },
  };
}

export async function registerWalkInAppointment(
  user: AuthUserSession,
  params: {
    clinic: Clinic;
    operatingDate: string;
    patientName: string;
    mobileNumber: string;
    villageOrTown: string;
    mobileOwnership: MobileOwnership;
    paymentMethod: PaymentMethod;
    paymentVerifiedNow: boolean;
    paidAmountInr: number;
    overrideType: OverrideType;
    overrideReason: string;
    doctorId: string;
  },
): Promise<BookingOutcome> {
  const normalizedMobile = normalizeMobile(params.mobileNumber);
  if (!isValidDateKey(params.operatingDate)) throw new Error('Invalid operating date.');
  if (!isValidPatientName(params.patientName)) throw new Error('Enter patient full name (2-80 chars).');
  if (!isValidIndianMobile(normalizedMobile)) throw new Error('Enter valid 10-digit Indian mobile.');
  if (!isValidVillageOrTown(params.villageOrTown)) throw new Error('Enter village/town (2-80 chars).');
  if (params.overrideType !== OverrideType.NONE && params.overrideReason.trim().length < 3) {
    throw new Error('Override justification must be at least 3 characters.');
  }

  if (user.mode === 'local') {
    let outcome: BookingOutcome | null = null;
    localStore.mutate((draft) => {
      const doctor = draft.doctors.find(
        (d) => d.clinicId === params.clinic.id && d.id === params.doctorId && !d.isRemoved,
      );
      if (!doctor) throw new Error('Doctor not found.');

      const idempKey = buildWalkInIdempotencyKey(
        params.clinic.id,
        params.operatingDate,
        normalizedMobile,
        params.patientName,
      );
      const existing = draft.appointments.find(
        (a) =>
          a.clinicId === params.clinic.id &&
          a.idempotencyKey === idempKey &&
          safeQueueStatus(a.queueStatus) !== QueueStatus.CANCELLED,
      );
      if (existing) {
        outcome = { appointment: existing, reusedExisting: true };
        return;
      }

      const nextNum =
        draft.appointments
          .filter(
            (a) =>
              a.clinicId === params.clinic.id &&
              a.doctorId === doctor.id &&
              a.operatingDate === params.operatingDate,
          )
          .reduce((max, a) => Math.max(max, a.queueNumber), 0) + 1;

      const appt: Appointment = {
        id: `appt_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        clinicId: params.clinic.id,
        bookedByUid: user.uid,
        staffUids: params.clinic.staffUids,
        operatingDate: params.operatingDate,
        queueNumber: nextNum,
        queueLabel: `Q-${nextNum}`,
        bookingRef: generateBookingReference(),
        doctorId: doctor.id,
        doctorUid: doctor.uid,
        doctorName: doctor.name,
        doctorSpecialization: doctor.specialization,
        bookingSource: BookingSource.WALK_IN,
        patientName: params.patientName.trim(),
        mobileNumber: normalizedMobile,
        villageOrTown: params.villageOrTown.trim(),
        mobileOwnership: params.mobileOwnership,
        queueStatus: QueueStatus.WAITING,
        paymentStatus: params.paymentVerifiedNow ? PaymentStatus.VERIFIED : PaymentStatus.PENDING,
        paymentMethod: params.paymentVerifiedNow ? params.paymentMethod : PaymentMethod.NONE,
        advanceAmountInr: params.clinic.minAdvanceInr,
        paidAmountInr: params.paymentVerifiedNow ? params.paidAmountInr : 0,
        refundedAmountInr: 0,
        paymentReference: '',
        paymentUpdatedByUid: params.paymentVerifiedNow ? user.uid : '',
        arrived: true,
        emergencyPriority: false,
        absentReturnPriority: false,
        overrideUsed: params.overrideType !== OverrideType.NONE,
        overrideType: params.overrideType,
        overrideReason: params.overrideReason.trim(),
        overrideByUid: params.overrideType !== OverrideType.NONE ? user.uid : '',
        idempotencyKey: idempKey,
        voiceAlertPosition: 0,
        voiceAlertEventId: '',
        createdAtMillis: Date.now(),
      };
      draft.appointments.push(appt);
      if (params.overrideType !== OverrideType.NONE) {
        draft.auditLogs.push({
          id: `audit_${Date.now()}`,
          clinicId: params.clinic.id,
          staffUids: params.clinic.staffUids,
          actorUid: user.uid,
          actorRole: 'RECEPTIONIST',
          action: 'WALK_IN_OVERRIDE',
          targetId: appt.id,
          details: `${appt.queueLabel} [${params.overrideType}] ${params.overrideReason.trim()}`,
          createdAtMillis: Date.now(),
        });
      }
      outcome = { appointment: appt, reusedExisting: false };
    });
    return outcome!;
  }

  if (user.mode === 'cloudflare') {
    const res = await cloudflareApi.bookWalkIn({
      clinicId: params.clinic.id,
      doctorId: params.doctorId,
      operatingDate: params.operatingDate,
      patientName: params.patientName.trim(),
      mobileNumber: normalizedMobile,
      villageOrTown: params.villageOrTown.trim(),
      mobileOwnership: params.mobileOwnership,
      paymentVerifiedNow: params.paymentVerifiedNow,
      paymentMethod: params.paymentVerifiedNow ? params.paymentMethod : PaymentMethod.NONE,
      paidAmountInr: params.paymentVerifiedNow ? params.paidAmountInr : 0,
      overrideType: params.overrideType,
      overrideReason: params.overrideReason.trim(),
      requestId: crypto.randomUUID(),
    });
    triggerCloudflareRefresh();
    return {
      reusedExisting: Boolean(res.booking?.reused),
      appointment: mapCfAppointment({
        ...res.booking,
        id: res.booking?.appointmentId,
        clinicId: params.clinic.id,
        patientName: params.patientName.trim(),
        mobileNumber: normalizedMobile,
        villageOrTown: params.villageOrTown.trim(),
        mobileOwnership: params.mobileOwnership,
      }),
    };
  }

  if (!firebaseAuth?.currentUser) throw new Error('Sign in before registering a walk-in.');
  const token = await firebaseAuth.currentUser.getIdToken(false);
  const res = await fetch(`${CLINIC_API_URL}/v1/bookings/walk-in`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      clinicId: params.clinic.id,
      doctorId: params.doctorId,
      operatingDate: params.operatingDate,
      patientName: params.patientName.trim(),
      mobileNumber: normalizedMobile,
      villageOrTown: params.villageOrTown.trim(),
      mobileOwnership: params.mobileOwnership,
      paymentVerifiedNow: params.paymentVerifiedNow,
      paymentMethod: params.paymentVerifiedNow ? params.paymentMethod : PaymentMethod.NONE,
      paidAmountInr: params.paymentVerifiedNow ? params.paidAmountInr : 0,
      overrideType: params.overrideType,
      overrideReason: params.overrideReason.trim(),
    }),
  });
  const bodyText = await res.text();
  if (!res.ok) {
    let code = '';
    try {
      code = String((JSON.parse(bodyText) as { error?: string }).error ?? '');
    } catch {
      code = '';
    }
    throw new Error(code || `Walk-in registration failed (HTTP ${res.status}).`);
  }
  const b = (JSON.parse(bodyText) as { booking: Record<string, unknown>; reused?: boolean }).booking;
  return {
    reusedExisting: Boolean(b.reused),
    appointment: mapDocToAppointment(String(b.appointmentId ?? ''), b),
  };
}

export async function reassignAppointment(
  user: AuthUserSession,
  clinicId: string,
  appointmentId: string,
  doctorId: string,
  operatingDate: string,
  reason: string,
): Promise<string> {
  if (reason.trim().length < 3) throw new Error('Enter a reason (3-200 characters).');
  if (user.mode === 'local') {
    let label = '';
    localStore.mutate((draft) => {
      const appt = draft.appointments.find((a) => a.clinicId === clinicId && a.id === appointmentId);
      const destDoc = draft.doctors.find((d) => d.clinicId === clinicId && d.id === doctorId && d.active && !d.isRemoved);
      if (!appt) throw new Error('Appointment not found.');
      if (!destDoc) throw new Error('Destination doctor is unavailable.');
      if (
        safeQueueStatus(appt.queueStatus) === QueueStatus.COMPLETED ||
        safeQueueStatus(appt.queueStatus) === QueueStatus.CANCELLED ||
        safeQueueStatus(appt.queueStatus) === QueueStatus.IN_CONSULTATION
      ) {
        throw new Error('Completed, cancelled, or in-consultation appointments cannot be reassigned.');
      }
      const nextNum =
        draft.appointments
          .filter((a) => a.clinicId === clinicId && a.doctorId === destDoc.id && a.operatingDate === operatingDate)
          .reduce((max, a) => Math.max(max, a.queueNumber), 0) + 1;
      appt.doctorId = destDoc.id;
      appt.doctorUid = destDoc.uid;
      appt.doctorName = destDoc.name;
      appt.doctorSpecialization = destDoc.specialization;
      appt.operatingDate = operatingDate;
      appt.queueNumber = nextNum;
      appt.queueLabel = `Q-${nextNum}`;
      label = appt.queueLabel;
      draft.auditLogs.push({
        id: `audit_${Date.now()}`,
        clinicId,
        staffUids: [],
        actorUid: user.uid,
        actorRole: 'RECEPTIONIST',
        action: 'APPOINTMENT_REASSIGNED',
        targetId: appointmentId,
        details: `Reassigned to ${destDoc.name} (${operatingDate}) as ${appt.queueLabel}: ${reason.trim()}`,
        createdAtMillis: Date.now(),
      });
    });
    return label;
  }

  if (user.mode === 'cloudflare') {
    const res = await cloudflareApi.reassignAppointment({
      clinicId,
      appointmentId,
      doctorId,
      operatingDate,
      reason: reason.trim(),
      requestId: crypto.randomUUID(),
    });
    triggerCloudflareRefresh();
    return res.reassignment?.queueLabel || `Reassigned to ${res.reassignment?.doctorName || 'doctor'}`;
  }

  if (!firebaseAuth?.currentUser) throw new Error('Sign in before reassigning an appointment.');
  const token = await firebaseAuth.currentUser.getIdToken(false);
  const res = await fetch(`${CLINIC_API_URL}/v1/appointments/reassign`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      clinicId,
      appointmentId,
      doctorId,
      operatingDate,
      reason: reason.trim(),
      requestId: crypto.randomUUID(),
    }),
  });
  const bodyText = await res.text();
  if (!res.ok) throw new Error(`Appointment reassignment failed (HTTP ${res.status}).`);
  const parsed = JSON.parse(bodyText) as { reassignment?: { queueLabel?: string; doctorName?: string } };
  return parsed.reassignment?.queueLabel || `Reassigned to ${parsed.reassignment?.doctorName || 'doctor'}`;
}

export async function markUpiPaymentInitiated(
  user: AuthUserSession,
  clinicId: string,
  appointmentId: string,
): Promise<void> {
  if (user.mode === 'local') {
    localStore.mutate((draft) => {
      const appt = draft.appointments.find((a) => a.clinicId === clinicId && a.id === appointmentId);
      if (appt) {
        appt.paymentStatus = PaymentStatus.INITIATED;
        appt.paymentMethod = PaymentMethod.UPI;
      }
    });
    return;
  }
  if (user.mode === 'cloudflare') {
    await cloudflareApi.markUpiInitiated(clinicId, appointmentId);
    triggerCloudflareRefresh();
    return;
  }
  if (!firestoreDb) return;
  await updateDoc(doc(firestoreDb, 'clinics', clinicId, 'appointments', appointmentId), {
    paymentStatus: PaymentStatus.INITIATED,
    paymentMethod: PaymentMethod.UPI,
    updatedAt: serverTimestamp(),
  });
}

export async function cancelOwnAppointment(
  user: AuthUserSession,
  clinicId: string,
  appointmentId: string,
): Promise<void> {
  if (user.mode === 'local') {
    localStore.mutate((draft) => {
      const appt = draft.appointments.find((a) => a.clinicId === clinicId && a.id === appointmentId);
      if (appt) appt.queueStatus = QueueStatus.CANCELLED;
    });
    return;
  }
  if (user.mode === 'cloudflare') {
    await cloudflareApi.cancelAppointment(clinicId, appointmentId);
    triggerCloudflareRefresh();
    return;
  }
  if (!firestoreDb) return;
  await updateDoc(doc(firestoreDb, 'clinics', clinicId, 'appointments', appointmentId), {
    queueStatus: QueueStatus.CANCELLED,
    cancelledAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
}

export async function verifyArrivalAndPayment(
  user: AuthUserSession,
  clinic: Clinic,
  appointment: Appointment,
  markArrived: boolean,
  paymentStatus: PaymentStatus,
  paymentMethod: PaymentMethod,
  paidAmountInr: number,
  refundedAmountInr: number,
  paymentReference: string,
): Promise<void> {
  const cleanPaid = Math.max(0, Math.min(50000, paidAmountInr));
  const cleanRefund = isPaymentRefundedOrReversed(paymentStatus)
    ? Math.max(0, Math.min(50000, refundedAmountInr))
    : 0;
  const cleanRef = paymentReference.trim().slice(0, 80);
  const auditAction =
    paymentStatus === PaymentStatus.REFUNDED
      ? 'PAYMENT_REFUNDED'
      : paymentStatus === PaymentStatus.REVERSED
        ? 'PAYMENT_REVERSED'
        : 'PAYMENT_VERIFIED';

  if (user.mode === 'local') {
    localStore.mutate((draft) => {
      const appt = draft.appointments.find((a) => a.clinicId === clinic.id && a.id === appointment.id);
      if (!appt) return;
      appt.paymentStatus = paymentStatus;
      appt.paymentMethod = paymentMethod;
      appt.paidAmountInr = cleanPaid;
      appt.refundedAmountInr = cleanRefund;
      appt.paymentReference = cleanRef;
      appt.paymentUpdatedByUid = user.uid;
      if (
        safeQueueStatus(appt.queueStatus) !== QueueStatus.COMPLETED &&
        safeQueueStatus(appt.queueStatus) !== QueueStatus.CANCELLED
      ) {
        appt.arrived = markArrived;
      }
      draft.auditLogs.push({
        id: `audit_${Date.now()}`,
        clinicId: clinic.id,
        staffUids: clinic.staffUids,
        actorUid: user.uid,
        actorRole: 'RECEPTIONIST',
        action: auditAction,
        targetId: appt.id,
        details: `${appt.queueLabel} pay=${paymentStatus}/${paymentMethod} paid=INR ${cleanPaid} refund=INR ${cleanRefund}${cleanRef ? ` ref=${cleanRef}` : ''}`,
        createdAtMillis: Date.now(),
      });
    });
    return;
  }

  if (user.mode === 'cloudflare') {
    await cloudflareApi.verifyPayment({
      clinicId: clinic.id,
      appointmentId: appointment.id,
      arrived: markArrived,
      paymentStatus,
      paymentMethod,
      paidAmountInr: cleanPaid,
      refundedAmountInr: cleanRefund,
      paymentReference: cleanRef,
    });
    triggerCloudflareRefresh();
    return;
  }

  if (!firestoreDb) return;
  const batch = writeBatch(firestoreDb);
  const apptRef = doc(firestoreDb, 'clinics', clinic.id, 'appointments', appointment.id);
  const updates: Record<string, unknown> = {
    paymentStatus,
    paymentMethod,
    paidAmountInr: cleanPaid,
    refundedAmountInr: cleanRefund,
    paymentReference: cleanRef,
    paymentUpdatedByUid: user.uid,
    paymentUpdatedAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
  if (
    safeQueueStatus(appointment.queueStatus) !== QueueStatus.COMPLETED &&
    safeQueueStatus(appointment.queueStatus) !== QueueStatus.CANCELLED
  ) {
    updates.arrived = markArrived;
  }
  batch.update(apptRef, updates);
  batch.set(doc(collection(firestoreDb, 'clinics', clinic.id, 'auditLogs')), {
    clinicId: clinic.id,
    staffUids: clinic.staffUids,
    actorUid: user.uid,
    actorRole: 'RECEPTIONIST',
    action: auditAction,
    targetId: appointment.id,
    details: `${appointment.queueLabel} pay=${paymentStatus}/${paymentMethod} paid=INR ${cleanPaid} refund=INR ${cleanRefund}${cleanRef ? ` ref=${cleanRef}` : ''}`.slice(
      0,
      300,
    ),
    createdAt: serverTimestamp(),
  });
  await batch.commit();
}

export async function recordDailyRegisterClosure(
  user: AuthUserSession,
  clinic: Clinic,
  operatingDate: string,
  appointments: Appointment[],
): Promise<void> {
  if (!isValidDateKey(operatingDate)) throw new Error('Select a valid operating date.');
  const dateAppts = appointments.filter((a) => a.operatingDate === operatingDate);
  const verified = dateAppts.filter((a) => a.paymentStatus === PaymentStatus.VERIFIED);
  const totalVerifiedInr = verified.reduce((s, a) => s + a.paidAmountInr, 0);
  const details = `Appointments=${dateAppts.length}; completed=${dateAppts.filter((a) => a.queueStatus === QueueStatus.COMPLETED).length}; cancelled=${dateAppts.filter((a) => a.queueStatus === QueueStatus.CANCELLED).length}; verified=${verified.length}/INR ${totalVerifiedInr}`;

  if (user.mode === 'local') {
    localStore.mutate((draft) => {
      const exists = draft.auditLogs.some(
        (l) => l.clinicId === clinic.id && l.id === `daily-close-${operatingDate}`,
      );
      if (exists) {
        throw new Error(`The Daily Register for ${operatingDate} has already been closed.`);
      }
      draft.auditLogs.push({
        id: `daily-close-${operatingDate}`,
        clinicId: clinic.id,
        staffUids: clinic.staffUids,
        actorUid: user.uid,
        actorRole: 'RECEPTIONIST',
        action: 'DAILY_REGISTER_CLOSED',
        targetId: operatingDate,
        details,
        createdAtMillis: Date.now(),
      });
    });
    return;
  }

  if (user.mode === 'cloudflare') {
    const res = await cloudflareApi.closeDailyRegister(clinic.id, operatingDate);
    if (res.alreadyClosed) {
      throw new Error(`The Daily Register for ${operatingDate} has already been closed.`);
    }
    triggerCloudflareRefresh();
    return;
  }

  if (!firestoreDb) return;
  const closureRef = doc(firestoreDb, 'clinics', clinic.id, 'auditLogs', `daily-close-${operatingDate}`);
  const snap = await getDoc(closureRef);
  if (snap.exists()) {
    throw new Error(`The Daily Register for ${operatingDate} has already been closed.`);
  }
  await setDoc(closureRef, {
    clinicId: clinic.id,
    staffUids: clinic.staffUids,
    actorUid: user.uid,
    actorRole: 'RECEPTIONIST',
    action: 'DAILY_REGISTER_CLOSED',
    targetId: operatingDate,
    details: details.slice(0, 300),
    createdAt: serverTimestamp(),
  });
}

export async function startConsultationForPatient(
  user: AuthUserSession,
  clinic: Clinic,
  appointment: Appointment,
  previousInChamber: Appointment | null,
  doctor: DoctorProfile | null,
): Promise<void> {
  if (user.mode === 'local') {
    localStore.mutate((draft) => {
      if (previousInChamber && previousInChamber.id !== appointment.id) {
        const prev = draft.appointments.find((a) => a.id === previousInChamber.id);
        if (prev) prev.queueStatus = QueueStatus.COMPLETED;
      }
      const cur = draft.appointments.find((a) => a.id === appointment.id);
      if (cur) {
        cur.queueStatus = QueueStatus.IN_CONSULTATION;
        cur.arrived = true;
      }
      if (doctor) {
        const d = draft.doctors.find((item) => item.id === doctor.id && item.clinicId === clinic.id);
        if (d) {
          d.consultationStatus = ConsultationStatus.IN_PROGRESS;
          d.activeOperatingDate = appointment.operatingDate;
          d.currentQueueNumber = appointment.queueNumber;
          d.currentAppointmentId = appointment.id;
        }
      }
      const c = draft.clinics.find((item) => item.id === clinic.id);
      if (c && (doctor === null || clinic.doctorUids.length <= 1 || doctor.doctorId === 'DR001')) {
        c.consultationStatus = ConsultationStatus.IN_PROGRESS;
        c.activeOperatingDate = appointment.operatingDate;
        c.currentQueueNumber = appointment.queueNumber;
        c.currentAppointmentId = appointment.id;
      }
      draft.auditLogs.push({
        id: `audit_${Date.now()}`,
        clinicId: clinic.id,
        staffUids: clinic.staffUids,
        actorUid: user.uid,
        actorRole: 'DOCTOR',
        action: 'CONSULTATION_STARTED',
        targetId: appointment.id,
        details: `Started ${appointment.queueLabel} for ${doctor?.name || appointment.doctorName || 'Doctor'} (${appointment.operatingDate})`,
        createdAtMillis: Date.now(),
      });
    });
    return;
  }

  if (user.mode === 'cloudflare') {
    await cloudflareApi.startConsultation({
      clinicId: clinic.id,
      appointmentId: appointment.id,
      previousAppointmentId: previousInChamber?.id || '',
      doctorId: doctor?.doctorId || doctor?.id || appointment.doctorId || '',
    });
    triggerCloudflareRefresh();
    return;
  }

  if (!firestoreDb) return;
  const clinicRef = doc(firestoreDb, 'clinics', clinic.id);
  const batch = writeBatch(firestoreDb);
  if (previousInChamber && previousInChamber.id !== appointment.id) {
    batch.update(doc(clinicRef, 'appointments', previousInChamber.id), {
      queueStatus: QueueStatus.COMPLETED,
      completedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  }
  batch.update(doc(clinicRef, 'appointments', appointment.id), {
    queueStatus: QueueStatus.IN_CONSULTATION,
    arrived: true,
    calledAt: serverTimestamp(),
    startedAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  if (doctor && doctor.id && doctor.id !== 'legacy-primary') {
    batch.update(doc(clinicRef, 'doctors', doctor.id), {
      consultationStatus: ConsultationStatus.IN_PROGRESS,
      activeOperatingDate: appointment.operatingDate,
      currentQueueNumber: appointment.queueNumber,
      currentAppointmentId: appointment.id,
      updatedAt: serverTimestamp(),
    });
  }
  if (clinicHasDoctorAccess(clinic, user.uid) && (!doctor || clinic.doctorUids.length <= 1)) {
    batch.update(clinicRef, {
      consultationStatus: ConsultationStatus.IN_PROGRESS,
      activeOperatingDate: appointment.operatingDate,
      currentQueueNumber: appointment.queueNumber,
      currentAppointmentId: appointment.id,
      updatedAt: serverTimestamp(),
    });
  }
  batch.set(doc(collection(clinicRef, 'auditLogs')), {
    clinicId: clinic.id,
    staffUids: clinic.staffUids,
    actorUid: user.uid,
    actorRole: 'DOCTOR',
    action: 'CONSULTATION_STARTED',
    targetId: appointment.id,
    details: `Started ${appointment.queueLabel} for ${doctor?.name || appointment.doctorName || 'Doctor'}`,
    createdAt: serverTimestamp(),
  });
  await batch.commit();
}

export async function completeCurrentConsultation(
  user: AuthUserSession,
  clinic: Clinic,
  appointment: Appointment,
  doctor: DoctorProfile | null,
): Promise<void> {
  if (user.mode === 'local') {
    localStore.mutate((draft) => {
      const cur = draft.appointments.find((a) => a.id === appointment.id);
      if (cur) cur.queueStatus = QueueStatus.COMPLETED;
      if (doctor) {
        const d = draft.doctors.find((item) => item.id === doctor.id && item.clinicId === clinic.id);
        if (d && d.currentAppointmentId === appointment.id) {
          d.currentQueueNumber = 0;
          d.currentAppointmentId = '';
        }
      }
      const c = draft.clinics.find((item) => item.id === clinic.id);
      if (c && c.currentAppointmentId === appointment.id) {
        c.currentQueueNumber = 0;
        c.currentAppointmentId = '';
      }
      draft.auditLogs.push({
        id: `audit_${Date.now()}`,
        clinicId: clinic.id,
        staffUids: clinic.staffUids,
        actorUid: user.uid,
        actorRole: 'DOCTOR',
        action: 'CONSULTATION_COMPLETED',
        targetId: appointment.id,
        details: `Completed consultation for ${appointment.queueLabel}`,
        createdAtMillis: Date.now(),
      });
    });
    return;
  }

  if (user.mode === 'cloudflare') {
    await cloudflareApi.completeConsultation({
      clinicId: clinic.id,
      appointmentId: appointment.id,
      doctorId: doctor?.doctorId || doctor?.id || appointment.doctorId || '',
    });
    triggerCloudflareRefresh();
    return;
  }

  if (!firestoreDb) return;
  const clinicRef = doc(firestoreDb, 'clinics', clinic.id);
  const batch = writeBatch(firestoreDb);
  batch.update(doc(clinicRef, 'appointments', appointment.id), {
    queueStatus: QueueStatus.COMPLETED,
    completedAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  if (doctor && doctor.currentAppointmentId === appointment.id) {
    batch.update(doc(clinicRef, 'doctors', doctor.id), {
      currentQueueNumber: 0,
      currentAppointmentId: '',
      updatedAt: serverTimestamp(),
    });
  }
  if (clinic.currentAppointmentId === appointment.id) {
    batch.update(clinicRef, {
      currentQueueNumber: 0,
      currentAppointmentId: '',
      updatedAt: serverTimestamp(),
    });
  }
  batch.set(doc(collection(clinicRef, 'auditLogs')), {
    clinicId: clinic.id,
    staffUids: clinic.staffUids,
    actorUid: user.uid,
    actorRole: 'DOCTOR',
    action: 'CONSULTATION_COMPLETED',
    targetId: appointment.id,
    details: `Completed consultation for ${appointment.queueLabel}`,
    createdAt: serverTimestamp(),
  });
  await batch.commit();
}

export async function updateConsultationSessionState(
  user: AuthUserSession,
  clinic: Clinic,
  newStatus: ConsultationStatus,
  operatingDate: string,
  extendedNote: string | null,
  doctor: DoctorProfile | null,
): Promise<void> {
  if (user.mode === 'local') {
    localStore.mutate((draft) => {
      const apply = (target: {
        consultationStatus: string;
        activeOperatingDate: string;
        currentQueueNumber: number;
        currentAppointmentId: string;
        extendedHoursNote: string;
      }) => {
        target.consultationStatus = newStatus;
        target.activeOperatingDate = operatingDate;
        if (newStatus === ConsultationStatus.FINISHED || newStatus === ConsultationStatus.NOT_STARTED) {
          target.currentQueueNumber = 0;
          target.currentAppointmentId = '';
        }
        if (extendedNote !== null) {
          target.extendedHoursNote = extendedNote.trim().slice(0, 120);
        }
      };
      if (doctor) {
        const d = draft.doctors.find((item) => item.id === doctor.id && item.clinicId === clinic.id);
        if (d) apply(d);
      }
      const c = draft.clinics.find((item) => item.id === clinic.id);
      if (c && (!doctor || clinic.doctorUids.length <= 1 || doctor.doctorId === 'DR001')) {
        apply(c);
      }
      draft.auditLogs.push({
        id: `audit_${Date.now()}`,
        clinicId: clinic.id,
        staffUids: clinic.staffUids,
        actorUid: user.uid,
        actorRole: 'DOCTOR',
        action: `CONSULTATION_${newStatus}`,
        targetId: doctor?.id || operatingDate,
        details: `${doctor?.name || 'Session'} -> ${newStatus}${extendedNote ? ` (${extendedNote})` : ''}`,
        createdAtMillis: Date.now(),
      });
    });
    return;
  }

  if (user.mode === 'cloudflare') {
    await cloudflareApi.updateSessionState({
      clinicId: clinic.id,
      doctorId: doctor?.doctorId || doctor?.id || '',
      consultationStatus: newStatus,
      operatingDate,
      extendedHoursNote: extendedNote,
    });
    triggerCloudflareRefresh();
    return;
  }

  if (!firestoreDb) return;
  const clinicRef = doc(firestoreDb, 'clinics', clinic.id);
  const batch = writeBatch(firestoreDb);
  const updates: Record<string, unknown> = {
    consultationStatus: newStatus,
    activeOperatingDate: operatingDate,
    updatedAt: serverTimestamp(),
  };
  if (newStatus === ConsultationStatus.FINISHED || newStatus === ConsultationStatus.NOT_STARTED) {
    updates.currentQueueNumber = 0;
    updates.currentAppointmentId = '';
  }
  if (extendedNote !== null) {
    updates.extendedHoursNote = extendedNote.trim().slice(0, 120);
  }
  if (doctor && doctor.id) {
    batch.update(doc(clinicRef, 'doctors', doctor.id), updates);
  }
  if (clinicHasDoctorAccess(clinic, user.uid) && (!doctor || clinic.doctorUids.length <= 1)) {
    batch.update(clinicRef, updates);
  }
  await batch.commit();
}

export async function markPatientAbsent(
  user: AuthUserSession,
  clinic: Clinic,
  appointment: Appointment,
  actorRole: string,
  doctor: DoctorProfile | null,
): Promise<void> {
  if (user.mode === 'local') {
    localStore.mutate((draft) => {
      const a = draft.appointments.find((item) => item.id === appointment.id);
      if (a) a.queueStatus = QueueStatus.ABSENT;
      if (doctor) {
        const d = draft.doctors.find((item) => item.id === doctor.id);
        if (d && d.currentAppointmentId === appointment.id) {
          d.currentQueueNumber = 0;
          d.currentAppointmentId = '';
        }
      }
      draft.auditLogs.push({
        id: `audit_${Date.now()}`,
        clinicId: clinic.id,
        staffUids: clinic.staffUids,
        actorUid: user.uid,
        actorRole,
        action: 'ABSENT_MARKED',
        targetId: appointment.id,
        details: `${appointment.queueLabel} marked absent`,
        createdAtMillis: Date.now(),
      });
    });
    return;
  }

  if (user.mode === 'cloudflare') {
    await cloudflareApi.markAbsent({
      clinicId: clinic.id,
      appointmentId: appointment.id,
      doctorId: doctor?.doctorId || doctor?.id || appointment.doctorId || '',
    });
    triggerCloudflareRefresh();
    return;
  }

  if (!firestoreDb) return;
  const clinicRef = doc(firestoreDb, 'clinics', clinic.id);
  const batch = writeBatch(firestoreDb);
  batch.update(doc(clinicRef, 'appointments', appointment.id), {
    queueStatus: QueueStatus.ABSENT,
    updatedAt: serverTimestamp(),
  });
  if (doctor && doctor.currentAppointmentId === appointment.id) {
    batch.update(doc(clinicRef, 'doctors', doctor.id), {
      currentQueueNumber: 0,
      currentAppointmentId: '',
      updatedAt: serverTimestamp(),
    });
  }
  batch.set(doc(collection(clinicRef, 'auditLogs')), {
    clinicId: clinic.id,
    staffUids: clinic.staffUids,
    actorUid: user.uid,
    actorRole,
    action: 'ABSENT_MARKED',
    targetId: appointment.id,
    details: `${appointment.queueLabel} marked absent / missed turn`,
    createdAt: serverTimestamp(),
  });
  await batch.commit();
}

export async function markAbsentPatientReturned(
  user: AuthUserSession,
  clinic: Clinic,
  appointment: Appointment,
  actorRole: string,
): Promise<void> {
  if (user.mode === 'local') {
    localStore.mutate((draft) => {
      const a = draft.appointments.find((item) => item.id === appointment.id);
      if (a) {
        a.queueStatus = QueueStatus.WAITING;
        a.arrived = true;
        a.absentReturnPriority = true;
      }
      draft.auditLogs.push({
        id: `audit_${Date.now()}`,
        clinicId: clinic.id,
        staffUids: clinic.staffUids,
        actorUid: user.uid,
        actorRole,
        action: 'ABSENT_RETURNED',
        targetId: appointment.id,
        details: `${appointment.queueLabel} returned with priority`,
        createdAtMillis: Date.now(),
      });
    });
    return;
  }

  if (user.mode === 'cloudflare') {
    await cloudflareApi.markAbsentReturned({
      clinicId: clinic.id,
      appointmentId: appointment.id,
    });
    triggerCloudflareRefresh();
    return;
  }

  if (!firestoreDb) return;
  const clinicRef = doc(firestoreDb, 'clinics', clinic.id);
  const batch = writeBatch(firestoreDb);
  batch.update(doc(clinicRef, 'appointments', appointment.id), {
    queueStatus: QueueStatus.WAITING,
    arrived: true,
    absentReturnPriority: true,
    updatedAt: serverTimestamp(),
  });
  batch.set(doc(collection(clinicRef, 'auditLogs')), {
    clinicId: clinic.id,
    staffUids: clinic.staffUids,
    actorUid: user.uid,
    actorRole,
    action: 'ABSENT_RETURNED',
    targetId: appointment.id,
    details: `${appointment.queueLabel} returned and re-queued with return priority`,
    createdAt: serverTimestamp(),
  });
  await batch.commit();
}

export async function toggleEmergencyPriority(
  user: AuthUserSession,
  clinic: Clinic,
  appointment: Appointment,
): Promise<void> {
  const nextFlag = !appointment.emergencyPriority;
  if (user.mode === 'local') {
    localStore.mutate((draft) => {
      const a = draft.appointments.find((item) => item.id === appointment.id);
      if (a) a.emergencyPriority = nextFlag;
      draft.auditLogs.push({
        id: `audit_${Date.now()}`,
        clinicId: clinic.id,
        staffUids: clinic.staffUids,
        actorUid: user.uid,
        actorRole: 'DOCTOR',
        action: 'EMERGENCY_TOGGLED',
        targetId: appointment.id,
        details: `${appointment.queueLabel} emergencyPriority=${nextFlag}`,
        createdAtMillis: Date.now(),
      });
    });
    return;
  }

  if (user.mode === 'cloudflare') {
    await cloudflareApi.toggleEmergency({
      clinicId: clinic.id,
      appointmentId: appointment.id,
      emergencyPriority: nextFlag,
    });
    triggerCloudflareRefresh();
    return;
  }

  if (!firestoreDb) return;
  const clinicRef = doc(firestoreDb, 'clinics', clinic.id);
  const batch = writeBatch(firestoreDb);
  batch.update(doc(clinicRef, 'appointments', appointment.id), {
    emergencyPriority: nextFlag,
    updatedAt: serverTimestamp(),
  });
  batch.set(doc(collection(clinicRef, 'auditLogs')), {
    clinicId: clinic.id,
    staffUids: clinic.staffUids,
    actorUid: user.uid,
    actorRole: 'DOCTOR',
    action: 'EMERGENCY_TOGGLED',
    targetId: appointment.id,
    details: `${appointment.queueLabel} emergencyPriority=${nextFlag}`,
    createdAt: serverTimestamp(),
  });
  await batch.commit();
}

export async function updateDoctorCurrentLocation(
  user: AuthUserSession,
  clinic: Clinic,
  locationStatus: DoctorLocationStatus,
  doctor: DoctorProfile | null,
): Promise<void> {
  if (user.mode === 'local') {
    localStore.mutate((draft) => {
      if (doctor) {
        const d = draft.doctors.find((item) => item.id === doctor.id && item.clinicId === clinic.id);
        if (d) d.currentLocationStatus = locationStatus;
      }
      const c = draft.clinics.find((item) => item.id === clinic.id);
      if (c && (!doctor || clinic.doctorUids.length <= 1 || doctor.doctorId === 'DR001')) {
        c.doctorLocationStatus = locationStatus;
      }
      draft.auditLogs.push({
        id: `audit_${Date.now()}`,
        clinicId: clinic.id,
        staffUids: clinic.staffUids,
        actorUid: user.uid,
        actorRole: 'DOCTOR',
        action: 'DOCTOR_LOCATION_UPDATED',
        targetId: doctor?.id || clinic.id,
        details: `${doctor?.name || 'Doctor'} today status -> ${locationStatus}`,
        createdAtMillis: Date.now(),
      });
    });
    return;
  }

  if (user.mode === 'cloudflare') {
    const docId = doctor?.doctorId || doctor?.id || 'DR001';
    await cloudflareApi.updateDoctorLocation(clinic.id, docId, locationStatus);
    triggerCloudflareRefresh();
    return;
  }

  if (!firestoreDb) return;
  const clinicRef = doc(firestoreDb, 'clinics', clinic.id);
  const batch = writeBatch(firestoreDb);
  if (doctor && doctor.id) {
    batch.update(doc(clinicRef, 'doctors', doctor.id), {
      currentLocationStatus: locationStatus,
      updatedAt: serverTimestamp(),
    });
  }
  if (clinicHasDoctorAccess(clinic, user.uid) && (!doctor || clinic.doctorUids.length <= 1)) {
    batch.update(clinicRef, {
      doctorLocationStatus: locationStatus,
      updatedAt: serverTimestamp(),
    });
  }
  batch.set(doc(collection(clinicRef, 'auditLogs')), {
    clinicId: clinic.id,
    staffUids: clinic.staffUids,
    actorUid: user.uid,
    actorRole: 'DOCTOR',
    action: 'DOCTOR_LOCATION_UPDATED',
    targetId: doctor?.id || clinic.id,
    details: `${doctor?.name || 'Doctor'} today status -> ${locationStatus}`,
    createdAt: serverTimestamp(),
  });
  await batch.commit();
}

export async function saveDoctorAvailabilityPlanRange(
  user: AuthUserSession,
  clinic: Clinic,
  doctor: DoctorProfile,
  startDateKey: string,
  endDateKey: string,
  status: AvailabilityStatus,
  returnDateKey: string,
  note: string,
): Promise<number> {
  const dates = expandDateRange(startDateKey, endDateKey);
  if (dates.length === 0) throw new Error('Choose valid start and end dates (YYYY-MM-DD, end >= start).');
  const cleanReturn = returnDateKey.trim();
  if (cleanReturn && !isValidDateKey(cleanReturn)) {
    throw new Error('Return date must be YYYY-MM-DD or left blank.');
  }
  const cleanNote = note.trim().slice(0, 200);
  const groupId = `plan_${Date.now()}`;

  if (user.mode === 'local') {
    localStore.mutate((draft) => {
      for (const dateKey of dates) {
        const id = `${doctor.id}__${dateKey}`;
        const idx = draft.doctorAvailabilityPlans.findIndex(
          (p) => p.clinicId === clinic.id && p.id === id,
        );
        const plan: DoctorAvailabilityPlan = {
          id,
          clinicId: clinic.id,
          doctorId: doctor.id,
          dateKey,
          status,
          returnDate: cleanReturn,
          planGroupId: groupId,
          note: cleanNote,
          updatedByUid: user.uid,
        };
        if (idx >= 0) draft.doctorAvailabilityPlans[idx] = plan;
        else draft.doctorAvailabilityPlans.push(plan);
      }
    });
    return dates.length;
  }

  if (user.mode === 'cloudflare') {
    await cloudflareApi.saveDoctorAvailability(clinic.id, doctor.doctorId || doctor.id, {
      dates,
      status,
      returnDate: cleanReturn,
      note: cleanNote,
      planGroupId: groupId,
    });
    triggerCloudflareRefresh();
    return dates.length;
  }

  if (!firestoreDb) return 0;
  const clinicRef = doc(firestoreDb, 'clinics', clinic.id);
  const batch = writeBatch(firestoreDb);
  for (const dateKey of dates) {
    const id = `${doctor.id}__${dateKey}`;
    batch.set(
      doc(clinicRef, 'doctorAvailability', id),
      {
        clinicId: clinic.id,
        doctorId: doctor.id,
        dateKey,
        status,
        returnDate: cleanReturn,
        planGroupId: groupId,
        note: cleanNote,
        updatedByUid: user.uid,
        updatedAt: serverTimestamp(),
      },
      { merge: true },
    );
  }
  await batch.commit();
  return dates.length;
}

export async function resetDoctorAvailabilityPlan(
  user: AuthUserSession,
  clinic: Clinic,
  doctor: DoctorProfile,
  dateKeys: string[],
): Promise<number> {
  const validKeys = Array.from(new Set(dateKeys.filter(isValidDateKey)));
  if (validKeys.length === 0) throw new Error('No saved availability dates selected to reset.');

  if (user.mode === 'local') {
    localStore.mutate((draft) => {
      const removeIds = new Set(validKeys.map((d) => `${doctor.id}__${d}`));
      draft.doctorAvailabilityPlans = draft.doctorAvailabilityPlans.filter(
        (p) => !(p.clinicId === clinic.id && removeIds.has(p.id)),
      );
    });
    return validKeys.length;
  }

  if (user.mode === 'cloudflare') {
    await cloudflareApi.resetDoctorAvailability(clinic.id, doctor.doctorId || doctor.id, validKeys);
    triggerCloudflareRefresh();
    return validKeys.length;
  }

  if (!firestoreDb) return 0;
  const clinicRef = doc(firestoreDb, 'clinics', clinic.id);
  for (const dateKey of validKeys) {
    await deleteDoc(doc(clinicRef, 'doctorAvailability', `${doctor.id}__${dateKey}`));
  }
  return validKeys.length;
}

export async function sendNextQueueVoiceAlerts(
  user: AuthUserSession,
  clinic: Clinic,
  doctor: DoctorProfile | null,
  currentApptId: string,
  appointments: Appointment[],
): Promise<VoiceAlertLogRecord[]> {
  if (!clinic.voiceAlertsEnabled) return [];
  const queueEventId = `turn_${doctor?.id || 'clinic'}_${currentApptId || 'next'}`;
  const waiting = appointments.filter(
    (a) =>
      a.id !== currentApptId &&
      safeQueueStatus(a.queueStatus) === QueueStatus.WAITING &&
      (!doctor || !a.doctorId || a.doctorId === doctor.id),
  );
  const nextTwo = findNextTwoEligiblePatients(waiting).filter((a) => a.voiceAlertEventId !== queueEventId);
  if (nextTwo.length === 0) return [];

  playKannadaReadinessAlert(DEFAULT_KANNADA_ANNOUNCEMENT);

  if (user.mode === 'local') {
    const records: VoiceAlertLogRecord[] = nextTwo.map((appt, idx) => ({
      id: `val_${Date.now()}_${idx}`,
      clinicId: clinic.id,
      appointmentId: appt.id,
      doctorId: doctor?.id || appt.doctorId,
      patientName: appt.patientName,
      mobileNumber: appt.mobileNumber,
      queueNumber: appt.queueNumber,
      queueLabel: appt.queueLabel,
      queuePosition: idx + 1,
      announcementText: DEFAULT_KANNADA_ANNOUNCEMENT,
      deliveryStatus: 'SENT',
      audioPlayedLocally: true,
      fcmDispatched: true,
      timestamp: `${todayIstDateKey()} IST`,
    }));
    localStore.mutate((draft) => {
      for (const r of records) {
        draft.voiceAlertLogs.unshift(r);
        const a = draft.appointments.find((x) => x.id === r.appointmentId);
        if (a) {
          a.voiceAlertEventId = queueEventId;
          a.voiceAlertPosition = r.queuePosition;
          a.lastVoiceAlertAtMillis = Date.now();
        }
      }
    });
    return records;
  }

  if (user.mode === 'cloudflare') {
    const records: VoiceAlertLogRecord[] = nextTwo.map((appt, idx) => ({
      id: `val_${Date.now()}_${idx}`,
      clinicId: clinic.id,
      appointmentId: appt.id,
      doctorId: doctor?.doctorId || doctor?.id || appt.doctorId,
      patientName: appt.patientName,
      mobileNumber: appt.mobileNumber,
      queueNumber: appt.queueNumber,
      queueLabel: appt.queueLabel,
      queuePosition: idx + 1,
      announcementText: DEFAULT_KANNADA_ANNOUNCEMENT,
      deliveryStatus: 'DISPATCHED',
      audioPlayedLocally: true,
      fcmDispatched: false,
      timestamp: `${todayIstDateKey()} IST`,
    }));
    await cloudflareApi.dispatchVoiceAlerts(clinic.id, records);
    triggerCloudflareRefresh();
    return records;
  }

  return [];
}

export async function sendManualPatientVoiceAlert(
  user: AuthUserSession,
  clinic: Clinic,
  appointment: Appointment,
  doctor: DoctorProfile | null,
): Promise<VoiceAlertLogRecord> {
  playKannadaReadinessAlert(DEFAULT_KANNADA_ANNOUNCEMENT);
  const record: VoiceAlertLogRecord = {
    id: `val_${Date.now()}`,
    clinicId: clinic.id,
    appointmentId: appointment.id,
    doctorId: doctor?.id || appointment.doctorId,
    patientName: appointment.patientName,
    mobileNumber: appointment.mobileNumber,
    queueNumber: appointment.queueNumber,
    queueLabel: appointment.queueLabel || `Q-${appointment.queueNumber}`,
    queuePosition: 1,
    announcementText: DEFAULT_KANNADA_ANNOUNCEMENT,
    deliveryStatus: 'SENT',
    audioPlayedLocally: true,
    fcmDispatched: true,
    timestamp: `${todayIstDateKey()} IST`,
  };
  if (user.mode === 'local') {
    localStore.mutate((draft) => {
      draft.voiceAlertLogs.unshift(record);
      const a = draft.appointments.find((x) => x.id === appointment.id);
      if (a) {
        a.voiceAlertEventId = `manual_${appointment.id}_${Date.now()}`;
        a.voiceAlertPosition = 1;
        a.lastVoiceAlertAtMillis = Date.now();
      }
    });
  } else if (user.mode === 'cloudflare') {
    await cloudflareApi.dispatchVoiceAlerts(clinic.id, [record]);
    triggerCloudflareRefresh();
  } else if (firestoreDb) {
    await setDoc(doc(collection(firestoreDb, 'clinics', clinic.id, 'voiceAlertLogs')), {
      ...record,
      createdAt: serverTimestamp(),
    });
  }
  return record;
}

export async function updateClinicOutreachSettings(
  user: AuthUserSession,
  clinicId: string,
  patch: Partial<
    Pick<
      Clinic,
      | 'driveConnected'
      | 'driveAccountEmail'
      | 'driveFolderName'
      | 'driveLastBackupAt'
      | 'autoBackupEnabled'
      | 'whatsappEnabled'
      | 'whatsappApiKey'
      | 'voiceAlertsEnabled'
    >
  >,
): Promise<void> {
  if (user.mode === 'local') {
    localStore.mutate((draft) => {
      const c = draft.clinics.find((item) => item.id === clinicId);
      if (c) Object.assign(c, patch);
    });
    return;
  }
  if (user.mode === 'cloudflare') {
    await cloudflareApi.updateClinic(clinicId, { ...patch, outreachOnly: true });
    triggerCloudflareRefresh();
    return;
  }
  if (!firestoreDb) return;
  await updateDoc(doc(firestoreDb, 'clinics', clinicId), {
    ...patch,
    updatedAt: serverTimestamp(),
  });
}

export async function sendCampaign(
  user: AuthUserSession,
  clinicId: string,
  type: string,
  title: string,
  message: string,
  targetVillage: string,
  recipientCount: number,
): Promise<void> {
  if (user.mode === 'local') {
    localStore.mutate((draft) => {
      draft.auditLogs.push({
        id: `audit_${Date.now()}`,
        clinicId,
        staffUids: [],
        actorUid: user.uid,
        actorRole: 'ADMIN',
        action: 'CAMPAIGN_SENT',
        targetId: type,
        details: `[${type}] ${title} -> ${recipientCount} patient(s) in ${targetVillage}: ${message.slice(0, 120)}`,
        createdAtMillis: Date.now(),
      });
    });
    return;
  }
  if (user.mode === 'cloudflare') {
    await cloudflareApi.sendCampaign(clinicId, {
      campaignType: type,
      title,
      messageText: message,
      targetVillage,
      recipientCount,
    });
    triggerCloudflareRefresh();
    return;
  }
  if (!firestoreDb) return;
  await setDoc(doc(collection(firestoreDb, 'clinics', clinicId, 'campaigns')), {
    clinicId,
    campaignType: type,
    title,
    messageText: message,
    targetVillage,
    recipientCount,
    status: 'SENT',
    sentAt: todayIstDateKey(),
    createdAt: serverTimestamp(),
  });
}

export async function restoreClinicDirectoryFromJson(
  user: AuthUserSession,
  clinic: Clinic,
  rawJson: string,
): Promise<number> {
  const validation = validateClinicBackupJson(rawJson, clinic.id);
  if (!validation.isValid) {
    throw new Error(validation.errorMessage || 'Invalid backup file.');
  }
  const parsed = JSON.parse(rawJson) as { patients?: Partial<PatientProfileRecord>[] };
  const list = parsed.patients ?? [];
  let restored = 0;

  if (user.mode === 'local') {
    localStore.mutate((draft) => {
      for (const item of list.slice(0, 400)) {
        const mobile = normalizeMobile(item.mobileNumber ?? '');
        const name = (item.name ?? '').trim();
        if (!mobile || !name) continue;
        const id = `pat_${mobile}`;
        const rec: PatientProfileRecord = {
          id,
          clinicId: clinic.id,
          patientId: item.patientId || `PAT-${mobile.slice(-4)}`,
          name: name.slice(0, 80),
          mobileNumber: mobile,
          village: (item.village || 'General').slice(0, 80),
          registrationDate: item.registrationDate || todayIstDateKey(),
          lastVisitDate: item.lastVisitDate || todayIstDateKey(),
          whatsappConsent: item.whatsappConsent !== false,
          whatsappConsentDate: item.whatsappConsentDate || todayIstDateKey(),
          recordStatus: 'ACTIVE',
        };
        const idx = draft.patientDirectory.findIndex((p) => p.clinicId === clinic.id && p.id === id);
        if (idx >= 0) draft.patientDirectory[idx] = rec;
        else draft.patientDirectory.push(rec);
        restored++;
      }
      draft.auditLogs.push({
        id: `audit_${Date.now()}`,
        clinicId: clinic.id,
        staffUids: clinic.staffUids,
        actorUid: user.uid,
        actorRole: 'ADMIN',
        action: 'BACKUP_RESTORED',
        targetId: clinic.id,
        details: `Restored ${restored} patient directory record(s) from backup (${validation.backupTimestamp})`,
        createdAtMillis: Date.now(),
      });
    });
    return restored;
  }

  if (user.mode === 'cloudflare') {
    const cleaned = list
      .slice(0, 400)
      .map((item) => {
        const mobile = normalizeMobile(item.mobileNumber ?? '');
        const name = (item.name ?? '').trim();
        if (!mobile || !name) return null;
        return {
          id: `pat_${mobile}`,
          patientId: item.patientId || `PAT-${mobile.slice(-4)}`,
          name: name.slice(0, 80),
          mobileNumber: mobile,
          village: (item.village || 'General').slice(0, 80),
          registrationDate: item.registrationDate || '',
          lastVisitDate: item.lastVisitDate || '',
          whatsappConsent: item.whatsappConsent !== false,
          whatsappConsentDate: item.whatsappConsentDate || '',
          recordStatus: 'ACTIVE',
        };
      })
      .filter(Boolean);
    const res = await cloudflareApi.restorePatients(clinic.id, cleaned);
    triggerCloudflareRefresh();
    return res.restored;
  }

  if (!firestoreDb) return 0;
  const clinicRef = doc(firestoreDb, 'clinics', clinic.id);
  const batch = writeBatch(firestoreDb);
  for (const item of list.slice(0, 400)) {
    const mobile = normalizeMobile(item.mobileNumber ?? '');
    const name = (item.name ?? '').trim();
    if (!mobile || !name) continue;
    const id = `pat_${mobile}`;
    batch.set(
      doc(clinicRef, 'patientDirectory', id),
      {
        clinicId: clinic.id,
        patientId: item.patientId || `PAT-${mobile.slice(-4)}`,
        name: name.slice(0, 80),
        mobileNumber: mobile,
        village: (item.village || 'General').slice(0, 80),
        registrationDate: item.registrationDate || '',
        lastVisitDate: item.lastVisitDate || '',
        whatsappConsent: item.whatsappConsent !== false,
        whatsappConsentDate: item.whatsappConsentDate || '',
        recordStatus: 'ACTIVE',
        updatedAt: serverTimestamp(),
      },
      { merge: true },
    );
    restored++;
  }
  batch.set(doc(collection(clinicRef, 'auditLogs')), {
    clinicId: clinic.id,
    staffUids: clinic.staffUids,
    actorUid: user.uid,
    actorRole: 'ADMIN',
    action: 'DRIVE_BACKUP_RESTORED',
    targetId: clinic.id,
    details: `Restored ${restored} patient directory record(s) from backup`,
    createdAt: serverTimestamp(),
  });
  await batch.commit();
  return restored;
}

export function isClinicPlanBookable(plan?: AvailabilityPlan): boolean {
  return plan ? isAvailabilityBookable(safeAvailabilityStatus(plan.status)) : true;
}
