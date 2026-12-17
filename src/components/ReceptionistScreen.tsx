import React, { useEffect, useMemo, useState } from 'react';
import {
  Appointment,
  AuditLog,
  AvailabilityPlan,
  BookingSource,
  Clinic,
  DoctorAvailabilityPlan,
  DoctorProfile,
  MobileOwnership,
  OverrideType,
  PaymentMethod,
  PaymentStatus,
  QueueStatus,
  getDoctorCode,
  getQueueLabel,
  isPaymentRefundedOrReversed,
  safeBookingSource,
  safePaymentMethod,
  safePaymentStatus,
  safeQueueStatus,
} from '../domain/models';
import {
  computeDailyCollectionSummary,
  evaluateDoctorDateAvailability,
  formatShortDateDisplay,
  isValidDateKey,
  isValidIndianMobile,
  isValidPatientName,
  isValidVillageOrTown,
  normalizeMobile,
  searchAppointments,
  shiftReportMonth,
  upcomingIstDateKeys,
} from '../domain/queueRules';
import { LocalizedStrings } from '../localization/strings';
import {
  buildCollectionCsv,
  printDailyCollectionReport,
  triggerFileDownload,
} from '../utils/pdfExporter';
import {
  EmptyNoClinicCard,
  PaymentStatusChip,
  QueueStatusChip,
  QueueTokenPill,
} from './StatusComponents';
import {
  AlertTriangle,
  ArrowLeftRight,
  Calendar,
  Check,
  CheckCircle2,
  ClipboardCheck,
  Copy,
  Download,
  Printer,
  RotateCcw,
  Search,
  ShieldAlert,
  UserCheck,
  UserPlus,
  UserX,
  X,
} from 'lucide-react';

type ReceptionTab = 'LIVE_DESK' | 'DAILY_REGISTER' | 'COLLECTION' | 'AUDIT_LOG';

const CLOSING_CHECKLIST_TASKS: { id: string; label: string }[] = [
  { id: 'queues', label: 'Review arrivals and queue status for every doctor' },
  { id: 'pending', label: 'Check pending / initiated payment records' },
  { id: 'receipts', label: 'Confirm verified UPI and cash entries match receipts' },
  { id: 'exceptions', label: 'Review refunded, reversed, cancelled, and not-received records' },
  { id: 'audit', label: 'Check Unassigned / Historical entries and audit trail' },
];

