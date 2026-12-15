/**
 * Monthly billing rate for one contract worker (housekeeping, gardener,
 * plumber...), built up from the salary the customer wants the worker paid.
 *
 * Statutory items follow the rate sheet we send customers: PF, ESI, bonus and
 * gratuity are on the MINIMUM WAGE (Basic + VDA), not on gross; leave and
 * holiday wages are on gross. Anything above the minimum wage is "other
 * allowance", which is why two roles on the same wage code differ only in
 * leave wages.
 *
 * Amounts are kept in paise all the way through and rounded only for display,
 * as the rate sheet's spreadsheet does, so the figures match it. The cost is
 * that a column of rounded lines can be ₹1 off its rounded total.
 */

export const MIN_WAGES = {
  unskilled: 15505,
  skilled: 16105,
} as const;
export type WageCode = keyof typeof MIN_WAGES | "custom";

// Percentages of the minimum wage unless noted.
export const RATES = {
  pfEmployee: 12,
  esiEmployee: 0.75,
  pfEmployer: 12,
  pfProvision: 1,
  esiEmployer: 3.25,
  bonus: 8.33,
  leaveOnGross: 7.69, // of gross salary
  gratuity: 4.81,
};

// ESI covers employees earning up to this gross a month; above it, none is due.
export const ESI_GROSS_CEILING = 21000;

export const DEFAULTS = {
  labourWelfareFund: 3,
  uniform: 300,
  serviceChargePct: 10,
  gstPct: 18,
};

export type RateSettings = {
  /** Whether the salary entered is gross or what the worker takes home. */
  salaryIs: "gross" | "inhand";
  includeEsi: boolean;
  labourWelfareFund: number;
  uniform: number;
  serviceChargePct: number;
  gstPct: number;
};

export type RateBreakdown = {
  minWage: number;
  otherAllowance: number;
  gross: number;
  pfEmployee: number;
  esiEmployee: number;
  inHand: number;
  pfEmployer: number;
  pfProvision: number;
  esiEmployer: number;
  bonus: number;
  leaveWages: number;
  gratuity: number;
  labourWelfareFund: number;
  uniform: number;
  statutoryTotal: number;
  costToCompany: number;
  serviceCharge: number;
  rateBeforeGst: number;
  gst: number;
  rateInclGst: number;
  /** Salary entered is below the minimum wage: the allowance came out negative. */
  belowMinimum: boolean;
  /** ESI is switched on but this worker's gross is above the ESI ceiling. */
  outsideEsi: boolean;
};

const pct = (base: number, p: number) => (base * p) / 100;

export function computeRate(minWage: number, salary: number, s: RateSettings): RateBreakdown {
  const pfEmployee = pct(minWage, RATES.pfEmployee);
  const esiIfCovered = s.includeEsi ? pct(minWage, RATES.esiEmployee) : 0;
  // Deductions depend only on the minimum wage, so in-hand inverts exactly.
  // ESI is per worker: above the ceiling none is due, so a supervisor on
  // 23,000 carries none while the housekeeping staff beside them do.
  const grossIfCovered = s.salaryIs === "gross" ? salary : salary + pfEmployee + esiIfCovered;
  const esiCovered = s.includeEsi && grossIfCovered <= ESI_GROSS_CEILING;
  const esiEmployee = esiCovered ? esiIfCovered : 0;
  const gross = s.salaryIs === "gross" ? salary : salary + pfEmployee + esiEmployee;
  const inHand = gross - pfEmployee - esiEmployee;

  const pfEmployer = pct(minWage, RATES.pfEmployer);
  const pfProvision = pct(minWage, RATES.pfProvision);
  const esiEmployer = esiCovered ? pct(minWage, RATES.esiEmployer) : 0;
  const bonus = pct(minWage, RATES.bonus);
  const leaveWages = pct(gross, RATES.leaveOnGross);
  const gratuity = pct(minWage, RATES.gratuity);
  const labourWelfareFund = s.labourWelfareFund;
  const uniform = s.uniform;
  const statutoryTotal =
    pfEmployer + pfProvision + esiEmployer + bonus + leaveWages + gratuity + labourWelfareFund + uniform;

  const costToCompany = gross + statutoryTotal;
  const serviceCharge = pct(costToCompany, s.serviceChargePct);
  const rateBeforeGst = costToCompany + serviceCharge;
  const gst = pct(rateBeforeGst, s.gstPct);

  return {
    minWage,
    otherAllowance: gross - minWage,
    gross,
    pfEmployee,
    esiEmployee,
    inHand,
    pfEmployer,
    pfProvision,
    esiEmployer,
    bonus,
    leaveWages,
    gratuity,
    labourWelfareFund,
    uniform,
    statutoryTotal,
    costToCompany,
    serviceCharge,
    rateBeforeGst,
    gst,
    rateInclGst: rateBeforeGst + gst,
    belowMinimum: gross < minWage,
    outsideEsi: s.includeEsi && !esiCovered,
  };
}

/** The rows of the breakdown, in rate-sheet order, for the screen and the printout. */
export function breakdownRows(s: RateSettings): {
  section?: string;
  label: string;
  key: keyof RateBreakdown;
  strong?: boolean;
  highlight?: boolean;
}[] {
  return [
    { section: "A. Worker's wage", label: "Basic + VDA (minimum wage)", key: "minWage" },
    { label: "Other allowance", key: "otherAllowance" },
    { label: "Gross salary", key: "gross", strong: true },
    { label: `Less: employee PF (${RATES.pfEmployee}% of min. wage)`, key: "pfEmployee" },
    ...(s.includeEsi
      ? [{ label: `Less: employee ESI (${RATES.esiEmployee}% of min. wage)`, key: "esiEmployee" as const }]
      : []),
    { label: "Worker in-hand", key: "inHand", strong: true },
    { section: "B. Employer statutory & other costs", label: `PF – employer (${RATES.pfEmployer}% of min. wage)`, key: "pfEmployer" },
    { label: `PF statutory provision (${RATES.pfProvision}% of min. wage)`, key: "pfProvision" },
    ...(s.includeEsi
      ? [{ label: `ESI – employer (${RATES.esiEmployer}% of min. wage)`, key: "esiEmployer" as const }]
      : []),
    { label: `Bonus (${RATES.bonus}% of min. wage)`, key: "bonus" },
    { label: `Leave & holiday wages (${RATES.leaveOnGross}% of gross)`, key: "leaveWages" },
    { label: `Gratuity (${RATES.gratuity}% of min. wage)`, key: "gratuity" },
    { label: "Labour Welfare Fund", key: "labourWelfareFund" },
    { label: "Uniform, ID card & PPE", key: "uniform" },
    { label: "Total statutory & other costs", key: "statutoryTotal", strong: true },
    { label: "Cost to company (A + B)", key: "costToCompany", strong: true },
    { label: `Service charge (${s.serviceChargePct}%)`, key: "serviceCharge" },
    { label: "Rate per person per month (before GST)", key: "rateBeforeGst", strong: true, highlight: true },
    { label: `GST (${s.gstPct}%)`, key: "gst" },
    { label: "Rate per person per month (incl. GST)", key: "rateInclGst", strong: true },
  ];
}
