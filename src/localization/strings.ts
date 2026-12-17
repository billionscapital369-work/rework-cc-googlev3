import { AppLanguage, AvailabilityStatus, DoctorLocationStatus } from '../domain/models';
import { transliterateName } from './transliteration';

export interface LocalizedStrings {
  language: AppLanguage;
  appTitle: string;
  appSubtitle: string;
  signInTitle: string;
  signInBody: string;
  signInWithGoogle: string;
  signOut: string;
  navPatient: string;
  navDoctor: string;
  navReception: string;
  navAdmin: string;
  step1Clinic: string;
  step2DoctorStatus: string;
  step3ChooseDate: string;
  step4PatientDetails: string;
  step5AdvancePayment: string;
  step6UpiQrPayment: string;
  step7ConfirmBooking: string;
  step8ConfirmationTitle: string;
  step9NewFamilyBooking: string;
  step10LiveQueue: string;
  doctorInClinic: string;
  doctorInTown: string;
  doctorAvailableForBookings: string;
  doctorOutOfTown: string;
  doctorUnavailable: string;
  doctorOnLeave: string;
  doctorTemporarilyUnavailable: string;
  availabilityNotUpdated: string;
  hospitalClosed: string;
  consultationNotStarted: string;
  consultationInProgressWithChamber: (q: number) => string;
  consultationInProgressNoPatient: string;
  consultationPaused: string;
  consultationFinished: string;
  outOfTownForDateWarning: string;
  doctorUnavailableForDateWarning: string;
  doctorExpectedBackOn: (d: string) => string;
  sundayClosedNotice: string;
  capacityFullNotice: string;
  patientFullName: string;
  mobileNumberLabel: string;
  villageTownLabel: string;
  mobileOwnershipLabel: string;
  patientsOwnMobile: string;
  familyMembersMobile: string;
  minimumAdvanceLabel: string;
  upiTapInstruction: string;
  openUpiApp: string;
  paymentSeparateNotice: string;
  confirmBookingBtn: string;
  bookingConfirmedBanner: string;
  duplicateReusedNotice: string;
  showQrAtClinicInstruction: string;
  queueNumberLabel: string;
  bookingRefLabel: string;
  paymentStatusLabel: string;
  statusWaiting: string;
  statusInConsultation: string;
  statusCompleted: string;
  statusAbsent: string;
  statusCancelled: string;
  payPending: string;
  payInitiated: string;
  payVerified: string;
  payNotReceived: string;
  payRefunded: string;
  payReversed: string;
  noClinicsYetTitle: string;
  noClinicsYetBody: string;
  registerFirstClinicBtn: string;
  startNextConsultation: string;
  pauseConsultation: string;
  resumeConsultation: string;
  completeConsultation: string;
  finishSession: string;
  markAbsent: string;
  markReturned: string;
  extendHours: string;
  emergencyBadge: string;
  activeQueueTitle: string;
  noActivePatients: string;
  futureAvailabilityTitle: string;
  startDateLabel: string;
  endDateLabel: string;
  returnDateLabel: string;
  saveAvailabilityPlan: string;
  resetAvailabilityPlan: string;
  searchPlaceholder: string;
  registerWalkIn: string;
  verifyArrivalAndPayment: string;
  dailyRegisterTab: string;
  liveDeskTab: string;
  dailyCollectionTab: string;
  auditTrailTab: string;
  exportPdfBtn: string;
  sharePdfBtn: string;
  overrideRequiredTitle: string;
  overrideReasonHint: string;
  clinicSettingsTitle: string;
  saveClinicBtn: string;
  createClinicBtn: string;
  name: (raw: string) => string;
  locationLabel: (status: DoctorLocationStatus) => string;
  availabilityLabel: (status: AvailabilityStatus) => string;
}

type RawStrings = Omit<LocalizedStrings, 'name' | 'locationLabel' | 'availabilityLabel'>;

function attachHelpers(base: RawStrings): LocalizedStrings {
  return {
    ...base,
    name: (raw: string) => transliterateName(raw, base.language),
    locationLabel: (status: DoctorLocationStatus) => {
      switch (status) {
        case DoctorLocationStatus.IN_CLINIC:
          return base.doctorInClinic;
        case DoctorLocationStatus.IN_TOWN:
          return base.doctorInTown;
        case DoctorLocationStatus.AVAILABLE_FOR_BOOKINGS:
          return base.doctorAvailableForBookings;
        case DoctorLocationStatus.OUT_OF_TOWN:
          return base.doctorOutOfTown;
        case DoctorLocationStatus.UNAVAILABLE:
          return base.doctorUnavailable;
        case DoctorLocationStatus.ON_LEAVE:
          return base.doctorOnLeave;
        case DoctorLocationStatus.TEMPORARILY_UNAVAILABLE:
          return base.doctorTemporarilyUnavailable;
        case DoctorLocationStatus.NOT_UPDATED:
          return base.availabilityNotUpdated;
      }
    },
    availabilityLabel: (status: AvailabilityStatus) => {
      switch (status) {
        case AvailabilityStatus.IN_CLINIC:
          return base.doctorInClinic;
        case AvailabilityStatus.IN_TOWN:
          return base.doctorInTown;
        case AvailabilityStatus.AVAILABLE_FOR_BOOKINGS:
          return base.doctorAvailableForBookings;
        case AvailabilityStatus.OUT_OF_TOWN:
          return base.doctorOutOfTown;
        case AvailabilityStatus.UNAVAILABLE:
          return base.doctorUnavailable;
        case AvailabilityStatus.ON_LEAVE:
          return base.doctorOnLeave;
        case AvailabilityStatus.TEMPORARILY_UNAVAILABLE:
          return base.doctorTemporarilyUnavailable;
        case AvailabilityStatus.HOSPITAL_CLOSED:
          return base.hospitalClosed;
      }
    },
  };
}

