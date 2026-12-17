import React, { useState } from 'react';
import { AppLanguage } from '../domain/models';
import { LocalizedStrings } from '../localization/strings';
import { LanguageSwitcher } from './StatusComponents';
import { DemoPersona, DEMO_USERS } from '../services/clinicRepository';
import { isFirebaseConfigured } from '../services/firebaseClient';
import { isCloudflareBackendEnabled } from '../services/backendConfig';
import {
  AlertTriangle,
  Building2,
  ClipboardList,
  KeyRound,
  LogOut,
  Mail,
  RefreshCw,
  ShieldCheck,
  Stethoscope,
  UserCheck,
} from 'lucide-react';

type CfAuthMode = 'LOGIN' | 'REGISTER' | 'RESET' | 'CLAIM';

export const AuthScreen: React.FC<{
  strings: LocalizedStrings;
  selectedLanguage: AppLanguage;
  onSelectLanguage: (lang: AppLanguage) => void;
  isSigningIn: boolean;
  authError: string | null;
  onGoogleSignIn: () => void;
  onCloudflareSignIn?: (email: string, password: string) => Promise<void>;
  onCloudflareRegister?: (email: string, password: string) => Promise<void>;
  onCloudflareResetPassword?: (resetToken: string, newPassword: string) => Promise<void>;
  onCloudflareClaimAccount?: (params: { claimToken: string; idToken: string; newPassword: string }) => Promise<void>;
  onEnterDemoMode: (persona: DemoPersona) => void;
}> = ({
  strings,
  selectedLanguage,
  onSelectLanguage,
  isSigningIn,
  authError,
  onGoogleSignIn,
  onCloudflareSignIn,
  onCloudflareRegister,
  onCloudflareResetPassword,
  onCloudflareClaimAccount,
  onEnterDemoMode,
}) => {
  const useCloudflare = isCloudflareBackendEnabled();
  const [cfMode, setCfMode] = useState<CfAuthMode>('LOGIN');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [resetToken, setResetToken] = useState('');
  const [claimToken, setClaimToken] = useState('');
  const [idToken, setIdToken] = useState('');
  const [localMsg, setLocalMsg] = useState<string | null>(null);

  const personas: { id: DemoPersona; title: string; subtitle: string; icon: React.ReactNode }[] = [
    {
      id: 'ADMIN_OWNER',
      title: 'Clinic Owner & Doctor No. 1',
      subtitle: DEMO_USERS.ADMIN_OWNER.displayName,
      icon: <ShieldCheck className="h-4 w-4 text-[#087F8C]" />,
    },
    {
      id: 'DOCTOR_TWO',
      title: 'Specialist Doctor (DR002)',
      subtitle: DEMO_USERS.DOCTOR_TWO.displayName,
      icon: <Stethoscope className="h-4 w-4 text-[#087F8C]" />,
    },
    {
      id: 'RECEPTIONIST',
      title: 'Reception Desk',
      subtitle: DEMO_USERS.RECEPTIONIST.displayName,
      icon: <ClipboardList className="h-4 w-4 text-[#087F8C]" />,
    },
    {
      id: 'PATIENT',
      title: 'Patient Booking Portal',
      subtitle: DEMO_USERS.PATIENT.displayName,
      icon: <UserCheck className="h-4 w-4 text-[#087F8C]" />,
    },
  ];

  const handleCloudflareSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalMsg(null);
    if (cfMode === 'LOGIN' && onCloudflareSignIn) {
      await onCloudflareSignIn(email, password);
    } else if (cfMode === 'REGISTER' && onCloudflareRegister) {
      await onCloudflareRegister(email, password);
    } else if (cfMode === 'RESET' && onCloudflareResetPassword) {
      await onCloudflareResetPassword(resetToken, password);
      setLocalMsg('Password updated. Sign in with your new password.');
      setCfMode('LOGIN');
      setPassword('');
    } else if (cfMode === 'CLAIM' && onCloudflareClaimAccount) {
      await onCloudflareClaimAccount({ claimToken, idToken, newPassword: password });
      setLocalMsg('Account claimed. Sign in with your email and new password.');
      setCfMode('LOGIN');
      setPassword('');
    }
  };

  return (
    <div className="min-h-screen bg-[#F5FAFC] flex flex-col justify-between p-4 sm:p-6">
      <div className="mx-auto w-full max-w-2xl flex justify-end">
        <LanguageSwitcher selected={selectedLanguage} onSelect={onSelectLanguage} />
      </div>

      <div className="mx-auto w-full max-w-lg my-8 rounded-2xl border border-[#D2E0E6] bg-white p-6 sm:p-8 space-y-6">
        <div className="flex items-center gap-3">
          <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-[#087F8C] text-white shrink-0">
            <Building2 className="h-6 w-6" />
          </div>
          <div>
            <h1 className="text-2xl font-bold text-[#172B3A]">{strings.appTitle}</h1>
            <p className="text-xs font-medium text-[#526A78]">{strings.appSubtitle}</p>
          </div>
        </div>

        <div className="space-y-1.5">
          <h2 className="text-lg font-bold text-[#172B3A]">{strings.signInTitle}</h2>
          <p className="text-sm text-[#526A78] leading-relaxed">{strings.signInBody}</p>
        </div>

        {(authError || localMsg) && (
          <div
            className={`rounded-xl border p-3 text-sm ${
              authError
                ? 'border-[#F5B7B7] bg-[#FDE4E4] text-[#B91C1C]'
                : 'border-[#A7F3D0] bg-[#ECFDF5] text-[#065F46]'
            }`}
          >
            {authError || localMsg}
          </div>
        )}

        {useCloudflare ? (
          <div className="space-y-4">
            <div className="grid grid-cols-4 gap-1.5 rounded-xl bg-[#F5FAFC] p-1 border border-[#D2E0E6]">
              {(
                [
                  ['LOGIN', 'Sign In'],
                  ['REGISTER', 'Register'],
                  ['RESET', 'Reset'],
                  ['CLAIM', 'Claim'],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => {
                    setCfMode(key);
                    setLocalMsg(null);
                  }}
                  className={`rounded-lg py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
                    cfMode === key ? 'bg-[#087F8C] text-white' : 'text-[#526A78] hover:text-[#172B3A]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <form onSubmit={(e) => void handleCloudflareSubmit(e)} className="space-y-3">
              {(cfMode === 'LOGIN' || cfMode === 'REGISTER') && (
                <div>
                  <label className="block text-xs font-semibold text-[#172B3A] mb-1">Email</label>
                  <div className="relative">
                    <Mail className="h-4 w-4 text-[#526A78] absolute left-3 top-3" />
                    <input
                      type="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="doctor@clinic.in"
                      className="w-full rounded-xl border border-[#D2E0E6] bg-white pl-9 pr-3 py-2.5 text-sm text-[#172B3A] focus:outline-none focus:border-[#087F8C]"
                    />
                  </div>
                </div>
              )}

              {cfMode === 'RESET' && (
                <div>
                  <label className="block text-xs font-semibold text-[#172B3A] mb-1">Password Reset Token</label>
                  <input
                    type="text"
                    required
                    value={resetToken}
                    onChange={(e) => setResetToken(e.target.value)}
                    placeholder="pr_...token"
                    className="w-full rounded-xl border border-[#D2E0E6] bg-white px-3 py-2.5 text-sm text-[#172B3A] focus:outline-none focus:border-[#087F8C]"
                  />
                </div>
              )}

              {cfMode === 'CLAIM' && (
                <>
                  <div>
                    <label className="block text-xs font-semibold text-[#172B3A] mb-1">Migration Claim Token</label>
                    <input
                      type="text"
                      required
                      value={claimToken}
                      onChange={(e) => setClaimToken(e.target.value)}
                      placeholder="ac_...token"
                      className="w-full rounded-xl border border-[#D2E0E6] bg-white px-3 py-2.5 text-sm text-[#172B3A] focus:outline-none focus:border-[#087F8C]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-[#172B3A] mb-1">Verified Google ID Token</label>
                    <input
                      type="text"
                      required
                      value={idToken}
                      onChange={(e) => setIdToken(e.target.value)}
                      placeholder="Paste Google OIDC ID token"
                      className="w-full rounded-xl border border-[#D2E0E6] bg-white px-3 py-2.5 text-sm text-[#172B3A] focus:outline-none focus:border-[#087F8C]"
                    />
                  </div>
                </>
              )}

              <div>
                <label className="block text-xs font-semibold text-[#172B3A] mb-1">
                  {cfMode === 'LOGIN' ? 'Password' : 'New Password (min 8 chars)'}
                </label>
                <div className="relative">
                  <KeyRound className="h-4 w-4 text-[#526A78] absolute left-3 top-3" />
                  <input
                    type="password"
                    required
                    minLength={cfMode === 'LOGIN' ? 1 : 8}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="••••••••"
                    className="w-full rounded-xl border border-[#D2E0E6] bg-white pl-9 pr-3 py-2.5 text-sm text-[#172B3A] focus:outline-none focus:border-[#087F8C]"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={isSigningIn}
                className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#087F8C] px-4 py-3 text-sm font-semibold text-white hover:bg-[#066974] disabled:opacity-50 disabled:cursor-not-allowed transition-colors cursor-pointer"
              >
                {isSigningIn
                  ? 'Authenticating…'
                  : cfMode === 'LOGIN'
                    ? 'Sign In to ClinicQueue'
                    : cfMode === 'REGISTER'
                      ? 'Create Patient Account'
                      : cfMode === 'RESET'
                        ? 'Reset Password'
                        : 'Claim Migrated Account'}
              </button>
            </form>
          </div>
        ) : (
          <div className="space-y-2.5">
            <button
              type="button"
              disabled={!isFirebaseConfigured || isSigningIn}
              onClick={onGoogleSignIn}
              className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#087F8C] px-4 py-3 text-sm font-semibold text-white hover:bg-[#066974] disabled:opacity-50 disabled:cursor-not-allowed transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              {isSigningIn ? 'Signing in…' : strings.signInWithGoogle}
            </button>
            {!isFirebaseConfigured && (
              <p className="text-xs text-[#526A78] text-center">
                Configure <code className="font-mono-tabular">VITE_FIREBASE_*</code> in <code className="font-mono-tabular">.env</code> to connect your live Firebase clinic project, or launch the full local clinic sandbox below.
              </p>
            )}
          </div>
        )}

        <div className="border-t border-[#D2E0E6] pt-5 space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold uppercase tracking-wider text-[#526A78]">
              Local Clinic Workspace (All 4 Roles)
            </span>
            <span className="text-xs text-[#087F8C] font-semibold">Saved locally</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {personas.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => onEnterDemoMode(p.id)}
                className="flex items-start gap-2.5 rounded-xl border border-[#D2E0E6] bg-[#F5FAFC]/70 p-3 text-left hover:border-[#087F8C] hover:bg-[#087F8C]/5 transition-colors cursor-pointer"
              >
                <div className="mt-0.5 shrink-0">{p.icon}</div>
                <div className="min-w-0">
                  <div className="text-xs font-bold text-[#172B3A] leading-snug">{p.title}</div>
                  <div className="text-[11px] text-[#526A78] truncate mt-0.5">{p.subtitle}</div>
                </div>
              </button>
            ))}
          </div>
        </div>
      </div>

      <footer className="text-center text-xs text-[#526A78]">
        ClinicQueue · Integrated Live Clinic Queue Management
      </footer>
    </div>
  );
};

export const LicenceGateScreen: React.FC<{
  title: string;
  message: string;
  userEmail: string;
  isBusy: boolean;
  onRetry: () => void;
  onSignOut: () => void;
  onSwitchToDemo: () => void;
}> = ({ title, message, userEmail, isBusy, onRetry, onSignOut, onSwitchToDemo }) => (
  <div className="min-h-screen bg-[#F5FAFC] flex items-center justify-center p-4">
    <div className="w-full max-w-md rounded-2xl border border-[#D2E0E6] bg-white p-6 space-y-5">
      <div className="flex items-center gap-3">
        <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-[#FFF0D4] text-[#C26A00] shrink-0">
          <AlertTriangle className="h-5 w-5" />
        </div>
        <div>
          <h2 className="text-lg font-bold text-[#172B3A]">{title}</h2>
          <p className="text-xs text-[#526A78]">Signed in as {userEmail || 'User'}</p>
        </div>
      </div>

      <p className="text-sm text-[#172B3A] leading-relaxed">{message}</p>

      <div className="flex flex-wrap gap-2.5">
        <button
          type="button"
          disabled={isBusy}
          onClick={onRetry}
          className="flex-1 inline-flex items-center justify-center gap-2 rounded-xl bg-[#087F8C] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#066974] disabled:opacity-50 cursor-pointer whitespace-nowrap shrink-0"
        >
          <RefreshCw className={`h-4 w-4 ${isBusy ? 'animate-spin' : ''}`} />
          {isBusy ? 'Verifying…' : 'Retry Verification'}
        </button>
        <button
          type="button"
          onClick={onSignOut}
          className="inline-flex items-center justify-center gap-2 rounded-xl border border-[#D2E0E6] bg-white px-4 py-2.5 text-sm font-semibold text-[#172B3A] hover:bg-[#F5FAFC] cursor-pointer whitespace-nowrap shrink-0"
        >
          <LogOut className="h-4 w-4" />
          Sign Out
        </button>
      </div>

      <button
        type="button"
        onClick={onSwitchToDemo}
        className="w-full text-center text-xs font-semibold text-[#087F8C] hover:underline cursor-pointer"
      >
        Explore Local Clinic Workspace instead
      </button>
    </div>
  </div>
);
