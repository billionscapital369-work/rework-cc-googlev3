"use strict";

const PUBLIC_CLINIC_FIELDS = [
  "clinicName",
  "townOrCity",
  "logoImageData",
  "address",
  "contactNumber",
  "whatsappNumber",
  "email",
  "workingDays",
  "workingHours",
  "clinicInfo",
  "setupCompleted",
  "doctorName",
  "doctorSpecialization",
  "upiId",
  "upiPayeeName",
  "upiQrImageData",
  "minAdvanceInr",
  "dailyCapacity",
  "sundayClosed",
  "active",
  "themeId",
  "consultationStatus",
  "currentQueueNumber"
];

function toPublicClinic(id, data) {
  if (!data || data.active !== true) return null;
  const clinic = { id, active: true };
  for (const field of PUBLIC_CLINIC_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(data, field)) {
      clinic[field] = data[field];
    }
  }
  return clinic;
}

module.exports = { PUBLIC_CLINIC_FIELDS, toPublicClinic };