const ENGLISH = attachHelpers({
  language: AppLanguage.ENGLISH,
  appTitle: 'ClinicQueue',
  appSubtitle: 'Unified Live Clinic Queue',
  signInTitle: 'Simple, Live Clinic Appointments',
  signInBody:
    'Sign in with Google to book appointments, check live doctor status, or manage your clinic queue in real time.',
  signInWithGoogle: 'Sign in with Google',
  signOut: 'Sign Out',
  navPatient: 'Patient',
  navDoctor: 'Doctor',
  navReception: 'Reception',
  navAdmin: 'Admin',
  step1Clinic: '1. Clinic Details',
  step2DoctorStatus: '2. Doctor Live Status',
  step3ChooseDate: '3. Choose Appointment Date',
  step4PatientDetails: '4. Patient Details',
  step5AdvancePayment: '5. Minimum Advance Payment',
  step6UpiQrPayment: '6. Clinic UPI QR Payment',
  step7ConfirmBooking: '7. Confirm Booking',
  step8ConfirmationTitle: 'Appointment Confirmed',
  step9NewFamilyBooking: 'New Patient Booking',
  step10LiveQueue: 'Live Queue & My Bookings',
  doctorInClinic: 'In Clinic',
  doctorInTown: 'Doctor In Town',
  doctorAvailableForBookings: 'Available for Bookings',
  doctorOutOfTown: 'Doctor Out of Town',
  doctorUnavailable: 'Doctor Unavailable',
  doctorOnLeave: 'Doctor On Leave',
  doctorTemporarilyUnavailable: 'Temporarily Unavailable',
  availabilityNotUpdated: 'Availability Not Yet Updated',
  hospitalClosed: 'Clinic Closed',
  consultationNotStarted: 'Consultation has not started.',
  consultationInProgressWithChamber: (q) => `Consultation in progress — Patient in chamber: Q-${q}`,
  consultationInProgressNoPatient: 'Consultation in progress',
  consultationPaused: 'Consultation paused / on break',
  consultationFinished: 'Consultation finished for today',
  outOfTownForDateWarning: 'Doctor is Out of Town on this date. Please choose another date.',
  doctorUnavailableForDateWarning: 'Doctor is unavailable on this date. Please choose another date.',
  doctorExpectedBackOn: (d) => `Doctor expected to be back on ${d}.`,
  sundayClosedNotice: 'Clinic is closed on Sunday. Please choose another date.',
  capacityFullNotice: 'Daily capacity reached for this date. Please choose another date or contact reception.',
  patientFullName: 'Patient Full Name',
  mobileNumberLabel: '10-Digit Mobile Number',
  villageTownLabel: 'Village / Town / Place',
  mobileOwnershipLabel: 'Mobile Ownership',
  patientsOwnMobile: "Patient's own mobile",
  familyMembersMobile: "Family member's mobile",
  minimumAdvanceLabel: 'Configured Minimum Advance',
  upiTapInstruction: 'Tap the UPI link to open your UPI app, or scan the QR code from another phone.',
  openUpiApp: 'Pay via UPI App',
  paymentSeparateNotice:
    'Opening UPI does not mark payment verified. Your queue token is issued immediately and payment is verified at reception.',
  confirmBookingBtn: 'Confirm Booking & Get Queue Number',
  bookingConfirmedBanner: 'Queue number issued by server',
  duplicateReusedNotice: 'Existing booking found — reused your same queue number.',
  showQrAtClinicInstruction: 'Show this QR code or queue number at the clinic reception desk.',
  queueNumberLabel: 'Queue Number',
  bookingRefLabel: 'Booking Reference',
  paymentStatusLabel: 'Payment Status',
  statusWaiting: 'Waiting',
  statusInConsultation: 'In Consultation',
  statusCompleted: 'Completed',
  statusAbsent: 'Absent / Missed Turn',
  statusCancelled: 'Cancelled',
  payPending: 'Pending Verification',
  payInitiated: 'UPI Opened (Awaiting Clinic Verification)',
  payVerified: 'Verified by Clinic',
  payNotReceived: 'Not Received',
  payRefunded: 'Refunded',
  payReversed: 'Reversed',
  noClinicsYetTitle: 'Set Up Your Clinic',
  noClinicsYetBody: 'Create your clinic profile with logo, contacts, working hours, UPI details, and first doctor.',
  registerFirstClinicBtn: 'Set Up Your Clinic',
  startNextConsultation: 'Start Next Patient',
  pauseConsultation: 'Pause / Break',
  resumeConsultation: 'Resume',
  completeConsultation: 'Complete Current',
  finishSession: 'Finish Day',
  markAbsent: 'Mark Absent',
  markReturned: 'Returned',
  extendHours: 'Extend Hours',
  emergencyBadge: 'EMERGENCY',
  activeQueueTitle: 'Active Doctor Queue',
  noActivePatients: 'No active patients waiting in queue.',
  futureAvailabilityTitle: 'Future Availability Plan',
  startDateLabel: 'Start Date (YYYY-MM-DD)',
  endDateLabel: 'End Date (YYYY-MM-DD)',
  returnDateLabel: 'Expected Return Date (Optional)',
  saveAvailabilityPlan: 'Save Availability Plan',
  resetAvailabilityPlan: 'Reset Availability Plan',
  searchPlaceholder: 'Search name, mobile, Q-5, or CQ-ref',
  registerWalkIn: 'Register Walk-in',
  verifyArrivalAndPayment: 'Verify Arrival & Payment',
  dailyRegisterTab: 'Daily Register',
  liveDeskTab: 'Live Desk',
  dailyCollectionTab: 'Collection',
  auditTrailTab: 'Audit Log',
  exportPdfBtn: 'Print / Save PDF',
  sharePdfBtn: 'Download CSV',
  overrideRequiredTitle: 'Operational Override Required',
  overrideReasonHint: 'Enter operational justification (min 3 chars)',
  clinicSettingsTitle: 'Clinic & Staff Administration',
  saveClinicBtn: 'Save Clinic Changes',
  createClinicBtn: 'Complete Clinic Setup',
});

