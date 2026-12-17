export enum AppRole {
  PATIENT = 'PATIENT',
  DOCTOR = 'DOCTOR',
  RECEPTIONIST = 'RECEPTIONIST',
  ADMIN = 'ADMIN',
}

export enum AppLanguage {
  ENGLISH = 'ENGLISH',
  KANNADA = 'KANNADA',
  HINDI = 'HINDI',
  MARATHI = 'MARATHI',
}

export const APP_LANGUAGE_LABELS: Record<AppLanguage, string> = {
  [AppLanguage.ENGLISH]: 'EN',
  [AppLanguage.KANNADA]: 'ಕನ್ನಡ',
  [AppLanguage.HINDI]: 'हिन्दी',
  [AppLanguage.MARATHI]: 'मराठी',
};

export enum DoctorLocationStatus {
  IN_CLINIC = 'IN_CLINIC',
  IN_TOWN = 'IN_TOWN',
  AVAILABLE_FOR_BOOKINGS = 'AVAILABLE_FOR_BOOKINGS',
  OUT_OF_TOWN = 'OUT_OF_TOWN',
  UNAVAILABLE = 'UNAVAILABLE',
  ON_LEAVE = 'ON_LEAVE',
  TEMPORARILY_UNAVAILABLE = 'TEMPORARILY_UNAVAILABLE',
  NOT_UPDATED = 'NOT_UPDATED',
}

export enum ConsultationStatus {
  NOT_STARTED = 'NOT_STARTED',
  IN_PROGRESS = 'IN_PROGRESS',
  PAUSED = 'PAUSED',
  FINISHED = 'FINISHED',
}

export enum AvailabilityStatus {
  IN_CLINIC = 'IN_CLINIC',
  IN_TOWN = 'IN_TOWN',
  AVAILABLE_FOR_BOOKINGS = 'AVAILABLE_FOR_BOOKINGS',
  OUT_OF_TOWN = 'OUT_OF_TOWN',
  UNAVAILABLE = 'UNAVAILABLE',
  ON_LEAVE = 'ON_LEAVE',
  TEMPORARILY_UNAVAILABLE = 'TEMPORARILY_UNAVAILABLE',
  HOSPITAL_CLOSED = 'HOSPITAL_CLOSED',
}

export enum BookingSource {
  ONLINE = 'ONLINE',
  WALK_IN = 'WALK_IN',
}

export enum MobileOwnership {
  PATIENT_OWN = 'PATIENT_OWN',
  FAMILY_MEMBER = 'FAMILY_MEMBER',
}

export enum QueueStatus {
  WAITING = 'WAITING',
  IN_CONSULTATION = 'IN_CONSULTATION',
  COMPLETED = 'COMPLETED',
  ABSENT = 'ABSENT',
  CANCELLED = 'CANCELLED',
}

export enum PaymentStatus {
  PENDING = 'PENDING',
  INITIATED = 'INITIATED',
  VERIFIED = 'VERIFIED',
  NOT_RECEIVED = 'NOT_RECEIVED',
  REFUNDED = 'REFUNDED',
  REVERSED = 'REVERSED',
}

export enum PaymentMethod {
  NONE = 'NONE',
  UPI = 'UPI',
  CASH = 'CASH',
}

export enum OverrideType {
  NONE = 'NONE',
  WEEKDAY_CAPACITY = 'WEEKDAY_CAPACITY',
  SUNDAY_HOLIDAY = 'SUNDAY_HOLIDAY',
  OUT_OF_TOWN_EXCEPTION = 'OUT_OF_TOWN_EXCEPTION',
}

export enum SyncState {
  LIVE_SYNCED = 'LIVE_SYNCED',
  SYNCING = 'SYNCING',
  OFFLINE_CACHE = 'OFFLINE_CACHE',
}

export function safeDoctorLocation(raw?: string | null): DoctorLocationStatus {
  return (Object.values(DoctorLocationStatus) as string[]).includes(raw ?? '')
    ? (raw as DoctorLocationStatus)
    : DoctorLocationStatus.NOT_UPDATED;
}

export function isDoctorLocationBookable(status: DoctorLocationStatus): boolean {
  return (
    status === DoctorLocationStatus.IN_CLINIC ||
    status === DoctorLocationStatus.IN_TOWN ||
    status === DoctorLocationStatus.AVAILABLE_FOR_BOOKINGS
  );
}

export function safeConsultationStatus(raw?: string | null): ConsultationStatus {
  return (Object.values(ConsultationStatus) as string[]).includes(raw ?? '')
    ? (raw as ConsultationStatus)
    : ConsultationStatus.NOT_STARTED;
}

export function safeAvailabilityStatus(raw?: string | null): AvailabilityStatus {
  return (Object.values(AvailabilityStatus) as string[]).includes(raw ?? '')
    ? (raw as AvailabilityStatus)
    : AvailabilityStatus.IN_TOWN;
}

export function isAvailabilityBookable(status: AvailabilityStatus): boolean {
  return (
    status === AvailabilityStatus.IN_CLINIC ||
    status === AvailabilityStatus.IN_TOWN ||
    status === AvailabilityStatus.AVAILABLE_FOR_BOOKINGS
  );
}

