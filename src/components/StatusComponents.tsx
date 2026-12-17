import React from 'react';
import {
  APP_LANGUAGE_LABELS,
  AppLanguage,
  Clinic,
  ConsultationStatus,
  DateAvailabilityEvaluation,
  DoctorProfile,
  PaymentStatus,
  QueueStatus,
  isDoctorLocationBookable,
  safeConsultationStatus,
  safeDoctorLocation,
  safePaymentStatus,
  safeQueueStatus,
} from '../domain/models';
import { LocalizedStrings } from '../localization/strings';
import { Activity, AlertCircle, Building2, CheckCircle2, Clock } from 'lucide-react';

export const LanguageSwitcher: React.FC<{
  selected: AppLanguage;
  onSelect: (lang: AppLanguage) => void;
}> = ({ selected, onSelect }) => {
  const langs = [
    AppLanguage.ENGLISH,
    AppLanguage.KANNADA,
    AppLanguage.HINDI,
    AppLanguage.MARATHI,
  ];
  return (
    <div
      className="inline-flex items-center rounded-lg border border-[#D2E0E6] bg-white p-0.5"
      role="group"
      aria-label="Language"
    >
      {langs.map((lang) => {
        const active = lang === selected;
        return (
          <button
            key={lang}
            type="button"
            onClick={() => onSelect(lang)}
            className={`px-2.5 py-1 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              active
                ? 'bg-[#087F8C] text-white'
                : 'text-[#526A78] hover:text-[#172B3A] hover:bg-[#F5FAFC]'
            }`}
          >
            {APP_LANGUAGE_LABELS[lang]}
          </button>
        );
      })}
    </div>
  );
};