const KANNADA = attachHelpers({
  language: AppLanguage.KANNADA,
  appTitle: 'ClinicQueue',
  appSubtitle: 'ಏಕೀಕೃತ ಲೈವ್ ಕ್ಲಿನಿಕ್ ಕ್ಯೂ',
  signInTitle: 'ಸರಳ, ಲೈವ್ ವೈದ್ಯರ ಅಪಾಯಿಂಟ್‌ಮೆಂಟ್',
  signInBody:
    'ಅಪಾಯಿಂಟ್‌ಮೆಂಟ್ ಬುಕ್ ಮಾಡಲು, ವೈದ್ಯರ ಲೈವ್ ಸ್ಥಿತಿ ನೋಡಲು ಅಥವಾ ಕ್ಲಿನಿಕ್ ಕ್ಯೂ ನಿರ್ವಹಿಸಲು Google ಮೂಲಕ ಸೈನ್ ಇನ್ ಮಾಡಿ.',
  signInWithGoogle: 'Google ಮೂಲಕ ಸೈನ್ ಇನ್ ಮಾಡಿ',
  signOut: 'ಸೈನ್ ಔಟ್',
  navPatient: 'ರೋಗಿ',
  navDoctor: 'ವೈದ್ಯರು',
  navReception: 'ರಿಸೆಪ್ಷನ್',
  navAdmin: 'ಆಡಳಿತ',
  step1Clinic: '1. ಕ್ಲಿನಿಕ್ ವಿವರಗಳು',
  step2DoctorStatus: '2. ವೈದ್ಯರ ಲೈವ್ ಸ್ಥಿತಿ',
  step3ChooseDate: '3. ಅಪಾಯಿಂಟ್‌ಮೆಂಟ್ ದಿನಾಂಕ ಆಯ್ಕೆಮಾಡಿ',
  step4PatientDetails: '4. ರೋಗಿಯ ವಿವರಗಳು',
  step5AdvancePayment: '5. ಕನಿಷ್ಠ ಮುಂಗಡ ಪಾವತಿ',
  step6UpiQrPayment: '6. ಕ್ಲಿನಿಕ್ UPI QR ಪಾವತಿ',
  step7ConfirmBooking: '7. ಬುಕಿಂಗ್ ದೃಢೀಕರಿಸಿ',
  step8ConfirmationTitle: 'ಅಪಾಯಿಂಟ್‌ಮೆಂಟ್ ದೃಢೀಕರಿಸಲಾಗಿದೆ',
  step9NewFamilyBooking: 'ಹೊಸ ರೋಗಿಯ ಬುಕಿಂಗ್',
  step10LiveQueue: 'ಲೈವ್ ಕ್ಯೂ ಮತ್ತು ನನ್ನ ಬುಕಿಂಗ್‌ಗಳು',
  doctorInClinic: 'ಕ್ಲಿನಿಕ್‌ನಲ್ಲಿದ್ದಾರೆ',
  doctorInTown: 'ವೈದ್ಯರು ಊರಿನಲ್ಲಿದ್ದಾರೆ',
  doctorAvailableForBookings: 'ಬುಕಿಂಗ್‌ಗೆ ಲಭ್ಯ',
  doctorOutOfTown: 'ವೈದ್ಯರು ಊರಿನ ಹೊರಗಿದ್ದಾರೆ',
  doctorUnavailable: 'ವೈದ್ಯರು ಲಭ್ಯವಿಲ್ಲ',
  doctorOnLeave: 'ವೈದ್ಯರು ರಜೆಯಲ್ಲಿದ್ದಾರೆ',
  doctorTemporarilyUnavailable: 'ತಾತ್ಕಾಲಿಕವಾಗಿ ಲಭ್ಯವಿಲ್ಲ',
  availabilityNotUpdated: 'ಲಭ್ಯತೆ ಇನ್ನೂ ನವೀಕರಿಸಲಾಗಿಲ್ಲ',
  hospitalClosed: 'ಕ್ಲಿನಿಕ್ ಮುಚ್ಚಿದೆ',
  consultationNotStarted: 'ತಪಾಸಣೆ ಇನ್ನೂ ಪ್ರಾರಂಭವಾಗಿಲ್ಲ.',
  consultationInProgressWithChamber: (q) => `ತಪಾಸಣೆ ನಡೆಯುತ್ತಿದೆ — ಕೊಠಡಿಯಲ್ಲಿರುವ ರೋಗಿ: Q-${q}`,
  consultationInProgressNoPatient: 'ತಪಾಸಣೆ ನಡೆಯುತ್ತಿದೆ',
  consultationPaused: 'ತಪಾಸಣೆ ವಿರಾಮದಲ್ಲಿದೆ',
  consultationFinished: 'ಇಂದಿನ ತಪಾಸಣೆ ಮುಕ್ತಾಯವಾಗಿದೆ',
  outOfTownForDateWarning: 'ಈ ದಿನಾಂಕದಂದು ವೈದ್ಯರು ಊರಿನ ಹೊರಗಿದ್ದಾರೆ. ದಯವಿಟ್ಟು ಬೇರೆ ದಿನಾಂಕ ಆಯ್ಕೆಮಾಡಿ.',
  doctorUnavailableForDateWarning: 'ಈ ದಿನಾಂಕದಂದು ವೈದ್ಯರು ಲಭ್ಯವಿಲ್ಲ. ದಯವಿಟ್ಟು ಬೇರೆ ದಿನಾಂಕ ಆಯ್ಕೆಮಾಡಿ.',
  doctorExpectedBackOn: (d) => `ವೈದ್ಯರು ${d} ರಂದು ವಾಪಸ್ ಬರುವ ನಿರೀಕ್ಷೆಯಿದೆ.`,
  sundayClosedNotice: 'ಭಾನುವಾರ ಕ್ಲಿನಿಕ್ ಮುಚ್ಚಿರುತ್ತದೆ. ದಯವಿಟ್ಟು ಬೇರೆ ದಿನಾಂಕ ಆಯ್ಕೆಮಾಡಿ.',
  capacityFullNotice: 'ಈ ದಿನಾಂಕದ ಮಿತಿ ಪೂರ್ಣಗೊಂಡಿದೆ. ಬೇರೆ ದಿನಾಂಕ ಆಯ್ಕೆಮಾಡಿ ಅಥವಾ ರಿಸೆಪ್ಷನ್ ಸಂಪರ್ಕಿಸಿ.',
  patientFullName: 'ರೋಗಿಯ ಪೂರ್ಣ ಹೆಸರು',
  mobileNumberLabel: '10 ಅಂಕಿಯ ಮೊಬೈಲ್ ಸಂಖ್ಯೆ',
  villageTownLabel: 'ಗ್ರಾಮ / ಪಟ್ಟಣ / ಸ್ಥಳ',
  mobileOwnershipLabel: 'ಮೊಬೈಲ್ ಮಾಲೀಕತ್ವ',
  patientsOwnMobile: 'ರೋಗಿಯ ಸ್ವಂತ ಮೊಬೈಲ್',
  familyMembersMobile: 'ಕುಟುಂಬದ ಸದಸ್ಯರ ಮೊಬೈಲ್',
  minimumAdvanceLabel: 'ನಿಗದಿತ ಕನಿಷ್ಠ ಮುಂಗಡ',
  upiTapInstruction: 'UPI ಆ್ಯಪ್ ತೆರೆಯಲು ಲಿಂಕ್ ಒತ್ತಿರಿ, ಅಥವಾ ಬೇರೆ ಫೋನ್‌ನಿಂದ QR ಕೋಡ್ ಸ್ಕ್ಯಾನ್ ಮಾಡಿ.',
  openUpiApp: 'UPI ಆ್ಯಪ್ ಮೂಲಕ ಪಾವತಿಸಿ',
  paymentSeparateNotice:
    'UPI ತೆರೆದ ತಕ್ಷಣ ಪಾವತಿ ದೃಢೀಕರಣವಾಗುವುದಿಲ್ಲ. ನಿಮ್ಮ ಕ್ಯೂ ಸಂಖ್ಯೆ ತಕ್ಷಣ ನೀಡಲಾಗುತ್ತದೆ ಮತ್ತು ಪಾವತಿಯನ್ನು ರಿಸೆಪ್ಷನ್‌ನಲ್ಲಿ ಪರಿಶೀಲಿಸಲಾಗುತ್ತದೆ.',
  confirmBookingBtn: 'ಬುಕಿಂಗ್ ದೃಢೀಕರಿಸಿ ಮತ್ತು ಕ್ಯೂ ಸಂಖ್ಯೆ ಪಡೆಯಿರಿ',
  bookingConfirmedBanner: 'ಸರ್ವರ್‌ನಿಂದ ಕ್ಯೂ ಸಂಖ್ಯೆ ನೀಡಲಾಗಿದೆ',
  duplicateReusedNotice: 'ಈಗಾಗಲೇ ಇರುವ ಬುಕಿಂಗ್ ಪತ್ತೆಯಾಗಿದೆ — ಅದೇ ಕ್ಯೂ ಸಂಖ್ಯೆಯನ್ನು ಮರುಬಳಕೆ ಮಾಡಲಾಗಿದೆ.',
  showQrAtClinicInstruction: 'ಕ್ಲಿನಿಕ್ ರಿಸೆಪ್ಷನ್‌ನಲ್ಲಿ ಈ QR ಕೋಡ್ ಅಥವಾ ಕ್ಯೂ ಸಂಖ್ಯೆಯನ್ನು ತೋರಿಸಿ.',
  queueNumberLabel: 'ಕ್ಯೂ ಸಂಖ್ಯೆ',
  bookingRefLabel: 'ಬುಕಿಂಗ್ ಉಲ್ಲೇಖ',
  paymentStatusLabel: 'ಪಾವತಿ ಸ್ಥಿತಿ',
  statusWaiting: 'ಕಾಯುತ್ತಿದ್ದಾರೆ',
  statusInConsultation: 'ತಪಾಸಣೆಯಲ್ಲಿದ್ದಾರೆ',
  statusCompleted: 'ಪೂರ್ಣಗೊಂಡಿದೆ',
  statusAbsent: 'ಗೈರುಹಾಜರು',
  statusCancelled: 'ರದ್ದುಗೊಂಡಿದೆ',
  payPending: 'ಪರಿಶೀಲನೆ ಬಾಕಿ',
  payInitiated: 'UPI ತೆರೆಯಲಾಗಿದೆ (ರಿಸೆಪ್ಷನ್ ಪರಿಶೀಲನೆ ಬಾಕಿ)',
  payVerified: 'ಕ್ಲಿನಿಕ್ ಪರಿಶೀಲಿಸಿದೆ',
  payNotReceived: 'ಪಾವತಿ ಬಂದಿಲ್ಲ',
  payRefunded: 'ಮರುಪಾವತಿ ಮಾಡಲಾಗಿದೆ',
  payReversed: 'ರದ್ದು/ಹಿಂತಿರುಗಿಸಲಾಗಿದೆ',
  noClinicsYetTitle: 'ನಿಮ್ಮ ಕ್ಲಿನಿಕ್ ಹೊಂದಿಸಿ',
  noClinicsYetBody: 'ಕ್ಲಿನಿಕ್ ಲೋಗೋ, ಸಂಪರ್ಕ ಸಂಖ್ಯೆಗಳು, ಕೆಲಸದ ಸಮಯ, UPI ಮತ್ತು ಮೊದಲ ವೈದ್ಯರನ್ನು ನೋಂದಾಯಿಸಿ.',
  registerFirstClinicBtn: 'ಕ್ಲಿನಿಕ್ ಹೊಂದಿಸಿ',
  startNextConsultation: 'ಮುಂದಿನ ರೋಗಿಯನ್ನು ಪ್ರಾರಂಭಿಸಿ',
  pauseConsultation: 'ವಿರಾಮ',
  resumeConsultation: 'ಮುಂದುವರಿಸಿ',
  completeConsultation: 'ಪ್ರಸ್ತುತ ಪೂರ್ಣಗೊಳಿಸಿ',
  finishSession: 'ದಿನ ಮುಕ್ತಾಯ',
  markAbsent: 'ಗೈರುಹಾಜರು',
  markReturned: 'ಮರಳಿದ್ದಾರೆ',
  extendHours: 'ಸಮಯ ವಿಸ್ತರಿಸಿ',
  emergencyBadge: 'ತುರ್ತು',
  activeQueueTitle: 'ಸಕ್ರಿಯ ವೈದ್ಯರ ಕ್ಯೂ',
  noActivePatients: 'ಕ್ಯೂನಲ್ಲಿ ಕಾಯುತ್ತಿರುವ ರೋಗಿಗಳಿಲ್ಲ.',
  futureAvailabilityTitle: 'ಮುಂದಿನ ಲಭ್ಯತೆಯ ಯೋಜನೆ',
  startDateLabel: 'ಪ್ರಾರಂಭ ದಿನಾಂಕ (YYYY-MM-DD)',
  endDateLabel: 'ಅಂತಿಮ ದಿನಾಂಕ (YYYY-MM-DD)',
  returnDateLabel: 'ವಾಪಸ್ ಬರುವ ದಿನಾಂಕ (ಐಚ್ಛಿಕ)',
  saveAvailabilityPlan: 'ಲಭ್ಯತೆಯ ಯೋಜನೆ ಉಳಿಸಿ',
  resetAvailabilityPlan: 'ಲಭ್ಯತೆಯ ಯೋಜನೆ ಮರುಹೊಂದಿಸಿ',
  searchPlaceholder: 'ಹೆಸರು, ಮೊಬೈಲ್, Q-5 ಅಥವಾ CQ-ref ಹುಡುಕಿ',
  registerWalkIn: 'ವಾಕ್-ಇನ್ ನೋಂದಣಿ',
  verifyArrivalAndPayment: 'ಆಗಮನ ಮತ್ತು ಪಾವತಿ ಪರಿಶೀಲಿಸಿ',
  dailyRegisterTab: 'ದೈನಂದಿನ ರಿಜಿಸ್ಟರ್',
  liveDeskTab: 'ಲೈವ್ ಡೆಸ್ಕ್',
  dailyCollectionTab: 'ದೈನಂದಿನ ಸಂಗ್ರಹ',
  auditTrailTab: 'ಆಡಿಟ್ ಲಾಗ್',
  exportPdfBtn: 'PDF ಉಳಿಸಿ / ಪ್ರಿಂಟ್',
  sharePdfBtn: 'CSV ಡೌನ್‌ಲೋಡ್',
  overrideRequiredTitle: 'ಅಧಿಕೃತ ಓವರ್‌ರೈಡ್ ಅಗತ್ಯವಿದೆ',
  overrideReasonHint: 'ಕಾರಣ ನಮೂದಿಸಿ (ಕನಿಷ್ಠ 3 ಅಕ್ಷರಗಳು)',
  clinicSettingsTitle: 'ಕ್ಲಿನಿಕ್ ಮತ್ತು ಸಿಬ್ಬಂದಿ ಸೆಟ್ಟಿಂಗ್‌ಗಳು',
  saveClinicBtn: 'ಬದಲಾವಣೆಗಳನ್ನು ಉಳಿಸಿ',
  createClinicBtn: 'ಕ್ಲಿನಿಕ್ ನೋಂದಾಯಿಸಿ',
});

