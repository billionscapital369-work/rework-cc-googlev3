import {
  Appointment,
  AvailabilityPlan,
  AvailabilityStatus,
  BookingSource,
  Clinic,
  DailyCollectionSummary,
  DateAvailabilityEvaluation,
  DoctorAvailabilityPlan,
  DoctorCollectionBreakdown,
  DoctorLocationStatus,
  DoctorProfile,
  OverrideType,
  PaymentMethod,
  PaymentStatus,
  QueueStatus,
  ReceptionistProfile,
  getDoctorCode,
  getDoctorNumber,
  getQueueLabel,
  getReceptionistCode,
  isAvailabilityBookable,
  isDoctorLocationBookable,
  isOwnerDoctor,
  isPaymentRefundedOrReversed,
  safeAvailabilityStatus,
  safeBookingSource,
  safeDoctorLocation,
  safePaymentMethod,
  safePaymentStatus,
  safeQueueStatus,
} from './models';

const MOBILE_REGEX = /^[6-9][0-9]{9}$/;
const DATE_KEY_REGEX = /^20[2-9][0-9]-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$/;
const REF_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const SHORT_DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function todayIstDateKey(nowMillis: number = Date.now()): string {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return fmt.format(new Date(nowMillis));
}

function parseDateKeyUtcParts(dateKey: string): { year: number; month: number; day: number } | null {
  if (!DATE_KEY_REGEX.test(dateKey)) return null;
  const [y, m, d] = dateKey.split('-').map((v) => parseInt(v, 10));
  const check = new Date(Date.UTC(y, m - 1, d));
  if (
    check.getUTCFullYear() !== y ||
    check.getUTCMonth() !== m - 1 ||
    check.getUTCDate() !== d
  ) {
    return null;
  }
  return { year: y, month: m, day: d };
}

function formatUtcDateKey(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function upcomingIstDateKeys(days: number = 14, nowMillis: number = Date.now()): string[] {
  const today = todayIstDateKey(nowMillis);
  const parts = parseDateKeyUtcParts(today);
  if (!parts) return [today];
  const base = Date.UTC(parts.year, parts.month - 1, parts.day);
  const list: string[] = [];
  for (let i = 0; i < days; i++) {
    list.push(formatUtcDateKey(new Date(base + i * 86_400_000)));
  }
  return list;
}

export function expandDateRange(startDateKey: string, endDateKey: string): string[] {
  const startParts = parseDateKeyUtcParts(startDateKey);
  const endParts = parseDateKeyUtcParts(endDateKey);
  if (!startParts || !endParts || endDateKey < startDateKey) return [];
  let cursor = Date.UTC(startParts.year, startParts.month - 1, startParts.day);
  const endMs = Date.UTC(endParts.year, endParts.month - 1, endParts.day);
  const result: string[] = [];
  let guard = 0;
  while (cursor <= endMs && guard < 60) {
    result.push(formatUtcDateKey(new Date(cursor)));
    cursor += 86_400_000;
    guard++;
  }
  return result;
}

export function isValidDateKey(dateKey: string): boolean {
  return parseDateKeyUtcParts(dateKey) !== null;
}

/** Returns Sunday=0 through Saturday=6 using the clinic's IST date key. */
export function dayOfWeekIst(dateKey: string): number | null {
  const parts = parseDateKeyUtcParts(dateKey);
  if (!parts) return null;
  return new Date(Date.UTC(parts.year, parts.month - 1, parts.day)).getUTCDay();
}

export function isSundayIst(dateKey: string): boolean {
  return dayOfWeekIst(dateKey) === 0;
}

export function formatShortDateDisplay(dateKey: string): string {
  const parts = parseDateKeyUtcParts(dateKey);
  if (!parts) return dateKey;
  const d = new Date(Date.UTC(parts.year, parts.month - 1, parts.day));
  return `${SHORT_DAYS[d.getUTCDay()]}, ${String(parts.day).padStart(2, '0')} ${SHORT_MONTHS[parts.month - 1]}`;
}

export function shiftReportMonth(monthKey: string, offset: number): string {
  const [yRaw, mRaw] = monthKey.split('-');
  const year = parseInt(yRaw, 10);
  const month = parseInt(mRaw, 10);
  if (Number.isNaN(year) || Number.isNaN(month) || month < 1 || month > 12) return monthKey;
  const absoluteMonth = year * 12 + (month - 1) + offset;
  const nextYear = Math.floor(absoluteMonth / 12);
  const nextMonth = ((absoluteMonth % 12) + 12) % 12 + 1;
  return `${String(nextYear).padStart(4, '0')}-${String(nextMonth).padStart(2, '0')}`;
}

export function normalizeMobile(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) return digits.slice(2);
  if (digits.length === 11 && digits.startsWith('0')) return digits.slice(1);
  return digits;
}

