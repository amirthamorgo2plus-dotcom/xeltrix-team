"use client";

import { useState, useCallback } from "react";
import { parsePdfInvoice } from "./actions";
import { VisitMap } from "../visits/visit-map";

type Template = { id: string; name: string; sku: string | null; rate: number | null; cost_price: number | null; unit: string | null };
type Customer = { id: string; company_name: string };
type PriceList = { lead_id: string; item_id: string; custom_rate: number };
type ReferralCustomer = { lead_id: string; referrer_id: string; referrer_name: string | null; traded_pct: number | null; manufactured_pct: number | null; default_pct: number | null; first_invoice_pct: number | null };
type Referrer = { id: string; name: string; default_pct: number | null; traded_pct: number | null; manufactured_pct: number | null; first_invoice_pct: number | null };

// custom_name: for free-text rows (PDF import); item_id: for catalog rows
type LineItem = { id: string; item_id: string; custom_name: string; qty: number; override_rate: number | null; cost_override: number | null };

const CATEGORIES = [
  { prefix: "R-", key: "traded" as const },
  { prefix: "RM-", key: "manufactured" as const },
  { prefix: "PM-", key: "manufactured" as const },
  { prefix: "X-", key: "manufactured" as const },
];
function itemCategory(name: string): "traded" | "manufactured" | "default" {
  for (const c of CATEGORIES) {
    if (name.toUpperCase().startsWith(c.prefix)) return c.key;
  }
  return "default";
}

// Comparable form of a product name: "X- TOILET CLEANER 1 L" and
// "x-toilet cleaner 1L" both become "XTOILETCLEANER1L".
function normName(s: string): string {
  return s.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

// The catalog product a PDF row names. Zoho prints the item name followed by
// its description, so after an exact match fall back to the longest catalog
// name the row starts with, as a whole word ("X-HAND WASH 1L" must not claim
// a row for "X-HAND WASH 1L PINK" when that product exists too).
function matchTemplate(rowName: string, templates: Template[]): Template | null {
  const row = normName(rowName);
  const exact = templates.find((t) => normName(t.name) === row);
  if (exact) return exact;
  const spaced = rowName.toUpperCase().replace(/\s+/g, " ").trim();
  let best: Template | null = null;
  for (const t of templates) {
    const name = t.name.toUpperCase().replace(/\s+/g, " ").trim();
    if (name.length < 3 || !spaced.startsWith(name + " ")) continue;
    if (!best || name.length > best.name.length) best = t;
  }
  return best;
}

function uid() {
  return Math.random().toString(36).slice(2);
}

const fmt = (v: number) =>
  new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 2 }).format(v);

type Coords = { lat: number; lng: number };

