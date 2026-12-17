export type PwaBackendMode = 'firebase' | 'cloudflare';

/**
 * Patient PWA backend selector.
 *
 * Production guarantee:
 *   Firebase remains the active production backend by default.
 *   Cloudflare mode is disabled by default and activates ONLY when BOTH
 *   `VITE_BACKEND_MODE=cloudflare` AND `VITE_CLOUDFLARE_API_URL` (HTTPS) are set.
 */
export function getPwaBackendMode(): PwaBackendMode {
  const mode = String(import.meta.env?.VITE_BACKEND_MODE || 'firebase').trim().toLowerCase();
  const cfUrl = String(import.meta.env?.VITE_CLOUDFLARE_API_URL || '').trim();
  if (mode === 'cloudflare' && cfUrl.startsWith('https://')) {
    return 'cloudflare';
  }
  return 'firebase';
}