export const ReceptionistScreen: React.FC<{
  clinic: Clinic | null;
  currentUserId: string;
  currentUserEmail: string;
  hasReceptionAccess: boolean;
  selectedDateKey: string;
  allStaffAppointments: Appointment[];
  doctorAvailabilityPlans: DoctorAvailabilityPlan[];
  availabilityPlans: AvailabilityPlan[];
  auditLogs: AuditLog[];
  doctors: DoctorProfile[];
  isBusy: boolean;
  strings: LocalizedStrings;
  onSelectDate: (dateKey: string) => void;
  onRegisterWalkIn: (params: {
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
  }) => Promise<void>;
  onVerifyArrivalAndPayment: (params: {
    clinic: Clinic;
    appointment: Appointment;
    arrived: boolean;
    paymentStatus: PaymentStatus;
    paymentMethod: PaymentMethod;
    paidAmountInr: number;
    refundedAmountInr: number;
    paymentReference: string;
  }) => Promise<void>;
  onReassignAppointment: (
    clinic: Clinic,
    appointment: Appointment,
    doctorId: string,
    operatingDate: string,
    reason: string,
  ) => Promise<void>;
  onMarkAbsent: (clinic: Clinic, appointment: Appointment) => Promise<void>;
  onMarkReturned: (clinic: Clinic, appointment: Appointment) => Promise<void>;
  onCloseDailyRegister: (clinic: Clinic, operatingDate: string, appointments: Appointment[]) => Promise<void>;
  onNavigateToAdmin: () => void;
  onNotify: (message: string, isError?: boolean) => void;
}> = ({
  clinic,
  currentUserId,
  currentUserEmail,
  hasReceptionAccess,
  selectedDateKey,
  allStaffAppointments,
  doctorAvailabilityPlans,
  availabilityPlans,
  auditLogs,
  doctors,
  isBusy,
  strings,
  onSelectDate,
  onRegisterWalkIn,
  onVerifyArrivalAndPayment,
  onReassignAppointment,
  onMarkAbsent,
  onMarkReturned,
  onCloseDailyRegister,
  onNavigateToAdmin,
  onNotify,
}) => {
  const [selectedTab, setSelectedTab] = useState<ReceptionTab>('LIVE_DESK');
  const [reportMonthKey, setReportMonthKey] = useState(() => selectedDateKey.slice(0, 7));
  const [searchQuery, setSearchQuery] = useState('');
  const [doctorFilter, setDoctorFilter] = useState<string>('ALL');
  const [showWalkInDialog, setShowWalkInDialog] = useState(false);
  const [showCloseRegisterConfirm, setShowCloseRegisterConfirm] = useState(false);
  const [verifyingAppt, setVerifyingAppt] = useState<Appointment | null>(null);
  const [reassignTarget, setReassignTarget] = useState<Appointment | null>(null);
  const [closingChecklistDone, setClosingChecklistDone] = useState<Set<string>>(new Set());

  useEffect(() => {
    setClosingChecklistDone(new Set());
    setReportMonthKey(selectedDateKey.slice(0, 7));
  }, [selectedDateKey]);

  const activeDoctors = useMemo(() => doctors.filter((d) => d.active && !d.isRemoved), [doctors]);
  const nonRemovedDoctors = useMemo(() => doctors.filter((d) => !d.isRemoved), [doctors]);
  const [walkInDoctorId, setWalkInDoctorId] = useState('');

  useEffect(() => {
    if (doctorFilter !== 'ALL' && doctorFilter !== 'UNASSIGNED' && activeDoctors.some((d) => d.id === doctorFilter)) {
      setWalkInDoctorId(doctorFilter);
    } else if (!activeDoctors.some((d) => d.id === walkInDoctorId)) {
      setWalkInDoctorId(activeDoctors[0]?.id ?? '');
    }
  }, [activeDoctors, doctorFilter, walkInDoctorId]);

  const walkInDoctor = activeDoctors.find((d) => d.id === walkInDoctorId) ?? null;
  const clinicPlansByDate = useMemo(
    () => Object.fromEntries(availabilityPlans.map((p) => [p.dateKey, p])),
    [availabilityPlans],
  );
  const upcomingDates = useMemo(() => upcomingIstDateKeys(7), []);

  const dayAppointmentsAllDoctors = useMemo(
    () => allStaffAppointments.filter((a) => a.operatingDate === selectedDateKey),
    [allStaffAppointments, selectedDateKey],
  );

  const dayAppointments = useMemo(() => {
    if (doctorFilter === 'ALL') return dayAppointmentsAllDoctors;
    if (doctorFilter === 'UNASSIGNED') return dayAppointmentsAllDoctors.filter((a) => !a.doctorId.trim());
    return dayAppointmentsAllDoctors.filter((a) => a.doctorId === doctorFilter);
  }, [dayAppointmentsAllDoctors, doctorFilter]);

  const searchedAppointments = useMemo(
    () => searchAppointments(dayAppointments, searchQuery),
    [dayAppointments, searchQuery],
  );

  const collectionSummary = useMemo(
    () => computeDailyCollectionSummary(dayAppointments, doctors),
    [dayAppointments, doctors],
  );

  const dailyClosure = useMemo(
    () => auditLogs.find((l) => l.action === 'DAILY_REGISTER_CLOSED' && l.targetId === selectedDateKey) ?? null,
    [auditLogs, selectedDateKey],
  );

  if (!clinic) {
    return (
      <div className="mx-auto max-w-xl p-4 sm:p-6">
        <EmptyNoClinicCard strings={strings} onGoToAdmin={onNavigateToAdmin} />
      </div>
    );
  }

  if (!hasReceptionAccess) {
    return (
      <div className="mx-auto max-w-lg p-6">
        <div className="rounded-2xl border border-[#D2E0E6] bg-white p-6 space-y-2">
          <h2 className="text-lg font-bold text-[#172B3A]">Receptionist Access Required</h2>
          <p className="text-sm text-[#526A78]">
            Your account is not authorized as reception staff for {clinic.clinicName}. Ask the clinic administrator
            to add your UID or email under Receptionists.
          </p>
        </div>
      </div>
    );
  }

  const filterLabel =
    doctorFilter === 'ALL'
      ? 'All Doctors'
      : doctorFilter === 'UNASSIGNED'
        ? 'Historical / Unassigned'
        : doctors.find((d) => d.id === doctorFilter)?.name || doctorFilter;

  const activeLiveDeskList = searchedAppointments.filter((a) => {
    const st = safeQueueStatus(a.queueStatus);
    return st !== QueueStatus.COMPLETED && st !== QueueStatus.CANCELLED;
  });

  const previousMonthKey = shiftReportMonth(reportMonthKey, -1);
  const monthAppointments = allStaffAppointments.filter((a) => a.operatingDate.startsWith(reportMonthKey));
  const previousMonthAppointments = allStaffAppointments.filter((a) =>
    a.operatingDate.startsWith(previousMonthKey),
  );
  const currentMonthSummary = computeDailyCollectionSummary(monthAppointments, doctors);
  const previousMonthSummary = computeDailyCollectionSummary(previousMonthAppointments, doctors);

  const handleCopyMonthlySummary = async () => {
    const lines = [
      `${clinic.clinicName} — MONTHLY OPERATIONS SUMMARY`,
      `Reporting month: ${reportMonthKey} (vs ${previousMonthKey})`,
      `Total visits: ${currentMonthSummary.totalAppointments} vs ${previousMonthSummary.totalAppointments}`,
      `Net verified collected: ₹${currentMonthSummary.netVerifiedInr} vs ₹${previousMonthSummary.netVerifiedInr}`,
      `Cash verified: ₹${currentMonthSummary.verifiedCashInr} · UPI verified: ₹${currentMonthSummary.verifiedUpiInr}`,
      `Pending excluded: ₹${currentMonthSummary.pendingExpectedInr} · Refunded/Reversed: ₹${currentMonthSummary.refundedInr}`,
    ].join('\n');
    try {
      await navigator.clipboard.writeText(lines);
      onNotify(`Monthly summary (${reportMonthKey}) copied to clipboard.`);
    } catch {
      triggerFileDownload(`${clinic.clinicName.replace(/\s+/g, '_')}_monthly_${reportMonthKey}.txt`, lines, 'text/plain');
      onNotify(`Downloaded monthly summary (${reportMonthKey}).`);
    }
  };

  return (
    <div className="mx-auto max-w-5xl px-4 py-6 space-y-5">
      {/* Navigation Tabs */}
      <div className="flex flex-wrap items-center gap-2 border-b border-[#D2E0E6] pb-3">
        {(
          [
            { id: 'LIVE_DESK', label: strings.liveDeskTab },
            { id: 'DAILY_REGISTER', label: strings.dailyRegisterTab },
            { id: 'COLLECTION', label: strings.dailyCollectionTab },
            { id: 'AUDIT_LOG', label: strings.auditTrailTab },
          ] as { id: ReceptionTab; label: string }[]
        ).map((tab) => {
          const active = selectedTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setSelectedTab(tab.id)}
              className={`rounded-xl px-4 py-2 text-sm font-semibold whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                active
                  ? 'bg-[#087F8C] text-white'
                  : 'bg-white border border-[#D2E0E6] text-[#172B3A] hover:bg-[#F0F6FA]'
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* Filters & Metrics Header */}
      <section className="rounded-2xl border border-[#D2E0E6] bg-white p-4 sm:p-5 space-y-4">
        <div className="space-y-2">
          <p className="text-xs font-semibold uppercase tracking-wider text-[#526A78]">
            Filter Queue & Reports by Doctor
          </p>
          <div className="flex items-center gap-2 overflow-x-auto pb-1">
            <button
              type="button"
              onClick={() => setDoctorFilter('ALL')}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold whitespace-nowrap shrink-0 border cursor-pointer ${
                doctorFilter === 'ALL'
                  ? 'bg-[#173B57] text-white border-[#173B57]'
                  : 'bg-[#F5FAFC] text-[#172B3A] border-[#D2E0E6] hover:bg-[#EBF4F7]'
              }`}
            >
              All Doctors
            </button>
            {nonRemovedDoctors.map((doc) => (
              <button
                key={doc.id}
                type="button"
                onClick={() => setDoctorFilter(doc.id)}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold whitespace-nowrap shrink-0 border cursor-pointer ${
                  doctorFilter === doc.id
                    ? 'bg-[#173B57] text-white border-[#173B57]'
                    : 'bg-[#F5FAFC] text-[#172B3A] border-[#D2E0E6] hover:bg-[#EBF4F7]'
                }`}
              >
                {getDoctorCode(doc)} {doc.name}
              </button>
            ))}
            <button
              type="button"
              onClick={() => setDoctorFilter('UNASSIGNED')}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold whitespace-nowrap shrink-0 border cursor-pointer ${
                doctorFilter === 'UNASSIGNED'
                  ? 'bg-[#173B57] text-white border-[#173B57]'
                  : 'bg-[#F5FAFC] text-[#172B3A] border-[#D2E0E6] hover:bg-[#EBF4F7]'
              }`}
            >
              Unassigned
            </button>
          </div>
        </div>

        {/* 7-day IST date strip */}
        <div className="flex items-center gap-2 overflow-x-auto pb-1">
          <Calendar className="h-4 w-4 text-[#526A78] shrink-0" />
          {upcomingDates.map((dKey) => {
            const active = dKey === selectedDateKey;
            return (
              <button
                key={dKey}
                type="button"
                onClick={() => onSelectDate(dKey)}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold whitespace-nowrap shrink-0 border cursor-pointer ${
                  active
                    ? 'bg-[#087F8C] text-white border-[#087F8C]'
                    : 'bg-white text-[#172B3A] border-[#D2E0E6] hover:bg-[#F5FAFC]'
                }`}
              >
                {formatShortDateDisplay(dKey)}
              </button>
            );
          })}
        </div>

        {/* 4 Summary Metrics */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <ReceptionMetric label="Total" value={String(dayAppointments.length)} />
          <ReceptionMetric
            label="In Chamber"
            value={String(dayAppointments.filter((a) => safeQueueStatus(a.queueStatus) === QueueStatus.IN_CONSULTATION).length)}
          />
          <ReceptionMetric
            label="Done"
            value={String(dayAppointments.filter((a) => safeQueueStatus(a.queueStatus) === QueueStatus.COMPLETED).length)}
          />
          <ReceptionMetric label="Collected" value={`₹${collectionSummary.netVerifiedInr}`} />
        </div>

        {/* Search & Walk-in bar */}
        {(selectedTab === 'LIVE_DESK' || selectedTab === 'DAILY_REGISTER') && (
          <div className="space-y-2">
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
              <div className="relative flex-1">
                <Search className="h-4 w-4 text-[#526A78] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder={strings.searchPlaceholder}
                  className="w-full rounded-xl border border-[#D2E0E6] bg-[#F5FAFC] pl-9 pr-3 py-2.5 text-sm text-[#172B3A] placeholder:text-[#78909C] focus:border-[#087F8C] focus:bg-white focus:outline-none"
                />
              </div>
              <button
                type="button"
                onClick={() => setShowWalkInDialog(true)}
                disabled={isBusy || !walkInDoctor}
                className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#087F8C] px-4 py-2.5 text-sm font-semibold text-white whitespace-nowrap shrink-0 hover:bg-[#066974] disabled:opacity-50 cursor-pointer"
              >
                <UserPlus className="h-4 w-4" />
                <span>{strings.registerWalkIn}</span>
              </button>
            </div>
            {activeDoctors.length === 0 && (
              <p className="text-xs font-medium text-[#C62828]">
                Add or activate a doctor in Admin to register walk-ins.
              </p>
            )}
          </div>
        )}
      </section>

      {/* TAB 0: LIVE DESK */}
      {selectedTab === 'LIVE_DESK' && (
        <section className="space-y-3">
          {activeLiveDeskList.length === 0 ? (
            <div className="rounded-2xl border border-[#D2E0E6] bg-white p-6 text-sm text-[#526A78]">
              No matching active bookings for {selectedDateKey}. Unassigned / Historical records remain untouched.
            </div>
          ) : (
            activeLiveDeskList.map((appt) => (
              <ReceptionAppointmentCard
                key={appt.id}
                appointment={appt}
                doctorLabel={
                  appt.doctorName.trim() ||
                  doctors.find((d) => d.id === appt.doctorId)?.name ||
                  'Unassigned / Historical'
                }
                isBusy={isBusy}
                strings={strings}
                onVerify={() => setVerifyingAppt(appt)}
                onReassign={
                  appt.doctorId.trim() &&
                  ![QueueStatus.COMPLETED, QueueStatus.CANCELLED, QueueStatus.IN_CONSULTATION].includes(
                    safeQueueStatus(appt.queueStatus),
                  )
                    ? () => setReassignTarget(appt)
                    : null
                }
                onMarkAbsent={() => void onMarkAbsent(clinic, appt)}
                onMarkReturned={() => void onMarkReturned(clinic, appt)}
              />
            ))
          )}
        </section>
      )}

      {/* TAB 1: DAILY REGISTER */}
      {selectedTab === 'DAILY_REGISTER' && (
        <section className="space-y-4">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Reception Closing Checklist */}
            <div className="rounded-2xl border border-[#D2E0E6] bg-white p-4 sm:p-5 space-y-3">
              <h3 className="text-sm font-bold text-[#172B3A]">
                Reception Closing Checklist ({selectedDateKey})
              </h3>
              <div className="space-y-2">
                {CLOSING_CHECKLIST_TASKS.map((task) => {
                  const checked = closingChecklistDone.has(task.id);
                  return (
                    <label
                      key={task.id}
                      className={`flex items-start gap-2.5 text-sm text-[#172B3A] ${
                        dailyClosure ? 'opacity-65' : 'cursor-pointer'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={Boolean(dailyClosure)}
                        onChange={(e) => {
                          setClosingChecklistDone((prev) => {
                            const next = new Set(prev);
                            if (e.target.checked) next.add(task.id);
                            else next.delete(task.id);
                            return next;
                          });
                        }}
                        className="mt-0.5 h-4 w-4 accent-[#087F8C]"
                      />
                      <span>{task.label}</span>
                    </label>
                  );
                })}
              </div>

              {!dailyClosure ? (
                <button
                  type="button"
                  disabled={isBusy || closingChecklistDone.size !== CLOSING_CHECKLIST_TASKS.length}
                  onClick={() => setShowCloseRegisterConfirm(true)}
                  className="w-full rounded-xl bg-[#173B57] px-4 py-2.5 text-sm font-semibold text-white whitespace-nowrap hover:bg-[#102b40] disabled:opacity-45 cursor-pointer"
                >
                  Review & Record Daily Closure
                </button>
              ) : (
                <div className="rounded-xl border border-[#A5D6A7] bg-[#E8F5E9] p-3 space-y-0.5">
                  <p className="text-xs font-bold uppercase tracking-wide text-[#1B5E20]">
                    DAILY REGISTER CLOSED
                  </p>
                  <p className="text-xs text-[#2E7D32]">Recorded by UID {dailyClosure.actorUid}</p>
                </div>
              )}
            </div>

            {/* Monthly Clinic Operations Report */}
            <div className="rounded-2xl border border-[#D2E0E6] bg-white p-4 sm:p-5 space-y-3 flex flex-col justify-between">
              <div className="space-y-3">
                <h3 className="text-sm font-bold text-[#172B3A]">Monthly Clinic Operations Report</h3>
                <div className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => setReportMonthKey((m) => shiftReportMonth(m, -1))}
                    className="rounded-lg border border-[#D2E0E6] px-3 py-1.5 text-xs font-semibold text-[#172B3A] hover:bg-[#F5FAFC] cursor-pointer"
                  >
                    Previous
                  </button>
                  <span className="font-mono-tabular text-base font-bold text-[#173B57]">
                    {reportMonthKey}
                  </span>
                  <button
                    type="button"
                    onClick={() => setReportMonthKey((m) => shiftReportMonth(m, 1))}
                    className="rounded-lg border border-[#D2E0E6] px-3 py-1.5 text-xs font-semibold text-[#172B3A] hover:bg-[#F5FAFC] cursor-pointer"
                  >
                    Next
                  </button>
                </div>
                <div className="rounded-xl bg-[#F5FAFC] border border-[#D2E0E6] p-3 space-y-1 text-sm">
                  <p className="text-[#172B3A]">
                    <span className="font-mono-tabular font-bold">{monthAppointments.length}</span> records vs{' '}
                    <span className="font-mono-tabular font-semibold">{previousMonthAppointments.length}</span> (
                    {previousMonthKey})
                  </p>
                  <p className="font-semibold text-[#087F8C]">
                    Verified collected:{' '}
                    <span className="font-mono-tabular">₹{currentMonthSummary.netVerifiedInr}</span> vs{' '}
                    <span className="font-mono-tabular">₹{previousMonthSummary.netVerifiedInr}</span>
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => void handleCopyMonthlySummary()}
                className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#087F8C] px-4 py-2.5 text-sm font-semibold text-white whitespace-nowrap hover:bg-[#066974] cursor-pointer"
              >
                <Copy className="h-4 w-4" />
                <span>Copy Monthly Summary</span>
              </button>
            </div>
          </div>

          {/* Complete Register Rows */}
          {searchedAppointments.length === 0 ? (
            <div className="rounded-2xl border border-[#D2E0E6] bg-white p-6 text-sm text-[#526A78]">
              No appointments recorded in Daily Register for {selectedDateKey}.
            </div>
          ) : (
            <div className="space-y-3">
              {searchedAppointments.map((appt) => (
                <ReceptionAppointmentCard
                  key={`reg_${appt.id}`}
                  appointment={appt}
                  doctorLabel={
                    appt.doctorName.trim() ||
                    doctors.find((d) => d.id === appt.doctorId)?.name ||
                    'Unassigned / Historical'
                  }
                  isBusy={isBusy}
                  strings={strings}
                  onVerify={() => setVerifyingAppt(appt)}
                  onReassign={null}
                  onMarkAbsent={() => void onMarkAbsent(clinic, appt)}
                  onMarkReturned={() => void onMarkReturned(clinic, appt)}
                />
              ))}
            </div>
          )}
        </section>
      )}

      {/* TAB 2: DAILY COLLECTION */}
      {selectedTab === 'COLLECTION' && (
        <section className="space-y-4">
          <div className="rounded-2xl border border-[#D2E0E6] bg-white p-5 space-y-4">
            <div>
              <h3 className="text-lg font-bold text-[#172B3A]">
                Daily Collection Summary ({selectedDateKey})
              </h3>
              <p className="text-xs text-[#526A78]">Filter: {filterLabel}</p>
            </div>

            <div className="rounded-xl bg-[#E0F2F1] border border-[#B2DFDB] p-4 flex items-center justify-between">
              <span className="text-base font-bold text-[#172B3A]">Net Verified Collected</span>
              <span className="font-mono-tabular text-2xl font-bold text-[#087F8C]">
                ₹{collectionSummary.netVerifiedInr}
              </span>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
              <ReceptionMetric
                label={`Cash (${collectionSummary.verifiedCashCount})`}
                value={`₹${collectionSummary.verifiedCashInr}`}
              />
              <ReceptionMetric
                label={`UPI (${collectionSummary.verifiedUpiCount})`}
                value={`₹${collectionSummary.verifiedUpiInr}`}
              />
              <ReceptionMetric
                label={`Other (${collectionSummary.verifiedOtherCount})`}
                value={`₹${collectionSummary.verifiedOtherInr}`}
              />
              <ReceptionMetric
                label={`Pending (${collectionSummary.pendingCount})`}
                value={`₹${collectionSummary.pendingExpectedInr}`}
              />
              <ReceptionMetric
                label={`Refunded (${collectionSummary.refundedCount})`}
                value={`₹${collectionSummary.refundedInr}`}
              />
              <ReceptionMetric label="Not Received" value={String(collectionSummary.notReceivedCount)} />
            </div>

            <p className="text-xs text-[#526A78]">
              Only VERIFIED payments count toward collected totals. Pending, Initiated, Not Received, Refunded, and
              Reversed amounts are shown separately.
            </p>

            <div className="flex flex-wrap gap-3">
              <button
                type="button"
                disabled={isBusy}
                onClick={() => {
                  const opened = printDailyCollectionReport(
                    clinic,
                    selectedDateKey,
                    filterLabel,
                    collectionSummary,
                    currentUserEmail || currentUserId,
                  );
                  if (!opened) {
                    onNotify('Browser popup was blocked — opened direct print dialog.');
                  }
                }}
                className="inline-flex items-center gap-2 rounded-xl bg-[#087F8C] px-4 py-2.5 text-sm font-semibold text-white whitespace-nowrap shrink-0 hover:bg-[#066974] disabled:opacity-50 cursor-pointer"
              >
                <Printer className="h-4 w-4" />
                <span>{strings.exportPdfBtn}</span>
              </button>
              <button
                type="button"
                disabled={isBusy}
                onClick={() => {
                  const csv = buildCollectionCsv(clinic, selectedDateKey, collectionSummary);
                  const safeName = clinic.clinicName.replace(/[^a-zA-Z0-9]+/g, '_').toLowerCase();
                  triggerFileDownload(`${safeName}_collection_${selectedDateKey}.csv`, csv, 'text/csv;charset=utf-8;');
                  onNotify(`Downloaded CSV report for ${selectedDateKey}.`);
                }}
                className="inline-flex items-center gap-2 rounded-xl border border-[#087F8C] bg-white px-4 py-2.5 text-sm font-semibold text-[#087F8C] whitespace-nowrap shrink-0 hover:bg-[#F0F6FA] disabled:opacity-50 cursor-pointer"
              >
                <Download className="h-4 w-4" />
                <span>{strings.sharePdfBtn}</span>
              </button>
            </div>
          </div>

          {collectionSummary.doctorBreakdowns.length > 0 && (
            <div className="rounded-2xl border border-[#D2E0E6] bg-white p-5 space-y-3">
              <h4 className="text-sm font-bold text-[#172B3A]">Doctor-wise Collection Breakdown</h4>
              <div className="divide-y divide-[#E2E8F0]">
                {collectionSummary.doctorBreakdowns.map((row) => (
                  <div key={row.doctorId} className="py-2.5 space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-sm text-[#172B3A]">{row.doctorName}</span>
                      <span className="font-mono-tabular font-bold text-sm text-[#087F8C]">
                        ₹{row.netCollectedInr}
                      </span>
                    </div>
                    <p className="text-xs text-[#526A78]">
                      Visits {row.totalAppointments} ({row.completedCount} done) · Cash ₹{row.verifiedCashInr} · UPI ₹
                      {row.verifiedUpiInr}
                      {row.refundedInr > 0 ? ` · Refunded ₹${row.refundedInr}` : ''}
                    </p>
                  </div>
                ))}
              </div>
            </div>
          )}

          {collectionSummary.itemizedRecords.length === 0 ? (
            <div className="rounded-2xl border border-[#D2E0E6] bg-white p-6 text-sm text-[#526A78]">
              No itemized records for {selectedDateKey}.
            </div>
          ) : (
            <div className="space-y-2.5">
              {collectionSummary.itemizedRecords.map((appt) => {
                const pStatus = safePaymentStatus(appt.paymentStatus);
                const pMethod = safePaymentMethod(appt.paymentMethod);
                let displayAmt = `Exp ₹${appt.advanceAmountInr}`;
                if (pStatus === PaymentStatus.VERIFIED) {
                  displayAmt = `${pMethod} ₹${appt.paidAmountInr}`;
                } else if (isPaymentRefundedOrReversed(pStatus)) {
                  const ref = appt.refundedAmountInr > 0 ? appt.refundedAmountInr : appt.paidAmountInr;
                  displayAmt = `-₹${ref}`;
                }
                return (
                  <div
                    key={`col_${appt.id}`}
                    className="rounded-xl border border-[#D2E0E6] bg-white p-3.5 flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <p className="font-semibold text-sm text-[#172B3A] truncate">
                        {getQueueLabel(appt)} • {appt.patientName}
                      </p>
                      <p className="text-xs text-[#526A78] truncate">
                        {appt.doctorName || 'Unassigned'} · {safeBookingSource(appt.bookingSource)} · {appt.bookingRef}
                      </p>
                      {appt.paymentReference && (
                        <p className="text-[11px] font-mono-tabular text-[#526A78]">
                          Ref: {appt.paymentReference}
                        </p>
                      )}
                    </div>
                    <div className="flex flex-col items-end gap-1 shrink-0">
                      <PaymentStatusChip status={pStatus} strings={strings} />
                      <span className="font-mono-tabular text-sm font-bold text-[#172B3A]">{displayAmt}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* TAB 3: AUDIT LOG */}
      {selectedTab === 'AUDIT_LOG' && (
        <section className="space-y-2.5">
          {auditLogs.length === 0 ? (
            <div className="rounded-2xl border border-[#D2E0E6] bg-white p-6 text-sm text-[#526A78]">
              Operational overrides, payment verifications, consultation actions, and availability changes will appear
              here.
            </div>
          ) : (
            auditLogs.map((log) => (
              <div key={log.id} className="rounded-xl border border-[#D2E0E6] bg-white p-3.5 space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-[#087F8C] font-mono-tabular">{log.action}</span>
                  <span className="text-[11px] font-semibold text-[#526A78]">{log.actorRole}</span>
                </div>
                <p className="text-sm text-[#172B3A]">{log.details}</p>
              </div>
            ))
          )}
        </section>
      )}

      {/* MODAL: WALK-IN REGISTRATION */}
      {showWalkInDialog && walkInDoctor && (
        <WalkInRegistrationModal
          clinic={clinic}
          activeDoctors={activeDoctors}
          initialDoctorId={walkInDoctor.id}
          dateKey={selectedDateKey}
          doctorAvailabilityPlans={doctorAvailabilityPlans}
          clinicPlansByDate={clinicPlansByDate}
          existingAppointments={dayAppointmentsAllDoctors}
          isBusy={isBusy}
          strings={strings}
          onClose={() => setShowWalkInDialog(false)}
          onSubmit={async (payload) => {
            setWalkInDoctorId(payload.doctorId);
            await onRegisterWalkIn({
              clinic,
              operatingDate: selectedDateKey,
              ...payload,
            });
            setShowWalkInDialog(false);
          }}
        />
      )}

      {/* MODAL: CONFIRM DAILY CLOSURE */}
      {showCloseRegisterConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4">
          <div className="w-full max-w-md rounded-2xl border border-[#D2E0E6] bg-white p-5 space-y-4">
            <h3 className="text-lg font-bold text-[#172B3A]">Confirm Daily Register Closure</h3>
            <div className="space-y-1.5 text-sm text-[#172B3A]">
              <p>Recording clinic-wide close for {selectedDateKey}.</p>
              <p>Appointments: {dayAppointmentsAllDoctors.length}</p>
              <p className="font-semibold">
                Verified received: ₹
                {computeDailyCollectionSummary(dayAppointmentsAllDoctors, doctors).netVerifiedInr}
              </p>
              <p className="text-xs text-[#526A78]">
                This creates an immutable audit entry. It does not change appointments or payments.
              </p>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={isBusy}
                onClick={() => setShowCloseRegisterConfirm(false)}
                className="rounded-xl border border-[#D2E0E6] px-4 py-2 text-sm font-semibold text-[#172B3A] hover:bg-[#F5FAFC] cursor-pointer"
              >
                Go back
              </button>
              <button
                type="button"
                disabled={isBusy}
                onClick={async () => {
                  setShowCloseRegisterConfirm(false);
                  await onCloseDailyRegister(clinic, selectedDateKey, dayAppointmentsAllDoctors);
                }}
                className="rounded-xl bg-[#087F8C] px-4 py-2 text-sm font-semibold text-white hover:bg-[#066974] disabled:opacity-50 cursor-pointer"
              >
                Confirm Closure
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: PAYMENT & ARRIVAL VERIFICATION */}
      {verifyingAppt && (
        <PaymentAndArrivalModal
          appointment={verifyingAppt}
          isBusy={isBusy}
          onClose={() => setVerifyingAppt(null)}
          onSave={async (data) => {
            await onVerifyArrivalAndPayment({
              clinic,
              appointment: verifyingAppt,
              ...data,
            });
            setVerifyingAppt(null);
          }}
        />
      )}

      {/* MODAL: REASSIGN */}
      {reassignTarget && (
        <ReassignAppointmentModal
          appointment={reassignTarget}
          doctors={activeDoctors}
          isBusy={isBusy}
          onClose={() => setReassignTarget(null)}
          onConfirm={async (newDoctorId, newDate, reason) => {
            await onReassignAppointment(clinic, reassignTarget, newDoctorId, newDate, reason);
            setReassignTarget(null);
          }}
        />
      )}
    </div>
  );
};

const ReceptionMetric: React.FC<{ label: string; value: string }> = ({ label, value }) => (
  <div className="rounded-xl border border-[#D2E0E6] bg-[#F5FAFC] px-3 py-2.5 text-center">
    <p className="font-mono-tabular text-lg font-bold text-[#087F8C]">{value}</p>
    <p className="text-[11px] font-medium text-[#526A78] leading-tight mt-0.5">{label}</p>
  </div>
);

const ReceptionAppointmentCard: React.FC<{
  appointment: Appointment;
  doctorLabel: string;
  isBusy: boolean;
  strings: LocalizedStrings;
  onVerify: () => void;
  onReassign: (() => void) | null;
  onMarkAbsent: () => void;
  onMarkReturned: () => void;
}> = ({
  appointment,
  doctorLabel,
  isBusy,
  strings,
  onVerify,
  onReassign,
  onMarkAbsent,
  onMarkReturned,
}) => {
  const status = safeQueueStatus(appointment.queueStatus);
  const payStatus = safePaymentStatus(appointment.paymentStatus);
  const isWalkIn = safeBookingSource(appointment.bookingSource) === BookingSource.WALK_IN;

  return (
    <div className="rounded-2xl border border-[#D2E0E6] bg-white p-4 space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 flex-wrap">
          <QueueTokenPill
            queueLabel={getQueueLabel(appointment)}
            isActive={status === QueueStatus.IN_CONSULTATION}
          />
          <span
            className={`rounded-md px-2 py-0.5 text-[11px] font-bold ${
              isWalkIn ? 'bg-[#FFF3E0] text-[#E65100]' : 'bg-[#E0F2F1] text-[#00695C]'
            }`}
          >
            {isWalkIn ? 'WALK-IN' : 'ONLINE'}
          </span>
          {appointment.arrived && (
            <span className="inline-flex items-center gap-1 text-xs font-bold text-[#2E7D32]">
              <UserCheck className="h-3.5 w-3.5" />
              Arrived
            </span>
          )}
        </div>
        <QueueStatusChip status={status} strings={strings} />
      </div>

      <div>
        <h4 className="text-base font-bold text-[#172B3A]">{appointment.patientName}</h4>
        <p className="text-xs font-semibold text-[#087F8C]">Doctor: {doctorLabel}</p>
        <p className="text-xs text-[#526A78]">
          {appointment.mobileNumber} • {appointment.villageOrTown} •{' '}
          <span className="font-mono-tabular">{appointment.bookingRef}</span>
        </p>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
        <PaymentStatusChip status={payStatus} strings={strings} />
        <span className="font-mono-tabular text-xs font-semibold text-[#172B3A]">
          Paid ₹{appointment.paidAmountInr} / Adv ₹{appointment.advanceAmountInr}
        </span>
      </div>

      {appointment.overrideUsed && (
        <div className="rounded-lg bg-[#FFF8E1] border border-[#FFE082] px-3 py-1.5 text-xs text-[#B26A00]">
          Override [{appointment.overrideType}]: {appointment.overrideReason}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2 pt-1">
        {status !== QueueStatus.CANCELLED && (
          <button
            type="button"
            disabled={isBusy}
            onClick={onVerify}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#087F8C] px-3.5 py-2 text-xs font-semibold text-white whitespace-nowrap shrink-0 hover:bg-[#066974] disabled:opacity-50 cursor-pointer"
          >
            <ClipboardCheck className="h-3.5 w-3.5" />
            <span>{strings.verifyArrivalAndPayment}</span>
          </button>
        )}
        {onReassign && (
          <button
            type="button"
            disabled={isBusy}
            onClick={onReassign}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[#D2E0E6] bg-white px-3 py-2 text-xs font-semibold text-[#172B3A] whitespace-nowrap shrink-0 hover:bg-[#F5FAFC] disabled:opacity-50 cursor-pointer"
          >
            <ArrowLeftRight className="h-3.5 w-3.5" />
            <span>Reassign</span>
          </button>
        )}
        {status === QueueStatus.WAITING && (
          <button
            type="button"
            disabled={isBusy}
            onClick={onMarkAbsent}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[#D2E0E6] bg-white px-3 py-2 text-xs font-semibold text-[#C62828] whitespace-nowrap shrink-0 hover:bg-[#FFF5F5] disabled:opacity-50 cursor-pointer"
          >
            <UserX className="h-3.5 w-3.5" />
            <span>{strings.markAbsent}</span>
          </button>
        )}
        {status === QueueStatus.ABSENT && (
          <button
            type="button"
            disabled={isBusy}
            onClick={onMarkReturned}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[#087F8C] bg-white px-3 py-2 text-xs font-semibold text-[#087F8C] whitespace-nowrap shrink-0 hover:bg-[#F0F6FA] disabled:opacity-50 cursor-pointer"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>{strings.markReturned}</span>
          </button>
        )}
      </div>
    </div>
  );
};

const ReassignAppointmentModal: React.FC<{
  appointment: Appointment;
  doctors: DoctorProfile[];
  isBusy: boolean;
  onClose: () => void;
  onConfirm: (doctorId: string, operatingDate: string, reason: string) => Promise<void>;
}> = ({ appointment, doctors, isBusy, onClose, onConfirm }) => {
  const [targetDoctorId, setTargetDoctorId] = useState(
    () => doctors.find((d) => d.id !== appointment.doctorId)?.id ?? doctors[0]?.id ?? '',
  );
  const [targetDate, setTargetDate] = useState(appointment.operatingDate);
  const [reason, setReason] = useState('');

  const canSubmit =
    !isBusy && targetDoctorId.trim().length > 0 && isValidDateKey(targetDate) && reason.trim().length >= 3;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4">
      <div className="w-full max-w-md rounded-2xl border border-[#D2E0E6] bg-white p-5 space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="text-lg font-bold text-[#172B3A]">Reassign {getQueueLabel(appointment)}</h3>
          <button type="button" onClick={onClose} className="text-[#526A78] hover:text-[#172B3A] cursor-pointer">
            <X className="h-5 w-5" />
          </button>
        </div>

        <p className="text-xs text-[#526A78]">
          Current doctor: {appointment.doctorName || 'Unassigned'}
        </p>

        <div className="space-y-1.5">
          <label className="text-xs font-semibold text-[#172B3A]">Destination Doctor</label>
          <div className="flex flex-wrap gap-1.5">
            {doctors.map((doc) => (
              <button
                key={doc.id}
                type="button"
                onClick={() => setTargetDoctorId(doc.id)}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold border cursor-pointer ${
                  targetDoctorId === doc.id
                    ? 'bg-[#087F8C] text-white border-[#087F8C]'
                    : 'bg-[#F5FAFC] text-[#172B3A] border-[#D2E0E6]'
                }`}
              >
                {doc.name}
              </button>
            ))}
          </div>
        </div>

        <div>
          <label className="block text-xs font-semibold text-[#172B3A] mb-1">
            Destination Date (YYYY-MM-DD)
          </label>
          <input
            type="text"
            value={targetDate}
            onChange={(e) => setTargetDate(e.target.value.replace(/[^0-9-]/g, '').slice(0, 10))}
            className="w-full rounded-xl border border-[#D2E0E6] px-3 py-2 text-sm font-mono-tabular focus:border-[#087F8C] focus:outline-none"
          />
        </div>

        <div>
          <label className="block text-xs font-semibold text-[#172B3A] mb-1">
            Reason (min 3 characters)
          </label>
          <textarea
            rows={2}
            value={reason}
            onChange={(e) => setReason(e.target.value.slice(0, 200))}
            className="w-full rounded-xl border border-[#D2E0E6] px-3 py-2 text-sm focus:border-[#087F8C] focus:outline-none"
          />
        </div>

        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-[#D2E0E6] px-4 py-2 text-sm font-semibold text-[#172B3A] cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={!canSubmit}
            onClick={() => void onConfirm(targetDoctorId, targetDate, reason.trim())}
            className="rounded-xl bg-[#087F8C] px-4 py-2 text-sm font-semibold text-white hover:bg-[#066974] disabled:opacity-45 cursor-pointer"
          >
            Reassign
          </button>
        </div>
      </div>
    </div>
  );
};

const PaymentAndArrivalModal: React.FC<{
  appointment: Appointment;
  isBusy: boolean;
  onClose: () => void;
  onSave: (data: {
    arrived: boolean;
    paymentStatus: PaymentStatus;
    paymentMethod: PaymentMethod;
    paidAmountInr: number;
    refundedAmountInr: number;
    paymentReference: string;
  }) => Promise<void>;
}> = ({ appointment, isBusy, onClose, onSave }) => {
  const [arrived, setArrived] = useState(true);
  const [paymentStatus, setPaymentStatus] = useState<PaymentStatus>(PaymentStatus.VERIFIED);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>(() =>
    safePaymentMethod(appointment.paymentMethod) === PaymentMethod.CASH ? PaymentMethod.CASH : PaymentMethod.UPI,
  );
  const [paidAmountText, setPaidAmountText] = useState(() =>
    String(appointment.paidAmountInr > 0 ? appointment.paidAmountInr : appointment.advanceAmountInr),
  );
  const [refundedAmountText, setRefundedAmountText] = useState(() =>
    String(appointment.refundedAmountInr > 0 ? appointment.refundedAmountInr : appointment.paidAmountInr),
  );
  const [paymentRefText, setPaymentRefText] = useState(appointment.paymentReference);

  const showRefundField = isPaymentRefundedOrReversed(paymentStatus);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4">
      <div className="w-full max-w-md max-h-[90vh] overflow-y-auto rounded-2xl border border-[#D2E0E6] bg-white p-5 space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="text-lg font-bold text-[#172B3A]">
            Verify {getQueueLabel(appointment)} — {appointment.patientName}
          </h3>
          <button type="button" onClick={onClose} className="text-[#526A78] hover:text-[#172B3A] cursor-pointer">
            <X className="h-5 w-5" />
          </button>
        </div>

        <p className="text-xs font-medium text-[#2E7D32]">
          Updates existing token {getQueueLabel(appointment)} ({appointment.bookingRef}).
        </p>

        <label className="flex items-center justify-between rounded-xl border border-[#D2E0E6] bg-[#F5FAFC] px-3.5 py-2.5 cursor-pointer">
          <span className="text-sm font-semibold text-[#172B3A]">Patient Arrived at Clinic</span>
          <input
            type="checkbox"
            checked={arrived}
            onChange={(e) => setArrived(e.target.checked)}
            className="h-4 w-4 accent-[#087F8C]"
          />
        </label>

        <div className="space-y-1.5">
          <label className="text-xs font-semibold text-[#172B3A]">Payment Verification Status</label>
          <div className="flex flex-wrap gap-1.5">
            {[
              PaymentStatus.VERIFIED,
              PaymentStatus.PENDING,
              PaymentStatus.NOT_RECEIVED,
              PaymentStatus.REFUNDED,
              PaymentStatus.REVERSED,
            ].map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setPaymentStatus(st)}
                className={`rounded-lg px-2.5 py-1.5 text-xs font-semibold border cursor-pointer ${
                  paymentStatus === st
                    ? 'bg-[#087F8C] text-white border-[#087F8C]'
                    : 'bg-[#F5FAFC] text-[#172B3A] border-[#D2E0E6]'
                }`}
              >
                {st}
              </button>
            ))}
          </div>
        </div>

        <div className="space-y-1.5">
          <label className="text-xs font-semibold text-[#172B3A]">Payment Mode</label>
          <div className="flex gap-2">
            {[PaymentMethod.UPI, PaymentMethod.CASH, PaymentMethod.NONE].map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setPaymentMethod(m)}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold border cursor-pointer ${
                  paymentMethod === m
                    ? 'bg-[#173B57] text-white border-[#173B57]'
                    : 'bg-[#F5FAFC] text-[#172B3A] border-[#D2E0E6]'
                }`}
              >
                {m}
              </button>
            ))}
          </div>
        </div>

        <div>
          <label className="block text-xs font-semibold text-[#172B3A] mb-1">Amount (INR)</label>
          <input
            type="text"
            inputMode="numeric"
            value={paidAmountText}
            onChange={(e) => setPaidAmountText(e.target.value.replace(/\D/g, '').slice(0, 5))}
            className="w-full rounded-xl border border-[#D2E0E6] px-3 py-2 text-sm font-mono-tabular focus:border-[#087F8C] focus:outline-none"
          />
        </div>

        {showRefundField && (
          <div>
            <label className="block text-xs font-semibold text-[#172B3A] mb-1">
              Refunded / Reversed Amount (INR)
            </label>
            <input
              type="text"
              inputMode="numeric"
              value={refundedAmountText}
              onChange={(e) => setRefundedAmountText(e.target.value.replace(/\D/g, '').slice(0, 5))}
              className="w-full rounded-xl border border-[#D2E0E6] px-3 py-2 text-sm font-mono-tabular focus:border-[#087F8C] focus:outline-none"
            />
          </div>
        )}

        <div>
          <label className="block text-xs font-semibold text-[#172B3A] mb-1">
            UPI Ref / Receipt Note (optional)
          </label>
          <input
            type="text"
            value={paymentRefText}
            onChange={(e) => setPaymentRefText(e.target.value.slice(0, 80))}
            className="w-full rounded-xl border border-[#D2E0E6] px-3 py-2 text-sm focus:border-[#087F8C] focus:outline-none"
          />
        </div>

        <div className="flex justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-[#D2E0E6] px-4 py-2 text-sm font-semibold text-[#172B3A] cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={isBusy}
            onClick={() => {
              const amt = parseInt(paidAmountText, 10) || 0;
              const refundAmt = showRefundField ? parseInt(refundedAmountText, 10) || amt : 0;
              void onSave({
                arrived,
                paymentStatus,
                paymentMethod,
                paidAmountInr: amt,
                refundedAmountInr: refundAmt,
                paymentReference: paymentRefText.trim(),
              });
            }}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#087F8C] px-4 py-2 text-sm font-semibold text-white hover:bg-[#066974] disabled:opacity-50 cursor-pointer"
          >
            <Check className="h-4 w-4" />
            <span>Save Verification</span>
          </button>
        </div>
      </div>
    </div>
  );
};

const WalkInRegistrationModal: React.FC<{
  clinic: Clinic;
  activeDoctors: DoctorProfile[];
  initialDoctorId: string;
  dateKey: string;
  doctorAvailabilityPlans: DoctorAvailabilityPlan[];
  clinicPlansByDate: Record<string, AvailabilityPlan>;
  existingAppointments: Appointment[];
  isBusy: boolean;
  strings: LocalizedStrings;
  onClose: () => void;
  onSubmit: (data: {
    doctorId: string;
    patientName: string;
    mobileNumber: string;
    villageOrTown: string;
    mobileOwnership: MobileOwnership;
    paymentMethod: PaymentMethod;
    paymentVerifiedNow: boolean;
    paidAmountInr: number;
    overrideType: OverrideType;
    overrideReason: string;
  }) => Promise<void>;
}> = ({
  clinic,
  activeDoctors,
  initialDoctorId,
  dateKey,
  doctorAvailabilityPlans,
  clinicPlansByDate,
  existingAppointments,
  isBusy,
  strings,
  onClose,
  onSubmit,
}) => {
  const [chosenDoctorId, setChosenDoctorId] = useState(initialDoctorId);
  const chosenDoctor = activeDoctors.find((d) => d.id === chosenDoctorId) ?? activeDoctors[0] ?? null;

  const chosenDoctorPlans = useMemo(
    () =>
      Object.fromEntries(
        doctorAvailabilityPlans.filter((p) => p.doctorId === chosenDoctorId).map((p) => [p.dateKey, p]),
      ),
    [doctorAvailabilityPlans, chosenDoctorId],
  );

  const chosenDoctorBookedCount = useMemo(
    () =>
      existingAppointments.filter(
        (a) => a.doctorId === chosenDoctorId && safeQueueStatus(a.queueStatus) !== QueueStatus.CANCELLED,
      ).length,
    [existingAppointments, chosenDoctorId],
  );

  const dateEval = useMemo(
    () =>
      evaluateDoctorDateAvailability(
        clinic,
        chosenDoctor,
        dateKey,
        chosenDoctorPlans,
        clinicPlansByDate,
        undefined,
        chosenDoctorBookedCount,
      ),
    [clinic, chosenDoctor, dateKey, chosenDoctorPlans, clinicPlansByDate, chosenDoctorBookedCount],
  );

  const requiredOverride = dateEval.requiredWalkInOverride;
  const needsOverride = requiredOverride !== OverrideType.NONE;

  const [name, setName] = useState('');
  const [mobile, setMobile] = useState('');
  const [village, setVillage] = useState('');
  const [ownership, setOwnership] = useState<MobileOwnership>(MobileOwnership.PATIENT_OWN);
  const [method, setMethod] = useState<PaymentMethod>(PaymentMethod.CASH);
  const [paymentVerified, setPaymentVerified] = useState(true);
  const [amountText, setAmountText] = useState(String(clinic.minAdvanceInr));
  const [overrideConfirmed, setOverrideConfirmed] = useState(false);
  const [overrideReason, setOverrideReason] = useState('');
  const [errorText, setErrorText] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const possibleExistingEntries = useMemo(() => {
    const normalized = normalizeMobile(mobile);
    if (normalized.length !== 10) return [];
    return existingAppointments.filter((a) => normalizeMobile(a.mobileNumber) === normalized).slice(0, 4);
  }, [mobile, existingAppointments]);

  const handleConfirm = async () => {
    if (!chosenDoctor) {
      setErrorText('Select an active doctor.');
      return;
    }
    if (!isValidPatientName(name)) {
      setErrorText('Enter valid patient name (2-80 chars).');
      return;
    }
    if (!isValidIndianMobile(mobile)) {
      setErrorText('Enter valid 10-digit Indian mobile.');
      return;
    }
    if (!isValidVillageOrTown(village)) {
      setErrorText('Enter village or town (2-80 chars).');
      return;
    }
    if (needsOverride && !overrideConfirmed) {
      setErrorText('Explicit operational override authorization required.');
      return;
    }
    if (needsOverride && overrideReason.trim().length < 3) {
      setErrorText('Enter override justification (min 3 characters).');
      return;
    }
    if (submitting) return;
    setSubmitting(true);
    try {
      await onSubmit({
        doctorId: chosenDoctor.id,
        patientName: name.trim(),
        mobileNumber: mobile,
        villageOrTown: village.trim(),
        mobileOwnership: ownership,
        paymentMethod: method,
        paymentVerifiedNow: paymentVerified,
        paidAmountInr: parseInt(amountText, 10) || clinic.minAdvanceInr,
        overrideType: needsOverride ? requiredOverride : OverrideType.NONE,
        overrideReason: needsOverride ? overrideReason.trim() : '',
      });
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : 'Walk-in registration failed.');
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4">
      <div className="w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-2xl border border-[#D2E0E6] bg-white p-5 space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="text-lg font-bold text-[#172B3A]">
            {strings.registerWalkIn} ({dateKey})
          </h3>
          <button type="button" onClick={onClose} className="text-[#526A78] hover:text-[#172B3A] cursor-pointer">
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="space-y-1.5">
          <label className="text-xs font-semibold text-[#172B3A]">Select Doctor</label>
          <div className="flex flex-wrap gap-1.5">
            {activeDoctors.map((doc) => (
              <button
                key={doc.id}
                type="button"
                onClick={() => setChosenDoctorId(doc.id)}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold border cursor-pointer ${
                  chosenDoctorId === doc.id
                    ? 'bg-[#087F8C] text-white border-[#087F8C]'
                    : 'bg-[#F5FAFC] text-[#172B3A] border-[#D2E0E6]'
                }`}
              >
                {doc.name}
              </button>
            ))}
          </div>
        </div>

        <div className="space-y-3">
          <div>
            <label className="block text-xs font-semibold text-[#172B3A] mb-1">
              {strings.patientFullName}
            </label>
            <input
              type="text"
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                setErrorText(null);
              }}
              className="w-full rounded-xl border border-[#D2E0E6] px-3 py-2 text-sm focus:border-[#087F8C] focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-[#172B3A] mb-1">
              {strings.mobileNumberLabel}
            </label>
            <input
              type="tel"
              inputMode="numeric"
              value={mobile}
              onChange={(e) => {
                setMobile(e.target.value.replace(/\D/g, '').slice(0, 10));
                setErrorText(null);
              }}
              className="w-full rounded-xl border border-[#D2E0E6] px-3 py-2 text-sm font-mono-tabular focus:border-[#087F8C] focus:outline-none"
            />
          </div>

          {possibleExistingEntries.length > 0 && (
            <div className="rounded-xl bg-[#FFF8E1] border border-[#FFE082] p-3 space-y-1">
              <p className="text-xs font-bold text-[#B26A00]">Existing entries with this mobile number</p>
              {possibleExistingEntries.map((existing) => (
                <p key={existing.id} className="text-xs text-[#6D4C00]">
                  {existing.patientName} · {getQueueLabel(existing)} · {existing.doctorName || 'Unassigned'}
                </p>
              ))}
            </div>
          )}

          <div>
            <label className="block text-xs font-semibold text-[#172B3A] mb-1">
              {strings.villageTownLabel}
            </label>
            <input
              type="text"
              value={village}
              onChange={(e) => {
                setVillage(e.target.value);
                setErrorText(null);
              }}
              className="w-full rounded-xl border border-[#D2E0E6] px-3 py-2 text-sm focus:border-[#087F8C] focus:outline-none"
            />
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setOwnership(MobileOwnership.PATIENT_OWN)}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold border cursor-pointer ${
                ownership === MobileOwnership.PATIENT_OWN
                  ? 'bg-[#173B57] text-white border-[#173B57]'
                  : 'bg-[#F5FAFC] text-[#172B3A] border-[#D2E0E6]'
              }`}
            >
              {strings.patientsOwnMobile}
            </button>
            <button
              type="button"
              onClick={() => setOwnership(MobileOwnership.FAMILY_MEMBER)}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold border cursor-pointer ${
                ownership === MobileOwnership.FAMILY_MEMBER
                  ? 'bg-[#173B57] text-white border-[#173B57]'
                  : 'bg-[#F5FAFC] text-[#172B3A] border-[#D2E0E6]'
              }`}
            >
              {strings.familyMembersMobile}
            </button>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setMethod(PaymentMethod.CASH)}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold border cursor-pointer ${
                method === PaymentMethod.CASH
                  ? 'bg-[#087F8C] text-white border-[#087F8C]'
                  : 'bg-[#F5FAFC] text-[#172B3A] border-[#D2E0E6]'
              }`}
            >
              Cash
            </button>
            <button
              type="button"
              onClick={() => setMethod(PaymentMethod.UPI)}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold border cursor-pointer ${
                method === PaymentMethod.UPI
                  ? 'bg-[#087F8C] text-white border-[#087F8C]'
                  : 'bg-[#F5FAFC] text-[#172B3A] border-[#D2E0E6]'
              }`}
            >
              UPI
            </button>
          </div>

          <label className="flex items-center justify-between rounded-xl border border-[#D2E0E6] bg-[#F5FAFC] px-3.5 py-2.5 cursor-pointer">
            <span className="text-sm font-semibold text-[#172B3A]">Payment Received Now</span>
            <input
              type="checkbox"
              checked={paymentVerified}
              onChange={(e) => setPaymentVerified(e.target.checked)}
              className="h-4 w-4 accent-[#087F8C]"
            />
          </label>

          {paymentVerified && (
            <div>
              <label className="block text-xs font-semibold text-[#172B3A] mb-1">Amount (INR)</label>
              <input
                type="text"
                inputMode="numeric"
                value={amountText}
                onChange={(e) => setAmountText(e.target.value.replace(/\D/g, '').slice(0, 5))}
                className="w-full rounded-xl border border-[#D2E0E6] px-3 py-2 text-sm font-mono-tabular focus:border-[#087F8C] focus:outline-none"
              />
            </div>
          )}

          {needsOverride && (
            <div className="rounded-xl bg-[#FFF8E1] border border-[#FFE082] p-3.5 space-y-2.5">
              <div className="flex items-center gap-2 text-xs font-bold text-[#B26A00]">
                <ShieldAlert className="h-4 w-4 shrink-0" />
                <span>
                  {strings.overrideRequiredTitle}: {requiredOverride}
                </span>
              </div>
              <label className="flex items-center justify-between text-xs font-semibold text-[#172B3A] cursor-pointer">
                <span>Authorize Operational Override</span>
                <input
                  type="checkbox"
                  checked={overrideConfirmed}
                  onChange={(e) => setOverrideConfirmed(e.target.checked)}
                  className="h-4 w-4 accent-[#B26A00]"
                />
              </label>
              {overrideConfirmed && (
                <input
                  type="text"
                  value={overrideReason}
                  placeholder={strings.overrideReasonHint}
                  onChange={(e) => {
                    setOverrideReason(e.target.value.slice(0, 200));
                    setErrorText(null);
                  }}
                  className="w-full rounded-xl border border-[#FFE082] bg-white px-3 py-2 text-sm focus:border-[#B26A00] focus:outline-none"
                />
              )}
            </div>
          )}

          {errorText && (
            <div className="rounded-xl bg-[#FFEBEE] border border-[#FFCDD2] px-3 py-2 text-xs font-medium text-[#C62828] flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>{errorText}</span>
            </div>
          )}
        </div>

        <div className="flex justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-[#D2E0E6] px-4 py-2 text-sm font-semibold text-[#172B3A] cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={isBusy || submitting}
            onClick={() => void handleConfirm()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#087F8C] px-4 py-2 text-sm font-semibold text-white hover:bg-[#066974] disabled:opacity-50 cursor-pointer"
          >
            <CheckCircle2 className="h-4 w-4" />
            <span>{submitting ? 'Registering…' : 'Issue Doctor Queue Token'}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
