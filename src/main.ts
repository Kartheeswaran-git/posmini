import "./styles.css";
import { invoke, isTauri } from "@tauri-apps/api/core";

type RecordData = Record<string, unknown>;
type Product = RecordData & { id: number; name: string; barcode: string; unit: string; bag_size?: number; stock_qty: number; sale_price: number; purchase_price: number; hsn: string; cgst_rate: number; sgst_rate: number; igst_rate: number; reorder_level: number };
type Customer = RecordData & { id: number; name: string; code: string; phone: string; gstin: string; state: string; address: string; outstanding: number; credit_limit: number };
type InvoiceItem = RecordData & { product_name: string; description?: string; hsn: string; quantity: number; unit: string; unit_price: number; discount_percent?: number; discount_amount?: number; taxable_value: number; cgst_rate?: number; cgst_amount: number; sgst_rate?: number; sgst_amount: number; igst_rate?: number; igst_amount: number; line_total: number };
type Invoice = RecordData & { id: number; invoice_no: string; invoice_date: string; due_date?: string; po_number?: string; po_date?: string; customer_name: string; customer_phone: string; customer_gstin: string; customer_address: string; customer_state?: string; contact_person?: string; place_of_supply?: string; waybill_no?: string; lr_no?: string; delivery_note?: string; vehicle_no?: string; shipping_method?: string; is_interstate?: number | boolean; gross_total?: number; discount_total?: number; shipping_charge?: number; shipping_gst_rate?: number; shipping_tax?: number; subtotal: number; cgst_total: number; sgst_total: number; igst_total: number; round_off: number; grand_total: number; paid_amount: number; balance_amount: number; payment_mode: string; notes?: string; business: RecordData; items: InvoiceItem[] };
type CartItem = { product: Product; quantity: number; discountPercent: number; description: string; rateOverride?: number; showNote?: boolean; autoDesc?: boolean };
type PurchaseLine = { product: Product; quantity: number; unit_price: number; gst_rate: number };
type Page = "dashboard" | "billing" | "purchase" | "stock" | "customers" | "payments" | "reports" | "backup" | "settings";
type UsbPrinter = { id: string; name: string };
type Mode = "gst" | "quick" | "all";
type Tone = "success" | "error" | "info";

const API = "http://127.0.0.1:8765";
const app = document.querySelector<HTMLDivElement>("#app")!;

// ---------- formatting (formatters are created once; Intl construction is slow) ----------
const istDateParts = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" });
const headerDate = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", weekday: "short", day: "2-digit", month: "short", year: "numeric" });
const inrFormat = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 2 });
const numberFormat = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 });
const moneyFormats = new Map<string, Intl.NumberFormat>();

const today = () => {
  const parts = istDateParts.formatToParts(new Date());
  const part = (type: string) => parts.find(item => item.type === type)?.value || "";
  return `${part("year")}-${part("month")}-${part("day")}`;
};
const monthStart = () => `${today().slice(0, 8)}01`;
const n = (value: unknown) => { const parsed = Number(value); return Number.isFinite(parsed) ? parsed : 0; };
const round2 = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;
const rupees = (value: unknown) => inrFormat.format(n(value));
const number = (value: unknown) => numberFormat.format(n(value));
const moneyFmt = (value: unknown, minDecimals = 2, maxDecimals = 2) => {
  const key = `${minDecimals}:${maxDecimals}`;
  let format = moneyFormats.get(key);
  if (!format) { format = new Intl.NumberFormat("en-IN", { minimumFractionDigits: minDecimals, maximumFractionDigits: maxDecimals }); moneyFormats.set(key, format); }
  return format.format(n(value));
};
const escape = (value: unknown) => String(value ?? "").replace(/[&<>'"]/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" })[char]!);
const errorText = (error: unknown, fallback: string) => error instanceof Error && error.message ? error.message : fallback;
const field = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector);

// ---------- state ----------
const freshBill = () => ({
  customerId: "", customerName: "", customerPhone: "", customerGstin: "", customerAddress: "", saveCustomer: true,
  date: today(), dueDate: "", poNumber: "", poDate: "", contactPerson: "", placeOfSupply: "",
  waybillNo: "", lrNo: "", deliveryNote: "", vehicleNo: "", shippingMethod: "",
  shippingCharge: "0", shippingGstRate: "0", paymentMode: "Cash", paidAmount: "", notes: "", interstate: false,
});
type Bill = ReturnType<typeof freshBill>;
const freshPurchase = () => ({ vendorName: "", vendorGstin: "", billDate: today(), paidAmount: "0", notes: "" });
type PurchaseForm = ReturnType<typeof freshPurchase>;

const state = {
  page: "dashboard" as Page,
  loading: false,
  error: "" as string,
  products: [] as Product[],
  customers: [] as Customer[],
  cart: [] as CartItem[],
  billingQuery: "",
  bill: freshBill(),
  invoice: undefined as Invoice | undefined,
  purchase: freshPurchase(),
  purchaseLines: [] as PurchaseLine[],
  stockQuery: "",
  customerQuery: "",
  productTab: "all" as "all" | "bag" | "loose" | "other",
  productSort: "name" as "name" | "price" | "stock",
  cardQty: {} as Record<number, number>,
  manageOpen: true,
  editingProductId: 0,
  editingCustomerId: 0,
  reportFrom: monthStart(),
  reportTo: today(),
  dashboard: undefined as RecordData | undefined,
  report: undefined as RecordData | undefined,
  payments: undefined as RecordData[] | undefined,
  drives: undefined as RecordData[] | undefined,
  localBackups: [] as RecordData[],
  settings: undefined as RecordData | undefined,
  printers: undefined as string[] | undefined,
  usbPrinters: undefined as UsbPrinter[] | undefined,
  mode: readMode(),
  purchases: undefined as RecordData[] | undefined,
  license: undefined as RecordData | undefined,
  licenseOpen: false,
  adminPwOpen: false,
  licenseBlocked: "Checking license…", // non-empty = show only the license screen
};

const PAGES: Record<Page, { title: string; description: string; label: string }> = {
  dashboard: { title: "Overview", description: "Sales, stock and receivables at a glance", label: "Overview" },
  billing: { title: "Billing", description: "Scan or pick products, then save and print the GST bill", label: "Billing" },
  purchase: { title: "Purchase Entry", description: "Record supplier bills and incoming stock", label: "Purchase" },
  stock: { title: "Stock", description: "Products, barcodes, prices and reorder levels", label: "Stock" },
  customers: { title: "Customers", description: "Buyer details, GSTINs, credit limits and dues", label: "Customers" },
  payments: { title: "Payments", description: "Collections against customer receivables", label: "Payments" },
  reports: { title: "Reports", description: "Sales, GST and collection reports", label: "Reports" },
  backup: { title: "Backup & Restore", description: "Encrypted backup of your POS data", label: "Backup" },
  settings: { title: "Settings", description: "Business profile and invoice numbering", label: "Settings" },
};

const ICONS: Record<string, string> = {
  calculator: '<rect x="5" y="3" width="14" height="18" rx="2.5"/><path d="M8.5 7.5h7M8.5 12h.01M12 12h.01M15.5 12h.01M8.5 16h.01M12 16h.01M15.5 16h.01"/>',
  dashboard: '<rect x="3.5" y="3.5" width="7" height="7" rx="3.5"/><rect x="13.5" y="3.5" width="7" height="7" rx="3.5"/><rect x="3.5" y="13.5" width="7" height="7" rx="3.5"/><rect x="13.5" y="13.5" width="7" height="7" rx="3.5"/>',
  billing: '<path d="M5 8h14l-1.2 12.2a1 1 0 0 1-1 .8H7.2a1 1 0 0 1-1-.8L5 8Z"/><path d="M9 10V6.5a3 3 0 0 1 6 0V10"/>',
  reports: '<rect x="5" y="4" width="14" height="17" rx="2.5"/><path d="M9 3h6v3H9zM8.5 11h.01M11.5 11H16M8.5 15h.01M11.5 15H16"/>',
  payments: '<path d="M4 7.5A2.5 2.5 0 0 1 6.5 5H19v14H6.5A2.5 2.5 0 0 1 4 16.5v-9Z"/><path d="M15 11h4v4h-4a2 2 0 0 1 0-4Z"/>',
  manage: '<path d="M6 3h12v18l-3-2-3 2-3-2-3 2V3Z"/><path d="M9 8h6M9 12h6"/>',
  backup: '<path d="M12 4v11M7.5 10.5 12 15l4.5-4.5"/><path d="M4 16v2.5A1.5 1.5 0 0 0 5.5 20h13a1.5 1.5 0 0 0 1.5-1.5V16"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  expand: '<path d="M14 4h6v6M10 20H4v-6M20 4l-6.5 6.5M4 20l6.5-6.5"/>',
  printer: '<path d="M7 9V3.5h10V9M7 17.5H5a1.5 1.5 0 0 1-1.5-1.5v-5A1.5 1.5 0 0 1 5 9.5h14a1.5 1.5 0 0 1 1.5 1.5v5a1.5 1.5 0 0 1-1.5 1.5h-2"/><path d="M7 14h10v6.5H7z"/>',
  plus: '<rect x="4" y="4" width="16" height="16" rx="4"/><path d="M12 8.5v7M8.5 12h7"/>',
  chevron: '<path d="m6 15 6-6 6 6"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  next: '<path d="m9 6 6 6-6 6"/>',
  prev: '<path d="m15 6-6 6 6 6"/>',
  pause: '<rect x="6" y="5" width="4" height="14" rx="1.2"/><rect x="14" y="5" width="4" height="14" rx="1.2"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  edit: '<path d="M4 20h4L19 9a2.1 2.1 0 0 0-3-3L5 17v3Z"/><path d="m14.5 7.5 3 3"/>',
  user: '<circle cx="12" cy="8" r="3.5"/><path d="M5 20a7 7 0 0 1 14 0"/>',
  note: '<path d="M5 4h14v11l-5 5H5V4Z"/><path d="M14 20v-5h5M8.5 9h7M8.5 12.5h4"/>',
  trash: '<path d="M4.5 7h15M10 11v6M14 11v6M6.5 7l1 12.5a1.5 1.5 0 0 0 1.5 1.5h6a1.5 1.5 0 0 0 1.5-1.5l1-12.5M9 7V4.5h6V7"/>',
  exit: '<path d="M15 4h3.5A1.5 1.5 0 0 1 20 5.5v13a1.5 1.5 0 0 1-1.5 1.5H15"/><path d="M10 16l-4-4 4-4M6 12h10"/>',
  cart: '<circle cx="9" cy="20" r="1.3"/><circle cx="18" cy="20" r="1.3"/><path d="M2.5 3.5h3l2.4 11.6a1.5 1.5 0 0 0 1.5 1.2h8.4a1.5 1.5 0 0 0 1.5-1.1L21 8H6.5"/>',
};
const icon = (name: string, className = "icon") => `<svg class="${className}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ""}</svg>`;
const logo = `<svg class="logo" viewBox="0 0 40 40" aria-hidden="true"><circle cx="20" cy="20" r="14" fill="none" stroke="#d32f2f" stroke-width="8" stroke-dasharray="70 18" transform="rotate(-70 20 20)"/></svg>`;

// ---------- API ----------
async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
  // The Python service may still be starting on first launch. GET calls are
  // safe to retry; writes are never retried, to avoid duplicate bills.
  const attempts = (options.method || "GET").toUpperCase() === "GET" ? 10 : 1;
  let lastError: unknown;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    let response: Response;
    try {
      response = await fetch(`${API}${path}`, { ...options, headers: { "Content-Type": "application/json", ...(options.headers || {}) } });
    } catch (error) {
      lastError = new Error("Cannot reach the POS service. Make sure it is running.");
      if (attempt < attempts - 1) await new Promise(resolve => window.setTimeout(resolve, 300));
      continue;
    }
    const body = await response.json().catch(() => ({}));
    // Server-side validation errors are final: do not retry them.
    if (!response.ok && (body as RecordData).license) { state.licenseBlocked = String((body as RecordData).error); draw(); }
    if (!response.ok) throw new Error((body as RecordData).error ? String((body as RecordData).error) : `Request failed (${response.status})`);
    return body as T;
  }
  throw lastError instanceof Error ? lastError : new Error("Cannot reach the POS service");
}
const post = <T>(path: string, body: unknown) => api<T>(path, { method: "POST", body: JSON.stringify(body) });

async function loadLookups(): Promise<void> {
  [state.products, state.customers] = await Promise.all([api<Product[]>(withMode("/products")), api<Customer[]>("/customers")]);
  // Keep cart lines pointing at current product data (price / stock).
  state.cart = state.cart.flatMap(line => { const product = state.products.find(item => item.id === line.product.id); return product ? [{ ...line, product }] : []; });
}

// ---------- toast ----------
let toastTimer = 0;
function toast(message: string, tone: Tone = "success"): void {
  let element = document.querySelector<HTMLDivElement>("#toast");
  if (!element) { element = document.createElement("div"); element.id = "toast"; element.setAttribute("role", "status"); document.body.appendChild(element); }
  element.className = `toast ${tone}`;
  element.textContent = `${tone === "error" ? "⚠ " : tone === "success" ? "✓ " : ""}${message}`;
  element.hidden = false;
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => { element!.hidden = true; }, tone === "error" ? 6000 : 3200);
}

// ---------- bill mode: With GST / Without GST / All ----------
const MODE_KEY = "rajamani.pos.mode.v1";
const MODE_ORDER: Mode[] = ["gst", "quick", "all"];
const MODE_LABEL: Record<Mode, string> = { gst: "Sales", quick: "Q.Sales", all: "All" };

function readMode(): Mode {
  try { const saved = localStorage.getItem(MODE_KEY); if (saved === "gst" || saved === "quick" || saved === "all") return saved; } catch { /* storage unavailable */ }
  return "gst";
}
const withMode = (path: string) => `${path}${path.includes("?") ? "&" : "?"}mode=${state.mode}`;
const isQuick = (row: RecordData | Invoice) => row.bill_type === "quick";
const quickTag = (row: RecordData | Invoice) => (isQuick(row) ? ` <span class="tag quick">Quick</span>` : "");

function pageMeta(page: Page): { title: string; description: string; label: string } {
  const base = PAGES[page];
  const mode = state.mode;
  if (page === "billing") return mode === "gst" ? { title: "Sales", label: "Sales", description: "GST tax invoices" } : mode === "quick" ? { title: "Q.Sales", label: "Q.Sales", description: "Estimates without GST" } : { title: "All sales", label: "Sales · All", description: "Every bill, with and without GST" };
  if (page === "purchase") return mode === "gst" ? { title: "Purchase", label: "Purchase", description: "GST supplier bills and incoming stock" } : mode === "quick" ? { title: "Q.Purchase", label: "Q.Purchase", description: "Quick supplier bills without GST" } : { title: "All purchases", label: "Purchase · All", description: "Every supplier bill, with and without GST" };
  if (page === "stock") return { ...base, description: mode === "gst" ? "GST stock — bought on GST purchases, sold on GST bills" : mode === "quick" ? "Non-GST stock — bought on Q.Purchase, sold on Q.Sales" : "All stock — GST and Non-GST together (read-only check)" };
  return base;
}

function modeSwitch(): string {
  return `<div class="mode-switch mode-${state.mode}" role="tablist" aria-label="Bill type">${MODE_ORDER.map(mode => `<button type="button" role="tab" class="${state.mode === mode ? "on" : ""}" data-mode="${mode}" aria-selected="${state.mode === mode}">${MODE_LABEL[mode]}</button>`).join("")}<kbd title="Cycle the mode (Ctrl+1 / 2 / 3 jumps straight to one)">F6</kbd></div>`;
}

function setMode(mode: Mode): void {
  if (mode === state.mode) return;
  state.mode = mode;
  try { localStorage.setItem(MODE_KEY, mode); } catch { /* storage unavailable */ }
  state.editingProductId = 0;
  state.dashboard = undefined; state.report = undefined; state.payments = undefined; state.purchases = undefined;
  state.purchaseLines = [];
  pos.modal = "";
  pos.customerResults = false;
  toast(`${MODE_LABEL[mode]} mode`, "info");
  void loadPage();
}

const cycleMode = () => setMode(MODE_ORDER[(MODE_ORDER.indexOf(state.mode) + 1) % MODE_ORDER.length]);

// ---------- loading / navigation ----------
let loadSeq = 0;
async function loadPage(): Promise<void> {
  const page = state.page;
  const seq = ++loadSeq;
  state.loading = true;
  try {
    const tasks: Array<Promise<unknown>> = [];
    if (["billing", "purchase", "stock", "customers", "payments"].includes(page)) tasks.push(loadLookups());
    if (page === "dashboard" || page === "billing") tasks.push(api<RecordData>(withMode("/dashboard")).then(data => { state.dashboard = data; }));
    if (page === "payments") tasks.push(api<RecordData[]>(withMode("/payments")).then(data => { state.payments = data; }));
    if (page === "reports") tasks.push(api<RecordData>(`/reports?from=${encodeURIComponent(state.reportFrom)}&to=${encodeURIComponent(state.reportTo)}&mode=${state.mode}`).then(data => { state.report = data; }));
    if (page === "purchase" && state.mode === "all") tasks.push(api<RecordData[]>("/purchases?mode=all").then(data => { state.purchases = data; }));
    if (page === "backup") { tasks.push(api<RecordData[]>("/backup/drives").then(data => { state.drives = data; })); tasks.push(api<RecordData[]>("/backup/local").then(data => { state.localBackups = data; }).catch(() => undefined)); }
    if (page === "settings") tasks.push(api<string[]>("/printers").then(data => { state.printers = data; }));
    if (page === "settings") tasks.push(listUsbPrinters().then(data => { state.usbPrinters = data; }));
    if (page === "settings") tasks.push(api<RecordData>("/license").then(data => { state.license = data; }));
    if (page === "settings" || !state.settings) tasks.push(api<RecordData>("/settings").then(data => { state.settings = data; }));
    await Promise.all(tasks);
    if (seq !== loadSeq) return;
    if (page === "billing") restoreDraft();
    state.error = "";
  } catch (error) {
    if (seq !== loadSeq) return;
    state.error = errorText(error, "Cannot reach the POS service");
  }
  state.loading = false;
  draw();
}

function go(page: Page): void {
  if (state.page !== page) {
    state.editingProductId = 0; state.editingCustomerId = 0; pos.modal = "";
  }
  state.page = page;
  // pushState gives the browser Back/Forward buttons real history to walk.
  if (location.hash !== `#${page}`) history.pushState(null, "", `#${page}`);
  draw();
  window.scrollTo({ top: 0 });
  void loadPage();
}

// ---------- rendering ----------
function captureFocus(): { selector: string; start: number | null; end: number | null } | undefined {
  const active = document.activeElement as HTMLInputElement | null;
  if (!active || active === document.body || !app.contains(active)) return undefined;
  let selector = active.id ? `#${CSS.escape(active.id)}` : "";
  if (!selector) {
    const attribute = Array.from(active.attributes).find(attr => attr.name.startsWith("data-"));
    if (attribute) selector = `[${attribute.name}="${CSS.escape(attribute.value)}"]`;
  }
  if (!selector) return undefined;
  let start: number | null = null, end: number | null = null;
  try { start = active.selectionStart; end = active.selectionEnd; } catch { /* not a text field */ }
  return { selector, start, end };
}

function restoreFocus(saved: ReturnType<typeof captureFocus>): void {
  if (!saved) return;
  const element = app.querySelector<HTMLInputElement>(saved.selector);
  if (!element) return;
  element.focus({ preventScroll: true });
  try { if (saved.start !== null && saved.end !== null) element.setSelectionRange(saved.start, saved.end); } catch { /* not supported for this input type */ }
}

function draw(): void {
  const focus = captureFocus();
  if (state.licenseBlocked) { app.innerHTML = licenseGate(); return; }
  app.innerHTML = shell();
  if (state.page === "billing") persistDraft();
  if (state.page === "stock" && state.stockQuery) applyTableFilter("stock-table", state.stockQuery);
  if (state.page === "customers" && state.customerQuery) applyTableFilter("customer-table", state.customerQuery);
  restoreFocus(focus);
}

function navItem(page: Page, iconName: string = page): string {
  const active = state.page === page;
  return `<button class="nav-item ${active ? "active" : ""}" data-page="${page}"${active ? ' aria-current="page"' : ""}>${icon(iconName)}<span>${pageMeta(page).label}</span></button>`;
}

function navSub(page: Page): string {
  const active = state.page === page;
  return `<button class="nav-sub ${active ? "active" : ""}" data-page="${page}"${active ? ' aria-current="page"' : ""}><span>${pageMeta(page).label}</span>${active ? icon("check") : ""}</button>`;
}

const clockFormat = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", weekday: "short", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });

/** Billing runs as its own full-screen POS: no sidebar, a slim cashier bar only. */
function posShell(): string {
  const businessName = String(state.settings?.business_name || "Rajamani Rice Mill");
  return `<div class="pos-shell mode-${state.mode}">
    <header class="pos-topbar">
      <div class="pos-brand">${logo}<div><strong>${escape(businessName)}</strong><small>${state.mode === "quick" ? "Estimate counter · no GST" : state.mode === "all" ? "All bills" : "GST billing counter"}</small></div></div>
      <div class="pos-keys"><span><kbd>F2</kbd>Search</span><span><kbd>F3</kbd>Customer</span><span><kbd>F4</kbd>Cash</span><span><kbd>F8</kbd>Hold</span><span><kbd>F9</kbd>Save</span><span><kbd>F6</kbd>Mode</span></div>
      <div class="pos-top-actions">
        ${state.loading ? `<span class="sync" aria-live="polite"><i class="spinner"></i></span>` : ""}
        ${modeSwitch()}<button class="top-button calc-open" data-open-calc="1" title="Calculator & print slip (F7)">${icon("calculator")}<span>Calc</span></button><span class="pos-clock" id="pos-clock">${clockFormat.format(new Date())}</span>
        <button class="top-button exit" data-page="dashboard" title="Back to dashboard">${icon("exit")}<span>Exit POS</span></button>
      </div>
    </header>
    <main class="pos-body">${state.error ? connectionError() : billingPage()}</main>
    ${pos.modal ? modalHtml() : ""}
  </div>`;
}

function shell(): string {
  if (state.page === "billing") return posShell();
  const meta = pageMeta(state.page);
  const businessName = String(state.settings?.business_name || "Rajamani Rice Mill");
  const manageActive = ["stock", "purchase", "customers"].includes(state.page);
  return `<div class="shell mode-${state.mode}">
    <aside class="sidebar">
      <div class="brand">${logo}<div><strong>${escape(businessName)}</strong><small>Your POS Assistant</small></div></div>
      <nav class="nav-group" aria-label="Main">
        ${navItem("dashboard")}${navItem("billing")}${navItem("reports")}${navItem("payments")}
      </nav>
      <div class="nav-group nav-manage">
        <button class="nav-section ${manageActive ? "has-active" : ""}" id="toggle-manage" aria-expanded="${state.manageOpen}">${icon("manage")}<span>Manage</span>${icon("chevron", `icon chevron ${state.manageOpen ? "" : "closed"}`)}</button>
        <div class="nav-tree" ${state.manageOpen ? "" : "hidden"}>${navSub("stock")}${navSub("purchase")}${navSub("customers")}</div>
        ${navItem("backup")}${navItem("settings")}
      </div>
    </aside>
    <main>
      <header class="page-head"><div><h1>${meta.title}</h1><p class="subhead">${meta.description}</p></div><div class="header-actions">${modeSwitch()}${state.loading ? `<span class="sync" aria-live="polite"><i class="spinner"></i>Loading</span>` : ""}<div class="date-chip">${headerDate.format(new Date())}</div></div></header>
      <section class="content">${state.error ? connectionError() : pageContent()}</section>
    </main>
  </div>`;
}

function connectionError(): string {
  const startCommand = "npm run dev";
  return `<div class="panel connection-error"><div class="error-icon">!</div><h2>Cannot load data</h2><p>${escape(state.error)}</p><p class="muted-text">If the POS service is stopped, start it with <code>${startCommand}</code></p><button class="primary" id="retry">Try again</button></div>`;
}

function pageContent(): string {
  switch (state.page) {
    case "dashboard": return dashboardPage();
    case "billing": return billingPage();
    case "purchase": return purchasePage();
    case "stock": return stockPage();
    case "customers": return customersPage();
    case "payments": return paymentsPage();
    case "reports": return reportsPage();
    case "backup": return backupPage();
    case "settings": return settingsPage();
  }
}

const loadingBlock = () => `<div class="loading-block"><i class="spinner"></i>Loading…</div>`;
const empty = (message: string, extra = "") => `<div class="empty"><div class="empty-icon" aria-hidden="true">${icon("billing")}</div><h3>${message}</h3>${extra}</div>`;
const stat = (title: string, value: string, hint: string, tone = "teal") => `<article class="stat ${tone}"><p>${title}</p><strong>${value}</strong><small>${hint}</small></article>`;
const options = (values: string[], selected: string) => values.map(value => `<option ${value === selected ? "selected" : ""}>${escape(value)}</option>`).join("");