const HINDI = attachHelpers({
  language: AppLanguage.HINDI,
  appTitle: 'ClinicQueue',
  appSubtitle: 'एकीकृत लाइव क्लिनिक कतार',
  signInTitle: 'सरल, लाइव डॉक्टर अपॉइंटमेंट',
  signInBody:
    'अपॉइंटमेंट बुक करने, डॉक्टर की लाइव स्थिति देखने या क्लिनिक कतार प्रबंधित करने के लिए Google से साइन इन करें।',
  signInWithGoogle: 'Google से साइन इन करें',
  signOut: 'साइन आउट',
  navPatient: 'मरीज़',
  navDoctor: 'डॉक्टर',
  navReception: 'रिसेप्शन',
  navAdmin: 'एडमिन',
  step1Clinic: '1. क्लिनिक विवरण',
  step2DoctorStatus: '2. डॉक्टर की लाइव स्थिति',
  step3ChooseDate: '3. अपॉइंटमेंट की तारीख चुनें',
  step4PatientDetails: '4. मरीज़ का विवरण',
  step5AdvancePayment: '5. न्यूनतम अग्रिम भुगतान',
  step6UpiQrPayment: '6. क्लिनिक UPI QR भुगतान',
  step7ConfirmBooking: '7. बुकिंग की पुष्टि करें',
  step8ConfirmationTitle: 'अपॉइंटमेंट की पुष्टि हुई',
  step9NewFamilyBooking: 'नया मरीज़ बुकिंग',
  step10LiveQueue: 'लाइव कतार और मेरी बुकिंग',
  doctorInClinic: 'क्लिनिक में उपलब्ध',
  doctorInTown: 'डॉक्टर शहर में हैं',
  doctorAvailableForBookings: 'बुकिंग के लिए उपलब्ध',
  doctorOutOfTown: 'डॉक्टर शहर से बाहर हैं',
  doctorUnavailable: 'डॉक्टर अनुपलब्ध हैं',
  doctorOnLeave: 'डॉक्टर छुट्टी पर हैं',
  doctorTemporarilyUnavailable: 'अस्थायी रूप से अनुपलब्ध',
  availabilityNotUpdated: 'उपलब्धता अभी अपडेट नहीं हुई है',
  hospitalClosed: 'क्लिनिक बंद है',
  consultationNotStarted: 'परामर्श अभी शुरू नहीं हुआ है।',
  consultationInProgressWithChamber: (q) => `परामर्श चल रहा है — कक्ष में मरीज़: Q-${q}`,
  consultationInProgressNoPatient: 'परामर्श चल रहा है',
  consultationPaused: 'परामर्श विराम पर है',
  consultationFinished: 'आज का परामर्श समाप्त हो गया है',
  outOfTownForDateWarning: 'इस तारीख को डॉक्टर शहर से बाहर हैं। कृपया दूसरी तारीख चुनें।',
  doctorUnavailableForDateWarning: 'इस तारीख को डॉक्टर उपलब्ध नहीं हैं। कृपया दूसरी तारीख चुनें।',
  doctorExpectedBackOn: (d) => `डॉक्टर के ${d} को वापस आने की उम्मीद है।`,
  sundayClosedNotice: 'रविवार को क्लिनिक बंद रहता है। कृपया दूसरी तारीख चुनें।',
  capacityFullNotice: 'इस तारीख की क्षमता पूरी हो गई है। दूसरी तारीख चुनें या रिसेप्शन से संपर्क करें।',
  patientFullName: 'मरीज़ का पूरा नाम',
  mobileNumberLabel: '10 अंकों का मोबाइल नंबर',
  villageTownLabel: 'गाँव / कस्बा / शहर',
  mobileOwnershipLabel: 'मोबाइल स्वामित्व',
  patientsOwnMobile: 'मरीज़ का अपना मोबाइल',
  familyMembersMobile: 'परिवार के सदस्य का मोबाइल',
  minimumAdvanceLabel: 'निर्धारित न्यूनतम अग्रिम राशि',
  upiTapInstruction: 'UPI ऐप खोलने के लिए लिंक पर टैप करें, या दूसरे फोन से QR कोड स्कैन करें।',
  openUpiApp: 'UPI ऐप से भुगतान करें',
  paymentSeparateNotice:
    'UPI खोलने से भुगतान सत्यापित नहीं होता। आपका कतार नंबर तुरंत जारी होगा और भुगतान रिसेप्शन पर सत्यापित किया जाएगा।',
  confirmBookingBtn: 'बुकिंग पुष्टि करें और कतार नंबर पाएं',
  bookingConfirmedBanner: 'सर्वर द्वारा कतार नंबर जारी किया गया',
  duplicateReusedNotice: 'मौजूदा बुकिंग मिल गई — वही कतार नंबर फिर से उपयोग किया गया.',
  showQrAtClinicInstruction: 'क्लिनिक रिसेप्शन पर यह QR कोड या कतार नंबर दिखाएं.',
  queueNumberLabel: 'कतार नंबर',
  bookingRefLabel: 'बुकिंग संदर्भ',
  paymentStatusLabel: 'भुगतान स्थिति',
  statusWaiting: 'प्रतीक्षा में',
  statusInConsultation: 'परामर्श में',
  statusCompleted: 'पूर्ण',
  statusAbsent: 'अनुपस्थित',
  statusCancelled: 'रद्द',
  payPending: 'सत्यापन लंबित',
  payInitiated: 'UPI खोला गया (क्लिनिक सत्यापन बाकी)',
  payVerified: 'क्लिनिक द्वारा सत्यापित',
  payNotReceived: 'भुगतान प्राप्त नहीं हुआ',
  payRefunded: 'रिफंड किया गया',
  payReversed: 'रिवर्स किया गया',
  noClinicsYetTitle: 'अपना क्लिनिक सेट करें',
  noClinicsYetBody: 'लोगो, संपर्क, कार्य समय, UPI विवरण और पहले डॉक्टर के साथ अपना क्लिनिक पंजीकृत करें।',
  registerFirstClinicBtn: 'क्लिनिक सेटअप करें',
  startNextConsultation: 'अगला मरीज़ शुरू करें',
  pauseConsultation: 'विराम',
  resumeConsultation: 'फिर शुरू करें',
  completeConsultation: 'वर्तमान पूर्ण करें',
  finishSession: 'दिन समाप्त करें',
  markAbsent: 'अनुपस्थित चिह्नित करें',
  markReturned: 'वापस आ गए',
  extendHours: 'समय बढ़ाएं',
  emergencyBadge: 'आपातकालीन',
  activeQueueTitle: 'सक्रिय डॉक्टर कतार',
  noActivePatients: 'कतार में कोई सक्रिय मरीज़ प्रतीक्षा में नहीं है।',
  futureAvailabilityTitle: 'भविष्य की उपलब्धता योजना',
  startDateLabel: 'प्रारंभ तिथि (YYYY-MM-DD)',
  endDateLabel: 'अंतिम तिथि (YYYY-MM-DD)',
  returnDateLabel: 'वापसी की संभावित तिथि (वैकल्पिक)',
  saveAvailabilityPlan: 'उपलब्धता योजना सहेजें',
  resetAvailabilityPlan: 'उपलब्धता योजना रीसेट करें',
  searchPlaceholder: 'नाम, मोबाइल, Q-5 या CQ-ref खोजें',
  registerWalkIn: 'वॉक-इन पंजीकरण',
  verifyArrivalAndPayment: 'आगमन और भुगतान सत्यापित करें',
  dailyRegisterTab: 'दैनिक रजिस्टर',
  liveDeskTab: 'लाइव डेस्क',
  dailyCollectionTab: 'दैनिक संग्रह',
  auditTrailTab: 'ऑडिट लॉग',
  exportPdfBtn: 'PDF सहेजें / प्रिंट',
  sharePdfBtn: 'CSV डाउनलोड',
  overrideRequiredTitle: 'अधिकृत ओवरराइड आवश्यक',
  overrideReasonHint: 'कारण दर्ज करें (न्यूनतम 3 अक्षर)',
  clinicSettingsTitle: 'क्लिनिक और स्टाफ सेटिंग्स',
  saveClinicBtn: 'परिवर्तन सहेजें',
  createClinicBtn: 'क्लिनिक पंजीकृत करें',
});

