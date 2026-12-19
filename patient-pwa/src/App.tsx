import { useEffect, useMemo, useRef, useState } from "react";
import { initializeApp, getApps, type FirebaseApp } from "firebase/app";
import { getAuth, signInAnonymously, signInWithCustomToken, onIdTokenChanged, type Auth } from "firebase/auth";
import {
  getFirestore,
  doc,
  collection,
  query,
  where,
  onSnapshot,
  updateDoc,
  serverTimestamp,
  type Firestore
} from "firebase/firestore";
import { evaluatePwaSessionResponse, verifyPwaSessionWithApi } from "./license";
import { getPwaBackendMode } from "./services/backendConfig";
import { getPatientCloudflareApi, type PwaAuthSession } from "./services/cloudflareApi";

type Clinic = {
  id: string;
  clinicName: string;
  townOrCity: string;
  logoImageData?: string;
  address?: string;
  contactNumber?: string;
  whatsappNumber?: string;
  email?: string;
  workingDays?: number[];
  workingHours?: string;
  clinicInfo?: string;
  setupCompleted?: boolean;
  doctorName?: string;
  doctorSpecialization?: string;
  upiId: string;
  upiPayeeName: string;
  upiQrImageData?: string;
  minAdvanceInr: number;
  dailyCapacity?: number;
  sundayClosed?: boolean;
  active: boolean;
  themeId?: string;
  consultationStatus?: string;
  currentQueueNumber?: number;
  currentAppointmentId?: string;
};

type Doctor = {
  id: string;
  doctorId?: string;
  name: string;
  designation?: string;
  specialization?: string;
  qualification?: string;
  contactNumber?: string;
  photoImageData?: string;
  description?: string;
  active: boolean;
  isRemoved?: boolean;
  workingDays?: number[];
  startTime?: string;
  endTime?: string;
  currentLocationStatus?: string;
  consultationStatus?: string;
  activeOperatingDate?: string;
  currentQueueNumber?: number;
  currentAppointmentId?: string;
  extendedHoursNote?: string;
};

type AvailabilityPlan = {
  id?: string;
  doctorId?: string;
  dateKey?: string;
  status: string;
  returnDate?: string;
  note?: string;
};

type ResolvedAvailability = {
  status: string;
  returnDate?: string;
  note?: string;
  bookable: boolean;
};

type Booking = {
  appointmentId: string;
  queueNumber: number;
  queueLabel: string;
  bookingRef: string;
  reused: boolean;
};

type Appointment = {
  id?: string;
  queueNumber: number;
  queueLabel?: string;
  queueStatus: string;
  paymentStatus: string;
  paymentMethod?: string;
  patientName: string;
  operatingDate: string;
  bookingRef?: string;
  doctorId?: string;
  doctorName?: string;
  doctorSpecialization?: string;
  arrived?: boolean;
  paidAmountInr?: number;
};

const env = import.meta.env;
const DEFAULT_CLINIC_API_URL = "https://clinicqueue-licensed-clinic-api.ezygames1234.workers.dev";
const DEFAULT_FIRESTORE_DB_ID = "ai-studio-android-clinicqu-d90fe0ba-7acf-428e-ac17-bb65b0b1aa0f";

const CLINIC_API_URL =
  typeof env.VITE_CLINIC_API_URL === "string" && env.VITE_CLINIC_API_URL.startsWith("https://")
    ? env.VITE_CLINIC_API_URL.replace(/\/+$/, "")
    : DEFAULT_CLINIC_API_URL;

const FIRESTORE_DB_ID =
  typeof env.VITE_FIRESTORE_DATABASE_ID === "string" && env.VITE_FIRESTORE_DATABASE_ID.trim().length > 0
    ? env.VITE_FIRESTORE_DATABASE_ID.trim()
    : DEFAULT_FIRESTORE_DB_ID;

// This Hosting site serves the primary Svanam clinic by default. A clinicId URL
// parameter still overrides it, and deployments can override this build setting.
const DEFAULT_CLINIC_ID =
  typeof env.VITE_DEFAULT_CLINIC_ID === "string" && env.VITE_DEFAULT_CLINIC_ID.trim().length > 0
    ? env.VITE_DEFAULT_CLINIC_ID.trim()
    : "l3oVt9DgQwUmrSFaWxrA";

const firebaseConfig = {
  apiKey: env.VITE_FIREBASE_API_KEY,
  authDomain: env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: env.VITE_FIREBASE_PROJECT_ID,
  appId: env.VITE_FIREBASE_APP_ID || undefined,
  messagingSenderId: env.VITE_FIREBASE_MESSAGING_SENDER_ID
};

const requiredFirebaseConfig = [
  firebaseConfig.apiKey,
  firebaseConfig.authDomain,
  firebaseConfig.projectId,
  firebaseConfig.messagingSenderId
];
const configuredBackendMode = getPwaBackendMode();
const isCloudflareMode = configuredBackendMode === "cloudflare";
const configured = isCloudflareMode
  ? String(env.VITE_CLOUDFLARE_API_URL || "").trim().startsWith("https://")
  : requiredFirebaseConfig.every(v => typeof v === "string" && v.length > 8);

let app: FirebaseApp | null = null;
let auth: Auth | null = null;
let db: Firestore | null = null;

if (!isCloudflareMode && configured) {
  app = getApps().length ? getApps()[0] : initializeApp(firebaseConfig);
  auth = getAuth(app);
  db = getFirestore(app, FIRESTORE_DB_ID);
}

function fetchTimeoutSignal(ms = 15000): AbortSignal | undefined {
  return typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
    ? AbortSignal.timeout(ms)
    : undefined;
}

const BOOKABLE_STATUSES = new Set(["IN_CLINIC", "IN_TOWN", "AVAILABLE_FOR_BOOKINGS"]);