const asRows = (value: unknown) => (Array.isArray(value) ? value : []) as RecordData[];
const asRecord = (value: unknown) => (value && typeof value === "object" ? value : {}) as RecordData;
const plural = (count: unknown, word: string) => `${number(n(count))} ${word}${n(count) === 1 ? "" : "s"}`;
const shortDate = (iso: unknown) => { const d = new Date(`${String(iso)}T00:00:00`); return Number.isNaN(d.getTime()) ? String(iso || "") : d.toLocaleDateString("en-IN", { day: "numeric", month: "short" }); };

function changeVs(current: number, previous: number): string {
  if (!previous) return current ? `<span class="trend up">New today</span>` : `<span class="trend">No sales yesterday</span>`;
  const pct = Math.round(((current - previous) / previous) * 100);
  return `<span class="trend ${pct >= 0 ? "up" : "down"}">${pct >= 0 ? "▲" : "▼"} ${Math.abs(pct)}%</span> vs yesterday`;
}

function panel(title: string, sub: string, body: string, action = "", cls = ""): string {
  return `<section class="panel dash-panel ${cls}"><div class="panel-title"><div><h2>${title}</h2>${sub ? `<p>${sub}</p>` : ""}</div>${action}</div>${body}</section>`;
}

/** Labelled horizontal bars: one hue, length = share of the largest value. */
function barList(items: Array<{ label: string; value: number; detail: string }>, emptyText: string): string {
  if (!items.length) return `<div class="dash-empty">${emptyText}</div>`;
  const max = Math.max(...items.map(item => item.value), 1);
  return `<div class="bar-list">${items.map(item => `<div class="bar-item"><div class="bar-head"><b>${escape(item.label)}</b><span>${item.detail}</span></div><div class="bar-track"><i style="width:${Math.max(2, (item.value / max) * 100).toFixed(1)}%"></i></div></div>`).join("")}</div>`;
}

/** 14-day sales columns with a hover tooltip on each day. */
function salesTrend(trend: RecordData[]): string {
  const total = trend.reduce((sum, day) => sum + n(day.amount), 0);
  if (!total) return `<div class="dash-empty tall">No sales in the last 14 days yet. Bills you save will show here day by day.</div>`;
  const max = Math.max(...trend.map(day => n(day.amount)));
  const peak = trend.findIndex(day => n(day.amount) === max);
  return `<div class="trend-chart" role="img" aria-label="Daily sales for the last 14 days, peak ${rupees(max)} on ${shortDate(trend[peak]?.day)}">
    ${trend.map((day, index) => {
      const amount = n(day.amount);
      const height = amount ? Math.max(3, (amount / max) * 100) : 0;
      const isToday = index === trend.length - 1;
      return `<div class="tcol ${isToday ? "today" : ""}" tabindex="0">
        <div class="tbar-wrap">${index === peak ? `<span class="tpeak">${rupees(max)}</span>` : ""}<div class="tbar ${amount ? "" : "zero"}" style="height:${height.toFixed(1)}%"></div></div>
        <span class="tlabel">${isToday ? "Today" : index % 2 === trend.length % 2 ? "" : shortDate(day.day)}</span>
        <div class="ttip"><b>${shortDate(day.day)}</b><span>${rupees(amount)}</span><small>${plural(day.count, "bill")}</small></div>
      </div>`;
    }).join("")}
  </div>
  <div class="trend-foot"><span>14-day total <b>${rupees(total)}</b></span><span>Daily average <b>${rupees(total / 14)}</b></span><span>Best day <b>${shortDate(trend[peak]?.day)} · ${rupees(max)}</b></span></div>`;
}

function dashboardPage(): string {
  const data = state.dashboard;
  if (!data) return loadingBlock();
  const sales = asRecord(data.sales), yesterday = asRecord(data.sales_yesterday), month = asRecord(data.month), all = asRecord(data.all_sales);
  const stock = asRecord(data.stock), customers = asRecord(data.customers), tax = asRecord(data.month_tax), profit = asRecord(data.month_profit);
  const purchasesMonth = asRecord(data.purchases_month), collected = asRecord(data.collected_today), paymentsMonth = asRecord(data.payments_month);
  const business = asRecord(data.business);
  const low = asRows(data.low_stock), recent = asRows(data.recent_invoices).slice(0, 7), dues = asRows(data.dues);
  const purchases = asRows(data.recent_purchases), payments = asRows(data.recent_payments);
  const monthName = new Date(`${String(data.today || today())}T00:00:00`).toLocaleDateString("en-IN", { month: "long", year: "numeric" });
  const gst = n(tax.cgst) + n(tax.sgst) + n(tax.igst);
  const margin = n(profit.taxable) ? Math.round((n(profit.profit) / n(profit.taxable)) * 100) : 0;

  const kpis = `<div class="stats-grid">
    ${stat("Today's sales", rupees(sales.amount), `${plural(sales.count, "bill")} · ${changeVs(n(sales.amount), n(yesterday.amount))}`, "teal")}
    ${stat(`Sales in ${monthName}`, rupees(month.amount), `${plural(month.count, "bill")}${n(month.credit) > 0 ? ` · <span class="due">${rupees(month.credit)} on credit</span>` : ""}`, "blue")}
    ${stat("Customer dues", rupees(customers.due), `${plural(customers.with_due, "customer")} pending${n(customers.over_limit) ? ` · <span class="due">${n(customers.over_limit)} over limit</span>` : ""}`, "orange")}
    ${stat("Stock value (cost)", rupees(stock.amount), `${plural(stock.count, "product")} · sells for ${rupees(stock.sale_value)}`, "red")}
  </div>`;

  const cell = (label: string, value: string, hint: string, tone = "") => `<div class="mini-stat ${tone}"><span>${label}</span><b>${value}</b><small>${hint}</small></div>`;
  const strip = `<section class="mini-stats">
    ${cell("Collected today", rupees(collected.amount), `${plural(collected.count, "receipt")}`, "good")}
    ${cell("Credit given today", rupees(sales.credit), n(sales.credit) ? "Added to customer dues" : "All bills paid", n(sales.credit) ? "warn" : "")}
    ${cell("Qty sold today", number(n(sales.qty)), "Across all units")}
    ${cell("GST this month", rupees(gst), `CGST ${rupees(tax.cgst)} · SGST ${rupees(tax.sgst)}${n(tax.igst) ? ` · IGST ${rupees(tax.igst)}` : ""}`)}
    ${cell("Est. gross profit", rupees(profit.profit), n(profit.taxable) ? `${margin}% margin this month` : "No sales this month", n(profit.profit) < 0 ? "warn" : "")}
    ${cell("Purchases this month", rupees(purchasesMonth.amount), `${plural(purchasesMonth.count, "bill")}${n(purchasesMonth.unpaid) > 0 ? ` · ${rupees(purchasesMonth.unpaid)} unpaid` : ""}`)}
  </section>`;

  const modes = asRows(data.pay_modes).map(row => ({ label: String(row.mode || "Other"), value: n(row.amount), detail: `${rupees(row.amount)} · ${plural(row.count, "bill")}` }));
  const topProducts = asRows(data.top_products).map(row => ({ label: String(row.name), value: n(row.amount), detail: `${rupees(row.amount)} · ${number(n(row.qty))} ${escape(row.unit)}` }));
  const topCustomers = asRows(data.top_customers).map(row => ({ label: String(row.name), value: n(row.amount), detail: `${rupees(row.amount)} · ${plural(row.count, "bill")}` }));

  const recentTable = recent.length ? `<div class="table-wrap"><table><thead><tr><th>Invoice</th><th>Customer</th><th>When</th><th>Mode</th><th class="right">Total</th><th class="right">Due</th><th></th></tr></thead><tbody>${recent.map(row => `<tr><td><b>${escape(row.invoice_no)}</b>${quickTag(row)}<small>${plural(row.item_count, "item")}</small></td><td>${escape(row.customer_name)}</td><td class="nowrap">${escape(timeAgo(row.created_at))}</td><td>${escape(row.payment_mode)}</td><td class="right"><b>${rupees(row.grand_total)}</b></td><td class="right">${n(row.balance_amount) ? `<span class="status due">${rupees(row.balance_amount)}</span>` : `<span class="status paid">Paid</span>`}</td><td class="right nowrap">${isQuick(row) ? "" : `<button class="text-button" data-print="a4" data-id="${row.id}">A4</button> · `}<button class="text-button" data-print="thermal" data-id="${row.id}">${paperKey()}"</button></td></tr>`).join("")}</tbody></table></div>` : empty("No invoices yet", `<button class="primary" data-page="billing">Create your first bill</button>`);

  const stockBody = `<div class="stock-pills"><span class="ok">${n(stock.in_stock)} in stock</span><span class="warn">${n(stock.low)} low</span><span class="bad">${n(stock.out_of_stock)} out</span></div>
    ${low.length ? `<div class="alert-list">${low.map(row => { const out = n(row.stock_qty) <= 0; return `<div class="alert-row"><div class="avatar ${out ? "red" : "amber"}">${out ? "×" : "!"}</div><div><b>${escape(row.name)}</b><span>${out ? `<span class="due">Out of stock</span>` : `${number(n(row.stock_qty))} ${escape(row.unit)} left`} · reorder at ${number(n(row.reorder_level))}</span></div></div>`; }).join("")}</div>` : `<div class="healthy">✓ Stock levels look healthy.</div>`}`;

  const duesBody = dues.length ? `<div class="alert-list">${dues.map(row => { const over = n(row.credit_limit) > 0 && n(row.outstanding) > n(row.credit_limit); return `<div class="alert-row"><span class="avatar-sm">${escape(initials(String(row.name)))}</span><div class="grow"><b>${escape(row.name)}</b><span>${escape(row.phone || row.code)}${over ? ` · <span class="due">over limit</span>` : ""}</span></div><strong class="due">${rupees(row.outstanding)}</strong></div>`; }).join("")}</div>` : `<div class="healthy">✓ No pending customer dues.</div>`;

  const activity = [
    ...purchases.map(row => ({ when: String(row.bill_date), html: `<div class="alert-row"><div class="avatar in">↓</div><div class="grow"><b>${escape(row.vendor_name)}</b><span>Purchase ${escape(row.purchase_no)} · ${shortDate(row.bill_date)}${n(row.grand_total) - n(row.paid_amount) > 0.005 ? ` · <span class="due">${rupees(n(row.grand_total) - n(row.paid_amount))} unpaid</span>` : ""}</span></div><strong>${rupees(row.grand_total)}</strong></div>` })),
    ...payments.map(row => ({ when: String(row.payment_date), html: `<div class="alert-row"><div class="avatar good">₹</div><div class="grow"><b>${escape(row.customer_name)}</b><span>Received · ${escape(row.payment_mode)} · ${shortDate(row.payment_date)}</span></div><strong class="good-text">${rupees(row.amount)}</strong></div>` })),
  ].sort((a, b) => b.when.localeCompare(a.when)).slice(0, 6);

  return `<div class="dash">
    <div class="dash-hello"><div><h2>${escape(business.business_name || "Rajamani Rice Mill")}</h2><p>${escape(new Date(`${String(data.today || today())}T00:00:00`).toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long", year: "numeric" }))}${business.fiscal_year ? ` · FY ${escape(business.fiscal_year)}` : ""}${business.gstin ? ` · GSTIN ${escape(business.gstin)}` : ""}</p></div>
      <div class="dash-actions"><button class="secondary" data-page="purchase">${icon("manage")}Purchase</button><button class="secondary" data-page="payments">${icon("payments")}Receive payment</button><button class="primary" data-page="billing">${icon("billing")}New bill</button></div></div>
    ${kpis}
    ${strip}
    <div class="dash-row wide-left">
      ${panel("Sales — last 14 days", "Daily bill totals. Hover a day for details.", salesTrend(asRows(data.trend)), `<button class="text-button" data-page="reports">Reports →</button>`)}
      ${panel("Payment modes", `How ${monthName} bills were paid`, barList(modes, "No bills this month yet."))}
    </div>
    <div class="dash-row wide-left">
      ${panel("Recent invoices", "Latest completed sales", recentTable, `<button class="text-button" data-page="billing">New bill →</button>`)}
      ${panel("Top products", `Best sellers in ${monthName}`, barList(topProducts, "No products sold this month yet."))}
    </div>
    <div class="dash-row three">
      ${panel("Stock alerts", "At or below reorder level", stockBody, `<button class="text-button" data-page="stock">Stock →</button>`)}
      ${panel("Customer dues", `${plural(customers.with_due, "customer")} owe ${rupees(customers.due)}`, duesBody, `<button class="text-button" data-page="payments">Collect →</button>`)}
      ${panel("Top customers", `By sales in ${monthName}`, barList(topCustomers, "No customer sales this month yet."))}
    </div>
    <div class="dash-row three">
      ${panel("Recent purchases & receipts", "Stock bought and money received", activity.length ? `<div class="alert-list">${activity.map(item => item.html).join("")}</div>` : `<div class="dash-empty">No purchases or payments recorded yet.</div>`)}
      ${panel("All-time totals", "Since this system was set up", `<div class="totals-list">
        <div><span>Total sales</span><b>${rupees(all.amount)}</b><small>${plural(all.count, "bill")}</small></div>
        <div><span>Collected on bills</span><b>${rupees(all.paid)}</b><small>at the counter</small></div>
        <div><span>Total purchases</span><b>${rupees(asRecord(data.purchases_all).amount)}</b><small>${plural(asRecord(data.purchases_all).count, "bill")}</small></div>
        <div><span>GST collected</span><b>${rupees(all.tax)}</b><small>CGST + SGST + IGST</small></div>
        <div><span>Customers</span><b>${number(n(customers.count))}</b><small>${plural(customers.with_due, "customer")} with dues</small></div>
        <div><span>Products</span><b>${number(n(stock.count))}</b><small>${n(stock.out_of_stock)} out of stock</small></div>
      </div>`)}
      ${panel(`${monthName} at a glance`, "Money in and out this month", `<div class="totals-list">
        <div><span>Sales</span><b>${rupees(month.amount)}</b><small>${plural(month.count, "bill")}</small></div>
        <div><span>Taxable value</span><b>${rupees(tax.taxable)}</b><small>before GST</small></div>
        <div><span>Payments received</span><b class="good-text">${rupees(paymentsMonth.amount)}</b><small>${plural(paymentsMonth.count, "receipt")}</small></div>
        <div><span>Purchases</span><b>${rupees(purchasesMonth.amount)}</b><small>${plural(purchasesMonth.count, "bill")}</small></div>
      </div>`)}
    </div>
  </div>`;
}

// ---------- billing ----------
type HeldLine = { productId: number; quantity: number; discountPercent: number; description: string; rateOverride?: number };
type HeldBill = { id: string; savedAt: string; label: string; total: number; bill: Bill; lines: HeldLine[] };
type LastSale = { invoice: Invoice; change: number };

const DRAFT_KEY = "rajamani.pos.draft.v1";
const HELD_KEY = "rajamani.pos.held.v1";
const GSTIN_RE = /^[0-9]{2}[A-Z0-9]{10}[0-9A-Z]{3}$/;
const WALK_IN = new Set(["", "cash", "cash customer", "walk-in", "walk-in customer", "walkin"]);
const PAY_MODES = ["Cash", "UPI", "Card", "Bank Transfer", "Credit"];
const DETAIL_KEYS: Array<keyof Bill> = ["customerGstin", "customerAddress", "placeOfSupply", "dueDate", "poNumber", "poDate", "contactPerson", "shippingMethod", "waybillNo", "lrNo", "deliveryNote", "vehicleNo", "notes"];

const pos = {
  modal: "" as "" | "details" | "saved" | "recent" | "held" | "calc",
  lastSale: undefined as LastSale | undefined,
  held: [] as HeldBill[],
  draftRestored: false,
  customerResults: false,
  searchOpen: false,
  pick: -1,
};

const readJson = <T>(key: string, fallback: T): T => { try { const raw = localStorage.getItem(key); return raw ? JSON.parse(raw) as T : fallback; } catch { return fallback; } };
const writeJson = (key: string, value: unknown) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage full or disabled */ } };
pos.held = readJson<HeldBill[]>(HELD_KEY, []);

const toHeldLines = (): HeldLine[] => state.cart.map(line => ({ productId: line.product.id, quantity: line.quantity, discountPercent: line.discountPercent, description: line.description, rateOverride: line.rateOverride }));
function fromHeldLines(lines: HeldLine[]): CartItem[] {
  return lines.flatMap(line => {
    const product = state.products.find(item => item.id === line.productId);
    return product ? [{ product, quantity: line.quantity, discountPercent: line.discountPercent, description: line.description || "", rateOverride: line.rateOverride }] : [];
  });
}

/** Keeps the bill in progress across refreshes and restarts. */
function persistDraft(): void {
  if (!pos.draftRestored) return;
  writeJson(DRAFT_KEY, { bill: state.bill, lines: toHeldLines() });
}
function restoreDraft(): void {
  if (pos.draftRestored) return;
  pos.draftRestored = true;
  const draft = readJson<{ bill?: Partial<Bill>; lines?: HeldLine[] } | null>(DRAFT_KEY, null);
  if (!draft || state.cart.length) return;
  state.cart = fromHeldLines(draft.lines || []);
  state.bill = { ...freshBill(), ...(draft.bill || {}), date: today() };
}

const lineRate = (line: CartItem) => line.rateOverride ?? n(line.product.sale_price);
const lineGstRate = (product: Product, interstate: boolean) => interstate ? n(product.igst_rate) : n(product.cgst_rate) + n(product.sgst_rate);

function lineAmounts(line: CartItem, interstate: boolean) {
  const gross = round2(lineRate(line) * line.quantity);
  const discount = round2(gross * Math.min(Math.max(line.discountPercent, 0), 100) / 100);
  const taxable = round2(gross - discount);
  const noTax = state.mode === "quick"; // Without-GST bills carry no tax
  const cgst = interstate || noTax ? 0 : round2(taxable * n(line.product.cgst_rate) / 100);
  const sgst = interstate || noTax ? 0 : round2(taxable * n(line.product.sgst_rate) / 100);
  const igst = interstate && !noTax ? round2(taxable * n(line.product.igst_rate) / 100) : 0;
  return { gross, discount, taxable, cgst, sgst, igst, total: round2(taxable + cgst + sgst + igst) };
}

/** Mirrors the server's calculation so the screen shows exactly what will be saved. */
function cartTotals() {
  const bill = state.bill;
  const interstate = bill.interstate && state.mode !== "quick";
  const sum = { gross: 0, discount: 0, taxable: 0, cgst: 0, sgst: 0, igst: 0, qty: 0 };
  for (const line of state.cart) {
    const amounts = lineAmounts(line, interstate);
    sum.gross += amounts.gross; sum.discount += amounts.discount; sum.taxable += amounts.taxable;
    sum.cgst += amounts.cgst; sum.sgst += amounts.sgst; sum.igst += amounts.igst; sum.qty += line.quantity;
  }
  const shipping = Math.max(round2(n(bill.shippingCharge)), 0);
  const shipTax = state.mode === "quick" ? 0 : round2(shipping * Math.min(Math.max(n(bill.shippingGstRate), 0), 100) / 100);
  const shipCgst = interstate ? 0 : round2(shipTax / 2);
  const shipSgst = interstate ? 0 : round2(shipTax - shipCgst);
  const taxable = round2(sum.taxable + shipping), cgst = round2(sum.cgst + shipCgst), sgst = round2(sum.sgst + shipSgst), igst = round2(sum.igst + (interstate ? shipTax : 0));
  const exact = round2(taxable + cgst + sgst + igst);
  const grand = Math.round(exact);
  const receivedBlank = bill.paidAmount.trim() === "";
  const received = receivedBlank ? 0 : Math.max(round2(n(bill.paidAmount)), 0);
  let paid: number, change = 0;
  if (receivedBlank) paid = bill.paymentMode === "Credit" ? 0 : grand;
  else if (bill.paymentMode === "Cash" && received >= grand) { paid = grand; change = round2(received - grand); }
  else paid = received;
  return {
    items: state.cart.length, qty: round2(sum.qty), gross: round2(sum.gross), discount: round2(sum.discount), shipping, shipTax,
    taxable, cgst, sgst, igst, roundOff: round2(grand - exact), grand, receivedBlank, received, paid, change, balance: round2(grand - paid),
  };
}

const selectedCustomer = () => state.customers.find(customer => String(customer.id) === state.bill.customerId);

/** Problems that would make the server reject the bill, shown before saving. */
function billIssues(totals = cartTotals()): string[] {
  const issues: string[] = [];
  const bill = state.bill;
  if (!state.cart.length) return ["Add at least one item to the bill"];
  for (const line of state.cart) if (line.quantity > n(line.product.stock_qty)) issues.push(`${line.product.name}: only ${number(line.product.stock_qty)} ${line.product.unit} in stock`);
  if (totals.balance < 0) issues.push("Received amount is more than the bill total");
  const gstin = bill.customerGstin.trim().toUpperCase().replace(/\s/g, "");
  if (state.mode !== "quick" && gstin && !GSTIN_RE.test(gstin)) issues.push("Customer GSTIN is not valid (15 characters)");
  if (totals.balance > 0) {
    const customer = selectedCustomer();
    if (customer && n(customer.credit_limit) > 0 && n(customer.outstanding) + totals.balance > n(customer.credit_limit)) issues.push(`Credit limit ${rupees(customer.credit_limit)} exceeded — already due ${rupees(customer.outstanding)}`);
  }
  return issues;
}

function cashSuggestions(total: number): number[] {
  if (total <= 0) return [];
  const values = [total, Math.ceil(total / 100) * 100, Math.ceil(total / 500) * 500, Math.ceil(total / 2000) * 2000];
  return Array.from(new Set(values)).slice(0, 4);
}

const tab = (attr: string, value: string, label: string, active: boolean, count?: number) =>
  `<button class="tab ${active ? "active" : ""}" ${attr}="${value}" role="tab" aria-selected="${active}">${label}${count !== undefined ? `<span class="badge">${count}</span>` : ""}</button>`;

