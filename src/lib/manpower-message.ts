/**
 * Reads a customer's manpower enquiry, as the sales team forwards it on
 * WhatsApp, into defaults for the manpower rate calculator:
 *
 *   Name: Karur Gastro Foundation
 *   Address: No 203, Kovai Main Road, ... Karur, 639002
 *   TTL Manpower: 4 +1
 *   Duty Hrs: 8 Hrs / 2 shift
 *   Billing: Monthly 1 to 30 attendance closing
 *   Work: Housekeeping
 *   Quote: Gents - 18500 /- Female : 17500 /- Supervisor - 23000/-
 *
 * The labels are what people actually type, so each is matched loosely and
 * any of them may be missing. Text from a screenshot comes through OCR and
 * carries the chat's sender line and @mentions; those are ignored.
 */

export type ParsedRole = {
  name: string;
  salary: number;
  persons: number;
  skilled: boolean;
};

export type ParsedEnquiry = {
  customer: string;
  address: string;
  dutyHours: string;
  billing: string;
  work: string;
  roles: ParsedRole[];
  /** Things the message left open that someone should check. */
  warnings: string[];
};

// "Label: value" on its own line; the label may be written several ways.
function field(text: string, labels: string[]): string {
  for (const label of labels) {
    const m = new RegExp(`^\\s*${label}\\s*[:\\-–]\\s*(.+)$`, "im").exec(text);
    if (m) return m[1].trim();
  }
  return "";
}

const SUPERVISOR = /supervisor|super\s*visor|incharge|in-charge/i;
// Roles that sit on the skilled minimum wage rather than unskilled.
const SKILLED = /supervisor|incharge|in-charge|plumber|electrician|technician|driver/i;

function roleName(label: string, work: string): string {
  const l = label.trim();
  if (/^(gents?|male|men|boys?)$/i.test(l)) return work ? `${work} (Male)` : "Male";
  if (/^(female|ladies|lady|women|girls?)$/i.test(l)) return work ? `${work} (Female)` : "Female";
  return l.replace(/\b\w/g, (c) => c.toUpperCase());
}

export function parseEnquiry(text: string): ParsedEnquiry {
  const customer = field(text, ["name", "client", "customer", "company"]);
  const address = field(text, ["address", "location", "site"]);
  const dutyHours = field(text, ["duty\\s*hrs?", "duty\\s*hours?", "timing", "shift"]);
  const billing = field(text, ["billing"]);
  const work = field(text, ["work", "service", "scope"]);
  const manpower = field(text, ["ttl\\s*manpower", "total\\s*manpower", "manpower", "head\\s*count", "staff"]);
  const quote = field(text, ["quote", "salary", "salaries", "rate"]);
  const warnings: string[] = [];

  // "Gents - 18500 /- Female : 17500 /- Supervisor - 23000/-"
  const roles: ParsedRole[] = [];
  const roleRe = /([A-Za-z][A-Za-z .]*?)\s*[-:–=]\s*(?:rs\.?|₹)?\s*(\d[\d,]*)/gi;
  for (const m of (quote || text).matchAll(roleRe)) {
    const salary = Number(m[2].replace(/,/g, ""));
    // Phone numbers, pin codes and the like are not monthly salaries.
    if (salary < 5000 || salary > 200000) continue;
    const label = m[1].replace(/^(quote|salary|rate)\s*/i, "").trim();
    if (!label) continue;
    roles.push({ name: roleName(label, work), salary, persons: 0, skilled: SKILLED.test(label) });
  }

  // "4 +1": staff, then supervisors. Spread over the roles that carry them.
  const counts = (manpower.match(/\d+/g) ?? []).map(Number);
  if (roles.length > 0 && counts.length > 0) {
    const supervisors = roles.filter((r) => SUPERVISOR.test(r.name));
    const staff = roles.filter((r) => !SUPERVISOR.test(r.name));
    const staffCount = counts[0];
    const supCount = counts.length > 1 ? counts.slice(1).reduce((a, b) => a + b, 0) : 0;
    if (supervisors.length > 0) {
      supervisors.forEach((r, i) => (r.persons = i === 0 ? supCount || 1 : 0));
    }
    if (staff.length === 1) {
      staff[0].persons = staffCount;
    } else if (staff.length > 1) {
      // The message gives one number for all staff; split it as evenly as it
      // goes and say so, since only the customer knows the real split.
      const base = Math.floor(staffCount / staff.length);
      staff.forEach((r, i) => (r.persons = base + (i < staffCount % staff.length ? 1 : 0)));
      warnings.push(
        `Manpower says ${staffCount} staff without a split between ${staff.map((r) => r.name).join(" and ")}. Persons were split evenly; correct them.`
      );
    }
    if (supervisors.length === 0 && supCount > 0) {
      warnings.push(`Manpower includes +${supCount}, but no supervisor salary was given.`);
    }
  } else if (roles.length > 0) {
    roles.forEach((r) => (r.persons = 1));
    warnings.push("No manpower count found. Each role is set to 1 person.");
  }

  if (roles.length === 0) {
    warnings.push("No salaries found. Expected something like “Quote: Gents - 18500 /- Female : 17500 /-”.");
  }

  return { customer, address, dutyHours, billing, work, roles, warnings };
}
