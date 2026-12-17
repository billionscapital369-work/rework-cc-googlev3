const crypto = require("node:crypto");

const VALID_SOURCE = new Set(["ONLINE", "WALK_IN"]);

function normalizePatientName(value) {
  return String(value || "").trim().replace(/\s+/g, " ");
}
function normalizeMobile(value) {
  let digits = String(value || "").replace(/\D/g, "");
  if (digits.length === 12 && digits.startsWith("91")) digits = digits.slice(2);
  if (digits.length === 11 && digits.startsWith("0")) digits = digits.slice(1);
  return digits;
}
function validateBooking(input) {
  const name = normalizePatientName(input.patientName);
  const mobile = normalizeMobile(input.mobileNumber);
  const village = String(input.villageOrTown || "").trim();
  const date = String(input.operatingDate || "");
  const source = String(input.bookingSource || "ONLINE").toUpperCase();
  if (name.length < 2 || name.length > 80 || /[0-9]/.test(name)) throw new Error("Enter a valid patient name.");
  if (!/^[6-9]\d{9}$/.test(mobile)) throw new Error("Enter a valid 10-digit Indian mobile number.");
  if (village.length < 2 || village.length > 80) throw new Error("Enter a valid village or town.");
  const match = /^(20\d{2})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) throw new Error("Invalid appointment date.");
  const parsed = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  if (parsed.getUTCFullYear() !== Number(match[1]) || parsed.getUTCMonth() + 1 !== Number(match[2]) || parsed.getUTCDate() !== Number(match[3])) {
    throw new Error("Invalid appointment date.");
  }
  if (!VALID_SOURCE.has(source)) throw new Error("Invalid booking source.");
  return { patientName:name, mobileNumber:mobile, villageOrTown:village, operatingDate:date, bookingSource:source };
}
function onlineIdempotencyKey(clinicId, booking) {
  return crypto.createHash("sha256")
    .update([clinicId, booking.operatingDate, booking.mobileNumber, booking.patientName.toLocaleLowerCase("en-IN")].join("|"))
    .digest("hex");
}
function requiredWalkInOverride(clinic, dateKey, availability, nextQueue) {
  if (availability && availability.status && availability.status !== "IN_TOWN") return "OUT_OF_TOWN_EXCEPTION";
  const [year, month, day] = dateKey.split("-").map(Number);
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  if (clinic.sundayClosed === true && weekday === 0) return "SUNDAY_HOLIDAY";
  if (nextQueue > Number(clinic.dailyCapacity || 0)) return "WEEKDAY_CAPACITY";
  return "NONE";
}
function matchesExistingOnlineBooking(existing, booking) {
  return existing && existing.bookingSource === "ONLINE" &&
    existing.operatingDate === booking.operatingDate &&
    normalizeMobile(existing.mobileNumber) === booking.mobileNumber &&
    normalizePatientName(existing.patientName).toLocaleLowerCase("en-IN") === booking.patientName.toLocaleLowerCase("en-IN");
}
function resolveWalkInPayment(input, isAuthorizedReceptionist) {
  const verified = input.paymentVerifiedNow === true;
  if (!verified) return { paymentStatus:"PENDING", paymentMethod:"NONE", paidAmountInr:0 };
  if (!isAuthorizedReceptionist) throw new Error("Only clinic reception can verify a payment.");
  const method = String(input.paymentMethod || "");
  const amount = Number(input.paidAmountInr);
  if (!["CASH", "UPI"].includes(method)) throw new Error("Select CASH or UPI as the verified payment method.");
  if (!Number.isInteger(amount) || amount < 1 || amount > 50000) throw new Error("Enter a valid received amount.");
  return { paymentStatus:"VERIFIED", paymentMethod:method, paidAmountInr:amount };
}
function validateRequestId(value) {
  const id = String(value || "");
  if (!/^[A-Za-z0-9_-]{16,80}$/.test(id)) throw new Error("A valid booking request ID is required.");
  return id;
}
module.exports = { normalizePatientName, normalizeMobile, validateBooking, onlineIdempotencyKey, validateRequestId, requiredWalkInOverride, resolveWalkInPayment, matchesExistingOnlineBooking };