type AppLanguage = "ENGLISH"|"KANNADA"|"HINDI"|"MARATHI";
const LANGUAGE_OPTIONS:{value:AppLanguage;label:string}[]=[{value:"ENGLISH",label:"English"},{value:"KANNADA",label:"ಕನ್ನಡ"},{value:"HINDI",label:"हिन्दी"},{value:"MARATHI",label:"मराठी"}];
const UI_TEXT:Record<AppLanguage,Record<string,string>>={
ENGLISH:{portal:"ONLINE PATIENT PORTAL",live:"Live sync",hours:"Hours",days:"Working days",call:"Call",chooseDoctor:"Choose your doctor",independent:"Each doctor runs an independent queue and live schedule.",loadingDoctors:"Loading clinic doctors…",chooseDate:"Choose appointment date",availability:"Availability shown is specific to",pickDate:"Or pick any date",open:"Open",off:"Off",patientDetails:"Patient details",familyHint:"Use family member when booking for another person.",fullName:"Patient full name",enterName:"Enter patient name",mobile:"Mobile number",enterMobile:"Enter 10-digit mobile number",village:"Village / town",enterVillage:"Enter village or town",family:"Booking for a family member using this mobile number",payment:"Clinic UPI payment & confirm",optional:"Payment is optional; your queue token is reserved immediately.",noQr:"No UPI QR image has been uploaded yet. You can pay directly at reception.",openUpi:"Open UPI app",confirm:"Confirm booking and get queue token",issuing:"Issuing queue token…",confirmed:"BOOKING CONFIRMED",token:"Your queue token",doctor:"Doctor",date:"Date",reference:"Reference",existing:"We found your existing booking and reused its queue number.",reserved:"Your place in this doctor’s independent queue has been reserved.",another:"Book another patient",advance:"Optional advance payment",pay:"Pay advance using UPI",inactive:"This clinic has not been set up yet or is currently inactive. Please contact the clinic.",noDoctors:"No active doctors are currently available for booking. Please contact the clinic.",invalidName:"Enter the full patient name.",invalidMobile:"Enter a valid 10-digit Indian mobile number.",invalidVillage:"Enter the village or town.",footer:"Patient details are shared only with",developer:"Developer"},
KANNADA:{portal:"ಆನ್‌ಲೈನ್ ರೋಗಿ ಪೋರ್ಟಲ್",live:"ಲೈವ್ ಸಿಂಕ್",hours:"ಸಮಯ",days:"ಕೆಲಸದ ದಿನಗಳು",call:"ಕರೆ",chooseDoctor:"ವೈದ್ಯರನ್ನು ಆಯ್ಕೆಮಾಡಿ",independent:"ಪ್ರತಿ ವೈದ್ಯರಿಗೂ ಪ್ರತ್ಯೇಕ ಕ್ಯೂ ಮತ್ತು ಲೈವ್ ವೇಳಾಪಟ್ಟಿ ಇರುತ್ತದೆ.",loadingDoctors:"ಕ್ಲಿನಿಕ್ ವೈದ್ಯರನ್ನು ಲೋಡ್ ಮಾಡಲಾಗುತ್ತಿದೆ…",chooseDate:"ಅಪಾಯಿಂಟ್‌ಮೆಂಟ್ ದಿನಾಂಕ ಆಯ್ಕೆಮಾಡಿ",availability:"ಲಭ್ಯತೆ ಈ ವೈದ್ಯರಿಗೆ ಮಾತ್ರ",pickDate:"ಅಥವಾ ಬೇರೆ ದಿನಾಂಕ ಆಯ್ಕೆಮಾಡಿ",open:"ತೆರೆದಿದೆ",off:"ರಜೆ",patientDetails:"ರೋಗಿಯ ವಿವರಗಳು",familyHint:"ಬೇರೊಬ್ಬರಿಗಾಗಿ ಬುಕ್ ಮಾಡುವಾಗ ಕುಟುಂಬದ ಸದಸ್ಯರು ಆಯ್ಕೆಮಾಡಿ.",fullName:"ರೋಗಿಯ ಪೂರ್ಣ ಹೆಸರು",enterName:"ರೋಗಿಯ ಹೆಸರನ್ನು ನಮೂದಿಸಿ",mobile:"ಮೊಬೈಲ್ ಸಂಖ್ಯೆ",enterMobile:"10 ಅಂಕಿಯ ಮೊಬೈಲ್ ಸಂಖ್ಯೆ ನಮೂದಿಸಿ",village:"ಗ್ರಾಮ / ಪಟ್ಟಣ",enterVillage:"ಗ್ರಾಮ ಅಥವಾ ಪಟ್ಟಣ ನಮೂದಿಸಿ",family:"ಈ ಮೊಬೈಲ್ ಬಳಸಿ ಕುಟುಂಬದ ಸದಸ್ಯರಿಗಾಗಿ ಬುಕಿಂಗ್",payment:"ಕ್ಲಿನಿಕ್ UPI ಪಾವತಿ ಮತ್ತು ದೃಢೀಕರಣ",optional:"ಪಾವತಿ ಐಚ್ಛಿಕ; ನಿಮ್ಮ ಕ್ಯೂ ಟೋಕನ್ ತಕ್ಷಣ ಕಾಯ್ದಿರಿಸಲಾಗುತ್ತದೆ.",noQr:"UPI QR ಚಿತ್ರ ಅಪ್‌ಲೋಡ್ ಆಗಿಲ್ಲ. ರಿಸೆಪ್ಷನ್‌ನಲ್ಲಿ ನೇರವಾಗಿ ಪಾವತಿಸಬಹುದು.",openUpi:"UPI ಆ್ಯಪ್ ತೆರೆಯಿರಿ",confirm:"ಬುಕಿಂಗ್ ದೃಢೀಕರಿಸಿ ಮತ್ತು ಕ್ಯೂ ಟೋಕನ್ ಪಡೆಯಿರಿ",issuing:"ಕ್ಯೂ ಟೋಕನ್ ನೀಡಲಾಗುತ್ತಿದೆ…",confirmed:"ಬುಕಿಂಗ್ ದೃಢಪಟ್ಟಿದೆ",token:"ನಿಮ್ಮ ಕ್ಯೂ ಟೋಕನ್",doctor:"ವೈದ್ಯರು",date:"ದಿನಾಂಕ",reference:"ಉಲ್ಲೇಖ",existing:"ನಿಮ್ಮ ಹಿಂದಿನ ಬುಕಿಂಗ್ ಕಂಡುಬಂದಿದೆ — ಅದೇ ಕ್ಯೂ ಸಂಖ್ಯೆಯನ್ನು ಬಳಸಲಾಗಿದೆ.",reserved:"ಈ ವೈದ್ಯರ ಕ್ಯೂನಲ್ಲಿ ನಿಮ್ಮ ಸ್ಥಾನವನ್ನು ಕಾಯ್ದಿರಿಸಲಾಗಿದೆ.",another:"ಮತ್ತೊಬ್ಬ ರೋಗಿಯನ್ನು ಬುಕ್ ಮಾಡಿ",advance:"ಐಚ್ಛಿಕ ಮುಂಗಡ ಪಾವತಿ",pay:"UPI ಮೂಲಕ ಮುಂಗಡ ಪಾವತಿಸಿ",inactive:"ಈ ಕ್ಲಿನಿಕ್ ಸಿದ್ಧವಾಗಿಲ್ಲ ಅಥವಾ ಸಕ್ರಿಯವಾಗಿಲ್ಲ. ದಯವಿಟ್ಟು ಕ್ಲಿನಿಕ್ ಸಂಪರ್ಕಿಸಿ.",noDoctors:"ಬುಕಿಂಗ್‌ಗೆ ಸಕ್ರಿಯ ವೈದ್ಯರು ಲಭ್ಯವಿಲ್ಲ. ದಯವಿಟ್ಟು ಕ್ಲಿನಿಕ್ ಸಂಪರ್ಕಿಸಿ.",invalidName:"ರೋಗಿಯ ಪೂರ್ಣ ಹೆಸರನ್ನು ನಮೂದಿಸಿ.",invalidMobile:"ಸರಿಯಾದ 10 ಅಂಕಿಯ ಭಾರತೀಯ ಮೊಬೈಲ್ ಸಂಖ್ಯೆ ನಮೂದಿಸಿ.",invalidVillage:"ಗ್ರಾಮ ಅಥವಾ ಪಟ್ಟಣ ನಮೂದಿಸಿ.",footer:"ರೋಗಿಯ ವಿವರಗಳನ್ನು ನಿಮ್ಮ ಭೇಟಿಯನ್ನು ನಿರ್ವಹಿಸಲು ಮಾತ್ರ",developer:"ಡೆವಲಪರ್"},
HINDI:{portal:"ऑनलाइन मरीज़ पोर्टल",live:"लाइव सिंक",hours:"समय",days:"कार्य दिवस",call:"कॉल करें",chooseDoctor:"अपना डॉक्टर चुनें",independent:"हर डॉक्टर की अलग कतार और लाइव समय-सारणी होती है।",loadingDoctors:"क्लिनिक के डॉक्टर लोड हो रहे हैं…",chooseDate:"अपॉइंटमेंट की तारीख चुनें",availability:"उपलब्धता केवल इनके लिए",pickDate:"या कोई तारीख चुनें",open:"उपलब्ध",off:"बंद",patientDetails:"मरीज़ का विवरण",familyHint:"किसी अन्य व्यक्ति के लिए बुकिंग करते समय परिवार का सदस्य चुनें।",fullName:"मरीज़ का पूरा नाम",enterName:"मरीज़ का नाम दर्ज करें",mobile:"मोबाइल नंबर",enterMobile:"10 अंकों का मोबाइल नंबर दर्ज करें",village:"गाँव / कस्बा",enterVillage:"गाँव या कस्बे का नाम दर्ज करें",family:"इस मोबाइल नंबर से परिवार के सदस्य के लिए बुकिंग",payment:"क्लिनिक UPI भुगतान और पुष्टि",optional:"भुगतान वैकल्पिक है; आपका कतार टोकन तुरंत सुरक्षित होगा।",noQr:"अभी UPI QR इमेज अपलोड नहीं है। आप रिसेप्शन पर भुगतान कर सकते हैं।",openUpi:"UPI ऐप खोलें",confirm:"बुकिंग की पुष्टि करें और कतार टोकन पाएं",issuing:"कतार टोकन जारी हो रहा है…",confirmed:"बुकिंग की पुष्टि हुई",token:"आपका कतार टोकन",doctor:"डॉक्टर",date:"तारीख",reference:"संदर्भ",existing:"आपकी मौजूदा बुकिंग मिल गई — वही कतार नंबर उपयोग किया गया।",reserved:"इस डॉक्टर की कतार में आपका स्थान सुरक्षित कर दिया गया है।",another:"दूसरे मरीज़ की बुकिंग करें",advance:"वैकल्पिक अग्रिम भुगतान",pay:"UPI से अग्रिम भुगतान करें",inactive:"यह क्लिनिक सेटअप नहीं हुआ है या सक्रिय नहीं है। कृपया क्लिनिक से संपर्क करें।",noDoctors:"बुकिंग के लिए कोई सक्रिय डॉक्टर उपलब्ध नहीं है। कृपया क्लिनिक से संपर्क करें।",invalidName:"मरीज़ का पूरा नाम दर्ज करें।",invalidMobile:"मान्य 10 अंकों का भारतीय मोबाइल नंबर दर्ज करें।",invalidVillage:"गाँव या कस्बे का नाम दर्ज करें।",footer:"मरीज़ का विवरण केवल आपकी विज़िट संभालने के लिए",developer:"डेवलपर"},
MARATHI:{portal:"ऑनलाइन रुग्ण पोर्टल",live:"लाईव्ह सिंक",hours:"वेळ",days:"कामाचे दिवस",call:"कॉल करा",chooseDoctor:"तुमचे डॉक्टर निवडा",independent:"प्रत्येक डॉक्टरांची स्वतंत्र रांग आणि लाईव्ह वेळापत्रक असते.",loadingDoctors:"क्लिनिकचे डॉक्टर लोड होत आहेत…",chooseDate:"अपॉइंटमेंटची तारीख निवडा",availability:"उपलब्धता फक्त यांच्यासाठी",pickDate:"किंवा कोणतीही तारीख निवडा",open:"उपलब्ध",off:"बंद",patientDetails:"रुग्णाची माहिती",familyHint:"दुसऱ्या व्यक्तीसाठी बुकिंग करताना कुटुंबातील सदस्य निवडा.",fullName:"रुग्णाचे पूर्ण नाव",enterName:"रुग्णाचे नाव टाका",mobile:"मोबाईल क्रमांक",enterMobile:"10 अंकी मोबाईल क्रमांक टाका",village:"गाव / शहर",enterVillage:"गाव किंवा शहराचे नाव टाका",family:"या मोबाईल क्रमांकाचा वापर करून कुटुंबातील सदस्यासाठी बुकिंग",payment:"क्लिनिक UPI पेमेंट आणि पुष्टी",optional:"पेमेंट ऐच्छिक आहे; तुमचा रांग टोकन लगेच राखीव होईल.",noQr:"UPI QR प्रतिमा अपलोड केलेली नाही. रिसेप्शनवर थेट पेमेंट करू शकता.",openUpi:"UPI ॲप उघडा",confirm:"बुकिंग निश्चित करा आणि रांग टोकन मिळवा",issuing:"रांग टोकन दिले जात आहे…",confirmed:"बुकिंग निश्चित झाले",token:"तुमचा रांग टोकन",doctor:"डॉक्टर",date:"तारीख",reference:"संदर्भ",existing:"तुमचे आधीचे बुकिंग सापडले — तोच रांग क्रमांक वापरला.",reserved:"या डॉक्टरांच्या रांगेतील तुमचे स्थान राखीव केले आहे.",another:"दुसऱ्या रुग्णाचे बुकिंग करा",advance:"ऐच्छिक आगाऊ पेमेंट",pay:"UPI द्वारे आगाऊ पेमेंट करा",inactive:"हे क्लिनिक सेटअप केलेले नाही किंवा सक्रिय नाही. कृपया क्लिनिकशी संपर्क साधा.",noDoctors:"बुकिंगसाठी सक्रिय डॉक्टर उपलब्ध नाहीत. कृपया क्लिनिकशी संपर्क साधा.",invalidName:"रुग्णाचे पूर्ण नाव टाका.",invalidMobile:"वैध 10 अंकी भारतीय मोबाईल क्रमांक टाका.",invalidVillage:"गाव किंवा शहराचे नाव टाका.",footer:"रुग्णाची माहिती फक्त तुमची भेट व्यवस्थापित करण्यासाठी",developer:"डेव्हलपर"}
};

function todayKey(): string {
  const now = new Date();
  const ist = new Date(now.getTime() + 330 * 60 * 1000);
  return ist.toISOString().slice(0, 10);
}

function addDays(dateKey: string, deltaDays: number): string {
  const [y, m, d] = dateKey.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return dt.toISOString().slice(0, 10);
}