export function isValidIndianMobile(raw: string): boolean {
  return MOBILE_REGEX.test(normalizeMobile(raw));
}

export function isValidPatientName(raw: string): boolean {
  const len = raw.trim().length;
  return len >= 2 && len <= 80;
}

export function isValidVillageOrTown(raw: string): boolean {
  const len = raw.trim().length;
  return len >= 2 && len <= 80;
}

export function generateNextDoctorId(existingDoctors: DoctorProfile[]): string {
  const nonRemoved = existingDoctors.filter((d) => !d.isRemoved);
  const usedNumbers = new Set<number>();
  for (const doc of nonRemoved) {
    const n = getDoctorNumber(doc);
    if (n !== null) usedNumbers.add(n);
  }
  let candidate = usedNumbers.has(1) || nonRemoved.some((d) => isOwnerDoctor(d)) ? 2 : 1;
  while (usedNumbers.has(candidate)) {
    candidate++;
  }
  return `DR${String(candidate).padStart(3, '0')}`;
}

export function sortDoctorsWithDoctor1First(doctors: DoctorProfile[]): DoctorProfile[] {
  return [...doctors].sort((a, b) => {
    const aOwner = isOwnerDoctor(a) || getDoctorNumber(a) === 1 || getDoctorCode(a).toUpperCase() === 'DR001' ? 0 : 1;
    const bOwner = isOwnerDoctor(b) || getDoctorNumber(b) === 1 || getDoctorCode(b).toUpperCase() === 'DR001' ? 0 : 1;
    if (aOwner !== bOwner) return aOwner - bOwner;
    const aNum = getDoctorNumber(a) ?? Number.MAX_SAFE_INTEGER;
    const bNum = getDoctorNumber(b) ?? Number.MAX_SAFE_INTEGER;
    if (aNum !== bNum) return aNum - bNum;
    return a.name.toLowerCase().localeCompare(b.name.toLowerCase());
  });
}

export function generateNextReceptionistId(existingReceptionists: ReceptionistProfile[]): string {
  let maxNum = 0;
  for (const rec of existingReceptionists) {
    const raw = getReceptionistCode(rec);
    const match = /^REC(\d+)$/i.exec(raw);
    if (match) {
      const n = parseInt(match[1], 10);
      if (n > maxNum) maxNum = n;
    }
  }
  return `REC${String(maxNum + 1).padStart(3, '0')}`;
}

function deterministicShortHash(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  const part1 = (h1 >>> 0).toString(16).padStart(8, '0');
  const part2 = (h2 >>> 0).toString(16).padStart(8, '0');
  return `${part1}${part2}`.slice(0, 12);
}

export function buildOnlineIdempotencyKey(
  clinicId: string,
  operatingDate: string,
  mobileNumber: string,
  patientName: string,
): string {
  const normalizedMobile = normalizeMobile(mobileNumber);
  const normalizedName = patientName.trim().toLowerCase().replace(/\s+/g, ' ');
  const digest = deterministicShortHash(`${clinicId}|${operatingDate}|${normalizedMobile}|${normalizedName}`);
  const compactDate = operatingDate.replace(/-/g, '');
  return `online_${compactDate}_${normalizedMobile}_${digest}`;
}

export function buildWalkInIdempotencyKey(
  clinicId: string,
  operatingDate: string,
  mobileNumber: string,
  patientName: string,
): string {
  const normalizedMobile = normalizeMobile(mobileNumber);
  const normalizedName = patientName.trim().toLowerCase().replace(/\s+/g, ' ');
  const digest = deterministicShortHash(`walkin|${clinicId}|${operatingDate}|${normalizedMobile}|${normalizedName}`);
  const compactDate = operatingDate.replace(/-/g, '');
  return `walkin_${compactDate}_${normalizedMobile}_${digest}`;
}

