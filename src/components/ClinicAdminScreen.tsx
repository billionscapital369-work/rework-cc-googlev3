import React, { useEffect, useMemo, useRef, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import {
  Appointment,
  AvailabilityStatus,
  Clinic,
  ConsultationStatus,
  DoctorAvailabilityPlan,
  DoctorLocationStatus,
  DoctorProfile,
  DriveRestoreValidation,
  PatientProfileRecord,
  QueueStatus,
  ReceptionistProfile,
  VoiceAlertLogRecord,
  getDoctorCode,
  getDoctorNumberLabel,
  getQueueLabel,
  getReceptionistCode,
  isOwnerDoctor,
  safeAvailabilityStatus,
  safeDoctorLocation,
  safeQueueStatus,
} from '../domain/models';
import { LicenceDisplayState } from '../domain/licenseEvaluator';
import {
  generateNextDoctorId,
  generateNextReceptionistId,
  sortDoctorsWithDoctor1First,
  todayIstDateKey,
  upcomingIstDateKeys,
} from '../domain/queueRules';
import { LocalizedStrings } from '../localization/strings';
import { CreateClinicInput, UpdateClinicInput } from '../services/clinicRepository';
import { isCloudflareBackendEnabled } from '../services/backendConfig';
import { FIRESTORE_DB_ID, FIREBASE_PROJECT_ID, isFirebaseConfigured } from '../services/firebaseClient';
import { encodeImageFileToDataUrl } from '../utils/imageHelper';
import {
  buildClinicBackupJson,
  buildPatientDirectoryCsv,
  triggerFileDownload,
  validateClinicBackupJson,
} from '../utils/pdfExporter';
import { DEFAULT_KANNADA_ANNOUNCEMENT, playKannadaReadinessAlert } from '../utils/voiceAlert';
import {
  Building2,
  Calendar,
  Check,
  Copy,
  Download,
  Folder,
  Megaphone,
  MessageSquare,
  Plus,
  Printer,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldCheck,
  Stethoscope,
  Trash2,
  Upload,
  Users,
  Volume2,
  X,
} from 'lucide-react';

type AdminTab = 'PROFILE' | 'DOCTORS' | 'DOCTOR_STATUS' | 'RECEPTION' | 'OUTREACH';

const WEEKDAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const SHORT_DAY_LETTERS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];

export const ClinicAdminScreen: React.FC<{
  selectedClinic: Clinic | null;
  currentUserId: string;
  currentUserEmail: string;
  hasAdminAccess: boolean;
  isLocalMode: boolean;
  isBusy: boolean;
  strings: LocalizedStrings;
  licenceDisplay: LicenceDisplayState;
  doctors: DoctorProfile[];
  doctorAvailabilityPlans: DoctorAvailabilityPlan[];
  receptionists: ReceptionistProfile[];
  appointments: Appointment[];
  patientDirectory: PatientProfileRecord[];
  voiceAlertLogs: VoiceAlertLogRecord[];
  onRefreshLicence: () => void;
  onCreateClinic: (input: CreateClinicInput) => Promise<void>;
  onUpdateClinic: (input: UpdateClinicInput) => Promise<void>;
  onSaveDoctor: (clinicId: string, doctor: DoctorProfile) => Promise<void>;
  onSetDoctorActive: (clinicId: string, doctorId: string, active: boolean) => Promise<void>;
  onRemoveDoctor: (clinicId: string, doctorId: string) => Promise<void>;
  onUpdateDoctorLocation: (
    clinic: Clinic,
    status: DoctorLocationStatus,
    doctor: DoctorProfile,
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
  onSaveReceptionist: (clinicId: string, rec: ReceptionistProfile) => Promise<void>;
  onSetReceptionistActive: (clinicId: string, receptionistId: string, active: boolean) => Promise<void>;
  onReassignAppointment: (
    clinic: Clinic,
    appt: Appointment,
    doctorId: string,
    dateKey: string,
    reason: string,
  ) => Promise<void>;
  onUpdateOutreachSettings: (
    clinicId: string,
    patch: Partial<
      Pick<
        Clinic,
        'driveLastBackupAt' | 'whatsappEnabled' | 'whatsappApiKey' | 'voiceAlertsEnabled' | 'autoBackupEnabled'
      >
    >,
  ) => Promise<void>;
  onSendCampaign: (
    clinic: Clinic,
    type: string,
    title: string,
    message: string,
    targetVillage: string,
    recipientCount: number,
  ) => Promise<void>;
  onRestoreBackupJson: (clinic: Clinic, rawJson: string) => Promise<void>;
  onResetLocalDemo?: () => void;
  onNotify: (msg: string, isError?: boolean) => void;
}> = ({
  selectedClinic,
  currentUserId,
  currentUserEmail,
  hasAdminAccess,
  isLocalMode,
  isBusy,
  strings,
  licenceDisplay,
  doctors,
  doctorAvailabilityPlans,
  receptionists,
  appointments,
  patientDirectory,
  voiceAlertLogs,
  onRefreshLicence,
  onCreateClinic,
  onUpdateClinic,
  onSaveDoctor,
  onSetDoctorActive,
  onRemoveDoctor,
  onUpdateDoctorLocation,
  onSaveDoctorAvailabilityPlan,
  onResetDoctorAvailabilityPlan,
  onSaveReceptionist,
  onSetReceptionistActive,
  onReassignAppointment,
  onUpdateOutreachSettings,
  onSendCampaign,
  onRestoreBackupJson,
  onResetLocalDemo,
  onNotify,
}) => {
  const [adminTab, setAdminTab] = useState<AdminTab>('PROFILE');
  const [forceCreateMode, setForceCreateMode] = useState(false);
  const [reassignTarget, setReassignTarget] = useState<Appointment | null>(null);

  const createNewMode = selectedClinic === null || forceCreateMode;
  const canEditSelected = createNewMode || hasAdminAccess;

  useEffect(() => {
    setForceCreateMode(false);
  }, [selectedClinic?.id]);

  return (
    <div className="mx-auto max-w-5xl px-4 py-6 space-y-5">
      {/* Admin Top Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-[#172B3A]">
            {createNewMode ? 'First-Time Clinic Setup' : strings.clinicSettingsTitle}
          </h2>
          <p className="text-xs text-[#526A78]">
            {selectedClinic
              ? `Managing ${selectedClinic.clinicName} (${selectedClinic.townOrCity})`
              : 'Configure clinic profile, primary doctor DR001, and UPI details.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {selectedClinic && (
            <button
              type="button"
              onClick={() => setForceCreateMode((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#D2E0E6] bg-white px-3.5 py-2 text-xs font-semibold text-[#172B3A] whitespace-nowrap shrink-0 hover:bg-[#F5FAFC] cursor-pointer"
            >
              {forceCreateMode ? (
                <>
                  <X className="h-3.5 w-3.5" />
                  <span>Back to {selectedClinic.clinicName}</span>
                </>
              ) : (
                <>
                  <Plus className="h-3.5 w-3.5" />
                  <span>New Clinic</span>
                </>
              )}
            </button>
          )}
          {isLocalMode && onResetLocalDemo && (
            <button
              type="button"
              onClick={onResetLocalDemo}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#D2E0E6] bg-white px-3.5 py-2 text-xs font-semibold text-[#526A78] whitespace-nowrap shrink-0 hover:text-[#172B3A] hover:bg-[#F5FAFC] cursor-pointer"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>Reset Sandbox Data</span>
            </button>
          )}
        </div>
      </div>

      {/* Section Tabs */}
      {!createNewMode && selectedClinic && (
        <div className="flex flex-wrap items-center gap-2 border-b border-[#D2E0E6] pb-3">
          {(
            [
              { id: 'PROFILE', label: 'Profile', icon: <Building2 className="h-4 w-4" /> },
              {
                id: 'DOCTORS',
                label: `Doctors (${doctors.filter((d) => !d.isRemoved).length})`,
                icon: <Stethoscope className="h-4 w-4" />,
              },
              { id: 'DOCTOR_STATUS', label: 'Doctor Status', icon: <Calendar className="h-4 w-4" /> },
              {
                id: 'RECEPTION',
                label: `Reception (${receptionists.length})`,
                icon: <Users className="h-4 w-4" />,
              },
              { id: 'OUTREACH', label: 'Outreach & Backup', icon: <Megaphone className="h-4 w-4" /> },
            ] as { id: AdminTab; label: string; icon: React.ReactNode }[]
          ).map((t) => {
            const active = adminTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setAdminTab(t.id)}
                className={`inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-sm font-semibold whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                  active
                    ? 'bg-[#087F8C] text-white'
                    : 'bg-white border border-[#D2E0E6] text-[#172B3A] hover:bg-[#F0F6FA]'
                }`}
              >
                {t.icon}
                <span>{t.label}</span>
              </button>
            );
          })}
        </div>
      )}

      {/* TAB 0: PROFILE & SETUP */}
      {(createNewMode || adminTab === 'PROFILE') && (
        <div className="space-y-5">
          <AdminLicenceCard licenceDisplay={licenceDisplay} onRefreshLicence={onRefreshLicence} />

          <ClinicProfileAndSetupCard
            selectedClinic={createNewMode ? null : selectedClinic}
            currentUserEmail={currentUserEmail}
            createNewMode={createNewMode}
            canEditSelected={canEditSelected}
            isBusy={isBusy}
            strings={strings}
            onCreateClinic={async (input) => {
              await onCreateClinic(input);
              setForceCreateMode(false);
            }}
            onUpdateClinic={onUpdateClinic}
            onNotify={onNotify}
          />

          {!createNewMode && selectedClinic && (
            <PatientPortalShareCard clinic={selectedClinic} onNotify={onNotify} />
          )}

          <AdminDiagnosticsCard
            currentUserId={currentUserId}
            currentUserEmail={currentUserEmail}
            isLocalMode={isLocalMode}
            onNotify={onNotify}
          />
        </div>
      )}

      {/* TAB 1: DOCTORS */}
      {!createNewMode && selectedClinic && adminTab === 'DOCTORS' && (
        <div className="space-y-5">
          <AdminDoctorsSectionCard
            selectedClinic={selectedClinic}
            doctors={doctors}
            appointments={appointments}
            canEditSelected={canEditSelected}
            isBusy={isBusy}
            onSaveDoctor={(doc) => onSaveDoctor(selectedClinic.id, doc)}
            onSetDoctorActive={(docId, active) => onSetDoctorActive(selectedClinic.id, docId, active)}
            onRemoveDoctor={(docId) => onRemoveDoctor(selectedClinic.id, docId)}
            onNotify={onNotify}
          />

          <AdminQueueMonitorCard
            clinicId={selectedClinic.id}
            doctors={doctors}
            appointments={appointments}
            canEditSelected={canEditSelected}
            isBusy={isBusy}
            onRequestReassign={(appt) => setReassignTarget(appt)}
          />
        </div>
      )}

      {/* TAB 2: DOCTOR STATUS & FUTURE AVAILABILITY */}
      {!createNewMode && selectedClinic && adminTab === 'DOCTOR_STATUS' && (
        <AdminDoctorStatusSectionCard
          selectedClinic={selectedClinic}
          doctors={doctors}
          doctorAvailabilityPlans={doctorAvailabilityPlans}
          canEditSelected={canEditSelected}
          isBusy={isBusy}
          strings={strings}
          onUpdateDoctorLocation={onUpdateDoctorLocation}
          onSaveDoctorAvailabilityPlan={onSaveDoctorAvailabilityPlan}
          onResetDoctorAvailabilityPlan={onResetDoctorAvailabilityPlan}
        />
      )}

      {/* TAB 3: RECEPTIONISTS */}
      {!createNewMode && selectedClinic && adminTab === 'RECEPTION' && (
        <AdminReceptionistsSectionCard
          selectedClinic={selectedClinic}
          receptionists={receptionists}
          canEditSelected={canEditSelected}
          isBusy={isBusy}
          onSaveReceptionist={(rec) => onSaveReceptionist(selectedClinic.id, rec)}
          onSetReceptionistActive={(recId, active) =>
            onSetReceptionistActive(selectedClinic.id, recId, active)
          }
          onSyncUidOverrides={async (extraDoctors, extraReceptionists) => {
            await onUpdateClinic({
              clinicId: selectedClinic.id,
              ownerUid: selectedClinic.ownerUid,
              clinicName: selectedClinic.clinicName,
              townOrCity: selectedClinic.townOrCity,
              doctorName: selectedClinic.doctorName,
              doctorSpecialization: selectedClinic.doctorSpecialization,
              upiId: selectedClinic.upiId,
              upiPayeeName: selectedClinic.upiPayeeName,
              upiQrImageData: selectedClinic.upiQrImageData,
              logoImageData: selectedClinic.logoImageData,
              address: selectedClinic.address,
              contactNumber: selectedClinic.contactNumber,
              whatsappNumber: selectedClinic.whatsappNumber,
              email: selectedClinic.email,
              workingDays: selectedClinic.workingDays,
              workingHours: selectedClinic.workingHours,
              clinicInfo: selectedClinic.clinicInfo,
              minAdvanceInr: selectedClinic.minAdvanceInr,
              dailyCapacity: selectedClinic.dailyCapacity,
              sundayClosed: selectedClinic.sundayClosed,
              extraStaffUids: [...extraDoctors, ...extraReceptionists],
              extraDoctorUids: extraDoctors,
              extraReceptionistUids: extraReceptionists,
            });
          }}
        />
      )}

      {/* TAB 4: OUTREACH & BACKUP */}
      {!createNewMode && selectedClinic && adminTab === 'OUTREACH' && (
        <AdminOutreachAndBackupSection
          selectedClinic={selectedClinic}
          appointments={appointments}
          patientDirectoryRecords={patientDirectory}
          voiceAlertLogs={voiceAlertLogs}
          canEditSelected={canEditSelected}
          isBusy={isBusy}
          onUpdateOutreachSettings={(patch) => onUpdateOutreachSettings(selectedClinic.id, patch)}
          onSendCampaign={(type, title, message, targetVillage, count) =>
            onSendCampaign(selectedClinic, type, title, message, targetVillage, count)
          }
          onRestoreBackupJson={(rawJson) => onRestoreBackupJson(selectedClinic, rawJson)}
          onNotify={onNotify}
        />
      )}

      {/* ADMIN REASSIGN MODAL */}
      {reassignTarget && selectedClinic && (
        <AdminReassignModal
          target={reassignTarget}
          doctors={doctors}
          canEditSelected={canEditSelected}
          isBusy={isBusy}
          onClose={() => setReassignTarget(null)}
          onConfirm={async (appt, docId, dateKey, reason) => {
            await onReassignAppointment(selectedClinic, appt, docId, dateKey, reason);
            setReassignTarget(null);
          }}
        />
      )}
    </div>
  );
};