export function safeBookingSource(raw?: string | null): BookingSource {
  return raw === BookingSource.WALK_IN ? BookingSource.WALK_IN : BookingSource.ONLINE;
}

export function safeMobileOwnership(raw?: string | null): MobileOwnership {
  return raw === MobileOwnership.FAMILY_MEMBER
    ? MobileOwnership.FAMILY_MEMBER
    : MobileOwnership.PATIENT_OWN;
}

export function safeQueueStatus(raw?: string | null): QueueStatus {
  return (Object.values(QueueStatus) as string[]).includes(raw ?? '')
    ? (raw as QueueStatus)
    : QueueStatus.WAITING;
}

export function safePaymentStatus(raw?: string | null): PaymentStatus {
  return (Object.values(PaymentStatus) as string[]).includes(raw ?? '')
    ? (raw as PaymentStatus)
    : PaymentStatus.PENDING;
}

export function isPaymentRefundedOrReversed(status: PaymentStatus): boolean {
  return status === PaymentStatus.REFUNDED || status === PaymentStatus.REVERSED;
}

export function safePaymentMethod(raw?: string | null): PaymentMethod {
  return (Object.values(PaymentMethod) as string[]).includes(raw ?? '')
    ? (raw as PaymentMethod)
    : PaymentMethod.NONE;
}

export function safeOverrideType(raw?: string | null): OverrideType {
  return (Object.values(OverrideType) as string[]).includes(raw ?? '')
    ? (raw as OverrideType)
    : OverrideType.NONE;
}

export interface Clinic {
  id: string;
  ownerUid: string;
  staffUids: string[];
  doctorUids: string[];
  receptionistUids: string[];
  active: boolean;
  clinicName: string;
  townOrCity: string;
  doctorName: string;
  doctorSpecialization: string;
  logoImageData: string;
  address: string;
  contactNumber: string;
  whatsappNumber: string;
  email: string;
  workingDays: number[];
  workingHours: string;
  clinicInfo: string;
  setupCompleted: boolean;
  upiId: string;
  upiPayeeName: string;
  upiQrImageData: string;
  minAdvanceInr: number;
  dailyCapacity: number;
  sundayClosed: boolean;
  doctorLocationStatus: string;
  consultationStatus: string;
  activeOperatingDate: string;
  currentQueueNumber: number;
  currentAppointmentId: string;
  extendedHoursNote: string;
  driveConnected: boolean;
  driveAccountEmail: string;
  driveFolderName: string;
  driveLastBackupAt: string;
  autoBackupEnabled: boolean;
  whatsappEnabled: boolean;
  whatsappApiKey: string;
  voiceAlertsEnabled: boolean;
  createdAtMillis?: number;
  updatedAtMillis?: number;
}

export interface AvailabilityPlan {
  id: string;
  clinicId: string;
  dateKey: string;
  status: string;
  returnDate: string;
  planGroupId: string;
  note: string;
  updatedByUid: string;
}

export interface DoctorAvailabilityPlan {
  id: string;
  clinicId: string;
  doctorId: string;
  dateKey: string;
  status: string;
  returnDate: string;
  planGroupId: string;
  note: string;
  updatedByUid: string;
}

export interface Appointment {
  id: string;
  clinicId: string;
  bookedByUid: string;
  staffUids: string[];
  operatingDate: string;
  queueNumber: number;
  queueLabel: string;
  bookingRef: string;
  doctorId: string;
  doctorUid: string;
  doctorName: string;
  doctorSpecialization: string;
  bookingSource: string;
  patientName: string;
  mobileNumber: string;
  villageOrTown: string;
  mobileOwnership: string;
  queueStatus: string;
  paymentStatus: string;
  paymentMethod: string;
  advanceAmountInr: number;
  paidAmountInr: number;
  refundedAmountInr: number;
  paymentReference: string;
  paymentUpdatedByUid: string;
  arrived: boolean;
  emergencyPriority: boolean;
  absentReturnPriority: boolean;
  overrideUsed: boolean;
  overrideType: string;
  overrideReason: string;
  overrideByUid: string;
  idempotencyKey: string;
  lastVoiceAlertAtMillis?: number | null;
  voiceAlertPosition: number;
  voiceAlertEventId: string;
  createdAtMillis?: number;
}

export interface AuditLog {
  id: string;
  clinicId: string;
  staffUids: string[];
  actorUid: string;
  actorRole: string;
  action: string;
  targetId: string;
  details: string;
  createdAtMillis?: number;
}

export interface BookingOutcome {
  appointment: Appointment;
  reusedExisting: boolean;
}

export interface DoctorProfile {
  id: string;
  clinicId: string;
  doctorId: string;
  uid: string;
  email: string;
  name: string;
  designation: string;
  specialization: string;
  qualification: string;
  contactNumber: string;
  photoImageData: string;
  description: string;
  active: boolean;
  workingDays: number[];
  startTime: string;
  endTime: string;
  currentLocationStatus: string;
  consultationStatus: string;
  activeOperatingDate: string;
  currentQueueNumber: number;
  currentAppointmentId: string;
  extendedHoursNote: string;
  isRemoved: boolean;
  removedAt: string;
}