export function generateBookingReference(): string {
  const bytes = new Uint8Array(8);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 8; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  let out = 'CQ-';
  for (let i = 0; i < 8; i++) {
    out += REF_ALPHABET[bytes[i] % REF_ALPHABET.length];
  }
  return out;
}

export function buildUpiPaymentUri(
  upiId: string,
  payeeName: string,
  amountInr: number,
  clinicName: string,
  operatingDate: string,
): string {
  const pa = encodeURIComponent(upiId.trim());
  const pn = encodeURIComponent(payeeName.trim() || clinicName.trim());
  const tn = encodeURIComponent(`Clinic Advance ${operatingDate}`);
  return `upi://pay?pa=${pa}&pn=${pn}&am=${amountInr}&cu=INR&tn=${tn}`;
}

export function evaluateDateAvailability(
  clinic: Clinic,
  dateKey: string,
  savedPlansByDate: Record<string, AvailabilityPlan>,
  todayDateKey: string = todayIstDateKey(),
  currentBookedCountForDate: number = 0,
): DateAvailabilityEvaluation {
  const sunday = isSundayIst(dateKey);
  const explicitPlan = savedPlansByDate[dateKey];

  if (explicitPlan) {
    const st = safeAvailabilityStatus(explicitPlan.status);
    const bookable = isAvailabilityBookable(st) && currentBookedCountForDate < clinic.dailyCapacity;
    let overrideRequired = OverrideType.NONE;
    if (st === AvailabilityStatus.HOSPITAL_CLOSED) {
      overrideRequired = OverrideType.SUNDAY_HOLIDAY;
    } else if (!isAvailabilityBookable(st)) {
      overrideRequired = OverrideType.OUT_OF_TOWN_EXCEPTION;
    } else if (currentBookedCountForDate >= clinic.dailyCapacity) {
      overrideRequired = OverrideType.WEEKDAY_CAPACITY;
    }
    return {
      dateKey,
      isSunday: sunday,
      status: st,
      returnDate: explicitPlan.returnDate,
      note: explicitPlan.note,
      bookableByPatient: bookable,
      requiredWalkInOverride: overrideRequired,
    };
  }

  if (sunday && clinic.sundayClosed) {
    return {
      dateKey,
      isSunday: true,
      status: AvailabilityStatus.HOSPITAL_CLOSED,
      returnDate: '',
      note: '',
      bookableByPatient: false,
      requiredWalkInOverride: OverrideType.SUNDAY_HOLIDAY,
    };
  }

  if (dateKey === todayDateKey) {
    const todayLoc = safeDoctorLocation(clinic.doctorLocationStatus);
    if (todayLoc !== DoctorLocationStatus.NOT_UPDATED && !isDoctorLocationBookable(todayLoc)) {
      let mapped = AvailabilityStatus.UNAVAILABLE;
      if (todayLoc === DoctorLocationStatus.OUT_OF_TOWN) mapped = AvailabilityStatus.OUT_OF_TOWN;
      else if (todayLoc === DoctorLocationStatus.ON_LEAVE) mapped = AvailabilityStatus.ON_LEAVE;
      else if (todayLoc === DoctorLocationStatus.TEMPORARILY_UNAVAILABLE) {
        mapped = AvailabilityStatus.TEMPORARILY_UNAVAILABLE;
      }
      return {
        dateKey,
        isSunday: sunday,
        status: mapped,
        returnDate: '',
        note: '',
        bookableByPatient: false,
        requiredWalkInOverride: OverrideType.OUT_OF_TOWN_EXCEPTION,
      };
    }
  }

  const capacityReached = currentBookedCountForDate >= clinic.dailyCapacity;
  return {
    dateKey,
    isSunday: sunday,
    status: AvailabilityStatus.IN_TOWN,
    returnDate: '',
    note: '',
    bookableByPatient: !capacityReached,
    requiredWalkInOverride: capacityReached ? OverrideType.WEEKDAY_CAPACITY : OverrideType.NONE,
  };
}