function timeAgo(value: unknown): string {
  const time = Date.parse(String(value || ""));
  if (!Number.isFinite(time)) return "";
  const minutes = Math.floor((Date.now() - time) / 60000);
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)} hr ago`;
  const days = Math.floor(minutes / 1440);
  return days === 1 ? "Yesterday" : `${days} days ago`;
}

function matchingProducts(query: string): Product[] {
  const text = query.trim().toLowerCase();
  if (!text) return state.products.slice(0, 8);
  return state.products.filter(product => `${product.name} ${product.barcode || ""} ${product.hsn}`.toLowerCase().includes(text)).slice(0, 8);
}

function filteredProducts(): Product[] {
  const text = state.billingQuery.trim().toLowerCase();
  const list = state.products.filter(product => {
    if (state.productTab !== "all" && productKind(product) !== state.productTab) return false;
    return !text || `${product.name} ${product.barcode || ""} ${product.hsn}`.toLowerCase().includes(text);
  });
  const sorters: Record<string, (a: Product, b: Product) => number> = {
    name: (a, b) => a.name.localeCompare(b.name),
    price: (a, b) => n(a.sale_price) - n(b.sale_price),
    stock: (a, b) => n(b.stock_qty) - n(a.stock_qty),
  };
  return list.sort(sorters[state.productSort]);
}

// ----- bags vs loose -----
type Kind = "bag" | "loose" | "other";
const LOOSE_UNITS = new Set(["kg", "kgs", "kilo", "kilogram"]);
/** Kg in one bag: the product's bag size, or read from a name like "Ponni Rice 25kg". */
function bagSize(product: Product): number {
  const size = n(product.bag_size);
  if (size > 0) return size;
  if (product.unit.toLowerCase() !== "bag") return 0;
  const match = /(\d+(?:\.\d+)?)\s*kg/i.exec(product.name);
  return match ? n(match[1]) : 0;
}
const productKind = (product: Product): Kind => product.unit.toLowerCase() === "bag" || n(product.bag_size) > 0 ? "bag" : LOOSE_UNITS.has(product.unit.toLowerCase()) ? "loose" : "other";
const unitWord = (product: Product, qty: number) => {
  const unit = product.unit.toLowerCase();
  if (unit === "kg") return "kg";
  return qty === 1 ? product.unit : `${product.unit}${/s$/i.test(product.unit) ? "" : "s"}`;
};
const qtyText = (product: Product, qty: number) => `${number(qty)} ${unitWord(product, qty)}`;
/** "2 bags × 25 kg = 50 kg" for bags, "12.5 kg loose" for loose. */
function weightText(product: Product, qty: number): string {
  const size = bagSize(product);
  if (productKind(product) === "bag") return size ? `${qtyText(product, qty)} × ${number(size)} kg = ${number(round2(qty * size))} kg` : qtyText(product, qty);
  if (productKind(product) === "loose") return `${number(qty)} kg loose`;
  return qtyText(product, qty);
}
const lineWeight = (line: CartItem) => productKind(line.product) === "bag" ? line.quantity * bagSize(line.product) : productKind(line.product) === "loose" ? line.quantity : 0;

function productTabsHtml(): string {
  const counts = { all: state.products.length, bag: 0, loose: 0, other: 0 };
  for (const product of state.products) counts[productKind(product)] += 1;
  const t = state.productTab;
  return `${tab("data-product-tab", "all", "All", t === "all", counts.all)}${tab("data-product-tab", "bag", "Bags", t === "bag", counts.bag)}${tab("data-product-tab", "loose", "Loose (kg)", t === "loose", counts.loose)}${counts.other ? tab("data-product-tab", "other", "Others", t === "other", counts.other) : ""}`;
}

const thumbHue = (id: number) => [222, 158, 28, 340, 265, 190, 8, 120][id % 8];
const initials = (name: string) => name.replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/).filter(Boolean).slice(0, 2).map(word => word[0]).join("").toUpperCase() || "?";

function productCard(product: Product): string {
  const stock = n(product.stock_qty);
  const out = stock <= 0;
  const low = !out && stock <= n(product.reorder_level);
  const kind = productKind(product);
  const size = bagSize(product);
  const inCart = state.cart.find(line => line.product.id === product.id)?.quantity || 0;
  const picked = pos.searchOpen && suggestions()[pos.pick]?.id === product.id;
  const packSize = /(\d+(?:\.\d+)?)\s*(kg|g)\b/i.exec(product.name);
  const badge = kind === "bag" ? (size ? `<b>${number(size)}</b><small>kg bag</small>` : `<b>Bag</b>`)
    : kind === "loose" ? `<b>Loose</b><small>per kg</small>`
    : packSize ? `<b>${escape(packSize[1])}</b><small>${escape(packSize[2].toLowerCase())} ${escape(product.unit)}</small>` : `<b class="unit-only">${escape(product.unit)}</b>`;
  return `<button class="pcard simple ${kind} ${out ? "is-out" : ""} ${inCart ? "in-cart" : ""} ${picked ? "picked" : ""}" data-pid="${product.id}" data-add-card="${product.id}" ${out ? "disabled" : ""} title="${out ? "Out of stock" : `Tap to add ${kind === "bag" ? "1 bag" : kind === "loose" ? "kg" : "1"} of ${escape(product.name)}`}">
    ${inCart ? `<span class="pcard-badge">${escape(qtyText(product, inCart))} in bill</span>` : ""}
    <span class="size-badge">${badge}</span>
    <span class="pcard-rate"><strong>${rupees(product.sale_price)}</strong><small>per ${kind === "loose" ? "kg" : escape(product.unit)}</small></span>
    <span class="pcard-name">${escape(product.name)}</span>
    <span class="pcard-stock ${out ? "due" : low ? "warn" : ""}">${out ? "Out of stock" : `${escape(qtyText(product, stock))} left`}</span>
  </button>`;
}

function productGridHtml(): string {
  if (!state.products.length) return empty("No products yet", `<p>Add rice and by-products to start billing.</p><button class="primary" data-page="stock">Add products</button>`);
  const list = filteredProducts();
  return list.length ? list.map(productCard).join("") : empty("No matching products", "<p>Try another name, barcode or tab.</p>");
}

function refreshGrid(): void {
  const grid = field<HTMLDivElement>("#product-grid");
  if (grid) grid.innerHTML = productGridHtml();
  refreshSuggest();
}

// ----- type-ahead product list (arrow keys + Enter) -----
const SUGGEST_LIMIT = 60;
const suggestions = (): Product[] => filteredProducts().slice(0, SUGGEST_LIMIT);

function suggestHtml(): string {
  const list = suggestions();
  if (!list.length) return `<div class="suggest-empty">No product matches “${escape(state.billingQuery.trim())}”</div>`;
  return list.map((product, index) => {
    const stock = n(product.stock_qty);
    const out = stock <= 0;
    const low = !out && stock <= n(product.reorder_level);
    return `<button type="button" class="suggest-option ${index === pos.pick ? "active" : ""}" data-suggest="${product.id}" data-index="${index}" role="option" aria-selected="${index === pos.pick}" ${out ? "disabled" : ""}>
      <span class="thumb small" style="--h:${thumbHue(product.id)}">${escape(initials(product.name))}</span>
      <span class="suggest-info"><b>${escape(product.name)}</b><small>${productKind(product) === "bag" && bagSize(product) ? `${number(bagSize(product))} kg bag · ` : productKind(product) === "loose" ? "Loose · " : ""}<span class="${out ? "due" : low ? "warn" : ""}">${out ? "Out of stock" : `${number(stock)} ${escape(product.unit)} in stock`}</span></small></span>
      <span class="suggest-price"><strong>${rupees(product.sale_price)}</strong><small>/${escape(product.unit)}</small></span>
      ${index === pos.pick ? `<kbd>Enter</kbd>` : ""}
    </button>`;
  }).join("") + `<div class="suggest-hint"><span><kbd>↑</kbd><kbd>↓</kbd> Move</span><span><kbd>Enter</kbd> Add</span><span><kbd>Esc</kbd> Close</span></div>`;
}

/** Updates the dropdown and the highlighted grid card without redrawing the page. */
function refreshSuggest(): void {
  const box = field<HTMLDivElement>("#search-results");
  if (!box) return;
  const count = suggestions().length;
  if (pos.pick >= count) pos.pick = count - 1;
  box.hidden = !pos.searchOpen;
  box.innerHTML = pos.searchOpen ? suggestHtml() : "";
  field<HTMLInputElement>("#bill-search")?.setAttribute("aria-expanded", String(pos.searchOpen));
  const pickedId = pos.searchOpen ? suggestions()[pos.pick]?.id : undefined;
  document.querySelectorAll<HTMLElement>("#product-grid .pcard").forEach(card => card.classList.toggle("picked", n(card.dataset.pid) === pickedId));
  if (pos.searchOpen) {
    box.querySelector(".suggest-option.active")?.scrollIntoView({ block: "nearest" });
    if (pickedId) field<HTMLElement>(`#product-grid .pcard[data-pid="${pickedId}"]`)?.scrollIntoView({ block: "nearest" });
  }
}

function openSuggest(pick = 0): void {
  pos.searchOpen = true;
  pos.pick = Math.min(pick, suggestions().length - 1);
  refreshSuggest();
}

function closeSuggest(): void {
  if (!pos.searchOpen) return;
  pos.searchOpen = false;
  pos.pick = -1;
  refreshSuggest();
}

function moveSuggest(step: number): void {
  if (!pos.searchOpen) return openSuggest(step > 0 ? 0 : suggestions().length - 1);
  const count = suggestions().length;
  if (!count) return;
  pos.pick = (pos.pick + step + count) % count;
  refreshSuggest();
}

function addSuggested(id: number): void {
  pos.searchOpen = false;
  pos.pick = -1;
  addProduct(id, 1, true);
}

function billInput(key: keyof Bill, label: string, attrs = ""): string {
  return `<label>${label}<input data-bill="${key}" value="${escape(state.bill[key])}" ${attrs}></label>`;
}

// ----- cart panel -----
function customerResultsHtml(): string {
  const text = state.bill.customerName.trim().toLowerCase();
  if (!text) return "";
  const matches = state.customers.filter(customer => `${customer.name} ${customer.phone} ${customer.code} ${customer.gstin}`.toLowerCase().includes(text)).slice(0, 6);
  const rows = matches.map(customer => `<button class="cust-option" data-pick-customer="${customer.id}"><span class="avatar-sm">${escape(initials(customer.name))}</span><span><b>${escape(customer.name)}</b><small>${escape(customer.phone || customer.code)}${n(customer.outstanding) > 0 ? ` · <span class="due">Due ${rupees(customer.outstanding)}</span>` : ""}</small></span></button>`).join("");
  const exact = matches.some(customer => customer.name.trim().toLowerCase() === text);
  return rows + (exact || WALK_IN.has(text) ? "" : `<div class="cust-new">${icon("user")}<span>New customer “${escape(state.bill.customerName.trim())}”${state.bill.saveCustomer ? " will be saved" : ""}</span></div>`);
}

function customerBlockHtml(): string {
  const bill = state.bill;
  const interstate = bill.interstate && state.mode !== "quick";
  const customer = selectedCustomer();
  const detailCount = DETAIL_KEYS.filter(key => String(bill[key] || "").trim()).length + (n(bill.shippingCharge) > 0 ? 1 : 0);
  const head = customer
    ? `<div class="cust-chip"><span class="avatar-sm">${escape(initials(customer.name))}</span><div><b>${escape(customer.name)}</b><small>${escape([customer.phone, customer.gstin].filter(Boolean).join(" · ") || customer.code)}${n(customer.outstanding) > 0 ? ` · <span class="due">Due ${rupees(customer.outstanding)}</span>` : ""}</small></div><button class="icon-button" id="clear-customer" title="Change customer" aria-label="Change customer">×</button></div>`
    : `<div class="cust-search">${icon("user")}<input id="cust-input" autocomplete="off" placeholder="Customer name or phone  (F3)" value="${escape(bill.customerName)}"><div class="cust-results" id="cust-results" ${pos.customerResults && bill.customerName.trim() ? "" : "hidden"}>${customerResultsHtml()}</div></div>
       ${bill.customerName.trim() && !WALK_IN.has(bill.customerName.trim().toLowerCase()) ? `<div class="cust-extra"><input data-bill="customerPhone" inputmode="tel" placeholder="Phone (optional)" value="${escape(bill.customerPhone)}"><label class="check"><input data-bill="saveCustomer" type="checkbox" ${bill.saveCustomer ? "checked" : ""}> Save customer</label></div>` : ""}`;
  return `<div class="cart-customer">${head}
    <div class="cart-meta"><button class="text-button" id="open-details">${icon("edit")}Details${detailCount || interstate || bill.date !== today() ? ` <span class="badge small">${detailCount + (interstate ? 1 : 0) + (bill.date !== today() ? 1 : 0)}</span>` : ""}</button>${interstate ? `<span class="meta-tag">IGST</span>` : ""}${bill.date !== today() ? `<span class="meta-tag">${escape(bill.date)}</span>` : ""}</div>
  </div>`;
}

function cartLinesHtml(): string {
  if (!state.cart.length) return `<div class="cart-empty">${icon("cart", "icon big")}<p>No items yet</p><small>Tap a product, or type its name and press Enter.<br>Tap again to add another bag.</small></div>`;
  const interstate = state.bill.interstate;
  return state.cart.map((line, index) => {
    const product = line.product;
    const kind = productKind(product);
    const amounts = lineAmounts(line, interstate);
    const over = line.quantity > n(product.stock_qty);
    const more = Boolean(line.showNote) || line.rateOverride !== undefined || line.discountPercent > 0 || Boolean(line.description && !line.autoDesc);
    const step = 1;
    return `<div class="cart-row simple ${over ? "over" : ""}">
      <div class="line-top"><div class="cart-row-name"><b>${escape(product.name)}</b><small class="weight">${escape(weightText(product, line.quantity))}${over ? ` · <span class="due">only ${escape(qtyText(product, n(product.stock_qty)))} in stock</span>` : ""}</small></div><strong class="row-amount">${rupees(amounts.total)}</strong></div>
      <div class="line-controls">
        <div class="stepper big"><button class="step" data-cart-step="${index}" data-delta="-${step}" aria-label="One less">−</button><input class="step-value" data-qty="${index}" type="number" min="0.01" step="${kind === "loose" ? "0.01" : "1"}" inputmode="decimal" value="${line.quantity}" aria-label="Quantity in ${escape(unitWord(product, 2))}"><button class="step plus" data-cart-step="${index}" data-delta="${step}" aria-label="One more">+</button></div>
        <span class="unit-tag">${escape(unitWord(product, line.quantity))}</span>
        <span class="rate-tag">@ ${rupees(lineRate(line))}${line.discountPercent > 0 ? ` −${number(line.discountPercent)}%` : ""}</span>
        <button class="icon-button line-edit ${more ? "on" : ""}" data-note-toggle="${index}" title="Change rate / discount / note" aria-label="Change rate or discount">${icon("edit")}</button>
        <button class="icon-button danger" data-remove-cart="${index}" title="Remove" aria-label="Remove ${escape(product.name)}">×</button>
      </div>
      ${more ? `<div class="row-more">
        <label class="mini ${line.rateOverride !== undefined ? "edited" : ""}">Rate ₹<input data-rate="${index}" type="number" min="0" step="0.01" value="${lineRate(line)}"></label>
        <label class="mini">Disc %<input data-disc="${index}" type="number" min="0" max="100" step="0.01" value="${line.discountPercent}"></label>
        <input class="desc-input" data-desc="${index}" placeholder="Note on invoice" value="${escape(line.autoDesc ? "" : line.description)}">
      </div>` : ""}
    </div>`;
  }).join("");
}

function summaryHtml(totals = cartTotals()): string {
  const row = (label: string, value: string, cls = "") => `<div class="sum-row ${cls}"><span>${label}</span><b>${value}</b></div>`;
  const bags = state.cart.filter(line => productKind(line.product) === "bag").reduce((sum, line) => sum + line.quantity, 0);
  const loose = state.cart.filter(line => productKind(line.product) === "loose").reduce((sum, line) => sum + line.quantity, 0);
  const weight = round2(state.cart.reduce((sum, line) => sum + lineWeight(line), 0));
  const gst = totals.cgst + totals.sgst + totals.igst;
  return `<div class="sum-simple">
      ${row("Items", `${totals.items}${bags ? ` · ${number(bags)} bag${bags === 1 ? "" : "s"}` : ""}${loose ? ` · ${number(loose)} kg loose` : ""}`)}
      ${weight ? row("Total weight", `${number(weight)} kg`) : ""}
      ${totals.discount > 0 ? row("Discount", `−${rupees(totals.discount)}`, "good") : ""}
      ${totals.shipping > 0 ? row("Shipping", rupees(totals.shipping)) : ""}
      ${state.mode === "quick" ? "" : row("Amount before GST", rupees(totals.taxable))}
      ${state.mode === "quick" ? "" : row(state.bill.interstate ? "IGST" : "GST (CGST + SGST)", rupees(gst))}
      ${Math.abs(totals.roundOff) >= 0.005 ? row("Round off", rupees(totals.roundOff)) : ""}
    </div>
    <div class="grand-total"><span>Total</span><strong>${rupees(totals.grand)}</strong></div>`;
}

function payResultHtml(totals = cartTotals()): string {
  if (!state.cart.length) return "";
  if (totals.change > 0) return `<div class="pay-result change"><span>Change to return</span><strong>${rupees(totals.change)}</strong></div>`;
  if (totals.balance > 0) return `<div class="pay-result due"><span>${totals.paid > 0 ? `Paid ${rupees(totals.paid)} · balance due` : "Full amount on credit"}</span><strong>${rupees(totals.balance)}</strong></div>`;
  if (totals.balance < 0) return `<div class="pay-result due"><span>Received is more than the total</span><strong>${rupees(-totals.balance)}</strong></div>`;
  return ""; // paid in full is the normal case; only change or a balance needs attention
}

function issueHtml(totals = cartTotals()): string {
  const issues = state.cart.length ? billIssues(totals) : [];
  return issues.length ? `<p class="bill-issue" role="alert">⚠ ${escape(issues[0])}${issues.length > 1 ? ` <small>(+${issues.length - 1} more)</small>` : ""}</p>` : "";
}

function cartFooterHtml(): string {
  const totals = cartTotals();
  const bill = state.bill;
  const disabled = !state.cart.length || billIssues(totals).length > 0;
  return `<div id="cart-summary">${summaryHtml(totals)}</div>
    <div class="pay-modes" role="radiogroup" aria-label="Payment mode">${PAY_MODES.map(mode => `<button class="chip ${bill.paymentMode === mode ? "on" : ""}" data-pay-mode="${mode}" role="radio" aria-checked="${bill.paymentMode === mode}">${mode === "Bank Transfer" ? "Bank" : mode}</button>`).join("")}</div>
    <div class="tender">
      <label class="tender-input"><span>${bill.paymentMode === "Cash" ? "Cash received" : bill.paymentMode === "Credit" ? "Advance paid" : "Amount paid"} <kbd>F4</kbd></span><input id="received" data-bill="paidAmount" type="number" min="0" step="0.01" inputmode="decimal" placeholder="${bill.paymentMode === "Credit" ? "0" : totals.grand > 0 ? `${moneyFmt(totals.grand, 0, 2)} (full)` : "Full amount"}" value="${escape(bill.paidAmount)}"></label>
      ${bill.paymentMode === "Cash" && totals.grand > 0 ? `<div class="tender-chips">${cashSuggestions(totals.grand).map(value => `<button class="chip" data-tender="${value}">₹${moneyFmt(value, 0, 0)}</button>`).join("")}</div>` : ""}
    </div>
    <div id="pay-result">${payResultHtml(totals)}</div>
    <div id="bill-issue">${issueHtml(totals)}</div>
    <div class="cart-actions"><button class="secondary" id="hold-bill" ${state.cart.length ? "" : "disabled"}>${icon("pause")}Hold <kbd>F8</kbd></button><button class="primary big" id="complete-bill" ${disabled ? "disabled" : ""}>Save Bill <kbd>F9</kbd></button></div>`;
}

/** Updates only the parts of the footer that depend on typed amounts, so the field keeps focus. */
function updateFooter(): void {
  const totals = cartTotals();
  const summary = field<HTMLDivElement>("#cart-summary"); if (summary) summary.innerHTML = summaryHtml(totals);
  const result = field<HTMLDivElement>("#pay-result"); if (result) result.innerHTML = payResultHtml(totals);
  const issue = field<HTMLDivElement>("#bill-issue"); if (issue) issue.innerHTML = issueHtml(totals);
  const save = field<HTMLButtonElement>("#complete-bill"); if (save && !save.classList.contains("is-busy")) save.disabled = !state.cart.length || billIssues(totals).length > 0;
  persistDraft();
}

function billingPage(): string {
  if (state.mode === "all") return allBillsPage();
  const recentCount = ((state.dashboard?.recent_invoices || []) as RecordData[]).length;
  return `<div class="pos-screen">
    <section class="pos-catalog">
      <div class="pos-toolbar">
        <div class="search-box">${icon("search")}<input id="bill-search" autocomplete="off" role="combobox" aria-controls="search-results" aria-expanded="${pos.searchOpen}" placeholder="Search rice or scan barcode" value="${escape(state.billingQuery)}"><kbd>F2</kbd><div class="search-results" id="search-results" role="listbox" ${pos.searchOpen ? "" : "hidden"}>${pos.searchOpen ? suggestHtml() : ""}</div></div>
        <button class="pill-button" id="open-held">${icon("pause")}Held${pos.held.length ? `<span class="badge">${pos.held.length}</span>` : ""}</button>
        <button class="pill-button" id="open-recent">${icon("clock")}Recent${recentCount ? `<span class="badge muted">${recentCount}</span>` : ""}</button>
      </div>
      <div class="tabs" role="tablist" id="product-tabs">${productTabsHtml()}</div>
      <div class="pos-grid" id="product-grid">${productGridHtml()}</div>
    </section>
    <aside class="pos-cart" aria-label="Current bill">
      <div class="cart-head"><div><h2>Bill</h2><small>${escape(state.bill.date === today() ? "Today" : state.bill.date)} · ${state.cart.length} item${state.cart.length === 1 ? "" : "s"}</small></div>${state.cart.length ? `<button class="text-button danger-text" id="clear-bill">${icon("trash")}Clear</button>` : ""}</div>
      ${customerBlockHtml()}
      <div class="cart-lines" id="cart-lines">${cartLinesHtml()}</div>
      <div class="cart-footer">${cartFooterHtml()}</div>
    </aside>
  </div>`;
}

/** "All" mode is for checking: every bill in one list, with buttons to start a new bill of either type. */
function allBillsPage(): string {
  const rows = asRows(state.dashboard?.recent_invoices);
  const body = rows.length ? `<div class="table-wrap"><table><thead><tr><th>Bill</th><th>Customer</th><th>When</th><th class="right">Total</th><th>Status</th><th></th></tr></thead><tbody>${rows.map(row => `<tr><td><b>${escape(row.invoice_no)}</b>${quickTag(row)}<small>${plural(row.item_count, "item")} · ${escape(row.payment_mode)}</small></td><td>${escape(row.customer_name)}</td><td class="nowrap">${escape(timeAgo(row.created_at))}</td><td class="right"><b>${rupees(row.grand_total)}</b></td><td>${n(row.balance_amount) > 0 ? `<span class="status due">Due ${rupees(row.balance_amount)}</span>` : `<span class="status paid">Paid</span>`}</td><td class="right nowrap">${isQuick(row) ? "" : `<button class="outline-button slim" data-print="a4" data-id="${row.id}">A4</button> `}<button class="primary slim" data-print="thermal" data-id="${row.id}">${icon("printer")}${paperKey()}"</button></td></tr>`).join("")}</tbody></table></div>` : empty("No bills yet");
  return `<div class="all-bills"><section class="panel"><div class="panel-title"><div><h2>All bills</h2><p>Read-only check of GST and Without-GST bills together. Pick a mode to enter a new bill.</p></div><div class="all-actions"><button class="primary" data-mode="gst">New GST bill</button><button class="secondary" data-mode="quick">New quick bill (no GST)</button></div></div>${body}</section></div>`;
}