export const BlinkingInTownIndicator: React.FC<{ label?: string }> = ({ label = 'LIVE' }) => (
  <span className="inline-flex items-center gap-1.5 rounded-md bg-[#DDF3DF] px-2 py-0.5 text-[11px] font-bold text-[#1B5E20] whitespace-nowrap shrink-0">
    <span className="relative flex h-2 w-2">
      <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[#1B5E20] opacity-75" />
      <span className="relative inline-flex rounded-full h-2 w-2 bg-[#1B5E20]" />
    </span>
    {label}
  </span>
);

export const QueueTokenPill: React.FC<{
  queueLabel: string;
  isActive?: boolean;
}> = ({ queueLabel, isActive = false }) => (
  <span
    className={`inline-flex items-center justify-center rounded-lg px-2.5 py-1 font-mono-tabular text-sm font-bold whitespace-nowrap shrink-0 ${
      isActive
        ? 'bg-[#0D6E5C] text-white ring-2 ring-[#0D6E5C]/25'
        : 'bg-[#173B57] text-white'
    }`}
  >
    {queueLabel}
  </span>
);

export const QueueStatusChip: React.FC<{
  status: QueueStatus | string;
  strings: LocalizedStrings;
}> = ({ status, strings }) => {
  const s = typeof status === 'string' ? safeQueueStatus(status) : status;
  const styles: Record<QueueStatus, { cls: string; text: string }> = {
    [QueueStatus.WAITING]: { cls: 'bg-[#FFF0D4] text-[#9A5200] border-[#F6D393]', text: strings.statusWaiting },
    [QueueStatus.IN_CONSULTATION]: {
      cls: 'bg-[#CFF5EA] text-[#0D6E5C] border-[#88DEC5]',
      text: strings.statusInConsultation,
    },
    [QueueStatus.COMPLETED]: { cls: 'bg-[#DDF3DF] text-[#1B5E20] border-[#A7DFAC]', text: strings.statusCompleted },
    [QueueStatus.ABSENT]: { cls: 'bg-[#FFF0D4] text-[#C26A00] border-[#F6D393]', text: strings.statusAbsent },
    [QueueStatus.CANCELLED]: { cls: 'bg-[#FDE4E4] text-[#B91C1C] border-[#F5B7B7]', text: strings.statusCancelled },
  };
  const cfg = styles[s];
  return (
    <span
      className={`inline-flex items-center rounded-md border px-2 py-0.5 text-xs font-semibold whitespace-nowrap shrink-0 ${cfg.cls}`}
    >
      {cfg.text}
    </span>
  );
};

export const PaymentStatusChip: React.FC<{
  status: PaymentStatus | string;
  strings: LocalizedStrings;
}> = ({ status, strings }) => {
  const s = typeof status === 'string' ? safePaymentStatus(status) : status;
  const styles: Record<PaymentStatus, { cls: string; text: string }> = {
    [PaymentStatus.PENDING]: { cls: 'bg-[#EAF5F9] text-[#526674] border-[#D2E0E6]', text: strings.payPending },
    [PaymentStatus.INITIATED]: { cls: 'bg-[#FFF0D4] text-[#9A5200] border-[#F6D393]', text: strings.payInitiated },
    [PaymentStatus.VERIFIED]: { cls: 'bg-[#DDF3DF] text-[#1B5E20] border-[#A7DFAC]', text: strings.payVerified },
    [PaymentStatus.NOT_RECEIVED]: { cls: 'bg-[#FDE4E4] text-[#B91C1C] border-[#F5B7B7]', text: strings.payNotReceived },
    [PaymentStatus.REFUNDED]: { cls: 'bg-[#FDE4E4] text-[#B91C1C] border-[#F5B7B7]', text: strings.payRefunded },
    [PaymentStatus.REVERSED]: { cls: 'bg-[#FDE4E4] text-[#B91C1C] border-[#F5B7B7]', text: strings.payReversed },
  };
  const cfg = styles[s];
  return (
    <span
      className={`inline-flex items-center rounded-md border px-2 py-0.5 text-xs font-semibold whitespace-nowrap shrink-0 ${cfg.cls}`}
    >
      {cfg.text}
    </span>
  );
};

export const DoctorLiveStatusCard: React.FC<{
  clinic: Clinic;
  dateEvaluation: DateAvailabilityEvaluation;
  strings: LocalizedStrings;
  doctor?: DoctorProfile | null;
}> = ({ clinic, dateEvaluation, strings, doctor }) => {
  const locStatus = doctor
    ? safeDoctorLocation(doctor.currentLocationStatus)
    : safeDoctorLocation(clinic.doctorLocationStatus);
  const consultStatus = doctor
    ? safeConsultationStatus(doctor.consultationStatus)
    : safeConsultationStatus(clinic.consultationStatus);
  const currentQ = doctor ? doctor.currentQueueNumber : clinic.currentQueueNumber;
  const extendedNote = doctor?.extendedHoursNote?.trim() || clinic.extendedHoursNote?.trim() || '';
  const isAvailableToday = isDoctorLocationBookable(locStatus);

  let consultText = strings.consultationNotStarted;
  if (consultStatus === ConsultationStatus.IN_PROGRESS) {
    consultText =
      currentQ > 0
        ? strings.consultationInProgressWithChamber(currentQ)
        : strings.consultationInProgressNoPatient;
  } else if (consultStatus === ConsultationStatus.PAUSED) {
    consultText = strings.consultationPaused;
  } else if (consultStatus === ConsultationStatus.FINISHED) {
    consultText = strings.consultationFinished;
  }

  return (
    <div className="rounded-xl border border-[#D2E0E6] bg-white p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Activity className="h-4 w-4 text-[#087F8C]" />
          <span className="text-sm font-bold text-[#172B3A]">
            {doctor ? strings.name(doctor.name) : strings.name(clinic.doctorName)}
          </span>
        </div>
        <div className="flex items-center gap-2">
          {isAvailableToday && <BlinkingInTownIndicator />}
          <span
            className={`inline-flex items-center rounded-md px-2.5 py-0.5 text-xs font-semibold whitespace-nowrap shrink-0 ${
              isAvailableToday ? 'bg-[#DDF3DF] text-[#1B5E20]' : 'bg-[#FDE4E4] text-[#B91C1C]'
            }`}
          >
            {strings.locationLabel(locStatus)}
          </span>
        </div>
      </div>

      <div
        className={`flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium ${
          consultStatus === ConsultationStatus.IN_PROGRESS
            ? 'bg-[#CFF5EA]/70 text-[#0D6E5C]'
            : 'bg-[#F5FAFC] text-[#526A78]'
        }`}
      >
        {consultStatus === ConsultationStatus.IN_PROGRESS ? (
          <CheckCircle2 className="h-4 w-4 shrink-0" />
        ) : (
          <Clock className="h-4 w-4 shrink-0" />
        )}
        <span>{consultText}</span>
      </div>

      {extendedNote && (
        <p className="text-xs font-medium text-[#087F8C] bg-[#087F8C]/8 rounded-md px-3 py-1.5">
          {extendedNote}
        </p>
      )}

      {!dateEvaluation.bookableByPatient && (
        <div className="flex items-start gap-2 rounded-lg border border-[#F5B7B7] bg-[#FDE4E4] px-3 py-2 text-xs font-medium text-[#B91C1C]">
          <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
          <div className="space-y-0.5">
            <p>{strings.availabilityLabel(dateEvaluation.status)}</p>
            {dateEvaluation.returnDate && <p>{strings.doctorExpectedBackOn(dateEvaluation.returnDate)}</p>}
            {dateEvaluation.note && <p>{dateEvaluation.note}</p>}
          </div>
        </div>
      )}
    </div>
  );
};

export const EmptyNoClinicCard: React.FC<{
  strings: LocalizedStrings;
  onGoToAdmin: () => void;
}> = ({ strings, onGoToAdmin }) => (
  <div className="mx-auto max-w-lg rounded-2xl border border-[#D2E0E6] bg-white p-6 text-center space-y-4">
    <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-[#087F8C]/10 text-[#087F8C]">
      <Building2 className="h-6 w-6" />
    </div>
    <div className="space-y-1.5">
      <h2 className="text-lg font-bold text-[#172B3A]">{strings.noClinicsYetTitle}</h2>
      <p className="text-sm text-[#526A78]">{strings.noClinicsYetBody}</p>
    </div>
    <button
      type="button"
      onClick={onGoToAdmin}
      className="inline-flex items-center justify-center rounded-xl bg-[#087F8C] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#066974] transition-colors cursor-pointer whitespace-nowrap shrink-0"
    >
      {strings.registerFirstClinicBtn}
    </button>
  </div>
);