export function evaluateDoctorDateAvailability(
  clinic: Clinic,
  doctor: DoctorProfile | null | undefined,
  dateKey: string,
  doctorPlansByDate: Record<string, DoctorAvailabilityPlan>,
  clinicPlansByDate: Record<string, AvailabilityPlan>,
  todayDateKey: string = todayIstDateKey(),
  currentBookedCountForDate: number = 0,
): DateAvailabilityEvaluation {
  if (!doctor) {
    return evaluateDateAvailability(clinic, dateKey, clinicPlansByDate, todayDateKey, currentBookedCountForDate);
  }

  const sunday = isSundayIst(dateKey);
  const capacityReached = currentBookedCountForDate >= clinic.dailyCapacity;

  const explicitDoctorPlan = doctorPlansByDate[dateKey];
  if (explicitDoctorPlan) {
    const st = safeAvailabilityStatus(explicitDoctorPlan.status);
    const bookable = doctor.active && isAvailabilityBookable(st) && !capacityReached;
    let overrideRequired = OverrideType.NONE;
    if (st === AvailabilityStatus.HOSPITAL_CLOSED) {
      overrideRequired = OverrideType.SUNDAY_HOLIDAY;
    } else if (!isAvailabilityBookable(st)) {
      overrideRequired = OverrideType.OUT_OF_TOWN_EXCEPTION;
    } else if (capacityReached) {
      overrideRequired = OverrideType.WEEKDAY_CAPACITY;
    }
    return {
      dateKey,
      isSunday: sunday,
      status: st,
      returnDate: explicitDoctorPlan.returnDate,
      note: explicitDoctorPlan.note,
      bookableByPatient: bookable,
      requiredWalkInOverride: overrideRequired,
    };
  }

  const explicitClinicPlan = clinicPlansByDate[dateKey];
  if (explicitClinicPlan && !isAvailabilityBookable(safeAvailabilityStatus(explicitClinicPlan.status))) {
    const st = safeAvailabilityStatus(explicitClinicPlan.status);
    return {
      dateKey,
      isSunday: sunday,
      status: st,
      returnDate: explicitClinicPlan.returnDate,
      note: explicitClinicPlan.note,
      bookableByPatient: false,
      requiredWalkInOverride:
        st === AvailabilityStatus.HOSPITAL_CLOSED
          ? OverrideType.SUNDAY_HOLIDAY
          : OverrideType.OUT_OF_TOWN_EXCEPTION,
    };
  }

  if (!doctor.active) {
    return {
      dateKey,
      isSunday: sunday,
      status: AvailabilityStatus.UNAVAILABLE,
      returnDate: '',
      note: 'Doctor inactive',
      bookableByPatient: false,
      requiredWalkInOverride: OverrideType.OUT_OF_TOWN_EXCEPTION,
    };
  }

  const dow = dayOfWeekIst(dateKey);
  if (doctor.workingDays.length > 0 && dow !== null && !doctor.workingDays.includes(dow)) {
    return {
      dateKey,
      isSunday: sunday,
      status:
        sunday && clinic.sundayClosed && !explicitClinicPlan
          ? AvailabilityStatus.HOSPITAL_CLOSED
          : AvailabilityStatus.UNAVAILABLE,
      returnDate: '',
      note: 'Not scheduled on this day',
      bookableByPatient: false,
      requiredWalkInOverride:
        sunday && clinic.sundayClosed ? OverrideType.SUNDAY_HOLIDAY : OverrideType.OUT_OF_TOWN_EXCEPTION,
    };
  }

  if (sunday && clinic.sundayClosed && !explicitClinicPlan) {
    return {
      dateKey,
      isSunday: true,
      status: AvailabilityStatus.HOSPITAL_CLOSED,
      returnDate: '',
      note: '',
      bookableByPatient: false,
      requiredWalkInOverride: OverrideType.SUNDAY_HOLIDAY,
    };
  }

  if (dateKey === todayDateKey) {
    const todayLoc = safeDoctorLocation(doctor.currentLocationStatus);
    if (todayLoc !== DoctorLocationStatus.NOT_UPDATED && !isDoctorLocationBookable(todayLoc)) {
      let mapped = AvailabilityStatus.UNAVAILABLE;
      if (todayLoc === DoctorLocationStatus.OUT_OF_TOWN) mapped = AvailabilityStatus.OUT_OF_TOWN;
      else if (todayLoc === DoctorLocationStatus.ON_LEAVE) mapped = AvailabilityStatus.ON_LEAVE;
      else if (todayLoc === DoctorLocationStatus.TEMPORARILY_UNAVAILABLE) {
        mapped = AvailabilityStatus.TEMPORARILY_UNAVAILABLE;
      }
      return {
        dateKey,
        isSunday: sunday,
        status: mapped,
        returnDate: '',
        note: '',
        bookableByPatient: false,
        requiredWalkInOverride: OverrideType.OUT_OF_TOWN_EXCEPTION,
      };
    }
  }

  return {
    dateKey,
    isSunday: sunday,
    status: AvailabilityStatus.IN_CLINIC,
    returnDate: '',
    note: '',
    bookableByPatient: !capacityReached,
    requiredWalkInOverride: capacityReached ? OverrideType.WEEKDAY_CAPACITY : OverrideType.NONE,
  };
}