// --- SECTION COMPONENTS ---

const AdminLicenceCard: React.FC<{
  licenceDisplay: LicenceDisplayState;
  onRefreshLicence: () => void;
}> = ({ licenceDisplay, onRefreshLicence }) => (
  <div className="rounded-2xl border border-[#D2E0E6] bg-white p-5 space-y-2.5">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="text-base font-bold text-[#172B3A]">ClinicQueue Licence</h3>
      <span
        className={`rounded-lg px-2.5 py-1 text-xs font-bold ${
          licenceDisplay.showExpiryReminder
            ? 'bg-[#FFEBEE] text-[#C62828]'
            : 'bg-[#E0F2F1] text-[#087F8C]'
        }`}
      >
        {licenceDisplay.badgeTitle}
      </span>
    </div>
    <p className="text-sm text-[#172B3A]">Licence type: {licenceDisplay.typeLabel}</p>
    {!licenceDisplay.isLifetime && (
      <div className="space-y-1 text-sm">
        <p className="text-[#172B3A]">
          Expires: {licenceDisplay.expiryDisplay || 'Not provided by licence service'}
        </p>
        {licenceDisplay.daysRemaining !== null && (
          <p
            className={`font-bold ${
              licenceDisplay.daysRemaining <= 15 ? 'text-[#C62828]' : 'text-[#087F8C]'
            }`}
          >
            Days remaining: {licenceDisplay.daysRemaining}
          </p>
        )}
      </div>
    )}
    <button
      type="button"
      onClick={onRefreshLicence}
      className="inline-flex items-center gap-1.5 rounded-xl border border-[#D2E0E6] px-3.5 py-2 text-xs font-semibold text-[#172B3A] hover:bg-[#F5FAFC] cursor-pointer"
    >
      <RefreshCw className="h-3.5 w-3.5" />
      <span>Refresh Licence Status</span>
    </button>
  </div>
);