const MARATHI = attachHelpers({
  language: AppLanguage.MARATHI,
  appTitle: 'ClinicQueue',
  appSubtitle: 'एकात्मिक लाईव्ह क्लिनिक रांग',
  signInTitle: 'सोपे, लाईव्ह डॉक्टर अपॉइंटमेंट',
  signInBody:
    'अपॉइंटमेंट बुक करण्यासाठी, डॉक्टरांची लाईव्ह स्थिती पाहण्यासाठी किंवा क्लिनिक रांग व्यवस्थापित करण्यासाठी Google सह साइन इन करा.',
  signInWithGoogle: 'Google सह साइन इन करा',
  signOut: 'साइन आउट',
  navPatient: 'रुग्ण',
  navDoctor: 'डॉक्टर',
  navReception: 'रिसेप्शन',
  navAdmin: 'प्रशासन',
  step1Clinic: '१. क्लिनिक तपशील',
  step2DoctorStatus: '२. डॉक्टरांची लाईव्ह स्थिती',
  step3ChooseDate: '३. अपॉइंटमेंटची तारीख निवडा',
  step4PatientDetails: '४. रुग्णाचा तपशील',
  step5AdvancePayment: '५. किमान आगाऊ पेमेंट',
  step6UpiQrPayment: '६. क्लिनिक UPI QR पेमेंट',
  step7ConfirmBooking: '७. बुकिंग निश्चित करा',
  step8ConfirmationTitle: 'अपॉइंटमेंट निश्चित झाली',
  step9NewFamilyBooking: 'नवीन रुग्ण बुकिंग',
  step10LiveQueue: 'लाईव्ह रांग आणि माझी बुकिंग्स',
  doctorInClinic: 'क्लिनिकमध्ये उपलब्ध',
  doctorInTown: 'डॉक्टर शहरात आहेत',
  doctorAvailableForBookings: 'बुकिंगसाठी उपलब्ध',
  doctorOutOfTown: 'डॉक्टर शहराबाहेर आहेत',
  doctorUnavailable: 'डॉक्टर उपलब्ध नाहीत',
  doctorOnLeave: 'डॉक्टर रजेवर आहेत',
  doctorTemporarilyUnavailable: 'तात्पुरते अनुपलब्ध',
  availabilityNotUpdated: 'उपलब्धता अजून अपडेट केलेली नाही',
  hospitalClosed: 'क्लिनिक बंद आहे',
  consultationNotStarted: 'तपासणी अजून सुरू झालेली नाही.',
  consultationInProgressWithChamber: (q) => `तपासणी सुरू आहे — केबिनमधील रुग्ण: Q-${q}`,
  consultationInProgressNoPatient: 'तपासणी सुरू आहे',
  consultationPaused: 'तपासणी विश्रांतीवर आहे',
  consultationFinished: 'आजची तपासणी पूर्ण झाली',
  outOfTownForDateWarning: 'या तारखेला डॉक्टर शहराबाहेर आहेत. कृपया दुसरी तारीख निवडा.',
  doctorUnavailableForDateWarning: 'या तारखेला डॉक्टर उपलब्ध नाहीत. कृपया दुसरी तारीख निवडा.',
  doctorExpectedBackOn: (d) => `डॉक्टर ${d} रोजी परत येण्याची अपेक्षा आहे.`,
  sundayClosedNotice: 'रविवारी क्लिनिक बंद असते. कृपया दुसरी तारीख निवडा.',
  capacityFullNotice: 'या तारखेची मर्यादा पूर्ण झाली आहे. कृपया दुसरी तारीख निवडा किंवा रिसेप्शनशी संपर्क साधा.',
  patientFullName: 'रुग्णाचे पूर्ण नाव',
  mobileNumberLabel: '१० अंकी मोबाईल नंबर',
  villageTownLabel: 'गाव / शहर / ठिकाण',
  mobileOwnershipLabel: 'मोबाईल मालकी',
  patientsOwnMobile: 'रुग्णाचा स्वतःचा मोबाईल',
  familyMembersMobile: 'कुटुंबातील सदस्याचा मोबाईल',
  minimumAdvanceLabel: 'निश्चित किमान आगाऊ रक्कम',
  upiTapInstruction: 'UPI ॲप उघडण्यासाठी लिंकवर टॅप करा, किंवा इतर फोनवरून QR कोड स्कॅन करा.',
  openUpiApp: 'UPI ॲपद्वारे पेमेंट करा',
  paymentSeparateNotice:
    'UPI उघडल्याने पेमेंट त्वरित सत्यापित होत नाही. तुमचा रांग टोकन ताबडतोब दिला जातो आणि पेमेंट रिसेप्शनवर तपासले जाते.',
  confirmBookingBtn: 'बुकिंग निश्चित करा आणि रांग टोकन मिळवा',
  bookingConfirmedBanner: 'सर्व्हरद्वारे रांग टोकन जारी केले',
  duplicateReusedNotice: 'आधीच नोंदणीकृत बुकिंग आढळली — तोच रांग क्रमांक पुन्हा वापरला.',
  showQrAtClinicInstruction: 'क्लिनिक रिसेप्शनवर हा QR कोड किंवा रांग क्रमांक दाखवा.',
  queueNumberLabel: 'रांग क्रमांक',
  bookingRefLabel: 'बुकिंग संदर्भ',
  paymentStatusLabel: 'पेमेंट स्थिती',
  statusWaiting: 'प्रतीक्षेत',
  statusInConsultation: 'तपासणी सुरू',
  statusCompleted: 'पूर्ण झाले',
  statusAbsent: 'गैरहजर',
  statusCancelled: 'रद्द केले',
  payPending: 'पडताळणी प्रलंबित',
  payInitiated: 'UPI उघडले (रिसेप्शन पडताळणी बाकी)',
  payVerified: 'क्लिनिकने पडताळले',
  payNotReceived: 'प्राप्त झाले नाही',
  payRefunded: 'परतावा केला',
  payReversed: 'रद्द/परत केले',
  noClinicsYetTitle: 'तुमचे क्लिनिक सेट करा',
  noClinicsYetBody: 'लोगो, संपर्काची माहिती, कामाची वेळ, UPI आणि पहिल्या डॉक्टरसह तुमचे क्लिनिक नोंदणी करा.',
  registerFirstClinicBtn: 'क्लिनिक सेट करा',
  startNextConsultation: 'पुढील रुग्ण सुरू करा',
  pauseConsultation: 'विश्रांती / थांबा',
  resumeConsultation: 'पुन्हा सुरू करा',
  completeConsultation: 'सध्याची तपासणी पूर्ण करा',
  finishSession: 'दिवस समाप्त करा',
  markAbsent: 'गैरहजर दाखवा',
  markReturned: 'परत आले',
  extendHours: 'वेळ वाढवा',
  emergencyBadge: 'तातडीचे',
  activeQueueTitle: 'सक्रिय डॉक्टर रांग',
  noActivePatients: 'रांगेत कोणताही सक्रिय रुग्ण प्रतीक्षेत नाही.',
  futureAvailabilityTitle: 'भविष्यातील उपलब्धता योजना',
  startDateLabel: 'प्रारंभ तारीख (YYYY-MM-DD)',
  endDateLabel: 'अंतिम तारीख (YYYY-MM-DD)',
  returnDateLabel: 'परत येण्याची संभावित तारीख (पर्यायी)',
  saveAvailabilityPlan: 'उपलब्धता योजना सेव्ह करा',
  resetAvailabilityPlan: 'उपलब्धता योजना रीसेट करा',
  searchPlaceholder: 'नाव, मोबाईल, Q-5 किंवा CQ-ref शोधा',
  registerWalkIn: 'वाक-इन नोंदणी',
  verifyArrivalAndPayment: 'आगमन आणि पेमेंट तपासा',
  dailyRegisterTab: 'दैनिक रजिस्टर',
  liveDeskTab: 'लाईव्ह डेस्क',
  dailyCollectionTab: 'एकत्रित संग्रह',
  auditTrailTab: 'ऑडिट लॉग',
  exportPdfBtn: 'PDF सेव्ह करा / प्रिंट',
  sharePdfBtn: 'CSV डाउनलोड',
  overrideRequiredTitle: 'अधिकृत ओव्हरराईड आवश्यक',
  overrideReasonHint: 'कारण प्रविष्ट करा (किमान ३ अक्षरे)',
  clinicSettingsTitle: 'क्लिनिक आणि स्टाफ सेटिंग्ज',
  saveClinicBtn: 'बदल सेव्ह करा',
  createClinicBtn: 'क्लिनिक नोंदणी पूर्ण करा',
});

export function getStrings(language: AppLanguage): LocalizedStrings {
  switch (language) {
    case AppLanguage.KANNADA:
      return KANNADA;
    case AppLanguage.HINDI:
      return HINDI;
    case AppLanguage.MARATHI:
      return MARATHI;
    case AppLanguage.ENGLISH:
    default:
      return ENGLISH;
  }
}