export function filterDoctorActiveQueue(appointments: Appointment[]): Appointment[] {
  const rank = (s: QueueStatus) => {
    if (s === QueueStatus.IN_CONSULTATION) return 0;
    if (s === QueueStatus.WAITING) return 1;
    if (s === QueueStatus.ABSENT) return 2;
    return 3;
  };
  return appointments
    .filter((appt) => {
      const st = safeQueueStatus(appt.queueStatus);
      return st === QueueStatus.IN_CONSULTATION || st === QueueStatus.WAITING || st === QueueStatus.ABSENT;
    })
    .sort((a, b) => {
      const rA = rank(safeQueueStatus(a.queueStatus));
      const rB = rank(safeQueueStatus(b.queueStatus));
      if (rA !== rB) return rA - rB;
      const eA = a.emergencyPriority ? 0 : 1;
      const eB = b.emergencyPriority ? 0 : 1;
      if (eA !== eB) return eA - eB;
      const arA = a.absentReturnPriority ? 0 : 1;
      const arB = b.absentReturnPriority ? 0 : 1;
      if (arA !== arB) return arA - arB;
      return a.queueNumber - b.queueNumber;
    });
}

export function findNextEligiblePatient(appointments: Appointment[]): Appointment | null {
  return filterDoctorActiveQueue(appointments).find((a) => safeQueueStatus(a.queueStatus) === QueueStatus.WAITING) ?? null;
}

export function findNextTwoEligiblePatients(appointments: Appointment[]): Appointment[] {
  return filterDoctorActiveQueue(appointments)
    .filter((a) => safeQueueStatus(a.queueStatus) === QueueStatus.WAITING)
    .slice(0, 2);
}

export function searchAppointments(appointments: Appointment[], rawQuery: string): Appointment[] {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return [...appointments].sort((a, b) => a.queueNumber - b.queueNumber);
  const normalizedQueueQuery = q.replace(/^q-/, '').replace(/^q/, '');
  return appointments
    .filter(
      (appt) =>
        appt.patientName.toLowerCase().includes(q) ||
        appt.mobileNumber.includes(q) ||
        appt.villageOrTown.toLowerCase().includes(q) ||
        appt.doctorName.toLowerCase().includes(q) ||
        appt.bookingRef.toLowerCase().includes(q) ||
        getQueueLabel(appt).toLowerCase().includes(q) ||
        (normalizedQueueQuery.length > 0 && String(appt.queueNumber) === normalizedQueueQuery),
    )
    .sort((a, b) => a.queueNumber - b.queueNumber);
}

