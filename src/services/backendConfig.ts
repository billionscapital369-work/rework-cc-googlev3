export type ClinicQueueBackendMode = 'firebase' | 'cloudflare';

/**
 * Selects the active backend mode for the Web Portal.
 *
 * Production safety guarantee:
 *   Firebase remains the active production backend by default.
 *   Cloudflare mode is strictly opt-in and only activates when BOTH
 *   `VITE_BACKEND_MODE=cloudflare` AND `VITE_CLOUDFLARE_API_URL` are explicitly configured.
 */
export function getWebBackendMode(): ClinicQueueBackendMode {
  const mode = String(import.meta.env?.VITE_BACKEND_MODE || 'firebase').trim().toLowerCase();
  const cfUrl = String(import.meta.env?.VITE_CLOUDFLARE_API_URL || '').trim();
  if (mode === 'cloudflare' && cfUrl.startsWith('https://')) {
    return 'cloudflare';
  }
  return 'firebase';
}

export function isCloudflareBackendEnabled(): boolean {
  return getWebBackendMode() === 'cloudflare';
}
