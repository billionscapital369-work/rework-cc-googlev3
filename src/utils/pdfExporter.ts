import {
  Appointment,
  Clinic,
  DailyCollectionSummary,
  PatientProfileRecord,
  PaymentStatus,
  getQueueLabel,
  isPaymentRefundedOrReversed,
  safeBookingSource,
  safePaymentMethod,
  safePaymentStatus,
} from '../domain/models';

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function escapeCsvCell(raw: string): string {
  const s = raw.replace(/"/g, '""');
  return /[",\n]/.test(s) ? `"${s}"` : s;
}

export function triggerFileDownload(fileName: string, content: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function buildCollectionCsv(
  clinic: Clinic,
  operatingDate: string,
  summary: DailyCollectionSummary,
): string {
  const headers = [
    'Clinic',
    'Date',
    'Queue Token',
    'Booking Ref',
    'Patient Name',
    'Mobile',
    'Village/Town',
    'Doctor',
    'Source',
    'Queue Status',
    'Payment Status',
    'Payment Method',
    'Paid INR',
    'Refunded INR',
    'Advance INR',
  ];
  const rows = summary.itemizedRecords.map((appt) =>
    [
      clinic.clinicName,
      operatingDate,
      getQueueLabel(appt),
      appt.bookingRef,
      appt.patientName,
      appt.mobileNumber,
      appt.villageOrTown,
      appt.doctorName || 'Unassigned',
      safeBookingSource(appt.bookingSource),
      appt.queueStatus,
      appt.paymentStatus,
      appt.paymentMethod,
      String(appt.paidAmountInr),
      String(appt.refundedAmountInr),
      String(appt.advanceAmountInr),
    ]
      .map(escapeCsvCell)
      .join(','),
  );
  return [headers.map(escapeCsvCell).join(','), ...rows].join('\n');
}

export function printDailyCollectionReport(
  clinic: Clinic,
  operatingDate: string,
  doctorFilterLabel: string,
  summary: DailyCollectionSummary,
  generatedByLabel: string,
): boolean {
  const popup = window.open('', '_blank', 'width=900,height=720');
  if (!popup) {
    window.print();
    return false;
  }

  const meta = [
    clinic.address,
    clinic.townOrCity,
    clinic.contactNumber ? `Ph: ${clinic.contactNumber}` : '',
  ]
    .filter(Boolean)
    .join(' · ');

  const doctorRows = summary.doctorBreakdowns
    .map(
      (r) => `
      <tr>
        <td>${escapeHtml(r.doctorName)}</td>
        <td>${r.totalAppointments} (${r.completedCount} done)</td>
        <td class="num">₹${r.verifiedCashInr}</td>
        <td class="num">₹${r.verifiedUpiInr}</td>
        <td class="num">₹${r.refundedInr}</td>
        <td class="num"><strong>₹${r.netCollectedInr}</strong></td>
      </tr>`,
    )
    .join('');

  const itemRows = summary.itemizedRecords
    .map((appt) => {
      const pStatus = safePaymentStatus(appt.paymentStatus);
      let amtText = `Exp ₹${appt.advanceAmountInr}`;
      if (pStatus === PaymentStatus.VERIFIED) {
        amtText = `${safePaymentMethod(appt.paymentMethod)} ₹${appt.paidAmountInr}`;
      } else if (isPaymentRefundedOrReversed(pStatus)) {
        const rAmt = appt.refundedAmountInr > 0 ? appt.refundedAmountInr : appt.paidAmountInr;
        amtText = `-₹${rAmt}`;
      }
      return `
      <tr>
        <td class="num"><strong>${escapeHtml(getQueueLabel(appt))}</strong></td>
        <td>${escapeHtml(appt.patientName)}</td>
        <td>${escapeHtml(appt.doctorName || 'Unassigned')}</td>
        <td>${escapeHtml(safeBookingSource(appt.bookingSource))}</td>
        <td>${escapeHtml(pStatus)}</td>
        <td class="num"><strong>${escapeHtml(amtText)}</strong></td>
      </tr>`;
    })
    .join('');

  const html = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(clinic.clinicName)} — Daily Collection (${escapeHtml(operatingDate)})</title>
  <style>
    body { font-family: Arial, sans-serif; color: #172B3A; margin: 28px; font-size: 12px; }
    h1 { margin: 0 0 4px; font-size: 18px; color: #173B57; }
    h2 { margin: 18px 0 8px; font-size: 13px; color: #173B57; border-bottom: 1px solid #D2E0E6; padding-bottom: 4px; }
    .meta { color: #526A78; font-size: 11px; margin-bottom: 12px; }
    .summary { background: #F0F6FA; border: 1px solid #D2E0E6; padding: 12px; border-radius: 6px; line-height: 1.6; }
    table { width: 100%; border-collapse: collapse; margin-top: 6px; }
    th, td { border-bottom: 1px solid #E2E8F0; padding: 6px 8px; text-align: left; }
    th { background: #F5FAFC; font-size: 11px; color: #526A78; text-transform: uppercase; }
    .num { font-family: monospace; text-align: right; }
    @media print { body { margin: 16px; } }
  </style>
</head>
<body>
  <div style="display:flex;align-items:center;gap:12px;">
    ${clinic.logoImageData ? `<img src="${clinic.logoImageData}" style="width:48px;height:48px;object-fit:cover;border-radius:8px;" />` : ''}
    <div>
      <h1>${escapeHtml(clinic.clinicName || 'Clinic')}</h1>
      <div class="meta">${escapeHtml(meta)}</div>
    </div>
  </div>
  <p><strong>Daily Collection Report · Date: ${escapeHtml(operatingDate)} · Filter: ${escapeHtml(doctorFilterLabel)}</strong><br/>
  <span class="meta">Prepared by: ${escapeHtml(generatedByLabel || 'Clinic Staff')} · Generated: ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} IST</span></p>

  <div class="summary">
    <strong>Net Verified Collected: ₹${summary.netVerifiedInr}</strong><br/>
    Cash Verified: ₹${summary.verifiedCashInr} (${summary.verifiedCashCount}) &nbsp;|&nbsp;
    UPI Verified: ₹${summary.verifiedUpiInr} (${summary.verifiedUpiCount}) &nbsp;|&nbsp;
    Other: ₹${summary.verifiedOtherInr} (${summary.verifiedOtherCount})<br/>
    Pending / Initiated (Excluded from Collected): ₹${summary.pendingExpectedInr} (${summary.pendingCount}) &nbsp;|&nbsp;
    Not Received: ${summary.notReceivedCount}<br/>
    Refunded / Reversed: ₹${summary.refundedInr} (${summary.refundedCount}) &nbsp;|&nbsp;
    Total Visits: ${summary.totalAppointments} (Completed ${summary.completedCount}, Cancelled ${summary.cancelledCount})
  </div>

  <h2>Doctor-wise Collection Breakdown</h2>
  <table>
    <thead><tr><th>Doctor</th><th>Visits</th><th class="num">Cash</th><th class="num">UPI</th><th class="num">Refunded</th><th class="num">Net Verified</th></tr></thead>
    <tbody>${doctorRows || '<tr><td colspan="6">No doctor records for this selection.</td></tr>'}</tbody>
  </table>

  <h2>Itemized Patient & Payment Ledger</h2>
  <table>
    <thead><tr><th class="num">Token</th><th>Patient</th><th>Doctor</th><th>Source</th><th>Pay Status</th><th class="num">Mode / Amt</th></tr></thead>
    <tbody>${itemRows || '<tr><td colspan="6">No appointments recorded for this date.</td></tr>'}</tbody>
  </table>

  <script>window.onload = function() { window.print(); };</script>
</body>
</html>`;

  popup.document.open();
  popup.document.write(html);
  popup.document.close();
  return true;
}

export function buildClinicBackupJson(
  clinic: Clinic,
  patients: PatientProfileRecord[],
  appointments: Appointment[],
): string {
  return JSON.stringify(
    {
      schemaVersion: 1,
      exportedAt: new Date().toISOString(),
      clinicId: clinic.id,
      clinicName: clinic.clinicName,
      patientCount: patients.length,
      appointmentCount: appointments.length,
      patients,
      appointments,
    },
    null,
    2,
  );
}

export function buildPatientDirectoryCsv(patients: PatientProfileRecord[]): string {
  const headers = [
    'Patient ID',
    'Name',
    'Mobile Number',
    'Village/Town',
    'Registration Date',
    'Last Visit Date',
    'WhatsApp Consent',
  ];
  const rows = patients.map((p) =>
    [
      p.patientId,
      p.name,
      p.mobileNumber,
      p.village,
      p.registrationDate,
      p.lastVisitDate,
      p.whatsappConsent ? 'YES' : 'NO',
    ]
      .map(escapeCsvCell)
      .join(','),
  );
  return [headers.map(escapeCsvCell).join(','), ...rows].join('\n');
}

export function validateClinicBackupJson(
  rawJson: string,
  targetClinicId: string,
): {
  isValid: boolean;
  clinicId: string;
  backupTimestamp: string;
  patientCount: number;
  appointmentCount: number;
  rawJson: string;
  errorMessage?: string;
} {
  try {
    const parsed = JSON.parse(rawJson) as Record<string, unknown>;
    const clinicId = typeof parsed.clinicId === 'string' ? parsed.clinicId : '';
    const patients = Array.isArray(parsed.patients) ? parsed.patients : [];
    const appointments = Array.isArray(parsed.appointments) ? parsed.appointments : [];
    const backupTimestamp =
      typeof parsed.exportedAt === 'string' ? parsed.exportedAt : 'Unknown timestamp';
    if (!clinicId) {
      return {
        isValid: false,
        clinicId: '',
        backupTimestamp,
        patientCount: 0,
        appointmentCount: 0,
        rawJson,
        errorMessage: 'Backup JSON is missing clinicId.',
      };
    }
    if (clinicId !== targetClinicId) {
      return {
        isValid: false,
        clinicId,
        backupTimestamp,
        patientCount: patients.length,
        appointmentCount: appointments.length,
        rawJson,
        errorMessage: `Clinic isolation check failed: this backup belongs to clinic '${clinicId}', not '${targetClinicId}'.`,
      };
    }
    return {
      isValid: true,
      clinicId,
      backupTimestamp,
      patientCount: patients.length,
      appointmentCount: appointments.length,
      rawJson,
    };
  } catch {
    return {
      isValid: false,
      clinicId: '',
      backupTimestamp: '',
      patientCount: 0,
      appointmentCount: 0,
      rawJson,
      errorMessage: 'Invalid backup JSON format.',
    };
  }
}
