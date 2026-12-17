# ClinicQueue — Clinic Queue, Booking & Operations Web App

ClinicQueue is a React + TypeScript + Vite + Tailwind CSS web application for clinic appointment booking, live queue management, receptionist operations, doctor chamber workflows, and multi-clinic administration.

## Features

- **Four Role Portals**
  - **Patient Portal**: Token booking with IST (`Asia/Kolkata`) morning/evening cutoffs, duplicate mobile & household booking protection, slot capacity checks, live queue tracking, and doctor arrival status.
  - **Doctor Chamber**: Live queue call-next/skip/complete/absent controls, chamber location status, future availability planning across date ranges, and manual Kannada voice alerts.
  - **Reception Desk**: Walk-in registration with rule overrides, payment & arrival check-in, doctor reassignment, Daily Register with closing checklist & monthly operations summary, Daily Collection report with printable PDF & CSV export, and audit log.
  - **Clinic Admin**: Clinic profile & UPI QR/logo management, Patient Portal QR code card, doctor roster & receptionist assignment, outreach campaigns & village filtering, and clinic-isolated JSON backup/restore.
- **Multi-Language Support**: Full UI translation across English, Kannada (`ಕನ್ನಡ`), Hindi (`हिन्दी`), and Marathi (`मराठी`), plus Kannada Web Speech API voice alerts (`ನಿಮ್ಮ ಸರದಿ ಬಂದಿದೆ, ದಯವಿಟ್ಟು ಸಿದ್ಧರಾಗಿ.`).
- **Dual-Mode Backend**:
  - **Firebase + Workers API Mode**: Connects to Firebase Authentication, Firestore, and the ClinicQueue `/v1/session` licensing API when `VITE_FIREBASE_*` environment variables are configured.
  - **Local Clinic Workspace**: Automatically boots with a pre-seeded `localStorage` clinic dataset and persona switcher when Firebase environment variables are not configured.

## Development

```bash
npm install
npm run dev
```

The development server runs on port `3000`.

### Scripts

- `npm run dev` — Start the Vite dev server on port `3000`
- `npm run build` — Type-check and build production bundle (`tsc -b && vite build`)
- `npm run lint` — Run TypeScript validation (`tsc --noEmit`)

## Environment Configuration

Copy `.env.example` to `.env` and populate the `VITE_FIREBASE_*` and `VITE_CLINIC_API_URL` values to connect to a live Firebase project and licensing API.
