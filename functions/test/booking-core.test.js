const test = require("node:test");
const assert = require("node:assert/strict");
const { normalizeMobile, validateBooking, onlineIdempotencyKey, validateRequestId, requiredWalkInOverride, resolveWalkInPayment, matchesExistingOnlineBooking } = require("../booking-core");

const valid = {
  patientName:"  Ramesh   Patil ", mobileNumber:"+91 9876543210",
  villageOrTown:"Dharwad", operatingDate:"2026-12-14", bookingSource:"ONLINE"
};

test("normalizes Indian mobile and patient name", () => {
  const booking = validateBooking(valid);
  assert.equal(booking.patientName, "Ramesh Patil");
  assert.equal(booking.mobileNumber, "9876543210");
  assert.equal(normalizeMobile("09876543210"), "9876543210");
  assert.equal(validateBooking({...valid, patientName:"ಶ್ರೀಶೈಲ್ ಪಾಟೀಲ್"}).patientName, "ಶ್ರೀಶೈಲ್ ಪಾಟೀಲ್");
});

test("rejects invalid mobile, impossible date, and short patient name", () => {
  assert.throws(() => validateBooking({...valid, mobileNumber:"12345"}));
  assert.throws(() => validateBooking({...valid, operatingDate:"2026-02-31"}));
  assert.throws(() => validateBooking({...valid, patientName:"A"}));
});

test("same online patient and date always get the same idempotency key", () => {
  const a = validateBooking(valid);
  const b = validateBooking({...valid, patientName:"ramesh patil"});
  assert.equal(onlineIdempotencyKey("clinic1", a), onlineIdempotencyKey("clinic1", b));
  assert.notEqual(onlineIdempotencyKey("clinic1", a), onlineIdempotencyKey("clinic1", validateBooking({...valid, patientName:"Lakshmi Patil"})));
});

test("walk-in request IDs must be opaque and non-trivial", () => {
  assert.equal(validateRequestId("walkin_request_123456"), "walkin_request_123456");
  assert.throws(() => validateRequestId("123"));
});

test("walk-in override policy is explicit for date closure and capacity", () => {
  const clinic = { sundayClosed:true, dailyCapacity:2 };
  assert.equal(requiredWalkInOverride(clinic, "2026-12-13", null, 1), "SUNDAY_HOLIDAY");
  assert.equal(requiredWalkInOverride(clinic, "2026-12-14", {status:"OUT_OF_TOWN"}, 1), "OUT_OF_TOWN_EXCEPTION");
  assert.equal(requiredWalkInOverride(clinic, "2026-12-14", null, 3), "WEEKDAY_CAPACITY");
  assert.equal(requiredWalkInOverride(clinic, "2026-12-14", null, 2), "NONE");
});

test("walk-in payment stays pending unless an authorized receptionist confirms it", () => {
  assert.deepEqual(resolveWalkInPayment({paymentVerifiedNow:false,paymentMethod:"UPI",paidAmountInr:500}, false), {
    paymentStatus:"PENDING", paymentMethod:"NONE", paidAmountInr:0
  });
  assert.throws(() => resolveWalkInPayment({paymentVerifiedNow:true,paymentMethod:"UPI",paidAmountInr:500}, false), /Only clinic reception/);
  assert.deepEqual(resolveWalkInPayment({paymentVerifiedNow:true,paymentMethod:"UPI",paidAmountInr:500}, true), {
    paymentStatus:"VERIFIED", paymentMethod:"UPI", paidAmountInr:500
  });
  assert.throws(() => resolveWalkInPayment({paymentVerifiedNow:true,paymentMethod:"NONE",paidAmountInr:0}, true));
});

test("reception walk-in reuses an existing online booking for the same patient and date", () => {
  const booking = validateBooking(valid);
  assert.equal(matchesExistingOnlineBooking({
    bookingSource:"ONLINE", operatingDate:booking.operatingDate,
    mobileNumber:booking.mobileNumber, patientName:"Ramesh   Patil"
  }, booking), true);
  assert.equal(matchesExistingOnlineBooking({
    bookingSource:"WALK_IN", operatingDate:booking.operatingDate,
    mobileNumber:booking.mobileNumber, patientName:booking.patientName
  }, booking), false);
  assert.equal(matchesExistingOnlineBooking({
    bookingSource:"ONLINE", operatingDate:"2026-12-15",
    mobileNumber:booking.mobileNumber, patientName:booking.patientName
  }, booking), false);
});

test("server online booking matcher normalizes name whitespace and mobile formatting", () => {
  const booking = validateBooking(valid);
  assert.equal(matchesExistingOnlineBooking({
    bookingSource:"ONLINE", operatingDate:booking.operatingDate,
    mobileNumber:"+91 9876543210", patientName:"Ramesh   Patil"
  }, booking), true);
  assert.equal(matchesExistingOnlineBooking({
    bookingSource:"ONLINE", operatingDate:booking.operatingDate,
    mobileNumber:booking.mobileNumber, patientName:"Ramesh Patil"
  }, {...booking, patientName:"Ramesh Patil Jr"})
  , false);
});