function formatDateChip(dateKey: string): { dow: string; day: string; month: string } {
  const [y, m, d] = dateKey.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const dows = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return {
    dow: dows[dt.getUTCDay()],
    day: String(d).padStart(2, "0"),
    month: months[m - 1]
  };
}

function formatWorkingDays(days?: number[]): string {
  if (!Array.isArray(days) || days.length === 0) return "Every day";
  const names = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  return [...days].sort((a, b) => a - b).map(d => names[d] || "").filter(Boolean).join(", ");
}

function sortDoctorsWithDoctor1First(docs: Doctor[]): Doctor[] {
  return [...docs].sort((a, b) => {
    const rawA = (a.doctorId || a.id || "").trim();
    const rawB = (b.doctorId || b.id || "").trim();
    const numA = rawA.match(/^DR0*(\d+)$/i)?.[1];
    const numB = rawB.match(/^DR0*(\d+)$/i)?.[1];
    const valA = numA ? parseInt(numA, 10) : (rawA === "legacy-primary" ? 1 : 999999);
    const valB = numB ? parseInt(numB, 10) : (rawB === "legacy-primary" ? 1 : 999999);
    if (valA !== valB) return valA - valB;
    return rawA.localeCompare(rawB);
  });
}

function isDoctorScheduledOnDate(doctor: Doctor | undefined, dateKey: string): boolean {
  if (!doctor || !Array.isArray(doctor.workingDays)) return true;
  if (doctor.workingDays.length === 0) return false;
  const [y, m, d] = dateKey.split("-").map(Number);
  if (!y || !m || !d) return false;
  const weekday = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return doctor.workingDays.map(Number).includes(weekday);
}

function resolveDoctorDateAvailability(params: {
  clinic: Clinic | undefined;
  doctor: Doctor | undefined;
  doctorPlan: AvailabilityPlan | undefined;
  clinicPlan: AvailabilityPlan | undefined;
  dateKey: string;
}): ResolvedAvailability {
  const { clinic, doctor, doctorPlan, clinicPlan, dateKey } = params;
  const [y, m, d] = dateKey.split("-").map(Number);
  const weekday = y && m && d ? new Date(Date.UTC(y, m - 1, d)).getUTCDay() : 1;
  const isSunday = weekday === 0;

  if (doctorPlan?.status) {
    return {
      status: doctorPlan.status,
      returnDate: doctorPlan.returnDate || "",
      note: doctorPlan.note || "",
      bookable: BOOKABLE_STATUSES.has(doctorPlan.status) && isDoctorScheduledOnDate(doctor, dateKey)
    };
  }
  if (clinicPlan?.status && !BOOKABLE_STATUSES.has(clinicPlan.status)) {
    return {
      status: clinicPlan.status,
      returnDate: clinicPlan.returnDate || "",
      note: clinicPlan.note || "",
      bookable: false
    };
  }
  if (clinic?.sundayClosed === true && isSunday && !BOOKABLE_STATUSES.has(clinicPlan?.status || "")) {
    return { status: "HOSPITAL_CLOSED", returnDate: "", note: "Closed on Sunday", bookable: false };
  }
  if (!isDoctorScheduledOnDate(doctor, dateKey)) {
    return { status: "UNAVAILABLE", returnDate: "", note: "Doctor is not scheduled on this day", bookable: false };
  }
  if (
    dateKey === todayKey() &&
    doctor?.currentLocationStatus &&
    doctor.currentLocationStatus !== "NOT_UPDATED" &&
    !BOOKABLE_STATUSES.has(doctor.currentLocationStatus)
  ) {
    return { status: doctor.currentLocationStatus, returnDate: "", note: "", bookable: false };
  }
  if (clinicPlan?.status) {
    return {
      status: clinicPlan.status,
      returnDate: clinicPlan.returnDate || "",
      note: clinicPlan.note || "",
      bookable: BOOKABLE_STATUSES.has(clinicPlan.status)
    };
  }
  return { status: "IN_CLINIC", returnDate: "", note: "", bookable: true };
}

function statusLabel(status?: string): string {
  switch (status) {
    case "IN_CLINIC":
    case "IN_TOWN":
      return "In Clinic";
    case "AVAILABLE_FOR_BOOKINGS":
      return "Available for Bookings";
    case "OUT_OF_TOWN":
      return "Out of Town";
    case "ON_LEAVE":
      return "On Leave";
    case "TEMPORARILY_UNAVAILABLE":
      return "Temporarily Unavailable";
    case "HOSPITAL_CLOSED":
      return "Clinic Closed";
    case "UNAVAILABLE":
      return "Unavailable";
    case "NOT_UPDATED":
      return "Schedule Open";
    default:
      return (status || "In Clinic").replaceAll("_", " ");
  }
}

function statusTone(status?: string): "ok" | "warn" | "off" {
  if (!status || status === "NOT_UPDATED" || BOOKABLE_STATUSES.has(status)) return "ok";
  if (status === "TEMPORARILY_UNAVAILABLE") return "warn";
  return "off";
}

function consultationLabel(status?: string): string {
  switch (status) {
    case "IN_PROGRESS":
      return "Consultation running";
    case "PAUSED":
      return "Consultation paused";
    case "FINISHED":
      return "Session finished";
    default:
      return "Consultation not started";
  }
}

const clean = (s: string) => s.trim().replace(/\s+/g, " ");
const whatsappHref = (num?: string) => {
  const digits = String(num || "").replace(/\D/g, "");
  if (!digits) return "";
  const formatted = digits.length === 10 ? "91" + digits : digits;
  return "https://wa.me/" + formatted;
};

