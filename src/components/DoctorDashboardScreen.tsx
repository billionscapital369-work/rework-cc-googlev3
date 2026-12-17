import React, { useMemo, useState } from 'react';
import {
  Appointment,
  AvailabilityStatus,
  Clinic,
  ConsultationStatus,
  DoctorAvailabilityPlan,
  DoctorLocationStatus,
  DoctorProfile,
  QueueStatus,
  getQueueLabel,
  safeConsultationStatus,
  safeDoctorLocation,
  safeQueueStatus,
} from '../domain/models';
import {
  filterDoctorActiveQueue,
  findNextEligiblePatient,
  formatShortDateDisplay,
  sortDoctorsWithDoctor1First,
  upcomingIstDateKeys,
} from '../domain/queueRules';
import { LocalizedStrings } from '../localization/strings';
import {
  BlinkingInTownIndicator,
  EmptyNoClinicCard,
  PaymentStatusChip,
  QueueStatusChip,
  QueueTokenPill,
} from './StatusComponents';
import {
  AlertTriangle,
  Calendar,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Pause,
  Play,
  RotateCcw,
  Square,
  Stethoscope,
  Trash2,
  UserX,
  Volume2,
} from 'lucide-react';

export const DoctorDashboardScreen: React.FC<{
  clinic: Clinic | null;
  currentUserId: string;
  currentUserEmail: string;
  hasAdminAccess: boolean;
  hasDoctorAccess: boolean;
  doctors: DoctorProfile[];
  linkedDoctorProfile: DoctorProfile | null;
  selectedDateKey: string;
  allStaffAppointments: Appointment[];
  doctorAvailabilityPlans: DoctorAvailabilityPlan[];
  isBusy: boolean;
  strings: LocalizedStrings;
  onSelectDate: (dateKey: string) => void;
  onStartConsultation: (
    clinic: Clinic,
    appointment: Appointment,
    previousInChamber: Appointment | null,
    doctor: DoctorProfile | null,
  ) => Promise<void>;
  onCompleteConsultation: (
    clinic: Clinic,
    appointment: Appointment,
    doctor: DoctorProfile | null,
  ) => Promise<void>;
  onUpdateSessionState: (
    clinic: Clinic,
    newStatus: ConsultationStatus,
    dateKey: string,
    extendedNote: string | null,
    doctor: DoctorProfile | null,
  ) => Promise<void>;
  onMarkAbsent: (
    clinic: Clinic,
    appointment: Appointment,
    doctor: DoctorProfile | null,
  ) => Promise<void>;
  onMarkAbsentReturned: (clinic: Clinic, appointment: Appointment) => Promise<void>;
  onToggleEmergency: (clinic: Clinic, appointment: Appointment) => Promise<void>;
  onUpdateDoctorLocation: (
    clinic: Clinic,
    status: DoctorLocationStatus,
    doctor: DoctorProfile | null,
  ) => Promise<void>;
  onSaveDoctorAvailabilityPlan: (
    clinic: Clinic,
    doctor: DoctorProfile,
    startDate: string,
    endDate: string,
    status: AvailabilityStatus,
    returnDate: string,
    note: string,
  ) => Promise<void>;
  onResetDoctorAvailabilityPlan: (
    clinic: Clinic,
    doctor: DoctorProfile,
    dateKeys: string[],
  ) => Promise<void>;
  onNotifyNextPatients: (
    clinic: Clinic,
    doctor: DoctorProfile | null,
    currentApptId: string,
    appointments: Appointment[],
  ) => Promise<void>;
  onSendManualVoiceAlert: (
    clinic: Clinic,
    appointment: Appointment,
    doctor: DoctorProfile | null,
  ) => Promise<void>;
  onNavigateToAdmin: () => void;
}> = ({
  clinic,
  currentUserId,
  currentUserEmail,
  hasAdminAccess,
  hasDoctorAccess,
  doctors,
  linkedDoctorProfile,
  selectedDateKey,
  allStaffAppointments,
  doctorAvailabilityPlans,
  isBusy,
  strings,
  onSelectDate,
  onStartConsultation,
  onCompleteConsultation,
  onUpdateSessionState,
  onMarkAbsent,
  onMarkAbsentReturned,
  onToggleEmergency,
  onUpdateDoctorLocation,
  onSaveDoctorAvailabilityPlan,
  onResetDoctorAvailabilityPlan,
  onNotifyNextPatients,
  onSendManualVoiceAlert,
  onNavigateToAdmin,
}) => {
  const selectableDoctors = useMemo(() => {
    const nonRemoved = doctors.filter((d) => !d.isRemoved);
    if (hasAdminAccess) return sortDoctorsWithDoctor1First(nonRemoved);
    return linkedDoctorProfile && !linkedDoctorProfile.isRemoved ? [linkedDoctorProfile] : [];
  }, [doctors, linkedDoctorProfile, hasAdminAccess]);

  const [selectedDoctorId, setSelectedDoctorId] = useState<string>('');
  const activeDoctor = useMemo(
    () =>
      selectableDoctors.find((d) => d.id === selectedDoctorId) ??
      linkedDoctorProfile ??
      selectableDoctors[0] ??
      null,
    [selectableDoctors, selectedDoctorId, linkedDoctorProfile],
  );

  const upcomingDates = useMemo(() => upcomingIstDateKeys(7), []);
  const [extendModalOpen, setExtendModalOpen] = useState(false);
  const [extendNote, setExtendNote] = useState('');
  const [copiedUid, setCopiedUid] = useState(false);

  const defaultPlanStart = upcomingDates[1] ?? upcomingDates[0];
  const defaultPlanEnd = upcomingDates[2] ?? defaultPlanStart;
  const [planStartDate, setPlanStartDate] = useState(defaultPlanStart);
  const [planEndDate, setPlanEndDate] = useState(defaultPlanEnd);
  const [planReturnDate, setPlanReturnDate] = useState('');
  const [planStatus, setPlanStatus] = useState<AvailabilityStatus>(AvailabilityStatus.OUT_OF_TOWN);
  const [planNote, setPlanNote] = useState('');

  if (!clinic) {
    return (
      <div className="py-8 px-4">
        <EmptyNoClinicCard strings={strings} onGoToAdmin={onNavigateToAdmin} />
      </div>
    );
  }

  if (!hasDoctorAccess) {
    return (
      <div className="mx-auto max-w-lg py-10 px-4">
        <div className="rounded-2xl border border-[#D2E0E6] bg-white p-6 space-y-4">
          <h2 className="text-lg font-bold text-[#172B3A]">Doctor Access Required</h2>
          <p className="text-sm text-[#526A78]">
            Your account is not yet linked to a doctor profile at {clinic.clinicName}. Share your UID with the clinic
            administrator to link your individual doctor dashboard.
          </p>
          <p className="text-xs text-[#526A78]">Signed in: {currentUserEmail}</p>
          <div className="flex items-center justify-between gap-2 rounded-xl bg-[#F5FAFC] border border-[#D2E0E6] px-3 py-2">
            <code className="font-mono-tabular text-xs text-[#172B3A] truncate">{currentUserId}</code>
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard.writeText(currentUserId);
                setCopiedUid(true);
                setTimeout(() => setCopiedUid(false), 1500);
              }}
              className="inline-flex items-center gap-1 rounded-lg border border-[#D2E0E6] bg-white px-2.5 py-1 text-xs font-semibold text-[#087F8C] cursor-pointer whitespace-nowrap shrink-0"
            >
              {copiedUid ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              {copiedUid ? 'Copied' : 'Copy UID'}
            </button>
          </div>
        </div>
      </div>
    );
  }

  const scopedAppointments = allStaffAppointments.filter((appt) => {
    if (appt.operatingDate !== selectedDateKey) return false;
    if (!activeDoctor) return hasAdminAccess;
    if (appt.doctorId) return appt.doctorId === activeDoctor.id;
    return hasAdminAccess;
  });

  const activeQueue = filterDoctorActiveQueue(scopedAppointments);
  const completedCount = scopedAppointments.filter((a) => safeQueueStatus(a.queueStatus) === QueueStatus.COMPLETED).length;
  const currentAppointmentId = activeDoctor?.currentAppointmentId || clinic.currentAppointmentId;
  const currentInChamber =
    activeQueue.find((a) => safeQueueStatus(a.queueStatus) === QueueStatus.IN_CONSULTATION) ??
    activeQueue.find((a) => a.id === currentAppointmentId && safeQueueStatus(a.queueStatus) !== QueueStatus.COMPLETED) ??
    null;
  const nextEligible = findNextEligiblePatient(activeQueue);
  const waitingList = activeQueue.filter((a) => safeQueueStatus(a.queueStatus) === QueueStatus.WAITING);
  const sessionStatus = activeDoctor
    ? safeConsultationStatus(activeDoctor.consultationStatus)
    : safeConsultationStatus(clinic.consultationStatus);
  const locationStatus = activeDoctor
    ? safeDoctorLocation(activeDoctor.currentLocationStatus)
    : safeDoctorLocation(clinic.doctorLocationStatus);

  const myAvailabilityPlans = activeDoctor
    ? doctorAvailabilityPlans.filter((p) => p.doctorId === activeDoctor.id)
    : [];

  let chamberHeadline = strings.consultationNotStarted;
  if (sessionStatus === ConsultationStatus.IN_PROGRESS) {
    chamberHeadline = currentInChamber
      ? `In Chamber: ${getQueueLabel(currentInChamber)} — ${strings.name(currentInChamber.patientName)}`
      : strings.consultationInProgressNoPatient;
  } else if (sessionStatus === ConsultationStatus.PAUSED) {
    chamberHeadline = strings.consultationPaused;
  } else if (sessionStatus === ConsultationStatus.FINISHED) {
    chamberHeadline = strings.consultationFinished;
  }

  return (
    <div className="mx-auto max-w-4xl space-y-6 pb-12">
      {/* Header + Admin Inspector + Date Strip */}
      <div className="rounded-2xl border border-[#D2E0E6] bg-white p-5 space-y-4">
        {hasAdminAccess && selectableDoctors.length > 1 && (
          <div className="space-y-1.5">
            <span className="text-xs font-semibold text-[#526A78]">Inspect Doctor Chamber Queue</span>
            <div className="flex flex-wrap gap-2">
              {selectableDoctors.map((doc) => (
                <button
                  key={doc.id}
                  type="button"
                  onClick={() => setSelectedDoctorId(doc.id)}
                  className={`rounded-lg border px-3 py-1.5 text-xs font-semibold cursor-pointer whitespace-nowrap shrink-0 ${
                    activeDoctor?.id === doc.id
                      ? 'border-[#087F8C] bg-[#087F8C] text-white'
                      : 'border-[#D2E0E6] bg-[#F5FAFC] text-[#172B3A] hover:border-[#087F8C]'
                  }`}
                >
                  {doc.doctorId || doc.id} · {strings.name(doc.name)}
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-xl font-bold text-[#172B3A]">
              {strings.name(activeDoctor?.name || clinic.doctorName)}
            </h2>
            <p className="text-sm text-[#526A78]">
              {[activeDoctor?.doctorId || activeDoctor?.id, activeDoctor?.specialization, clinic.clinicName]
                .filter(Boolean)
                .join(' · ')}
            </p>
          </div>
          <div className="flex items-center gap-2">
            {(locationStatus === DoctorLocationStatus.IN_CLINIC ||
              locationStatus === DoctorLocationStatus.AVAILABLE_FOR_BOOKINGS ||
              locationStatus === DoctorLocationStatus.IN_TOWN) && <BlinkingInTownIndicator />}
            <span className="text-xs font-semibold text-[#173B57] bg-[#F5FAFC] border border-[#D2E0E6] rounded-md px-2.5 py-1 whitespace-nowrap">
              {strings.locationLabel(locationStatus)}
            </span>
          </div>
        </div>

        <div className="flex gap-2 overflow-x-auto pb-1">
          {upcomingDates.map((dKey) => (
            <button
              key={dKey}
              type="button"
              onClick={() => onSelectDate(dKey)}
              className={`rounded-lg border px-3 py-1.5 text-xs font-semibold cursor-pointer whitespace-nowrap shrink-0 ${
                dKey === selectedDateKey
                  ? 'border-[#087F8C] bg-[#087F8C] text-white'
                  : 'border-[#D2E0E6] bg-white text-[#172B3A] hover:border-[#087F8C]'
              }`}
            >
              {formatShortDateDisplay(dKey)}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-3 gap-3">
          <div className="rounded-xl bg-[#F5FAFC] border border-[#D2E0E6]/70 p-3 text-center">
            <div className="font-mono-tabular text-xl font-bold text-[#087F8C]">{activeQueue.length}</div>
            <div className="text-xs text-[#526A78]">Active</div>
          </div>
          <div className="rounded-xl bg-[#F5FAFC] border border-[#D2E0E6]/70 p-3 text-center">
            <div className="font-mono-tabular text-xl font-bold text-[#173B57]">{waitingList.length}</div>
            <div className="text-xs text-[#526A78]">Waiting</div>
          </div>
          <div className="rounded-xl bg-[#F5FAFC] border border-[#D2E0E6]/70 p-3 text-center">
            <div className="font-mono-tabular text-xl font-bold text-[#1B5E20]">{completedCount}</div>
            <div className="text-xs text-[#526A78]">Completed</div>
          </div>
        </div>
      </div>

      {/* Consultation Chamber Controls */}
      <div className="rounded-2xl border-2 border-[#0D6E5C] bg-[#CFF5EA]/25 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-lg font-bold text-[#0D6E5C]">{chamberHeadline}</h3>
          {(activeDoctor?.extendedHoursNote || clinic.extendedHoursNote) && (
            <span className="text-xs font-semibold text-[#087F8C] bg-white border border-[#D2E0E6] rounded-md px-2.5 py-1">
              {activeDoctor?.extendedHoursNote || clinic.extendedHoursNote}
            </span>
          )}
        </div>

        {currentInChamber && (
          <div className="rounded-xl bg-white border border-[#88DEC5] p-4 space-y-3">
            <div className="text-xs text-[#526A78]">
              {currentInChamber.villageOrTown} · {currentInChamber.mobileNumber} ·{' '}
              <span className="font-mono-tabular">{currentInChamber.bookingRef}</span>
            </div>
            <div className="flex flex-wrap gap-2.5">
              <button
                type="button"
                disabled={isBusy}
                onClick={() => void onCompleteConsultation(clinic, currentInChamber, activeDoctor)}
                className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#0D6E5C] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#095345] disabled:opacity-50 cursor-pointer whitespace-nowrap shrink-0"
              >
                <CheckCircle2 className="h-4 w-4" />
                {strings.completeConsultation}
              </button>
              <button
                type="button"
                disabled={isBusy}
                onClick={() => void onMarkAbsent(clinic, currentInChamber, activeDoctor)}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-[#D2E0E6] bg-white px-4 py-2.5 text-sm font-semibold text-[#C26A00] hover:bg-[#FFF0D4]/40 disabled:opacity-50 cursor-pointer whitespace-nowrap shrink-0"
              >
                <UserX className="h-4 w-4" />
                {strings.markAbsent}
              </button>
            </div>
          </div>
        )}

        {nextEligible && (
          <div className="rounded-xl border border-[#D2E0E6] bg-white p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-bold uppercase tracking-wider text-[#087F8C]">Next Patient</span>
              <QueueTokenPill queueLabel={getQueueLabel(nextEligible)} />
            </div>
            <div>
              <div className="text-base font-bold text-[#172B3A]">{strings.name(nextEligible.patientName)}</div>
              <div className="text-xs text-[#526A78]">
                {nextEligible.villageOrTown} · {nextEligible.mobileNumber} ·{' '}
                <span className="font-mono-tabular">{nextEligible.bookingRef}</span>
              </div>
            </div>
            <button
              type="button"
              disabled={isBusy}
              onClick={async () => {
                await onStartConsultation(clinic, nextEligible, currentInChamber, activeDoctor);
                await onNotifyNextPatients(clinic, activeDoctor, nextEligible.id, scopedAppointments);
              }}
              className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#087F8C] px-4 py-3 text-sm font-bold text-white hover:bg-[#066974] disabled:opacity-50 cursor-pointer whitespace-nowrap shrink-0"
            >
              <Stethoscope className="h-4 w-4" />
              {strings.startNextConsultation}: {getQueueLabel(nextEligible)} ({strings.name(nextEligible.patientName)})
            </button>
          </div>
        )}

        <div className="flex flex-wrap gap-2">
          {sessionStatus === ConsultationStatus.PAUSED ? (
            <button
              type="button"
              disabled={isBusy}
              onClick={() =>
                void onUpdateSessionState(clinic, ConsultationStatus.IN_PROGRESS, selectedDateKey, null, activeDoctor)
              }
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#D2E0E6] bg-white px-3.5 py-2 text-xs font-semibold text-[#087F8C] hover:bg-[#F5FAFC] cursor-pointer whitespace-nowrap shrink-0"
            >
              <Play className="h-3.5 w-3.5" />
              {strings.resumeConsultation}
            </button>
          ) : (
            <button
              type="button"
              disabled={isBusy}
              onClick={() =>
                void onUpdateSessionState(clinic, ConsultationStatus.PAUSED, selectedDateKey, null, activeDoctor)
              }
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#D2E0E6] bg-white px-3.5 py-2 text-xs font-semibold text-[#172B3A] hover:bg-[#F5FAFC] cursor-pointer whitespace-nowrap shrink-0"
            >
              <Pause className="h-3.5 w-3.5" />
              {strings.pauseConsultation}
            </button>
          )}
          <button
            type="button"
            disabled={isBusy}
            onClick={() => {
              setExtendNote(activeDoctor?.extendedHoursNote || clinic.extendedHoursNote || '');
              setExtendModalOpen(true);
            }}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[#D2E0E6] bg-white px-3.5 py-2 text-xs font-semibold text-[#172B3A] hover:bg-[#F5FAFC] cursor-pointer whitespace-nowrap shrink-0"
          >
            <Clock className="h-3.5 w-3.5" />
            {strings.extendHours}
          </button>
          <button
            type="button"
            disabled={isBusy}
            onClick={() =>
              void onUpdateSessionState(clinic, ConsultationStatus.FINISHED, selectedDateKey, null, activeDoctor)
            }
            className="inline-flex items-center gap-1.5 rounded-xl border border-[#F5B7B7] bg-white px-3.5 py-2 text-xs font-semibold text-[#B91C1C] hover:bg-[#FDE4E4]/40 cursor-pointer whitespace-nowrap shrink-0"
          >
            <Square className="h-3.5 w-3.5" />
            {strings.finishSession}
          </button>
        </div>
      </div>

      {/* Active Queue List */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-bold text-[#172B3A]">
            {strings.activeQueueTitle} ({activeQueue.length})
          </h3>
          <span className="text-xs font-semibold text-[#1B5E20]">{completedCount} completed in register</span>
        </div>

        {activeQueue.length === 0 ? (
          <div className="rounded-2xl border border-[#D2E0E6] bg-white p-5 text-sm text-[#526A78]">
            {strings.noActivePatients}
          </div>
        ) : (
          <div className="space-y-3">
            {activeQueue.map((appt) => {
              const st = safeQueueStatus(appt.queueStatus);
              const isChamber = st === QueueStatus.IN_CONSULTATION;
              const waitPos = waitingList.findIndex((w) => w.id === appt.id);
              return (
                <div
                  key={appt.id}
                  className={`rounded-2xl border bg-white p-4 space-y-3 ${
                    isChamber
                      ? 'border-2 border-[#0D6E5C]'
                      : appt.emergencyPriority
                        ? 'border-2 border-[#B91C1C]'
                        : 'border-[#D2E0E6]'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <QueueTokenPill queueLabel={getQueueLabel(appt)} isActive={isChamber} />
                      {waitPos === 0 && st === QueueStatus.WAITING && (
                        <span className="rounded-md bg-[#087F8C]/10 px-2 py-0.5 text-xs font-bold text-[#087F8C]">
                          Next (1st in line)
                        </span>
                      )}
                      {waitPos === 1 && st === QueueStatus.WAITING && (
                        <span className="rounded-md bg-[#173B57]/10 px-2 py-0.5 text-xs font-bold text-[#173B57]">
                          2nd in line
                        </span>
                      )}
                      {appt.emergencyPriority && (
                        <span className="rounded-md bg-[#FDE4E4] px-2 py-0.5 text-xs font-bold text-[#B91C1C]">
                          {strings.emergencyBadge}
                        </span>
                      )}
                      {appt.absentReturnPriority && (
                        <span className="rounded-md bg-[#FFF0D4] px-2 py-0.5 text-xs font-bold text-[#C26A00]">
                          RETURNED
                        </span>
                      )}
                    </div>
                    <QueueStatusChip status={st} strings={strings} />
                  </div>

                  <div>
                    <div className="text-sm font-bold text-[#172B3A]">
                      {strings.name(appt.patientName)}{' '}
                      <span className="text-xs font-normal text-[#526A78]">({appt.bookingSource})</span>
                    </div>
                    <div className="text-xs text-[#526A78]">
                      {appt.villageOrTown} · {appt.mobileNumber} ·{' '}
                      <span className="font-mono-tabular">{appt.bookingRef}</span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <PaymentStatusChip status={appt.paymentStatus} strings={strings} />
                    <div className="flex flex-wrap gap-2">
                      {st === QueueStatus.WAITING && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={async () => {
                            await onStartConsultation(clinic, appt, currentInChamber, activeDoctor);
                            await onNotifyNextPatients(clinic, activeDoctor, appt.id, scopedAppointments);
                          }}
                          className="rounded-lg bg-[#087F8C] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#066974] cursor-pointer whitespace-nowrap shrink-0"
                        >
                          Start
                        </button>
                      )}
                      {st === QueueStatus.IN_CONSULTATION && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void onCompleteConsultation(clinic, appt, activeDoctor)}
                          className="rounded-lg bg-[#0D6E5C] px-3 py-1.5 text-xs font-semibold text-white cursor-pointer whitespace-nowrap shrink-0"
                        >
                          Complete
                        </button>
                      )}
                      {st !== QueueStatus.ABSENT ? (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void onMarkAbsent(clinic, appt, activeDoctor)}
                          className="rounded-lg border border-[#D2E0E6] px-2.5 py-1.5 text-xs font-semibold text-[#C26A00] hover:bg-[#FFF0D4]/40 cursor-pointer whitespace-nowrap shrink-0"
                        >
                          {strings.markAbsent}
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void onMarkAbsentReturned(clinic, appt)}
                          className="inline-flex items-center gap-1 rounded-lg border border-[#D2E0E6] px-2.5 py-1.5 text-xs font-semibold text-[#087F8C] hover:bg-[#F5FAFC] cursor-pointer whitespace-nowrap shrink-0"
                        >
                          <RotateCcw className="h-3.5 w-3.5" />
                          {strings.markReturned}
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void onToggleEmergency(clinic, appt)}
                        className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-semibold cursor-pointer whitespace-nowrap shrink-0 ${
                          appt.emergencyPriority
                            ? 'border-[#B91C1C] bg-[#FDE4E4] text-[#B91C1C]'
                            : 'border-[#D2E0E6] text-[#526A78] hover:border-[#B91C1C]'
                        }`}
                      >
                        <AlertTriangle className="h-3.5 w-3.5" />
                        Emergency
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void onSendManualVoiceAlert(clinic, appt, activeDoctor)}
                        className="inline-flex items-center gap-1 rounded-lg border border-[#D2E0E6] px-2.5 py-1.5 text-xs font-semibold text-[#087F8C] hover:bg-[#F5FAFC] cursor-pointer whitespace-nowrap shrink-0"
                      >
                        <Volume2 className="h-3.5 w-3.5" />
                        Alert
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Today's Live Status */}
      <section className="rounded-2xl border border-[#D2E0E6] bg-white p-5 space-y-3">
        <h3 className="text-sm font-bold text-[#172B3A]">Today&apos;s Live Doctor Status</h3>
        <div className="flex flex-wrap gap-2">
          {[
            DoctorLocationStatus.IN_CLINIC,
            DoctorLocationStatus.AVAILABLE_FOR_BOOKINGS,
            DoctorLocationStatus.OUT_OF_TOWN,
            DoctorLocationStatus.UNAVAILABLE,
            DoctorLocationStatus.ON_LEAVE,
            DoctorLocationStatus.TEMPORARILY_UNAVAILABLE,
          ].map((loc) => (
            <button
              key={loc}
              type="button"
              disabled={isBusy}
              onClick={() => void onUpdateDoctorLocation(clinic, loc, activeDoctor)}
              className={`rounded-lg border px-3 py-1.5 text-xs font-semibold cursor-pointer whitespace-nowrap shrink-0 ${
                locationStatus === loc
                  ? 'border-[#087F8C] bg-[#087F8C] text-white'
                  : 'border-[#D2E0E6] bg-white text-[#172B3A] hover:border-[#087F8C]'
              }`}
            >
              {strings.locationLabel(loc)}
            </button>
          ))}
        </div>
      </section>

      {/* Future Availability Planner */}
      {activeDoctor && (
        <section className="rounded-2xl border border-[#D2E0E6] bg-white p-5 space-y-4">
          <div className="flex items-center gap-2">
            <Calendar className="h-5 w-5 text-[#087F8C]" />
            <div>
              <h3 className="text-base font-bold text-[#172B3A]">
                {strings.futureAvailabilityTitle} ({strings.name(activeDoctor.name)})
              </h3>
              <p className="text-xs text-[#526A78]">
                Date-specific schedules apply only to the chosen date range and never overwrite today&apos;s live status.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="space-y-1">
              <label className="text-xs font-semibold text-[#172B3A]">{strings.startDateLabel}</label>
              <input
                type="date"
                value={planStartDate}
                onChange={(e) => setPlanStartDate(e.target.value)}
                className="w-full rounded-xl border border-[#D2E0E6] px-3 py-2 text-xs font-mono-tabular"
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-semibold text-[#172B3A]">{strings.endDateLabel}</label>
              <input
                type="date"
                value={planEndDate}
                onChange={(e) => setPlanEndDate(e.target.value)}
                className="w-full rounded-xl border border-[#D2E0E6] px-3 py-2 text-xs font-mono-tabular"
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-semibold text-[#172B3A]">{strings.returnDateLabel}</label>
              <input
                type="date"
                value={planReturnDate}
                onChange={(e) => setPlanReturnDate(e.target.value)}
                className="w-full rounded-xl border border-[#D2E0E6] px-3 py-2 text-xs font-mono-tabular"
              />
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            {[
              AvailabilityStatus.AVAILABLE_FOR_BOOKINGS,
              AvailabilityStatus.IN_CLINIC,
              AvailabilityStatus.OUT_OF_TOWN,
              AvailabilityStatus.UNAVAILABLE,
              AvailabilityStatus.ON_LEAVE,
              AvailabilityStatus.TEMPORARILY_UNAVAILABLE,
              AvailabilityStatus.HOSPITAL_CLOSED,
            ].map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setPlanStatus(st)}
                className={`rounded-lg border px-2.5 py-1.5 text-xs font-semibold cursor-pointer whitespace-nowrap shrink-0 ${
                  planStatus === st
                    ? 'border-[#173B57] bg-[#173B57] text-white'
                    : 'border-[#D2E0E6] bg-white text-[#172B3A]'
                }`}
              >
                {strings.availabilityLabel(st)}
              </button>
            ))}
          </div>

          <input
            type="text"
            value={planNote}
            onChange={(e) => setPlanNote(e.target.value.slice(0, 200))}
            placeholder="Note for patients (optional)"
            className="w-full rounded-xl border border-[#D2E0E6] px-3.5 py-2 text-sm"
          />

          <button
            type="button"
            disabled={isBusy}
            onClick={() =>
              void onSaveDoctorAvailabilityPlan(
                clinic,
                activeDoctor,
                planStartDate,
                planEndDate,
                planStatus,
                planReturnDate,
                planNote,
              )
            }
            className="w-full rounded-xl bg-[#087F8C] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#066974] disabled:opacity-50 cursor-pointer whitespace-nowrap shrink-0"
          >
            {strings.saveAvailabilityPlan}
          </button>

          {myAvailabilityPlans.length > 0 && (
            <div className="border-t border-[#D2E0E6] pt-4 space-y-2.5">
              <div className="flex items-center justify-between">
                <h4 className="text-xs font-bold uppercase tracking-wider text-[#526A78]">
                  Saved Schedule Plans ({myAvailabilityPlans.length})
                </h4>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() =>
                    void onResetDoctorAvailabilityPlan(
                      clinic,
                      activeDoctor,
                      myAvailabilityPlans.map((p) => p.dateKey),
                    )
                  }
                  className="inline-flex items-center gap-1 text-xs font-semibold text-[#B91C1C] hover:underline cursor-pointer"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  {strings.resetAvailabilityPlan}
                </button>
              </div>
              {myAvailabilityPlans.map((plan) => (
                <div
                  key={plan.id}
                  className="flex items-center justify-between gap-3 rounded-xl bg-[#F5FAFC] border border-[#D2E0E6] px-3.5 py-2.5"
                >
                  <div className="text-xs">
                    <div className="font-bold text-[#172B3A]">
                      <span className="font-mono-tabular">{plan.dateKey}</span> —{' '}
                      {strings.availabilityLabel(plan.status as AvailabilityStatus)}
                    </div>
                    {plan.returnDate && <div className="text-[#526A78]">Return: {plan.returnDate}</div>}
                    {plan.note && <div className="text-[#526A78]">{plan.note}</div>}
                  </div>
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => void onResetDoctorAvailabilityPlan(clinic, activeDoctor, [plan.dateKey])}
                    className="text-xs font-semibold text-[#B91C1C] hover:underline cursor-pointer shrink-0"
                  >
                    Reset
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* Extend Hours Modal */}
      {extendModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#172B3A]/40 p-4">
          <div className="w-full max-w-md rounded-2xl bg-white border border-[#D2E0E6] p-5 space-y-4">
            <h3 className="text-base font-bold text-[#172B3A]">{strings.extendHours}</h3>
            <input
              type="text"
              value={extendNote}
              onChange={(e) => setExtendNote(e.target.value.slice(0, 120))}
              placeholder="Extended hours note (e.g. Open until 8:30 PM)"
              className="w-full rounded-xl border border-[#D2E0E6] px-3.5 py-2.5 text-sm"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setExtendModalOpen(false)}
                className="rounded-xl border border-[#D2E0E6] px-4 py-2 text-xs font-semibold text-[#526A78] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={async () => {
                  setExtendModalOpen(false);
                  await onUpdateSessionState(
                    clinic,
                    ConsultationStatus.IN_PROGRESS,
                    selectedDateKey,
                    extendNote,
                    activeDoctor,
                  );
                }}
                className="rounded-xl bg-[#087F8C] px-4 py-2 text-xs font-semibold text-white cursor-pointer"
              >
                Save
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