// ----- modals -----
function modalHtml(): string {
  const frame = (title: string, body: string, footer: string, wide = false) => `<div class="modal-backdrop" data-close-modal="1"><div class="modal ${wide ? "wide" : ""}" role="dialog" aria-modal="true" aria-label="${escape(title)}"><div class="modal-head"><h2>${title}</h2><button class="icon-button" data-close-modal="1" aria-label="Close">×</button></div><div class="modal-body">${body}</div>${footer ? `<div class="modal-foot">${footer}</div>` : ""}</div></div>`;
  switch (pos.modal) {
    case "details": if (state.mode === "quick") return frame("More details", `<div class="form-grid two">${billInput("date", "Bill date", 'type="date"')}</div><label>Notes on bill<textarea data-bill="notes" rows="2">${escape(state.bill.notes)}</textarea></label>`, `<button class="primary" data-close-modal="1">Done</button>`); return frame("More details", `
      <div class="form-grid two">${billInput("date", "Bill date", 'type="date"')}<label class="check big-check"><input data-bill="interstate" type="checkbox" ${state.bill.interstate ? "checked" : ""}> Customer is in another state (IGST)</label></div>
      <h3 class="modal-section">Buyer GST</h3>
      <div class="form-grid two">${billInput("customerGstin", "Customer GSTIN", 'maxlength="15" placeholder="33AAAAA0000A1Z5" class="upper"')}${billInput("placeOfSupply", "Place of supply", 'placeholder="Tamil Nadu (33)"')}</div>
      ${billInput("customerAddress", "Billing address")}
      <h3 class="modal-section">Order</h3>
      <div class="form-grid three">${billInput("dueDate", "Due date", 'type="date"')}${billInput("poNumber", "P.O. number")}${billInput("poDate", "P.O. date", 'type="date"')}</div>
      <h3 class="modal-section">Dispatch</h3>
      <div class="form-grid three">${billInput("contactPerson", "Contact person")}${billInput("shippingMethod", "Shipping method", 'placeholder="Truck / Lorry"')}${billInput("vehicleNo", "Vehicle no.", 'class="upper" placeholder="TN 38 AB 1234"')}${billInput("waybillNo", "Waybill / E-Way no.")}${billInput("lrNo", "LR no.")}${billInput("deliveryNote", "Delivery note")}</div>
      <div class="form-grid two">${billInput("shippingCharge", "Shipping charge (₹)", 'type="number" min="0" step="0.01"')}${billInput("shippingGstRate", "Shipping GST %", 'type="number" min="0" max="100" step="0.01"')}</div>
      <label>Notes on invoice<textarea data-bill="notes" rows="2">${escape(state.bill.notes)}</textarea></label>`, `<button class="primary" data-close-modal="1">Done</button>`, true);
    case "saved": {
      const sale = pos.lastSale;
      if (!sale) return "";
      const invoice = sale.invoice;
      return frame(isQuick(sale.invoice) ? "Estimate saved" : "Bill saved", `<div class="saved-hero"><div class="saved-check">${icon("check")}</div><p>${isQuick(sale.invoice) ? "Estimate" : "Invoice"}</p><h3>${escape(invoice.invoice_no)}</h3><strong>${rupees(invoice.grand_total)}</strong><span>${escape(invoice.customer_name)} · ${escape(invoice.payment_mode)}</span></div>
        <div class="saved-stats">${sale.change > 0 ? `<div class="good"><span>Change to return</span><b>${rupees(sale.change)}</b></div>` : ""}<div><span>Paid</span><b>${rupees(invoice.paid_amount)}</b></div><div class="${n(invoice.balance_amount) > 0 ? "bad" : ""}"><span>Balance due</span><b>${rupees(invoice.balance_amount)}</b></div></div>`,
        `${isQuick(invoice) ? "" : `<button class="secondary" data-print="a4">${icon("expand")}A4 invoice</button>`}<button class="primary" data-print="thermal" id="print-thermal-now">${icon("printer")}Print ${paper().label} bill</button><button class="secondary" data-close-modal="1">New bill <kbd>Esc</kbd></button>`);
    }
    case "recent": {
      const rows = (state.dashboard?.recent_invoices || []) as RecordData[];
      return frame("Recent bills", rows.length ? `<div class="table-wrap"><table><thead><tr><th>Bill</th><th>Customer</th><th>Time</th><th class="right">Total</th><th>Status</th><th></th></tr></thead><tbody>${rows.map(row => `<tr><td><b>${escape(row.invoice_no)}</b>${quickTag(row)}<small>${n(row.item_count)} item${n(row.item_count) === 1 ? "" : "s"} · ${escape(row.payment_mode || "")}</small></td><td>${escape(row.customer_name)}</td><td>${escape(timeAgo(row.created_at))}</td><td class="right"><b>${rupees(row.grand_total)}</b></td><td>${n(row.balance_amount) > 0 ? `<span class="status due">Due ${rupees(row.balance_amount)}</span>` : `<span class="status paid">Paid</span>`}</td><td class="right nowrap">${isQuick(row) ? "" : `<button class="outline-button slim" data-print="a4" data-id="${row.id}">A4</button> `}<button class="primary slim" data-print="thermal" data-id="${row.id}">${icon("printer")}${paperKey()}"</button></td></tr>`).join("")}</tbody></table></div>` : empty("No bills yet"), `<button class="secondary" data-page="reports">Open reports</button>`, true);
    }
    case "calc": return frame("Calculator", calcBodyHtml(), `<button class="secondary" data-calc-act="clear">Clear</button><button class="secondary" data-calc-act="add">+ Add row</button><button class="primary" data-calc-act="print">${icon("printer")}Print slip</button>`, true);
    case "held": return frame("Held bills", pos.held.length ? `<div class="held-list">${pos.held.map(held => `<div class="held-row"><span class="avatar-sm">${escape(initials(held.label))}</span><div><b>${escape(held.label)}</b><small>${held.lines.length} item${held.lines.length === 1 ? "" : "s"} · held ${escape(timeAgo(held.savedAt))}</small></div><strong>${rupees(held.total)}</strong><button class="primary slim" data-resume-held="${held.id}">Resume</button><button class="icon-button danger" data-delete-held="${held.id}" aria-label="Delete held bill">×</button></div>`).join("")}</div>` : empty("No held bills", "<p>Use Hold (F8) to park a bill and serve the next customer.</p>"), "");
    default: return "";
  }
}

function openModal(modal: typeof pos.modal): void {
  pos.modal = modal;
  draw();
  window.setTimeout(() => (field<HTMLElement>("#print-thermal-now") || field<HTMLElement>(".modal input, .modal .primary"))?.focus(), 0);
}
function closeModal(): void {
  const wasSaved = pos.modal === "saved";
  pos.modal = "";
  draw();
  if (wasSaved || state.page === "billing") field<HTMLInputElement>("#bill-search")?.focus();
}

// ----- actions -----
function addProduct(id: number, quantity = 1, focusSearch = false): void {
  const product = state.products.find(item => item.id === id);
  if (!product) return;
  const stock = n(product.stock_qty);
  if (stock <= 0) return toast(`${product.name} is out of stock`, "error");
  const existing = state.cart.find(item => item.product.id === id);
  const current = existing?.quantity || 0;
  let qty = round2(quantity);
  if (qty <= 0) return toast("Enter a quantity greater than zero", "error");
  if (current + qty > stock) {
    qty = round2(stock - current);
    if (qty <= 0) return toast(`All ${number(stock)} ${product.unit} of ${product.name} are already in the bill`, "error");
    toast(`Only ${number(stock)} ${product.unit} in stock — added ${number(qty)}`, "info");
  }
  if (existing) existing.quantity = round2(current + qty); else state.cart.push({ product, quantity: qty, discountPercent: 0, description: "" });
  if (focusSearch) state.billingQuery = "";
  draw();
  const rows = document.querySelectorAll(".cart-row");
  const index = state.cart.findIndex(line => line.product.id === id);
  rows[index]?.scrollIntoView({ block: "nearest" });
  rows[index]?.classList.add("flash");
  const qtyInput = field<HTMLInputElement>(`[data-qty="${index}"]`);
  if (productKind(product) === "loose" && !existing && qtyInput) { qtyInput.focus(); qtyInput.select(); return; }
  if (focusSearch) field<HTMLInputElement>("#bill-search")?.focus();
}

function addFromSearch(): void {
  const text = (field<HTMLInputElement>("#bill-search")?.value || "").trim();
  if (!text) return toast("Type or scan a product first", "info");
  const exact = state.products.find(product => product.barcode && product.barcode === text);
  const match = exact || matchingProducts(text)[0];
  if (match) addProduct(match.id, 1, true); else toast(`No product matches “${text}”`, "error");
}

function selectCustomer(id: string): void {
  const bill = state.bill;
  bill.customerId = id;
  const selected = state.customers.find(customer => String(customer.id) === id);
  bill.customerName = selected?.name || "";
  bill.customerPhone = selected?.phone || "";
  bill.customerGstin = selected?.gstin || "";
  bill.customerAddress = selected?.address || "";
  bill.placeOfSupply = selected?.state || "";
  const homeState = String(state.settings?.state || "").trim().toLowerCase();
  if (selected?.state && homeState) bill.interstate = selected.state.trim().toLowerCase() !== homeState;
  pos.customerResults = false;
  draw();
}

function resetBill(): void {
  state.cart = [];
  state.bill = freshBill();
  state.cardQty = {};
  persistDraft();
}

function holdBill(): void {
  if (!state.cart.length) return toast("Nothing to hold", "info");
  const label = state.bill.customerName.trim() || "Walk-in customer";
  pos.held.unshift({ id: `${Date.now()}`, savedAt: new Date().toISOString(), label, total: cartTotals().grand, bill: { ...state.bill }, lines: toHeldLines() });
  writeJson(HELD_KEY, pos.held);
  resetBill();
  toast(`Bill for ${label} held`, "info");
  draw();
  field<HTMLInputElement>("#bill-search")?.focus();
}

function resumeHeld(id: string): void {
  const held = pos.held.find(item => item.id === id);
  if (!held) return;
  pos.held = pos.held.filter(item => item.id !== id);
  if (state.cart.length) {
    const label = state.bill.customerName.trim() || "Walk-in customer";
    pos.held.unshift({ id: `${Date.now()}`, savedAt: new Date().toISOString(), label, total: cartTotals().grand, bill: { ...state.bill }, lines: toHeldLines() });
  }
  writeJson(HELD_KEY, pos.held);
  state.cart = fromHeldLines(held.lines);
  state.bill = { ...freshBill(), ...held.bill, date: today() };
  const missing = held.lines.length - state.cart.length;
  pos.modal = "";
  toast(missing > 0 ? `Resumed — ${missing} item(s) no longer exist` : `Resumed bill for ${held.label}`, missing > 0 ? "error" : "info");
  draw();
}

/** Bag lines print their weight, e.g. "2 bags × 25 kg = 50 kg", plus any note typed by the cashier. */
function invoiceNote(item: CartItem): string {
  const typed = item.autoDesc ? "" : item.description.trim();
  const weight = productKind(item.product) === "bag" && bagSize(item.product) ? weightText(item.product, item.quantity) : "";
  return [weight, typed].filter(Boolean).join(" · ");
}

async function saveInvoice(button: HTMLButtonElement): Promise<void> {
  if (state.mode === "all") return toast("Switch to Sales or Q.Sales to enter a bill", "error");
  if (!state.cart.length) return;
  const totals = cartTotals();
  const issues = billIssues(totals);
  if (issues.length) return toast(issues[0], "error");
  const bill = state.bill;
  // Cash over-tender: record the bill as fully paid; the difference is change.
  const paidAmount = totals.receivedBlank || (bill.paymentMode === "Cash" && totals.received >= totals.grand) ? null : String(totals.received);
  await busy(button, async () => {
    const invoice = await post<Invoice>("/invoices", {
      bill_type: state.mode === "quick" ? "quick" : "gst",
      customer_id: bill.customerId || null, customer_name: bill.customerName.trim(), customer_phone: bill.customerPhone,
      customer_gstin: bill.customerGstin.trim().toUpperCase().replace(/\s/g, ""), customer_address: bill.customerAddress, save_customer_to_directory: bill.saveCustomer,
      invoice_date: bill.date, due_date: bill.dueDate, po_number: bill.poNumber, po_date: bill.poDate,
      contact_person: bill.contactPerson, place_of_supply: bill.placeOfSupply, waybill_no: bill.waybillNo, lr_no: bill.lrNo,
      delivery_note: bill.deliveryNote, vehicle_no: bill.vehicleNo.toUpperCase(), shipping_method: bill.shippingMethod,
      shipping_charge: bill.shippingCharge, shipping_gst_rate: bill.shippingGstRate, payment_mode: bill.paymentMode,
      paid_amount: paidAmount, is_interstate: bill.interstate, notes: bill.notes,
      items: state.cart.map(item => ({ product_id: item.product.id, quantity: item.quantity, discount_percent: item.discountPercent, description: invoiceNote(item), unit_price: item.rateOverride ?? null })),
    });
    state.invoice = invoice;
    pos.lastSale = { invoice, change: totals.change };
    resetBill();
    await Promise.all([loadLookups(), api<RecordData>(withMode("/dashboard")).then(data => { state.dashboard = data; })]).catch(() => undefined);
    openModal("saved");
  }, "Could not save the bill");
}

/** Billing click handling. Returns true when the click was handled. */
function billingClick(target: HTMLElement): boolean {
  const data = target.dataset;
  if (data.closeModal) { closeModal(); return true; }
  if (data.suggest) { addSuggested(n(data.suggest)); return true; }
  if (data.addCard) { addProduct(n(data.addCard), 1); return true; }
  if (data.cartStep) {
    const index = n(data.cartStep), line = state.cart[index];
    if (!line) return true;
    const next = round2(line.quantity + n(data.delta));
    if (next <= 0) state.cart.splice(index, 1);
    else if (next > n(line.product.stock_qty)) toast(`Only ${qtyText(line.product, n(line.product.stock_qty))} in stock`, "error");
    else line.quantity = next;
    draw(); return true;
  }
  if (data.removeCart) { state.cart.splice(n(data.removeCart), 1); draw(); return true; }
  if (data.noteToggle) {
    const line = state.cart[n(data.noteToggle)];
    if (!line) return true;
    const open = Boolean(line.showNote) || line.rateOverride !== undefined || line.discountPercent > 0 || Boolean(line.description && !line.autoDesc);
    line.showNote = !open;
    draw();
    if (line.showNote) field<HTMLInputElement>(`[data-rate="${data.noteToggle}"]`)?.select();
    return true;
  }
  if (data.payMode) {
    // Amounts typed for another mode (e.g. cash tendered) do not carry over.
    if (state.bill.paymentMode !== data.payMode) state.bill.paidAmount = "";
    state.bill.paymentMode = data.payMode;
    draw(); return true;
  }
  if (data.tender) { state.bill.paidAmount = String(n(data.tender)); draw(); return true; }
  if (data.productTab) { state.productTab = data.productTab as typeof state.productTab; draw(); return true; }
  if (data.pickCustomer) { selectCustomer(data.pickCustomer); field<HTMLInputElement>("#bill-search")?.focus(); return true; }
  if (data.resumeHeld) { resumeHeld(data.resumeHeld); return true; }
  if (data.deleteHeld) { pos.held = pos.held.filter(item => item.id !== data.deleteHeld); writeJson(HELD_KEY, pos.held); draw(); return true; }
  switch (target.id) {
    case "complete-bill": void saveInvoice(target as HTMLButtonElement); return true;
    case "hold-bill": holdBill(); return true;
    case "clear-bill": if (window.confirm("Clear all items and customer details from this bill?")) { resetBill(); draw(); } return true;
    case "clear-customer": selectCustomer(""); field<HTMLInputElement>("#cust-input")?.focus(); return true;
    case "open-details": openModal("details"); return true;
    case "open-held": openModal("held"); return true;
    case "open-recent":
      openModal("recent");
      void api<RecordData>(withMode("/dashboard")).then(data => { state.dashboard = data; if (pos.modal === "recent") draw(); }).catch(() => undefined);
      return true;
  }
  return false;
}

function billingInput(target: HTMLInputElement): boolean {
  const data = target.dataset;
  if (data.bill && target.type !== "checkbox") {
    (state.bill as Record<string, unknown>)[data.bill] = target.value;
    if (["shippingCharge", "shippingGstRate", "paidAmount", "customerGstin"].includes(data.bill)) updateFooter(); else persistDraft();
    return true;
  }
  if (data.desc) { const line = state.cart[n(data.desc)]; if (line) { line.description = target.value; line.autoDesc = false; } persistDraft(); return true; }
  if (target.id === "bill-search") { state.billingQuery = target.value; pos.searchOpen = Boolean(target.value.trim()); pos.pick = pos.searchOpen ? 0 : -1; refreshGrid(); return true; }
  if (target.id === "cust-input") {
    state.bill.customerName = target.value;
    state.bill.customerId = "";
    pos.customerResults = true;
    const results = field<HTMLDivElement>("#cust-results");
    if (results) { results.innerHTML = customerResultsHtml(); results.hidden = !target.value.trim(); }
    updateFooter();
    return true;
  }
  return false;
}

function billingChange(target: HTMLInputElement): boolean {
  const data = target.dataset;
  if (data.bill === "saveCustomer") { state.bill.saveCustomer = target.checked; updateFooter(); return true; }
  if (data.bill === "interstate") { state.bill.interstate = target.checked; draw(); return true; }
  if (data.qty) {
    const line = state.cart[n(data.qty)];
    if (line) {
      const value = round2(n(target.value));
      if (value <= 0) state.cart.splice(n(data.qty), 1);
      else line.quantity = value;
    }
    draw(); return true;
  }
  if (data.rate) {
    const line = state.cart[n(data.rate)];
    if (line) { const value = Math.max(round2(n(target.value)), 0); line.rateOverride = value === n(line.product.sale_price) ? undefined : value; }
    draw(); return true;
  }
  if (data.disc) { const line = state.cart[n(data.disc)]; if (line) line.discountPercent = Math.min(Math.max(round2(n(target.value)), 0), 100); draw(); return true; }
  return false;
}

function billingKeydown(event: KeyboardEvent): boolean {
  const target = event.target as HTMLInputElement;
  if (target.id === "bill-search") {
    if (event.key === "ArrowDown") { event.preventDefault(); moveSuggest(1); return true; }
    if (event.key === "ArrowUp") { event.preventDefault(); moveSuggest(-1); return true; }
    if (event.key === "Enter") {
      event.preventDefault();
      const text = target.value.trim();
      const barcode = text && state.products.find(product => product.barcode && product.barcode === text);
      const picked = pos.searchOpen ? suggestions()[pos.pick] : undefined;
      if (barcode) addSuggested(barcode.id);
      else if (picked) addSuggested(picked.id);
      else addFromSearch();
      return true;
    }
    if (event.key === "Escape") {
      if (pos.searchOpen) { closeSuggest(); return true; }
      if (target.value) { target.value = ""; state.billingQuery = ""; refreshGrid(); return true; }
    }
    if (event.key === "Tab") closeSuggest();
  }
  if (target.id === "cust-input") {
    if (event.key === "Enter") {
      event.preventDefault();
      const first = field<HTMLButtonElement>("#cust-results .cust-option");
      if (first && !field<HTMLDivElement>("#cust-results")!.hidden) selectCustomer(first.dataset.pickCustomer!);
      else { pos.customerResults = false; draw(); }
      field<HTMLInputElement>("#bill-search")?.focus();
      return true;
    }
    if (event.key === "Escape") { pos.customerResults = false; const results = field<HTMLDivElement>("#cust-results"); if (results) results.hidden = true; return true; }
  }
  if (target.dataset.qty !== undefined && event.key === "Enter") { event.preventDefault(); target.blur(); field<HTMLInputElement>("#bill-search")?.focus(); return true; }
  if (target.id === "received" && event.key === "Enter") { event.preventDefault(); const save = field<HTMLButtonElement>("#complete-bill"); if (save && !save.disabled) void saveInvoice(save); return true; }
  return false;
}

function billingShortcut(event: KeyboardEvent): void {
  if (state.page !== "billing") return;
  if (event.key === "Escape" && pos.modal) { event.preventDefault(); closeModal(); return; }
  if (pos.modal) return;
  const focus = (selector: string) => { const element = field<HTMLInputElement>(selector); element?.focus(); element?.select?.(); };
  switch (event.key) {
    case "F3": event.preventDefault(); if (selectedCustomer()) { selectCustomer(""); } focus("#cust-input"); break;
    case "F4": event.preventDefault(); focus("#received"); break;
    case "F8": event.preventDefault(); holdBill(); break;
    case "F9": { event.preventDefault(); const save = field<HTMLButtonElement>("#complete-bill"); if (save && !save.disabled) void saveInvoice(save); else toast(billIssues()[0] || "Nothing to save", "error"); break; }
  }
}

// ---------- purchase ----------
function purchaseInput(key: keyof PurchaseForm, label: string, attrs = ""): string {
  return `<label>${label}<input data-purchase="${key}" value="${escape(state.purchase[key])}" ${attrs}></label>`;
}

function allPurchasesPage(): string {
  const list = state.purchases;
  if (!list) return loadingBlock();
  const body = list.length ? `<div class="table-wrap"><table><thead><tr><th>Bill</th><th>Vendor</th><th>Date</th><th class="right">Total</th><th class="right">Paid</th></tr></thead><tbody>${list.map(row => `<tr><td><b>${escape(row.purchase_no)}</b>${quickTag(row)}</td><td>${escape(row.vendor_name)}</td><td>${escape(shortDate(row.bill_date))}</td><td class="right"><b>${rupees(row.grand_total)}</b></td><td class="right">${rupees(row.paid_amount)}</td></tr>`).join("")}</tbody></table></div>` : empty("No purchases yet");
  return `<section class="panel"><div class="panel-title"><div><h2>All purchases</h2><p>Read-only check of GST and Without-GST supplier bills. Pick a mode to enter a new one.</p></div><div class="all-actions"><button class="primary" data-mode="gst">New GST purchase</button><button class="secondary" data-mode="quick">New quick purchase (no GST)</button></div></div>${body}</section>`;
}

function purchasePage(): string {
  if (state.mode === "all") return allPurchasesPage();
  const quick = state.mode === "quick";
  const total = state.purchaseLines.reduce((sum, line) => sum + round2(line.quantity * line.unit_price * (1 + line.gst_rate / 100)), 0);
  return `<div class="two-col purchase-grid"><section class="panel"><div class="panel-title"><div><h2>${quick ? "Quick purchase entry" : "Purchase entry"}</h2><p>Stock increases when you save the supplier bill</p></div></div>
    <form id="purchase-form"><div class="form-grid two">${purchaseInput("vendorName", "Vendor name", 'required placeholder="Supplier / mill name"')}${quick ? "" : purchaseInput("vendorGstin", "Vendor GSTIN", 'maxlength="15" placeholder="33ABCDE1234F1Z5" class="upper"')}${purchaseInput("billDate", "Bill date", 'type="date" required')}${purchaseInput("paidAmount", "Paid amount", 'type="number" min="0" step="0.01"')}</div>
      <div class="add-purchase-line"><select id="purchase-product" aria-label="Product"><option value="">Select product</option>${state.products.map(product => `<option value="${product.id}">${escape(product.name)} · ${escape(product.unit)}</option>`).join("")}</select><input id="purchase-qty" type="number" min="0.01" step="0.01" placeholder="Quantity" aria-label="Quantity"><input id="purchase-rate" type="number" min="0" step="0.01" placeholder="Rate" aria-label="Purchase rate">${quick ? `<input id="purchase-gst" type="hidden" value="0">` : `<input id="purchase-gst" type="number" min="0" step="0.01" value="5" placeholder="GST %" aria-label="GST percent">`}<button type="button" id="add-purchase-line" class="secondary">Add line</button></div>
      ${state.purchaseLines.length ? `<div class="table-wrap"><table><thead><tr><th>Product</th><th>Qty</th><th>Rate</th>${quick ? "" : "<th>GST</th>"}<th class="right">Total</th><th></th></tr></thead><tbody>${state.purchaseLines.map((line, index) => `<tr><td><b>${escape(line.product.name)}</b></td><td>${number(line.quantity)} ${escape(line.product.unit)}</td><td>${rupees(line.unit_price)}</td>${quick ? "" : `<td>${number(line.gst_rate)}%</td>`}<td class="right">${rupees(line.quantity * line.unit_price * (1 + line.gst_rate / 100))}</td><td><button type="button" class="icon-button danger" data-remove-purchase="${index}" aria-label="Remove line">×</button></td></tr>`).join("")}</tbody></table></div>` : empty("No purchase lines", "<p>Select a product and add the quantity received.</p>")}
      <label>Notes<textarea data-purchase="notes" rows="2" placeholder="Optional purchase notes">${escape(state.purchase.notes)}</textarea></label><div class="submit-row"><strong>Purchase total: ${rupees(total)}</strong><button class="primary" ${state.purchaseLines.length ? "" : "disabled"}>Save purchase & update stock</button></div></form></section>
    <section class="info-card"><h2>New product?</h2><p>Create the product in Stock first, then return here to record its purchase.</p><button class="secondary" data-page="stock">Open stock</button><hr><h3>What this does</h3><p>Saving stores the supplier bill, adds each line's quantity to stock and updates the product's purchase price.</p></section></div>`;
}

function addPurchaseLine(): void {
  const product = state.products.find(item => item.id === n(field<HTMLSelectElement>("#purchase-product")?.value));
  const quantity = n(field<HTMLInputElement>("#purchase-qty")?.value);
  const unitPrice = n(field<HTMLInputElement>("#purchase-rate")?.value);
  const gstRate = n(field<HTMLInputElement>("#purchase-gst")?.value);
  if (!product) return toast("Select a product", "error");
  if (quantity <= 0) return toast("Enter a quantity greater than zero", "error");
  if (unitPrice < 0 || gstRate < 0) return toast("Rate and GST cannot be negative", "error");
  state.purchaseLines.push({ product, quantity, unit_price: unitPrice, gst_rate: gstRate });
  draw();
  field<HTMLSelectElement>("#purchase-product")?.focus();
}

// ---------- stock ----------
const searchText = (...values: unknown[]) => escape(values.map(value => String(value ?? "")).join(" ").toLowerCase());

function stockPage(): string {
  const editing = state.products.find(product => product.id === state.editingProductId);
  const p = (key: keyof Product, fallback: unknown = "") => escape(editing ? editing[key] ?? "" : fallback);
  const unit = String(editing?.unit || "kg");
  const all = state.mode === "all";
  const stockLabel = state.mode === "quick" ? "Non-GST stock" : state.mode === "all" ? "Stock (total)" : "GST stock";
  return `<div class="list-layout"><section class="panel"><div class="panel-title"><div><h2>Product catalogue</h2><p>${state.products.length} active products</p></div><input id="stock-search" class="small-search" placeholder="Search name, barcode, HSN" value="${escape(state.stockQuery)}"></div>
    <div class="table-wrap">${state.products.length ? `<table id="stock-table"><thead><tr><th>Product / barcode</th><th>HSN</th>${all ? "<th>GST stock</th><th>Non-GST</th><th>Total</th>" : "<th>Stock</th>"}<th>Reorder</th><th class="right">Purchase</th><th class="right">Sale</th><th></th></tr></thead><tbody>${state.products.map(product => `<tr data-search="${searchText(product.name, product.barcode, product.hsn)}" class="${n(product.stock_qty) <= n(product.reorder_level) ? "low-row" : ""} ${product.id === state.editingProductId ? "editing-row" : ""}"><td><b>${escape(product.name)}</b><small>${escape(product.barcode || "No barcode")}</small></td><td>${escape(product.hsn || "—")}</td>${all ? `<td>${number(product.stock_gst)} ${escape(product.unit)}</td><td>${number(product.stock_quick)} ${escape(product.unit)}</td><td><b>${number(product.stock_all)} ${escape(product.unit)}</b></td>` : `<td>${number(product.stock_qty)} ${escape(product.unit)}</td>`}<td>${number(product.reorder_level)}</td><td class="right">${rupees(product.purchase_price)}</td><td class="right">${rupees(product.sale_price)}</td><td class="right"><button class="text-button" data-edit-product="${product.id}">Edit</button><button class="text-button danger" data-delete-product="${product.id}">Delete</button></td></tr>`).join("")}</tbody></table>` : empty("No products yet", "<p>Add your first rice or by-product using the form.</p>")}</div></section>
    <section class="panel product-form"><div class="panel-title"><div><h2>${editing ? "Edit product" : "Add product"}</h2><p>${editing ? `Editing ${escape(editing.name)}` : "Barcode, GST and opening stock"}</p></div>${editing ? `<button class="text-button" id="cancel-edit-product">Cancel</button>` : ""}</div><form id="product-form"><div class="form-grid one"><label>Product name<input name="name" required placeholder="e.g. Ponni Rice 25 kg" value="${p("name")}"></label><label>Barcode<input name="barcode" placeholder="Scan / type barcode" value="${p("barcode")}"></label><label>HSN / SAC<input name="hsn" placeholder="e.g. 10063010" value="${p("hsn")}"></label><div class="form-grid two"><label>Sold as<select name="unit">${options(Array.from(new Set(["bag", "kg", "pack", "pcs", "quintal", unit])), unit)}</select></label><label>Bag size (kg)<input name="bag_size" type="number" min="0" step="0.01" placeholder="e.g. 25 — only for bags" value="${editing ? escape(n(editing.bag_size) || bagSize(editing) || "") : ""}"></label></div><div class="form-grid one"><label>${editing ? "Current" : "Opening"} ${stockLabel}<input name="stock_qty" type="number" min="0" step="0.01" value="${p("stock_qty", 0)}"${all ? ' disabled title="Switch to Sales or Q.Sales to change stock"' : ""}></label></div><div class="form-grid two"><label>Reorder level<input name="reorder_level" type="number" min="0" step="0.01" value="${p("reorder_level", 0)}"></label><label>Purchase price<input name="purchase_price" type="number" min="0" step="0.01" value="${p("purchase_price", 0)}"></label></div><label>Sale price (before GST)<input name="sale_price" required type="number" min="0" step="0.01" value="${p("sale_price")}"></label><div class="form-grid three"><label>CGST %<input name="cgst_rate" type="number" min="0" step="0.01" value="${p("cgst_rate", 2.5)}"></label><label>SGST %<input name="sgst_rate" type="number" min="0" step="0.01" value="${p("sgst_rate", 2.5)}"></label><label>IGST %<input name="igst_rate" type="number" min="0" step="0.01" value="${p("igst_rate", 5)}"></label></div></div><button class="primary wide">${editing ? "Save changes" : "Add product"}</button></form></section>
    <section class="panel transfer-form"><div class="panel-title"><div><h2>Transfer stock</h2><p>Move quantity between GST and Non-GST stock</p></div></div><form id="transfer-form"><div class="form-grid one"><label>Product<select name="product_id" required><option value="">Select product</option>${state.products.map(product => `<option value="${product.id}">${escape(product.name)} · GST ${number(product.stock_gst)} / Non-GST ${number(product.stock_quick)} ${escape(product.unit)}</option>`).join("")}</select></label><div class="form-grid two"><label>Direction<select name="direction"><option value="gst_to_quick">GST → Non-GST</option><option value="quick_to_gst">Non-GST → GST</option></select></label><label>Quantity<input name="quantity" type="number" min="0.01" step="0.01" required></label></div></div><button class="secondary wide">Transfer</button></form></section></div>`;
}

// ---------- customers ----------
function customersPage(): string {
  const editing = state.customers.find(customer => customer.id === state.editingCustomerId);
  const c = (key: keyof Customer, fallback: unknown = "") => escape(editing ? editing[key] ?? "" : fallback);
  return `<div class="list-layout"><section class="panel"><div class="panel-title"><div><h2>Customer directory</h2><p>${state.customers.length} customers</p></div><input id="customer-search" class="small-search" placeholder="Search name, phone, GSTIN" value="${escape(state.customerQuery)}"></div><div class="table-wrap">${state.customers.length ? `<table id="customer-table"><thead><tr><th>Customer</th><th>Phone</th><th>GSTIN</th><th>State</th><th class="right">Credit limit</th><th class="right">Outstanding</th><th></th></tr></thead><tbody>${state.customers.map(customer => `<tr data-search="${searchText(customer.name, customer.code, customer.phone, customer.gstin, customer.state)}" class="${customer.id === state.editingCustomerId ? "editing-row" : ""}"><td><b>${escape(customer.name)}</b><small>${escape(customer.code)}</small></td><td>${escape(customer.phone || "—")}</td><td>${escape(customer.gstin || "—")}</td><td>${escape(customer.state || "—")}</td><td class="right">${n(customer.credit_limit) ? rupees(customer.credit_limit) : "—"}</td><td class="right ${n(customer.outstanding) ? "due" : ""}">${rupees(customer.outstanding)}</td><td class="right"><button class="text-button" data-edit-customer="${customer.id}">Edit</button></td></tr>`).join("")}</tbody></table>` : empty("No customers yet", "<p>Add a customer with the form, or they are saved automatically when billing.</p>")}</div></section>
    <section class="panel customer-form"><div class="panel-title"><div><h2>${editing ? "Edit customer" : "Add customer"}</h2><p>${editing ? escape(editing.code) : "Keep GST data ready for B2B invoices"}</p></div>${editing ? `<button class="text-button" id="cancel-edit-customer">Cancel</button>` : ""}</div><form id="customer-form"><div class="form-grid one"><label>Customer / company name<input name="name" required value="${c("name")}"></label><label>Mobile number<input name="phone" inputmode="tel" value="${c("phone")}"></label><label>GSTIN<input name="gstin" maxlength="15" class="upper" placeholder="Optional for B2C" value="${c("gstin")}"></label><label>Address<textarea name="address" rows="2">${c("address")}</textarea></label><label>State<input name="state" value="${c("state", state.settings?.state || "Tamil Nadu")}"></label><label>Credit limit <small>(0 = no limit)</small><input name="credit_limit" type="number" min="0" step="0.01" value="${c("credit_limit", 0)}"></label></div><button class="primary wide">${editing ? "Save changes" : "Add customer"}</button></form></section></div>`;
}

function applyTableFilter(tableId: string, query: string): void {
  const text = query.trim().toLowerCase();
  document.querySelectorAll<HTMLTableRowElement>(`#${tableId} tbody tr`).forEach(row => { row.hidden = Boolean(text) && !(row.dataset.search || "").includes(text); });
}

// ---------- payments ----------
function paymentsPage(): string {
  const payments = state.payments;
  const dueCustomers = state.customers.filter(customer => n(customer.outstanding) > 0);
  return `<div class="list-layout" ${dueCustomers.length ? "" : 'style="grid-template-columns: minmax(0, 1fr)"'}><section class="panel"><div class="panel-title"><div><h2>Payment history</h2><p>Collections and bill payments</p></div></div>${!payments ? loadingBlock() : payments.length ? `<div class="table-wrap"><table><thead><tr><th>Date</th><th>Customer</th><th>Mode</th><th>Reference</th><th class="right">Amount</th></tr></thead><tbody>${payments.map(payment => `<tr><td>${escape(payment.payment_date)}</td><td><b>${escape(payment.customer_name)}</b><small>${escape(payment.notes || "")}</small></td><td>${escape(payment.payment_mode)}</td><td>${escape(payment.reference_no || "—")}</td><td class="right"><b>${rupees(payment.amount)}</b></td></tr>`).join("")}</tbody></table></div>` : empty("No payments recorded yet")}</section>
  ${dueCustomers.length ? `<section class="panel customer-form"><div class="panel-title"><div><h2>Record payment</h2><p>Reduces the customer's outstanding balance</p></div></div><form id="payment-form"><div class="form-grid one"><label>Customer<select name="customer_id" id="payment-customer" required><option value="">Select customer</option>${dueCustomers.map(customer => `<option value="${customer.id}">${escape(customer.name)} · Due ${rupees(customer.outstanding)}</option>`).join("")}</select></label><label>Payment date<input name="payment_date" type="date" value="${today()}" required></label><label>Amount<input name="amount" id="payment-amount" required type="number" min="0.01" step="0.01"></label><label>Payment mode<select name="payment_mode">${options(["Cash", "UPI", "Bank Transfer", "Card"], "Cash")}</select></label><label>Reference no.<input name="reference_no" placeholder="UPI / bank ref"></label><label>Notes<textarea name="notes" rows="2"></textarea></label></div><button class="primary wide">Record payment</button></form></section>` : ""}</div>`;
}

// ---------- reports ----------
function reportsPage(): string {
  const report = state.report;
  const filter = `<section class="panel report-filter"><form id="report-form"><label>From<input id="report-from" type="date" value="${state.reportFrom}" required></label><label>To<input id="report-to" type="date" value="${state.reportTo}" required></label><button class="secondary">Apply</button><button type="button" class="text-button" data-range="today">Today</button><button type="button" class="text-button" data-range="month">This month</button><span class="spacer"></span><button type="button" id="export-report" class="secondary" ${(report?.invoices as RecordData[] | undefined)?.length ? "" : "disabled"}>Export sales CSV</button></form></section>`;
  if (!report) return filter + loadingBlock();
  const gstRows = (report.gst || []) as RecordData[];
  const invoiceRows = (report.invoices || []) as RecordData[];
  const sales = (report.sales || {}) as RecordData, purchases = (report.purchases || {}) as RecordData, payments = (report.payments || {}) as RecordData, receivable = (report.receivable || {}) as RecordData;
  const byType = asRows(report.by_type);
  const typeRow = (type: string, label: string) => { const found = byType.find(row => row.bill_type === type); return `<span><b>${label}</b> ${rupees(found?.total ?? 0)} · ${plural(found?.invoices ?? 0, "bill")}</span>`; };
  const typeStrip = state.mode === "all" ? `<section class="panel type-strip">${typeRow("gst", "Sales")}${typeRow("quick", "Q.Sales")}</section>` : "";
  return `${filter}${typeStrip}
    <div class="stats-grid report-stats">${state.mode === "quick" ? stat("Sales", rupees(sales.total), `${n(sales.invoices)} quick bills · no GST`, "teal") : stat("Taxable sales", rupees(sales.taxable), `${n(sales.invoices)} invoices · ${rupees(sales.total)} incl. GST`, "teal")}${state.mode === "quick" ? "" : stat("GST collected", rupees(sales.gst), "CGST + SGST + IGST", "blue")}${stat("Purchases", rupees(purchases.total), `${n(purchases.bills)} supplier bills`, "orange")}${stat("Receivable now", rupees(receivable.total), `Collected in period: ${rupees(payments.total)}`, "red")}</div>
    <div class="two-col report-cols"><section class="panel"><div class="panel-title"><div><h2>GST summary by HSN</h2><p>Item sales in the selected period</p></div></div>${gstRows.length ? `<div class="table-wrap"><table><thead><tr><th>HSN</th><th class="right">Taxable</th><th class="right">CGST</th><th class="right">SGST</th><th class="right">IGST</th></tr></thead><tbody>${gstRows.map(row => `<tr><td>${escape(row.hsn || "—")}</td><td class="right">${rupees(row.taxable_value)}</td><td class="right">${rupees(row.cgst)}</td><td class="right">${rupees(row.sgst)}</td><td class="right">${rupees(row.igst)}</td></tr>`).join("")}</tbody></table></div>` : empty(state.mode === "quick" ? "Without-GST bills carry no GST" : "No GST sales in this period")}</section>
    <section class="panel"><div class="panel-title"><div><h2>Sales register</h2><p>${invoiceRows.length} invoice${invoiceRows.length === 1 ? "" : "s"} in the period</p></div></div>${invoiceRows.length ? `<div class="table-wrap short"><table><thead><tr><th>Invoice</th><th>Customer</th><th class="right">Total</th><th></th></tr></thead><tbody>${invoiceRows.map(row => `<tr><td><b>${escape(row.invoice_no)}</b>${quickTag(row)}<small>${escape(row.invoice_date)}</small></td><td>${escape(row.customer_name)}</td><td class="right">${rupees(row.grand_total)}</td><td class="right nowrap">${isQuick(row) ? "" : `<button class="text-button" data-print="a4" data-id="${row.id}">A4</button> · `}<button class="text-button" data-print="thermal" data-id="${row.id}">${paperKey()}"</button></td></tr>`).join("")}</tbody></table></div>` : empty("No invoices in this period")}</section></div>`;
}

async function exportSalesCsv(): Promise<void> {
  const rows = (state.report?.invoices || []) as RecordData[];
  if (!rows.length) return toast("No invoices to export", "info");
  const headers = ["Invoice No", "Date", "Customer", "GSTIN", "Taxable", "CGST", "SGST", "IGST", "Grand Total"];
  const csv = [headers, ...rows.map(row => [row.invoice_no, row.invoice_date, row.customer_name, row.customer_gstin, row.subtotal, row.cgst_total, row.sgst_total, row.igst_total, row.grand_total])]
    .map(row => row.map(value => `"${String(value ?? "").replaceAll('"', '""')}"`).join(",")).join("\r\n");
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob(["\ufeff" + csv], { type: "text/csv;charset=utf-8" }));
  link.download = `sales-${state.reportFrom}-to-${state.reportTo}.csv`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  toast(`Exported ${rows.length} invoices`);
}

