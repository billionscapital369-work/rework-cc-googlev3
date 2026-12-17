import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import {
  AppLanguage,
  AppRole,
  AvailabilityStatus,
  BookingOutcome,
  Clinic,
  DoctorLocationStatus,
  DoctorProfile,
  FeedbackBanner,
  ReceptionistProfile,
  clinicHasDoctorAccess,
  clinicHasReceptionAccess,
} from './domain/models';
import {
  buildLicenceDisplayState,
  type LicenceVerificationOutcome,
  type LicensedSession,
} from './domain/licenseEvaluator';
import { todayIstDateKey } from './domain/queueRules';
import { getStrings } from './localization/strings';
import {
  AuthUserSession,
  ClinicDataState,
  CreateClinicInput,
  DEMO_USERS,
  DemoPersona,
  UpdateClinicInput,
  bookOnlineAppointment,
  cancelOwnAppointment,
  completeCurrentConsultation,
  createClinic,
  getDemoLicensedSession,
  localStore,
  markAbsentPatientReturned,
  markPatientAbsent,
  markUpiPaymentInitiated,
  reassignAppointment,
  recordDailyRegisterClosure,
  registerWalkInAppointment,
  removeDoctor,
  resetDoctorAvailabilityPlan,
  restoreClinicDirectoryFromJson,
  saveDoctor,
  saveDoctorAvailabilityPlanRange,
  saveReceptionist,
  sendCampaign,
  sendManualPatientVoiceAlert,
  sendNextQueueVoiceAlerts,
  setDoctorActive,
  setReceptionistActive,
  signInWithGoogleFirebase,
  signOutFirebase,
  startConsultationForPatient,
  subscribeToClinicState,
  toggleEmergencyPriority,
  updateClinicOutreachSettings,
  updateClinicSettings,
  updateConsultationSessionState,
  updateDoctorCurrentLocation,
  verifyArrivalAndPayment,
  verifyLicensedSession,
  signInWithCloudflarePassword,
  registerWithCloudflarePassword,
  resetCloudflarePassword,
  claimCloudflareAccount,
  restoreCloudflareSession,
  signOutCloudflare,
} from './services/clinicRepository';
import { isCloudflareBackendEnabled } from './services/backendConfig';
import { firebaseAuth, isFirebaseConfigured } from './services/firebaseClient';
import { AuthScreen, LicenceGateScreen } from './components/AuthScreen';
import { LanguageSwitcher } from './components/StatusComponents';
import { PatientBookingScreen } from './components/PatientBookingScreen';
import { DoctorDashboardScreen } from './components/DoctorDashboardScreen';
import { ReceptionistScreen } from './components/ReceptionistScreen';
import { ClinicAdminScreen } from './components/ClinicAdminScreen';
import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  ClipboardList,
  LogOut,
  ShieldCheck,
  Stethoscope,
  UserCheck,
  X,
} from 'lucide-react';

const EMPTY_DATA_STATE: ClinicDataState = {
  clinics: [],
  doctors: [],
  receptionists: [],
  availabilityPlans: [],
  doctorAvailabilityPlans: [],
  myAppointments: [],
  staffAppointments: [],
  auditLogs: [],
  patientDirectory: [],
  voiceAlertLogs: [],
};

function defaultRoleForPersona(persona?: DemoPersona): AppRole {
  switch (persona) {
    case 'ADMIN_OWNER':
      return AppRole.ADMIN;
    case 'DOCTOR_TWO':
      return AppRole.DOCTOR;
    case 'RECEPTIONIST':
      return AppRole.RECEPTIONIST;
    case 'PATIENT':
    default:
      return AppRole.PATIENT;
  }
}