export interface ReceptionistProfile {
  id: string;
  clinicId: string;
  receptionistId: string;
  uid: string;
  name: string;
  email: string;
  contactNumber: string;
  active: boolean;
}

export interface DoctorCollectionBreakdown {
  doctorId: string;
  doctorName: string;
  totalAppointments: number;
  completedCount: number;
  cancelledCount: number;
  verifiedCashInr: number;
  verifiedUpiInr: number;
  verifiedOtherInr: number;
  refundedInr: number;
  netCollectedInr: number;
}

export interface DailyCollectionSummary {
  totalAppointments: number;
  onlineCount: number;
  walkInCount: number;
  completedCount: number;
  cancelledCount: number;
  verifiedCashCount: number;
  verifiedCashInr: number;
  verifiedUpiCount: number;
  verifiedUpiInr: number;
  verifiedOtherCount: number;
  verifiedOtherInr: number;
  pendingCount: number;
  pendingExpectedInr: number;
  notReceivedCount: number;
  refundedCount: number;
  refundedInr: number;
  netVerifiedInr: number;
  doctorBreakdowns: DoctorCollectionBreakdown[];
  itemizedRecords: Appointment[];
}

export interface PatientProfileRecord {
  id: string;
  clinicId: string;
  patientId: string;
  name: string;
  mobileNumber: string;
  village: string;
  registrationDate: string;
  lastVisitDate: string;
  whatsappConsent: boolean;
  whatsappConsentDate: string;
  recordStatus: string;
}

export interface CampaignRecord {
  id: string;
  clinicId: string;
  campaignType: string;
  title: string;
  messageText: string;
  targetVillage: string;
  recipientCount: number;
  sentAt: string;
  status: string;
}

export interface VoiceAlertLogRecord {
  id: string;
  clinicId: string;
  appointmentId: string;
  doctorId: string;
  patientName: string;
  mobileNumber: string;
  queueNumber: number;
  queueLabel: string;
  queuePosition: number;
  announcementText: string;
  deliveryStatus: string;
  audioPlayedLocally: boolean;
  fcmDispatched: boolean;
  timestamp: string;
}

export interface DateAvailabilityEvaluation {
  dateKey: string;
  isSunday: boolean;
  status: AvailabilityStatus;
  returnDate: string;
  note: string;
  bookableByPatient: boolean;
  requiredWalkInOverride: OverrideType;
}

export interface FeedbackBanner {
  id: number;
  message: string;
  isError: boolean;
}

export interface DriveBackupFileItem {
  id: string;
  name: string;
  createdTime: string;
  sizeBytes?: number;
}

export interface DriveBackupResult {
  fileId: string;
  fileName: string;
  timestamp: string;
  viewLink: string;
  patientCount: number;
  appointmentCount: number;
}

export interface DriveRestoreValidation {
  isValid: boolean;
  clinicId: string;
  backupTimestamp: string;
  patientCount: number;
  appointmentCount: number;
  rawJson: string;
  errorMessage?: string;
}

export function clinicHasStaffAccess(clinic: Clinic, uid: string): boolean {
  return uid === clinic.ownerUid || clinic.staffUids.includes(uid);
}

export function clinicHasDoctorAccess(clinic: Clinic, uid: string): boolean {
  return uid === clinic.ownerUid || clinic.doctorUids.includes(uid);
}

export function clinicHasReceptionAccess(clinic: Clinic, uid: string): boolean {
  return uid === clinic.ownerUid || clinic.receptionistUids.includes(uid);
}

export function getDoctorCode(doc: DoctorProfile): string {
  return (doc.doctorId || doc.id || '').trim();
}

export function getDoctorNumber(doc: DoctorProfile): number | null {
  const raw = getDoctorCode(doc);
  const match = /^DR0*(\d+)$/i.exec(raw);
  return match ? parseInt(match[1], 10) : null;
}

export function isOwnerDoctor(doc: DoctorProfile): boolean {
  return getDoctorNumber(doc) === 1 || getDoctorCode(doc).toUpperCase() === 'DR001';
}

export function getDoctorNumberLabel(doc: DoctorProfile): string {
  const num = getDoctorNumber(doc);
  return num !== null ? `Doctor No. ${num}` : getDoctorCode(doc);
}

export function getReceptionistCode(rec: ReceptionistProfile): string {
  return (rec.receptionistId || rec.id || '').trim();
}

export function getQueueLabel(appt: Appointment): string {
  return appt.queueLabel && appt.queueLabel.trim() ? appt.queueLabel : `Q-${appt.queueNumber}`;
}

export function getNetPaidAmountInr(appt: Appointment): number {
  const st = safePaymentStatus(appt.paymentStatus);
  if (st === PaymentStatus.VERIFIED) {
    return Math.max(0, appt.paidAmountInr);
  }
  if (isPaymentRefundedOrReversed(st)) {
    return Math.max(0, appt.paidAmountInr - appt.refundedAmountInr);
  }
  return 0;
}