// ---------- backup ----------
function backupPage(): string {
  const drives = state.drives;
  return `<div class="backup-layout">
  <div class="two-col"><section class="panel"><div class="panel-title"><div><h2>Create backup</h2><p>Saved on this computer. A pen drive is optional.</p></div><button id="refresh-drives" class="text-button">Refresh drives</button></div>${!drives ? loadingBlock() : `<form id="backup-form"><label>Save to<select id="backup-drive" required>${drives.map(drive => `<option value="${escape(drive.path)}">${escape(drive.label)} — ${escape(drive.path)}</option>`).join("")}</select></label><label>Backup password<input id="backup-password" required type="password" minlength="8" autocomplete="new-password" placeholder="At least 8 characters"></label><label>Confirm password<input id="backup-confirm" required type="password" minlength="8" autocomplete="new-password"></label><button class="primary wide">Create encrypted backup</button></form>`}</section>
  <section class="panel"><div class="panel-title"><div><h2>Restore backup</h2><p>Replaces current data after making a safety copy.</p></div></div><form id="restore-form"><label>Backup file path<input id="restore-file" required list="local-backups" placeholder="Pick a saved backup or paste a path"><datalist id="local-backups">${state.localBackups.map(file => `<option value="${escape(file.path)}">${escape(file.name)}</option>`).join("")}</datalist></label><label>Backup password<input id="restore-password" required type="password" autocomplete="current-password"></label><button class="danger-button wide">Restore encrypted backup</button></form><p class="notice">Restore only when no billing is in progress.</p></section></div></div>`;
}

// ---------- license ----------
// Renewal: the admin enters the admin password and a new expiry date. No license file.
const renewForm = (primary: boolean) => `<form id="license-form" class="license-form">
  <label>Admin password<input name="password" type="password" autocomplete="off" required></label>
  <label>New expiry date<input name="expires" type="date" min="${today()}" required></label>
  <button class="${primary ? "primary" : "secondary"}">Renew license</button></form>`;

function licenseGate(): string {
  return `<div class="panel connection-error"><div class="error-icon">!</div><h2>License required</h2><p>${escape(state.licenseBlocked)}</p>${renewForm(true)}<div class="license-actions"><button class="secondary" id="license-retry">Try again</button></div></div>`;
}

const adminPasswordForm = () => `<form id="admin-password-form" class="license-form"><label>Current password<input name="current" type="password" autocomplete="current-password" required></label><label>New password<input name="new" type="password" minlength="6" autocomplete="new-password" required></label><label>Repeat new password<input name="repeat" type="password" minlength="6" autocomplete="new-password" required></label><button class="primary">Change password</button></form>`;