export function App() {
  const cfModeEnabled = isCloudflareBackendEnabled();
  const [userSession, setUserSession] = useState<AuthUserSession | null>(null);
  const [isInitializingAuth, setIsInitializingAuth] = useState<boolean>(cfModeEnabled || isFirebaseConfigured);
  const [isSigningIn, setIsSigningIn] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [licenceOutcome, setLicenceOutcome] = useState<LicenceVerificationOutcome | null>(null);
  const [licensedSession, setLicensedSession] = useState<LicensedSession | null>(null);
  const [isCheckingLicence, setIsCheckingLicence] = useState(false);

  const [language, setLanguage] = useState<AppLanguage>(() => {
    try {
      const saved = localStorage.getItem('clinicqueue_lang');
      if (saved && (Object.values(AppLanguage) as string[]).includes(saved)) {
        return saved as AppLanguage;
      }
    } catch {
      // ignore
    }
    return AppLanguage.ENGLISH;
  });

  const [activeRole, setActiveRole] = useState<AppRole>(AppRole.PATIENT);
  const [selectedClinicId, setSelectedClinicId] = useState<string | null>(null);
  const [selectedDateKey, setSelectedDateKey] = useState<string>(() => todayIstDateKey());
  const [dataState, setDataState] = useState<ClinicDataState>(EMPTY_DATA_STATE);
  const [lastBookingOutcome, setLastBookingOutcome] = useState<BookingOutcome | null>(null);
  const [isBusy, setIsBusy] = useState(false);
  const [banner, setBanner] = useState<FeedbackBanner | null>(null);
  const bannerTimerRef = useRef<number | null>(null);

  const strings = useMemo(() => getStrings(language), [language]);

  const notify = useCallback((message: string, isError: boolean = false) => {
    if (bannerTimerRef.current !== null) {
      window.clearTimeout(bannerTimerRef.current);
    }
    const id = Date.now();
    setBanner({ id, message, isError });
    bannerTimerRef.current = window.setTimeout(() => {
      setBanner((prev) => (prev?.id === id ? null : prev));
    }, 5500);
  }, []);

  const handleSelectLanguage = useCallback((lang: AppLanguage) => {
    setLanguage(lang);
    try {
      localStorage.setItem('clinicqueue_lang', lang);
    } catch {
      // ignore
    }
  }, []);

  const runLicenceCheck = useCallback(async (session?: AuthUserSession | null) => {
    setIsCheckingLicence(true);
    const outcome = await verifyLicensedSession(session);
    setIsCheckingLicence(false);
    setLicenceOutcome(outcome);
    if (outcome.kind === 'ACTIVE') {
      setLicensedSession(outcome.session);
    } else {
      setLicensedSession(null);
    }
  }, []);

  // Listen to Firebase Auth or restore Cloudflare session depending on configured backend mode
  useEffect(() => {
    if (cfModeEnabled) {
      let active = true;
      void (async () => {
        const session = await restoreCloudflareSession();
        if (!active) return;
        setIsInitializingAuth(false);
        if (session) {
          setUserSession(session);
          void runLicenceCheck(session);
        }
      })();
      return () => {
        active = false;
      };
    }

    if (!isFirebaseConfigured || !firebaseAuth) {
      setIsInitializingAuth(false);
      return;
    }
    const unsub = onAuthStateChanged(firebaseAuth, (fbUser) => {
      setIsInitializingAuth(false);
      if (fbUser) {
        const session: AuthUserSession = {
          mode: 'firebase',
          uid: fbUser.uid,
          email: fbUser.email ?? '',
          displayName: fbUser.displayName ?? fbUser.email ?? 'User',
        };
        setUserSession(session);
        void runLicenceCheck(session);
      } else {
        setUserSession((prev) => (prev?.mode === 'local' ? prev : null));
        setLicenceOutcome(null);
        setLicensedSession(null);
      }
    });
    return () => unsub();
  }, [cfModeEnabled, runLicenceCheck]);

  // Subscribe to clinic state once authenticated & licensed
  useEffect(() => {
    if (!userSession) {
      setDataState(EMPTY_DATA_STATE);
      return;
    }
    if ((userSession.mode === 'firebase' || userSession.mode === 'cloudflare') && !licensedSession?.active) {
      return;
    }
    const unsub = subscribeToClinicState(
      userSession,
      selectedClinicId,
      false,
      (patch) => setDataState((prev) => ({ ...prev, ...patch })),
      (msg) => notify(msg, true),
    );
    return () => unsub();
  }, [userSession, licensedSession?.active, selectedClinicId, notify]);

  const selectedClinic: Clinic | null = useMemo(
    () => dataState.clinics.find((c) => c.id === selectedClinicId) ?? dataState.clinics[0] ?? null,
    [dataState.clinics, selectedClinicId],
  );

  // Sync selectedClinicId once clinics arrive
  useEffect(() => {
    if (selectedClinic && selectedClinic.id !== selectedClinicId) {
      setSelectedClinicId(selectedClinic.id);
    }
  }, [selectedClinic, selectedClinicId]);

  const linkedDoctorProfile: DoctorProfile | null = useMemo(() => {
    if (!userSession) return null;
    const activeNonRemoved = dataState.doctors.filter((d) => !d.isRemoved);
    return (
      activeNonRemoved.find(
        (d) =>
          (d.uid && d.uid === userSession.uid) ||
          (d.email && userSession.email && d.email.toLowerCase() === userSession.email.toLowerCase()),
      ) ?? null
    );
  }, [dataState.doctors, userSession]);

  const hasAdminAccess = useMemo(() => {
    if (!userSession) return false;
    if (!selectedClinic) return true;
    return selectedClinic.ownerUid === userSession.uid;
  }, [selectedClinic, userSession]);

  const hasDoctorAccess = useMemo(() => {
    if (!userSession || !selectedClinic) return false;
    return (
      hasAdminAccess ||
      clinicHasDoctorAccess(selectedClinic, userSession.uid) ||
      Boolean(linkedDoctorProfile)
    );
  }, [userSession, selectedClinic, hasAdminAccess, linkedDoctorProfile]);

  const hasReceptionAccess = useMemo(() => {
    if (!userSession || !selectedClinic) return false;
    const matchedRec = dataState.receptionists.some(
      (r) =>
        r.active &&
        ((r.uid && r.uid === userSession.uid) ||
          (r.email && userSession.email && r.email.toLowerCase() === userSession.email.toLowerCase())),
    );
    return hasAdminAccess || clinicHasReceptionAccess(selectedClinic, userSession.uid) || matchedRec;
  }, [userSession, selectedClinic, hasAdminAccess, dataState.receptionists]);

  // Keep activeRole valid when switching personas or clinics
  useEffect(() => {
    if (!userSession) return;
    if (activeRole === AppRole.DOCTOR && selectedClinic && !hasDoctorAccess) {
      setActiveRole(AppRole.PATIENT);
    } else if (activeRole === AppRole.RECEPTIONIST && selectedClinic && !hasReceptionAccess) {
      setActiveRole(AppRole.PATIENT);
    } else if (activeRole === AppRole.ADMIN && selectedClinic && !hasAdminAccess) {
      setActiveRole(AppRole.PATIENT);
    }
  }, [userSession, selectedClinic, activeRole, hasDoctorAccess, hasReceptionAccess, hasAdminAccess]);

  const handleGoogleSignIn = async () => {
    setAuthError(null);
    setIsSigningIn(true);
    try {
      const session = await signInWithGoogleFirebase();
      setUserSession(session);
      setActiveRole(AppRole.PATIENT);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Sign-in failed.');
    } finally {
      setIsSigningIn(false);
    }
  };

  const handleCloudflareSignIn = async (email: string, password: string) => {
    setAuthError(null);
    setIsSigningIn(true);
    try {
      const session = await signInWithCloudflarePassword(email, password);
      setUserSession(session);
      setActiveRole(
        session.role === 'ADMIN' || session.role === 'OWNER'
          ? AppRole.ADMIN
          : session.role === 'DOCTOR'
            ? AppRole.DOCTOR
            : session.role === 'RECEPTIONIST'
              ? AppRole.RECEPTIONIST
              : AppRole.PATIENT,
      );
      void runLicenceCheck(session);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Sign-in failed.');
    } finally {
      setIsSigningIn(false);
    }
  };

  const handleCloudflareRegister = async (email: string, password: string) => {
    setAuthError(null);
    setIsSigningIn(true);
    try {
      const session = await registerWithCloudflarePassword(email, password);
      setUserSession(session);
      setActiveRole(AppRole.PATIENT);
      void runLicenceCheck(session);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Registration failed.');
    } finally {
      setIsSigningIn(false);
    }
  };

  const handleCloudflareReset = async (resetToken: string, newPassword: string) => {
    setAuthError(null);
    setIsSigningIn(true);
    try {
      await resetCloudflarePassword(resetToken, newPassword);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Password reset failed.');
      throw err;
    } finally {
      setIsSigningIn(false);
    }
  };

  const handleCloudflareClaim = async (params: { claimToken: string; idToken: string; newPassword: string }) => {
    setAuthError(null);
    setIsSigningIn(true);
    try {
      await claimCloudflareAccount(params);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Account claim failed.');
      throw err;
    } finally {
      setIsSigningIn(false);
    }
  };

  const handleEnterLocalPersona = (persona: DemoPersona) => {
    const demoUser = DEMO_USERS[persona];
    setAuthError(null);
    setUserSession(demoUser);
    setLicensedSession(getDemoLicensedSession());
    setLicenceOutcome({ kind: 'ACTIVE', session: getDemoLicensedSession() });
    setActiveRole(defaultRoleForPersona(persona));
    setLastBookingOutcome(null);
  };

  const handleSignOut = async () => {
    if (userSession?.mode === 'firebase') {
      await signOutFirebase();
    } else if (userSession?.mode === 'cloudflare') {
      await signOutCloudflare();
    }
    setUserSession(null);
    setLicensedSession(null);
    setLicenceOutcome(null);
    setLastBookingOutcome(null);
    setActiveRole(AppRole.PATIENT);
  };

  const withBusy = async (task: () => Promise<void>) => {
    setIsBusy(true);
    try {
      await task();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Operation failed.', true);
    } finally {
      setIsBusy(false);
    }
  };

  const licenceDisplay = useMemo(
    () => buildLicenceDisplayState(licensedSession),
    [licensedSession],
  );

  // Loading auth
  if (isInitializingAuth) {
    return (
      <div className="min-h-screen bg-[#F5FAFC] flex items-center justify-center p-6">
        <div className="text-center space-y-2">
          <div className="mx-auto h-10 w-10 rounded-xl bg-[#087F8C] animate-pulse" />
          <p className="text-sm font-semibold text-[#526A78]">Initializing ClinicQueue…</p>
        </div>
      </div>
    );
  }

  // Signed-out screen
  if (!userSession) {
    return (
      <AuthScreen
        strings={strings}
        selectedLanguage={language}
        onSelectLanguage={handleSelectLanguage}
        isSigningIn={isSigningIn}
        authError={authError}
        onGoogleSignIn={() => void handleGoogleSignIn()}
        onCloudflareSignIn={handleCloudflareSignIn}
        onCloudflareRegister={handleCloudflareRegister}
        onCloudflareResetPassword={handleCloudflareReset}
        onCloudflareClaimAccount={handleCloudflareClaim}
        onEnterDemoMode={handleEnterLocalPersona}
      />
    );
  }

  // Licence gate for Firebase or Cloudflare mode
  if ((userSession.mode === 'firebase' || userSession.mode === 'cloudflare') && (!licensedSession?.active || licenceOutcome?.kind !== 'ACTIVE')) {
    const gateTitle =
      licenceOutcome?.kind === 'REJECTED' ? `Licence ${licenceOutcome.status}` : 'ClinicQueue Licence Verification';
    const gateMessage =
      licenceOutcome?.kind === 'REJECTED' || licenceOutcome?.kind === 'TEMPORARY_FAILURE'
        ? licenceOutcome.message
        : 'Checking your ClinicQueue licence session…';
    return (
      <LicenceGateScreen
        title={gateTitle}
        message={gateMessage}
        userEmail={userSession.email}
        isBusy={isCheckingLicence}
        onRetry={() => void runLicenceCheck(userSession)}
        onSignOut={() => void handleSignOut()}
        onSwitchToDemo={() => handleEnterLocalPersona('ADMIN_OWNER')}
      />
    );
  }

  const visibleRoles: { role: AppRole; label: string; icon: React.ReactNode }[] = [
    { role: AppRole.PATIENT, label: strings.navPatient, icon: <UserCheck className="h-4 w-4" /> },
  ];
  if (hasDoctorAccess) {
    visibleRoles.push({ role: AppRole.DOCTOR, label: strings.navDoctor, icon: <Stethoscope className="h-4 w-4" /> });
  }
  if (hasReceptionAccess) {
    visibleRoles.push({
      role: AppRole.RECEPTIONIST,
      label: strings.navReception,
      icon: <ClipboardList className="h-4 w-4" />,
    });
  }
  if (hasAdminAccess || !selectedClinic) {
    visibleRoles.push({ role: AppRole.ADMIN, label: strings.navAdmin, icon: <ShieldCheck className="h-4 w-4" /> });
  }

  return (
    <div className="min-h-screen bg-[#F5FAFC] flex flex-col">
      {/* Top Clinical Navigation Bar */}
      <header className="sticky top-0 z-30 border-b border-[#D2E0E6] bg-white/95 backdrop-blur no-print">
        <div className="mx-auto max-w-6xl px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          {/* Brand + Clinic Switcher */}
          <div className="flex items-center gap-3 min-w-0">
            <div className="h-9 w-9 rounded-xl bg-[#087F8C] text-white flex items-center justify-center shrink-0 overflow-hidden">
              {selectedClinic?.logoImageData ? (
                <img
                  src={selectedClinic.logoImageData}
                  alt={selectedClinic.clinicName}
                  className="h-full w-full object-cover"
                />
              ) : (
                <Building2 className="h-5 w-5" />
              )}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h1 className="text-base font-bold text-[#172B3A] truncate">
                  {selectedClinic ? selectedClinic.clinicName : strings.appTitle}
                </h1>
                <span className="hidden sm:inline-block rounded-md bg-[#E0F2F1] px-2 py-0.5 text-[10px] font-bold text-[#087F8C] whitespace-nowrap">
                  {userSession.mode === 'local' ? 'Local Workspace' : 'Live Synced'}
                </span>
              </div>
              {dataState.clinics.length > 1 ? (
                <select
                  value={selectedClinic?.id ?? ''}
                  onChange={(e) => setSelectedClinicId(e.target.value)}
                  className="text-xs font-medium text-[#526A78] bg-transparent focus:outline-none cursor-pointer"
                >
                  {dataState.clinics.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.clinicName} ({c.townOrCity})
                    </option>
                  ))}
                </select>
              ) : (
                <p className="text-xs text-[#526A78] truncate">
                  {selectedClinic ? selectedClinic.townOrCity : strings.appSubtitle}
                </p>
              )}
            </div>
          </div>

          {/* Right Controls: Language, Demo Persona Switcher, Sign Out */}
          <div className="flex flex-wrap items-center gap-2">
            {userSession.mode === 'local' && (
              <select
                aria-label="Switch workspace persona"
                value={userSession.demoPersona ?? 'PATIENT'}
                onChange={(e) => handleEnterLocalPersona(e.target.value as DemoPersona)}
                className="rounded-lg border border-[#D2E0E6] bg-[#F5FAFC] px-2.5 py-1.5 text-xs font-semibold text-[#173B57] focus:border-[#087F8C] focus:outline-none cursor-pointer"
              >
                <option value="ADMIN_OWNER">Role: Owner / Dr. Ramesh (DR001)</option>
                <option value="DOCTOR_TWO">Role: Dr. Anjali (DR002)</option>
                <option value="RECEPTIONIST">Role: Reception Desk</option>
                <option value="PATIENT">Role: Patient Portal</option>
              </select>
            )}

            <LanguageSwitcher selected={language} onSelect={handleSelectLanguage} />

            <button
              type="button"
              onClick={() => void handleSignOut()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#D2E0E6] bg-white px-2.5 py-1.5 text-xs font-semibold text-[#526A78] hover:text-[#C62828] hover:border-[#FFCDD2] whitespace-nowrap shrink-0 cursor-pointer"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">{strings.signOut}</span>
            </button>
          </div>
        </div>

        {/* Role Tabs Row */}
        <div className="mx-auto max-w-6xl px-4 pb-2.5 flex items-center gap-1.5 overflow-x-auto">
          {visibleRoles.map((item) => {
            const active = activeRole === item.role;
            return (
              <button
                key={item.role}
                type="button"
                onClick={() => setActiveRole(item.role)}
                className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs font-semibold whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                  active
                    ? 'bg-[#173B57] text-white'
                    : 'bg-[#F5FAFC] text-[#526A78] border border-[#D2E0E6] hover:text-[#172B3A]'
                }`}
              >
                {item.icon}
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>
      </header>

      {/* Licence Expiry Reminder Banner (<= 15 days) */}
      {licenceDisplay.showExpiryReminder && (
        <div className="bg-[#FFF8E1] border-b border-[#FFE082] px-4 py-2 text-xs font-semibold text-[#8D5200] flex items-center justify-center gap-2 no-print">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>
            ClinicQueue licence expires in {licenceDisplay.daysRemaining} day(s) ({licenceDisplay.expiryDisplay}).
            Please renew to avoid interruption.
          </span>
        </div>
      )}

      {/* Dismissible Feedback Toast Banner */}
      {banner && (
        <div className="mx-auto w-full max-w-5xl px-4 pt-4 no-print">
          <div
            className={`rounded-xl border px-4 py-2.5 text-sm font-medium flex items-center justify-between gap-3 ${
              banner.isError
                ? 'bg-[#FFEBEE] border-[#FFCDD2] text-[#C62828]'
                : 'bg-[#E8F5E9] border-[#A5D6A7] text-[#1B5E20]'
            }`}
          >
            <div className="flex items-center gap-2 min-w-0">
              {banner.isError ? (
                <AlertTriangle className="h-4 w-4 shrink-0" />
              ) : (
                <CheckCircle2 className="h-4 w-4 shrink-0" />
              )}
              <span>{banner.message}</span>
            </div>
            <button
              type="button"
              onClick={() => setBanner(null)}
              className="opacity-70 hover:opacity-100 shrink-0 cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}

      {/* Active Screen Content */}
      <main className="flex-1">
        {activeRole === AppRole.PATIENT && (
          <PatientBookingScreen
            selectedClinic={selectedClinic}
            doctors={dataState.doctors}
            selectedDateKey={selectedDateKey}
            doctorAvailabilityPlans={dataState.doctorAvailabilityPlans}
            availabilityPlans={dataState.availabilityPlans}
            myAppointments={dataState.myAppointments}
            lastBookingOutcome={lastBookingOutcome}
            isBusy={isBusy}
            strings={strings}
            onSelectDate={setSelectedDateKey}
            onConfirmBooking={({ clinic, doctor, dateKey, patientName, mobile, village, ownership, upiOpened }) =>
              withBusy(async () => {
                const outcome = await bookOnlineAppointment(
                  userSession,
                  clinic,
                  doctor,
                  dateKey,
                  patientName,
                  mobile,
                  village,
                  ownership,
                  upiOpened,
                );
                setLastBookingOutcome(outcome);
                notify(
                  outcome.reusedExisting
                    ? `${strings.duplicateReusedNotice} (${outcome.appointment.queueLabel})`
                    : `${strings.bookingConfirmedBanner}: ${outcome.appointment.queueLabel}`,
                );
              })
            }
            onStartNewFamilyBooking={() => setLastBookingOutcome(null)}
            onMarkUpiInitiated={(clinicId, appointmentId) =>
              withBusy(async () => {
                await markUpiPaymentInitiated(userSession, clinicId, appointmentId);
                notify('Marked UPI app opened. Reception will verify payment at clinic.');
              })
            }
            onCancelBooking={(clinicId, appointmentId) =>
              withBusy(async () => {
                await cancelOwnAppointment(userSession, clinicId, appointmentId);
                notify('Appointment cancelled.');
              })
            }
            onNavigateToAdmin={() => setActiveRole(AppRole.ADMIN)}
          />
        )}

        {activeRole === AppRole.DOCTOR && (
          <DoctorDashboardScreen
            clinic={selectedClinic}
            currentUserId={userSession.uid}
            currentUserEmail={userSession.email}
            hasAdminAccess={hasAdminAccess}
            hasDoctorAccess={hasDoctorAccess}
            doctors={dataState.doctors}
            linkedDoctorProfile={linkedDoctorProfile}
            selectedDateKey={selectedDateKey}
            allStaffAppointments={dataState.staffAppointments}
            doctorAvailabilityPlans={dataState.doctorAvailabilityPlans}
            isBusy={isBusy}
            strings={strings}
            onSelectDate={setSelectedDateKey}
            onStartConsultation={(clinic, appt, prevInChamber, docProfile) =>
              withBusy(async () => {
                await startConsultationForPatient(userSession, clinic, appt, prevInChamber, docProfile);
                const voiceLogs = await sendNextQueueVoiceAlerts(
                  userSession,
                  clinic,
                  docProfile,
                  appt.id,
                  dataState.staffAppointments.filter((a) => a.operatingDate === appt.operatingDate),
                );
                notify(
                  voiceLogs.length > 0
                    ? `Started ${appt.queueLabel} & alerted next ${voiceLogs.length} patient(s) in Kannada.`
                    : `Started consultation for ${appt.queueLabel} (${appt.patientName}).`,
                );
              })
            }
            onCompleteConsultation={(clinic, appt, docProfile) =>
              withBusy(async () => {
                await completeCurrentConsultation(userSession, clinic, appt, docProfile);
                notify(`Completed consultation for ${appt.queueLabel}.`);
              })
            }
            onUpdateSessionState={(clinic, status, dateKey, extendedNote, docProfile) =>
              withBusy(async () => {
                await updateConsultationSessionState(
                  userSession,
                  clinic,
                  status,
                  dateKey,
                  extendedNote,
                  docProfile,
                );
                notify(`Consultation status updated to ${status.replace(/_/g, ' ')}.`);
              })
            }
            onMarkAbsent={(clinic, appt, docProfile) =>
              withBusy(async () => {
                await markPatientAbsent(userSession, clinic, appt, 'DOCTOR', docProfile);
                notify(`Marked ${appt.queueLabel} absent.`);
              })
            }
            onMarkAbsentReturned={(clinic, appt) =>
              withBusy(async () => {
                await markAbsentPatientReturned(userSession, clinic, appt, 'DOCTOR');
                notify(`${appt.queueLabel} marked returned with priority.`);
              })
            }
            onToggleEmergency={(clinic, appt) =>
              withBusy(async () => {
                await toggleEmergencyPriority(userSession, clinic, appt);
                notify(
                  appt.emergencyPriority
                    ? `Removed emergency priority from ${appt.queueLabel}.`
                    : `Marked ${appt.queueLabel} as EMERGENCY priority.`,
                );
              })
            }
            onUpdateDoctorLocation={(clinic, loc, docProfile) =>
              withBusy(async () => {
                await updateDoctorCurrentLocation(userSession, clinic, loc, docProfile);
                notify(`Doctor status updated to ${strings.locationLabel(loc)}.`);
              })
            }
            onSaveDoctorAvailabilityPlan={(clinic, docProfile, start, end, status, retDate, note) =>
              withBusy(async () => {
                const count = await saveDoctorAvailabilityPlanRange(
                  userSession,
                  clinic,
                  docProfile,
                  start,
                  end,
                  status,
                  retDate,
                  note,
                );
                notify(`Saved availability plan for ${count} day(s).`);
              })
            }
            onResetDoctorAvailabilityPlan={(clinic, docProfile, dateKeys) =>
              withBusy(async () => {
                const count = await resetDoctorAvailabilityPlan(userSession, clinic, docProfile, dateKeys);
                notify(`Cleared ${count} availability override(s).`);
              })
            }
            onNotifyNextPatients={(clinic, docProfile, currentApptId, appointments) =>
              withBusy(async () => {
                const voiceLogs = await sendNextQueueVoiceAlerts(
                  userSession,
                  clinic,
                  docProfile,
                  currentApptId,
                  appointments,
                );
                notify(
                  voiceLogs.length > 0
                    ? `Alerted next ${voiceLogs.length} patient(s) in Kannada.`
                    : 'Next eligible patients already alerted for this turn.',
                );
              })
            }
            onSendManualVoiceAlert={(clinic, appt, docProfile) =>
              withBusy(async () => {
                await sendManualPatientVoiceAlert(userSession, clinic, appt, docProfile);
                notify(`Sent Kannada voice readiness alert for ${appt.queueLabel} (${appt.patientName}).`);
              })
            }
            onNavigateToAdmin={() => setActiveRole(AppRole.ADMIN)}
          />
        )}

        {activeRole === AppRole.RECEPTIONIST && (
          <ReceptionistScreen
            clinic={selectedClinic}
            currentUserId={userSession.uid}
            currentUserEmail={userSession.email}
            hasReceptionAccess={hasReceptionAccess}
            selectedDateKey={selectedDateKey}
            allStaffAppointments={dataState.staffAppointments}
            doctorAvailabilityPlans={dataState.doctorAvailabilityPlans}
            availabilityPlans={dataState.availabilityPlans}
            auditLogs={dataState.auditLogs}
            doctors={dataState.doctors}
            isBusy={isBusy}
            strings={strings}
            onSelectDate={setSelectedDateKey}
            onRegisterWalkIn={(params) =>
              withBusy(async () => {
                const outcome = await registerWalkInAppointment(userSession, params);
                notify(
                  outcome.reusedExisting
                    ? `Existing walk-in found — reused ${outcome.appointment.queueLabel}.`
                    : `Registered walk-in ${outcome.appointment.queueLabel} (${outcome.appointment.patientName}).`,
                );
              })
            }
            onVerifyArrivalAndPayment={(params) =>
              withBusy(async () => {
                await verifyArrivalAndPayment(
                  userSession,
                  params.clinic,
                  params.appointment,
                  params.arrived,
                  params.paymentStatus,
                  params.paymentMethod,
                  params.paidAmountInr,
                  params.refundedAmountInr,
                  params.paymentReference,
                );
                notify(`Saved verification for ${params.appointment.queueLabel}.`);
              })
            }
            onReassignAppointment={(clinic, appt, doctorId, operatingDate, reason) =>
              withBusy(async () => {
                const newLabel = await reassignAppointment(
                  userSession,
                  clinic.id,
                  appt.id,
                  doctorId,
                  operatingDate,
                  reason,
                );
                notify(`Reassigned ${appt.patientName} to ${newLabel}.`);
              })
            }
            onMarkAbsent={(clinic, appt) =>
              withBusy(async () => {
                await markPatientAbsent(userSession, clinic, appt, 'RECEPTIONIST', null);
                notify(`Marked ${appt.queueLabel} absent.`);
              })
            }
            onMarkReturned={(clinic, appt) =>
              withBusy(async () => {
                await markAbsentPatientReturned(userSession, clinic, appt, 'RECEPTIONIST');
                notify(`${appt.queueLabel} marked returned with priority.`);
              })
            }
            onCloseDailyRegister={(clinic, operatingDate, appointments) =>
              withBusy(async () => {
                await recordDailyRegisterClosure(userSession, clinic, operatingDate, appointments);
                notify(`Daily Register closed for ${operatingDate}.`);
              })
            }
            onNavigateToAdmin={() => setActiveRole(AppRole.ADMIN)}
            onNotify={notify}
          />
        )}

        {activeRole === AppRole.ADMIN && (
          <ClinicAdminScreen
            selectedClinic={selectedClinic}
            currentUserId={userSession.uid}
            currentUserEmail={userSession.email}
            hasAdminAccess={hasAdminAccess}
            isLocalMode={userSession.mode === 'local'}
            isBusy={isBusy}
            strings={strings}
            licenceDisplay={licenceDisplay}
            doctors={dataState.doctors}
            doctorAvailabilityPlans={dataState.doctorAvailabilityPlans}
            receptionists={dataState.receptionists}
            appointments={dataState.staffAppointments}
            patientDirectory={dataState.patientDirectory}
            voiceAlertLogs={dataState.voiceAlertLogs}
            onRefreshLicence={() => {
              if (userSession.mode === 'firebase') {
                void runLicenceCheck();
              } else {
                notify('Local Clinic Workspace licence is active.');
              }
            }}
            onCreateClinic={(input: CreateClinicInput) =>
              withBusy(async () => {
                const id = await createClinic(userSession, input);
                setSelectedClinicId(id);
                notify(`Clinic "${input.clinicName}" created.`);
              })
            }
            onUpdateClinic={(input: UpdateClinicInput) =>
              withBusy(async () => {
                await updateClinicSettings(userSession, input);
                notify('Clinic settings saved.');
              })
            }
            onSaveDoctor={(clinicId: string, doctor: DoctorProfile) =>
              withBusy(async () => {
                await saveDoctor(userSession, clinicId, doctor);
                notify(`Saved doctor profile for ${doctor.name}.`);
              })
            }
            onSetDoctorActive={(clinicId: string, doctorId: string, active: boolean) =>
              withBusy(async () => {
                await setDoctorActive(userSession, clinicId, doctorId, active);
                notify(active ? 'Doctor activated for bookings.' : 'Doctor paused.');
              })
            }
            onRemoveDoctor={(clinicId: string, doctorId: string) =>
              withBusy(async () => {
                await removeDoctor(userSession, clinicId, doctorId);
                notify('Doctor removed and number released for reuse.');
              })
            }
            onUpdateDoctorLocation={(clinic: Clinic, status: DoctorLocationStatus, doctor: DoctorProfile) =>
              withBusy(async () => {
                await updateDoctorCurrentLocation(userSession, clinic, status, doctor);
                notify(`${doctor.name} status updated to ${strings.locationLabel(status)}.`);
              })
            }
            onSaveDoctorAvailabilityPlan={(
              clinic: Clinic,
              doctor: DoctorProfile,
              start: string,
              end: string,
              status: AvailabilityStatus,
              retDate: string,
              note: string,
            ) =>
              withBusy(async () => {
                const count = await saveDoctorAvailabilityPlanRange(
                  userSession,
                  clinic,
                  doctor,
                  start,
                  end,
                  status,
                  retDate,
                  note,
                );
                notify(`Saved ${count} availability date(s) for ${doctor.name}.`);
              })
            }
            onResetDoctorAvailabilityPlan={(clinic: Clinic, doctor: DoctorProfile, dateKeys: string[]) =>
              withBusy(async () => {
                const count = await resetDoctorAvailabilityPlan(userSession, clinic, doctor, dateKeys);
                notify(`Cleared ${count} availability override(s) for ${doctor.name}.`);
              })
            }
            onSaveReceptionist={(clinicId: string, rec: ReceptionistProfile) =>
              withBusy(async () => {
                await saveReceptionist(userSession, clinicId, rec);
                notify(`Saved receptionist ${rec.name}.`);
              })
            }
            onSetReceptionistActive={(clinicId: string, recId: string, active: boolean) =>
              withBusy(async () => {
                await setReceptionistActive(userSession, clinicId, recId, active);
                notify(active ? 'Receptionist activated.' : 'Receptionist paused.');
              })
            }
            onReassignAppointment={(clinic, appt, doctorId, operatingDate, reason) =>
              withBusy(async () => {
                const newLabel = await reassignAppointment(
                  userSession,
                  clinic.id,
                  appt.id,
                  doctorId,
                  operatingDate,
                  reason,
                );
                notify(`Reassigned ${appt.patientName} to ${newLabel}.`);
              })
            }
            onUpdateOutreachSettings={(clinicId, patch) =>
              withBusy(async () => {
                await updateClinicOutreachSettings(userSession, clinicId, patch);
                notify('Outreach & alert settings updated.');
              })
            }
            onSendCampaign={(clinic, type, title, message, targetVillage, count) =>
              withBusy(async () => {
                await sendCampaign(userSession, clinic.id, type, title, message, targetVillage, count);
                notify(`Broadcast "${title}" dispatched to ${count} patient(s) in ${targetVillage}.`);
              })
            }
            onRestoreBackupJson={(clinic, rawJson) =>
              withBusy(async () => {
                const count = await restoreClinicDirectoryFromJson(userSession, clinic, rawJson);
                notify(`Restored ${count} patient record(s) into ${clinic.clinicName}.`);
              })
            }
            onResetLocalDemo={() => {
              localStore.resetDemo();
              notify('Reset Local Clinic Workspace to default seeded clinic.');
            }}
            onNotify={notify}
          />
        )}
      </main>

      <footer className="border-t border-[#D2E0E6] bg-white py-3 px-4 text-center text-xs text-[#526A78] no-print">
        {selectedClinic
          ? `${selectedClinic.clinicName} · ${selectedClinic.townOrCity} · Unified Live Clinic Queue`
          : 'ClinicQueue · Unified Live Clinic Queue'}
      </footer>
    </div>
  );
}

export default App;
