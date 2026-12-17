import React, { useMemo, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import {
  Appointment,
  AvailabilityPlan,
  AvailabilityStatus,
  BookingOutcome,
  Clinic,
  DoctorAvailabilityPlan,
  DoctorProfile,
  MobileOwnership,
  QueueStatus,
  getDoctorNumberLabel,
  getQueueLabel,
  isOwnerDoctor,
  safeQueueStatus,
} from '../domain/models';
import {
  buildUpiPaymentUri,
  evaluateDoctorDateAvailability,
  formatShortDateDisplay,
  isValidIndianMobile,
  isValidPatientName,
  isValidVillageOrTown,
  sortDoctorsWithDoctor1First,
  upcomingIstDateKeys,
} from '../domain/queueRules';
import { LocalizedStrings } from '../localization/strings';
import { playKannadaReadinessAlert } from '../utils/voiceAlert';
import { DoctorLiveStatusCard, EmptyNoClinicCard, PaymentStatusChip, QueueStatusChip, QueueTokenPill } from './StatusComponents';
import {
  CheckCircle2,
  Clock,
  ExternalLink,
  Hospital,
  Mail,
  MessageCircle,
  Phone,
  Plus,
  QrCode,
  User,
  Volume2,
  Wallet,
} from 'lucide-react';

const WEEKDAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export const PatientBookingScreen: React.FC<{
  selectedClinic: Clinic | null;
  doctors: DoctorProfile[];
  selectedDateKey: string;
  doctorAvailabilityPlans: DoctorAvailabilityPlan[];
  availabilityPlans: AvailabilityPlan[];
  myAppointments: Appointment[];
  lastBookingOutcome: BookingOutcome | null;
  isBusy: boolean;
  strings: LocalizedStrings;
  onSelectDate: (dateKey: string) => void;
  onConfirmBooking: (params: {
    clinic: Clinic;
    doctor: DoctorProfile;
    dateKey: string;
    patientName: string;
    mobile: string;
    village: string;
    ownership: MobileOwnership;
    upiOpened: boolean;
  }) => Promise<void>;
  onStartNewFamilyBooking: () => void;
  onMarkUpiInitiated: (clinicId: string, appointmentId: string) => Promise<void>;
  onCancelBooking: (clinicId: string, appointmentId: string) => Promise<void>;
  onNavigateToAdmin: () => void;
}> = ({
  selectedClinic,
  doctors,
  selectedDateKey,
  doctorAvailabilityPlans,
  availabilityPlans,
  myAppointments,
  lastBookingOutcome,
  isBusy,
  strings,
  onSelectDate,
  onConfirmBooking,
  onStartNewFamilyBooking,
  onMarkUpiInitiated,
  onCancelBooking,
  onNavigateToAdmin,
}) => {
  const activeDoctors = useMemo(
    () => sortDoctorsWithDoctor1First(doctors.filter((d) => d.active && !d.isRemoved)),
    [doctors],
  );
  const [selectedDoctorId, setSelectedDoctorId] = useState<string>('');
  const resolvedDoctorId = activeDoctors.some((d) => d.id === selectedDoctorId)
    ? selectedDoctorId
    : activeDoctors[0]?.id ?? '';
  const selectedDoctor = activeDoctors.find((d) => d.id === resolvedDoctorId) ?? null;

  const [patientName, setPatientName] = useState('');
  const [mobileNumber, setMobileNumber] = useState('');
  const [villageOrTown, setVillageOrTown] = useState('');
  const [mobileOwnership, setMobileOwnership] = useState<MobileOwnership>(MobileOwnership.PATIENT_OWN);
  const [upiOpenedForForm, setUpiOpenedForForm] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [upiFeedback, setUpiFeedback] = useState<string | null>(null);
  const [confirmCancelId, setConfirmCancelId] = useState<string | null>(null);

  const upcomingDates = useMemo(() => upcomingIstDateKeys(14), []);
  const clinicPlansByDate = useMemo(
    () => Object.fromEntries(availabilityPlans.map((p) => [p.dateKey, p])),
    [availabilityPlans],
  );
  const selectedDoctorPlansByDate = useMemo(() => {
    if (!selectedDoctor) return {};
    return Object.fromEntries(
      doctorAvailabilityPlans.filter((p) => p.doctorId === selectedDoctor.id).map((p) => [p.dateKey, p]),
    );
  }, [doctorAvailabilityPlans, selectedDoctor]);

  if (!selectedClinic) {
    return (
      <div className="py-8 px-4">
        <EmptyNoClinicCard strings={strings} onGoToAdmin={onNavigateToAdmin} />
      </div>
    );
  }

  const dateEval = evaluateDoctorDateAvailability(
    selectedClinic,
    selectedDoctor,
    selectedDateKey,
    selectedDoctorPlansByDate,
    clinicPlansByDate,
  );

  const upiUri = buildUpiPaymentUri(
    selectedClinic.upiId,
    selectedClinic.upiPayeeName,
    selectedClinic.minAdvanceInr,
    selectedClinic.clinicName,
    selectedDateKey,
  );

  const handleOpenUpi = async (existingApptId?: string) => {
    setUpiOpenedForForm(true);
    if (existingApptId) {
      await onMarkUpiInitiated(selectedClinic.id, existingApptId);
    }
    setUpiFeedback('UPI payment link prepared. Scan the QR code with any UPI app on another phone or tap Pay via UPI App on mobile.');
    window.location.href = upiUri;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    if (!selectedDoctor) {
      setFormError('No active doctor is selected for booking.');
      return;
    }
    if (!dateEval.bookableByPatient) {
      setFormError('Bookings are closed for this doctor on the selected date.');
      return;
    }
    if (!isValidPatientName(patientName)) {
      setFormError('Enter patient full name (2-80 characters).');
      return;
    }
    if (!isValidIndianMobile(mobileNumber)) {
      setFormError('Enter a valid 10-digit Indian mobile number (starting with 6-9).');
      return;
    }
    if (!isValidVillageOrTown(villageOrTown)) {
      setFormError('Enter village, town, or place (2-80 characters).');
      return;
    }

    try {
      await onConfirmBooking({
        clinic: selectedClinic,
        doctor: selectedDoctor,
        dateKey: selectedDateKey,
        patientName: patientName.trim(),
        mobile: mobileNumber,
        village: villageOrTown.trim(),
        ownership: mobileOwnership,
        upiOpened: upiOpenedForForm,
      });
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to confirm booking.');
    }
  };

  const workingDaysLabel = [...selectedClinic.workingDays]
    .sort((a, b) => a - b)
    .map((d) => WEEKDAY_NAMES[d] ?? '')
    .filter(Boolean)
    .join(', ');

  return (
    <div className="mx-auto max-w-3xl space-y-6 pb-12">
      {/* Step 1: Clinic Profile & Doctor Selection */}
      <section className="space-y-3">
        <h2 className="text-xs font-bold uppercase tracking-wider text-[#087F8C]">{strings.step1Clinic}</h2>
        <div className="rounded-2xl border border-[#D2E0E6] bg-white p-5 space-y-4">
          <div className="flex items-start gap-3.5">
            <div className="flex h-14 w-14 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-[#087F8C]/10 text-[#087F8C]">
              {selectedClinic.logoImageData ? (
                <img
                  src={selectedClinic.logoImageData}
                  alt={selectedClinic.clinicName}
                  className="h-full w-full object-cover"
                />
              ) : (
                <Hospital className="h-7 w-7" />
              )}
            </div>
            <div className="min-w-0 flex-1">
              <h3 className="text-lg font-bold text-[#172B3A]">{selectedClinic.clinicName}</h3>
              <p className="text-sm text-[#526A78]">
                {[selectedClinic.address, selectedClinic.townOrCity].filter(Boolean).join(' · ')}
              </p>
            </div>
          </div>

          {(selectedClinic.workingHours || workingDaysLabel) && (
            <div className="flex items-center gap-2 text-xs text-[#526A78]">
              <Clock className="h-4 w-4 text-[#087F8C] shrink-0" />
              <span>{[workingDaysLabel, selectedClinic.workingHours].filter(Boolean).join(' · ')}</span>
            </div>
          )}

          {(selectedClinic.contactNumber || selectedClinic.whatsappNumber || selectedClinic.email) && (
            <div className="flex flex-wrap gap-2">
              {selectedClinic.contactNumber && (
                <a
                  href={`tel:${selectedClinic.contactNumber}`}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#D2E0E6] px-3 py-1.5 text-xs font-semibold text-[#172B3A] hover:bg-[#F5FAFC] whitespace-nowrap shrink-0"
                >
                  <Phone className="h-3.5 w-3.5 text-[#087F8C]" />
                  {selectedClinic.contactNumber}
                </a>
              )}
              {selectedClinic.whatsappNumber && (
                <a
                  href={`https://wa.me/${selectedClinic.whatsappNumber.replace(/\D/g, '')}`}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#D2E0E6] px-3 py-1.5 text-xs font-semibold text-[#1B5E20] hover:bg-[#DDF3DF]/40 whitespace-nowrap shrink-0"
                >
                  <MessageCircle className="h-3.5 w-3.5" />
                  WhatsApp: {selectedClinic.whatsappNumber}
                </a>
              )}
              {selectedClinic.email && (
                <span className="inline-flex items-center gap-1.5 rounded-lg bg-[#F5FAFC] px-3 py-1.5 text-xs text-[#526A78]">
                  <Mail className="h-3.5 w-3.5" />
                  {selectedClinic.email}
                </span>
              )}
            </div>
          )}

          {selectedClinic.clinicInfo && (
            <p className="text-xs text-[#526A78] leading-relaxed border-t border-[#D2E0E6]/60 pt-3">
              {selectedClinic.clinicInfo}
            </p>
          )}
        </div>

        <div className="space-y-2.5">
          <h3 className="text-sm font-bold text-[#172B3A]">Choose Your Doctor</h3>
          {activeDoctors.length === 0 ? (
            <div className="rounded-xl border border-[#F5B7B7] bg-[#FDE4E4] p-4 text-sm text-[#B91C1C]">
              No active doctors are currently open for booking. Please contact reception.
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {activeDoctors.map((doc) => {
                const selected = doc.id === resolvedDoctorId;
                const daysStr = [...doc.workingDays]
                  .sort((a, b) => a - b)
                  .map((d) => WEEKDAY_NAMES[d] ?? '?')
                  .join(', ');
                return (
                  <button
                    key={doc.id}
                    type="button"
                    onClick={() => setSelectedDoctorId(doc.id)}
                    className={`rounded-xl border p-4 text-left transition-all cursor-pointer space-y-2 ${
                      selected
                        ? 'border-[#087F8C] bg-[#087F8C]/5 ring-2 ring-[#087F8C]/20'
                        : 'border-[#D2E0E6] bg-white hover:border-[#087F8C]/60'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-full bg-[#087F8C]/10 text-[#087F8C]">
                          {doc.photoImageData ? (
                            <img src={doc.photoImageData} alt={doc.name} className="h-full w-full object-cover" />
                          ) : (
                            <User className="h-5 w-5" />
                          )}
                        </div>
                        <div className="min-w-0">
                          <div className="text-sm font-bold text-[#172B3A] truncate">{strings.name(doc.name)}</div>
                          <span
                            className={`inline-block font-mono-tabular text-[11px] font-semibold ${
                              isOwnerDoctor(doc) ? 'text-[#087F8C]' : 'text-[#526A78]'
                            }`}
                          >
                            {isOwnerDoctor(doc)
                              ? 'Doctor No. 1 • Primary'
                              : getDoctorNumberLabel(doc)}
                          </span>
                        </div>
                      </div>
                      <input
                        type="radio"
                        checked={selected}
                        onChange={() => setSelectedDoctorId(doc.id)}
                        className="h-4 w-4 accent-[#087F8C]"
                        aria-label={`Select ${doc.name}`}
                      />
                    </div>
                    <p className="text-xs font-medium text-[#173B57]">
                      {[doc.designation, doc.qualification, doc.specialization].filter(Boolean).join(' · ')}
                    </p>
                    <p className="text-[11px] text-[#526A78] font-mono-tabular">
                      {doc.startTime}–{doc.endTime} · {daysStr}
                    </p>
                    {doc.description && (
                      <p className="text-xs text-[#526A78] line-clamp-2">{doc.description}</p>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </section>

      {/* Step 2: Doctor Live Status */}
      <section className="space-y-2.5">
        <h2 className="text-xs font-bold uppercase tracking-wider text-[#087F8C]">{strings.step2DoctorStatus}</h2>
        <DoctorLiveStatusCard
          clinic={selectedClinic}
          dateEvaluation={dateEval}
          strings={strings}
          doctor={selectedDoctor}
        />
      </section>

      {/* Step 3: 14-day Date Picker */}
      <section className="space-y-2.5">
        <h2 className="text-xs font-bold uppercase tracking-wider text-[#087F8C]">{strings.step3ChooseDate}</h2>
        <div className="flex gap-2 overflow-x-auto pb-1.5">
          {upcomingDates.map((dKey) => {
            const evalItem = evaluateDoctorDateAvailability(
              selectedClinic,
              selectedDoctor,
              dKey,
              selectedDoctorPlansByDate,
              clinicPlansByDate,
            );
            const isSelected = dKey === selectedDateKey;
            let statusTag = 'Closed';
            let statusCls = 'text-[#B91C1C]';
            if (evalItem.bookableByPatient) {
              statusTag = 'Open';
              statusCls = 'text-[#1B5E20]';
            } else if (evalItem.status === AvailabilityStatus.OUT_OF_TOWN) {
              statusTag = 'Out';
            } else if (evalItem.status === AvailabilityStatus.ON_LEAVE) {
              statusTag = 'Leave';
            } else if (
              evalItem.status === AvailabilityStatus.UNAVAILABLE ||
              evalItem.status === AvailabilityStatus.TEMPORARILY_UNAVAILABLE
            ) {
              statusTag = 'Unavail';
            } else if (evalItem.status === AvailabilityStatus.HOSPITAL_CLOSED) {
              statusCls = 'text-[#C26A00]';
            }

            return (
              <button
                key={dKey}
                type="button"
                onClick={() => onSelectDate(dKey)}
                className={`flex flex-col items-center rounded-xl border px-3.5 py-2.5 transition-all cursor-pointer shrink-0 ${
                  isSelected
                    ? 'border-[#087F8C] bg-[#087F8C] text-white'
                    : 'border-[#D2E0E6] bg-white text-[#172B3A] hover:border-[#087F8C]'
                }`}
              >
                <span className="text-xs font-semibold whitespace-nowrap">{formatShortDateDisplay(dKey)}</span>
                <span
                  className={`mt-1 text-[11px] font-bold ${isSelected ? 'text-white/90' : statusCls}`}
                >
                  {statusTag}
                </span>
              </button>
            );
          })}
        </div>
      </section>

      {/* Steps 8 & 9: Confirmation Ticket or Booking Form */}
      {lastBookingOutcome ? (
        <section className="rounded-2xl border-2 border-[#087F8C] bg-white p-6 space-y-5">
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-1">
              <div className="inline-flex items-center gap-1.5 text-xs font-bold text-[#1B5E20]">
                <CheckCircle2 className="h-4 w-4" />
                {lastBookingOutcome.reusedExisting
                  ? strings.duplicateReusedNotice
                  : strings.bookingConfirmedBanner}
              </div>
              <h2 className="text-xl font-bold text-[#172B3A]">{strings.step8ConfirmationTitle}</h2>
              <p className="text-sm text-[#526A78]">{strings.showQrAtClinicInstruction}</p>
            </div>
            <QueueTokenPill queueLabel={getQueueLabel(lastBookingOutcome.appointment)} isActive />
          </div>

          <div className="flex flex-col sm:flex-row items-center gap-5 rounded-xl bg-[#F5FAFC] border border-[#D2E0E6] p-4">
            <div className="rounded-xl bg-white p-3 border border-[#D2E0E6] shrink-0">
              <QRCodeSVG value={lastBookingOutcome.appointment.bookingRef} size={136} />
            </div>
            <div className="space-y-2 text-sm w-full">
              <div className="flex justify-between gap-2">
                <span className="text-[#526A78]">{strings.queueNumberLabel}</span>
                <span className="font-mono-tabular font-bold text-[#172B3A]">
                  {getQueueLabel(lastBookingOutcome.appointment)}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-[#526A78]">{strings.bookingRefLabel}</span>
                <span className="font-mono-tabular font-semibold text-[#172B3A]">
                  {lastBookingOutcome.appointment.bookingRef}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-[#526A78]">Doctor</span>
                <span className="font-semibold text-[#172B3A]">
                  {strings.name(lastBookingOutcome.appointment.doctorName)}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-[#526A78]">Date</span>
                <span className="font-mono-tabular text-[#172B3A]">
                  {lastBookingOutcome.appointment.operatingDate}
                </span>
              </div>
              <div className="flex justify-between items-center gap-2 pt-1">
                <span className="text-[#526A78]">{strings.paymentStatusLabel}</span>
                <PaymentStatusChip status={lastBookingOutcome.appointment.paymentStatus} strings={strings} />
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={() => {
              setPatientName('');
              setVillageOrTown('');
              setUpiOpenedForForm(false);
              onStartNewFamilyBooking();
            }}
            className="w-full inline-flex items-center justify-center gap-2 rounded-xl border border-[#087F8C] bg-[#087F8C]/5 px-4 py-2.5 text-sm font-semibold text-[#087F8C] hover:bg-[#087F8C]/10 cursor-pointer whitespace-nowrap shrink-0"
          >
            <Plus className="h-4 w-4" />
            {strings.step9NewFamilyBooking}
          </button>
        </section>
      ) : (
        <form onSubmit={handleSubmit} className="space-y-6">
          {/* Step 4: Patient Details */}
          <section className="space-y-3">
            <h2 className="text-xs font-bold uppercase tracking-wider text-[#087F8C]">{strings.step4PatientDetails}</h2>
            <div className="rounded-2xl border border-[#D2E0E6] bg-white p-5 space-y-4">
              <div className="space-y-1.5">
                <label className="block text-xs font-semibold text-[#172B3A]">{strings.patientFullName}</label>
                <input
                  type="text"
                  value={patientName}
                  onChange={(e) => {
                    setPatientName(e.target.value.slice(0, 80));
                    setFormError(null);
                  }}
                  placeholder="e.g. Suresh Kumar"
                  className="w-full rounded-xl border border-[#D2E0E6] px-3.5 py-2.5 text-sm focus:border-[#087F8C] focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label className="block text-xs font-semibold text-[#172B3A]">{strings.mobileNumberLabel}</label>
                  <input
                    type="tel"
                    inputMode="numeric"
                    value={mobileNumber}
                    onChange={(e) => {
                      setMobileNumber(e.target.value.replace(/\D/g, '').slice(0, 10));
                      setFormError(null);
                    }}
                    placeholder="9845012345"
                    className="w-full rounded-xl border border-[#D2E0E6] px-3.5 py-2.5 text-sm font-mono-tabular focus:border-[#087F8C] focus:outline-none"
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="block text-xs font-semibold text-[#172B3A]">{strings.villageTownLabel}</label>
                  <input
                    type="text"
                    value={villageOrTown}
                    onChange={(e) => {
                      setVillageOrTown(e.target.value.slice(0, 80));
                      setFormError(null);
                    }}
                    placeholder="e.g. Navalur"
                    className="w-full rounded-xl border border-[#D2E0E6] px-3.5 py-2.5 text-sm focus:border-[#087F8C] focus:outline-none"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <span className="block text-xs font-semibold text-[#172B3A]">{strings.mobileOwnershipLabel}</span>
                <div className="flex flex-wrap gap-3">
                  {[
                    { value: MobileOwnership.PATIENT_OWN, label: strings.patientsOwnMobile },
                    { value: MobileOwnership.FAMILY_MEMBER, label: strings.familyMembersMobile },
                  ].map((opt) => (
                    <label
                      key={opt.value}
                      className={`inline-flex items-center gap-2 rounded-xl border px-3.5 py-2 text-xs font-semibold cursor-pointer ${
                        mobileOwnership === opt.value
                          ? 'border-[#087F8C] bg-[#087F8C]/8 text-[#087F8C]'
                          : 'border-[#D2E0E6] text-[#526A78]'
                      }`}
                    >
                      <input
                        type="radio"
                        checked={mobileOwnership === opt.value}
                        onChange={() => setMobileOwnership(opt.value)}
                        className="accent-[#087F8C]"
                      />
                      {opt.label}
                    </label>
                  ))}
                </div>
              </div>
            </div>
          </section>

          {/* Steps 5 & 6: Advance Payment & UPI QR */}
          <section className="space-y-3">
            <h2 className="text-xs font-bold uppercase tracking-wider text-[#087F8C]">
              {strings.step5AdvancePayment} · {strings.step6UpiQrPayment}
            </h2>
            <div className="rounded-2xl border border-[#D2E0E6] bg-white p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[#F5FAFC] px-4 py-3 border border-[#D2E0E6]/70">
                <div className="flex items-center gap-2 text-sm font-semibold text-[#172B3A]">
                  <Wallet className="h-4 w-4 text-[#087F8C]" />
                  {strings.minimumAdvanceLabel}
                </div>
                <span className="font-mono-tabular text-lg font-bold text-[#087F8C]">
                  ₹{selectedClinic.minAdvanceInr}
                </span>
              </div>

              <div className="flex flex-col sm:flex-row items-center gap-5">
                <div className="rounded-xl border border-[#D2E0E6] bg-white p-3 shrink-0">
                  {selectedClinic.upiQrImageData ? (
                    <img
                      src={selectedClinic.upiQrImageData}
                      alt="Clinic UPI QR"
                      className="h-40 w-40 object-contain"
                    />
                  ) : (
                    <QRCodeSVG value={upiUri} size={160} />
                  )}
                </div>

                <div className="space-y-3 flex-1">
                  <div className="space-y-1 text-xs text-[#526A78]">
                    <p className="font-semibold text-[#172B3A] flex items-center gap-1.5">
                      <QrCode className="h-4 w-4 text-[#087F8C]" />
                      {selectedClinic.upiPayeeName || selectedClinic.clinicName}
                    </p>
                    <p className="font-mono-tabular text-[#173B57]">{selectedClinic.upiId}</p>
                    <p>{strings.upiTapInstruction}</p>
                  </div>

                  <button
                    type="button"
                    onClick={() => void handleOpenUpi()}
                    className="inline-flex items-center gap-2 rounded-xl border border-[#087F8C] bg-white px-4 py-2 text-xs font-semibold text-[#087F8C] hover:bg-[#087F8C]/5 cursor-pointer whitespace-nowrap shrink-0"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    {strings.openUpiApp}
                  </button>

                  {upiFeedback && <p className="text-xs text-[#087F8C]">{upiFeedback}</p>}
                  <p className="text-[11px] text-[#526A78] leading-relaxed">{strings.paymentSeparateNotice}</p>
                </div>
              </div>
            </div>
          </section>

          {/* Step 7: Confirm Booking */}
          <section className="space-y-3">
            <h2 className="text-xs font-bold uppercase tracking-wider text-[#087F8C]">{strings.step7ConfirmBooking}</h2>
            {formError && (
              <div className="rounded-xl border border-[#F5B7B7] bg-[#FDE4E4] px-4 py-2.5 text-sm text-[#B91C1C]">
                {formError}
              </div>
            )}
            <button
              type="submit"
              disabled={isBusy || !dateEval.bookableByPatient || !selectedDoctor}
              className="w-full inline-flex items-center justify-center rounded-xl bg-[#087F8C] px-5 py-3.5 text-sm font-bold text-white hover:bg-[#066974] disabled:opacity-50 disabled:cursor-not-allowed transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              {isBusy ? 'Confirming…' : strings.confirmBookingBtn}
            </button>
          </section>
        </form>
      )}

      {/* Step 10: Live Queue & My Bookings */}
      <section className="space-y-3 pt-2">
        <h2 className="text-xs font-bold uppercase tracking-wider text-[#087F8C]">{strings.step10LiveQueue}</h2>
        {myAppointments.length === 0 ? (
          <div className="rounded-2xl border border-[#D2E0E6] bg-white p-5 text-sm text-[#526A78]">
            Your booked appointments and live queue numbers will appear here.
          </div>
        ) : (
          <div className="space-y-3">
            {myAppointments.map((appt) => {
              const st = safeQueueStatus(appt.queueStatus);
              const isInChamber = st === QueueStatus.IN_CONSULTATION;
              const isTurnAlert = appt.voiceAlertPosition === 1 || appt.voiceAlertPosition === 2;
              return (
                <div
                  key={appt.id}
                  className={`rounded-2xl border bg-white p-4 space-y-3 ${
                    isInChamber
                      ? 'border-[#0D6E5C] ring-2 ring-[#0D6E5C]/15'
                      : 'border-[#D2E0E6]'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                      <QueueTokenPill queueLabel={getQueueLabel(appt)} isActive={isInChamber} />
                      <div>
                        <div className="text-sm font-bold text-[#172B3A]">{strings.name(appt.patientName)}</div>
                        <div className="text-xs text-[#526A78]">
                          {strings.name(appt.doctorName || 'Doctor')} ·{' '}
                          <span className="font-mono-tabular">{appt.operatingDate}</span>
                        </div>
                      </div>
                    </div>
                    <QueueStatusChip status={st} strings={strings} />
                  </div>

                  {isTurnAlert && st === QueueStatus.WAITING && (
                    <div className="flex items-center justify-between gap-2 rounded-xl bg-[#CFF5EA]/60 border border-[#88DEC5] px-3 py-2 text-xs text-[#0D6E5C]">
                      <span className="font-semibold">
                        {appt.voiceAlertPosition === 1 ? 'Next in line! ' : '2nd in line! '}
                        ನಿಮ್ಮ ಸರದಿ ಬಂದಿದೆ, ದಯವಿಟ್ಟು ಸಿದ್ಧರಾಗಿ.
                      </span>
                      <button
                        type="button"
                        onClick={() => playKannadaReadinessAlert()}
                        className="inline-flex items-center gap-1 rounded-md bg-white px-2 py-1 text-[11px] font-bold text-[#0D6E5C] cursor-pointer whitespace-nowrap shrink-0"
                      >
                        <Volume2 className="h-3.5 w-3.5" />
                        Play Alert
                      </button>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <PaymentStatusChip status={appt.paymentStatus} strings={strings} />
                    <span className="font-mono-tabular text-xs text-[#526A78]">Ref: {appt.bookingRef}</span>
                  </div>

                  {st === QueueStatus.WAITING && (
                    <div className="flex flex-wrap gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => void handleOpenUpi(appt.id)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-[#D2E0E6] px-3 py-1.5 text-xs font-semibold text-[#087F8C] hover:bg-[#F5FAFC] cursor-pointer whitespace-nowrap shrink-0"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                        {strings.openUpiApp}
                      </button>
                      {confirmCancelId === appt.id ? (
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={async () => {
                              await onCancelBooking(selectedClinic.id, appt.id);
                              setConfirmCancelId(null);
                            }}
                            className="rounded-lg bg-[#B91C1C] px-3 py-1.5 text-xs font-semibold text-white cursor-pointer whitespace-nowrap shrink-0"
                          >
                            Confirm Cancel
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmCancelId(null)}
                            className="rounded-lg border border-[#D2E0E6] px-3 py-1.5 text-xs font-semibold text-[#526A78] cursor-pointer whitespace-nowrap shrink-0"
                          >
                            Keep
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmCancelId(appt.id)}
                          className="rounded-lg border border-[#F5B7B7] px-3 py-1.5 text-xs font-semibold text-[#B91C1C] hover:bg-[#FDE4E4]/50 cursor-pointer whitespace-nowrap shrink-0"
                        >
                          Cancel Booking
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
};
