"use client";

import { useState } from "react";
import {
  MIN_WAGES,
  DEFAULTS,
  ESI_GROSS_CEILING,
  computeRate,
  breakdownRows,
  type RateSettings,
  type WageCode,
} from "@/lib/manpower-rate";
import { parseEnquiry } from "@/lib/manpower-message";

type Role = {
  id: string;
  name: string;
  wageCode: WageCode;
  customMinWage: string;
  salary: string;
  persons: string;
};

function uid() {
  return Math.random().toString(36).slice(2);
}

const newRole = (name = ""): Role => ({
  id: uid(),
  name,
  wageCode: "unskilled",
  customMinWage: "",
  salary: "",
  persons: "1",
});

const inr = (v: number) => new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 }).format(Math.round(v));

const inputCls =
  "w-full rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-sm text-zinc-100 focus:border-[#b5c76a] focus:outline-none";

function minWageOf(r: Role): number {
  return r.wageCode === "custom" ? Number(r.customMinWage) || 0 : MIN_WAGES[r.wageCode];
}

export function RateClient() {
  const [roles, setRoles] = useState<Role[]>([newRole("Housekeeping")]);
  const [salaryIs, setSalaryIs] = useState<RateSettings["salaryIs"]>("gross");
  const [includeEsi, setIncludeEsi] = useState(true);
  const [uniform, setUniform] = useState(String(DEFAULTS.uniform));
  const [lwf, setLwf] = useState(String(DEFAULTS.labourWelfareFund));
  const [servicePct, setServicePct] = useState(String(DEFAULTS.serviceChargePct));
  const [customer, setCustomer] = useState("");
  // Site details from the customer's message, shown on the printout.
  const [details, setDetails] = useState({ address: "", dutyHours: "", billing: "" });
  const [message, setMessage] = useState("");
  const [readingImage, setReadingImage] = useState(false);
  const [messageNotes, setMessageNotes] = useState<string[]>([]);

  function fillFromMessage(text: string) {
    const e = parseEnquiry(text);
    setMessageNotes(e.warnings);
    if (e.customer) setCustomer(e.customer);
    setDetails({ address: e.address, dutyHours: e.dutyHours, billing: e.billing });
    if (e.roles.length > 0) {
      setRoles(
        e.roles.map((r) => ({
          ...newRole(r.name),
          wageCode: r.skilled ? "skilled" : "unskilled",
          salary: String(r.salary),
          persons: String(r.persons),
        }))
      );
    }
  }

  // A screenshot is turned into text in the browser, then put in the box so a
  // misread number can be fixed before filling in.
  async function readImage(file: File) {
    setReadingImage(true);
    setMessageNotes([]);
    try {
      const { createWorker } = await import("tesseract.js");
      const worker = await createWorker("eng");
      const { data } = await worker.recognize(file);
      await worker.terminate();
      setMessage(data.text);
      fillFromMessage(data.text);
    } catch (err) {
      setMessageNotes([`Couldn't read the screenshot (${String(err)}). Paste the message text instead.`]);
    } finally {
      setReadingImage(false);
    }
  }

  function onMessagePaste(e: React.ClipboardEvent<HTMLTextAreaElement>) {
    const image = [...e.clipboardData.items].find((i) => i.type.startsWith("image/"))?.getAsFile();
    if (image) {
      e.preventDefault();
      readImage(image);
    }
  }

  const settings: RateSettings = {
    salaryIs,
    includeEsi,
    uniform: Number(uniform) || 0,
    labourWelfareFund: Number(lwf) || 0,
    serviceChargePct: Number(servicePct) || 0,
    gstPct: DEFAULTS.gstPct,
  };

  const update = (id: string, patch: Partial<Role>) =>
    setRoles((rs) => rs.map((r) => (r.id === id ? { ...r, ...patch } : r)));

  // Only roles with a salary are priced; the rest are still being filled in.
  const priced = roles
    .filter((r) => Number(r.salary) > 0 && minWageOf(r) > 0)
    .map((r) => ({ role: r, b: computeRate(minWageOf(r), Number(r.salary), settings), persons: Math.max(0, Number(r.persons) || 0) }));
  const rows = breakdownRows(settings);
  const monthlyBefore = priced.reduce((s, p) => s + Math.round(p.b.rateBeforeGst) * p.persons, 0);
  const monthlyIncl = priced.reduce((s, p) => s + Math.round(p.b.rateInclGst) * p.persons, 0);
  const totalPersons = priced.reduce((s, p) => s + p.persons, 0);
  const outsideEsi = priced.filter((p) => p.b.outsideEsi);

  function printSheet() {
    const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
    const head = priced.map((p) => `<th class="r">${esc(p.role.name || "Role")}</th>`).join("");
    const body = rows
      .map((row) => {
        const section = row.section
          ? `<tr class="sec"><td colspan="${priced.length + 1}">${esc(row.section)}</td></tr>`
          : "";
        const cls = row.highlight ? "hl" : row.strong ? "st" : "";
        const cells = priced.map((p) => `<td class="r">${inr(p.b[row.key] as number)}</td>`).join("");
        return `${section}<tr class="${cls}"><td>${esc(row.label)}</td>${cells}</tr>`;
      })
      .join("");
    const date = new Date().toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
    const site = [
      details.address && `Site: ${esc(details.address)}`,
      details.dutyHours && `Duty: ${esc(details.dutyHours)}`,
      details.billing && `Billing: ${esc(details.billing)}`,
    ].filter(Boolean).join(" &nbsp;•&nbsp; ");
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>Manpower rates${customer ? ` — ${esc(customer)}` : ""}</title>
    <style>
      body { font-family: Arial, Helvetica, sans-serif; margin: 24px; color: #1a1a1a; }
      .k { color:#2a6fb0; font-size:11px; font-weight:700; letter-spacing:.12em; text-transform:uppercase; }
      h1 { font-size:20px; margin:4px 0 4px; }
      .meta { font-size:12px; color:#555; margin-bottom:14px; }
      table { width:100%; border-collapse:collapse; font-size:12px; }
      th { background:#111; color:#fff; padding:8px; text-align:left; font-size:11px; }
      td { padding:5px 8px; border-bottom:1px solid #e5e5e5; }
      .r { text-align:right; font-variant-numeric:tabular-nums; }
      .sec td { color:#2a6fb0; font-weight:700; font-size:11px; letter-spacing:.06em; text-transform:uppercase; padding-top:12px; border-bottom:none; }
      .st td { font-weight:700; background:#f3f6fb; }
      .hl td { font-weight:700; background:#111; color:#fff; }
      .note { font-size:11px; color:#666; margin-top:10px; }
    </style></head><body>
      <div class="k">Per person per month (₹)</div>
      <h1>How each rate is built</h1>
      <div class="meta">${customer ? `Customer: <b>${esc(customer)}</b> &nbsp;•&nbsp; ` : ""}Xeltrix Chemicals Private Limited &nbsp;•&nbsp; ${date}${site ? `<br>${site}` : ""}</div>
      <table><thead><tr><th>Component</th>${head}</tr></thead><tbody>${body}</tbody></table>
      <p class="note">PF (employer and employee), ESI (employer and employee), bonus and gratuity are calculated on the minimum wage (Basic + VDA); leave wages on gross salary.</p>
      <script>window.onload = () => window.print();</script>
    </body></html>`;
    const w = window.open("", "_blank");
    if (!w) return;
    w.document.write(html);
    w.document.close();
  }

  return (
    <div className="flex flex-col gap-6">
      {/* Fill from the customer's WhatsApp message or a screenshot of it */}
      <div className="flex flex-col gap-2 rounded-xl border border-dashed border-zinc-700 p-3">
        <p className="text-sm font-medium text-zinc-300">Fill from customer message</p>
        <textarea
          rows={4}
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          onPaste={onMessagePaste}
          placeholder={"Paste the message, or a screenshot of it (Ctrl+V).\nName: …\nTTL Manpower: 4 +1\nWork: Housekeeping\nQuote: Gents - 18500 /- Female : 17500 /- Supervisor - 23000/-"}
          className={`${inputCls} font-mono text-xs`}
          disabled={readingImage}
        />
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => fillFromMessage(message)}
            disabled={!message.trim() || readingImage}
            className="rounded-md px-3 py-1.5 text-sm font-medium disabled:opacity-40"
            style={{ background: "#b5c76a", color: "#1a1a1a" }}
          >
            Fill in
          </button>
          <label className="cursor-pointer rounded-md border border-zinc-600 px-3 py-1.5 text-sm text-zinc-300 hover:border-[#b5c76a]/50 hover:text-[#b5c76a]">
            {readingImage ? "⏳ Reading screenshot…" : "📷 Upload screenshot"}
            <input
              type="file"
              accept="image/*"
              className="hidden"
              disabled={readingImage}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) readImage(f);
                e.target.value = "";
              }}
            />
          </label>
          <span className="text-xs text-zinc-600">Replaces the roles below. Check the numbers after a screenshot.</span>
        </div>
        {messageNotes.map((n) => (
          <p key={n} className="text-xs text-amber-400">{n}</p>
        ))}
        {(details.address || details.dutyHours || details.billing) && (
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-[2fr_1fr_1fr]">
            {([
              ["address", "Site address"],
              ["dutyHours", "Duty hours"],
              ["billing", "Billing"],
            ] as const).map(([k, label]) => (
              <label key={k} className="flex flex-col gap-1 text-xs text-zinc-400">
                {label} (printed)
                <input className={inputCls} value={details[k]} onChange={(e) => setDetails((d) => ({ ...d, [k]: e.target.value }))} />
              </label>
            ))}
          </div>
        )}
      </div>

      {/* Shared settings */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-[minmax(10rem,1fr)_minmax(13rem,1fr)_16rem_auto]">
        <label className="flex flex-col gap-1 text-xs text-zinc-400">
          Customer (for the printout)
          <input className={inputCls} value={customer} onChange={(e) => setCustomer(e.target.value)} placeholder="Optional" />
        </label>
        <div className="flex flex-col gap-1 text-xs text-zinc-400">
          Salary entered is
          <div className="flex gap-1">
            {(["gross", "inhand"] as const).map((v) => (
              <button
                key={v}
                type="button"
                onClick={() => setSalaryIs(v)}
                className={`flex-1 rounded px-2 py-1 text-sm ${
                  salaryIs === v ? "bg-[#b5c76a]/15 text-[#b5c76a]" : "bg-zinc-800 text-zinc-400 hover:bg-zinc-700"
                }`}
              >
                {v === "gross" ? "Gross salary" : "In-hand"}
              </button>
            ))}
          </div>
        </div>
        <div className="grid grid-cols-3 gap-2">
          <label className="flex flex-col gap-1 text-xs text-zinc-400">
            Service %
            <input className={inputCls} type="number" min="0" step="0.5" value={servicePct} onChange={(e) => setServicePct(e.target.value)} />
          </label>
          <label className="flex flex-col gap-1 text-xs text-zinc-400">
            Uniform ₹
            <input className={inputCls} type="number" min="0" value={uniform} onChange={(e) => setUniform(e.target.value)} />
          </label>
          <label className="flex flex-col gap-1 text-xs text-zinc-400">
            LWF ₹
            <input className={inputCls} type="number" min="0" value={lwf} onChange={(e) => setLwf(e.target.value)} />
          </label>
        </div>
        <label className="flex items-center gap-2 self-end pb-1 text-sm text-zinc-300">
          <input type="checkbox" checked={includeEsi} onChange={(e) => setIncludeEsi(e.target.checked)} />
          Include ESI
        </label>
      </div>

      {/* Roles */}
      <div className="overflow-x-auto">
        <table className="w-full min-w-[640px] text-sm">
          <thead>
            <tr className="text-left text-xs text-zinc-500">
              <th className="pb-2 pr-3 font-medium">Role</th>
              <th className="pb-2 pr-3 font-medium">Wage code</th>
              <th className="pb-2 pr-3 font-medium">{salaryIs === "gross" ? "Gross salary ₹" : "In-hand ₹"}</th>
              <th className="pb-2 pr-3 font-medium">Persons</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {roles.map((r) => (
              <tr key={r.id} className="border-t border-zinc-800">
                <td className="py-2 pr-3">
                  <input className={inputCls} value={r.name} onChange={(e) => update(r.id, { name: e.target.value })} placeholder="e.g. Gardener" />
                </td>
                <td className="py-2 pr-3">
                  <div className="flex gap-2">
                    <select
                      className={inputCls}
                      value={r.wageCode}
                      onChange={(e) => update(r.id, { wageCode: e.target.value as WageCode })}
                    >
                      <option value="unskilled">Unskilled ({inr(MIN_WAGES.unskilled)})</option>
                      <option value="skilled">Skilled ({inr(MIN_WAGES.skilled)})</option>
                      <option value="custom">Other minimum wage…</option>
                    </select>
                    {r.wageCode === "custom" && (
                      <input
                        className={`${inputCls} w-28`}
                        type="number"
                        min="0"
                        value={r.customMinWage}
                        onChange={(e) => update(r.id, { customMinWage: e.target.value })}
                        placeholder="Basic + VDA"
                      />
                    )}
                  </div>
                </td>
                <td className="py-2 pr-3">
                  <input
                    className={`${inputCls} text-right tabular-nums`}
                    type="number"
                    min="0"
                    value={r.salary}
                    onChange={(e) => update(r.id, { salary: e.target.value })}
                    placeholder={salaryIs === "gross" ? "17005" : "15028"}
                  />
                </td>
                <td className="py-2 pr-3">
                  <input
                    className={`${inputCls} w-20 text-right tabular-nums`}
                    type="number"
                    min="0"
                    value={r.persons}
                    onChange={(e) => update(r.id, { persons: e.target.value })}
                  />
                </td>
                <td className="py-2 text-right">
                  {roles.length > 1 && (
                    <button
                      type="button"
                      onClick={() => setRoles((rs) => rs.filter((x) => x.id !== r.id))}
                      className="text-xs text-zinc-500 hover:text-red-400"
                    >
                      Remove
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <button
          type="button"
          onClick={() => setRoles((rs) => [...rs, newRole()])}
          className="mt-2 rounded-md border border-dashed border-zinc-600 px-3 py-1.5 text-sm text-zinc-400 hover:border-[#b5c76a]/50 hover:text-[#b5c76a]"
        >
          + Add role
        </button>
      </div>

      {priced.some((p) => p.b.belowMinimum) && (
        <p className="rounded-md border border-red-500/20 bg-red-500/5 px-3 py-2 text-sm text-red-400">
          {priced.filter((p) => p.b.belowMinimum).map((p) => p.role.name || "A role").join(", ")}: the salary is below the
          minimum wage for its wage code, so the allowance is negative. Pay at least the minimum wage.
        </p>
      )}
      {outsideEsi.length > 0 && (
        <p className="rounded-md border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm text-zinc-400">
          No ESI for {outsideEsi.map((p) => p.role.name || "a role").join(", ")}: gross is above ₹
          {inr(ESI_GROSS_CEILING)}, where ESI is not payable.
        </p>
      )}

      {priced.length > 0 && (
        <>
          {/* Summary */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="rounded-xl border border-zinc-800 p-4">
              <p className="text-xs text-zinc-500">Monthly total (before GST)</p>
              <p className="mt-1 text-xl font-bold text-zinc-100">₹{inr(monthlyBefore)}</p>
              <p className="text-xs text-zinc-600">{totalPersons} person{totalPersons === 1 ? "" : "s"}</p>
            </div>
            <div className="rounded-xl border border-zinc-800 p-4">
              <p className="text-xs text-zinc-500">Monthly total (incl. GST)</p>
              <p className="mt-1 text-xl font-bold text-[#b5c76a]">₹{inr(monthlyIncl)}</p>
            </div>
            <div className="flex items-center justify-end">
              <button
                type="button"
                onClick={printSheet}
                className="inline-flex h-9 items-center gap-2 rounded-md px-4 text-sm font-medium"
                style={{ background: "#b5c76a", color: "#1a1a1a" }}
              >
                🖨️ Print / Download PDF
              </button>
            </div>
          </div>

          {/* Breakdown, laid out like the customer rate sheet */}
          <div className="overflow-x-auto rounded-xl border border-zinc-800">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-zinc-950 text-xs text-zinc-300">
                  <th className="px-3 py-2 text-left font-semibold">Component (per person per month, ₹)</th>
                  {priced.map((p) => (
                    <th key={p.role.id} className="px-3 py-2 text-right font-semibold">{p.role.name || "Role"}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <RowGroup key={row.key} row={row} cells={priced.map((p) => ({ id: p.role.id, value: p.b[row.key] as number }))} />
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-zinc-600">
            PF, ESI, bonus and gratuity are on the minimum wage (Basic + VDA); leave wages on gross salary. Amounts are
            rounded for display only, so a column can be ₹1 off its total.
          </p>
        </>
      )}
    </div>
  );
}

function RowGroup({
  row,
  cells,
}: {
  row: ReturnType<typeof breakdownRows>[number];
  cells: { id: string; value: number }[];
}) {
  const rowCls = row.highlight
    ? "bg-zinc-100 font-bold text-zinc-900"
    : row.strong
      ? "bg-zinc-800/50 font-semibold text-zinc-100"
      : "text-zinc-300";
  return (
    <>
      {row.section && (
        <tr>
          <td colSpan={cells.length + 1} className="px-3 pb-1 pt-4 text-xs font-bold uppercase tracking-wide text-[#b5c76a]">
            {row.section}
          </td>
        </tr>
      )}
      <tr className={`border-t border-zinc-800 ${rowCls}`}>
        <td className="px-3 py-1.5">{row.label}</td>
        {cells.map((c) => (
          <td key={c.id} className="px-3 py-1.5 text-right tabular-nums">{inr(c.value)}</td>
        ))}
      </tr>
    </>
  );
}