function licenseCard(): string {
  const license = state.license;
  if (!license) return "";
  const expiry = String(license.expires || "");
  // A license is valid through the whole expiry day in GMT, so it really ends at 00:00 GMT the next day.
  const endsAt = expiry ? new Date(new Date(`${expiry}T00:00:00Z`).getTime() + 86_400_000) : undefined;
  const shown = endsAt ? endsAt.toLocaleString("en-IN", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Asia/Kolkata" }).replace(/\b(am|pm)\b/, m => m.toUpperCase()) + " IST" : "";
  const msLeft = endsAt ? endsAt.getTime() - Date.now() : NaN;
  const days = Math.floor(Math.abs(msLeft) / 86_400_000), hours = Math.floor(Math.abs(msLeft) % 86_400_000 / 3_600_000);
  const span = `${days ? `${days} day${days === 1 ? "" : "s"} ` : ""}${hours} hr`;
  const remaining = Number.isNaN(msLeft) ? "" : msLeft < 0 ? `expired ${span} ago` : `${span} left`;
  const summary = !expiry && license.required === false ? "No expiry date set. Use Renew license to set one."
    : license.valid || license.required === false ? `Expires <b>${escape(shown)}</b> — <b>${remaining}</b>.${license.required === false || license.clock_verified ? "" : " Clock not yet checked online — connect to the internet."}`
    : escape(license.reason);
  return `<hr><h3>License</h3><p>${summary}</p><button type="button" class="secondary" id="toggle-license">${state.licenseOpen ? "Close" : "Renew license"}</button>${state.licenseOpen ? renewForm(true) : ""}<h3>Admin password</h3><button type="button" class="secondary" id="toggle-admin-pw">${state.adminPwOpen ? "Close" : "Change admin password"}</button>${state.adminPwOpen ? adminPasswordForm() : ""}`;
}

// The POS opens only after the service confirms a valid license.
async function checkLicense(): Promise<void> {
  try {
    const status = await api<RecordData>("/license");
    state.licenseBlocked = status.valid ? "" : String(status.reason);
  } catch (error) {
    state.licenseBlocked = errorText(error, "Cannot check the license");
  }
  draw();
  if (!state.licenseBlocked) void loadPage();
}

async function renewLicense(form: HTMLFormElement, button: HTMLButtonElement | null): Promise<void> {
  return busy(button, async () => {
    state.license = await post<RecordData>("/license/renew", formData(form));
    toast(`License renewed until ${state.license.expires}`);
    state.licenseOpen = false;
    state.licenseBlocked = "";
    draw();
    void loadPage();
  }, "Could not renew the license");
}

// ---------- settings ----------
function settingsPage(): string {
  const settings = state.settings;
  if (!settings) return loadingBlock();
  const s = (key: string) => escape(settings[key]);
  return `<div class="settings-wrap"><div class="settings-main"><section class="panel settings-form"><div class="panel-title"><div><h2>Business profile</h2><p>Printed on GST invoices and bills</p></div></div><form id="settings-form"><div class="form-grid two"><label>Business name<input name="business_name" required value="${s("business_name")}"></label><label>Tagline <small>(under the logo)</small><input name="tagline" placeholder="QUALITY RICE & AGRO PRODUCTS" value="${s("tagline")}"></label></div><div class="form-grid three"><label>Phone<input name="phone" value="${s("phone")}"></label><label>Email<input name="email" type="email" placeholder="billing@ricemill.in" value="${s("email")}"></label><label>Website<input name="website" placeholder="ricemill.in" value="${s("website")}"></label></div><label>Address<textarea name="address" rows="2">${s("address")}</textarea></label><div class="form-grid three"><label>GSTIN<input name="gstin" maxlength="15" class="upper" value="${s("gstin")}"></label><label>State<input name="state" value="${s("state")}"></label><label>State code<input name="state_code" value="${s("state_code")}"></label></div><div class="form-grid two"><label>Financial year<input name="fiscal_year" value="${s("fiscal_year")}"></label><label>Invoice prefix<input name="invoice_prefix" required maxlength="10" pattern="[A-Za-z0-9]+" class="upper" value="${s("invoice_prefix")}"></label></div><label>Default invoice note / terms<textarea name="invoice_terms" rows="2" placeholder="Printed at the bottom of A4 invoices">${s("invoice_terms")}</textarea></label><button class="primary">Save business profile</button></form></section><section class="panel settings-form"><div class="panel-title"><div><h2>Shop logo</h2><p>Printed at the top centre of every 4-inch bill. A simple black-and-white picture works best.</p></div></div>${logoBlock(settings)}</section><section class="panel settings-form"><div class="panel-title"><div><h2>Printers</h2><p>Bills print straight to the printer chosen here. Choose “Show print dialog” to pick a printer each time.</p></div></div>${printerForm(settings)}</section></div><section class="info-card"><h3>Data location</h3><p>On Windows, data is stored under <code>%LOCALAPPDATA%\\RajamaniRiceMillPOS</code>. Use Backup &amp; Restore rather than copying the live database files.</p><hr><h3>Shortcuts</h3><p><kbd>F2</kbd> new bill / focus search · <kbd>Enter</kbd> in search adds the item · <kbd>Ctrl</kbd>+<kbd>Enter</kbd> saves the invoice</p>${licenseCard()}</section></div>`;
}

function logoBlock(settings: RecordData): string {
  const logo = String(settings.logo || "");
  return `<div class="logo-row">${logo ? `<img class="logo-preview" src="${escape(logo)}" alt="Shop logo">` : `<div class="logo-preview empty">No logo yet</div>`}<div class="logo-actions"><label class="secondary file-button">${logo ? "Change logo" : "Choose logo"}<input id="logo-file" type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/bmp" hidden></label>${logo ? `<button type="button" class="text-button danger-text" id="logo-remove">Remove</button>` : ""}</div></div>`;
}

function printerForm(settings: RecordData): string {
  const printers = state.printers;
  const usb = state.usbPrinters;
  if (!printers || !usb) return loadingBlock();
  const option = (value: string, label: string, current: string) => `<option value="${escape(value)}"${value === current ? " selected" : ""}>${escape(label)}</option>`;
  const choice = (name: string, label: string, withUsb: boolean) => {
    const current = String(settings[name] || "");
    const usbCurrent = current.startsWith(USB_PREFIX);
    const known = usbCurrent ? usb.some(device => USB_PREFIX + device.id === current) : printers.includes(current);
    const missing = current && !known ? option(current, usbCurrent ? `USB printer ${current.slice(USB_PREFIX.length)} (not connected)` : current, current) : "";
    const windows = printers.map(printer => option(printer, printer, current)).join("");
    const direct = usb.map(device => option(USB_PREFIX + device.id, device.name, current)).join("");
    return `<label>${label}<select name="${name}"><option value="">Show print dialog</option>${missing}${withUsb && usb.length ? `<optgroup label="Direct USB — ESC/POS, no driver">${direct}</optgroup>` : ""}${windows ? `<optgroup label="Windows printers">${windows}</optgroup>` : ""}</select></label>`;
  };
  const columns = String(settings.usb_columns || paper().defaultCols);
  const margin = String(settings.usb_margin ?? "3");
  const cut = String(settings.usb_cut || "1") === "1";
  const dateFmt = String(settings.bill_date_format || "YYYY-MM-DD");
  const dateOptions = [["YYYY-MM-DD", "2026-12-22"], ["DD-MM-YYYY", "22-12-2026"], ["DD/MM/YYYY", "22/12/2026"], ["DD.MM.YYYY", "22.12.2026"], ["DD-MM-YY", "22-12-26"], ["DD MMM YYYY", "22 Dec 2026"]].map(([v, l]) => option(v, `${l}  (${v})`, dateFmt)).join("");
  const usbSelected = String(settings.thermal_printer || "").startsWith(USB_PREFIX);
  const hint = !isTauri() ? "Direct USB printing works in the desktop app only."
    : usb.length ? ""
    : "No USB receipt printer found. Connect the TVS RP 4230 by USB, switch it on and reopen this page. On Windows, bind the WinUSB driver to it once with Zadig (zadig.akeo.ie).";
  return `<form id="printer-form" class="form-grid one"><label>Thermal paper size<select name="paper_width">${["2", "3", "4"].map(k => option(k, `${PAPERS[k].label} (${k === "2" ? "58" : k === "3" ? "80" : "112"} mm)`, paperKey())).join("")}</select></label>${choice("thermal_printer", `${paper().label} bill printer`, true)}${choice("a4_printer", "A4 invoice printer", false)}${hint ? `<p class="notice">${hint}</p>` : ""}<div class="form-grid three"><label>Left margin <small>(characters)</small><input name="usb_margin" type="number" min="0" max="20" value="${escape(margin)}"></label><label>Characters per line <small>(USB bill)</small><input name="usb_columns" type="number" min="20" max="100" value="${escape(columns)}"></label><label>Paper cut after bill<select name="usb_cut"><option value="1"${cut ? " selected" : ""}>Cut</option><option value="0"${cut ? "" : " selected"}>Don't cut</option></select></label></div><label>Date format on bill<select name="bill_date_format">${dateOptions}</select></label><button class="primary">Save printers</button>${isTauri() && usb.length ? `<button type="button" class="secondary" id="usb-test"${usbSelected ? "" : " disabled"} title="Choose and save a USB printer first">Print test page</button>` : ""}</form>`;
}

// ---------- actions ----------
async function busy(button: HTMLButtonElement | null | undefined, action: () => Promise<void>, failure: string): Promise<void> {
  if (button?.disabled) return;
  const label = button?.textContent || "";
  if (button) { button.disabled = true; button.classList.add("is-busy"); button.textContent = "Please wait…"; }
  try {
    await action();
  } catch (error) {
    toast(errorText(error, failure), "error");
  } finally {
    if (button && button.isConnected) { button.disabled = false; button.classList.remove("is-busy"); button.textContent = label; }
  }
}

const formData = (form: HTMLFormElement): RecordData => Object.fromEntries(new FormData(form).entries());
const submitButton = (form: HTMLFormElement) => form.querySelector<HTMLButtonElement>("button:not([type=button])");

async function handleSubmit(form: HTMLFormElement): Promise<void> {
  const button = submitButton(form);
  switch (form.id) {
    case "product-form": return busy(button, async () => {
      const id = state.editingProductId;
      await post<Product>(id ? `/products/${id}` : "/products", { ...formData(form), mode: state.mode });
      state.editingProductId = 0;
      state.dashboard = undefined;
      await loadLookups();
      toast(id ? "Product updated" : "Product added");
      draw();
    }, "Could not save product");
    case "customer-form": return busy(button, async () => {
      const id = state.editingCustomerId;
      await post<Customer>(id ? `/customers/${id}` : "/customers", formData(form));
      state.editingCustomerId = 0;
      await loadLookups();
      toast(id ? "Customer updated" : "Customer added");
      draw();
    }, "Could not save customer");
    case "purchase-form": return busy(button, async () => {
      if (!state.purchaseLines.length) throw new Error("Add at least one purchase line");
      const purchase = state.purchase;
      await post("/purchases", {
        bill_type: state.mode === "quick" ? "quick" : "gst",
        vendor_name: purchase.vendorName, vendor_gstin: state.mode === "quick" ? "" : purchase.vendorGstin, bill_date: purchase.billDate, paid_amount: purchase.paidAmount, notes: purchase.notes,
        items: state.purchaseLines.map(line => ({ product_id: line.product.id, product_name: line.product.name, quantity: line.quantity, unit_price: line.unit_price, gst_rate: state.mode === "quick" ? 0 : line.gst_rate })),
      });
      state.purchaseLines = [];
      state.purchase = freshPurchase();
      state.dashboard = undefined;
      await loadLookups();
      toast("Purchase saved and stock updated");
      draw();
    }, "Could not save purchase");
    case "transfer-form": return busy(button, async () => {
      await post("/stock/transfer", formData(form));
      await loadLookups();
      toast("Stock transferred");
      draw();
    }, "Could not transfer stock");
    case "payment-form": return busy(button, async () => {
      await post("/payments", { ...formData(form), mode: state.mode });
      toast("Payment recorded");
      state.dashboard = undefined;
      await loadPage();
    }, "Could not record payment");
    case "report-form": {
      const from = field<HTMLInputElement>("#report-from")!.value, to = field<HTMLInputElement>("#report-to")!.value;
      if (from > to) return toast("“From” date must be on or before “To” date", "error");
      state.reportFrom = from; state.reportTo = to;
      return loadPage();
    }
    case "backup-form": {
      const password = field<HTMLInputElement>("#backup-password")!.value;
      if (password !== field<HTMLInputElement>("#backup-confirm")!.value) return toast("Backup passwords do not match", "error");
      return busy(button, async () => {
        const result = await post<RecordData>("/backup/create", { drive_path: field<HTMLSelectElement>("#backup-drive")!.value, password });
        form.reset();
        toast(`Encrypted backup created: ${result.file}`);
        void api<RecordData[]>("/backup/local").then(data => { state.localBackups = data; draw(); }).catch(() => undefined);
      }, "Could not create backup");
    }
    case "restore-form":
      if (!window.confirm("Restore will replace all current POS data with the backup. A safety copy is kept. Continue?")) return;
      return busy(button, async () => {
        await post("/backup/restore", { backup_file: field<HTMLInputElement>("#restore-file")!.value.trim(), password: field<HTMLInputElement>("#restore-password")!.value });
        form.reset();
        state.dashboard = undefined; state.settings = undefined;
        toast("Backup restored successfully");
        await loadPage();
      }, "Could not restore backup");
    case "admin-password-form": {
      const values = formData(form);
      if (values.new !== values.repeat) return toast("The new passwords do not match", "error");
      return busy(button, async () => {
        await post("/admin/password", { current: values.current, new: values.new });
        form.reset();
        toast("Admin password changed");
        state.adminPwOpen = false;
        draw();
      }, "Could not change the password");
    }
    case "license-form": return void renewLicense(form, button);
    case "printer-form": return busy(button, async () => {
      const values = formData(form);
      if (String(values.paper_width) !== paperKey()) values.usb_columns = String(PAPERS[String(values.paper_width)]?.defaultCols ?? 64); // new paper: reset characters per line
      state.settings = await post<RecordData>("/settings", values);
      toast("Printers saved");
      draw();
    }, "Could not save printers");
    case "settings-form": return busy(button, async () => {
      state.settings = await post<RecordData>("/settings", formData(form));
      toast("Business profile saved");
      draw();
    }, "Could not save settings");
  }
}

async function printById(id: number, format: "thermal" | "a4"): Promise<void> {
  if (id) return printInvoiceById(id, format);
  if (state.invoice) return printInvoice(state.invoice, format);
}

// ---------- event delegation: bound once, survives every redraw ----------
app.addEventListener("click", event => {
  const clicked = event.target as HTMLElement;
  if (clicked.classList.contains("modal-backdrop")) return closeModal();
  if (pos.searchOpen && !clicked.closest(".search-box")) closeSuggest();
  if (pos.customerResults && !clicked.closest(".cust-search")) { pos.customerResults = false; const results = field<HTMLDivElement>("#cust-results"); if (results) results.hidden = true; }
  const target = clicked.closest<HTMLElement>("button, [data-page]");
  if (!target || (target as HTMLButtonElement).disabled) return;
  const data = target.dataset;
  if (data.mode) return setMode(data.mode as Mode);
  if (data.page) return go(data.page as Page);
  if (data.print) return void printById(n(data.id), data.print as "thermal" | "a4");
  if (state.page === "billing" && billingClick(target)) return;
  if (data.removePurchase) { state.purchaseLines.splice(n(data.removePurchase), 1); return draw(); }
  if (data.deleteProduct) {
    const id = n(data.deleteProduct);
    const product = state.products.find(item => item.id === id);
    if (!window.confirm(`Delete "${product?.name || "this product"}" from the catalogue? Past bills are not affected.`)) return;
    void (async () => {
      try {
        await post(`/products/${id}/delete`, {});
        if (state.editingProductId === id) state.editingProductId = 0;
        await loadLookups();
        toast("Product deleted");
        draw();
      } catch (error) { toast(error instanceof Error ? error.message : "Could not delete product"); }
    })();
    return;
  }
  if (data.editProduct) { state.editingProductId = n(data.editProduct); draw(); return field<HTMLInputElement>("#product-form input[name=name]")?.focus(); }
  if (data.editCustomer) { state.editingCustomerId = n(data.editCustomer); draw(); return field<HTMLInputElement>("#customer-form input[name=name]")?.focus(); }
  if (data.range) { state.reportFrom = data.range === "today" ? today() : monthStart(); state.reportTo = today(); return void loadPage(); }
  switch (target.id) {
    case "toggle-manage": state.manageOpen = !state.manageOpen; return draw();
    case "add-purchase-line": return addPurchaseLine();
    case "cancel-edit-product": state.editingProductId = 0; return draw();
    case "cancel-edit-customer": state.editingCustomerId = 0; return draw();
    case "refresh-drives": state.drives = undefined; draw(); return void loadPage();
    case "export-report": return void exportSalesCsv();
    case "retry": return void loadPage();
    case "toggle-admin-pw": state.adminPwOpen = !state.adminPwOpen; return draw();
    case "toggle-license": state.licenseOpen = !state.licenseOpen; return draw();
    case "license-retry": return void checkLicense();
    case "logo-remove": return void post<RecordData>("/settings", { logo: "" }).then(data => { state.settings = data; toast("Logo removed", "info"); draw(); });
    case "usb-test": return void testUsbPrinter(target as HTMLButtonElement);
  }
});

app.addEventListener("input", event => {
  const target = event.target as HTMLInputElement;
  if (state.page === "billing" && billingInput(target)) return;
  const data = target.dataset;
  if (data.purchase) { (state.purchase as Record<string, unknown>)[data.purchase] = target.value; return; }
  switch (target.id) {
    case "stock-search": state.stockQuery = target.value; return applyTableFilter("stock-table", target.value);
    case "customer-search": state.customerQuery = target.value; return applyTableFilter("customer-table", target.value);
  }
});

app.addEventListener("change", event => {
  const target = event.target as HTMLInputElement;
  if (target.id === "logo-file") return void uploadLogo(target);
  if (state.page === "billing" && billingChange(target)) return;
  if (target.id === "payment-customer") {
    const customer = state.customers.find(item => String(item.id) === target.value);
    const amount = field<HTMLInputElement>("#payment-amount");
    if (amount && customer) { amount.max = String(customer.outstanding); if (!amount.value) amount.value = String(customer.outstanding); }
  }
});

app.addEventListener("submit", event => {
  event.preventDefault();
  void handleSubmit(event.target as HTMLFormElement);
});

// Keep the search box focused while picking from the list, and follow the mouse.
app.addEventListener("mousedown", event => { if ((event.target as HTMLElement).closest(".suggest-option, .search-results")) event.preventDefault(); });
app.addEventListener("mousemove", event => {
  const option = (event.target as HTMLElement).closest<HTMLElement>(".suggest-option");
  if (!option || n(option.dataset.index) === pos.pick) return;
  pos.pick = n(option.dataset.index);
  refreshSuggest();
});

app.addEventListener("keydown", event => {
  if (state.page === "billing") billingKeydown(event);
});

document.addEventListener("keydown", event => {
  if (state.licenseBlocked) return;
  if (event.key === "F6") { event.preventDefault(); cycleMode(); return; }
  if (event.key === "F7" && state.page === "billing") { event.preventDefault(); if (pos.modal === "calc") closeModal(); else openModal("calc"); return; }
  if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && ["1", "2", "3"].includes(event.key)) { event.preventDefault(); setMode(MODE_ORDER[Number(event.key) - 1]); return; }
  if (event.key === "F2") {
    event.preventDefault();
    if (pos.modal) closeModal();
    if (state.page !== "billing") go("billing");
    window.setTimeout(() => field<HTMLInputElement>("#bill-search")?.focus(), 0);
    return;
  }
  if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && state.page === "billing" && !pos.modal) {
    event.preventDefault();
    const button = field<HTMLButtonElement>("#complete-bill");
    if (button && !button.disabled) void saveInvoice(button);
    return;
  }
  billingShortcut(event);
});

function formatBillDate(iso: unknown): string {
  const raw = String(iso || "").trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(raw);
  if (!m) return raw;
  const [, y, mo, d] = m;
  const mon = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][Number(mo) - 1] || mo;
  switch (String(state.settings?.bill_date_format || "YYYY-MM-DD")) {
    case "DD-MM-YYYY": return `${d}-${mo}-${y}`;
    case "DD/MM/YYYY": return `${d}/${mo}/${y}`;
    case "DD.MM.YYYY": return `${d}.${mo}.${y}`;
    case "DD-MM-YY": return `${d}-${mo}-${y.slice(2)}`;
    case "DD MMM YYYY": return `${d} ${mon} ${y}`;
    default: return raw;
  }
}