export default function App() {
  const [language,setLanguage]=useState<AppLanguage>(()=>{const saved=window.localStorage.getItem("clinicqueue-patient-language");return saved==="KANNADA"||saved==="HINDI"||saved==="MARATHI"?saved:"ENGLISH";});
  const t=(key:string)=>UI_TEXT[language][key]||UI_TEXT.ENGLISH[key]||key;
  useEffect(()=>{window.localStorage.setItem("clinicqueue-patient-language",language);document.documentElement.lang=language==="KANNADA"?"kn":language==="HINDI"?"hi":language==="MARATHI"?"mr":"en";},[language]);
  const [ready, setReady] = useState(false);
  const [portalRetryTick, setPortalRetryTick] = useState(0);
  const [portalRetrying, setPortalRetrying] = useState(false);
  const [error, setError] = useState("");
  const [syncWarning, setSyncWarning] = useState("");
  const [blockedTitle, setBlockedTitle] = useState("Licence verification required");
  const retryPortalConnection = () => {
    setPortalRetrying(true);
    setReady(false);
    setError("");
    setSyncWarning("");
    setClinicsLoaded(false);
    setPortalRetryTick(value => value + 1);
  };
  const requestedClinicId = useState(() => new URLSearchParams(window.location.search).get("clinicId")?.trim() || DEFAULT_CLINIC_ID)[0];
  const [clinics, setClinics] = useState<Clinic[]>([]);
  const [clinicsLoaded, setClinicsLoaded] = useState(false);
  const clinic = requestedClinicId
    ? clinics.find(item => item.id === requestedClinicId)
    : clinics.length === 1 ? clinics[0] : undefined;
  const clinicId = clinic?.id || "";

  useEffect(() => {
    document.documentElement.dataset.theme = clinic?.themeId || "teal";
    return () => {
      delete document.documentElement.dataset.theme;
    };
  }, [clinic?.themeId]);

  const [doctors, setDoctors] = useState<Doctor[]>([]);
  const [doctorsLoaded, setDoctorsLoaded] = useState(false);
  const [doctorError, setDoctorError] = useState("");
  const [doctorDiagnostics, setDoctorDiagnostics] = useState<{ firestoreRecords: number; activeRecords: number; inactiveRecords: number; removedRecords: number; legacyAdded: boolean; returnedDoctors: number; clientActiveDoctors: number } | null>(null);
  const [doctorId, setDoctorId] = useState("");
  const [doctorSearch, setDoctorSearch] = useState("");
  const filteredDoctors = useMemo(() => doctors.filter(d => [d.name,d.designation,d.specialization,d.qualification].filter(Boolean).join(" ").toLowerCase().includes(doctorSearch.trim().toLowerCase())), [doctors, doctorSearch]);
  const selectedDoctor = doctors.find(d => d.id === doctorId);

  const [doctorPlans, setDoctorPlans] = useState<Record<string, AvailabilityPlan>>({});
  const [clinicPlans, setClinicPlans] = useState<Record<string, AvailabilityPlan>>({});
  const [date, setDate] = useState(todayKey());
  const [restAvailability, setRestAvailability] = useState<ResolvedAvailability | null>(null);
  const [restAvailabilityByDate, setRestAvailabilityByDate] = useState<Record<string, ResolvedAvailability>>({});
  const [availabilityLoaded, setAvailabilityLoaded] = useState(false);
  const [availabilityError, setAvailabilityError] = useState("");

  const [name, setName] = useState("");
  const [mobile, setMobile] = useState("");
  const [village, setVillage] = useState("");
  const [family, setFamily] = useState(false);
  const [booking, setBooking] = useState<Booking | null>(null);
  const [appointment, setAppointment] = useState<Appointment | null>(null);
  const [busy, setBusy] = useState(false);
  const [, setActionBusyId] = useState("");
  const bookingRequestIdRef = useRef<{ key: string; requestId: string }>({ key: "", requestId: "" });


  const cfApi = useMemo(() => (isCloudflareMode ? getPatientCloudflareApi() : null), []);
  const [cfUser, setCfUser] = useState<PwaAuthSession["user"] | null>(() =>
    isCloudflareMode ? getPatientCloudflareApi().getCurrentUser() : null
  );
  const [cfAuthMode, setCfAuthMode] = useState<"login" | "register" | "reset">("login");
  const [cfEmail, setCfEmail] = useState("");
  const [cfPassword, setCfPassword] = useState("");
  const [cfResetToken, setCfResetToken] = useState("");
  const [cfResetSent, setCfResetSent] = useState(false);
  const [cfAuthBusy, setCfAuthBusy] = useState(false);
  const [cfAuthError, setCfAuthError] = useState("");
  const [cfMyAppointments, setCfMyAppointments] = useState<Appointment[]>([]);
  const [cfRefreshTick, setCfRefreshTick] = useState(0);

  async function handleCfAuthSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!cfApi) return;
    setCfAuthError("");
    setCfAuthBusy(true);
    try {
      if (cfAuthMode === "register") {
        await cfApi.registerPatient(cfEmail.trim(), cfPassword);
        const session = await cfApi.login(cfEmail.trim(), cfPassword);
        setCfUser(session.user);
      } else if (cfAuthMode === "reset") {
        if (!cfResetSent) {
          await cfApi.requestPasswordReset(cfEmail.trim());
          setCfResetSent(true);
        } else {
          await cfApi.resetPassword(cfResetToken.trim(), cfPassword);
          setCfAuthMode("login");
          setCfResetSent(false);
          setCfResetToken("");
          setCfAuthError("Password updated. Please sign in.");
        }
      } else {
        const session = await cfApi.login(cfEmail.trim(), cfPassword);
        setCfUser(session.user);
      }
      setCfRefreshTick(n => n + 1);
    } catch (err) {
      setCfAuthError(err instanceof Error ? err.message : "Authentication failed.");
    } finally {
      setCfAuthBusy(false);
    }
  }

  async function handleCfLogout() {
    if (!cfApi) return;
    await cfApi.logout();
    setCfUser(null);
    setCfMyAppointments([]);
    setBooking(null);
    setAppointment(null);
  }

  // 1. Licence Verification & Auth Session Initialization
  useEffect(() => {
    if (isCloudflareMode) {
      if (!cfApi) return;
      let disposed = false;
      const verifyCfLicenceAndSession = async (attempt = 0) => {
        try {
          const [{ httpStatus, payload }, restoredUser] = await Promise.all([
            cfApi.getLicenceStatus(),
            cfApi.isAuthenticated() ? cfApi.restoreSession() : Promise.resolve(null)
          ]);
          if (disposed) return;
          setCfUser(restoredUser);
          const outcome = evaluatePwaSessionResponse(httpStatus, payload);
          if (outcome.kind === "blocked") {
            setReady(false);
            setPortalRetrying(false);
            setBlockedTitle(outcome.title);
            setError(outcome.message);
            if (outcome.temporary && attempt < 3) {
              window.setTimeout(() => { if (!disposed) void verifyCfLicenceAndSession(attempt + 1); }, 2500);
            }
            return;
          }
          setError("");
          setPortalRetrying(false);
          setBlockedTitle("Licence verification required");
          setReady(true);
        } catch (e) {
          if (!disposed) {
            setReady(false);
            setPortalRetrying(false);
            setBlockedTitle("Clinic connection unavailable");
            setError(e instanceof Error ? e.message : "Clinic licence verification failed. Please retry.");
            if (attempt < 3) {
              window.setTimeout(() => { if (!disposed) void verifyCfLicenceAndSession(attempt + 1); }, 2500);
            }
          }
        }
      };
      void verifyCfLicenceAndSession();
      return () => {
        disposed = true;
      };
    }

    if (!auth) return;
    let disposed = false;
    const verifySession = async (user: import("firebase/auth").User, attempt = 0) => {
      try {
        const token = await user.getIdToken();
        const outcome = await verifyPwaSessionWithApi({
          clinicApiUrl: CLINIC_API_URL,
          idToken: token,
          projectId: firebaseConfig.projectId || ""
        });
        if (disposed) return;
        if (outcome.kind === "refresh") {
          await signInWithCustomToken(auth!, outcome.customToken);
          return;
        }
        if (outcome.kind === "blocked") {
          setReady(false);
          setPortalRetrying(false);
          setBlockedTitle(outcome.title);
          setError(outcome.message);
          if (outcome.temporary && attempt < 3) {
            window.setTimeout(() => { if (!disposed) void verifySession(user, attempt + 1); }, 2500);
          }
          return;
        }
        setError("");
        setPortalRetrying(false);
        setBlockedTitle("Licence verification required");
        setReady(true);
      } catch (e) {
        if (!disposed) {
          setReady(false);
          setPortalRetrying(false);
          setBlockedTitle("Clinic connection unavailable");
          setError(e instanceof Error ? e.message : "Clinic licence verification failed. Please retry.");
          if (attempt < 3) {
            window.setTimeout(() => { if (!disposed) void verifySession(user, attempt + 1); }, 2500);
          }
        }
      }
    };
    const unsubAuth = onIdTokenChanged(auth, user => {
      if (user) {
        void verifySession(user);
      } else {
        setReady(false);
        signInAnonymously(auth!).catch(e => {
          setBlockedTitle("Connection unavailable");
          setError(e instanceof Error ? e.message : "Could not start a patient session.");
        });
      }
    });
    return () => {
      disposed = true;
      unsubAuth();
    };
  }, [cfApi, portalRetryTick]);

  // Periodic token/session refresh
  useEffect(() => {
    if (isCloudflareMode) {
      if (!ready || !cfApi) return;
      const timer = window.setInterval(async () => {
        try {
          const { httpStatus, payload } = await cfApi.getLicenceStatus();
          const outcome = evaluatePwaSessionResponse(httpStatus, payload);
          if (outcome.kind === "blocked" && !outcome.temporary) {
            setReady(false);
            setPortalRetrying(false);
            setBlockedTitle(outcome.title);
            setError(outcome.message);
          } else if (outcome.kind === "blocked") {
            setSyncWarning(outcome.message);
          } else {
            setSyncWarning("");
          }
        } catch (e) {
          setSyncWarning(e instanceof Error ? e.message : "Clinic connection temporarily unavailable. Live sync will retry.");
        }
      }, 10 * 60 * 1000);
      return () => window.clearInterval(timer);
    }

    if (!ready || !auth?.currentUser) return;
    const timer = window.setInterval(async () => {
      const user = auth?.currentUser;
      if (!user) return;
      try {
        const outcome = await verifyPwaSessionWithApi({
          clinicApiUrl: CLINIC_API_URL,
          idToken: await user.getIdToken(),
          projectId: firebaseConfig.projectId || ""
        });
        if (outcome.kind === "refresh") {
          await signInWithCustomToken(auth!, outcome.customToken);
        } else if (outcome.kind === "blocked" && !outcome.temporary) {
          setReady(false);
          setBlockedTitle(outcome.title);
          setError(outcome.message);
        } else if (outcome.kind === "blocked") {
          setSyncWarning(outcome.message);
        }
      } catch (e) {
        // Keep the booking screen available during temporary licence API/network failures.
        setSyncWarning(e instanceof Error ? e.message : "Clinic connection temporarily unavailable. Live sync will retry.");
      }
    }, 10 * 60 * 1000);
    return () => window.clearInterval(timer);
  }, [ready, cfApi]);

  // 2. Resolve the clinic directly.
  useEffect(() => {
    if (isCloudflareMode) {
      if (!ready || !cfApi) return;
      let disposed = false;
      const loadCfClinics = async () => {
        try {
          let rows: Clinic[] = [];
          if (requestedClinicId) {
            const single = await cfApi.getClinic(requestedClinicId);
            if (single && single.active) rows = [single];
          }
          if (!rows.length && !requestedClinicId) {
            rows = (await cfApi.getClinics()).filter(c => c.active !== false);
          }
          if (!disposed) {
            setClinics(rows);
            setClinicsLoaded(true);
            setError(rows.length ? "" : "No active clinic was found for this booking link.");
          }
        } catch (e) {
          if (!disposed) {
            setClinicsLoaded(true);
            setError(e instanceof Error ? e.message : "Unable to load clinic profile from Cloudflare API.");
          }
        }
      };
      void loadCfClinics();
      return () => {
        disposed = true;
      };
    }

    if (!ready || !auth?.currentUser) return;
    let disposed = false;

    const loadViaRest = async () => {
      let attempt = 0;
      while (!disposed) {
        try {
          const endpoint = requestedClinicId
            ? CLINIC_API_URL + "/v1/clinics/" + encodeURIComponent(requestedClinicId)
            : CLINIC_API_URL + "/v1/clinics";
          const response = await fetch(endpoint, {
            cache: "no-store",
            headers: { Authorization: "Bearer " + (await auth!.currentUser!.getIdToken()) },
            signal: fetchTimeoutSignal(15000)
          });
          if (response.status === 404) {
            if (!disposed) {
              setClinics([]);
              setClinicsLoaded(true);
              setError("The clinic link is invalid, or this clinic is inactive. Please contact the clinic.");
            }
            return;
          }
          if (!response.ok) {
            const message = response.status >= 500 || response.status === 429
              ? "Clinic service temporarily unavailable (" + response.status + "). Reconnecting automatically…"
              : "Unable to load clinic profile (" + response.status + ").";
            throw new Error(message);
          }
          const data = await response.json() as { clinics?: Clinic[]; clinic?: Clinic };
          const rows = requestedClinicId
            ? (data.clinic && data.clinic.active === true ? [data.clinic] : [])
            : (data.clinics || []);
          if (!disposed) {
            setClinics(rows);
            setClinicsLoaded(true);
            setError(rows.length ? "" : "No active clinic was found for this booking link.");
          }
          return;
        } catch (e) {
          if (disposed) return;
          setClinicsLoaded(true);
          const message = e instanceof Error ? e.message : "Clinic service temporarily unavailable. Reconnecting automatically…";
          setError(message);
          // Retry network failures and temporary server/rate-limit responses. Do not
          // retry permanent client errors such as an invalid request.
          if (!/temporarily unavailable|Failed to fetch|NetworkError|Load failed/i.test(message)) return;
          const delay = Math.min(1500 * (2 ** Math.min(attempt, 5)), 30000);
          attempt += 1;
          await new Promise(resolve => window.setTimeout(resolve, delay));
        }
      }
    };
    void loadViaRest();

    return () => {
      disposed = true;
    };
  }, [ready, requestedClinicId, portalRetryTick]);

  // 3. Doctor directory (Cloudflare REST or Firebase Licensed API)
  useEffect(() => {
    if (isCloudflareMode) {
      if (!clinicId || !ready || !cfApi) {
        setDoctors([]);
        setDoctorsLoaded(false);
        setDoctorError("");
        setDoctorDiagnostics(null);
        setDoctorId("");
        return;
      }
      let disposed = false;
      const loadCfDoctors = async () => {
        try {
          const allDocs = await cfApi.getDoctors(clinicId);
          const activeDocs = sortDoctorsWithDoctor1First(
            allDocs.filter(d => d.active === true && d.isRemoved !== true)
          );
          if (!disposed) {
            setDoctors(activeDocs);
            setDoctorsLoaded(true);
            setDoctorDiagnostics(null);
            setDoctorError("");
            setDoctorId(curr => (activeDocs.some(d => d.id === curr) ? curr : activeDocs[0]?.id || ""));
          }
        } catch (e) {
          if (!disposed) {
            setDoctorsLoaded(true);
            setDoctorError(e instanceof Error ? e.message : "Doctor directory unavailable.");
          }
        }
      };
      void loadCfDoctors();
      return () => {
        disposed = true;
      };
    }

    if (!clinicId || !ready || !auth?.currentUser) {
      setDoctors([]);
      setDoctorsLoaded(false);
      setDoctorError("");
      setDoctorDiagnostics(null);
      setDoctorId("");
      return;
    }
    let disposed = false;
    let doctorsRequestInFlight = false;
    let lastDoctorsFetchAt = 0;

    const loadDoctorsRest = async () => {
      const now = Date.now();
      if (disposed || document.visibilityState !== "visible" || doctorsRequestInFlight ||
          (lastDoctorsFetchAt > 0 && now - lastDoctorsFetchAt < 120_000)) return;
      doctorsRequestInFlight = true;
      lastDoctorsFetchAt = now;
      try {
        const user = auth?.currentUser;
        if (!user) return;
        const response = await fetch(
          CLINIC_API_URL + "/v1/clinics/" + encodeURIComponent(clinicId) + "/doctors",
          {
            cache: "no-store",
            headers: { Authorization: "Bearer " + (await user.getIdToken()) },
            signal: fetchTimeoutSignal(15000)
          }
        );
        if (!response.ok) throw new Error("Doctor directory unavailable (" + response.status + ").");
        const data = (await response.json()) as {
          doctors: Doctor[];
          diagnostics?: { firestoreRecords: number; activeRecords: number; inactiveRecords: number; removedRecords: number; legacyAdded: boolean; returnedDoctors: number };
        };
        const activeDocs = sortDoctorsWithDoctor1First(
          (data.doctors || []).filter(d => d.active === true && d.isRemoved !== true)
        );
        if (!disposed) {
          setDoctors(activeDocs);
          setDoctorsLoaded(true);
          setDoctorDiagnostics(data.diagnostics ? { ...data.diagnostics, clientActiveDoctors: activeDocs.length } : null);
          setDoctorError("");
          setDoctorId(curr => (activeDocs.some(d => d.id === curr) ? curr : activeDocs[0]?.id || ""));
        }
      } catch (e) {
        if (!disposed) {
          setDoctorsLoaded(true);
          setDoctorDiagnostics(null);
          setDoctorError(e instanceof Error ? e.message : "Doctor directory unavailable.");
        }
      } finally {
        doctorsRequestInFlight = false;
      }
    };

    void loadDoctorsRest();
    const refreshId = window.setInterval(() => { void loadDoctorsRest(); }, 120_000);
    const refreshWhenVisible = () => {
      if (document.visibilityState === "visible") void loadDoctorsRest();
    };
    window.addEventListener("focus", refreshWhenVisible);
    document.addEventListener("visibilitychange", refreshWhenVisible);
    return () => {
      disposed = true;
      window.clearInterval(refreshId);
      window.removeEventListener("focus", refreshWhenVisible);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
    };
  }, [clinicId, ready, cfApi, cfRefreshTick]);

  // 4. Real-time doctorAvailability & clinic availability listeners (Cloudflare batch + WS or Firestore)
  useEffect(() => {
    if (isCloudflareMode) {
      if (!clinicId || !ready || !cfApi) {
        setDoctorPlans({});
        setClinicPlans({});
        return;
      }
      let disposed = false;
      const loadBatch = async () => {
        try {
          const { clinicPlans: cp, doctorPlans: dp } = await cfApi.getAvailabilityBatch(clinicId);
          if (!disposed) {
            setClinicPlans(cp);
            setDoctorPlans(dp);
          }
        } catch (err) {
          if (!disposed) {
            setSyncWarning(err instanceof Error ? err.message : "Availability sync will retry.");
          }
        }
      };
      void loadBatch();
      return () => {
        disposed = true;
      };
    }

    if (!clinicId || !ready || !db) {
      setDoctorPlans({});
      setClinicPlans({});
      return;
    }
    const unsubDocPlans = onSnapshot(
      query(collection(db, "clinics", clinicId, "doctorAvailability"), where("clinicId", "==", clinicId)),
      snap => {
        const next: Record<string, AvailabilityPlan> = {};
        snap.docs.forEach(d => {
          const plan = { id: d.id, ...(d.data() as AvailabilityPlan) };
          const separator = d.id.lastIndexOf("__");
          const doctorKey = plan.doctorId || (separator > 0 ? d.id.slice(0, separator) : "");
          const planDate = plan.dateKey || (separator > 0 ? d.id.slice(separator + 2) : "");
          if (doctorKey && planDate) next[`${doctorKey}__${planDate}`] = plan;
          next[d.id] = plan;
        });
        setDoctorPlans(next);
      },
      error => {
        setSyncWarning(error?.code === "permission-denied"
          ? "Live doctor availability needs session recovery. The portal will reconnect automatically."
          : "Live doctor availability is temporarily unavailable. The portal will reconnect automatically.");
      }
    );
    const unsubClinicPlans = onSnapshot(
      query(collection(db, "clinics", clinicId, "availability"), where("clinicId", "==", clinicId)),
      snap => {
        const next: Record<string, AvailabilityPlan> = {};
        snap.docs.forEach(d => {
          next[d.id] = { id: d.id, dateKey: d.id, ...(d.data() as AvailabilityPlan) };
        });
        setClinicPlans(next);
      },
      error => {
        setSyncWarning(error?.code === "permission-denied"
          ? "Live clinic availability needs session recovery. The portal will reconnect automatically."
          : "Live clinic availability is temporarily unavailable. The portal will reconnect automatically.");
      }
    );
    return () => {
      unsubDocPlans();
      unsubClinicPlans();
    };
  }, [clinicId, ready, cfApi, cfRefreshTick]);

  // 4b. Cloudflare Live Queue WebSocket Sync & Patient Appointments History
  useEffect(() => {
    if (!isCloudflareMode || !clinicId || !doctorId || !ready || !cfApi) return;
    const activeDate = todayKey();
    const unsubWs = cfApi.subscribeLiveQueue(
      clinicId,
      doctorId,
      activeDate,
      (update) => {
        if (typeof update.currentQueueNumber === "number") {
          setDoctors(prev =>
            prev.map(d =>
              d.id === doctorId
                ? { ...d, currentQueueNumber: update.currentQueueNumber, activeOperatingDate: activeDate }
                : d
            )
          );
        }
        if (update.type && update.type !== "SNAPSHOT") {
          setCfRefreshTick(n => n + 1);
        }
      },
      () => {
        // Ignore transient WS errors; client falls back to polling
      }
    );
    return () => unsubWs();
  }, [clinicId, doctorId, ready, cfApi, cfUser]);

  useEffect(() => {
    if (!isCloudflareMode || !ready || !cfApi || !cfUser) {
      setCfMyAppointments([]);
      return;
    }
    let disposed = false;
    cfApi.getMyAppointments()
      .then(list => {
        if (!disposed) setCfMyAppointments(list);
      })
      .catch(() => {});
    return () => {
      disposed = true;
    };
  }, [ready, cfApi, cfUser, cfRefreshTick]);

  // 5. Subscribe only to the exact appointment created in this page session.
  useEffect(() => {
    if (isCloudflareMode) {
      if (!clinicId || !ready || !cfApi || !booking?.appointmentId || !cfUser) {
        setAppointment(null);
        return;
      }
      let disposed = false;
      cfApi.getAppointment(clinicId, booking.appointmentId)
        .then(appt => {
          if (!disposed) setAppointment(appt);
        })
        .catch(() => {});
      return () => {
        disposed = true;
      };
    }

    if (!clinicId || !ready || !db || !booking?.appointmentId) {
      setAppointment(null);
      return;
    }
    const appointmentRef = doc(db, "clinics", clinicId, "appointments", booking.appointmentId);
    const unsub = onSnapshot(
      appointmentRef,
      snap => {
        if (!snap.exists()) {
          setAppointment(null);
          return;
        }
        setAppointment({ id: snap.id, ...(snap.data() as Appointment) });
      },
      error => {
        setSyncWarning(error?.code === "permission-denied"
          ? "Your booking updates need a fresh licensed session. The portal will reconnect automatically."
          : "Your booking updates are temporarily unavailable. The portal will reconnect automatically.");
      }
    );
    return () => unsub();
  }, [clinicId, ready, booking?.appointmentId, cfApi, cfUser, cfRefreshTick]);

  // REST check for selected doctor & date
  useEffect(() => {
    setRestAvailability(null);
    setAvailabilityLoaded(false);
    setAvailabilityError("");
    if (isCloudflareMode) {
      if (!clinicId || !doctorId || !date || !ready || !cfApi) return;
      let disposed = false;
      cfApi.getAvailability(clinicId, doctorId, date)
        .then(avail => {
          if (!disposed) {
            setRestAvailability(avail);
            setAvailabilityLoaded(true);
            setAvailabilityError("");
          }
        })
        .catch(e => {
          if (!disposed) {
            setAvailabilityError(e instanceof Error ? e.message : "Availability unavailable.");
          }
        });
      return () => {
        disposed = true;
      };
    }

    if (!clinicId || !doctorId || !date || !ready || !auth?.currentUser) return;
    let disposed = false;
    let availabilityRequestInFlight = false;
    let lastAvailabilityRefreshAt = 0;
    const refresh = async (force = false) => {
      if (disposed || document.visibilityState !== "visible" || availabilityRequestInFlight) return;
      const now = Date.now();
      if (!force && lastAvailabilityRefreshAt > 0 && now - lastAvailabilityRefreshAt < 120_000) return;
      availabilityRequestInFlight = true;
      lastAvailabilityRefreshAt = now;
      try {
        const response = await fetch(
          CLINIC_API_URL +
            "/v1/clinics/" +
            encodeURIComponent(clinicId) +
            "/doctors/" +
            encodeURIComponent(doctorId) +
            "/availability/" +
            encodeURIComponent(date),
          { headers: { Authorization: "Bearer " + (await auth!.currentUser!.getIdToken()) } }
        );
        if (!response.ok) throw new Error("Availability check unavailable (" + response.status + ").");
        const data = (await response.json()) as { availability: ResolvedAvailability | null };
        if (!disposed) {
          setRestAvailability(data.availability);
          setAvailabilityLoaded(true);
          setAvailabilityError("");
        }
      } catch (e) {
        if (!disposed) {
          setAvailabilityError(e instanceof Error ? e.message : "Availability unavailable.");
        }
      } finally {
        availabilityRequestInFlight = false;
      }
    };
    void refresh(true);
    const timer = window.setInterval(() => void refresh(), 120_000);
    const refreshWhenVisible = () => { if (document.visibilityState === "visible") void refresh(); };
    window.addEventListener("focus", refreshWhenVisible);
    document.addEventListener("visibilitychange", refreshWhenVisible);
    return () => {
      disposed = true;
      window.clearInterval(timer);
      window.removeEventListener("focus", refreshWhenVisible);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
    };
  }, [clinicId, doctorId, date, ready, cfApi, cfRefreshTick]);

  // Server-authoritative availability for every visible calendar date.
  useEffect(() => {
    if (isCloudflareMode) {
      // Handled in batch via getAvailabilityBatch + local resolveDoctorDateAvailability
      setRestAvailabilityByDate({});
      return;
    }
    if (!clinicId || !doctorId || !ready || !auth?.currentUser) {
      setRestAvailabilityByDate({});
      return;
    }
    let disposed = false;
    let calendarRequestInFlight = false;
    let lastCalendarRefreshAt = 0;
    const refreshCalendar = async (force = false) => {
      if (disposed || document.visibilityState !== "visible" || calendarRequestInFlight) return;
      const now = Date.now();
      if (!force && lastCalendarRefreshAt > 0 && now - lastCalendarRefreshAt < 5 * 60_000) return;
      calendarRequestInFlight = true;
      lastCalendarRefreshAt = now;
      try {
      const dateKeys = Array.from({ length: 14 }, (_, index) => addDays(todayKey(), index));
      const user = auth?.currentUser;
      if (!user) return;
      const token = await user.getIdToken();
      const entries = await Promise.all(dateKeys.map(async dateKey => {
        try {
          const response = await fetch(
            CLINIC_API_URL + "/v1/clinics/" + encodeURIComponent(clinicId) +
              "/doctors/" + encodeURIComponent(doctorId) + "/availability/" + encodeURIComponent(dateKey),
            { cache: "no-store", headers: { Authorization: "Bearer " + token } }
          );
          if (!response.ok) return null;
          const data = await response.json() as { availability: ResolvedAvailability | null };
          return data.availability ? [dateKey, data.availability] as const : null;
        } catch {
          return null;
        }
      }));
      if (!disposed) {
        const resolved = Object.fromEntries(entries.filter((entry): entry is readonly [string, ResolvedAvailability] => entry !== null));
        setRestAvailabilityByDate(resolved);
      }
      } finally {
        calendarRequestInFlight = false;
      }
    };
    void refreshCalendar(true);
    const refreshWhenVisible = () => {
      if (document.visibilityState === "visible") void refreshCalendar();
    };
    window.addEventListener("focus", refreshWhenVisible);
    document.addEventListener("visibilitychange", refreshWhenVisible);
    return () => {
      disposed = true;
      window.removeEventListener("focus", refreshWhenVisible);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
    };
  }, [clinicId, doctorId, ready]);

  // Computed resolved availability combining live Firestore snapshot + server-authoritative REST data.
  const localResolved = useMemo(() => {
    return resolveDoctorDateAvailability({
      clinic,
      doctor: selectedDoctor,
      doctorPlan: selectedDoctor ? doctorPlans[`${selectedDoctor.id}__${date}`] : undefined,
      clinicPlan: clinicPlans[date],
      dateKey: date
    });
  }, [clinic, selectedDoctor, doctorPlans, clinicPlans, date]);

  const effectiveAvailability: ResolvedAvailability = useMemo(() => {
    // REST reads the exact saved document from the licensed API and is authoritative
    // over a possibly stale client snapshot from an older installed app.
    return restAvailability || restAvailabilityByDate[date] || localResolved;
  }, [restAvailability, restAvailabilityByDate, date, localResolved]);

  const upcomingDays = useMemo(() => {
    const base = todayKey();
    return Array.from({ length: 14 }, (_, idx) => {
      const dk = addDays(base, idx);
      const resolved = resolveDoctorDateAvailability({
        clinic,
        doctor: selectedDoctor,
        doctorPlan: selectedDoctor ? doctorPlans[`${selectedDoctor.id}__${dk}`] : undefined,
        clinicPlan: clinicPlans[dk],
        dateKey: dk
      });
      return { dateKey: dk, ...formatDateChip(dk), resolved: restAvailabilityByDate[dk] || resolved };
    });
  }, [clinic, selectedDoctor, doctorPlans, clinicPlans, restAvailabilityByDate]);

  const unavailable = !doctorsLoaded || !selectedDoctor || !effectiveAvailability.bookable || (!availabilityLoaded && Boolean(availabilityError));

  const upiUri = useMemo(() => {
    if (!clinic?.upiId || !clinic.minAdvanceInr) return "";
    const params = new URLSearchParams({
      pa: clinic.upiId,
      pn: clinic.upiPayeeName || clinic.clinicName,
      am: Number(clinic.minAdvanceInr).toFixed(2),
      cu: "INR",
      tn: "Clinic advance " + date
    });
    return "upi://pay?" + params.toString();
  }, [clinic, date]);

  async function submitBooking() {
    setError("");
    if (!clinic || !selectedDoctor) return;
    if (isCloudflareMode && (!cfApi || !cfUser)) {
      return setError("Please sign in or create your patient account above before confirming booking.");
    }
    if (!isCloudflareMode && !auth?.currentUser) return;
    const normalizedName = clean(name);
    const normalizedMobile = mobile;
    if (normalizedName.length < 2 || normalizedName.length > 80) return setError("Enter the patient's full name.");
    if (!/^[6-9]\d{9}$/.test(normalizedMobile)) return setError("Enter a valid 10-digit Indian mobile number.");
    if (clean(village).length < 2) return setError("Enter the village or town.");
    if (unavailable) return setError("Online booking is unavailable for this doctor on " + date + ".");
    const attemptKey = `${clinicId}|${selectedDoctor.id}|${date}|${normalizedName}|${normalizedMobile}|${clean(village)}|${family}`;
    if (bookingRequestIdRef.current.key !== attemptKey || !bookingRequestIdRef.current.requestId) {
      bookingRequestIdRef.current = {
        key: attemptKey,
        requestId: crypto.randomUUID()
      };
    }
    const stableRequestId = bookingRequestIdRef.current.requestId;

    setBusy(true);
    try {
      if (isCloudflareMode && cfApi) {
        const result = await cfApi.bookOnline({
          clinicId,
          doctorId: selectedDoctor.id,
          operatingDate: date,
          patientName: normalizedName,
          mobileNumber: normalizedMobile,
          villageOrTown: clean(village),
          mobileOwnership: family ? "FAMILY_MEMBER" : "PATIENT_OWN",
          requestId: stableRequestId
        });
        bookingRequestIdRef.current = { key: "", requestId: "" };
        setBooking(result as Booking);
        setCfRefreshTick(n => n + 1);
      } else if (auth?.currentUser) {
        const response = await fetch(CLINIC_API_URL + "/v1/bookings/online", {
          method: "POST",
          headers: {
            Authorization: "Bearer " + (await auth.currentUser.getIdToken()),
            "Content-Type": "application/json"
          },
          signal: fetchTimeoutSignal(20000),
          body: JSON.stringify({
            clinicId,
            doctorId: selectedDoctor.id,
            operatingDate: date,
            patientName: normalizedName,
            mobileNumber: normalizedMobile,
            villageOrTown: clean(village),
            mobileOwnership: family ? "FAMILY_MEMBER" : "PATIENT_OWN",
            requestId: stableRequestId
          })
        });
        const result = (await response.json()) as { booking?: Booking; error?: string };
        if (!response.ok || !result.booking) throw new Error(result.error || "Booking could not be completed.");
        bookingRequestIdRef.current = { key: "", requestId: "" };
        setBooking(result.booking);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Booking could not be completed. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  async function markPaymentInitiated(appointmentId: string) {
    if (!clinicId || !appointmentId) return;
    setActionBusyId(appointmentId);
    try {
      if (isCloudflareMode && cfApi) {
        const updated = await cfApi.markUpiInitiated(clinicId, appointmentId);
        setAppointment(updated);
      } else if (db) {
        await updateDoc(doc(db, "clinics", clinicId, "appointments", appointmentId), {
          paymentStatus: "INITIATED",
          paymentMethod: "UPI",
          updatedAt: serverTimestamp()
        });
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not record payment initiation.");
    } finally {
      setActionBusyId("");
    }
  }

  async function cancelBookingById(appointmentId: string) {
    if (!isCloudflareMode || !cfApi || !clinicId || !appointmentId) return;
    setActionBusyId(appointmentId);
    try {
      await cfApi.cancelAppointment(clinicId, appointmentId);
      if (booking?.appointmentId === appointmentId) {
        setBooking(null);
        setAppointment(null);
      }
      setCfRefreshTick(n => n + 1);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not cancel appointment.");
    } finally {
      setActionBusyId("");
    }
  }

  if (!configured) {
    return (
      <main className="shell">
        <section className="panel">
          <p className="eyebrow">CLINICQUEUE</p>
          <h1>Patient booking</h1>
          <p>
            {isCloudflareMode
              ? "Cloudflare API configuration (VITE_CLOUDFLARE_API_URL) is required before running this PWA."
              : "Firebase Web App configuration is required before running this PWA."}
          </p>
        </section>
      </main>
    );
  }

  return (
    <main className="shell">
      <header className="top clinic-header">
        <div className="clinic-brand-row">
          {clinic?.logoImageData ? (
            <img className="clinic-logo" src={clinic.logoImageData} alt={clinic.clinicName + " logo"} />
          ) : (
            <div className="clinic-logo-placeholder" aria-hidden="true">
              {(clinic?.clinicName || "C").slice(0, 1).toUpperCase()}
            </div>
          )}
          <div>
            <p className="eyebrow">{clinic ? "ONLINE PATIENT PORTAL" : "CLINICQUEUE"}</p>
            <h1>{clinic ? clinic.clinicName : "Clinic Queue"}</h1>
            <p className="sub">
              {clinic
                ? `${clinic.townOrCity}${clinic.address ? " · " + clinic.address : ""}`
                : "Live multi-doctor clinic queue & appointment booking"}
            </p>
          </div>
        </div>
        <div className="header-tools"><label className="language-control"><span>Language / ಭಾಷೆ / भाषा</span><select aria-label="Choose language" value={language} onChange={e=>setLanguage(e.target.value as AppLanguage)}>{LANGUAGE_OPTIONS.map(o=><option key={o.value} value={o.value}>{o.label}</option>)}</select></label><span className="secure">{t("live")}</span></div>
      </header>

      {clinic && (
        <section className="panel clinic-info-card" id="clinic-settings">
          <div className="clinic-details-grid">
            {clinic.workingHours && (
              <div className="info-chip">
                <span className="info-label">{t("hours")}</span>
                <strong>{clinic.workingHours}</strong>
              </div>
            )}
            <div className="info-chip">
              <span className="info-label">{t("days")}</span>
              <strong>
                {clinic.workingDays && clinic.workingDays.length > 0
                  ? formatWorkingDays(clinic.workingDays)
                  : clinic.sundayClosed
                    ? "Mon – Sat (Closed Sunday)"
                    : "All days"}
              </strong>
            </div>
            {clinic.contactNumber && (
              <a className="contact-pill" href={"tel:" + clinic.contactNumber.replace(/\s+/g, "")}>
                Call: {clinic.contactNumber}
              </a>
            )}
            {clinic.whatsappNumber && (
              <a className="contact-pill whatsapp" href={whatsappHref(clinic.whatsappNumber)} target="_blank" rel="noopener noreferrer">
                WhatsApp: {clinic.whatsappNumber}
              </a>
            )}
            {clinic.email && (
              <a className="contact-pill" href={"mailto:" + clinic.email}>
                {clinic.email}
              </a>
            )}
          </div>
          {clinic.clinicInfo && <p className="clinic-about">{clinic.clinicInfo}</p>}
        </section>
      )}

      {!ready && !error && (
        <div className="notice startup-status" role="status">
          <strong>{error ? blockedTitle : "Connecting to the clinic…"}</strong>
          <span>{error || "The patient portal is opening. You can keep this page open while it reconnects."}</span>
          <button type="button" className="secondary startup-refresh" onClick={retryPortalConnection} disabled={portalRetrying}>{portalRetrying ? "Reconnecting…" : "Retry connection"}</button>
        </div>
      )}
      {error && <div className="alert" role="alert">{error} <button type="button" className="secondary startup-refresh" onClick={retryPortalConnection} disabled={portalRetrying}>{portalRetrying ? "Reconnecting…" : "Retry connection"}</button></div>}
      {syncWarning && <div className="alert" role="status">{syncWarning}</div>}

      {!clinicsLoaded && (
        <section className="panel">
          <p className="muted">Loading clinic details…</p>
        </section>
      )}
      {clinicsLoaded && clinics.length === 0 && !error && (
        <section className="panel">
          <div className="alert">This clinic has not been set up yet or is currently inactive. Please contact the clinic.</div>
        </section>
      )}
      {clinicsLoaded && clinics.length > 1 && (
        <section className="panel">
          <div className="alert">Multiple active clinic records detected. Online booking is paused until the clinic administrator keeps only the primary clinic active.</div>
        </section>
      )}

      {booking ? (
        <section className="panel success booking-confirmation">
          <div className="confirmation-heading"><span className="confirmation-check" aria-hidden="true">✓</span><div><p className="eyebrow">{t("confirmed")}</p><h2>{t("token")}</h2></div></div>
          <div className="token">{appointment?.queueLabel || booking.queueLabel || `Q-${booking.queueNumber}`}</div>
          <div className="confirmation-details">
            {(appointment?.doctorName || selectedDoctor) && <div><span>{t("doctor")}</span><strong>{appointment?.doctorName || selectedDoctor?.name}{(appointment?.doctorSpecialization || selectedDoctor?.specialization) ? " · " + (appointment?.doctorSpecialization || selectedDoctor?.specialization) : ""}</strong></div>}
            <div><span>{t("date")}</span><strong>{appointment?.operatingDate || date}</strong></div>
            <div><span>{t("reference")}</span><strong>{booking.bookingRef}</strong></div>
            <div><span>Patient</span><strong>{appointment?.patientName || name}</strong></div>
          </div>
          <p>
            {booking.reused
              ? "We found your existing booking and reused its queue number."
              : "Your place in this doctor’s independent queue has been reserved."}
          </p>
          <div className="notice confirmation-payment-status">
            Advance payment status: <strong>{appointment?.paymentStatus || "PENDING"}</strong>. Payment is optional to reserve your queue
            number; reception verifies all payments separately.
          </div>
          {appointment && (
            <p>
              Live queue status: <strong>{appointment.queueStatus.replaceAll("_", " ")}</strong>
              {selectedDoctor?.currentQueueNumber && selectedDoctor.currentQueueNumber > 0
                ? ` · Now consulting: Q-${selectedDoctor.currentQueueNumber}`
                : ""}
            </p>
          )}
          {clinic && Number(clinic.minAdvanceInr) > 0 && (
            <div className="payment">
              {clinic.upiQrImageData ? (
                <img
                  className="upi-qr-image"
                  src={clinic.upiQrImageData}
                  alt={"Uploaded UPI payment QR for " + (clinic.upiPayeeName || clinic.clinicName)}
                />
              ) : (
                <p className="muted">No UPI QR uploaded yet. You can settle payment at reception.</p>
              )}
              <div>
                <strong>{t("advance")}</strong>
                <p className="muted">
                  ₹{Number(clinic.minAdvanceInr).toLocaleString("en-IN")} to {clinic.upiPayeeName || clinic.clinicName}
                </p>
                {upiUri && (
                  <a
                    className="primary link-button"
                    href={upiUri}
                    onClick={() => {
                      if (booking.appointmentId && (appointment?.paymentStatus || "PENDING") === "PENDING") {
                        void markPaymentInitiated(booking.appointmentId);
                      }
                    }}
                  >
                    Pay advance using UPI
                  </a>
                )}
              </div>
            </div>
          )}
          {isCloudflareMode && booking.appointmentId && (
            <button
              className="secondary"
              style={{ marginBottom: "8px" }}
              onClick={() => void cancelBookingById(booking.appointmentId)}
            >
              Cancel booking
            </button>
          )}
          <button
            className="secondary"
            onClick={() => {
              setBooking(null);
              setAppointment(null);
              setName("");
              setMobile("");
              setVillage("");
            }}
          >
            Book another patient
          </button>
        </section>
      ) : (
        clinic && (
          <>
            {isCloudflareMode && (
              <section className="panel" id="patient-account">
                <div className="step">
                  <span>★</span>
                  <div>
                    <h2>{cfUser ? "Patient account signed in" : "Patient sign in to confirm booking"}</h2>
                    <p>{cfUser ? `Signed in as ${cfUser.email}` : "Sign in or create an account to confirm online tokens and track your queue."}</p>
                  </div>
                </div>
                {cfUser ? (
                  <div>
                    <button type="button" className="secondary" onClick={() => void handleCfLogout()}>
                      Sign out
                    </button>
                    {cfMyAppointments.length > 0 && (
                      <div style={{ marginTop: "12px" }}>
                        <strong>Recent bookings</strong>
                        {cfMyAppointments.slice(0, 3).map(appt => (
                          <div key={appt.id} className="notice" style={{ marginTop: "6px", display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px" }}>
                            <span>
                              <strong>{appt.queueLabel || `Q-${appt.queueNumber}`}</strong> · {appt.operatingDate} · {appt.queueStatus}
                            </span>
                            {appt.queueStatus === "WAITING" && appt.id && (
                              <button type="button" className="secondary" onClick={() => void cancelBookingById(appt.id!)}>
                                Cancel
                              </button>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ) : (
                  <form onSubmit={handleCfAuthSubmit} style={{ display: "grid", gap: "10px" }}>
                    <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                      <button type="button" className={cfAuthMode === "login" ? "primary" : "secondary"} onClick={() => { setCfAuthMode("login"); setCfAuthError(""); }}>Sign in</button>
                      <button type="button" className={cfAuthMode === "register" ? "primary" : "secondary"} onClick={() => { setCfAuthMode("register"); setCfAuthError(""); }}>Create account</button>
                      <button type="button" className={cfAuthMode === "reset" ? "primary" : "secondary"} onClick={() => { setCfAuthMode("reset"); setCfResetSent(false); setCfAuthError(""); }}>Reset password</button>
                    </div>
                    <label>
                      Email
                      <input type="email" required value={cfEmail} onChange={e => setCfEmail(e.target.value)} placeholder="patient@example.com" />
                    </label>
                    {cfAuthMode === "reset" && cfResetSent && (
                      <label>
                        Reset token
                        <input required value={cfResetToken} onChange={e => setCfResetToken(e.target.value)} placeholder="Paste reset token" />
                      </label>
                    )}
                    {(cfAuthMode !== "reset" || cfResetSent) && (
                      <label>
                        {cfAuthMode === "reset" ? "New password" : "Password"}
                        <input type="password" required minLength={8} value={cfPassword} onChange={e => setCfPassword(e.target.value)} placeholder="Minimum 8 characters" />
                      </label>
                    )}
                    {cfAuthError && <div className="alert">{cfAuthError}</div>}
                    <button type="submit" className="primary" disabled={cfAuthBusy}>
                      {cfAuthBusy
                        ? "Please wait…"
                        : cfAuthMode === "register"
                          ? "Create account & sign in"
                          : cfAuthMode === "reset"
                            ? (cfResetSent ? "Update password" : "Request reset token")
                            : "Sign in"}
                    </button>
                  </form>
                )}
              </section>
            )}
            <section className="patient-welcome" id="home">
              <div className="welcome-copy"><span className="welcome-kicker">YOUR HEALTH, ONE STEP CLOSER</span><h2>Hello{ name.trim() ? ", " + name.trim().split(" ")[0] : " there" } 👋</h2><p>Book your next check-up in seconds.</p></div>
              <div className="welcome-mark" aria-hidden="true">✚</div>
            </section>
            <section className="panel" id="doctor-directory">
              <div className="step">
                <span>1</span>
                <div>
                  <h2>{t("chooseDoctor")}</h2>
                  <p>{t("independent")}</p>
                </div>
              </div>

              <label className="doctor-search"><span>Find a doctor</span><input type="search" value={doctorSearch} onChange={e => setDoctorSearch(e.target.value)} placeholder="Search by name or speciality" /></label>
              {doctorsLoaded && !doctorError && doctors.length > 0 && (
                <p className="directory-count" aria-live="polite">
                  {doctorSearch.trim()
                    ? `Showing ${filteredDoctors.length} of ${doctors.length} active doctors`
                    : `All ${doctors.length} active doctors are displayed`}
                  {doctorDiagnostics && doctorDiagnostics.returnedDoctors !== doctors.length
                    ? ` · API directory returned ${doctorDiagnostics.returnedDoctors}`
                    : ""}
                </p>
              )}
              {!doctorsLoaded && <p className="muted">{t("loadingDoctors")}</p>}
              {doctorError && (
                <div className="alert" role="alert">
                  {doctorError} Retrying automatically.
                </div>
              )}
              {doctorsLoaded && !doctorError && doctors.length === 0 && (
                <div className="alert">No active doctors are currently available for booking. Please contact the clinic.</div>
              )}

              <div className="doctor-grid">
                {filteredDoctors.map(doc => {
                  const selected = doc.id === doctorId;
                  const tone = statusTone(doc.currentLocationStatus);
                  const currentTodayLabel =
                    doc.activeOperatingDate === todayKey() && doc.currentQueueNumber && doc.currentQueueNumber > 0
                      ? `Now consulting Q-${doc.currentQueueNumber}`
                      : consultationLabel(doc.consultationStatus);

                  return (
                    <button
                      type="button"
                      key={doc.id}
                      className={"doctor-card" + (selected ? " selected" : "")}
                      onClick={() => setDoctorId(doc.id)}
                    >
                      <div className="doctor-card-top">
                        {doc.photoImageData ? (
                          <img className="doctor-avatar" src={doc.photoImageData} alt={doc.name} />
                        ) : (
                          <div className="doctor-avatar placeholder" aria-hidden="true">
                            {doc.name.slice(0, 1).toUpperCase()}
                          </div>
                        )}
                        <div className="doctor-identity">
                          <div className="doctor-name-row">
                            <strong>{doc.name}</strong>
                            {(doc.doctorId === "DR001" || doc.id === "DR001" || doc.id === "legacy-primary") ? (
                              <span className="code-badge" style={{ background: "var(--brand)", color: "#fff", fontWeight: 700 }}>
                                Doctor No. 1 • Primary Doctor
                              </span>
                            ) : (
                              <span className="code-badge">
                                {(() => {
                                  const num = (doc.doctorId || doc.id).match(/^DR0*(\d+)$/i)?.[1];
                                  return num ? `Doctor No. ${parseInt(num, 10)}` : (doc.doctorId || doc.id);
                                })()}
                              </span>
                            )}
                          </div>
                          <p className="doctor-sub">
                            {[doc.designation, doc.specialization, doc.qualification].filter(Boolean).join(" · ") ||
                              "Consulting Doctor"}
                          </p>
                        </div>
                      </div>
                      <div className="doctor-meta-row">
                        <span className={"status-pill " + tone}>
                          Today: {statusLabel(doc.currentLocationStatus)}
                        </span>
                        <span className="live-chamber">{currentTodayLabel}</span>
                      </div>
                      {(doc.startTime || doc.workingDays) && (
                        <p className="doctor-schedule">
                          {formatWorkingDays(doc.workingDays)}
                          {doc.startTime && doc.endTime ? ` · ${doc.startTime}–${doc.endTime}` : ""}
                        </p>
                      )}
                      {doc.description && <p className="doctor-desc">{doc.description}</p>}
                    </button>
                  );
                })}
              </div>
            </section>

            {selectedDoctor && (
              <section className="panel booking-panel" id="booking-details">
                <div className="step">
                  <span>2</span>
                  <div>
                    <h2>{t("chooseDate")}</h2>
                    <p>{t("availability")} {selectedDoctor.name}.</p>
                  </div>
                </div>

                <div className="doctor-profile-banner">
                {selectedDoctor.photoImageData ? <img src={selectedDoctor.photoImageData} alt={selectedDoctor.name} /> : <div className="doctor-profile-placeholder">{selectedDoctor.name.slice(0,1).toUpperCase()}</div>}
                <div className="doctor-profile-copy"><span>SELECTED SPECIALIST</span><h2>{selectedDoctor.name}</h2><p>{[selectedDoctor.designation,selectedDoctor.specialization,selectedDoctor.qualification].filter(Boolean).join(" · ") || "Consulting Doctor"}</p><small>{formatWorkingDays(selectedDoctor.workingDays)}{selectedDoctor.startTime && selectedDoctor.endTime ? ` · ${selectedDoctor.startTime}–${selectedDoctor.endTime}` : ""}</small></div>
                <span className={"status-pill " + statusTone(selectedDoctor.currentLocationStatus)}>{statusLabel(selectedDoctor.currentLocationStatus)}</span>
              </div>
              <div className="date-strip" role="listbox" aria-label="Upcoming dates">
                  {upcomingDays.map(item => {
                    const active = item.dateKey === date;
                    const tone = item.resolved.bookable ? "open" : "closed";
                    return (
                      <button
                        type="button"
                        key={item.dateKey}
                        className={`date-tile ${tone}${active ? " active" : ""}`}
                        onClick={() => setDate(item.dateKey)}
                      >
                        <span className="tile-dow">{item.dow}</span>
                        <strong className="tile-day">{item.day}</strong>
                        <span className="tile-month">{item.month}</span>
                        <span className="tile-state">{item.resolved.bookable ? t("open") : t("off")}</span>
                      </button>
                    );
                  })}
                </div>

                <label>
                  Or pick any date
                  <input type="date" min={todayKey()} value={date} onChange={e => setDate(e.target.value)} />
                </label>

                {effectiveAvailability.bookable ? (
                  <div className="notice">
                    <strong>{selectedDoctor.name}</strong> is <strong>{statusLabel(effectiveAvailability.status)}</strong> on{" "}
                    <strong>{date}</strong>. Booking assigns a sequential token in this doctor’s queue.
                  </div>
                ) : (
                  <div className="alert">
                    <strong>{selectedDoctor.name}</strong> is marked{" "}
                    <strong>{statusLabel(effectiveAvailability.status)}</strong> on <strong>{date}</strong>.
                    {effectiveAvailability.returnDate ? ` Expected return: ${effectiveAvailability.returnDate}.` : ""}
                    {effectiveAvailability.note ? ` (${effectiveAvailability.note})` : ""} Please choose an open date or another doctor.
                  </div>
                )}
              </section>
            )}

            <section className="panel">
              <div className="step">
                <span>3</span>
                <div>
                  <h2>{t("patientDetails")}</h2>
                  <p>{t("familyHint")}</p>
                </div>
              </div>
              <label>
                Patient full name
                <input
                  value={name}
                  onChange={e => setName(e.target.value)}
                  placeholder={t("enterName")}
                  maxLength={80}
                />
              </label>
              <label>
                Mobile number
                <input
                  value={mobile}
                  onChange={e => setMobile(e.target.value.replace(/\D/g, "").slice(0, 10))}
                  type="tel"
                  inputMode="numeric"
                  autoComplete="tel"
                  maxLength={10}
                  pattern="[6-9][0-9]{9}"
                  placeholder={t("enterMobile")}
                />
              </label>
              <label>
                Village / town
                <input
                  value={village}
                  onChange={e => setVillage(e.target.value)}
                  placeholder={t("enterVillage")}
                  maxLength={80}
                />
              </label>
              <label className="check">
                <input type="checkbox" checked={family} onChange={e => setFamily(e.target.checked)} />
                Booking for a family member using this mobile number
              </label>
            </section>

            <section className="panel">
              <div className="step">
                <span>4</span>
                <div>
                  <h2>{t("payment")}</h2>
                  <p>{t("optional")}</p>
                </div>
              </div>
              {clinic.upiQrImageData ? (
                <div className="payment">
                  <img
                    className="upi-qr-image"
                    src={clinic.upiQrImageData}
                    alt={"Uploaded UPI payment QR for " + (clinic.upiPayeeName || clinic.clinicName)}
                  />
                  <div>
                    <strong>{clinic.upiPayeeName || clinic.clinicName}</strong>
                    <p className="muted">UPI ID: {clinic.upiId || "Not configured"}</p>
                    <p className="muted">Suggested advance: ₹{Number(clinic.minAdvanceInr || 0).toLocaleString("en-IN")}</p>
                    {upiUri && (
                      <a className="secondary link-button" href={upiUri}>
                        Open UPI app
                      </a>
                    )}
                  </div>
                </div>
              ) : (
                <div className="notice">No UPI QR image has been uploaded yet. You can pay directly at reception.</div>
              )}

              <button
                className="primary full-width"
                disabled={busy || unavailable || !name.trim() || !mobile.trim() || !village.trim() || (isCloudflareMode && !cfUser)}
                onClick={submitBooking}
              >
                {busy
                  ? t("issuing")
                  : isCloudflareMode && !cfUser
                    ? "Sign in above to confirm booking"
                    : t("confirm")}
              </button>
            </section>
          </>
        )
      )}


      {!booking && <nav className="patient-bottom-nav" aria-label="Patient navigation">
        <a href="#home"><span>⌂</span>Home</a>
        <a href="#booking-details"><span>▣</span>Appointment</a>
        <a href={clinic?.whatsappNumber ? whatsappHref(clinic.whatsappNumber) : clinic?.contactNumber ? "tel:" + clinic.contactNumber.replace(/\s+/g, "") : "#clinic-settings"} target={clinic?.whatsappNumber ? "_blank" : undefined} rel={clinic?.whatsappNumber ? "noopener noreferrer" : undefined}><span>◌</span>Chat</a>
        <a href="#clinic-settings"><span>⚙</span>Settings</a>
      </nav>}
      <footer className="site-footer">
        ClinicQueue • Patient details are shared only with {clinic?.clinicName || "your clinic"} to manage your visit.
        <span className="developer-credit">
          Developer: <a href="https://www.svanamsofts.com" target="_blank" rel="noopener noreferrer">www.svanamsofts.com</a> — Vijayapura
        </span>
      </footer>
    </main>
  );
}