export function computeDailyCollectionSummary(
  appointments: Appointment[],
  doctors: DoctorProfile[],
): DailyCollectionSummary {
  const sorted = [...appointments].sort((a, b) => a.queueNumber - b.queueNumber);
  const onlineCount = sorted.filter((a) => safeBookingSource(a.bookingSource) === BookingSource.ONLINE).length;
  const walkInCount = sorted.filter((a) => safeBookingSource(a.bookingSource) === BookingSource.WALK_IN).length;
  const completedCount = sorted.filter((a) => safeQueueStatus(a.queueStatus) === QueueStatus.COMPLETED).length;
  const cancelledCount = sorted.filter((a) => safeQueueStatus(a.queueStatus) === QueueStatus.CANCELLED).length;

  let verifiedCashCount = 0;
  let verifiedCashInr = 0;
  let verifiedUpiCount = 0;
  let verifiedUpiInr = 0;
  let verifiedOtherCount = 0;
  let verifiedOtherInr = 0;
  let pendingCount = 0;
  let pendingExpectedInr = 0;
  let notReceivedCount = 0;
  let refundedCount = 0;
  let refundedInr = 0;

  for (const appt of sorted) {
    const pStatus = safePaymentStatus(appt.paymentStatus);
    const method = safePaymentMethod(appt.paymentMethod);
    if (pStatus === PaymentStatus.VERIFIED) {
      const amt = Math.max(0, appt.paidAmountInr);
      if (method === PaymentMethod.CASH) {
        verifiedCashCount++;
        verifiedCashInr += amt;
      } else if (method === PaymentMethod.UPI) {
        verifiedUpiCount++;
        verifiedUpiInr += amt;
      } else {
        verifiedOtherCount++;
        verifiedOtherInr += amt;
      }
    } else if (isPaymentRefundedOrReversed(pStatus)) {
      refundedCount++;
      const eff = appt.refundedAmountInr > 0 ? appt.refundedAmountInr : appt.paidAmountInr;
      refundedInr += Math.max(0, eff);
    } else if (pStatus === PaymentStatus.PENDING || pStatus === PaymentStatus.INITIATED) {
      pendingCount++;
      if (safeQueueStatus(appt.queueStatus) !== QueueStatus.CANCELLED) {
        pendingExpectedInr += Math.max(0, appt.advanceAmountInr);
      }
    } else if (pStatus === PaymentStatus.NOT_RECEIVED) {
      notReceivedCount++;
    }
  }

  const netVerifiedInr = Math.max(0, verifiedCashInr + verifiedUpiInr + verifiedOtherInr);
  const doctorNamesById = new Map(doctors.map((d) => [d.id, d.name]));
  const grouped = new Map<string, Appointment[]>();
  for (const appt of sorted) {
    const key = appt.doctorId && appt.doctorId.trim() ? appt.doctorId : 'unassigned-historical';
    const existing = grouped.get(key) ?? [];
    existing.push(appt);
    grouped.set(key, existing);
  }

  const doctorBreakdowns: DoctorCollectionBreakdown[] = Array.from(grouped.entries())
    .map(([docId, list]) => {
      const resolvedName =
        docId === 'unassigned-historical'
          ? 'Historical / Unassigned'
          : doctorNamesById.get(docId) ||
            list.find((a) => a.doctorName.trim().length > 0)?.doctorName ||
            docId;
      let cash = 0;
      let upi = 0;
      let other = 0;
      let ref = 0;
      for (const appt of list) {
        const pStatus = safePaymentStatus(appt.paymentStatus);
        if (pStatus === PaymentStatus.VERIFIED) {
          const amt = Math.max(0, appt.paidAmountInr);
          const m = safePaymentMethod(appt.paymentMethod);
          if (m === PaymentMethod.CASH) cash += amt;
          else if (m === PaymentMethod.UPI) upi += amt;
          else other += amt;
        } else if (isPaymentRefundedOrReversed(pStatus)) {
          const eff = appt.refundedAmountInr > 0 ? appt.refundedAmountInr : appt.paidAmountInr;
          ref += Math.max(0, eff);
        }
      }
      return {
        doctorId: docId,
        doctorName: resolvedName,
        totalAppointments: list.length,
        completedCount: list.filter((a) => safeQueueStatus(a.queueStatus) === QueueStatus.COMPLETED).length,
        cancelledCount: list.filter((a) => safeQueueStatus(a.queueStatus) === QueueStatus.CANCELLED).length,
        verifiedCashInr: cash,
        verifiedUpiInr: upi,
        verifiedOtherInr: other,
        refundedInr: ref,
        netCollectedInr: Math.max(0, cash + upi + other),
      };
    })
    .sort((a, b) => a.doctorName.toLowerCase().localeCompare(b.doctorName.toLowerCase()));

  return {
    totalAppointments: sorted.length,
    onlineCount,
    walkInCount,
    completedCount,
    cancelledCount,
    verifiedCashCount,
    verifiedCashInr,
    verifiedUpiCount,
    verifiedUpiInr,
    verifiedOtherCount,
    verifiedOtherInr,
    pendingCount,
    pendingExpectedInr,
    notReceivedCount,
    refundedCount,
    refundedInr,
    netVerifiedInr,
    doctorBreakdowns,
    itemizedRecords: sorted,
  };
}