function formatLongDate(iso: unknown): string {
  const raw = String(iso || "").trim();
  if (!raw) return "";
  const parsed = new Date(`${raw}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return raw;
  return new Intl.DateTimeFormat("en-US", { month: "long", day: "2-digit", year: "numeric" }).format(parsed);
}

function twoDigitsToWords(num: number): string {
  const ones = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"];
  const tens = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];
  if (num < 20) return ones[num];
  const t = Math.floor(num / 10);
  const o = num % 10;
  return o ? `${tens[t]} ${ones[o]}` : tens[t];
}

function threeDigitsToWords(num: number): string {
  const h = Math.floor(num / 100);
  const rem = num % 100;
  const head = h ? `${twoDigitsToWords(h)} Hundred` : "";
  const tail = rem ? twoDigitsToWords(rem) : "";
  return [head, tail].filter(Boolean).join(" ");
}

function amountInWords(amount: number): string {
  const whole = Math.floor(Math.max(0, amount));
  const paise = Math.round((Math.max(0, amount) - whole) * 100);
  if (whole === 0 && paise === 0) return "Zero";
  const parts: string[] = [];
  const crore = Math.floor(whole / 10000000);
  const lakh = Math.floor((whole % 10000000) / 100000);
  const thousand = Math.floor((whole % 100000) / 1000);
  const rest = whole % 1000;
  if (crore) parts.push(`${threeDigitsToWords(crore)} Crore`);
  if (lakh) parts.push(`${twoDigitsToWords(lakh)} Lakh`);
  if (thousand) parts.push(`${twoDigitsToWords(thousand)} Thousand`);
  if (rest) parts.push(threeDigitsToWords(rest));
  const rupeeWords = parts.join(" ") || "Zero";
  if (paise > 0) return `${rupeeWords} and ${twoDigitsToWords(paise)} Paise`;
  return rupeeWords;
}

async function printInvoiceById(id: number, format: "thermal" | "a4"): Promise<void> {
  if (!id) return;
  try {
    const invoice = await api<Invoice>(`/invoices/detail?id=${id}`);
    await printInvoice(invoice, format);
  } catch (error) {
    toast(errorText(error, "Could not load invoice"), "error");
  }
}

function buildA4InvoiceHtml(invoice: Invoice): string {
  const business = invoice.business || {};
  const businessName = String(business.business_name || "Rajamani Rice Mill");
  const tagline = String(business.tagline || "QUALITY RICE & AGRO PRODUCTS");
  const initial = escape(businessName.trim().charAt(0).toUpperCase() || "R");
  const interstate = Boolean(n(invoice.is_interstate)) || n(invoice.igst_total) > 0;
  const colCount = interstate ? 7 : 8;

  const iconHome = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M2 7.5 8 2.5l6 5M3.5 6.5V13.5h9V6.5"/></svg>`;
  const iconPhone = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M3.5 2.5h3l1 3-1.5 1.2a8 8 0 0 0 3.3 3.3L10.5 8.5l3 1v3a1.2 1.2 0 0 1-1.3 1.2A10.5 10.5 0 0 1 2.3 3.8 1.2 1.2 0 0 1 3.5 2.5Z"/></svg>`;
  const iconMail = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><circle cx="8" cy="8" r="2.2"/><path d="M10.2 8v1a1.6 1.6 0 0 0 3.2 0V8a5.4 5.4 0 1 0-2.1 4.3"/></svg>`;
  const iconWeb = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><circle cx="8" cy="8" r="5.5"/><path d="M2.5 8h11M8 2.5a8 8 0 0 1 0 11M8 2.5a8 8 0 0 0 0 11"/></svg>`;
  const iconUser = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><circle cx="8" cy="5.2" r="2.5"/><path d="M3.2 13.5a4.8 4.8 0 0 1 9.6 0"/></svg>`;
  const iconInfo = `<span class="info-glyph">i</span>`;

  const sellerLocation = [business.address, [business.state, business.state_code ? `(${business.state_code})` : ""].filter(Boolean).join(" ")].filter(Boolean).join(", ");
  const buyerLocation = [invoice.customer_address, invoice.customer_state].filter(Boolean).join(", ");
  const placeOfSupply = invoice.place_of_supply || invoice.customer_state || [business.state, business.state_code ? `(${business.state_code})` : ""].filter(Boolean).join(" ");

  const dispatchRows = [
    invoice.waybill_no ? `<div><span>Waybill No:</span> ${escape(invoice.waybill_no)}</div>` : "",
    invoice.lr_no ? `<div><span>LR No:</span> ${escape(invoice.lr_no)}</div>` : "",
    invoice.delivery_note ? `<div><span>Delivery Note:</span> ${escape(invoice.delivery_note)}</div>` : "",
    invoice.vehicle_no ? `<div><span>Vehicle No:</span> ${escape(invoice.vehicle_no)}</div>` : "",
    invoice.shipping_method ? `<div><span>Shipping method:</span> ${escape(invoice.shipping_method)}</div>` : "",
  ].filter(Boolean).join("");

  const slabs = new Map<number, { taxable: number; cgst: number; sgst: number; igst: number; total: number }>();
  const addToSlab = (rate: number, taxable: number, cgst: number, sgst: number, igst: number, total: number) => {
    const key = Number(rate.toFixed(2));
    const current = slabs.get(key) || { taxable: 0, cgst: 0, sgst: 0, igst: 0, total: 0 };
    current.taxable += taxable;
    current.cgst += cgst;
    current.sgst += sgst;
    current.igst += igst;
    current.total += total;
    slabs.set(key, current);
  };

  const itemRowsHtml = invoice.items.map((item, idx) => {
    const cgstRate = n(item.cgst_rate) || (n(item.taxable_value) ? (n(item.cgst_amount) / n(item.taxable_value)) * 100 : 0);
    const sgstRate = n(item.sgst_rate) || (n(item.taxable_value) ? (n(item.sgst_amount) / n(item.taxable_value)) * 100 : 0);
    const igstRate = n(item.igst_rate) || (n(item.taxable_value) ? (n(item.igst_amount) / n(item.taxable_value)) * 100 : 0);
    const slabRate = interstate ? igstRate : cgstRate + sgstRate;
    addToSlab(slabRate, n(item.taxable_value), n(item.cgst_amount), n(item.sgst_amount), n(item.igst_amount), n(item.line_total));

    const discPct = n(item.discount_percent);
    const descText = item.description ? escape(item.description) : "";
    return `<tr>
      <td class="num-col">${idx + 1}</td>
      <td class="prod-col"><strong>${escape(item.product_name)}</strong>${descText ? `<div class="item-desc">${descText}</div>` : ""}</td>
      <td class="right">${escape(item.hsn || "—")}</td>
      <td class="right"><strong>${moneyFmt(item.quantity)}</strong><div class="sub-val">${escape(item.unit || "")}</div></td>
      <td class="right"><strong>${moneyFmt(item.unit_price)}</strong>${discPct > 0 ? `<div class="sub-val">-Discount ${number(discPct)}%</div>` : ""}</td>
      ${interstate
        ? `<td class="right"><strong>${moneyFmt(item.igst_amount)}</strong><div class="sub-val">${moneyFmt(igstRate)}%</div></td>`
        : `<td class="right"><strong>${moneyFmt(item.cgst_amount)}</strong><div class="sub-val">${moneyFmt(cgstRate)}%</div></td><td class="right"><strong>${moneyFmt(item.sgst_amount)}</strong><div class="sub-val">${moneyFmt(sgstRate)}%</div></td>`}
      <td class="right"><strong>${moneyFmt(item.line_total)}</strong></td>
    </tr>`;
  }).join("");

  const shippingCharge = n(invoice.shipping_charge);
  const shippingGstRate = n(invoice.shipping_gst_rate);
  const shippingTax = n(invoice.shipping_tax);
  const shippingCgst = interstate ? 0 : shippingTax / 2;
  const shippingSgst = interstate ? 0 : shippingTax - shippingCgst;
  const shippingIgst = interstate ? shippingTax : 0;
  if (shippingCharge > 0) {
    addToSlab(shippingGstRate, shippingCharge, shippingCgst, shippingSgst, shippingIgst, shippingCharge + shippingTax);
  }
  const shippingRowHtml = shippingCharge > 0 ? `<tr>
    <td></td>
    <td class="prod-col"><strong>Shipping &amp; Packaging</strong></td>
    <td></td>
    <td></td>
    <td class="right"><strong>${moneyFmt(shippingCharge)}</strong></td>
    ${interstate
      ? `<td class="right"><strong>${moneyFmt(shippingIgst)}</strong><div class="sub-val">@${moneyFmt(shippingGstRate)}%</div></td>`
      : `<td class="right"><strong>${moneyFmt(shippingCgst)}</strong><div class="sub-val">@${moneyFmt(shippingGstRate / 2)}%</div></td><td class="right"><strong>${moneyFmt(shippingSgst)}</strong><div class="sub-val">@${moneyFmt(shippingGstRate / 2)}%</div></td>`}
    <td class="right"><strong>${moneyFmt(shippingCharge + shippingTax)}</strong></td>
  </tr>` : "";

  const spacerHeight = Math.max(24, 210 - invoice.items.length * 42);
  const spacerCells = Array.from({ length: colCount }, () => `<td>&nbsp;</td>`).join("");
  const spacerRowHtml = `<tr class="spacer-row" style="height:${spacerHeight}px">${spacerCells}</tr>`;

  const slabEntries = Array.from(slabs.entries()).sort((a, b) => a[0] - b[0]);
  const slabRowsHtml = slabEntries.map(([rate, vals]) => `<tr class="summary-sub">
    <td></td><td></td><td></td>
    <td class="right">@${number(rate)}%</td>
    <td class="right">${moneyFmt(vals.taxable)}</td>
    ${interstate
      ? `<td class="right">${moneyFmt(vals.igst)}</td>`
      : `<td class="right">${moneyFmt(vals.cgst)}</td><td class="right">${moneyFmt(vals.sgst)}</td>`}
    <td class="right">${moneyFmt(vals.total)}</td>
  </tr>`).join("");

  const itemsAndShipTaxable = n(invoice.subtotal);
  const itemsAndShipTotal = n(invoice.subtotal) + n(invoice.cgst_total) + n(invoice.sgst_total) + n(invoice.igst_total);
  const totalTax = n(invoice.cgst_total) + n(invoice.sgst_total) + n(invoice.igst_total);
  const discountTotal = n(invoice.discount_total);
  const grossTotal = n(invoice.gross_total) > 0 ? n(invoice.gross_total) : itemsAndShipTaxable + discountTotal;
  const noteText = String(invoice.notes || business.invoice_terms || "").trim();

  return `<!doctype html><html><head><meta charset="utf-8"><title>${escape(invoice.invoice_no)}</title><style>
    @page { size: A4 portrait; margin: 11mm 12mm; }
    * { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    body { margin: 0; font-family: "Inter", "Segoe UI", Arial, sans-serif; color: #1f2933; font-size: 11px; line-height: 1.42; background: #fff; }
    .page { width: 100%; max-width: 186mm; margin: 0 auto; }
    .top-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; padding-bottom: 10px; border-bottom: 2px solid #2596be; }
    .brand-block { display: flex; align-items: center; gap: 12px; }
    .brand-logo { width: 52px; height: 52px; flex: 0 0 auto; }
    .brand-title { font-size: 24px; font-weight: 500; color: #2596be; letter-spacing: 0.7px; text-transform: uppercase; line-height: 1.08; }
    .brand-tag { margin-top: 2px; font-size: 9.5px; color: #7b8a94; letter-spacing: 1px; text-transform: uppercase; }
    .inv-meta { text-align: right; }
    .copy-tag { font-size: 11.5px; color: #222; margin-bottom: 1px; }
    .inv-no { font-size: 22px; font-weight: 700; color: #2596be; letter-spacing: 0.3px; margin-bottom: 4px; }
    .meta-lines { font-size: 10.5px; color: #222; line-height: 1.5; }
    .meta-lines b { font-weight: 700; margin-right: 4px; }
    .parties { display: grid; grid-template-columns: 1.05fr 1.15fr 0.85fr; gap: 16px; padding: 11px 0 14px; }
    .party-heading { font-size: 13.5px; font-weight: 700; font-style: italic; color: #2596be; margin-bottom: 5px; }
    .party-name { font-size: 11px; color: #1f2933; margin-bottom: 3px; }
    .icon-line { display: flex; align-items: flex-start; gap: 6px; margin-bottom: 3px; color: #334155; font-size: 10.5px; }
    .icon-line svg { width: 12px; height: 12px; color: #2596be; flex: 0 0 auto; margin-top: 1.5px; }
    .info-glyph { display: inline-block; width: 12px; text-align: center; color: #2596be; font-family: Georgia, serif; font-style: italic; font-weight: 700; font-size: 12px; flex: 0 0 auto; line-height: 1.1; }
    .dispatch-col { font-size: 10.5px; color: #334155; line-height: 1.55; padding-top: 22px; }
    .dispatch-col span { color: #475569; }
    table.items { width: 100%; border-collapse: collapse; table-layout: fixed; }
    table.items thead tr { border-top: 1.5px solid #2596be; border-bottom: 1.5px solid #2596be; }
    table.items th { padding: 7px 6px; font-size: 10px; font-weight: 700; color: #2596be; text-transform: uppercase; letter-spacing: 0.3px; vertical-align: middle; text-align: left; }
    table.items th.right, table.items td.right { text-align: right; }
    table.items td { padding: 7px 6px; vertical-align: top; font-size: 10.5px; color: #1f2933; }
    table.items tbody tr:not(.spacer-row) td { border-bottom: 1px solid #e2e8f0; }
    table.items th:nth-child(even), table.items td:nth-child(even) { background: #f3f6f8; }
    table.items tbody tr.spacer-row td { padding: 0; border-bottom: none; }
    table.items tbody tr:last-child td { border-bottom: 1.5px solid #2596be; }
    table.items tfoot td { padding: 4px 6px; font-size: 10.5px; font-weight: 700; color: #1f2933; background: #fff !important; }
    table.items tfoot tr.summary-total td { padding: 6px; color: #2596be; font-size: 11px; border-bottom: 1.5px solid #2596be; }
    .num-col { font-weight: 700; text-align: center !important; }
    .prod-col strong { display: block; font-size: 11px; color: #111827; }
    .item-desc { margin-top: 2px; font-size: 9.5px; color: #4b5563; line-height: 1.35; }
    .sub-val { margin-top: 1px; font-size: 9.5px; color: #4b5563; font-weight: 400; }
    .bottom-grid { display: flex; justify-content: space-between; align-items: flex-start; gap: 24px; margin-top: 12px; }
    .bottom-left { flex: 1.25; }
    .words { font-size: 10.5px; color: #1f2933; margin-bottom: 6px; }
    .pay-status { font-size: 10px; color: #475569; margin-bottom: 10px; }
    .sig-label { font-size: 10.5px; font-weight: 700; color: #2596be; text-transform: uppercase; letter-spacing: 0.3px; }
    .sig-space { height: 48px; border-bottom: 1px dashed #cbd5e1; width: 200px; margin: 4px 0; }
    .sig-firm { font-size: 9.5px; color: #64748b; }
    .bottom-right { width: 245px; }
    .sum-row { display: flex; justify-content: space-between; align-items: baseline; padding: 2.5px 0; font-size: 10.5px; }
    .sum-label { font-weight: 700; color: #2596be; text-transform: uppercase; font-size: 10px; }
    .sum-val { font-weight: 700; color: #2596be; }
    .sum-row.muted .sum-val { color: #1f2933; }
    .sum-row.grand { margin-top: 4px; padding-top: 4px; border-top: 1px solid #e2e8f0; font-size: 11.5px; }
    .sum-row.grand .sum-label, .sum-row.grand .sum-val { font-size: 11px; color: #2596be; }
    .note-box { margin-top: 14px; font-size: 10px; color: #334155; line-height: 1.45; }
    .note-title { font-weight: 700; color: #2596be; text-transform: uppercase; margin-bottom: 2px; }
  </style></head><body>
    <div class="page">
      <div class="top-head">
        <div class="brand-block">
          <svg class="brand-logo" viewBox="0 0 64 64" aria-hidden="true">
            <polygon points="32,3 57,17.5 57,46.5 32,61 7,46.5 7,17.5" fill="#2596be"/>
            <polygon points="32,3 57,17.5 47,26 32,16" fill="#2f6690"/>
            <polygon points="57,17.5 57,46.5 47,38 47,26" fill="#1b3a5c"/>
            <polygon points="57,46.5 32,61 32,49 47,38" fill="#3ab54a"/>
            <text x="27" y="42" text-anchor="middle" fill="#ffffff" font-family="Inter, Arial, sans-serif" font-size="30" font-weight="800" font-style="italic">${initial}</text>
          </svg>
          <div>
            <div class="brand-title">${escape(businessName)}</div>
            <div class="brand-tag">${escape(tagline)}</div>
          </div>
        </div>
        <div class="inv-meta">
          <div class="copy-tag">Original for Recipient</div>
          <div class="inv-no">INVOICE ${escape(invoice.invoice_no)}</div>
          <div class="meta-lines">
            <div><b>Date</b> ${escape(formatLongDate(invoice.invoice_date))}</div>
            ${invoice.due_date ? `<div><b>Due Date</b> ${escape(formatLongDate(invoice.due_date))}</div>` : ""}
            ${invoice.po_number ? `<div><b>P.O. Number</b> ${escape(invoice.po_number)}</div>` : ""}
            ${invoice.po_date ? `<div><b>P.O. Date</b> ${escape(formatLongDate(invoice.po_date))}</div>` : ""}
          </div>
        </div>
      </div>

      <div class="parties">
        <div>
          <div class="party-heading">${escape(businessName)}</div>
          ${sellerLocation ? `<div class="icon-line">${iconHome}<span>${escape(sellerLocation)}</span></div>` : ""}
          ${business.phone ? `<div class="icon-line">${iconPhone}<span>${escape(business.phone)}</span></div>` : ""}
          ${business.email ? `<div class="icon-line">${iconMail}<span>${escape(business.email)}</span></div>` : ""}
          ${business.website ? `<div class="icon-line">${iconWeb}<span>${escape(business.website)}</span></div>` : ""}
          ${business.gstin ? `<div class="icon-line">${iconInfo}<span>GSTIN: ${escape(business.gstin)}</span></div>` : ""}
        </div>

        <div>
          <div class="party-heading">Bill to:</div>
          <div class="party-name">${escape(invoice.customer_name)}</div>
          ${buyerLocation ? `<div class="icon-line">${iconHome}<span>${escape(buyerLocation)}</span></div>` : ""}
          ${invoice.customer_phone ? `<div class="icon-line">${iconPhone}<span>${escape(invoice.customer_phone)}</span></div>` : ""}
          ${invoice.contact_person ? `<div class="icon-line">${iconUser}<span>${escape(invoice.contact_person)}</span></div>` : ""}
          ${(placeOfSupply || invoice.customer_gstin) ? `<div class="icon-line">${iconInfo}<div>${placeOfSupply ? `<div>Place of Supply: ${escape(placeOfSupply)}</div>` : ""}${invoice.customer_gstin ? `<div>GSTIN: ${escape(invoice.customer_gstin)}</div>` : ""}</div></div>` : ""}
        </div>

        <div class="dispatch-col">${dispatchRows}</div>
      </div>

      <table class="items">
        <colgroup>
          <col style="width:34px">
          <col>
          <col style="width:68px">
          <col style="width:74px">
          <col style="width:78px">
          ${interstate ? `<col style="width:78px">` : `<col style="width:68px"><col style="width:68px">`}
          <col style="width:86px">
        </colgroup>
        <thead>
          <tr>
            <th style="text-align:center">NO</th>
            <th>PRODUCT / SERVICE NAME</th>
            <th class="right">HSN/SAC</th>
            <th class="right">QTY</th>
            <th class="right">UNIT PRICE</th>
            ${interstate ? `<th class="right">IGST</th>` : `<th class="right">CGST</th><th class="right">SGST</th>`}
            <th class="right">AMOUNT</th>
          </tr>
        </thead>
        <tbody>
          ${itemRowsHtml}
          ${spacerRowHtml}
          ${shippingRowHtml}
        </tbody>
        <tfoot>
          ${slabRowsHtml}
          <tr class="summary-total">
            <td></td>
            <td style="text-align:right;padding-right:14px">TOTAL</td>
            <td></td>
            <td></td>
            <td class="right">${moneyFmt(itemsAndShipTaxable)}</td>
            ${interstate
              ? `<td class="right">${moneyFmt(invoice.igst_total)}</td>`
              : `<td class="right">${moneyFmt(invoice.cgst_total)}</td><td class="right">${moneyFmt(invoice.sgst_total)}</td>`}
            <td class="right">${moneyFmt(itemsAndShipTotal)}</td>
          </tr>
        </tfoot>
      </table>

      <div class="bottom-grid">
        <div class="bottom-left">
          <div class="words"><b>Total:</b> ₹ ${escape(amountInWords(n(invoice.grand_total)))} Only</div>
          <div class="pay-status">Payment Mode: ${escape(invoice.payment_mode)}${n(invoice.paid_amount) > 0 ? ` · Paid: ₹ ${moneyFmt(invoice.paid_amount)}` : ""}</div>
          <div class="sig-label">AUTHORIZED SIGNATORY</div>
          <div class="sig-space"></div>
          <div class="sig-firm">For ${escape(businessName)}</div>
        </div>

        <div class="bottom-right">
          <div class="sum-row"><span class="sum-label">TOTAL BEFORE TAX</span><span class="sum-val">${moneyFmt(grossTotal)}</span></div>
          ${discountTotal > 0 ? `<div class="sum-row"><span class="sum-label">DISCOUNT</span><span class="sum-val">(-) ${moneyFmt(discountTotal)}</span></div>` : ""}
          <div class="sum-row"><span class="sum-label">TOTAL TAX AMOUNT</span><span class="sum-val">${moneyFmt(totalTax)}</span></div>
          <div class="sum-row muted"><span class="sum-label">ROUNDED OFF</span><span class="sum-val">${moneyFmt(invoice.round_off)}</span></div>
          <div class="sum-row grand"><span class="sum-label">TOTAL AMOUNT</span><span class="sum-val">₹ ${moneyFmt(invoice.grand_total, 0, 2)}</span></div>
          <div class="sum-row"><span class="sum-label">AMOUNT DUE</span><span class="sum-val">₹ ${moneyFmt(invoice.balance_amount, 0, 2)}</span></div>
        </div>
      </div>

      ${noteText ? `<div class="note-box"><div class="note-title">NOTE:</div><div>${escape(noteText).replaceAll("\n", "<br>")}</div></div>` : ""}
    </div>
  </body></html>`;
}

function buildEstimateHtml(invoice: Invoice): string {
  const business = invoice.business || {};
  const rows = estimateLines(invoice).map(line => `<tr><td><b>${escape(line.name)}</b></td><td class="r">${escape(line.weight)}</td><td class="r">${escape(line.qty)}</td><td class="r">${escape(line.rate)}</td><td class="r">${escape(line.amount)}</td></tr>`).join("");
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escape(invoice.invoice_no)}</title><style>
    @page { margin: 2mm; } * { box-sizing: border-box } body { margin: 0 auto; width: 100%; max-width: ${paper().mm}mm; color: #111; font: 13px "Courier New", monospace }
    .c { text-align: center } .logo { max-width: 80%; max-height: 28mm } hr { border: 0; border-top: 1px dashed #111; margin: 6px 0 }
    .row { display: flex; justify-content: space-between; gap: 6px } table { width: 100%; border-collapse: collapse } th, td { padding: 3px 2px; text-align: left; vertical-align: top } .r { text-align: right; white-space: nowrap }
    .net { display: flex; justify-content: space-between; font-size: 18px; font-weight: bold; margin: 6px 0 }
  </style></head><body>
    <div class="c">${business.logo ? `<img class="logo" src="${escape(business.logo)}" alt="">` : ""}
    <div><b style="font-size:18px">${escape(business.business_name || "Rajamani Rice Mill")}</b></div>${business.tagline ? `<div>${escape(business.tagline)}</div>` : ""}
    <div>${escape(business.address || "")}</div>${business.phone ? `<div>Ph: ${escape(business.phone)}</div>` : ""}<b>ESTIMATE</b></div><hr>
    <div class="row"><span>No : ${escape(invoice.invoice_no)}</span><span>Date : ${escape(formatBillDate(invoice.invoice_date))}</span></div>
    <div style="text-align:right">Time : ${escape(billTime(invoice))}</div>
    <div>Party : ${escape(invoice.customer_name)}</div><hr>
    <table><thead><tr><th>Item</th><th class="r">Weight</th><th class="r">Qty</th><th class="r">Rate</th><th class="r">Amount</th></tr></thead><tbody>${rows}</tbody></table><hr>
    <div class="net"><span>Net Amt.</span><span>${money(invoice.grand_total)}</span></div>
    ${n(invoice.paid_amount) && n(invoice.balance_amount) ? `<div class="row"><span>Paid (${escape(invoice.payment_mode)})</span><span>${money(invoice.paid_amount)}</span></div><div class="row"><b>Balance due</b><b>${money(invoice.balance_amount)}</b></div>` : ""}
    <hr><div>Items : ${invoice.items.length}</div>${estimateSummary(invoice).map(text => `<div>${escape(text)}</div>`).join("")}
  </body></html>`;
}

function buildThermalInvoiceHtml(invoice: Invoice): string {
  if (isQuick(invoice)) return buildEstimateHtml(invoice);
  const business = invoice.business || {};
  const thermalRows = invoice.items.map(item => `<tr><td>${escape(item.product_name)}${n(item.discount_percent) > 0 ? `<br><small>Discount ${number(item.discount_percent)}%</small>` : ""}</td><td class="right">${number(item.quantity)}</td><td class="right">${rupees(item.unit_price)}</td><td class="right">${rupees(item.line_total)}</td></tr>`).join("");
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escape(invoice.invoice_no)}</title><style>
    @page { margin: 2mm; } * { box-sizing:border-box } body { font-family: Arial, sans-serif; color:#111; margin:0 auto; font-size:13px; width:100%; max-width:${paper().mm}mm } h1,h2,p { margin:0 } .center{text-align:center}.head{border-bottom:1px solid #111;padding-bottom:8px;margin-bottom:8px}.name{font-size:19px;font-weight:700}.meta{display:flex;justify-content:space-between;gap:8px;margin:9px 0}.box{border:1px solid #111;padding:6px;flex:1}.box p{line-height:1.45}table{width:100%;border-collapse:collapse;margin:8px 0}th,td{padding:5px 3px;vertical-align:top;text-align:left;border-bottom:1px dashed #777}th{text-transform:uppercase;font-size:11px}th.right,td.right{text-align:right}td.right{white-space:nowrap}.total{margin-left:auto;width:100%;border-top:1px solid #111;padding-top:5px}.total div{display:flex;justify-content:space-between;padding:2px 0}.grand{font-size:18px;font-weight:bold;border-top:1px solid #111;margin-top:4px;padding-top:5px}.foot{margin-top:14px;text-align:center;font-size:11px}small{color:#333}.logo{display:block;margin:0 auto 6px;max-width:60%;max-height:90px}</style></head><body>
    <div class="head center">${business.logo ? `<img class="logo" src="${escape(business.logo)}" alt="">` : ""}<div class="name">${escape(business.business_name || "Rajamani Rice Mill")}</div><p>${escape(business.address || "")} ${business.phone ? `· ${escape(business.phone)}` : ""}</p>${business.gstin && !isQuick(invoice) ? `<p>GSTIN: ${escape(business.gstin)} · State: ${escape(business.state || "")}</p>` : ""}<h2>${isQuick(invoice) ? "ESTIMATE" : "GST BILL"}</h2></div>
    <div class="meta"><div class="box"><b>${isQuick(invoice) ? "Estimate no." : "Invoice"}</b><p>${escape(invoice.invoice_no)}<br>${escape(formatBillDate(invoice.invoice_date))}<br>${escape(billTime(invoice))}</p></div><div class="box"><b>Bill to</b><p>${escape(invoice.customer_name)}${invoice.customer_phone ? `<br>${escape(invoice.customer_phone)}` : ""}${invoice.customer_gstin ? `<br>GSTIN: ${escape(invoice.customer_gstin)}` : ""}${invoice.customer_address ? `<br>${escape(invoice.customer_address)}` : ""}</p></div></div>
    <table><thead><tr><th>Item</th><th class="right">Qty</th><th class="right">Rate</th><th class="right">Amount</th></tr></thead><tbody>${thermalRows}</tbody></table>
    <div class="total"><div><span>${isQuick(invoice) ? "Sub total" : "Taxable value"}</span><span>${rupees(invoice.subtotal)}</span></div>${n(invoice.cgst_total) ? `<div><span>CGST</span><span>${rupees(invoice.cgst_total)}</span></div>` : ""}${n(invoice.sgst_total) ? `<div><span>SGST</span><span>${rupees(invoice.sgst_total)}</span></div>` : ""}${n(invoice.igst_total) ? `<div><span>IGST</span><span>${rupees(invoice.igst_total)}</span></div>` : ""}${n(invoice.discount_total) ? `<div><span>Discount</span><span>-${rupees(invoice.discount_total)}</span></div>` : ""}<div><span>Round off</span><span>${rupees(invoice.round_off)}</span></div><div class="grand"><span>Grand total</span><span>${rupees(invoice.grand_total)}</span></div>${n(invoice.paid_amount) ? `<div><span>Paid (${escape(invoice.payment_mode)})</span><span>${rupees(invoice.paid_amount)}</span></div>` : ""}${n(invoice.balance_amount) ? `<div><span>Balance due</span><span>${rupees(invoice.balance_amount)}</span></div>` : ""}</div>
    <p class="foot">${isQuick(invoice) ? "Thank you · This is an estimate, not a tax invoice" : "Thank you for your business · Computer generated invoice"}</p></body></html>`;
}

// ---------- shop logo ----------
const LOGO_MAX_WIDTH = 384; // dots; about half the width of a 4-inch printer, so it sits centred and small

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => { const image = new Image(); image.onload = () => resolve(image); image.onerror = () => reject(new Error("That file is not a readable image")); image.src = src; });
}

/** Shrinks the chosen picture and converts it to crisp black & white, which is what a thermal printer prints well. */
async function prepareLogo(file: File): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const image = trimWhite(await loadImage(url));
    const scale = Math.min(1, LOGO_MAX_WIDTH / image.width, 200 / image.height);
    const width = Math.max(8, Math.round(image.width * scale)), height = Math.max(1, Math.round(image.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width; canvas.height = height;
    const context = canvas.getContext("2d")!;
    context.fillStyle = "#fff"; context.fillRect(0, 0, width, height);
    context.drawImage(image, 0, 0, width, height);
    const pixels = context.getImageData(0, 0, width, height);
    for (let i = 0; i < pixels.data.length; i += 4) {
      const value = (pixels.data[i] * 0.299 + pixels.data[i + 1] * 0.587 + pixels.data[i + 2] * 0.114) < 160 ? 0 : 255;
      pixels.data[i] = pixels.data[i + 1] = pixels.data[i + 2] = value; pixels.data[i + 3] = 255;
    }
    context.putImageData(pixels, 0, 0);
    return canvas.toDataURL("image/png");
  } finally { URL.revokeObjectURL(url); }
}

/** Cuts away the white space around the picture, so it does not become blank paper on every bill. */
function trimWhite(source: HTMLImageElement | HTMLCanvasElement): HTMLCanvasElement {
  const full = document.createElement("canvas");
  full.width = source.width; full.height = source.height;
  const context = full.getContext("2d")!;
  context.fillStyle = "#fff"; context.fillRect(0, 0, full.width, full.height);
  context.drawImage(source, 0, 0);
  const pixels = context.getImageData(0, 0, full.width, full.height).data;
  let top = full.height, left = full.width, right = -1, bottom = -1;
  for (let y = 0; y < full.height; y++) {
    for (let x = 0; x < full.width; x++) {
      const i = (y * full.width + x) * 4;
      if (pixels[i] * 0.299 + pixels[i + 1] * 0.587 + pixels[i + 2] * 0.114 >= 160) continue;
      top = Math.min(top, y); bottom = Math.max(bottom, y); left = Math.min(left, x); right = Math.max(right, x);
    }
  }
  if (right < 0) return full;
  const cropped = document.createElement("canvas");
  cropped.width = right - left + 1; cropped.height = bottom - top + 1;
  cropped.getContext("2d")!.drawImage(full, left, top, cropped.width, cropped.height, 0, 0, cropped.width, cropped.height);
  return cropped;
}

/** ESC/POS raster bytes (GS v 0) for the stored logo, sent in bands so small printer buffers cope. */
async function logoRaster(dataUrl: string): Promise<number[]> {
  const source = trimWhite(await loadImage(dataUrl)); // also trims logos saved before trimming existed
  const maxDots = Math.max(1, escPosSettings().cols) * DOTS_PER_CHAR; // never wider than the paper
  const scale = Math.min(1, maxDots / source.width);
  const image = { width: Math.max(1, Math.floor(source.width * scale)), height: Math.max(1, Math.round(source.height * scale)) };
  const bytesPerRow = Math.ceil(image.width / 8), width = bytesPerRow * 8, height = image.height;
  const canvas = document.createElement("canvas");
  canvas.width = width; canvas.height = height;
  const context = canvas.getContext("2d")!;
  context.fillStyle = "#fff"; context.fillRect(0, 0, width, height);
  context.drawImage(source, 0, 0, image.width, image.height);
  const pixels = context.getImageData(0, 0, width, height).data;
  const out: number[] = [];
  const BAND = 64;
  for (let top = 0; top < height; top += BAND) {
    const rows = Math.min(BAND, height - top);
    out.push(0x1d, 0x76, 0x30, 0x00, bytesPerRow & 0xff, bytesPerRow >> 8, rows & 0xff, rows >> 8);
    for (let y = top; y < top + rows; y++) {
      for (let x = 0; x < bytesPerRow; x++) {
        let byte = 0;
        for (let bit = 0; bit < 8; bit++) if (pixels[(y * width + x * 8 + bit) * 4] < 128) byte |= 0x80 >> bit;
        out.push(byte);
      }
    }
  }
  return out;
}

async function uploadLogo(input: HTMLInputElement): Promise<void> {
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  try {
    const logo = await prepareLogo(file);
    state.settings = await post<RecordData>("/settings", { logo });
    toast("Logo saved — it prints at the top of every 4-inch bill");
    draw();
  } catch (error) { toast(errorText(error, "Could not save the logo"), "error"); }
}

// ---------- direct USB printing (ESC/POS) ----------
const USB_PREFIX = "usb:";
const DOTS_PER_CHAR = 12;
// Thermal paper sizes: print-head dots (12 per character), the default characters per line and the width used for the HTML bill.
const PAPERS: Record<string, { label: string; chars: number; defaultCols: number; mm: number }> = {
  "2": { label: "2-inch", chars: 32, defaultCols: 30, mm: 48 },   // 58 mm paper, 384 dots
  "3": { label: "3-inch", chars: 42, defaultCols: 40, mm: 68 },   // 80 mm paper, 72 mm print area = 512 dots
  "4": { label: "4-inch", chars: 69, defaultCols: 64, mm: 100 },  // 112 mm paper, 832 dots
};
const paperKey = () => (String(state.settings?.paper_width) in PAPERS ? String(state.settings?.paper_width) : "4");
const paper = () => PAPERS[paperKey()];

async function listUsbPrinters(): Promise<UsbPrinter[]> {
  if (!isTauri()) return [];
  try { return await invoke<UsbPrinter[]>("list_usb_printers"); } catch { return []; }
}

/** Builds raw ESC/POS bytes. Text is plain ASCII: the printer's built-in code page has no ₹ or Tamil glyphs. */
class EscPos {
  private bytes: number[] = [0x1b, 0x40]; // ESC @ : reset
  constructor(readonly cols: number, margin = 0) {
    // GS L = left margin, GS W = print width (dots; one character is 12). Centred lines and the logo then centre over the text.
    const left = margin * DOTS_PER_CHAR, width = cols * DOTS_PER_CHAR;
    this.bytes.push(0x1d, 0x4c, left & 0xff, left >> 8, 0x1d, 0x57, width & 0xff, width >> 8);
  }
  /** Raw bytes, e.g. a raster image. */
  bytesOut(values: number[]): this { for (const value of values) this.bytes.push(value); return this; }
  private raw(...values: number[]): this { this.bytes.push(...values); return this; }
  private ascii(text: string): string {
    return text.replace(/₹/g, "Rs.").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^\x20-\x7e]/g, "?");
  }
  align(mode: "left" | "center" | "right"): this { return this.raw(0x1b, 0x61, { left: 0, center: 1, right: 2 }[mode]); }
  bold(on: boolean): this { return this.raw(0x1b, 0x45, on ? 1 : 0); }
  big(on: boolean): this { return this.raw(0x1d, 0x21, on ? 0x11 : 0x00); } // double width + height
  text(text: string): this { for (const byte of new TextEncoder().encode(this.ascii(text))) this.bytes.push(byte); return this; }
  line(text = ""): this { return this.text(text).raw(0x0a); }
  rule(char = "-"): this { return this.line(char.repeat(this.cols)); }
  /** Word-wraps to the paper width, optionally indenting continuation lines. */
  wrap(text: string, indent = 0, columns = this.cols): this {
    const width = columns - indent;
    let current = "";
    const lines: string[] = [];
    for (const word of this.ascii(text).split(/\s+/).filter(Boolean)) {
      let rest = word;
      while (rest.length > width) { if (current) { lines.push(current); current = ""; } lines.push(rest.slice(0, width)); rest = rest.slice(width); }
      if (!current) current = rest;
      else if (current.length + 1 + rest.length <= width) current += ` ${rest}`;
      else { lines.push(current); current = rest; }
    }
    if (current) lines.push(current);
    lines.forEach((value, index) => this.line((index ? " ".repeat(indent) : "") + value));
    return this;
  }
  /** Left text and right text on one line; the left side is trimmed if they would collide. */
  pair(left: string, right: string, cols = this.cols): this {
    const l = this.ascii(left), r = this.ascii(right);
    const room = Math.max(1, cols - r.length - 1);
    return this.line(l.slice(0, room).padEnd(cols - r.length) + r);
  }
  feed(lines: number): this { return this.raw(0x1b, 0x64, lines); }
  cut(): this { return this.raw(0x1d, 0x56, 0x42, 0x03); } // feed to cutter, partial cut
  done(): Uint8Array { return Uint8Array.from(this.bytes); }
}

function escPosSettings(): { cols: number; margin: number; cut: boolean } {
  const saved = Math.round(n(state.settings?.usb_columns));
  const margin = Math.min(Math.max(Math.round(n(state.settings?.usb_margin ?? 3)), 0), 20);
  const cols = saved >= 20 && saved <= 100 ? saved : paper().defaultCols;
  return { cols: Math.max(10, Math.min(cols, paper().chars - margin)), margin, cut: String(state.settings?.usb_cut ?? "1") !== "0" };
}

const plain = (value: unknown) => number(value);
const money = (value: unknown) => new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n(value));

/** Estimate (Without-GST) bill lines: pack weight in kg, number of packs and the kg total per item. */
function estimateLines(invoice: Invoice): { rate: string; name: string; weight: string; qty: string; amount: string; size: number; count: number }[] {
  return invoice.items.map(item => {
    const quantity = n(item.quantity);
    const unit = String(item.unit || "").toLowerCase();
    const product = state.products.find(candidate => candidate.id === n(item.product_id));
    const match = /(\d+(?:\.\d+)?)\s*k/i.exec(String(item.product_name));
    const size = unit === "kg" ? 0 : (product ? bagSize(product) : 0) || (match ? n(match[1]) : 0);
    return {
      rate: money(item.unit_price).replace(/\.00$/, ""),
      name: String(item.product_name),
      weight: unit === "kg" ? `${plain(quantity)}KG` : size ? `${plain(size)}KG` : "",
      qty: unit === "kg" ? "1" : String(plain(quantity)),
      amount: money(item.line_total),
      size: unit === "kg" ? quantity : size,
      count: unit === "kg" ? 1 : quantity,
    };
  });
}

/** Weight summary, e.g. "26 KG: 2.000" (packs of that size) and loose kg. */
function estimateSummary(invoice: Invoice): string[] {
  const groups = new Map<string, number>();
  const lines = estimateLines(invoice);
  invoice.items.forEach((item, index) => {
    const line = lines[index];
    const unit = String(item.unit || "").toLowerCase();
    const key = unit === "kg" ? "KG (loose)" : line.size ? `${plain(line.size)} KG` : String(item.unit || "Qty").toUpperCase();
    groups.set(key, (groups.get(key) || 0) + n(item.quantity));
  });
  return [...groups].map(([key, total]) => `${key}: ${total.toFixed(3)}`);
}

function billTime(invoice: Invoice): string {
  const raw = String(invoice.created_at || "");
  const date = raw ? new Date(raw.includes("T") || raw.includes("Z") ? raw : raw.replace(" ", "T")) : new Date();
  return (Number.isNaN(date.getTime()) ? new Date() : date).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: true }).toUpperCase();
}

async function buildEstimateEscPos(invoice: Invoice): Promise<Uint8Array> {
  const { cols, margin, cut } = escPosSettings();
  const p = new EscPos(cols, margin);
  const business = invoice.business || {};
  p.align("center");
  if (business.logo) { try { p.bytesOut(await logoRaster(String(business.logo))).line(); } catch { /* print without the logo */ } }
  p.bold(true).big(true).wrap(String(business.business_name || "Rajamani Rice Mill"), 0, Math.floor(cols / 2)).big(false).bold(false);
  if (business.tagline) p.wrap(String(business.tagline));
  if (business.address) p.wrap(String(business.address));
  if (business.phone) p.line(`Ph: ${business.phone}`);
  p.bold(true).line("ESTIMATE").bold(false).align("left").rule();
  p.pair(`No : ${invoice.invoice_no}`, `Date : ${formatBillDate(invoice.invoice_date)}`);
  p.pair("", `Time : ${billTime(invoice)}`);
  p.wrap(`Party : ${invoice.customer_name}`);
  p.rule();
  const lines = estimateLines(invoice);
  const wide = cols >= 40; // narrow paper: item name on its own line, the columns on the line below
  const rateW = wide ? 8 : 7, weightW = wide ? 7 : 6, qtyW = wide ? 4 : 4, amountW = wide ? 9 : 9;
  const itemW = cols - rateW - weightW - qtyW - amountW;
  const row = (rate: string, name: string, weight: string, qty: string, amount: string) =>
    name.slice(0, name.length <= itemW && name === "Item" ? itemW : Math.max(0, itemW - 1)).padEnd(itemW) + weight.padStart(weightW) + qty.padStart(qtyW) + rate.padStart(rateW) + amount.padStart(amountW);
  p.bold(true).line(row("Rate", "Item", "Weight", "Qty", "Amount")).bold(false);
  p.rule();
  for (const line of lines) {
    if (wide) { p.bold(true).line(row(line.rate, line.name, line.weight, line.qty, line.amount)).bold(false); if (line.name.length >= itemW) p.line(`  ${line.name}`); }
    else { p.bold(true).wrap(line.name).bold(false); p.line(row(line.rate, "", line.weight, line.qty, line.amount)); }
  }
  p.rule();
  p.bold(true).big(true).pair("Net Amt.", money(invoice.grand_total), Math.floor(cols / 2)).big(false).bold(false);
  if (n(invoice.paid_amount) && n(invoice.balance_amount)) { p.pair(`Paid (${invoice.payment_mode})`, money(invoice.paid_amount)); p.bold(true).pair("Balance due", money(invoice.balance_amount)).bold(false); }
  p.rule().line(`Items : ${invoice.items.length}`);
  for (const text of estimateSummary(invoice)) p.line(text);
  p.rule().feed(cut ? 0 : 4);
  if (cut) p.cut();
  return p.done();
}

async function buildEscPosInvoice(invoice: Invoice): Promise<Uint8Array> {
  if (isQuick(invoice)) return buildEstimateEscPos(invoice);
  const { cols, margin, cut } = escPosSettings();
  const p = new EscPos(cols, margin);
  const business = invoice.business || {};
  p.align("center");
  if (business.logo) { try { p.bytesOut(await logoRaster(String(business.logo))).line(); } catch { /* print without the logo */ } }
  p.bold(true).big(true).wrap(String(business.business_name || "Rajamani Rice Mill"), 0, Math.floor(cols / 2)).big(false).bold(false);
  if (business.address) p.wrap(String(business.address));
  if (business.phone) p.line(`Ph: ${business.phone}`);
  if (business.gstin && !isQuick(invoice)) p.line(`GSTIN: ${business.gstin}`);
  p.bold(true).line(isQuick(invoice) ? "ESTIMATE" : "GST BILL").bold(false).align("left").rule("=");
  p.pair(`${isQuick(invoice) ? "Est" : "Bill"}: ${invoice.invoice_no}`, formatBillDate(invoice.invoice_date));
  p.pair("", `Time : ${billTime(invoice)}`);
  p.line(`To: ${invoice.customer_name}`);
  if (invoice.customer_phone) p.line(`Ph: ${invoice.customer_phone}`);
  if (invoice.customer_gstin) p.line(`GSTIN: ${invoice.customer_gstin}`);
  p.rule();
  for (const item of invoice.items) {
    p.bold(true).wrap(item.product_name).bold(false);
    const discount = n(item.discount_percent) > 0 ? ` (-${plain(item.discount_percent)}%)` : "";
    p.pair(`  ${plain(item.quantity)} ${item.unit || ""} x ${money(item.unit_price)}${discount}`, money(item.line_total));
  }
  p.rule();
  p.pair(isQuick(invoice) ? "Sub total" : "Taxable value", money(invoice.subtotal));
  if (n(invoice.cgst_total)) p.pair("CGST", money(invoice.cgst_total));
  if (n(invoice.sgst_total)) p.pair("SGST", money(invoice.sgst_total));
  if (n(invoice.igst_total)) p.pair("IGST", money(invoice.igst_total));
  if (n(invoice.discount_total)) p.pair("Discount", `-${money(invoice.discount_total)}`);
  if (n(invoice.round_off)) p.pair("Round off", money(invoice.round_off));
  p.rule("=").bold(true).big(true);
  const half = Math.floor(cols / 2); // double-width characters take two columns each
  p.pair("TOTAL", `Rs.${money(invoice.grand_total)}`, half).big(false).bold(false);
  if (n(invoice.paid_amount)) p.pair(`Paid (${invoice.payment_mode})`, money(invoice.paid_amount));
  if (n(invoice.balance_amount)) p.bold(true).pair("Balance due", money(invoice.balance_amount)).bold(false);
  p.rule().align("center").line(isQuick(invoice) ? "Thank you" : "Thank you for your business").line(isQuick(invoice) ? "This is an estimate, not a tax invoice" : "Computer generated invoice").feed(cut ? 0 : 4);
  if (cut) p.cut();
  return p.done();
}

async function testUsbPrinter(button: HTMLButtonElement): Promise<void> {
  const printer = String(state.settings?.thermal_printer || "");
  if (!printer.startsWith(USB_PREFIX)) return toast("Choose a USB printer and save first", "error");
  const { cols, margin, cut } = escPosSettings();
  const p = new EscPos(cols, margin);
  p.align("center");
  if (state.settings?.logo) { try { p.bytesOut(await logoRaster(String(state.settings.logo))).line(); } catch { /* no logo */ } }
  p.bold(true).big(true).line("TEST PRINT").big(false).bold(false).line(String(state.settings?.business_name || "Rajamani Rice Mill"));
  p.align("left").rule("=").pair("Left", "Right").line("0123456789".repeat(Math.ceil(cols / 10)).slice(0, cols)).rule("=").align("center").line("Printer OK").feed(cut ? 0 : 4);
  if (cut) p.cut();
  return busy(button, async () => {
    await invoke("usb_print", { printer: printer.slice(USB_PREFIX.length), data: Array.from(p.done()) });
    toast("Test page sent");
  }, "Test print failed");
}

// Prints inside the app — never a new tab or window. In the Windows app, a
// printer chosen in Settings is used directly; otherwise the print dialog opens.
async function printInvoice(invoice: Invoice, format: "thermal" | "a4"): Promise<void> {
  if (isQuick(invoice)) format = "thermal"; // Without-GST bills print on the 4-inch printer only
  const printer = String(state.settings?.[format === "a4" ? "a4_printer" : "thermal_printer"] || "");
  if (format === "thermal" && isTauri() && printer.startsWith(USB_PREFIX)) {
    try {
      await invoke("usb_print", { printer: printer.slice(USB_PREFIX.length), data: Array.from(await buildEscPosInvoice(invoice)) });
      toast(`${invoice.invoice_no} sent to the USB printer`);
    } catch (error) {
      toast(typeof error === "string" ? error : errorText(error, "USB printing failed"), "error");
    }
    return;
  }
  const html = format === "a4" ? buildA4InvoiceHtml(invoice) : buildThermalInvoiceHtml(invoice);
  if (!isTauri() || !printer) return printInFrame(html);
  try {
    await invoke("print_html", { html, printer });
    toast(`${invoice.invoice_no} sent to ${printer}`);
  } catch (error) {
    toast(typeof error === "string" ? error : errorText(error, "Printing failed"), "error");
  }
}

function printInFrame(html: string): void {
  document.querySelector("#print-frame")?.remove();
  const frame = document.createElement("iframe");
  frame.id = "print-frame";
  frame.setAttribute("aria-hidden", "true");
  frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0";
  frame.onload = () => frame.contentWindow?.print();
  frame.srcdoc = html;
  document.body.appendChild(frame);
}

// ---------- calculator + thermal slip (seasonal / one-off items, no stock) ----------
type CalcRow = { desc: string; qty: string; rate: string };
const calc = { rows: [{ desc: "", qty: "1", rate: "" }] as CalcRow[], received: "" };
const calcAmount = (row: CalcRow) => round2(n(row.qty) * n(row.rate));
const calcTotal = () => round2(calc.rows.reduce((sum, row) => sum + calcAmount(row), 0));
/** Positive: still to collect. Negative: change to give back. */
const calcRemaining = () => round2(calcTotal() - n(calc.received));
function calcRemainingHtml(): string {
  const left = calcRemaining();
  if (!calc.received.trim()) return `<span>Remaining</span><strong>₹${calcMoney(calcTotal())}</strong>`;
  return left < 0 ? `<span>Change to give</span><strong class="ok">₹${calcMoney(-left)}</strong>` : `<span>Remaining</span><strong class="${left > 0 ? "due" : "ok"}">₹${calcMoney(left)}</strong>`;
}
const calcMoney = (value: number) => new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value);

function calcRowsHtml(): string {
  return calc.rows.map((row, i) => `<div class="calc-row">
    <input data-calc="desc" data-i="${i}" value="${escape(row.desc)}" placeholder="Item ${i + 1} (optional)" autocomplete="off">
    <input data-calc="qty" data-i="${i}" value="${escape(row.qty)}" type="number" min="0" step="any" inputmode="decimal" placeholder="Qty">
    <input data-calc="rate" data-i="${i}" value="${escape(row.rate)}" type="number" min="0" step="any" inputmode="decimal" placeholder="Rate">
    <output class="calc-amt" data-calc-amt="${i}">${calcMoney(calcAmount(row))}</output>
    <button class="icon-button" data-calc-act="remove" data-i="${i}" aria-label="Remove row" tabindex="-1">×</button>
  </div>`).join("");
}
function calcBodyHtml(): string {
  return `<div class="calc"><div class="calc-row calc-head"><span>Item</span><span>Qty</span><span>Rate</span><span class="r">Amount</span><span></span></div>
    <div id="calc-rows">${calcRowsHtml()}</div>
    <div class="calc-total"><span>Total</span><strong id="calc-total">₹${calcMoney(calcTotal())}</strong></div>
    <div class="calc-pay"><label>Cash received<input data-calc-recv="1" value="${escape(calc.received)}" type="number" min="0" step="any" inputmode="decimal" placeholder="0.00"></label><div class="calc-remain" id="calc-remain">${calcRemainingHtml()}</div></div></div>`;
}
function calcRedrawRows(focusIndex?: number, focusField = "desc"): void {
  const holder = document.querySelector<HTMLElement>("#calc-rows");
  if (!holder) return;
  holder.innerHTML = calcRowsHtml();
  const total = document.querySelector("#calc-total"); if (total) total.textContent = `₹${calcMoney(calcTotal())}`;
  const remain = document.querySelector("#calc-remain"); if (remain) remain.innerHTML = calcRemainingHtml();
  const recv = document.querySelector<HTMLInputElement>("[data-calc-recv]"); if (recv) recv.value = calc.received;
  if (focusIndex !== undefined) holder.querySelector<HTMLInputElement>(`[data-calc="${focusField}"][data-i="${focusIndex}"]`)?.focus();
}

function calcSlipRows(): { name: string; qty: string; rate: string; amount: string }[] {
  return calc.rows.map((row, i) => ({ row, i })).filter(({ row }) => calcAmount(row) !== 0 || row.desc.trim()).map(({ row, i }) => ({
    name: row.desc.trim() || `Item ${i + 1}`,
    qty: String(plain(n(row.qty))),
    rate: calcMoney(n(row.rate)).replace(/\.00$/, ""),
    amount: calcMoney(calcAmount(row)),
  }));
}
const slipStamp = () => ({ date: formatBillDate(today()), time: new Date().toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: true }).toUpperCase() });

async function buildCalcEscPos(): Promise<Uint8Array> {
  const { cols, margin, cut } = escPosSettings();
  const p = new EscPos(cols, margin);
  const settings = state.settings || {};
  p.align("center");
  if (settings.logo) { try { p.bytesOut(await logoRaster(String(settings.logo))).line(); } catch { /* print without the logo */ } }
  p.bold(true).big(true).wrap(String(settings.business_name || "Rajamani Rice Mill"), 0, Math.floor(cols / 2)).big(false).bold(false);
  if (settings.tagline) p.wrap(String(settings.tagline));
  if (settings.address) p.wrap(String(settings.address));
  if (settings.phone) p.line(`Ph: ${settings.phone}`);
  p.align("left").rule();
  const stamp = slipStamp();
  p.pair(`Date : ${stamp.date}`, stamp.time);
  p.rule();
  const wide = cols >= 40;
  const qtyW = 6, rateW = 8, amountW = 10, itemW = cols - qtyW - rateW - amountW;
  const row = (name: string, qty: string, rate: string, amount: string) => name.slice(0, itemW - 1).padEnd(itemW) + qty.padStart(qtyW) + rate.padStart(rateW) + amount.padStart(amountW);
  if (wide) p.bold(true).line(row("Item", "Qty", "Rate", "Amount")).bold(false); else p.bold(true).line("Item").pair("Qty x Rate", "Amount").bold(false);
  p.rule();
  const lines = calcSlipRows();
  for (const line of lines) {
    if (wide) { p.line(row(line.name, line.qty, line.rate, line.amount)); if (line.name.length >= itemW) p.line(`  ${line.name}`); }
    else { p.bold(true).wrap(line.name).bold(false); p.pair(`${line.qty} x ${line.rate}`, line.amount); }
  }
  p.rule().bold(true).big(true).pair("Total", calcMoney(calcTotal()), Math.floor(cols / 2)).big(false).bold(false);
  if (calc.received.trim()) {
    const left = calcRemaining();
    p.pair("Cash received", calcMoney(n(calc.received)));
    p.bold(true).pair(left < 0 ? "Change" : "Remaining", calcMoney(Math.abs(left))).bold(false);
  }
  p.rule().align("center").line(`Items : ${lines.length}`).line("Thank you").feed(cut ? 0 : 4);
  if (cut) p.cut();
  return p.done();
}

function buildCalcHtml(): string {
  const settings = state.settings || {};
  const stamp = slipStamp();
  const rows = calcSlipRows().map(line => `<tr><td><b>${escape(line.name)}</b></td><td class="r">${escape(line.qty)}</td><td class="r">${escape(line.rate)}</td><td class="r">${escape(line.amount)}</td></tr>`).join("");
  return `<!doctype html><html><head><meta charset="utf-8"><title>Slip</title><style>
    @page { margin: 2mm; } * { box-sizing: border-box } body { margin: 0 auto; width: 100%; max-width: ${paper().mm}mm; color: #111; font: 13px "Courier New", monospace }
    .c { text-align: center } .logo { max-width: 80%; max-height: 28mm } hr { border: 0; border-top: 1px dashed #111; margin: 6px 0 }
    .row { display: flex; justify-content: space-between; gap: 6px } table { width: 100%; border-collapse: collapse } th, td { padding: 3px 2px; text-align: left; vertical-align: top } .r { text-align: right; white-space: nowrap }
    .net { display: flex; justify-content: space-between; font-size: 18px; font-weight: bold; margin: 6px 0 }
  </style></head><body>
    <div class="c">${settings.logo ? `<img class="logo" src="${escape(settings.logo)}" alt="">` : ""}
    <div><b style="font-size:18px">${escape(settings.business_name || "Rajamani Rice Mill")}</b></div>${settings.tagline ? `<div>${escape(settings.tagline)}</div>` : ""}
    <div>${escape(settings.address || "")}</div>${settings.phone ? `<div>Ph: ${escape(settings.phone)}</div>` : ""}</div><hr>
    <div class="row"><span>Date : ${escape(stamp.date)}</span><span>${escape(stamp.time)}</span></div><hr>
    <table><thead><tr><th>Item</th><th class="r">Qty</th><th class="r">Rate</th><th class="r">Amount</th></tr></thead><tbody>${rows}</tbody></table><hr>
    <div class="net"><span>Total</span><span>${calcMoney(calcTotal())}</span></div>${calc.received.trim() ? `<div class="row"><span>Cash received</span><span>${calcMoney(n(calc.received))}</span></div><div class="row"><b>${calcRemaining() < 0 ? "Change" : "Remaining"}</b><b>${calcMoney(Math.abs(calcRemaining()))}</b></div>` : ""}<hr><div class="c">Items : ${calcSlipRows().length}<br>Thank you</div>
  </body></html>`;
}

async function printCalcSlip(): Promise<void> {
  if (!calcSlipRows().length || calcTotal() === 0) return toast("Enter a rate and quantity first", "error");
  const printer = String(state.settings?.thermal_printer || "");
  const finished = () => calcAction("clear", 0); // ready for the next customer
  if (isTauri() && printer.startsWith(USB_PREFIX)) {
    try { await invoke("usb_print", { printer: printer.slice(USB_PREFIX.length), data: Array.from(await buildCalcEscPos()) }); toast("Slip sent to the USB printer"); finished(); }
    catch (error) { toast(typeof error === "string" ? error : errorText(error, "USB printing failed"), "error"); }
    return;
  }
  const html = buildCalcHtml();
  if (!isTauri() || !printer) { printInFrame(html); finished(); return; }
  try { await invoke("print_html", { html, printer }); toast(`Slip sent to ${printer}`); finished(); }
  catch (error) { toast(typeof error === "string" ? error : errorText(error, "Printing failed"), "error"); }
}

function calcAction(action: string, index: number): void {
  if (action === "add") { calc.rows.push({ desc: "", qty: "1", rate: "" }); calcRedrawRows(calc.rows.length - 1); }
  else if (action === "remove") { calc.rows.splice(index, 1); if (!calc.rows.length) calc.rows.push({ desc: "", qty: "1", rate: "" }); calcRedrawRows(); }
  else if (action === "clear") { calc.rows = [{ desc: "", qty: "1", rate: "" }]; calc.received = ""; calcRedrawRows(0); }
  else if (action === "print") void printCalcSlip();
}

document.addEventListener("click", event => {
  const target = event.target as HTMLElement;
  if (target.closest("[data-open-calc]")) { openModal("calc"); return; }
  const button = target.closest<HTMLElement>("[data-calc-act]");
  if (button) calcAction(button.dataset.calcAct || "", n(button.dataset.i));
});
document.addEventListener("input", event => {
  const input = event.target as HTMLInputElement;
  if (input.dataset?.calcRecv) { calc.received = input.value; const remain = document.querySelector("#calc-remain"); if (remain) remain.innerHTML = calcRemainingHtml(); return; }
  const key = input.dataset?.calc as keyof CalcRow | undefined;
  if (!key) return;
  const i = n(input.dataset.i);
  if (!calc.rows[i]) return;
  calc.rows[i][key] = input.value;
  const amount = document.querySelector(`[data-calc-amt="${i}"]`); if (amount) amount.textContent = calcMoney(calcAmount(calc.rows[i]));
  const total = document.querySelector("#calc-total"); if (total) total.textContent = `₹${calcMoney(calcTotal())}`;
  const remain = document.querySelector("#calc-remain"); if (remain) remain.innerHTML = calcRemainingHtml();
});
document.addEventListener("keydown", event => {
  const input = event.target as HTMLInputElement;
  const key = input.dataset?.calc;
  if (input.dataset?.calcRecv && event.key === "Enter") { event.preventDefault(); void printCalcSlip(); return; }
  if (!key || event.key !== "Enter") return;
  event.preventDefault();
  if (event.ctrlKey || event.metaKey) { void printCalcSlip(); return; }
  const i = n(input.dataset.i);
  if (key === "desc") return void document.querySelector<HTMLInputElement>(`[data-calc="qty"][data-i="${i}"]`)?.select();
  if (key === "qty") return void document.querySelector<HTMLInputElement>(`[data-calc="rate"][data-i="${i}"]`)?.focus();
  if (i === calc.rows.length - 1) { if (calcAmount(calc.rows[i]) !== 0) calcAction("add", i); else document.querySelector<HTMLInputElement>("[data-calc-recv]")?.focus(); }
  else document.querySelector<HTMLInputElement>(`[data-calc="desc"][data-i="${i + 1}"]`)?.focus();
});

window.setInterval(() => { const clock = document.querySelector("#pos-clock"); if (clock) clock.textContent = clockFormat.format(new Date()); }, 15000);

// ---------- start ----------
const initialPage = location.hash.slice(1) as Page;
if (initialPage in PAGES) state.page = initialPage;
else history.replaceState(null, "", `#${state.page}`);

// Follow the address bar: typed #page links, Back/Forward and in-app <a href="#…"> all route here.
function followHash(): void {
  const page = location.hash.slice(1) as Page;
  if (!(page in PAGES)) { history.replaceState(null, "", `#${state.page}`); return; }
  if (page === state.page) return;
  if (state.licenseBlocked) { state.page = page; return; }
  go(page);
}
window.addEventListener("hashchange", followHash);
window.addEventListener("popstate", followHash);
draw();
void checkLicense();