// Great-circle distance in km between two coordinates
function haversineKm(a: Coords, b: Coords): number {
  const R = 6371;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const lat1 = (a.lat * Math.PI) / 180;
  const lat2 = (b.lat * Math.PI) / 180;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export function MarginCalculatorClient({
  templates,
  customers,
  priceLists,
  referralCustomers,
  referrers,
  coordsByLead,
  origin,
  delivery,
}: {
  templates: Template[];
  customers: Customer[];
  priceLists: PriceList[];
  referralCustomers: ReferralCustomer[];
  referrers: Referrer[];
  coordsByLead: Record<string, Coords>;
  origin: Coords;
  delivery: { base: number; perKm: number; roadFactor: number };
}) {
  const [customerInput, setCustomerInput] = useState<string>("");
  const [lines, setLines] = useState<LineItem[]>([{ id: uid(), item_id: "", custom_name: "", qty: 1, override_rate: null, cost_override: null }]);
  const [pdfParsing, setPdfParsing] = useState(false);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [referrerId, setReferrerId] = useState("");
  const [reportDate, setReportDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [deliveryOn, setDeliveryOn] = useState(false);
  const [manualKm, setManualKm] = useState<string>("");
  const [deliveryOverride, setDeliveryOverride] = useState<string>("");
  const [perKmInput, setPerKmInput] = useState<string>("");
  const [commPctInput, setCommPctInput] = useState<string>("");

  const tMap = new Map(templates.map((t) => [t.id, t]));
  const plMap = new Map<string, number>();
  for (const pl of priceLists) {
    plMap.set(`${pl.lead_id}::${pl.item_id}`, pl.custom_rate);
  }
  // Match the typed customer to an existing one (to load custom prices + commission).
  // If no match, it's a new/ad-hoc customer name used only for the report header.
  const matchedCustomer = customers.find(
    (c) => c.company_name.toLowerCase() === customerInput.trim().toLowerCase()
  );
  const customerId = matchedCustomer?.id ?? "";
  const customerName = customerInput.trim() || "—";

  // Commission source: chosen referrer (dropdown) wins; else the customer's referral link
  const selectedReferrer = referrers.find((r) => r.id === referrerId) ?? null;
  const customerReferral = referralCustomers.find((r) => r.lead_id === customerId) ?? null;
  const referral = selectedReferrer
    ? {
        traded_pct: selectedReferrer.traded_pct,
        manufactured_pct: selectedReferrer.manufactured_pct,
        default_pct: selectedReferrer.default_pct,
        first_invoice_pct: selectedReferrer.first_invoice_pct,
        referrer_name: selectedReferrer.name,
      }
    : customerReferral;
  const referrerName = referral?.referrer_name || "";
  // Single editable commission % — defaults to referrer's default %, editable (e.g. first invoice differs)
  const commissionDefault = referral?.default_pct != null ? Number(referral.default_pct) : 0;
  const firstInvoicePct = referral?.first_invoice_pct != null ? Number(referral.first_invoice_pct) : null;
  const effectiveCommPct = commPctInput.trim() !== "" ? Number(commPctInput) : commissionDefault;
  const reportDateLabel = reportDate
    ? new Date(reportDate + "T00:00:00").toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" })
    : "";

  function sellingRate(itemId: string): number | null {
    const key = `${customerId}::${itemId}`;
    if (plMap.has(key)) return plMap.get(key)!;
    const t = tMap.get(itemId);
    return t?.rate != null ? Number(t.rate) : null;
  }

  function commissionPct(itemId: string): number {
    if (!referral) return 0;
    const t = tMap.get(itemId);
    if (!t) return Number(referral.default_pct ?? 0);
    const cat = itemCategory(t.name);
    if (cat === "traded") return Number(referral.traded_pct ?? referral.default_pct ?? 0);
    if (cat === "manufactured") return Number(referral.manufactured_pct ?? referral.default_pct ?? 0);
    return Number(referral.default_pct ?? 0);
  }

  // PDF upload handler — mapTo decides whether the PDF rate is cost or selling price
  async function handlePdfUpload(e: React.ChangeEvent<HTMLInputElement>, mapTo: "cost" | "sell") {
    const file = e.target.files?.[0];
    if (!file) return;
    setPdfParsing(true);
    setPdfError(null);
    const fd = new FormData();
    fd.set("pdf", file);
    const result = await parsePdfInvoice(fd);
    setPdfParsing(false);
    if (result.error) { setPdfError(result.error); return; }
    if (result.rows.length === 0) {
      setPdfError("Couldn't read any items from this PDF. Make sure it's a Zoho quote/invoice with a line-item table, or add the items manually below.");
      e.target.value = "";
      return;
    }

    // A row that matches a catalog product becomes a catalog row, so its
    // purchase price and commission category come from the catalog; the PDF's
    // rate is kept as an override. Unmatched rows stay free text.
    const newLines: LineItem[] = result.rows.map((row) => {
      const t = matchTemplate(row.name, templates);
      return {
        id: uid(),
        item_id: t?.id ?? "",
        custom_name: t ? "" : row.name,
        qty: row.qty,
        override_rate: mapTo === "sell" ? row.rate : null,
        cost_override: mapTo === "cost" ? row.rate : null,
      };
    });

    if (newLines.length > 0) {
      setLines((prev) => {
        const hasEmpty = prev.length === 1 && prev[0].item_id === "" && prev[0].custom_name === "";
        return hasEmpty ? newLines : [...prev, ...newLines];
      });
    }
    // reset file input so the same file can be re-uploaded
    e.target.value = "";
  }

  const addLine = useCallback(() => setLines((l) => [...l, { id: uid(), item_id: "", custom_name: "", qty: 1, override_rate: null, cost_override: null }]), []);
  const removeLine = useCallback((id: string) => setLines((l) => l.filter((x) => x.id !== id)), []);
  const updateLine = useCallback((id: string, patch: Partial<LineItem>) => {
    setLines((l) => l.map((x) => (x.id === id ? { ...x, ...patch } : x)));
  }, []);

  // Totals
  let totalRevenue = 0, totalCost = 0, totalCommission = 0;
  const computed = lines.map((line) => {
    const t = line.item_id ? tMap.get(line.item_id) : undefined;
    const stdSell = t ? sellingRate(line.item_id) : null;
    const sell = line.override_rate != null ? line.override_rate : (stdSell ?? 0);
    const cost = line.cost_override != null ? line.cost_override : (t?.cost_price != null ? Number(t.cost_price) : null);
    const commPct = t ? commissionPct(line.item_id) : 0;

    const revenue = sell * line.qty;
    const costTotal = cost != null ? cost * line.qty : null;
    const commission = revenue * (commPct / 100);

    const grossMargin = cost != null && sell > 0 ? ((sell - cost) / sell) * 100 : null;
    const netMargin = grossMargin != null ? grossMargin - commPct : null;

    totalRevenue += revenue;
    if (costTotal != null) totalCost += costTotal;

    return { ...line, t, stdSell, sell, cost, commPct, revenue, costTotal, commission, grossMargin, netMargin };
  });

  // Commission payable = order revenue × the (editable) commission %.
  // Applies whenever a rate is set (referrer default or typed), not only when a referrer is linked.
  totalCommission = effectiveCommPct > 0 ? (totalRevenue * effectiveCommPct) / 100 : 0;

  const totalGrossMargin = totalRevenue > 0 && totalCost > 0 ? ((totalRevenue - totalCost) / totalRevenue) * 100 : null;
  const totalNetMargin = totalGrossMargin != null ? ((totalRevenue - totalCost - totalCommission) / totalRevenue) * 100 : null;

  // Delivery (optional, approximate straight-line distance × road factor)
  const destCoords = customerId ? coordsByLead[customerId] : undefined;
  const autoKm = destCoords ? haversineKm(origin, destCoords) * delivery.roadFactor : null;
  const distanceKm = manualKm.trim() !== "" ? Number(manualKm) : autoKm;
  const effPerKm = perKmInput.trim() !== "" ? Number(perKmInput) : delivery.perKm;
  const autoDeliveryCost = distanceKm != null && Number.isFinite(distanceKm)
    ? delivery.base + distanceKm * effPerKm
    : null;
  const deliveryCost = !deliveryOn
    ? 0
    : deliveryOverride.trim() !== ""
      ? Number(deliveryOverride)
      : (autoDeliveryCost ?? 0);
  const netAfterDelivery = totalRevenue > 0
    ? ((totalRevenue - totalCost - totalCommission - deliveryCost) / totalRevenue) * 100
    : null;

  function marginColor(pct: number | null) {
    if (pct == null) return "#71717a";
    if (pct >= 35) return "#b5c76a";
    if (pct >= 20) return "#eab308";
    return "#ef4444";
  }

  function lineName(line: (typeof computed)[number]): string {
    if (line.custom_name) return line.custom_name;
    return line.t?.name ?? "";
  }

  // Rows that have a name + a usable selling price — what shows in the report
  const reportRows = computed.filter((l) => lineName(l) && l.sell > 0);
  const reportTotalCost = reportRows.reduce((s, l) => s + (l.costTotal ?? 0), 0);
  const reportTotalSales = reportRows.reduce((s, l) => s + l.revenue, 0);
  const reportTotalProfit = reportTotalSales - reportTotalCost;
  const reportTotalProfitPct = reportTotalSales > 0 ? (reportTotalProfit / reportTotalSales) * 100 : 0;
  // A row with no purchase price has no known profit. Counting its cost as 0
  // printed it, and the total, as 100% profit.
  const missingCostCount = reportRows.filter((l) => l.cost == null).length;

  const inr = (v: number) =>
    new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2, minimumFractionDigits: 2 }).format(v);

  // One report row's money columns, "—" wherever the purchase price is unknown.
  function reportCells(l: (typeof computed)[number]) {
    if (l.cost == null || l.costTotal == null) {
      return { cost: "—", costVal: "—", profit: "—", profitPct: "—", pColor: "#71717a", pBg: "transparent" };
    }
    const profit = l.revenue - l.costTotal;
    const pct = l.revenue > 0 ? (profit / l.revenue) * 100 : 0;
    return {
      cost: inr(l.cost),
      costVal: inr(l.costTotal),
      profit: inr(profit),
      profitPct: `${pct.toFixed(1)}%`,
      pColor: pct >= 35 ? "#1a7a2e" : pct >= 20 ? "#9a7d00" : "#c0392b",
      pBg: pct >= 35 ? "#e7f4ea" : pct >= 20 ? "#fdf6e3" : "#fdecea",
    };
  }
  const totalProfitCell = missingCostCount > 0 ? "—" : inr(reportTotalProfit);
  const totalProfitPctCell = missingCostCount > 0 ? "—" : `${reportTotalProfitPct.toFixed(1)}%`;

  // Build a clean printable report in a new window (Save as PDF or print)
  function printReport() {
    const rowsHtml = reportRows
      .map((l, i) => {
        const c = reportCells(l);
        return `<tr>
          <td class="c">${i + 1}</td>
          <td>${lineName(l).replace(/</g, "&lt;")}</td>
          <td class="c">${l.qty}</td>
          <td class="r">${c.cost}</td>
          <td class="r">${inr(l.sell)}</td>
          <td class="r">${c.costVal}</td>
          <td class="r">${inr(l.revenue)}</td>
          <td class="r" style="color:${c.pColor}">${c.profit}</td>
          <td class="r" style="color:${c.pColor};background:${c.pBg};font-weight:600">${c.profitPct}</td>
        </tr>`;
      })
      .join("");

    const html = `<!doctype html><html><head><meta charset="utf-8"><title>Margin Report — ${customerName}</title>
    <style>
      * { box-sizing: border-box; }
      body { font-family: Arial, Helvetica, sans-serif; margin: 24px; color: #1a1a1a; }
      .head { display:flex; justify-content:space-between; align-items:flex-start; margin-bottom:14px; }
      .head h1 { font-size:18px; margin:0 0 4px; }
      .meta { font-size:12px; color:#444; }
      .meta b { color:#1a1a1a; }
      table { width:100%; border-collapse:collapse; font-size:12px; }
      th { background:#b5c76a; color:#1a1a1a; padding:7px 8px; text-align:left; border:1px solid #94a653; font-size:11px; text-transform:uppercase; }
      td { padding:6px 8px; border:1px solid #ddd; }
      tr:nth-child(even) td { background:#fafafa; }
      .c { text-align:center; }
      .r { text-align:right; font-variant-numeric:tabular-nums; }
      tfoot td { font-weight:700; background:#f0f3e6 !important; border-top:2px solid #94a653; }
      .ts { font-size:11px; color:#888; margin-top:10px; }
    </style></head><body>
      <div class="head">
        <div>
          <h1>Margin Calculation</h1>
          <div class="meta">Customer: <b>${customerName}</b>${referrerName ? ` &nbsp;•&nbsp; Referred by: <b>${referrerName}</b>` : ""}</div>
        </div>
        <div class="meta">Xeltrix Chemicals Private Limited${reportDateLabel ? `<br>${reportDateLabel}` : ""}</div>
      </div>
      <table>
        <thead><tr>
          <th>S.No</th><th>Product Name</th><th>Qty</th>
          <th>Purchase Price (Unit)</th><th>Selling Price (Unit)</th>
          <th>Cost Value</th><th>Sales Value</th><th>Profit ₹</th><th>Profit %</th>
        </tr></thead>
        <tbody>${rowsHtml}</tbody>
        <tfoot><tr>
          <td colspan="5" class="r">TOTAL</td>
          <td class="r">${inr(reportTotalCost)}</td>
          <td class="r">${inr(reportTotalSales)}</td>
          <td class="r">${totalProfitCell}</td>
          <td class="r">${totalProfitPctCell}</td>
        </tr></tfoot>
      </table>
      ${totalCommission > 0
        ? `<p style="margin-top:10px;font-size:12px"><b>Referral commission (${effectiveCommPct}%${referrerName ? `, ${referrerName}` : ""}):</b> ${inr(totalCommission)}</p>`
        : ""}
      ${deliveryCost > 0
        ? `<p style="margin-top:4px;font-size:12px"><b>Delivery (est.):</b> ${inr(deliveryCost)}${distanceKm != null ? ` &nbsp;(≈ ${distanceKm.toFixed(1)} km)` : ""}</p>`
        : ""}
      <p class="ts">Generated from Xeltrix Team — Margin Calculator</p>
      <script>window.onload = () => { window.print(); }</script>
    </body></html>`;

    const w = window.open("", "_blank");
    if (!w) return;
    w.document.write(html);
    w.document.close();
  }

  return (
    <div className="flex flex-col gap-6">
      {/* Customer selector */}
      <div className="flex flex-wrap items-end gap-4">
        <div>
          <label className="mb-1.5 block text-xs font-medium text-zinc-400">Customer (pick existing or type a new name)</label>
          <input
            type="text"
            list="customer-options"
            value={customerInput}
            onChange={(e) => setCustomerInput(e.target.value)}
            placeholder="Select or type customer…"
            className="rounded-md border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm text-zinc-100 focus:border-[#b5c76a] focus:outline-none w-72"
          />
          <datalist id="customer-options">
            {customers.map((c) => (
              <option key={c.id} value={c.company_name} />
            ))}
          </datalist>
          {matchedCustomer && (
            <p className="mt-1 text-[11px] text-[#b5c76a]">✓ Existing customer — custom prices &amp; commission loaded</p>
          )}
        </div>
        <div>
          <label className="mb-1.5 block text-xs font-medium text-zinc-400">Referred by</label>
          <select
            value={referrerId}
            onChange={(e) => setReferrerId(e.target.value)}
            className="rounded-md border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm text-zinc-100 focus:border-[#b5c76a] focus:outline-none w-52"
          >
            <option value="">— None —</option>
            {referrers.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}{r.default_pct != null ? ` (${r.default_pct}%)` : ""}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="mb-1.5 block text-xs font-medium text-zinc-400">Date</label>
          <input
            type="date"
            value={reportDate}
            onChange={(e) => setReportDate(e.target.value)}
            className="rounded-md border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm text-zinc-100 focus:border-[#b5c76a] focus:outline-none"
          />
        </div>
      </div>
      <div className="-mt-1 flex flex-wrap items-end gap-4 rounded-lg border border-amber-500/20 bg-amber-500/5 px-4 py-3">
        {referral ? (
          <>
            <div>
              <label className="mb-1 block text-[11px] text-zinc-400">Commission %</label>
              <input
                type="number" min="0" step="0.1"
                value={commPctInput}
                onChange={(e) => setCommPctInput(e.target.value)}
                placeholder={String(commissionDefault)}
                className="w-24 rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-right text-sm text-amber-300 focus:border-amber-400 focus:outline-none tabular-nums"
              />
            </div>
            <p className="pb-1.5 text-xs text-zinc-500">
              Default <span className="text-zinc-300">{commissionDefault}%</span>
              {firstInvoicePct != null && <> · 1st invoice <span className="text-zinc-300">{firstInvoicePct}%</span></>}
              {" "}— edit for first order
            </p>
            <p className="pb-1 ml-auto text-sm">
              <span className="text-zinc-500 text-xs">Commission payable ({effectiveCommPct}%):</span>{" "}
              <span className="font-semibold text-amber-300 tabular-nums">{fmt(totalCommission)}</span>
            </p>
          </>
        ) : (
          <p className="text-xs text-zinc-500">
            💡 To add referral commission to the report, choose a referrer in <span className="text-amber-300">&quot;Referred by&quot;</span> above.
          </p>
        )}
      </div>

      {/* PDF upload — quote: rates fill Sell Rate */}
      <div className="flex flex-wrap items-center gap-3">
        <label className={`inline-flex h-9 cursor-pointer items-center gap-2 rounded-md border px-4 text-sm font-medium transition-colors ${pdfParsing ? "border-zinc-700 text-zinc-500" : "border-dashed border-zinc-600 text-zinc-400 hover:border-[#b5c76a]/50 hover:text-[#b5c76a]"}`}>
          {pdfParsing ? "⏳ Parsing…" : "📄 Upload Quote PDF"}
          <input type="file" accept="application/pdf" className="hidden" onChange={(e) => handlePdfUpload(e, "sell")} disabled={pdfParsing} />
        </label>
        <span className="text-xs text-zinc-600">Upload a quote PDF — items, qty &amp; selling price auto-filled. Enter cost price to see margin.</span>
      </div>
      {pdfError && <p className="rounded-md border border-red-500/20 bg-red-500/5 px-3 py-2 text-sm text-red-400">{pdfError}</p>}

      {/* Delivery (optional) */}
      <div className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-4">
        <label className="flex items-center gap-2 text-sm font-medium text-zinc-300 cursor-pointer">
          <input type="checkbox" checked={deliveryOn} onChange={(e) => setDeliveryOn(e.target.checked)} className="accent-[#b5c76a]" />
          Add delivery cost estimate
        </label>
        {deliveryOn && (
          <div className="mt-3 grid gap-4 md:grid-cols-[1fr_auto]">
            {/* Controls */}
            <div className="flex flex-col gap-3">
              <div className="flex flex-wrap items-end gap-3">
                <div>
                  <label className="mb-1 block text-[11px] text-zinc-500">Distance (km)</label>
                  <input
                    type="number" min="0" step="0.1"
                    value={manualKm}
                    onChange={(e) => setManualKm(e.target.value)}
                    placeholder={autoKm != null ? autoKm.toFixed(1) : "enter km"}
                    className="w-24 rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-right text-sm text-zinc-100 focus:border-[#b5c76a] focus:outline-none tabular-nums"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-zinc-500">Rate ₹/km</label>
                  <input
                    type="number" min="0" step="1"
                    value={perKmInput}
                    onChange={(e) => setPerKmInput(e.target.value)}
                    placeholder={String(delivery.perKm)}
                    className="w-20 rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-right text-sm text-zinc-100 focus:border-[#b5c76a] focus:outline-none tabular-nums"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-zinc-500">Delivery ₹ (override)</label>
                  <input
                    type="number" min="0" step="1"
                    value={deliveryOverride}
                    onChange={(e) => setDeliveryOverride(e.target.value)}
                    placeholder={autoDeliveryCost != null ? autoDeliveryCost.toFixed(0) : "—"}
                    className="w-28 rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-right text-sm text-[#b5c76a] focus:border-[#b5c76a] focus:outline-none tabular-nums"
                  />
                </div>
                <div className="pb-1.5 text-sm">
                  <span className="text-zinc-500 text-xs">Delivery:</span>{" "}
                  <span className="font-semibold text-zinc-100 tabular-nums">{fmt(deliveryCost)}</span>
                </div>
              </div>
              <p className="text-xs text-zinc-500">
                {autoKm != null
                  ? <>Auto ≈ <span className="text-zinc-300">{autoKm.toFixed(1)} km</span> straight-line from Coimbatore · ₹{effPerKm}/km</>
                  : <span className="text-amber-400">
                      Customer not geocoded — add it on the{" "}
                      <a href="/visits" className="underline hover:text-amber-300">Visits</a> page (Geocode customers), or enter distance manually. Otherwise leave it.
                    </span>}
              </p>
            </div>

            {/* Mini route map (only when we have the customer's coordinates).
                `isolate relative z-0` contains Leaflet's high z-index panes/controls
                so the map doesn't render on top of the rest of the page. */}
            {destCoords && (
              <div className="isolate relative z-0 w-full md:w-72">
                <VisitMap
                  height={170}
                  pins={[
                    { id: "origin", lat: origin.lat, lng: origin.lng, label: "Xeltrix (Coimbatore)" },
                    { id: "dest", lat: destCoords.lat, lng: destCoords.lng, label: customerName, kind: "customer" },
                  ]}
                  routePath={[[origin.lat, origin.lng], [destCoords.lat, destCoords.lng]]}
                />
              </div>
            )}
          </div>
        )}
      </div>

      {/* Line items */}
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="text-left text-xs uppercase text-zinc-500">
            <tr>
              <th className="pb-2 pr-3 w-64">Item</th>
              <th className="pb-2 pr-3 w-20 text-right">Qty</th>
              <th className="pb-2 pr-3 text-right">Cost Price</th>
              <th className="pb-2 pr-3 text-right">Sell Rate</th>
              <th className="pb-2 pr-3 text-right">Revenue</th>
              <th className="pb-2 pr-3 text-center">Gross %</th>
              <th className="pb-2 w-6" />
            </tr>
          </thead>
          <tbody>
            {computed.map((line) => (
              <tr key={line.id} className="border-t border-zinc-800">
                <td className="py-2 pr-3">
                  {line.custom_name !== "" ? (
                    <input
                      type="text"
                      value={line.custom_name}
                      onChange={(e) => updateLine(line.id, { custom_name: e.target.value })}
                      className="w-full rounded border border-zinc-600 bg-zinc-900 px-2 py-1 text-sm text-zinc-100 focus:border-[#b5c76a] focus:outline-none"
                      placeholder="Item name"
                    />
                  ) : (
                    <select
                      value={line.item_id}
                      onChange={(e) => updateLine(line.id, { item_id: e.target.value, override_rate: null })}
                      className="w-full rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-sm text-zinc-100 focus:border-[#b5c76a] focus:outline-none"
                    >
                      <option value="">— select item —</option>
                      {templates.map((t) => (
                        <option key={t.id} value={t.id}>{t.name}</option>
                      ))}
                    </select>
                  )}
                </td>
                <td className="py-2 pr-3">
                  <input
                    type="number"
                    min="1"
                    step="1"
                    value={line.qty}
                    onChange={(e) => updateLine(line.id, { qty: Math.max(1, parseInt(e.target.value) || 1) })}
                    className="w-20 rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-right text-sm text-zinc-100 focus:border-[#b5c76a] focus:outline-none tabular-nums"
                  />
                </td>
                <td className="py-2 pr-3 text-right">
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    placeholder="—"
                    value={line.cost_override ?? (line.cost != null ? line.cost : "")}
                    onChange={(e) => updateLine(line.id, { cost_override: e.target.value ? Number(e.target.value) : null })}
                    className="w-28 rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-right text-sm focus:border-[#b5c76a] focus:outline-none tabular-nums"
                    style={{ color: line.cost_override != null ? "#b5c76a" : "#71717a" }}
                  />
                </td>
                <td className="py-2 pr-3 text-right">
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    placeholder="—"
                    value={line.override_rate ?? (line.stdSell != null ? line.stdSell : "")}
                    onChange={(e) => updateLine(line.id, { override_rate: e.target.value ? Number(e.target.value) : null })}
                    className="w-28 rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-right text-sm text-zinc-100 focus:border-[#b5c76a] focus:outline-none tabular-nums"
                  />
                </td>
                <td className="py-2 pr-3 text-right tabular-nums text-zinc-200">{fmt(line.revenue)}</td>
                <td className="py-2 pr-3 text-center">
                  {line.grossMargin != null ? (
                    <span className="rounded-full px-2 py-0.5 text-xs font-semibold tabular-nums"
                      style={{ color: marginColor(line.grossMargin), background: `${marginColor(line.grossMargin)}18` }}>
                      {line.grossMargin.toFixed(1)}%
                    </span>
                  ) : <span className="text-zinc-600 text-xs">—</span>}
                </td>
                <td className="py-2">
                  <button onClick={() => removeLine(line.id)} className="text-xs text-zinc-600 hover:text-red-400 transition-colors" title="Remove">✕</button>
                </td>
              </tr>
            ))}
          </tbody>
          {reportRows.length > 0 && (
            <tfoot>
              <tr className="border-t-2 border-zinc-700 font-semibold">
                <td className="py-3 pr-3 text-zinc-300">Total</td>
                <td className="py-3 pr-3 text-right tabular-nums text-zinc-300">
                  {reportRows.reduce((s, l) => s + l.qty, 0)}
                </td>
                <td className="py-3 pr-3 text-right tabular-nums text-zinc-300">{fmt(totalCost)}</td>
                <td />
                <td className="py-3 pr-3 text-right tabular-nums text-zinc-100">{fmt(totalRevenue)}</td>
                <td className="py-3 pr-3 text-center">
                  {totalGrossMargin != null ? (
                    <span className="rounded-full px-2 py-0.5 text-xs font-bold tabular-nums"
                      style={{ color: marginColor(totalGrossMargin), background: `${marginColor(totalGrossMargin)}18` }}>
                      {totalGrossMargin.toFixed(1)}%
                    </span>
                  ) : <span className="text-zinc-600 text-xs">—</span>}
                </td>
                <td />
              </tr>
            </tfoot>
          )}
        </table>
      </div>

      <button
        onClick={addLine}
        className="self-start rounded-md border border-dashed border-zinc-700 px-4 py-2 text-sm text-zinc-400 hover:border-[#b5c76a]/50 hover:text-[#b5c76a] transition-colors"
      >
        + Add item
      </button>

      {/* Summary */}
      {computed.some((l) => l.item_id) && (
        <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-5">
          <h3 className="mb-4 text-sm font-semibold uppercase tracking-wide text-zinc-400">Order Summary</h3>
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            <div>
              <p className="text-xs text-zinc-500 mb-1">Total Revenue</p>
              <p className="text-xl font-bold tabular-nums text-zinc-100">{fmt(totalRevenue)}</p>
            </div>
            <div>
              <p className="text-xs text-zinc-500 mb-1">Total Cost</p>
              <p className="text-xl font-bold tabular-nums text-zinc-300">{totalCost > 0 ? fmt(totalCost) : "—"}</p>
            </div>
            <div>
              <p className="text-xs text-zinc-500 mb-1">Gross Margin</p>
              {totalGrossMargin != null ? (
                <p className="text-xl font-bold tabular-nums" style={{ color: marginColor(totalGrossMargin) }}>
                  {totalGrossMargin.toFixed(1)}%
                </p>
              ) : <p className="text-xl font-bold text-zinc-600">—</p>}
            </div>
            <div>
              <p className="text-xs text-zinc-500 mb-1">Net Margin{referral ? " (after comm.)" : ""}</p>
              {totalNetMargin != null ? (
                <p className="text-xl font-bold tabular-nums" style={{ color: marginColor(totalNetMargin) }}>
                  {totalNetMargin.toFixed(1)}%
                </p>
              ) : <p className="text-xl font-bold text-zinc-600">—</p>}
            </div>
          </div>
          {deliveryOn && deliveryCost > 0 && (
            <div className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-4 border-t border-zinc-800 pt-4">
              <div>
                <p className="text-xs text-zinc-500 mb-1">Delivery (est.)</p>
                <p className="text-xl font-bold tabular-nums text-zinc-100">{fmt(deliveryCost)}</p>
                {distanceKm != null && <p className="text-[11px] text-zinc-600">≈ {distanceKm.toFixed(1)} km</p>}
              </div>
              <div>
                <p className="text-xs text-zinc-500 mb-1">Net Margin (incl. delivery)</p>
                {netAfterDelivery != null ? (
                  <p className="text-xl font-bold tabular-nums" style={{ color: marginColor(netAfterDelivery) }}>
                    {netAfterDelivery.toFixed(1)}%
                  </p>
                ) : <p className="text-xl font-bold text-zinc-600">—</p>}
              </div>
            </div>
          )}
          {referral && totalCommission > 0 && (
            <p className="mt-3 text-xs text-amber-400">
              Commission payable: {fmt(totalCommission)}
            </p>
          )}
        </div>
      )}

      {/* Report preview (spreadsheet format) + print/download */}
      {reportRows.length > 0 && (
        <div className="flex flex-col gap-3">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <h3 className="text-sm font-semibold uppercase tracking-wide text-zinc-400">Report Preview</h3>
            <div className="flex items-center gap-3 flex-wrap">
              {/* What will be included in the PDF — so staff notice missing pieces */}
              <div className="flex items-center gap-1.5 text-[11px]">
                {([
                  { on: !!referrerName, on_label: `Referrer: ${referrerName}`, off_label: "No referrer" },
                  { on: totalCommission > 0, on_label: `Commission ${effectiveCommPct}%`, off_label: "No commission" },
                  { on: deliveryCost > 0, on_label: "Delivery added", off_label: "No delivery" },
                ] as const).map((c, i) => (
                  <span
                    key={i}
                    className={`rounded-full px-2 py-0.5 ${c.on ? "bg-[#b5c76a]/15 text-[#b5c76a]" : "bg-zinc-800 text-zinc-500"}`}
                    title={c.on ? c.on_label : `${c.off_label} — set it above to include in the PDF`}
                  >
                    {c.on ? `✓ ${c.on_label}` : `○ ${c.off_label}`}
                  </span>
                ))}
              </div>
              <button
                onClick={printReport}
                className="inline-flex h-9 items-center gap-2 rounded-md px-4 text-sm font-medium transition-colors"
                style={{ background: "#b5c76a", color: "#1a1a1a" }}
              >
                🖨️ Print / Download PDF
              </button>
            </div>
          </div>

          {missingCostCount > 0 && (
            <p className="rounded-md border border-amber-500/25 bg-amber-950/10 px-3 py-2 text-sm text-amber-400">
              {missingCostCount === 1 ? "1 item has" : `${missingCostCount} items have`} no purchase price, so
              their profit can&apos;t be worked out. Enter the purchase price above, or add a cost price to
              the product in the price list.
            </p>
          )}

          {/* Light themed, screenshot-friendly */}
          <div className="overflow-x-auto rounded-lg border border-zinc-300 bg-white text-zinc-900">
            <div className="flex items-start justify-between gap-4 px-4 pt-4">
              <div>
                <p className="text-base font-bold">Margin Calculation</p>
                <p className="text-xs text-zinc-600 mt-0.5">
                  Customer: <span className="font-semibold text-zinc-900">{customerName}</span>
                  {referrerName && <> &nbsp;•&nbsp; Referred by: <span className="font-semibold text-zinc-900">{referrerName}</span></>}
                </p>
              </div>
              <p className="text-xs text-zinc-500 text-right">Xeltrix Chemicals Pvt Ltd{reportDateLabel && <><br/>{reportDateLabel}</>}</p>
            </div>
            <table className="mt-3 w-full text-xs">
              <thead>
                <tr style={{ background: "#b5c76a" }} className="text-left uppercase text-[10px] text-zinc-900">
                  <th className="px-2 py-1.5 text-center">S.No</th>
                  <th className="px-2 py-1.5">Product Name</th>
                  <th className="px-2 py-1.5 text-center">Qty</th>
                  <th className="px-2 py-1.5 text-right">Purchase ₹/u</th>
                  <th className="px-2 py-1.5 text-right">Selling ₹/u</th>
                  <th className="px-2 py-1.5 text-right">Cost Value</th>
                  <th className="px-2 py-1.5 text-right">Sales Value</th>
                  <th className="px-2 py-1.5 text-right">Profit ₹</th>
                  <th className="px-2 py-1.5 text-right">Profit %</th>
                </tr>
              </thead>
              <tbody>
                {reportRows.map((l, i) => {
                  const c = reportCells(l);
                  return (
                    <tr key={l.id} className="border-t border-zinc-200">
                      <td className="px-2 py-1.5 text-center text-zinc-500">{i + 1}</td>
                      <td className="px-2 py-1.5 font-medium">{lineName(l)}</td>
                      <td className="px-2 py-1.5 text-center tabular-nums">{l.qty}</td>
                      <td className="px-2 py-1.5 text-right tabular-nums">{c.cost}</td>
                      <td className="px-2 py-1.5 text-right tabular-nums">{inr(l.sell)}</td>
                      <td className="px-2 py-1.5 text-right tabular-nums">{c.costVal}</td>
                      <td className="px-2 py-1.5 text-right tabular-nums">{inr(l.revenue)}</td>
                      <td className="px-2 py-1.5 text-right tabular-nums" style={{ color: c.pColor }}>{c.profit}</td>
                      <td className="px-2 py-1.5 text-right tabular-nums font-semibold" style={{ color: c.pColor, background: c.pBg }}>
                        {c.profitPct}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr style={{ background: "#f0f3e6" }} className="border-t-2 font-bold" >
                  <td colSpan={5} className="px-2 py-2 text-right">TOTAL</td>
                  <td className="px-2 py-2 text-right tabular-nums">{inr(reportTotalCost)}</td>
                  <td className="px-2 py-2 text-right tabular-nums">{inr(reportTotalSales)}</td>
                  <td className="px-2 py-2 text-right tabular-nums">{totalProfitCell}</td>
                  <td className="px-2 py-2 text-right tabular-nums">{totalProfitPctCell}</td>
                </tr>
              </tfoot>
            </table>
            {totalCommission > 0 || deliveryCost > 0 ? (
              <div className="px-4 py-2 text-xs text-zinc-700 space-y-0.5">
                {totalCommission > 0 && (
                  <p>
                    <span className="font-semibold">Referral commission ({effectiveCommPct}%):</span> {fmt(totalCommission)}
                    {referrerName && <span className="text-zinc-500"> &nbsp;— {referrerName}</span>}
                  </p>
                )}
                {deliveryCost > 0 && (
                  <p>
                    <span className="font-semibold">Delivery (est.):</span> {fmt(deliveryCost)}
                    {distanceKm != null && <span className="text-zinc-500"> &nbsp;(≈ {distanceKm.toFixed(1)} km)</span>}
                  </p>
                )}
              </div>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}