const ClinicProfileAndSetupCard: React.FC<{
  selectedClinic: Clinic | null;
  currentUserEmail: string;
  createNewMode: boolean;
  canEditSelected: boolean;
  isBusy: boolean;
  strings: LocalizedStrings;
  onCreateClinic: (input: CreateClinicInput) => Promise<void>;
  onUpdateClinic: (input: UpdateClinicInput) => Promise<void>;
  onNotify: (msg: string, isError?: boolean) => void;
}> = ({
  selectedClinic,
  currentUserEmail,
  createNewMode,
  canEditSelected,
  isBusy,
  strings,
  onCreateClinic,
  onUpdateClinic,
  onNotify,
}) => {
  const [clinicName, setClinicName] = useState('');
  const [townOrCity, setTownOrCity] = useState('');
  const [address, setAddress] = useState('');
  const [contactNumber, setContactNumber] = useState('');
  const [whatsappNumber, setWhatsappNumber] = useState('');
  const [clinicEmail, setClinicEmail] = useState('');
  const [workingDays, setWorkingDays] = useState<number[]>([1, 2, 3, 4, 5, 6]);
  const [workingHours, setWorkingHours] = useState('09:00 AM - 07:00 PM');
  const [clinicInfo, setClinicInfo] = useState('');
  const [logoImageData, setLogoImageData] = useState('');
  const [doctorName, setDoctorName] = useState('');
  const [specialization, setSpecialization] = useState('');
  const [firstDoctorDesignation, setFirstDoctorDesignation] = useState('Chief Consultant');
  const [firstDoctorQualification, setFirstDoctorQualification] = useState('');
  const [upiId, setUpiId] = useState('');
  const [upiPayeeName, setUpiPayeeName] = useState('');
  const [upiQrImageData, setUpiQrImageData] = useState('');
  const [minAdvanceText, setMinAdvanceText] = useState('100');
  const [capacityText, setCapacityText] = useState('40');
  const [sundayClosed, setSundayClosed] = useState(true);

  useEffect(() => {
    if (createNewMode || !selectedClinic) {
      setClinicName('');
      setTownOrCity('');
      setAddress('');
      setContactNumber('');
      setWhatsappNumber('');
      setClinicEmail(currentUserEmail);
      setWorkingDays([1, 2, 3, 4, 5, 6]);
      setWorkingHours('09:00 AM - 07:00 PM');
      setClinicInfo('');
      setLogoImageData('');
      setDoctorName('');
      setSpecialization('');
      setFirstDoctorDesignation('Chief Consultant');
      setFirstDoctorQualification('');
      setUpiId('');
      setUpiPayeeName('');
      setUpiQrImageData('');
      setMinAdvanceText('100');
      setCapacityText('40');
      setSundayClosed(true);
    } else {
      setClinicName(selectedClinic.clinicName);
      setTownOrCity(selectedClinic.townOrCity);
      setAddress(selectedClinic.address);
      setContactNumber(selectedClinic.contactNumber);
      setWhatsappNumber(selectedClinic.whatsappNumber);
      setClinicEmail(selectedClinic.email);
      setWorkingDays(selectedClinic.workingDays.length > 0 ? selectedClinic.workingDays : [1, 2, 3, 4, 5, 6]);
      setWorkingHours(selectedClinic.workingHours || '09:00 AM - 07:00 PM');
      setClinicInfo(selectedClinic.clinicInfo);
      setLogoImageData(selectedClinic.logoImageData);
      setDoctorName(selectedClinic.doctorName);
      setSpecialization(selectedClinic.doctorSpecialization);
      setUpiId(selectedClinic.upiId);
      setUpiPayeeName(selectedClinic.upiPayeeName);
      setUpiQrImageData(selectedClinic.upiQrImageData);
      setMinAdvanceText(String(selectedClinic.minAdvanceInr || 100));
      setCapacityText(String(selectedClinic.dailyCapacity || 40));
      setSundayClosed(selectedClinic.sundayClosed);
    }
  }, [selectedClinic, createNewMode, currentUserEmail]);

  const validClinicInputs =
    clinicName.trim().length >= 2 &&
    townOrCity.trim().length >= 2 &&
    doctorName.trim().length >= 2 &&
    specialization.trim().length >= 2 &&
    upiId.includes('@');

  const handleImageUpload = async (
    file: File | undefined,
    setter: (data: string) => void,
    maxDim: number,
  ) => {
    if (!file) return;
    try {
      const encoded = await encodeImageFileToDataUrl(file, maxDim, 400_000);
      setter(encoded);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to encode image.', true);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const advance = Math.max(0, parseInt(minAdvanceText, 10) || 100);
    const cap = Math.max(1, Math.min(500, parseInt(capacityText, 10) || 40));
    const sortedDays = [...workingDays].sort((a, b) => a - b);
    const finalDays = sortedDays.length > 0 ? sortedDays : [1, 2, 3, 4, 5, 6];

    if (createNewMode) {
      await onCreateClinic({
        clinicName,
        townOrCity,
        doctorName,
        doctorSpecialization: specialization,
        upiId,
        upiPayeeName,
        upiQrImageData,
        logoImageData,
        address,
        contactNumber,
        whatsappNumber,
        email: clinicEmail,
        workingDays: finalDays,
        workingHours,
        clinicInfo,
        minAdvanceInr: advance,
        dailyCapacity: cap,
        sundayClosed,
        doctorDesignation: firstDoctorDesignation,
        doctorQualification: firstDoctorQualification,
        linkOwnerAsDoctor: true,
      });
    } else if (selectedClinic && canEditSelected) {
      const docs = selectedClinic.doctorUids.filter((u) => u !== selectedClinic.ownerUid);
      const recs = selectedClinic.receptionistUids.filter((u) => u !== selectedClinic.ownerUid);
      await onUpdateClinic({
        clinicId: selectedClinic.id,
        ownerUid: selectedClinic.ownerUid,
        clinicName,
        townOrCity,
        doctorName,
        doctorSpecialization: specialization,
        upiId,
        upiPayeeName,
        upiQrImageData,
        logoImageData,
        address,
        contactNumber,
        whatsappNumber,
        email: clinicEmail,
        workingDays: finalDays,
        workingHours,
        clinicInfo,
        minAdvanceInr: advance,
        dailyCapacity: cap,
        sundayClosed,
        extraStaffUids: [...docs, ...recs],
        extraDoctorUids: docs,
        extraReceptionistUids: recs,
      });
    }
  };

  return (
    <form onSubmit={(e) => void handleSubmit(e)} className="rounded-2xl border border-[#D2E0E6] bg-white p-5 space-y-5">
      <div>
        <h3 className="text-lg font-bold text-[#172B3A]">
          {createNewMode ? 'First-Time Clinic Setup' : strings.clinicSettingsTitle}
        </h3>
        <p className="text-xs text-[#526A78] mt-0.5">
          {createNewMode
            ? 'Set up your clinic once. Your clinic branding, contacts, UPI payment QR, and first doctor will appear across Patient, Doctor, and Reception portals.'
            : 'Update your clinic profile, logo, working schedule, and UPI collection settings.'}
        </p>
      </div>

      {/* Logo Upload */}
      <div className="flex items-center gap-4">
        <div className="h-16 w-16 rounded-xl bg-[#E0F2F1] border border-[#D2E0E6] overflow-hidden flex items-center justify-center shrink-0">
          {logoImageData ? (
            <img src={logoImageData} alt="Clinic logo" className="h-full w-full object-cover" />
          ) : (
            <Building2 className="h-7 w-7 text-[#087F8C]" />
          )}
        </div>
        <div className="space-y-1.5">
          <p className="text-sm font-semibold text-[#172B3A]">Clinic Logo</p>
          <div className="flex items-center gap-2">
            <label className="inline-flex items-center gap-1.5 rounded-xl border border-[#D2E0E6] px-3 py-1.5 text-xs font-semibold text-[#172B3A] hover:bg-[#F5FAFC] cursor-pointer">
              <Upload className="h-3.5 w-3.5" />
              <span>{logoImageData ? 'Replace Logo' : 'Upload Logo'}</span>
              <input
                type="file"
                accept="image/*"
                disabled={!canEditSelected || isBusy}
                onChange={(e) => void handleImageUpload(e.target.files?.[0], setLogoImageData, 512)}
                className="sr-only"
              />
            </label>
            {logoImageData && (
              <button
                type="button"
                disabled={!canEditSelected || isBusy}
                onClick={() => setLogoImageData('')}
                className="text-xs font-semibold text-[#C62828] hover:underline cursor-pointer"
              >
                Remove
              </button>
            )}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
        <div>
          <label className="block text-xs font-semibold text-[#172B3A] mb-1">Hospital / Clinic Name *</label>
          <input
            type="text"
            value={clinicName}
            disabled={!canEditSelected}
            onChange={(e) => setClinicName(e.target.value.slice(0, 100))}
            className="w-full rounded-xl border border-[#D2E0E6] px-3 py-2 text-sm focus:border-[#087F8C] focus:outline-none"
          />
        </div>
        <div>
          <label className="block text-xs font-semibold text-[#172B3A] mb-1">Town / City / Village *</label>
          <input
            type="text"
            value={townOrCity}
            disabled={!canEditSelected}
            onChange={(e) => setTownOrCity(e.target.value.slice(0, 80))}
            className="w-full rounded-xl border border-[#D2E0E6] px-3 py-2 text-sm focus:border-[#087F8C] focus:outline-none"
          />
        </div>
      </div>

      <div>
        <label className="block text-xs font-semibold text-[#172B3A] mb-1">Full Clinic Address</label>
        <textarea
          rows={2}
          value={address}
          disabled={!canEditSelected}
          onChange={(e) => setAddress(e.target.value.slice(0, 240))}
          className="w-full rounded-xl border border-[#D2E0E6] px-3 py-2 text-sm focus:border-[#087F8C] focus:outline-none"
        />
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
        <div>
          <label className="block text-xs font-semibold text-[#172B3A] mb-1">Contact Phone</label>
          <input
            type="text"
            value={contactNumber}
            disabled={!canEditSelected}
            onChange={(e) => setContactNumber(e.target.value.slice(0, 24))}
            className="w-full rounded-xl border border-[#D2E0E6] px-3 py-2 text-sm focus:border-[#087F8C] focus:outline-none"
          />
        </div>
        <div>
          <label className="block text-xs font-semibold text-[#172B3A] mb-1">WhatsApp Number</label>
          <input
            type="text"
            value={whatsappNumber}
            disabled={!canEditSelected}
            onChange={(e) => setWhatsappNumber(e.target.value.slice(0, 24))}
            className="w-full rounded-xl border border-[#D2E0E6] px-3 py-2 text-sm focus:border-[#087F8C] focus:outline-none"
          />
        </div>
        <div>
          <label className="block text-xs font-semibold text-[#172B3A] mb-1">Clinic Email</label>
          <input
            type="email"
            value={clinicEmail}
            disabled={!canEditSelected}
            onChange={(e) => setClinicEmail(e.target.value.trim().slice(0, 120))}
            className="w-full rounded-xl border border-[#D2E0E6] px-3 py-2 text-sm focus:border-[#087F8C] focus:outline-none"
          />
        </div>
      </div>

      {/* Working Days */}
      <div className="space-y-2">
        <label className="block text-xs font-semibold text-[#172B3A]">Clinic Working Days</label>
        <div className="flex flex-wrap gap-1.5">
          {WEEKDAY_LABELS.map((label, day) => {
            const active = workingDays.includes(day);
            return (
              <button
                key={label}
                type="button"
                disabled={!canEditSelected || isBusy}
                onClick={() => {
                  const next = active ? workingDays.filter((d) => d !== day) : [...workingDays, day];
                  setWorkingDays(next);
                  if (day === 0) setSundayClosed(!next.includes(0));
                }}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold border cursor-pointer ${
                  active
                    ? 'bg-[#087F8C] text-white border-[#087F8C]'
                    : 'bg-[#F5FAFC] text-[#172B3A] border-[#D2E0E6]'
                }`}
              >
                {label}
              </button>
            );
          })}
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
        <div>
          <label className="block text-xs font-semibold text-[#172B3A] mb-1">
            General Working Hours (e.g. 09:00 AM - 07:00 PM)
          </label>
          <input
            type="text"
            value={workingHours}
            disabled={!canEditSelected}
            onChange={(e) => setWorkingHours(e.target.value.slice(0, 80))}
            className="w-full rounded-xl border border-[#D2E0E6] px-3 py-2 text-sm focus:border-[#087F8C] focus:outline-none"
          />
        </div>
        <div>
          <label className="block text-xs font-semibold text-[#172B3A] mb-1">
            Clinic Information (shown to patients)
          </label>
          <input
            type="text"
            value={clinicInfo}
            disabled={!canEditSelected}
            onChange={(e) => setClinicInfo(e.target.value.slice(0, 400))}
            className="w-full rounded-xl border border-[#D2E0E6] px-3 py-2 text-sm focus:border-[#087F8C] focus:outline-none"
          />
        </div>
      </div>

      {/* Primary Doctor DR001 */}
      <div className="border-t border-[#E2E8F0] pt-4 space-y-3">
        <div className="flex items-center gap-2">
          <span className="rounded-md bg-[#173B57] px-2 py-0.5 text-[11px] font-bold text-white font-mono-tabular">
            Doctor No. 1
          </span>
          <span className="text-sm font-bold text-[#172B3A]">Clinic Owner & Primary Doctor (DR001)</span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
          <div>
            <label className="block text-xs font-semibold text-[#172B3A] mb-1">Consulting Doctor Name *</label>
            <input
              type="text"
              value={doctorName}
              disabled={!canEditSelected}
              onChange={(e) => setDoctorName(e.target.value.slice(0, 80))}
              className="w-full rounded-xl border border-[#D2E0E6] px-3 py-2 text-sm focus:border-[#087F8C] focus:outline-none"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-[#172B3A] mb-1">Speciality *</label>
            <input
              type="text"
              value={specialization}
              disabled={!canEditSelected}
              onChange={(e) => setSpecialization(e.target.value.slice(0, 80))}
              className="w-full rounded-xl border border-[#D2E0E6] px-3 py-2 text-sm focus:border-[#087F8C] focus:outline-none"
            />
          </div>
          {createNewMode && (
            <>
              <div>
                <label className="block text-xs font-semibold text-[#172B3A] mb-1">Designation</label>
                <input
                  type="text"
                  value={firstDoctorDesignation}
                  onChange={(e) => setFirstDoctorDesignation(e.target.value.slice(0, 80))}
                  className="w-full rounded-xl border border-[#D2E0E6] px-3 py-2 text-sm focus:border-[#087F8C] focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#172B3A] mb-1">
                  Qualification (e.g. MBBS, MD)
                </label>
                <input
                  type="text"
                  value={firstDoctorQualification}
                  onChange={(e) => setFirstDoctorQualification(e.target.value.slice(0, 80))}
                  className="w-full rounded-xl border border-[#D2E0E6] px-3 py-2 text-sm focus:border-[#087F8C] focus:outline-none"
                />
              </div>
            </>
          )}
        </div>
      </div>

      {/* UPI & Queue Defaults */}
      <div className="border-t border-[#E2E8F0] pt-4 space-y-3.5">
        <h4 className="text-sm font-bold text-[#172B3A]">UPI Payment & Queue Defaults</h4>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
          <div>
            <label className="block text-xs font-semibold text-[#172B3A] mb-1">
              Clinic UPI ID * (e.g. clinic@upi)
            </label>
            <input
              type="text"
              value={upiId}
              disabled={!canEditSelected}
              onChange={(e) => setUpiId(e.target.value.trim().slice(0, 100))}
              className="w-full rounded-xl border border-[#D2E0E6] px-3 py-2 text-sm font-mono-tabular focus:border-[#087F8C] focus:outline-none"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-[#172B3A] mb-1">UPI Payee Display Name</label>
            <input
              type="text"
              value={upiPayeeName}
              disabled={!canEditSelected}
              onChange={(e) => setUpiPayeeName(e.target.value.slice(0, 80))}
              className="w-full rounded-xl border border-[#D2E0E6] px-3 py-2 text-sm focus:border-[#087F8C] focus:outline-none"
            />
          </div>
        </div>

        {/* Uploaded UPI QR */}
        <div className="space-y-2">
          <p className="text-xs font-semibold text-[#172B3A]">Patient UPI Payment QR Image (optional)</p>
          {upiQrImageData ? (
            <img
              src={upiQrImageData}
              alt="Clinic UPI payment QR"
              className="h-40 w-40 rounded-xl border border-[#D2E0E6] object-contain bg-white p-1"
            />
          ) : (
            <p className="text-xs text-[#526A78]">
              No custom QR image uploaded — dynamic UPI QR is automatically generated from your UPI ID.
            </p>
          )}
          <div className="flex items-center gap-2">
            <label className="inline-flex items-center gap-1.5 rounded-xl border border-[#D2E0E6] px-3 py-1.5 text-xs font-semibold text-[#172B3A] hover:bg-[#F5FAFC] cursor-pointer">
              <Upload className="h-3.5 w-3.5" />
              <span>{upiQrImageData ? 'Replace QR Image' : 'Upload QR Image'}</span>
              <input
                type="file"
                accept="image/*"
                disabled={!canEditSelected || isBusy}
                onChange={(e) => void handleImageUpload(e.target.files?.[0], setUpiQrImageData, 480)}
                className="sr-only"
              />
            </label>
            {upiQrImageData && (
              <button
                type="button"
                disabled={!canEditSelected || isBusy}
                onClick={() => setUpiQrImageData('')}
                className="text-xs font-semibold text-[#C62828] hover:underline cursor-pointer"
              >
                Remove
              </button>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
          <div>
            <label className="block text-xs font-semibold text-[#172B3A] mb-1">Min Advance (INR)</label>
            <input
              type="text"
              inputMode="numeric"
              value={minAdvanceText}
              disabled={!canEditSelected}
              onChange={(e) => setMinAdvanceText(e.target.value.replace(/\D/g, '').slice(0, 5))}
              className="w-full rounded-xl border border-[#D2E0E6] px-3 py-2 text-sm font-mono-tabular focus:border-[#087F8C] focus:outline-none"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-[#172B3A] mb-1">Daily Capacity</label>
            <input
              type="text"
              inputMode="numeric"
              value={capacityText}
              disabled={!canEditSelected}
              onChange={(e) => setCapacityText(e.target.value.replace(/\D/g, '').slice(0, 3))}
              className="w-full rounded-xl border border-[#D2E0E6] px-3 py-2 text-sm font-mono-tabular focus:border-[#087F8C] focus:outline-none"
            />
          </div>
        </div>

        <label className="flex items-center justify-between rounded-xl border border-[#D2E0E6] bg-[#F5FAFC] px-3.5 py-2.5 cursor-pointer">
          <span className="text-sm font-semibold text-[#172B3A]">Closed on Sundays by default</span>
          <input
            type="checkbox"
            checked={sundayClosed}
            disabled={!canEditSelected || isBusy}
            onChange={(e) => {
              const closed = e.target.checked;
              setSundayClosed(closed);
              setWorkingDays((prev) =>
                closed ? prev.filter((d) => d !== 0) : Array.from(new Set([...prev, 0])).sort((a, b) => a - b),
              );
            }}
            className="h-4 w-4 accent-[#087F8C]"
          />
        </label>
      </div>

      <button
        type="submit"
        disabled={isBusy || !canEditSelected || !validClinicInputs}
        className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#087F8C] px-4 py-3 text-sm font-bold text-white hover:bg-[#066974] disabled:opacity-45 cursor-pointer"
      >
        <Save className="h-4 w-4" />
        <span>{createNewMode ? strings.createClinicBtn : strings.saveClinicBtn}</span>
      </button>
    </form>
  );
};

const PatientPortalShareCard: React.FC<{
  clinic: Clinic;
  onNotify: (msg: string, isError?: boolean) => void;
}> = ({ clinic, onNotify }) => {
  const portalUrl = typeof window !== 'undefined' ? window.location.origin : 'https://gen-lang-client-0473210133.web.app';

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(portalUrl);
      onNotify('Patient booking portal link copied.');
    } catch {
      onNotify(portalUrl);
    }
  };

  return (
    <div className="rounded-2xl border border-[#D2E0E6] bg-white p-5 flex flex-col items-center text-center space-y-3">
      <h3 className="text-base font-bold text-[#172B3A]">Patient Booking Link & QR Code</h3>
      <p className="text-xs text-[#526A78] max-w-md">
        Display this QR at {clinic.clinicName} so patients can open the Patient Booking Portal and see live queues.
      </p>
      <div className="rounded-xl border border-[#D2E0E6] bg-white p-3">
        <QRCodeSVG value={portalUrl} size={180} level="H" />
      </div>
      <p className="font-mono-tabular text-xs text-[#526A78] break-all">{portalUrl}</p>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => void handleCopy()}
          className="inline-flex items-center gap-1.5 rounded-xl bg-[#087F8C] px-4 py-2 text-xs font-semibold text-white hover:bg-[#066974] cursor-pointer"
        >
          <Copy className="h-3.5 w-3.5" />
          <span>Copy Link</span>
        </button>
        <button
          type="button"
          onClick={() => window.print()}
          className="inline-flex items-center gap-1.5 rounded-xl border border-[#D2E0E6] bg-white px-4 py-2 text-xs font-semibold text-[#172B3A] hover:bg-[#F5FAFC] cursor-pointer"
        >
          <Printer className="h-3.5 w-3.5" />
          <span>Print Poster</span>
        </button>
      </div>
    </div>
  );
};

const AdminDiagnosticsCard: React.FC<{
  currentUserId: string;
  currentUserEmail: string;
  isLocalMode: boolean;
  onNotify: (msg: string, isError?: boolean) => void;
}> = ({ currentUserId, currentUserEmail, isLocalMode, onNotify }) => (
  <div className="rounded-2xl border border-[#D2E0E6] bg-[#F5FAFC] p-4 space-y-2">
    <h4 className="text-sm font-bold text-[#172B3A]">Account & Environment</h4>
    <p className="text-xs text-[#526A78]">Signed in: {currentUserEmail}</p>
    <div className="flex items-center justify-between gap-2">
      <p className="font-mono-tabular text-xs text-[#172B3A] truncate">Admin UID: {currentUserId}</p>
      <button
        type="button"
        onClick={async () => {
          await navigator.clipboard.writeText(currentUserId);
          onNotify('Admin UID copied.');
        }}
        className="inline-flex items-center gap-1 rounded-lg border border-[#D2E0E6] bg-white px-2.5 py-1 text-xs font-semibold text-[#172B3A] shrink-0 cursor-pointer"
      >
        <Copy className="h-3 w-3" />
        <span>Copy</span>
      </button>
    </div>
    <div className="rounded-xl bg-white border border-[#D2E0E6] p-3 text-xs font-mono-tabular text-[#526A78] space-y-0.5">
      <p>
        Runtime: ClinicQueue Web SPA •{' '}
        {isLocalMode
          ? 'Local Clinic Workspace'
          : isCloudflareBackendEnabled()
            ? 'Cloudflare Workers + D1 + Durable Objects'
            : 'Firebase Live Sync'}
      </p>
      {isCloudflareBackendEnabled() && !isLocalMode ? (
        <p>Backend Mode: Cloudflare Free (Master Licence Gated)</p>
      ) : (
        <>
          <p>Firebase Project: {isFirebaseConfigured ? FIREBASE_PROJECT_ID : 'Local Sandbox Mode'}</p>
          <p>Firestore DB: {FIRESTORE_DB_ID}</p>
        </>
      )}
    </div>
  </div>
);

const AdminDoctorsSectionCard: React.FC<{
  selectedClinic: Clinic;
  doctors: DoctorProfile[];
  appointments: Appointment[];
  canEditSelected: boolean;
  isBusy: boolean;
  onSaveDoctor: (doctor: DoctorProfile) => Promise<void>;
  onSetDoctorActive: (doctorId: string, active: boolean) => Promise<void>;
  onRemoveDoctor: (doctorId: string) => Promise<void>;
  onNotify: (msg: string, isError?: boolean) => void;
}> = ({
  selectedClinic,
  doctors,
  appointments,
  canEditSelected,
  isBusy,
  onSaveDoctor,
  onSetDoctorActive,
  onRemoveDoctor,
  onNotify,
}) => {
  const [editingDoctorId, setEditingDoctorId] = useState('');
  const [docName, setDocName] = useState('');
  const [docDesignation, setDocDesignation] = useState('Consultant');
  const [docSpec, setDocSpec] = useState('');
  const [docQual, setDocQual] = useState('');
  const [docContact, setDocContact] = useState('');
  const [docEmail, setDocEmail] = useState('');
  const [docUid, setDocUid] = useState('');
  const [docDesc, setDocDesc] = useState('');
  const [docPhotoData, setDocPhotoData] = useState('');
  const [docDays, setDocDays] = useState<number[]>([1, 2, 3, 4, 5, 6]);
  const [docStart, setDocStart] = useState('09:00');
  const [docEnd, setDocEnd] = useState('17:00');
  const [doctorPendingRemoval, setDoctorPendingRemoval] = useState<DoctorProfile | null>(null);

  const sortedDoctors = useMemo(() => sortDoctorsWithDoctor1First(doctors), [doctors]);
  const ownerDoctor = sortedDoctors.find((d) => isOwnerDoctor(d)) ?? null;
  const otherDoctors = sortedDoctors.filter((d) => !isOwnerDoctor(d) && !d.isRemoved);
  const removedDoctors = sortedDoctors.filter((d) => d.isRemoved);

  const populateForm = (doc: DoctorProfile) => {
    setEditingDoctorId(doc.id);
    setDocName(doc.name);
    setDocDesignation(doc.designation || 'Consultant');
    setDocSpec(doc.specialization);
    setDocQual(doc.qualification);
    setDocContact(doc.contactNumber);
    setDocEmail(doc.email);
    setDocUid(doc.uid);
    setDocDesc(doc.description);
    setDocPhotoData(doc.photoImageData);
    setDocDays(doc.workingDays.length > 0 ? doc.workingDays : [1, 2, 3, 4, 5, 6]);
    setDocStart(doc.startTime || '09:00');
    setDocEnd(doc.endTime || '17:00');
  };

  const resetForm = () => {
    setEditingDoctorId('');
    setDocName('');
    setDocDesignation('Consultant');
    setDocSpec('');
    setDocQual('');
    setDocContact('');
    setDocEmail('');
    setDocUid('');
    setDocDesc('');
    setDocPhotoData('');
    setDocDays([1, 2, 3, 4, 5, 6]);
    setDocStart('09:00');
    setDocEnd('17:00');
  };

  const nextDocCode = editingDoctorId
    ? getDoctorCode(doctors.find((d) => d.id === editingDoctorId) ?? ({ id: editingDoctorId, doctorId: editingDoctorId } as DoctorProfile))
    : generateNextDoctorId(doctors);
  const isEditingDoctor1 =
    editingDoctorId === 'DR001' || Boolean(doctors.find((d) => d.id === editingDoctorId && isOwnerDoctor(d)));

  const handlePhotoUpload = async (file: File | undefined) => {
    if (!file) return;
    try {
      const encoded = await encodeImageFileToDataUrl(file, 360, 320_000);
      setDocPhotoData(encoded);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to process photo.', true);
    }
  };

  const handleSubmitDoctor = async (e: React.FormEvent) => {
    e.preventDefault();
    const existing = doctors.find((d) => d.id === editingDoctorId);
    const isDoc1 = isEditingDoctor1 || editingDoctorId === 'DR001';
    const assignedDoctorId = isDoc1
      ? 'DR001'
      : existing
        ? existing.doctorId || existing.id
        : nextDocCode;

    await onSaveDoctor({
      id: isDoc1 ? 'DR001' : editingDoctorId || '',
      clinicId: selectedClinic.id,
      doctorId: assignedDoctorId,
      uid: docUid.trim(),
      email: docEmail.trim(),
      name: docName.trim(),
      designation: docDesignation.trim(),
      specialization: docSpec.trim(),
      qualification: docQual.trim(),
      contactNumber: docContact.trim(),
      photoImageData: docPhotoData,
      description: docDesc.trim(),
      active: existing?.active ?? true,
      workingDays: [...docDays].sort((a, b) => a - b),
      startTime: docStart,
      endTime: docEnd,
      currentLocationStatus: existing?.currentLocationStatus || DoctorLocationStatus.IN_CLINIC,
      consultationStatus: existing?.consultationStatus || ConsultationStatus.NOT_STARTED,
      activeOperatingDate: existing?.activeOperatingDate || '',
      currentQueueNumber: existing?.currentQueueNumber || 0,
      currentAppointmentId: existing?.currentAppointmentId || '',
      extendedHoursNote: existing?.extendedHoursNote || '',
      isRemoved: false,
      removedAt: '',
    });
    resetForm();
  };

  return (
    <div className="rounded-2xl border border-[#D2E0E6] bg-white p-5 space-y-5">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h3 className="text-lg font-bold text-[#172B3A]">Doctor Management</h3>
          <p className="text-xs text-[#526A78]">
            Doctor No. 1 is permanently designated for the clinic owner. Additional doctors use lowest-available numbers.
          </p>
        </div>
        <button
          type="button"
          onClick={resetForm}
          className="text-xs font-semibold text-[#087F8C] hover:underline shrink-0 cursor-pointer"
        >
          + Add Doctor
        </button>
      </div>

      {/* Owner Doctor */}
      <div className="space-y-2">
        <p className="text-xs font-bold uppercase tracking-wider text-[#087F8C]">
          Clinic Owner & Primary Doctor (Doctor No. 1)
        </p>
        {ownerDoctor ? (
          <DoctorDirectoryRow
            doctor={ownerDoctor}
            isOwner
            canEditSelected={canEditSelected}
            isBusy={isBusy}
            onToggleActive={(active) => void onSetDoctorActive(ownerDoctor.id, active)}
            onEdit={() => populateForm(ownerDoctor)}
          />
        ) : (
          <div className="rounded-xl bg-[#E0F2F1] border border-[#B2DFDB] p-4 space-y-2">
            <div className="flex items-center gap-2 text-sm font-bold text-[#173B57]">
              <ShieldCheck className="h-4 w-4 text-[#087F8C]" />
              <span>Doctor No. 1 • Profile Setup</span>
            </div>
            <p className="text-xs text-[#526A78]">
              Configure your permanent Doctor No. 1 profile so owner login links cleanly to DR001.
            </p>
            <button
              type="button"
              disabled={!canEditSelected || isBusy}
              onClick={() => {
                setEditingDoctorId('DR001');
                setDocName(selectedClinic.doctorName || 'Dr. ');
                setDocDesignation('Chief Consultant');
                setDocSpec(selectedClinic.doctorSpecialization);
                setDocContact(selectedClinic.contactNumber);
                setDocEmail(selectedClinic.email);
                setDocUid(selectedClinic.ownerUid);
                setDocDays(selectedClinic.workingDays.length > 0 ? selectedClinic.workingDays : [1, 2, 3, 4, 5, 6]);
              }}
              className="rounded-xl bg-[#087F8C] px-3.5 py-2 text-xs font-semibold text-white cursor-pointer"
            >
              Configure Doctor No. 1
            </button>
          </div>
        )}
      </div>

      {/* Other Doctors */}
      <div className="border-t border-[#E2E8F0] pt-4 space-y-2.5">
        <p className="text-xs font-bold uppercase tracking-wider text-[#526A78]">
          Other Clinic Doctors ({otherDoctors.length})
        </p>
        {otherDoctors.length === 0 ? (
          <p className="text-xs text-[#526A78]">No additional doctors added yet.</p>
        ) : (
          <div className="space-y-2.5">
            {otherDoctors.map((doc) => (
              <DoctorDirectoryRow
                key={doc.id}
                doctor={doc}
                isOwner={false}
                canEditSelected={canEditSelected}
                isBusy={isBusy}
                onToggleActive={(active) => void onSetDoctorActive(doc.id, active)}
                onEdit={() => populateForm(doc)}
                onRemove={() => setDoctorPendingRemoval(doc)}
              />
            ))}
          </div>
        )}
      </div>

      {/* Removed Doctors Archive */}
      {removedDoctors.length > 0 && (
        <div className="border-t border-[#E2E8F0] pt-4 space-y-2">
          <p className="text-xs font-bold uppercase tracking-wider text-[#526A78]">
            Removed Doctors Archive ({removedDoctors.length})
          </p>
          {removedDoctors.map((doc) => (
            <div
              key={doc.id}
              className="rounded-xl bg-[#F5FAFC] border border-[#D2E0E6] p-3 flex items-center justify-between"
            >
              <div>
                <p className="text-sm font-semibold text-[#172B3A]">
                  {doc.name} (Held {getDoctorCode(doc)})
                </p>
                <p className="text-xs text-[#526A78]">{doc.specialization} • Archived</p>
              </div>
              <span className="rounded-md bg-[#E2E8F0] px-2 py-0.5 text-[11px] font-semibold text-[#526A78]">
                Archived
              </span>
            </div>
          ))}
        </div>
      )}

      {/* Add / Edit Doctor Form */}
      <form onSubmit={(e) => void handleSubmitDoctor(e)} className="border-t border-[#E2E8F0] pt-4 space-y-3.5">
        <h4 className="text-sm font-bold text-[#172B3A]">
          {isEditingDoctor1
            ? 'Add / Edit Doctor Profile (Doctor No. 1 • DR001)'
            : editingDoctorId
              ? `Edit Doctor Profile (${nextDocCode})`
              : `Add New Doctor (${nextDocCode} • Lowest Available Number)`}
        </h4>

        <div className="flex items-center gap-3">
          <div className="h-12 w-12 rounded-full bg-[#E0F2F1] overflow-hidden flex items-center justify-center shrink-0">
            {docPhotoData ? (
              <img src={docPhotoData} alt="Doctor preview" className="h-full w-full object-cover" />
            ) : (
              <Stethoscope className="h-5 w-5 text-[#087F8C]" />
            )}
          </div>
          <label className="inline-flex items-center gap-1.5 rounded-xl border border-[#D2E0E6] px-3 py-1.5 text-xs font-semibold text-[#172B3A] hover:bg-[#F5FAFC] cursor-pointer">
            <Upload className="h-3.5 w-3.5" />
            <span>{docPhotoData ? 'Change Photo' : 'Upload Photo'}</span>
            <input
              type="file"
              accept="image/*"
              disabled={!canEditSelected || isBusy}
              onChange={(e) => void handlePhotoUpload(e.target.files?.[0])}
              className="sr-only"
            />
          </label>
          {docPhotoData && (
            <button
              type="button"
              onClick={() => setDocPhotoData('')}
              className="text-xs font-semibold text-[#C62828] cursor-pointer"
            >
              Remove Photo
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-semibold text-[#172B3A] mb-1">Doctor Full Name *</label>
            <input
              type="text"
              value={docName}
              onChange={(e) => setDocName(e.target.value.slice(0, 80))}
              className="w-full rounded-xl border border-[#D2E0E6] px-3 py-2 text-sm focus:border-[#087F8C] focus:outline-none"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-[#172B3A] mb-1">Speciality *</label>
            <input
              type="text"
              value={docSpec}
              onChange={(e) => setDocSpec(e.target.value.slice(0, 80))}
              className="w-full rounded-xl border border-[#D2E0E6] px-3 py-2 text-sm focus:border-[#087F8C] focus:outline-none"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-[#172B3A] mb-1">Designation</label>
            <input
              type="text"
              value={docDesignation}
              onChange={(e) => setDocDesignation(e.target.value.slice(0, 80))}
              className="w-full rounded-xl border border-[#D2E0E6] px-3 py-2 text-sm focus:border-[#087F8C] focus:outline-none"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-[#172B3A] mb-1">Qualification</label>
            <input
              type="text"
              value={docQual}
              onChange={(e) => setDocQual(e.target.value.slice(0, 80))}
              className="w-full rounded-xl border border-[#D2E0E6] px-3 py-2 text-sm focus:border-[#087F8C] focus:outline-none"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-[#172B3A] mb-1">Contact Phone</label>
            <input
              type="text"
              value={docContact}
              onChange={(e) => setDocContact(e.target.value.slice(0, 20))}
              className="w-full rounded-xl border border-[#D2E0E6] px-3 py-2 text-sm focus:border-[#087F8C] focus:outline-none"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-[#172B3A] mb-1">Doctor Google Email</label>
            <input
              type="email"
              value={docEmail}
              onChange={(e) => setDocEmail(e.target.value.trim().slice(0, 120))}
              className="w-full rounded-xl border border-[#D2E0E6] px-3 py-2 text-sm focus:border-[#087F8C] focus:outline-none"
            />
          </div>
        </div>

        <div>
          <label className="block text-xs font-semibold text-[#172B3A] mb-1">
            Doctor Account UID (for individual dashboard login)
          </label>
          <input
            type="text"
            value={docUid}
            onChange={(e) => setDocUid(e.target.value.trim().slice(0, 128))}
            className="w-full rounded-xl border border-[#D2E0E6] px-3 py-2 text-sm font-mono-tabular focus:border-[#087F8C] focus:outline-none"
          />
        </div>

        <div className="space-y-1.5">
          <label className="block text-xs font-semibold text-[#172B3A]">Working Days</label>
          <div className="flex flex-wrap gap-1.5">
            {SHORT_DAY_LETTERS.map((label, day) => {
              const active = docDays.includes(day);
              return (
                <button
                  key={`${day}-${label}`}
                  type="button"
                  onClick={() =>
                    setDocDays((prev) => (active ? prev.filter((d) => d !== day) : [...prev, day]))
                  }
                  className={`rounded-lg px-3 py-1 text-xs font-semibold border cursor-pointer ${
                    active
                      ? 'bg-[#087F8C] text-white border-[#087F8C]'
                      : 'bg-[#F5FAFC] text-[#172B3A] border-[#D2E0E6]'
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-semibold text-[#172B3A] mb-1">Start (HH:mm)</label>
            <input
              type="text"
              value={docStart}
              onChange={(e) => setDocStart(e.target.value.slice(0, 5))}
              className="w-full rounded-xl border border-[#D2E0E6] px-3 py-2 text-sm font-mono-tabular focus:border-[#087F8C] focus:outline-none"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-[#172B3A] mb-1">End (HH:mm)</label>
            <input
              type="text"
              value={docEnd}
              onChange={(e) => setDocEnd(e.target.value.slice(0, 5))}
              className="w-full rounded-xl border border-[#D2E0E6] px-3 py-2 text-sm font-mono-tabular focus:border-[#087F8C] focus:outline-none"
            />
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="submit"
            disabled={
              !canEditSelected ||
              isBusy ||
              docName.trim().length < 2 ||
              docSpec.trim().length < 2 ||
              docDays.length === 0
            }
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#087F8C] px-4 py-2 text-sm font-semibold text-white hover:bg-[#066974] disabled:opacity-45 cursor-pointer"
          >
            <Save className="h-4 w-4" />
            <span>{editingDoctorId ? 'Save Changes' : 'Add Doctor'}</span>
          </button>
          {editingDoctorId && (
            <button
              type="button"
              onClick={resetForm}
              className="rounded-xl border border-[#D2E0E6] px-4 py-2 text-sm font-semibold text-[#526A78] cursor-pointer"
            >
              Cancel Edit
            </button>
          )}
        </div>
      </form>

      {/* Removal Confirmation / Active Appointments Guard */}
      {doctorPendingRemoval && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4">
          <div className="w-full max-w-md rounded-2xl border border-[#D2E0E6] bg-white p-5 space-y-4">
            {(() => {
              const activeQueueCount = appointments.filter(
                (a) =>
                  a.doctorId === doctorPendingRemoval.id &&
                  (safeQueueStatus(a.queueStatus) === QueueStatus.WAITING ||
                    safeQueueStatus(a.queueStatus) === QueueStatus.IN_CONSULTATION),
              ).length;
              if (activeQueueCount > 0) {
                return (
                  <>
                    <h3 className="text-lg font-bold text-[#172B3A]">Active Appointments in Queue</h3>
                    <p className="text-sm text-[#526A78]">
                      Dr. {doctorPendingRemoval.name} ({getDoctorCode(doctorPendingRemoval)}) currently has{' '}
                      {activeQueueCount} active patient appointment(s) in queue. Reassign or complete them first.
                    </p>
                    <div className="flex justify-end">
                      <button
                        type="button"
                        onClick={() => setDoctorPendingRemoval(null)}
                        className="rounded-xl bg-[#087F8C] px-4 py-2 text-sm font-semibold text-white cursor-pointer"
                      >
                        OK
                      </button>
                    </div>
                  </>
                );
              }
              return (
                <>
                  <h3 className="text-lg font-bold text-[#172B3A]">
                    Remove {getDoctorNumberLabel(doctorPendingRemoval)}?
                  </h3>
                  <p className="text-sm text-[#526A78]">
                    Doctor number {getDoctorCode(doctorPendingRemoval)} will be released for reuse. Past patient
                    records and billing registers remain intact.
                  </p>
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setDoctorPendingRemoval(null)}
                      className="rounded-xl border border-[#D2E0E6] px-4 py-2 text-sm font-semibold text-[#172B3A] cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        const id = doctorPendingRemoval.id;
                        setDoctorPendingRemoval(null);
                        await onRemoveDoctor(id);
                      }}
                      className="rounded-xl bg-[#C62828] px-4 py-2 text-sm font-semibold text-white cursor-pointer"
                    >
                      Remove Doctor
                    </button>
                  </div>
                </>
              );
            })()}
          </div>
        </div>
      )}
    </div>
  );
};

const DoctorDirectoryRow: React.FC<{
  doctor: DoctorProfile;
  isOwner: boolean;
  canEditSelected: boolean;
  isBusy: boolean;
  onToggleActive: (active: boolean) => void;
  onEdit: () => void;
  onRemove?: () => void;
}> = ({ doctor, isOwner, canEditSelected, isBusy, onToggleActive, onEdit, onRemove }) => (
  <div
    className={`rounded-xl border p-4 space-y-2.5 ${
      isOwner ? 'border-[#087F8C]/50 bg-[#E0F2F1]/35' : 'border-[#D2E0E6] bg-[#F5FAFC]'
    }`}
  >
    <div className="flex items-center justify-between gap-3">
      <div className="flex items-center gap-3 min-w-0">
        <div className="h-11 w-11 rounded-full bg-[#E0F2F1] overflow-hidden flex items-center justify-center shrink-0">
          {doctor.photoImageData ? (
            <img src={doctor.photoImageData} alt={doctor.name} className="h-full w-full object-cover" />
          ) : (
            <Stethoscope className="h-5 w-5 text-[#087F8C]" />
          )}
        </div>
        <div className="min-w-0">
          <span
            className={`inline-block rounded-md px-2 py-0.5 text-[11px] font-bold font-mono-tabular ${
              isOwner ? 'bg-[#087F8C] text-white' : 'bg-[#173B57] text-white'
            }`}
          >
            {isOwner ? 'Doctor No. 1 • Owner' : getDoctorNumberLabel(doctor)}
          </span>
          <h4 className="font-bold text-sm text-[#172B3A] mt-1 truncate">{doctor.name}</h4>
        </div>
      </div>

      <label className="flex items-center gap-1.5 text-xs font-semibold text-[#172B3A] cursor-pointer shrink-0">
        <span>Active</span>
        <input
          type="checkbox"
          checked={doctor.active}
          disabled={!canEditSelected || isBusy}
          onChange={(e) => onToggleActive(e.target.checked)}
          className="h-4 w-4 accent-[#087F8C]"
        />
      </label>
    </div>

    <p className="text-xs text-[#526A78]">
      {[doctor.designation, doctor.specialization, doctor.qualification].filter(Boolean).join(' · ')}
    </p>
    <p className="text-xs text-[#526A78]">
      {doctor.startTime}–{doctor.endTime} ·{' '}
      {doctor.workingDays.map((d) => WEEKDAY_LABELS[d] ?? '?').join(', ')} ·{' '}
      {doctor.uid ? 'UID linked' : 'UID not linked'}
    </p>

    <div className="flex items-center gap-3 pt-1">
      <button
        type="button"
        disabled={!canEditSelected || isBusy}
        onClick={onEdit}
        className="text-xs font-semibold text-[#087F8C] hover:underline cursor-pointer"
      >
        {isOwner ? 'Add / Edit Doctor Profile' : 'Edit Profile'}
      </button>
      {onRemove && (
        <button
          type="button"
          disabled={!canEditSelected || isBusy}
          onClick={onRemove}
          className="text-xs font-semibold text-[#C62828] hover:underline cursor-pointer"
        >
          Remove Doctor
        </button>
      )}
    </div>
  </div>
);

const AdminQueueMonitorCard: React.FC<{
  clinicId: string;
  doctors: DoctorProfile[];
  appointments: Appointment[];
  canEditSelected: boolean;
  isBusy: boolean;
  onRequestReassign: (appt: Appointment) => void;
}> = ({ clinicId, doctors, appointments, canEditSelected, isBusy, onRequestReassign }) => {
  const [docFilter, setDocFilter] = useState('ALL');
  const [dateFilter, setDateFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');

  useEffect(() => {
    setDocFilter('ALL');
  }, [clinicId]);

  const matching = appointments.filter((appt) => {
    const docMatch =
      docFilter === 'ALL'
        ? true
        : docFilter === 'UNASSIGNED'
          ? !appt.doctorId.trim()
          : appt.doctorId === docFilter;
    const dateMatch = !dateFilter || appt.operatingDate === dateFilter;
    const statusMatch = statusFilter === 'ALL' || safeQueueStatus(appt.queueStatus) === statusFilter;
    return docMatch && dateMatch && statusMatch;
  });

  const sorted = [...matching]
    .sort(
      (a, b) =>
        b.operatingDate.localeCompare(a.operatingDate) ||
        a.doctorId.localeCompare(b.doctorId) ||
        a.queueNumber - b.queueNumber,
    )
    .slice(0, 60);

  return (
    <div className="rounded-2xl border border-[#D2E0E6] bg-white p-5 space-y-3">
      <h3 className="text-base font-bold text-[#172B3A]">Appointments & Queue by Doctor</h3>
      <div className="flex flex-wrap gap-1.5">
        <button
          type="button"
          onClick={() => setDocFilter('ALL')}
          className={`rounded-lg px-2.5 py-1 text-xs font-semibold border cursor-pointer ${
            docFilter === 'ALL' ? 'bg-[#173B57] text-white border-[#173B57]' : 'bg-[#F5FAFC] border-[#D2E0E6]'
          }`}
        >
          All doctors
        </button>
        {doctors.map((d) => (
          <button
            key={d.id}
            type="button"
            onClick={() => setDocFilter(d.id)}
            className={`rounded-lg px-2.5 py-1 text-xs font-semibold border cursor-pointer ${
              docFilter === d.id ? 'bg-[#173B57] text-white border-[#173B57]' : 'bg-[#F5FAFC] border-[#D2E0E6]'
            }`}
          >
            {getDoctorCode(d)} {d.name.slice(0, 14)}
          </button>
        ))}
      </div>

      <div className="flex flex-col sm:flex-row gap-2">
        <input
          type="text"
          placeholder="Filter date (YYYY-MM-DD)"
          value={dateFilter}
          onChange={(e) => setDateFilter(e.target.value.replace(/[^0-9-]/g, '').slice(0, 10))}
          className="rounded-xl border border-[#D2E0E6] px-3 py-1.5 text-xs font-mono-tabular focus:border-[#087F8C] focus:outline-none"
        />
        <div className="flex flex-wrap gap-1.5">
          {['ALL', 'WAITING', 'IN_CONSULTATION', 'COMPLETED', 'ABSENT', 'CANCELLED'].map((st) => (
            <button
              key={st}
              type="button"
              onClick={() => setStatusFilter(st)}
              className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold border cursor-pointer ${
                statusFilter === st ? 'bg-[#087F8C] text-white border-[#087F8C]' : 'bg-white border-[#D2E0E6]'
              }`}
            >
              {st === 'ALL' ? 'All status' : st.replace(/_/g, ' ')}
            </button>
          ))}
        </div>
      </div>

      <p className="text-xs text-[#526A78]">
        Showing {sorted.length} of {matching.length} matching appointments
      </p>

      <div className="divide-y divide-[#E2E8F0]">
        {sorted.map((appt) => {
          const st = safeQueueStatus(appt.queueStatus);
          const reassignOk =
            Boolean(appt.doctorId.trim()) &&
            ![QueueStatus.CANCELLED, QueueStatus.COMPLETED, QueueStatus.IN_CONSULTATION].includes(st);
          return (
            <div key={appt.id} className="py-2.5 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="text-sm font-semibold text-[#172B3A] truncate">{appt.patientName}</p>
                <p className="text-xs text-[#526A78] truncate">
                  {appt.doctorName || 'Unassigned'} · {appt.operatingDate}
                </p>
              </div>
              <div className="flex items-center gap-3 shrink-0">
                <div className="text-right">
                  <p className="font-mono-tabular text-xs font-bold text-[#172B3A]">{getQueueLabel(appt)}</p>
                  <p className="text-[11px] text-[#526A78]">{st.replace(/_/g, ' ')}</p>
                </div>
                {reassignOk && (
                  <button
                    type="button"
                    disabled={!canEditSelected || isBusy}
                    onClick={() => onRequestReassign(appt)}
                    className="text-xs font-semibold text-[#087F8C] hover:underline cursor-pointer"
                  >
                    Reassign
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};

const AdminDoctorStatusSectionCard: React.FC<{
  selectedClinic: Clinic;
  doctors: DoctorProfile[];
  doctorAvailabilityPlans: DoctorAvailabilityPlan[];
  canEditSelected: boolean;
  isBusy: boolean;
  strings: LocalizedStrings;
  onUpdateDoctorLocation: (clinic: Clinic, status: DoctorLocationStatus, doctor: DoctorProfile) => Promise<void>;
  onSaveDoctorAvailabilityPlan: (
    clinic: Clinic,
    doctor: DoctorProfile,
    startDate: string,
    endDate: string,
    status: AvailabilityStatus,
    returnDate: string,
    note: string,
  ) => Promise<void>;
  onResetDoctorAvailabilityPlan: (clinic: Clinic, doctor: DoctorProfile, dateKeys: string[]) => Promise<void>;
}> = ({
  selectedClinic,
  doctors,
  doctorAvailabilityPlans,
  canEditSelected,
  isBusy,
  strings,
  onUpdateDoctorLocation,
  onSaveDoctorAvailabilityPlan,
  onResetDoctorAvailabilityPlan,
}) => {
  const nonRemoved = useMemo(() => doctors.filter((d) => !d.isRemoved), [doctors]);
  const [selectedDoctorId, setSelectedDoctorId] = useState(nonRemoved[0]?.id ?? '');
  const tomorrow = upcomingIstDateKeys(2)[1] ?? todayIstDateKey();
  const [startDate, setStartDate] = useState(tomorrow);
  const [endDate, setEndDate] = useState(tomorrow);
  const [returnDate, setReturnDate] = useState('');
  const [planStatus, setPlanStatus] = useState<AvailabilityStatus>(AvailabilityStatus.OUT_OF_TOWN);
  const [planNote, setPlanNote] = useState('');

  useEffect(() => {
    if (!nonRemoved.some((d) => d.id === selectedDoctorId)) {
      setSelectedDoctorId(nonRemoved[0]?.id ?? '');
    }
  }, [nonRemoved, selectedDoctorId]);

  const doc = nonRemoved.find((d) => d.id === selectedDoctorId) ?? nonRemoved[0] ?? null;
  const docPlans = doctorAvailabilityPlans.filter((p) => p.doctorId === doc?.id);

  return (
    <div className="rounded-2xl border border-[#D2E0E6] bg-white p-5 space-y-4">
      <div>
        <h3 className="text-lg font-bold text-[#172B3A]">Doctor Status & Future Availability</h3>
        <p className="text-xs text-[#526A78]">
          Select a doctor to update today's live status or schedule date-range availability.
        </p>
      </div>

      {!doc ? (
        <p className="text-sm text-[#526A78]">Add a doctor in the Doctors tab first.</p>
      ) : (
        <>
          <div>
            <label className="block text-xs font-semibold text-[#172B3A] mb-1">Select Doctor</label>
            <select
              value={doc.id}
              onChange={(e) => setSelectedDoctorId(e.target.value)}
              className="w-full rounded-xl border border-[#D2E0E6] bg-white px-3 py-2 text-sm text-[#172B3A] focus:border-[#087F8C] focus:outline-none"
            >
              {nonRemoved.map((d) => (
                <option key={d.id} value={d.id}>
                  {getDoctorCode(d)} — {d.name}
                  {!d.active ? ' (Inactive)' : ''}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-2">
            <p className="text-xs font-bold uppercase tracking-wider text-[#526A78]">
              Today's Live Status ({todayIstDateKey()})
            </p>
            <div className="flex flex-wrap gap-1.5">
              {[
                DoctorLocationStatus.IN_CLINIC,
                DoctorLocationStatus.AVAILABLE_FOR_BOOKINGS,
                DoctorLocationStatus.OUT_OF_TOWN,
                DoctorLocationStatus.UNAVAILABLE,
                DoctorLocationStatus.ON_LEAVE,
                DoctorLocationStatus.TEMPORARILY_UNAVAILABLE,
              ].map((loc) => {
                const active = safeDoctorLocation(doc.currentLocationStatus) === loc;
                return (
                  <button
                    key={loc}
                    type="button"
                    disabled={!canEditSelected || isBusy}
                    onClick={() => void onUpdateDoctorLocation(selectedClinic, loc, doc)}
                    className={`rounded-lg px-3 py-1.5 text-xs font-semibold border cursor-pointer ${
                      active
                        ? 'bg-[#087F8C] text-white border-[#087F8C]'
                        : 'bg-[#F5FAFC] text-[#172B3A] border-[#D2E0E6]'
                    }`}
                  >
                    {strings.locationLabel(loc)}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="border-t border-[#E2E8F0] pt-4 space-y-3">
            <h4 className="text-sm font-bold text-[#172B3A]">
              Future Date / Range Availability for {doc.name}
            </h4>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-semibold text-[#172B3A] mb-1">
                  {strings.startDateLabel}
                </label>
                <input
                  type="text"
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value.trim().slice(0, 10))}
                  className="w-full rounded-xl border border-[#D2E0E6] px-3 py-2 text-sm font-mono-tabular focus:border-[#087F8C] focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#172B3A] mb-1">
                  {strings.endDateLabel}
                </label>
                <input
                  type="text"
                  value={endDate}
                  onChange={(e) => setEndDate(e.target.value.trim().slice(0, 10))}
                  className="w-full rounded-xl border border-[#D2E0E6] px-3 py-2 text-sm font-mono-tabular focus:border-[#087F8C] focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#172B3A] mb-1">
                  {strings.returnDateLabel}
                </label>
                <input
                  type="text"
                  value={returnDate}
                  onChange={(e) => setReturnDate(e.target.value.trim().slice(0, 10))}
                  placeholder="YYYY-MM-DD"
                  className="w-full rounded-xl border border-[#D2E0E6] px-3 py-2 text-sm font-mono-tabular focus:border-[#087F8C] focus:outline-none"
                />
              </div>
            </div>

            <div className="flex flex-wrap gap-1.5">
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
                  className={`rounded-lg px-2.5 py-1.5 text-xs font-semibold border cursor-pointer ${
                    planStatus === st
                      ? 'bg-[#173B57] text-white border-[#173B57]'
                      : 'bg-[#F5FAFC] text-[#172B3A] border-[#D2E0E6]'
                  }`}
                >
                  {strings.availabilityLabel(st)}
                </button>
              ))}
            </div>

            <input
              type="text"
              placeholder="Patient notice (optional)"
              value={planNote}
              onChange={(e) => setPlanNote(e.target.value.slice(0, 200))}
              className="w-full rounded-xl border border-[#D2E0E6] px-3 py-2 text-sm focus:border-[#087F8C] focus:outline-none"
            />

            <button
              type="button"
              disabled={!canEditSelected || isBusy}
              onClick={() =>
                void onSaveDoctorAvailabilityPlan(
                  selectedClinic,
                  doc,
                  startDate,
                  endDate,
                  planStatus,
                  returnDate,
                  planNote,
                )
              }
              className="w-full rounded-xl bg-[#087F8C] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#066974] disabled:opacity-45 cursor-pointer"
            >
              {strings.saveAvailabilityPlan}
            </button>
          </div>

          {docPlans.length > 0 && (
            <div className="border-t border-[#E2E8F0] pt-4 space-y-2">
              <p className="text-xs font-bold uppercase tracking-wider text-[#526A78]">
                Saved Plans for {doc.name} ({docPlans.length})
              </p>
              {docPlans.map((plan) => (
                <div
                  key={plan.id}
                  className="rounded-xl bg-[#F5FAFC] border border-[#D2E0E6] px-3.5 py-2.5 flex items-center justify-between gap-2"
                >
                  <div>
                    <p className="text-sm font-bold text-[#172B3A]">
                      {plan.dateKey} — {strings.availabilityLabel(safeAvailabilityStatus(plan.status))}
                    </p>
                    {plan.returnDate && <p className="text-xs text-[#526A78]">Return: {plan.returnDate}</p>}
                    {plan.note && <p className="text-xs text-[#526A78]">{plan.note}</p>}
                  </div>
                  <button
                    type="button"
                    disabled={!canEditSelected || isBusy}
                    onClick={() => void onResetDoctorAvailabilityPlan(selectedClinic, doc, [plan.dateKey])}
                    className="text-xs font-semibold text-[#C62828] hover:underline cursor-pointer"
                  >
                    Reset
                  </button>
                </div>
              ))}
              <button
                type="button"
                disabled={!canEditSelected || isBusy}
                onClick={() =>
                  void onResetDoctorAvailabilityPlan(
                    selectedClinic,
                    doc,
                    docPlans.map((p) => p.dateKey),
                  )
                }
                className="inline-flex items-center gap-1.5 rounded-xl border border-[#FFCDD2] bg-white px-3.5 py-2 text-xs font-semibold text-[#C62828] hover:bg-[#FFF5F5] cursor-pointer"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>Clear All Future Overrides for {doc.name}</span>
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
};

const AdminReceptionistsSectionCard: React.FC<{
  selectedClinic: Clinic;
  receptionists: ReceptionistProfile[];
  canEditSelected: boolean;
  isBusy: boolean;
  onSaveReceptionist: (rec: ReceptionistProfile) => Promise<void>;
  onSetReceptionistActive: (recId: string, active: boolean) => Promise<void>;
  onSyncUidOverrides: (extraDoctors: string[], extraReceptionists: string[]) => Promise<void>;
}> = ({
  selectedClinic,
  receptionists,
  canEditSelected,
  isBusy,
  onSaveReceptionist,
  onSetReceptionistActive,
  onSyncUidOverrides,
}) => {
  const [editingId, setEditingId] = useState('');
  const [recName, setRecName] = useState('');
  const [recEmail, setRecEmail] = useState('');
  const [recUid, setRecUid] = useState('');
  const [recPhone, setRecPhone] = useState('');
  const [extraDoctorsText, setExtraDoctorsText] = useState(() =>
    selectedClinic.doctorUids.filter((u) => u !== selectedClinic.ownerUid).join(', '),
  );
  const [extraReceptionText, setExtraReceptionText] = useState(() =>
    selectedClinic.receptionistUids.filter((u) => u !== selectedClinic.ownerUid).join(', '),
  );

  const nextRecCode = editingId
    ? getReceptionistCode(
        receptionists.find((r) => r.id === editingId) ??
          ({ id: editingId, receptionistId: editingId } as ReceptionistProfile),
      )
    : generateNextReceptionistId(receptionists);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const existing = receptionists.find((r) => r.id === editingId);
    await onSaveReceptionist({
      id: editingId,
      clinicId: selectedClinic.id,
      receptionistId: existing?.receptionistId || '',
      uid: recUid.trim(),
      name: recName.trim(),
      email: recEmail.trim(),
      contactNumber: recPhone.trim(),
      active: existing?.active ?? true,
    });
    setEditingId('');
    setRecName('');
    setRecEmail('');
    setRecUid('');
    setRecPhone('');
  };

  return (
    <div className="rounded-2xl border border-[#D2E0E6] bg-white p-5 space-y-5">
      <div>
        <h3 className="text-lg font-bold text-[#172B3A]">Receptionists & Desk Access</h3>
        <p className="text-xs text-[#526A78]">
          Add reception desk accounts with their Google Email and account UID so they can manage bookings,
          walk-ins, collections, and reports.
        </p>
      </div>

      {receptionists.length === 0 ? (
        <p className="text-sm text-[#526A78]">No receptionists registered yet.</p>
      ) : (
        <div className="space-y-2.5">
          {receptionists.map((rec) => (
            <div
              key={rec.id}
              className="rounded-xl border border-[#D2E0E6] bg-[#F5FAFC] p-3.5 flex items-center justify-between gap-3"
            >
              <div className="min-w-0 space-y-0.5">
                <div className="flex items-center gap-2">
                  <span className="rounded-md bg-[#E8F5E9] px-2 py-0.5 text-[11px] font-bold text-[#1B5E20] font-mono-tabular">
                    {getReceptionistCode(rec)}
                  </span>
                  <span className="font-bold text-sm text-[#172B3A]">{rec.name}</span>
                </div>
                {rec.email && <p className="text-xs text-[#526A78]">{rec.email}</p>}
                {rec.contactNumber && <p className="text-xs text-[#526A78]">{rec.contactNumber}</p>}
                <p className="text-[11px] text-[#526A78]">
                  {rec.uid ? 'UID linked' : 'UID missing — add UID for Reception Desk login'}
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setEditingId(rec.id);
                    setRecName(rec.name);
                    setRecEmail(rec.email);
                    setRecUid(rec.uid);
                    setRecPhone(rec.contactNumber);
                  }}
                  className="text-xs font-semibold text-[#087F8C] hover:underline pt-1 cursor-pointer"
                >
                  Edit
                </button>
              </div>
              <label className="flex items-center gap-1.5 text-xs font-semibold text-[#172B3A] shrink-0 cursor-pointer">
                <span>Active</span>
                <input
                  type="checkbox"
                  checked={rec.active}
                  disabled={!canEditSelected || isBusy}
                  onChange={(e) => void onSetReceptionistActive(rec.id, e.target.checked)}
                  className="h-4 w-4 accent-[#087F8C]"
                />
              </label>
            </div>
          ))}
        </div>
      )}

      <form onSubmit={(e) => void handleSave(e)} className="border-t border-[#E2E8F0] pt-4 space-y-3">
        <h4 className="text-sm font-bold text-[#172B3A]">
          {editingId ? `Edit Receptionist (${nextRecCode})` : `Add Receptionist (${nextRecCode})`}
        </h4>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <input
            type="text"
            placeholder="Receptionist Name *"
            value={recName}
            onChange={(e) => setRecName(e.target.value.slice(0, 80))}
            className="rounded-xl border border-[#D2E0E6] px-3 py-2 text-sm focus:border-[#087F8C] focus:outline-none"
          />
          <input
            type="email"
            placeholder="Google Email"
            value={recEmail}
            onChange={(e) => setRecEmail(e.target.value.trim().slice(0, 120))}
            className="rounded-xl border border-[#D2E0E6] px-3 py-2 text-sm focus:border-[#087F8C] focus:outline-none"
          />
          <input
            type="text"
            placeholder="Account UID"
            value={recUid}
            onChange={(e) => setRecUid(e.target.value.trim().slice(0, 128))}
            className="rounded-xl border border-[#D2E0E6] px-3 py-2 text-sm font-mono-tabular focus:border-[#087F8C] focus:outline-none"
          />
          <input
            type="text"
            placeholder="Contact Phone"
            value={recPhone}
            onChange={(e) => setRecPhone(e.target.value.slice(0, 20))}
            className="rounded-xl border border-[#D2E0E6] px-3 py-2 text-sm focus:border-[#087F8C] focus:outline-none"
          />
        </div>
        <div className="flex gap-2">
          <button
            type="submit"
            disabled={!canEditSelected || isBusy || recName.trim().length < 2}
            className="rounded-xl bg-[#087F8C] px-4 py-2 text-sm font-semibold text-white hover:bg-[#066974] disabled:opacity-45 cursor-pointer"
          >
            {editingId ? 'Save Receptionist' : 'Add Receptionist'}
          </button>
          {editingId && (
            <button
              type="button"
              onClick={() => {
                setEditingId('');
                setRecName('');
                setRecEmail('');
                setRecUid('');
                setRecPhone('');
              }}
              className="rounded-xl border border-[#D2E0E6] px-4 py-2 text-sm font-semibold text-[#526A78] cursor-pointer"
            >
              Cancel
            </button>
          )}
        </div>
      </form>

      <div className="border-t border-[#E2E8F0] pt-4 space-y-2.5">
        <h4 className="text-sm font-bold text-[#172B3A]">Manual Staff UID Overrides</h4>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <input
            type="text"
            placeholder="Extra Doctor UIDs (comma-separated)"
            value={extraDoctorsText}
            onChange={(e) => setExtraDoctorsText(e.target.value)}
            className="rounded-xl border border-[#D2E0E6] px-3 py-2 text-xs font-mono-tabular focus:border-[#087F8C] focus:outline-none"
          />
          <input
            type="text"
            placeholder="Extra Receptionist UIDs (comma-separated)"
            value={extraReceptionText}
            onChange={(e) => setExtraReceptionText(e.target.value)}
            className="rounded-xl border border-[#D2E0E6] px-3 py-2 text-xs font-mono-tabular focus:border-[#087F8C] focus:outline-none"
          />
        </div>
        <button
          type="button"
          disabled={!canEditSelected || isBusy}
          onClick={() => {
            const docs = extraDoctorsText
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean);
            const recs = extraReceptionText
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean);
            void onSyncUidOverrides(docs, recs);
          }}
          className="rounded-xl border border-[#087F8C] px-4 py-2 text-xs font-semibold text-[#087F8C] hover:bg-[#F0F6FA] cursor-pointer"
        >
          Sync UID Overrides
        </button>
      </div>
    </div>
  );
};

const AdminOutreachAndBackupSection: React.FC<{
  selectedClinic: Clinic;
  appointments: Appointment[];
  patientDirectoryRecords: PatientProfileRecord[];
  voiceAlertLogs: VoiceAlertLogRecord[];
  canEditSelected: boolean;
  isBusy: boolean;
  onUpdateOutreachSettings: (
    patch: Partial<
      Pick<Clinic, 'driveLastBackupAt' | 'whatsappEnabled' | 'whatsappApiKey' | 'voiceAlertsEnabled'>
    >,
  ) => Promise<void>;
  onSendCampaign: (
    type: string,
    title: string,
    message: string,
    targetVillage: string,
    recipientCount: number,
  ) => Promise<void>;
  onRestoreBackupJson: (rawJson: string) => Promise<void>;
  onNotify: (msg: string, isError?: boolean) => void;
}> = ({
  selectedClinic,
  appointments,
  patientDirectoryRecords,
  voiceAlertLogs,
  canEditSelected,
  isBusy,
  onUpdateOutreachSettings,
  onSendCampaign,
  onRestoreBackupJson,
  onNotify,
}) => {
  const [whatsappKeyInput, setWhatsappKeyInput] = useState(selectedClinic.whatsappApiKey);
  const [campaignType, setCampaignType] = useState('APPOINTMENT_REMINDER');
  const [campaignTitle, setCampaignTitle] = useState('');
  const [campaignMessage, setCampaignMessage] = useState('');
  const [targetVillageFilter, setTargetVillageFilter] = useState('ALL');
  const [restoreValidation, setRestoreValidation] = useState<DriveRestoreValidation | null>(null);
  const restoreFileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setWhatsappKeyInput(selectedClinic.whatsappApiKey);
  }, [selectedClinic.id, selectedClinic.whatsappApiKey]);

  const patientRecords = useMemo(() => {
    const byMobile = new Map<string, PatientProfileRecord>();
    for (const rec of patientDirectoryRecords) {
      if (rec.mobileNumber && rec.name) byMobile.set(rec.mobileNumber, rec);
    }
    const grouped = new Map<string, Appointment[]>();
    for (const appt of appointments) {
      if (!appt.patientName || !appt.mobileNumber) continue;
      const list = grouped.get(appt.mobileNumber) ?? [];
      list.push(appt);
      grouped.set(appt.mobileNumber, list);
    }
    for (const [mobile, list] of grouped.entries()) {
      const sortedDates = [...list].sort((a, b) => b.operatingDate.localeCompare(a.operatingDate));
      const latest = sortedDates[0];
      const earliestDate = sortedDates[sortedDates.length - 1]?.operatingDate || latest.operatingDate;
      const existing = byMobile.get(mobile);
      byMobile.set(mobile, {
        id: existing?.id || mobile,
        clinicId: selectedClinic.id,
        patientId: existing?.patientId || `PAT-${mobile.slice(-4)}`,
        name: latest.patientName || existing?.name || '',
        mobileNumber: mobile,
        village: latest.villageOrTown || existing?.village || 'General',
        registrationDate: existing?.registrationDate || earliestDate,
        lastVisitDate:
          latest.operatingDate > (existing?.lastVisitDate || '')
            ? latest.operatingDate
            : existing?.lastVisitDate || latest.operatingDate,
        whatsappConsent: existing?.whatsappConsent ?? true,
        whatsappConsentDate: existing?.whatsappConsentDate || latest.operatingDate,
        recordStatus: 'ACTIVE',
      });
    }
    return Array.from(byMobile.values()).sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
  }, [appointments, patientDirectoryRecords, selectedClinic.id]);

  const villages = useMemo(
    () => [
      'ALL',
      ...Array.from(new Set(patientRecords.map((p) => p.village).filter(Boolean))).sort(),
    ],
    [patientRecords],
  );

  const filteredPatients = useMemo(
    () =>
      targetVillageFilter === 'ALL'
        ? patientRecords
        : patientRecords.filter((p) => p.village.toLowerCase() === targetVillageFilter.toLowerCase()),
    [patientRecords, targetVillageFilter],
  );

  const handleDownloadBackupJson = async () => {
    const json = buildClinicBackupJson(selectedClinic, patientRecords, appointments);
    const stamp = todayIstDateKey();
    const fileName = `ClinicQueue_Backup_${selectedClinic.id}_${stamp}.json`;
    triggerFileDownload(fileName, json, 'application/json');
    await onUpdateOutreachSettings({ driveLastBackupAt: `${stamp} IST` });
    onNotify(`Downloaded isolated clinic backup (${patientRecords.length} patients, ${appointments.length} visits).`);
  };

  const handleSelectRestoreFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      const text = await file.text();
      const validation = validateClinicBackupJson(text, selectedClinic.id);
      if (!validation.isValid) {
        onNotify(validation.errorMessage || 'Backup file validation failed.', true);
        return;
      }
      setRestoreValidation(validation);
    } catch {
      onNotify('Unable to read backup JSON file.', true);
    } finally {
      if (restoreFileInputRef.current) restoreFileInputRef.current.value = '';
    }
  };

  return (
    <div className="space-y-5">
      {/* Clinic Isolated Backup & Export */}
      <div className="rounded-2xl border border-[#D2E0E6] bg-white p-5 space-y-4">
        <div className="flex items-center gap-2">
          <Folder className="h-5 w-5 text-[#087F8C]" />
          <h3 className="text-base font-bold text-[#172B3A]">Clinic-Isolated Data Backup & Restore</h3>
        </div>
        <p className="text-xs text-[#526A78]">
          Download clinic-scoped JSON backups or restore verified backups strictly matching clinic ID{' '}
          <span className="font-mono-tabular font-semibold">{selectedClinic.id}</span>.
        </p>

        {selectedClinic.driveLastBackupAt && (
          <p className="text-xs font-semibold text-[#087F8C]">
            Last backup exported: {selectedClinic.driveLastBackupAt}
          </p>
        )}

        <div className="flex flex-wrap gap-2.5">
          <button
            type="button"
            disabled={!canEditSelected || isBusy}
            onClick={() => void handleDownloadBackupJson()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#087F8C] px-4 py-2 text-xs font-semibold text-white hover:bg-[#066974] disabled:opacity-50 cursor-pointer"
          >
            <Download className="h-3.5 w-3.5" />
            <span>Download Backup JSON</span>
          </button>

          <label className="inline-flex items-center gap-1.5 rounded-xl border border-[#087F8C] bg-white px-4 py-2 text-xs font-semibold text-[#087F8C] hover:bg-[#F0F6FA] cursor-pointer">
            <Upload className="h-3.5 w-3.5" />
            <span>Restore Backup JSON</span>
            <input
              ref={restoreFileInputRef}
              type="file"
              accept=".json,application/json"
              disabled={!canEditSelected || isBusy}
              onChange={(e) => void handleSelectRestoreFile(e.target.files?.[0])}
              className="sr-only"
            />
          </label>

          <button
            type="button"
            onClick={() => {
              const csv = buildPatientDirectoryCsv(filteredPatients);
              triggerFileDownload(`patients_${selectedClinic.id}_${todayIstDateKey()}.csv`, csv, 'text/csv;charset=utf-8;');
              onNotify(`Exported ${filteredPatients.length} patient(s) to CSV.`);
            }}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[#D2E0E6] bg-white px-4 py-2 text-xs font-semibold text-[#172B3A] hover:bg-[#F5FAFC] cursor-pointer"
          >
            <Download className="h-3.5 w-3.5" />
            <span>Export Directory CSV</span>
          </button>
        </div>
      </div>

      {/* Patient Directory & Village Filtering */}
      <div className="rounded-2xl border border-[#D2E0E6] bg-white p-5 space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-bold text-[#172B3A]">
            Central Patient Directory ({patientRecords.length})
          </h3>
          <Users className="h-4 w-4 text-[#087F8C]" />
        </div>
        <div className="flex flex-wrap gap-1.5">
          {villages.map((v) => (
            <button
              key={v}
              type="button"
              onClick={() => setTargetVillageFilter(v)}
              className={`rounded-lg px-3 py-1 text-xs font-semibold border cursor-pointer ${
                targetVillageFilter === v
                  ? 'bg-[#173B57] text-white border-[#173B57]'
                  : 'bg-[#F5FAFC] text-[#172B3A] border-[#D2E0E6]'
              }`}
            >
              {v}
            </button>
          ))}
        </div>
        {filteredPatients.length === 0 ? (
          <p className="text-xs text-[#526A78]">No patients found in this village filter.</p>
        ) : (
          <div className="rounded-xl border border-[#D2E0E6] divide-y divide-[#E2E8F0]">
            {filteredPatients.slice(0, 10).map((pat) => (
              <div key={pat.id} className="px-3.5 py-2.5 flex items-center justify-between gap-2">
                <div>
                  <p className="text-sm font-semibold text-[#172B3A]">{pat.name}</p>
                  <p className="text-xs text-[#526A78]">
                    {pat.village} • {pat.mobileNumber}
                  </p>
                </div>
                <span className="rounded-md bg-[#E0F2F1] px-2 py-0.5 text-[11px] font-semibold text-[#00695C]">
                  {pat.whatsappConsent ? 'Opted-In' : 'Pending'}
                </span>
              </div>
            ))}
            {filteredPatients.length > 10 && (
              <p className="px-3.5 py-2 text-xs font-semibold text-[#087F8C]">
                + {filteredPatients.length - 10} more patients in {targetVillageFilter}
              </p>
            )}
          </div>
        )}
      </div>

      {/* Community Broadcast Campaigns */}
      <div className="rounded-2xl border border-[#D2E0E6] bg-white p-5 space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-bold text-[#172B3A]">Community Outreach & Campaigns</h3>
          <Megaphone className="h-4 w-4 text-[#087F8C]" />
        </div>
        <div className="flex flex-wrap gap-1.5">
          {[
            ['APPOINTMENT_REMINDER', 'Appointment Reminder'],
            ['HEALTH_CAMP', 'Health Camp / Event'],
            ['PREVENTIVE_HEALTH', 'Preventive Care'],
            ['WEATHER_ALERT', 'Seasonal Alert'],
          ].map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setCampaignType(key)}
              className={`rounded-lg px-2.5 py-1.5 text-xs font-semibold border cursor-pointer ${
                campaignType === key
                  ? 'bg-[#087F8C] text-white border-[#087F8C]'
                  : 'bg-[#F5FAFC] text-[#172B3A] border-[#D2E0E6]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        <input
          type="text"
          placeholder="Campaign Subject / Title"
          value={campaignTitle}
          onChange={(e) => setCampaignTitle(e.target.value.slice(0, 80))}
          className="w-full rounded-xl border border-[#D2E0E6] px-3 py-2 text-sm focus:border-[#087F8C] focus:outline-none"
        />
        <textarea
          rows={2}
          placeholder="Broadcast Message Content"
          value={campaignMessage}
          onChange={(e) => setCampaignMessage(e.target.value.slice(0, 300))}
          className="w-full rounded-xl border border-[#D2E0E6] px-3 py-2 text-sm focus:border-[#087F8C] focus:outline-none"
        />
        <button
          type="button"
          disabled={!canEditSelected || isBusy || !campaignTitle.trim() || !campaignMessage.trim()}
          onClick={async () => {
            await onSendCampaign(
              campaignType,
              campaignTitle.trim(),
              campaignMessage.trim(),
              targetVillageFilter,
              filteredPatients.length,
            );
            setCampaignTitle('');
            setCampaignMessage('');
          }}
          className="inline-flex items-center gap-1.5 rounded-xl bg-[#087F8C] px-4 py-2 text-xs font-semibold text-white hover:bg-[#066974] disabled:opacity-45 cursor-pointer"
        >
          <Megaphone className="h-3.5 w-3.5" />
          <span>
            Dispatch to {filteredPatients.length} Patients ({targetVillageFilter})
          </span>
        </button>
      </div>

      {/* WhatsApp & Kannada Voice Alerts */}
      <div className="rounded-2xl border border-[#D2E0E6] bg-white p-5 space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-bold text-[#172B3A]">WhatsApp Business & Kannada Voice Alerts</h3>
          <MessageSquare className="h-4 w-4 text-[#087F8C]" />
        </div>

        <label className="flex items-center justify-between rounded-xl border border-[#D2E0E6] bg-[#F5FAFC] px-3.5 py-2.5 cursor-pointer">
          <span className="text-sm font-semibold text-[#172B3A]">Enable WhatsApp Business API</span>
          <input
            type="checkbox"
            checked={selectedClinic.whatsappEnabled}
            disabled={!canEditSelected || isBusy}
            onChange={(e) =>
              void onUpdateOutreachSettings({
                whatsappEnabled: e.target.checked,
                whatsappApiKey: whatsappKeyInput,
              })
            }
            className="h-4 w-4 accent-[#087F8C]"
          />
        </label>

        <div className="flex gap-2">
          <input
            type="text"
            placeholder="WhatsApp Business API Key / Token"
            value={whatsappKeyInput}
            onChange={(e) => setWhatsappKeyInput(e.target.value.slice(0, 120))}
            className="flex-1 rounded-xl border border-[#D2E0E6] px-3 py-2 text-sm focus:border-[#087F8C] focus:outline-none"
          />
          {whatsappKeyInput !== selectedClinic.whatsappApiKey && (
            <button
              type="button"
              disabled={!canEditSelected || isBusy}
              onClick={() =>
                void onUpdateOutreachSettings({
                  whatsappEnabled: selectedClinic.whatsappEnabled,
                  whatsappApiKey: whatsappKeyInput,
                })
              }
              className="rounded-xl bg-[#087F8C] px-3.5 py-2 text-xs font-semibold text-white shrink-0 cursor-pointer"
            >
              Save Config
            </button>
          )}
        </div>

        <label className="flex items-center justify-between gap-3 rounded-xl border border-[#D2E0E6] bg-[#F5FAFC] px-3.5 py-2.5 cursor-pointer">
          <div>
            <p className="text-sm font-semibold text-[#172B3A]">Automatic Kannada Voice Readiness Alerts</p>
            <p className="text-xs text-[#526A78]">
              Announces "{DEFAULT_KANNADA_ANNOUNCEMENT}" for the next two eligible patients when consultation begins.
            </p>
          </div>
          <input
            type="checkbox"
            checked={selectedClinic.voiceAlertsEnabled}
            disabled={!canEditSelected || isBusy}
            onChange={(e) => void onUpdateOutreachSettings({ voiceAlertsEnabled: e.target.checked })}
            className="h-4 w-4 accent-[#087F8C] shrink-0"
          />
        </label>

        <button
          type="button"
          onClick={() => {
            const started = playKannadaReadinessAlert(DEFAULT_KANNADA_ANNOUNCEMENT);
            onNotify(
              started
                ? `Playing Kannada voice alert: ${DEFAULT_KANNADA_ANNOUNCEMENT}`
                : 'Browser Speech Synthesis unavailable for Kannada preview.',
              !started,
            );
          }}
          className="w-full inline-flex items-center justify-center gap-2 rounded-xl border border-[#087F8C] bg-white px-4 py-2 text-xs font-semibold text-[#087F8C] hover:bg-[#F0F6FA] cursor-pointer"
        >
          <Volume2 className="h-4 w-4" />
          <span>Test Local Kannada TTS Preview</span>
        </button>

        {voiceAlertLogs.length > 0 && (
          <div className="space-y-2 pt-2">
            <p className="text-xs font-bold uppercase tracking-wider text-[#526A78]">
              Recent Voice Alert Log ({voiceAlertLogs.length})
            </p>
            <div className="rounded-xl border border-[#D2E0E6] divide-y divide-[#E2E8F0]">
              {voiceAlertLogs.slice(0, 5).map((log) => (
                <div key={log.id} className="px-3.5 py-2.5 flex items-center justify-between gap-2">
                  <div>
                    <p className="text-xs font-bold text-[#172B3A]">
                      {log.queueLabel} • {log.patientName} (
                      {log.queuePosition === 1 ? '1st in line' : '2nd in line'})
                    </p>
                    <p className="text-[11px] text-[#526A78]">
                      {log.announcementText} · {log.timestamp}
                    </p>
                  </div>
                  <span className="rounded-md bg-[#E0F2F1] px-2 py-0.5 text-[11px] font-bold text-[#00695C]">
                    {log.deliveryStatus}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Restore Validation Modal */}
      {restoreValidation && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4">
          <div className="w-full max-w-md rounded-2xl border border-[#D2E0E6] bg-white p-5 space-y-4">
            <h3 className="text-lg font-bold text-[#172B3A]">Restore Clinic Data from Backup</h3>
            <div className="rounded-xl bg-[#E0F2F1] border border-[#B2DFDB] p-3.5 space-y-1 text-xs">
              <p className="font-bold text-[#00695C]">Backup Validated for {selectedClinic.clinicName}</p>
              <p className="font-mono-tabular">Backup Clinic ID: {restoreValidation.clinicId}</p>
              <p>Exported At: {restoreValidation.backupTimestamp}</p>
              <p>
                Patients to restore: {restoreValidation.patientCount} · Appointments in file:{' '}
                {restoreValidation.appointmentCount}
              </p>
            </div>
            <p className="text-xs text-[#526A78]">
              Confirming restores patient directory records strictly into {selectedClinic.clinicName} without affecting
              other clinics.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRestoreValidation(null)}
                className="rounded-xl border border-[#D2E0E6] px-4 py-2 text-sm font-semibold text-[#172B3A] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isBusy}
                onClick={async () => {
                  const raw = restoreValidation.rawJson;
                  setRestoreValidation(null);
                  await onRestoreBackupJson(raw);
                }}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#087F8C] px-4 py-2 text-sm font-semibold text-white hover:bg-[#066974] cursor-pointer"
              >
                <Check className="h-4 w-4" />
                <span>Confirm Restore</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

const AdminReassignModal: React.FC<{
  target: Appointment;
  doctors: DoctorProfile[];
  canEditSelected: boolean;
  isBusy: boolean;
  onClose: () => void;
  onConfirm: (appt: Appointment, doctorId: string, dateKey: string, reason: string) => Promise<void>;
}> = ({ target, doctors, canEditSelected, isBusy, onClose, onConfirm }) => {
  const activeDoctors = doctors.filter((d) => d.active && !d.isRemoved);
  const [docId, setDocId] = useState(
    () => activeDoctors.find((d) => d.id !== target.doctorId)?.id ?? activeDoctors[0]?.id ?? '',
  );
  const [dateKey, setDateKey] = useState(target.operatingDate);
  const [reason, setReason] = useState('');

  const valid =
    canEditSelected &&
    !isBusy &&
    docId.length > 0 &&
    /^\d{4}-\d{2}-\d{2}$/.test(dateKey) &&
    reason.trim().length >= 3;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4">
      <div className="w-full max-w-md rounded-2xl border border-[#D2E0E6] bg-white p-5 space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="text-lg font-bold text-[#172B3A]">Reassign Appointment</h3>
          <button type="button" onClick={onClose} className="text-[#526A78] hover:text-[#172B3A] cursor-pointer">
            <X className="h-5 w-5" />
          </button>
        </div>
        <p className="text-xs text-[#526A78]">
          Current: {target.doctorName || 'Unassigned'} · {getQueueLabel(target)}
        </p>
        <div className="flex flex-wrap gap-1.5">
          {activeDoctors.map((doc) => (
            <button
              key={doc.id}
              type="button"
              onClick={() => setDocId(doc.id)}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold border cursor-pointer ${
                docId === doc.id ? 'bg-[#087F8C] text-white border-[#087F8C]' : 'bg-[#F5FAFC] border-[#D2E0E6]'
              }`}
            >
              {doc.name} · {doc.specialization}
            </button>
          ))}
        </div>
        <input
          type="text"
          value={dateKey}
          onChange={(e) => setDateKey(e.target.value.replace(/[^0-9-]/g, '').slice(0, 10))}
          placeholder="YYYY-MM-DD"
          className="w-full rounded-xl border border-[#D2E0E6] px-3 py-2 text-sm font-mono-tabular focus:border-[#087F8C] focus:outline-none"
        />
        <textarea
          rows={2}
          placeholder="Reason for reassignment (min 3 chars)"
          value={reason}
          onChange={(e) => setReason(e.target.value.slice(0, 200))}
          className="w-full rounded-xl border border-[#D2E0E6] px-3 py-2 text-sm focus:border-[#087F8C] focus:outline-none"
        />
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
            disabled={!valid}
            onClick={() => void onConfirm(target, docId, dateKey, reason.trim())}
            className="rounded-xl bg-[#087F8C] px-4 py-2 text-sm font-semibold text-white hover:bg-[#066974] disabled:opacity-45 cursor-pointer"
          >
            Confirm Reassignment
          </button>
        </div>
      </div>
    </div>
  );
};
