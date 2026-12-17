# ClinicQueue Patient PWA

Patient booking client for the Firebase replacement track. It uses anonymous Firebase Authentication, reads active clinic/live availability data from the named Firestore database, and calls the `createQueueBooking` callable function in `asia-south1`.

## Local setup

1. Create a Firebase Web App in the same Firebase project/database used by the Android app.
2. Copy `.env.example` to `.env` and fill in the Web App config and the exact named Firestore database ID.
3. Enable **Anonymous** sign-in in Firebase Authentication.
4. Install and run: `npm install && npm run dev`.
5. Build: `npm run build`.

The UPI URI/QR only opens a payment app or displays the clinic's payment details. It never verifies a payment. Every booking is stored with `paymentStatus: PENDING` until clinic staff verify it.

This is a development PWA. Do not deploy it until the web app config is supplied, the callable function is deployed, and Firestore rules are updated and emulator-tested for the complete patient flow.
