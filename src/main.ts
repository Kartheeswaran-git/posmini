import "./styles.css";

type RecordData = Record<string, unknown>;
type Product = RecordData & { id: number; name: string; barcode: string; unit: string; stock_qty: number; sale_price: number; purchase_price: number; hsn: string; cgst_rate: number; sgst_rate: number; igst_rate: number; reorder_level: number };
type Customer = RecordData & { id: number; name: string; code: string; phone: string; gstin: string; state: string; address: string; outstanding: number; credit_limit: number };
type InvoiceItem = RecordData & { product_name: string; description?: string; hsn: string; quantity: number; unit: string; unit_price: number; discount_percent?: number; discount_amount?: number; taxable_value: number; cgst_rate?: number; cgst_amount: number; sgst_rate?: number; sgst_amount: number; igst_rate?: number; igst_amount: number; line_total: number };
type Invoice = RecordData & { id: number; invoice_no: string; invoice_date: string; due_date?: string; po_number?: string; po_date?: string; customer_name: string; customer_phone: string; customer_gstin: string; customer_address: string; customer_state?: string; contact_person?: string; place_of_supply?: string; waybill_no?: string; lr_no?: string; delivery_note?: string; vehicle_no?: string; shipping_method?: string; is_interstate?: number | boolean; gross_total?: number; discount_total?: number; shipping_charge?: number; shipping_gst_rate?: number; shipping_tax?: number; subtotal: number; cgst_total: number; sgst_total: number; igst_total: number; round_off: number; grand_total: number; paid_amount: number; balance_amount: number; payment_mode: string; notes?: string; business: RecordData; items: InvoiceItem[] };
type CartItem = { product: Product; quantity: number; discountPercent: number; description: string };
type Page = "dashboard" | "billing" | "purchase" | "stock" | "customers" | "payments" | "reports" | "backup" | "settings";

const API = "http://127.0.0.1:8765";
const app = document.querySelector<HTMLDivElement>("#app")!;
const today = () => {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date());
  const part = (type: string) => parts.find(item => item.type === type)?.value || "";
  return `${part("year")}-${part("month")}-${part("day")}`;
};
const monthStart = () => `${today().slice(0, 8)}01`;
const n = (value: unknown) => Number(value || 0);
const rupees = (value: unknown) => new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 2 }).format(n(value));
const number = (value: unknown) => new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 }).format(n(value));
const moneyFmt = (value: unknown, minDecimals = 2, maxDecimals = 2) => new Intl.NumberFormat("en-IN", { minimumFractionDigits: minDecimals, maximumFractionDigits: maxDecimals }).format(n(value));
const escape = (value: unknown) => String(value ?? "").replace(/[&<>'"]/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" })[char]!);
const input = <T extends HTMLElement>(id: string) => document.querySelector<T>(`#${id}`)!;

const state: {
  page: Page;
  products: Product[];
  customers: Customer[];
  cart: CartItem[];
  billingQuery: string;
  billingInterstate: boolean;
  billingCustomerId: string;
  billingCustomerName: string;
  billingCustomerPhone: string;
  billingCustomerGstin: string;
  billingCustomerAddress: string;
  billingSaveCustomer: boolean;
  billingDate: string;
  billingDueDate: string;
  billingPoNumber: string;
  billingPoDate: string;
  billingContactPerson: string;
  billingPlaceOfSupply: string;
  billingWaybillNo: string;
  billingLrNo: string;
  billingDeliveryNote: string;
  billingVehicleNo: string;
  billingShippingMethod: string;
  billingShippingCharge: string;
  billingShippingGstRate: string;
  billingPaymentMode: string;
  billingPaidAmount: string;
  billingNotes: string;
  invoice?: Invoice;
  purchaseLines: Array<{ product: Product; quantity: number; unit_price: number; gst_rate: number }>;
  reportFrom: string;
  reportTo: string;
  toast?: string;
} = { page: "dashboard", products: [], customers: [], cart: [], billingQuery: "", billingInterstate: false, billingCustomerId: "", billingCustomerName: "", billingCustomerPhone: "", billingCustomerGstin: "", billingCustomerAddress: "", billingSaveCustomer: true, billingDate: today(), billingDueDate: "", billingPoNumber: "", billingPoDate: "", billingContactPerson: "", billingPlaceOfSupply: "", billingWaybillNo: "", billingLrNo: "", billingDeliveryNote: "", billingVehicleNo: "", billingShippingMethod: "", billingShippingCharge: "0", billingShippingGstRate: "0", billingPaymentMode: "Cash", billingPaidAmount: "0", billingNotes: "", purchaseLines: [], reportFrom: monthStart(), reportTo: today() };

async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
  // The Python sidecar can take a moment to start on first launch. GET calls
  // are safe to retry; writes deliberately are not retried to avoid duplicates.
  const attempts = (options.method || "GET").toUpperCase() === "GET" ? 12 : 1;
  let lastError: unknown;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const response = await fetch(`${API}${path}`, { headers: { "Content-Type": "application/json", ...(options.headers || {}) }, ...options });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || "The local POS service is unavailable");
      return body as T;
    } catch (error) {
      lastError = error;
      if (attempt < attempts - 1) await new Promise(resolve => window.setTimeout(resolve, 300));
    }
  }
  throw lastError instanceof Error ? lastError : new Error("The local POS service is unavailable");
}

function toast(message: string): void {
  state.toast = message;
  render();
  window.setTimeout(() => { if (state.toast === message) { state.toast = undefined; render(); } }, 3500);
}

async function loadLookups(): Promise<void> {
  [state.products, state.customers] = await Promise.all([api<Product[]>("/products"), api<Customer[]>("/customers")]);
}

function navItem(page: Page, icon: string, label: string): string {
  return `<button class="nav-item ${state.page === page ? "active" : ""}" data-page="${page}"><span>${icon}</span>${label}</button>`;
}

function shell(content: string, heading: string, description: string): string {
  return `<div class="shell">
    <aside class="sidebar">
      <div class="brand"><div class="brand-mark">R</div><div><strong>Rajamani</strong><small>Rice Mill POS</small></div></div>
      <nav>
        ${navItem("dashboard", "▦", "Dashboard")}
        ${navItem("billing", "▣", "GST Billing")}
        ${navItem("purchase", "↙", "Purchase Entry")}
        ${navItem("stock", "▤", "Stock Management")}
        ${navItem("customers", "♙", "Customers")}
        ${navItem("payments", "₹", "Payments")}
        ${navItem("reports", "▥", "Reports")}
        ${navItem("backup", "◒", "USB Backup")}
      </nav>
      <button class="nav-item bottom ${state.page === "settings" ? "active" : ""}" data-page="settings"><span>⚙</span>Settings</button>
      <div class="offline"><i></i> Offline-first · Local data</div>
    </aside>
    <main>
      <header><div><p class="eyebrow">RAJAMANI RICE MILL</p><h1>${heading}</h1><p class="subhead">${description}</p></div><div class="date-chip">${new Intl.DateTimeFormat("en-IN", { day: "2-digit", month: "short", year: "numeric" }).format(new Date())}</div></header>
      <section class="content">${content}</section>
    </main>
    ${state.toast ? `<div class="toast">✓ ${escape(state.toast)}</div>` : ""}
  </div>`;
}

function empty(message: string, button?: string): string {
  return `<div class="empty"><div>◌</div><h3>${message}</h3>${button || ""}</div>`;
}

function stat(title: string, value: string, hint: string, tone = "teal"): string {
  return `<article class="stat ${tone}"><p>${title}</p><strong>${value}</strong><small>${hint}</small></article>`;
}

async function dashboardPage(): Promise<string> {
  const data = await api<RecordData>("/dashboard");
  const low = (data.low_stock || []) as RecordData[];
  const recent = (data.recent_invoices || []) as RecordData[];
  return shell(`<div class="stats-grid">
    ${stat("Today's sales", rupees((data.sales as RecordData).amount), `${(data.sales as RecordData).count || 0} invoices today`, "teal")}
    ${stat("Stock value", rupees((data.stock as RecordData).amount), `${(data.stock as RecordData).count || 0} active products`, "blue")}
    ${stat("Customer dues", rupees((data.due as RecordData).amount), `${(data.due as RecordData).count || 0} customers pending`, "orange")}
    ${stat("Low stock", String(low.length), "Needs attention", "red")}
  </div>
  <div class="two-col">
    <section class="panel"><div class="panel-title"><div><h2>Recent invoices</h2><p>Latest completed sales</p></div><button class="text-button" data-page="billing">New bill →</button></div>
      ${recent.length ? `<div class="table-wrap"><table><thead><tr><th>Invoice</th><th>Customer</th><th>Date</th><th class="right">Total</th><th class="right">Due</th><th></th></tr></thead><tbody>${recent.map(row => `<tr><td><b>${escape(row.invoice_no)}</b></td><td>${escape(row.customer_name)}</td><td>${escape(row.invoice_date)}</td><td class="right">${rupees(row.grand_total)}</td><td class="right ${n(row.balance_amount) ? "due" : ""}">${rupees(row.balance_amount)}</td><td class="right"><button class="text-button" data-print-a4="${row.id}">A4</button></td></tr>`).join("")}</tbody></table></div>` : empty("No invoices yet", `<button class="primary" data-page="billing">Create your first bill</button>`)}</section>
    <section class="panel"><div class="panel-title"><div><h2>Low-stock items</h2><p>At or below their reorder level</p></div><button class="text-button" data-page="stock">Manage stock →</button></div>
      ${low.length ? `<div class="alert-list">${low.map(row => `<div class="alert-row"><div class="avatar amber">!</div><div><b>${escape(row.name)}</b><span>${number(row.stock_qty)} ${escape(row.unit)} remaining · Reorder at ${number(row.reorder_level)}</span></div></div>`).join("")}</div>` : `<div class="healthy">✓ Your stock levels look healthy.</div>`}</section>
  </div>`, "Dashboard", "A live view of sales, stock and receivables");
}

function cartTotals(interstate: boolean): { gross: number; discount: number; taxable: number; cgst: number; sgst: number; igst: number; total: number } {
  const base = state.cart.reduce((sum, line) => {
    const gross = n(line.product.sale_price) * line.quantity;
    const discount = gross * Math.min(Math.max(line.discountPercent, 0), 100) / 100;
    const taxable = gross - discount;
    const cgst = interstate ? 0 : taxable * n(line.product.cgst_rate) / 100;
    const sgst = interstate ? 0 : taxable * n(line.product.sgst_rate) / 100;
    const igst = interstate ? taxable * n(line.product.igst_rate) / 100 : 0;
    return {
      gross: sum.gross + gross,
      discount: sum.discount + discount,
      taxable: sum.taxable + taxable,
      cgst: sum.cgst + cgst,
      sgst: sum.sgst + sgst,
      igst: sum.igst + igst,
      total: sum.total + taxable + cgst + sgst + igst,
    };
  }, { gross: 0, discount: 0, taxable: 0, cgst: 0, sgst: 0, igst: 0, total: 0 });
  const shipping = Math.max(n(state.billingShippingCharge), 0);
  const shipRate = Math.min(Math.max(n(state.billingShippingGstRate), 0), 100);
  const shipTax = shipping * shipRate / 100;
  const shipCgst = interstate ? 0 : shipTax / 2;
  const shipSgst = interstate ? 0 : shipTax / 2;
  const shipIgst = interstate ? shipTax : 0;
  return {
    gross: base.gross + shipping,
    discount: base.discount,
    taxable: base.taxable + shipping,
    cgst: base.cgst + shipCgst,
    sgst: base.sgst + shipSgst,
    igst: base.igst + shipIgst,
    total: base.total + shipping + shipTax,
  };
}

function billingPage(): string {
  const suggested = state.products.filter(product => !state.billingQuery || `${product.name} ${product.barcode} ${product.hsn}`.toLowerCase().includes(state.billingQuery.toLowerCase())).slice(0, 8);
  const interstate = state.billingInterstate;
  const totals = cartTotals(interstate);
  const customerOptions = state.customers.map(customer => `<option value="${customer.id}" ${state.billingCustomerId === String(customer.id) ? "selected" : ""}>${escape(customer.name)}${customer.gstin ? ` · ${escape(customer.gstin)}` : ""}</option>`).join("");
  return shell(`<div class="billing-layout">
    <section class="panel bill-panel"><div class="panel-title"><div><h2>New GST invoice</h2><p>Scan a barcode or search your catalogue</p></div><span class="pill">Keyboard barcode scanner ready</span></div>
      <div class="bill-meta">
        <label>Saved customer<select id="bill-customer"><option value="">+ New / Walk-in customer</option>${customerOptions}</select></label>
        <label>Customer name <small>(saves to directory)</small><input id="bill-customer-name" placeholder="Customer / Business name" value="${escape(state.billingCustomerName)}"></label>
        <label>Phone number<input id="bill-customer-phone" inputmode="tel" placeholder="Mobile number" value="${escape(state.billingCustomerPhone)}"></label>
        <label>GSTIN <small>(optional for B2B)</small><input id="bill-customer-gstin" maxlength="15" placeholder="e.g. 33AAAAA0000A1Z5" value="${escape(state.billingCustomerGstin)}"></label>
        <label>Address <small>(optional)</small><input id="bill-customer-address" placeholder="Billing address" value="${escape(state.billingCustomerAddress)}"></label>
        <label>Invoice date<input id="bill-date" type="date" value="${state.billingDate}"></label>
        <label>Payment mode<select id="bill-payment"><option ${state.billingPaymentMode === "Cash" ? "selected" : ""}>Cash</option><option ${state.billingPaymentMode === "UPI" ? "selected" : ""}>UPI</option><option ${state.billingPaymentMode === "Card" ? "selected" : ""}>Card</option><option ${state.billingPaymentMode === "Bank Transfer" ? "selected" : ""}>Bank Transfer</option><option ${state.billingPaymentMode === "Credit" ? "selected" : ""}>Credit</option></select></label>
        <label>Paid now<input id="bill-paid" type="number" min="0" step="0.01" value="${state.billingPaidAmount}"></label>
        ${!state.billingCustomerId ? `<label class="check auto-save-check"><input id="bill-save-customer" type="checkbox" ${state.billingSaveCustomer ? "checked" : ""}> Add to Customer directory</label>` : ""}
      </div>
      <details class="dispatch-box"><summary>Order, dispatch & shipping details (optional)</summary>
        <div class="bill-meta dispatch-grid">
          <label>Due date<input id="bill-due-date" type="date" value="${escape(state.billingDueDate)}"></label>
          <label>P.O. Number<input id="bill-po-number" placeholder="e.g. PO-02" value="${escape(state.billingPoNumber)}"></label>
          <label>P.O. Date<input id="bill-po-date" type="date" value="${escape(state.billingPoDate)}"></label>
          <label>Contact person<input id="bill-contact-person" placeholder="Buyer contact name" value="${escape(state.billingContactPerson)}"></label>
          <label>Place of supply<input id="bill-place-supply" placeholder="e.g. Tamil Nadu (33)" value="${escape(state.billingPlaceOfSupply)}"></label>
          <label>Shipping method<input id="bill-shipping-method" placeholder="e.g. Truck / Lorry" value="${escape(state.billingShippingMethod)}"></label>
          <label>Waybill / E-Way No.<input id="bill-waybill" placeholder="Waybill number" value="${escape(state.billingWaybillNo)}"></label>
          <label>LR No.<input id="bill-lr" placeholder="Lorry receipt no." value="${escape(state.billingLrNo)}"></label>
          <label>Delivery note<input id="bill-delivery-note" placeholder="Delivery note" value="${escape(state.billingDeliveryNote)}"></label>
          <label>Vehicle No.<input id="bill-vehicle" placeholder="e.g. TN 38 AB 1234" value="${escape(state.billingVehicleNo)}"></label>
          <label>Shipping charge (₹)<input id="bill-shipping-charge" type="number" min="0" step="0.01" value="${escape(state.billingShippingCharge)}"></label>
          <label>Shipping GST %<input id="bill-shipping-gst" type="number" min="0" max="100" step="0.01" value="${escape(state.billingShippingGstRate)}"></label>
        </div>
      </details>
      <div class="scan-row"><input id="bill-search" autofocus placeholder="Scan barcode or search product name / HSN" value="${escape(state.billingQuery)}"><button id="add-first" class="primary">Add item</button></div>
      <div class="product-suggestions">${suggested.length ? suggested.map(product => `<button class="product-pick" data-add-product="${product.id}"><span>${escape(product.name)}</span><small>${escape(product.barcode || "No barcode")} · ${number(product.stock_qty)} ${escape(product.unit)}</small><b>${rupees(product.sale_price)}</b></button>`).join("") : `<p class="muted">No matching product. Add it from Stock Management first.</p>`}</div>
      <div class="cart-table">${state.cart.length ? `<table><thead><tr><th>Item</th><th>Rate</th><th>Qty</th><th>Disc %</th><th>GST</th><th class="right">Amount</th><th></th></tr></thead><tbody>${state.cart.map((line, index) => { const gross = line.quantity * n(line.product.sale_price); const taxable = gross * (1 - Math.min(Math.max(line.discountPercent, 0), 100) / 100); const gstRate = interstate ? n(line.product.igst_rate) : n(line.product.cgst_rate) + n(line.product.sgst_rate); const gst = taxable * gstRate / 100; return `<tr><td><b>${escape(line.product.name)}</b><small>${escape(line.product.hsn || "HSN not set")} · ${escape(line.product.unit)}</small><input class="desc-input" data-desc="${index}" placeholder="Optional item note / spec" value="${escape(line.description)}"></td><td>${rupees(line.product.sale_price)}</td><td><input class="qty-input" data-qty="${index}" type="number" min="0.01" step="0.01" value="${line.quantity}"></td><td><input class="qty-input" data-disc="${index}" type="number" min="0" max="100" step="0.01" value="${line.discountPercent}"></td><td>${rupees(gst)}</td><td class="right"><b>${rupees(taxable + gst)}</b></td><td><button class="icon-button danger" data-remove-cart="${index}" title="Remove item">×</button></td></tr>`; }).join("")}</tbody></table>` : empty("Your bill is empty", "<p>Search for an item or scan its barcode to add it.</p>")}</div>
    </section>
    <aside class="checkout panel"><div class="panel-title"><div><h2>Bill total</h2><p>GST calculated automatically</p></div></div>
      ${totals.discount > 0 ? `<div class="total-line"><span>Before discount</span><b>${rupees(totals.gross)}</b></div><div class="total-line"><span>Discount</span><b>-${rupees(totals.discount)}</b></div>` : ""}
      <div class="total-line"><span>Taxable value</span><b>${rupees(totals.taxable)}</b></div><div class="total-line"><span>CGST</span><b>${rupees(totals.cgst)}</b></div><div class="total-line"><span>SGST</span><b>${rupees(totals.sgst)}</b></div><div class="total-line"><span>IGST</span><b>${rupees(totals.igst)}</b></div>
      <div class="grand-total"><span>Grand total</span><strong>${rupees(Math.round(totals.total))}</strong><small>Includes round-off</small></div>
      <label class="check"><input id="bill-interstate" type="checkbox" ${interstate ? "checked" : ""}> Interstate supply (use IGST)</label>
      <label>Notes<textarea id="bill-notes" rows="2" placeholder="Optional notes for this invoice">${escape(state.billingNotes)}</textarea></label>
      <button id="complete-bill" class="primary wide" ${state.cart.length ? "" : "disabled"}>Save invoice</button>
      ${state.invoice ? `<div class="saved-invoice"><b>✓ ${escape(state.invoice.invoice_no)} saved</b><span>Choose your print layout and printer in the system dialog.</span><div><button id="print-thermal" class="secondary">3-inch thermal bill</button><button id="print-a4" class="secondary">A4 GST invoice</button></div></div>` : ""}
    </aside>
  </div>`, "GST Billing", "Create tax invoices, scan barcodes and print from either printer");
}

function purchasePage(): string {
  const totals = state.purchaseLines.reduce((sum, line) => sum + line.quantity * line.unit_price * (1 + line.gst_rate / 100), 0);
  return shell(`<div class="two-col purchase-grid"><section class="panel"><div class="panel-title"><div><h2>Purchase entry</h2><p>Stock increases when you save the vendor bill</p></div></div>
    <form id="purchase-form"><div class="form-grid"><label>Vendor name<input id="vendor-name" required placeholder="Supplier / mill name"></label><label>Vendor GSTIN<input id="vendor-gstin" placeholder="33ABCDE1234F1Z5"></label><label>Bill date<input id="purchase-date" type="date" value="${today()}" required></label><label>Paid amount<input id="purchase-paid" type="number" min="0" step="0.01" value="0"></label></div>
      <div class="add-purchase-line"><select id="purchase-product"><option value="">Select an existing product</option>${state.products.map(product => `<option value="${product.id}">${escape(product.name)} · ${escape(product.unit)}</option>`).join("")}</select><input id="purchase-qty" type="number" min="0.01" step="0.01" placeholder="Quantity"><input id="purchase-rate" type="number" min="0" step="0.01" placeholder="Purchase rate"><input id="purchase-gst" type="number" min="0" step="0.01" value="5" placeholder="GST %"><button type="button" id="add-purchase-line" class="secondary">Add line</button></div>
      ${state.purchaseLines.length ? `<div class="table-wrap"><table><thead><tr><th>Product</th><th>Qty</th><th>Rate</th><th>GST</th><th class="right">Total</th><th></th></tr></thead><tbody>${state.purchaseLines.map((line, index) => `<tr><td><b>${escape(line.product.name)}</b></td><td>${number(line.quantity)} ${escape(line.product.unit)}</td><td>${rupees(line.unit_price)}</td><td>${number(line.gst_rate)}%</td><td class="right">${rupees(line.quantity * line.unit_price * (1 + line.gst_rate / 100))}</td><td><button type="button" class="icon-button danger" data-remove-purchase="${index}">×</button></td></tr>`).join("")}</tbody></table></div>` : empty("No purchase lines", "<p>Select a product and add the quantity received.</p>")}
      <label>Notes<textarea id="purchase-notes" rows="2" placeholder="Optional purchase notes"></textarea></label><div class="submit-row"><strong>Purchase total: ${rupees(totals)}</strong><button class="primary" ${state.purchaseLines.length ? "" : "disabled"}>Save purchase & update stock</button></div></form></section>
    <section class="info-card"><h2>New product?</h2><p>Create the product in Stock Management first, then return here to record its purchase and opening stock.</p><button class="secondary" data-page="stock">Open stock management</button><hr><h3>What this does</h3><p>Saving a purchase stores the vendor bill and adds each line's quantity to local stock. Nothing is sent online.</p></section></div>`, "Purchase Entry", "Record incoming stock and supplier bills");
}

function stockPage(): string {
  return shell(`<div class="list-layout"><section class="panel"><div class="panel-title"><div><h2>Product catalogue</h2><p>${state.products.length} active products · Search by barcode, name or HSN</p></div><input id="stock-search" class="small-search" placeholder="Search products"></div>
    <div class="table-wrap">${state.products.length ? `<table><thead><tr><th>Product / barcode</th><th>HSN</th><th>Stock</th><th>Reorder</th><th class="right">Purchase</th><th class="right">Sale</th></tr></thead><tbody>${state.products.map(product => `<tr class="${n(product.stock_qty) <= n(product.reorder_level) ? "low-row" : ""}"><td><b>${escape(product.name)}</b><small>${escape(product.barcode || "No barcode")}</small></td><td>${escape(product.hsn || "—")}</td><td>${number(product.stock_qty)} ${escape(product.unit)}</td><td>${number(product.reorder_level)}</td><td class="right">${rupees(product.purchase_price)}</td><td class="right">${rupees(product.sale_price)}</td></tr>`).join("")}</tbody></table>` : empty("No products added", "<p>Add your first rice or by-product below.</p>")}</div></section>
    <section class="panel product-form"><div class="panel-title"><div><h2>Add product</h2><p>Set the barcode, GST and opening stock</p></div></div><form id="product-form"><div class="form-grid one"><label>Product name<input name="name" required placeholder="e.g. Ponni Rice 25 kg"></label><label>Barcode<input name="barcode" placeholder="Scan / type barcode"></label><label>HSN / SAC<input name="hsn" placeholder="e.g. 10063010"></label><div class="form-grid two"><label>Unit<select name="unit"><option>kg</option><option>bag</option><option>piece</option><option>quintal</option></select></label><label>Opening stock<input name="stock_qty" type="number" min="0" step="0.01" value="0"></label></div><div class="form-grid two"><label>Reorder level<input name="reorder_level" type="number" min="0" step="0.01" value="0"></label><label>Purchase price<input name="purchase_price" type="number" min="0" step="0.01" value="0"></label></div><label>Sale price (before GST)<input name="sale_price" required type="number" min="0" step="0.01"></label><div class="form-grid three"><label>CGST %<input name="cgst_rate" type="number" min="0" step="0.01" value="2.5"></label><label>SGST %<input name="sgst_rate" type="number" min="0" step="0.01" value="2.5"></label><label>IGST %<input name="igst_rate" type="number" min="0" step="0.01" value="5"></label></div></div><button class="primary wide">Add product</button></form></section></div>`, "Stock Management", "Maintain products, barcodes, prices and reorder levels");
}

function customersPage(): string {
  return shell(`<div class="list-layout"><section class="panel"><div class="panel-title"><div><h2>Customer directory</h2><p>Customer GST details and current receivables</p></div><input id="customer-search" class="small-search" placeholder="Search customer"></div><div class="table-wrap">${state.customers.length ? `<table><thead><tr><th>Customer</th><th>Phone</th><th>GSTIN</th><th>State</th><th class="right">Outstanding</th></tr></thead><tbody>${state.customers.map(customer => `<tr><td><b>${escape(customer.name)}</b><small>${escape(customer.code)}</small></td><td>${escape(customer.phone || "—")}</td><td>${escape(customer.gstin || "—")}</td><td>${escape(customer.state || "—")}</td><td class="right ${n(customer.outstanding) ? "due" : ""}">${rupees(customer.outstanding)}</td></tr>`).join("")}</tbody></table>` : empty("No customers yet", "<p>Add a customer below or choose cash customer while billing.</p>")}</div></section>
    <section class="panel customer-form"><div class="panel-title"><div><h2>Add customer</h2><p>Keep GST data ready for B2B invoices</p></div></div><form id="customer-form"><div class="form-grid one"><label>Customer / company name<input name="name" required></label><label>Mobile number<input name="phone" inputmode="tel"></label><label>GSTIN<input name="gstin" maxlength="15" placeholder="Optional for B2C"></label><label>Address<textarea name="address" rows="2"></textarea></label><label>State<input name="state" value="Tamil Nadu"></label><label>Credit limit<input name="credit_limit" type="number" min="0" step="0.01" value="0"></label></div><button class="primary wide">Add customer</button></form></section></div>`, "Customer Management", "Manage buyer details, GSTINs, credit limits and dues");
}

function paymentsPage(): string {
  return shell(`<div class="list-layout"><section class="panel"><div class="panel-title"><div><h2>Payment history</h2><p>Collections recorded against customer receivables</p></div></div><div id="payment-table">Loading payments…</div></section>
  <section class="panel customer-form"><div class="panel-title"><div><h2>Record payment</h2><p>Reduces the selected customer's outstanding balance</p></div></div><form id="payment-form"><div class="form-grid one"><label>Customer<select name="customer_id" required><option value="">Select customer</option>${state.customers.filter(customer => n(customer.outstanding) > 0).map(customer => `<option value="${customer.id}">${escape(customer.name)} · Due ${rupees(customer.outstanding)}</option>`).join("")}</select></label><label>Payment date<input name="payment_date" type="date" value="${today()}"></label><label>Amount<input name="amount" required type="number" min="0.01" step="0.01"></label><label>Payment mode<select name="payment_mode"><option>Cash</option><option>UPI</option><option>Bank Transfer</option><option>Card</option></select></label><label>Reference no.<input name="reference_no" placeholder="UPI / bank ref"></label><label>Notes<textarea name="notes" rows="2"></textarea></label></div><button class="primary wide">Record payment</button></form></section></div>`, "Payment Tracking", "Track collections and keep customer dues accurate");
}

function reportsPage(data?: RecordData): string {
  const report = data || { sales: {}, purchases: {}, payments: {}, receivable: {}, gst: [], invoices: [] };
  const gstRows = report.gst as RecordData[];
  const invoiceRows = report.invoices as RecordData[];
  return shell(`<section class="panel report-filter"><form id="report-form"><label>From<input id="report-from" type="date" value="${state.reportFrom}"></label><label>To<input id="report-to" type="date" value="${state.reportTo}"></label><button class="secondary">Apply period</button><button type="button" id="export-report" class="secondary" ${invoiceRows.length ? "" : "disabled"}>Export sales CSV</button></form></section>
    <div class="stats-grid report-stats">${stat("Taxable sales", rupees((report.sales as RecordData).taxable), `${(report.sales as RecordData).invoices || 0} invoices`, "teal")}${stat("GST collected", rupees((report.sales as RecordData).gst), "CGST + SGST + IGST", "blue")}${stat("Purchase value", rupees((report.purchases as RecordData).total), `${(report.purchases as RecordData).bills || 0} vendor bills`, "orange")}${stat("Receivable", rupees((report.receivable as RecordData).total), `Payments in range: ${rupees((report.payments as RecordData).total)}`, "red")}</div>
    <div class="two-col"><section class="panel"><div class="panel-title"><div><h2>GST summary by HSN</h2><p>For the selected sales period</p></div></div>${gstRows.length ? `<div class="table-wrap"><table><thead><tr><th>HSN</th><th class="right">Taxable</th><th class="right">CGST</th><th class="right">SGST</th><th class="right">IGST</th></tr></thead><tbody>${gstRows.map(row => `<tr><td>${escape(row.hsn || "—")}</td><td class="right">${rupees(row.taxable_value)}</td><td class="right">${rupees(row.cgst)}</td><td class="right">${rupees(row.sgst)}</td><td class="right">${rupees(row.igst)}</td></tr>`).join("")}</tbody></table></div>` : empty("No GST sales in this period")}</section>
    <section class="panel"><div class="panel-title"><div><h2>Sales register</h2><p>Latest invoices in the period</p></div></div>${invoiceRows.length ? `<div class="table-wrap short"><table><thead><tr><th>Invoice</th><th>Customer</th><th class="right">Total</th><th></th></tr></thead><tbody>${invoiceRows.slice(0, 10).map(row => `<tr><td><b>${escape(row.invoice_no)}</b><small>${escape(row.invoice_date)}</small></td><td>${escape(row.customer_name)}</td><td class="right">${rupees(row.grand_total)}</td><td class="right"><button class="text-button" data-print-a4="${row.id}">A4</button></td></tr>`).join("")}</tbody></table></div>` : empty("No invoices in this period")}</section></div>`, "Reports", "Sales, GST and collection reports from your local database");
}

function backupPage(drives: Array<RecordData> = []): string {
  return shell(`<div class="backup-layout"><section class="panel backup-hero"><div class="shield">⌁</div><div><h2>Encrypted USB backup</h2><p>Your database is saved as an encrypted <b>.rmbk</b> file on a removable drive. It can be restored only through this POS using the backup password.</p><ul><li>Automatic SQLite consistency check before backup</li><li>AES-authenticated encrypted container</li><li>Restore keeps a safety copy of the current database</li></ul></div></section>
  <div class="two-col"><section class="panel"><div class="panel-title"><div><h2>Create USB backup</h2><p>Plug in a pen drive, then refresh the list.</p></div><button id="refresh-drives" class="text-button">Refresh</button></div><form id="backup-form"><label>Detected USB drive<select id="backup-drive" required><option value="">Select removable drive</option>${drives.map(drive => `<option value="${escape(drive.path)}">${escape(drive.label)} — ${escape(drive.path)}</option>`).join("")}</select></label><label>Backup password<input id="backup-password" required type="password" minlength="8" placeholder="At least 8 characters"></label><label>Confirm password<input id="backup-confirm" required type="password" minlength="8"></label><button class="primary wide">Create encrypted backup</button></form>${drives.length ? "" : `<p class="notice">No removable drive detected. Insert a USB drive and press Refresh.</p>`}</section>
  <section class="panel"><div class="panel-title"><div><h2>Restore backup</h2><p>Replaces local data after creating a safety copy.</p></div></div><form id="restore-form"><label>Backup file path<input id="restore-file" required placeholder="E:\\RajamaniPOS-YYYYMMDD-HHMMSS.rmbk"></label><label>Backup password<input id="restore-password" required type="password"></label><button class="danger-button wide">Restore encrypted backup</button></form><p class="notice">Restore only when no billing is in progress. The current database is copied safely before replacement.</p></section></div></div>`, "USB Backup & Restore", "Keep a secure, portable copy of your local POS data");
}

function settingsPage(settings: RecordData): string {
  return shell(`<div class="settings-wrap"><section class="panel settings-form"><div class="panel-title"><div><h2>Business profile</h2><p>This appears on GST invoices and printed bills</p></div></div><form id="settings-form"><div class="form-grid two"><label>Business name<input name="business_name" required value="${escape(settings.business_name)}"></label><label>Tagline <small>(shown under logo)</small><input name="tagline" placeholder="e.g. QUALITY RICE & AGRO PRODUCTS" value="${escape(settings.tagline)}"></label></div><div class="form-grid three"><label>Phone<input name="phone" value="${escape(settings.phone)}"></label><label>Email<input name="email" type="email" placeholder="billing@ricemill.in" value="${escape(settings.email)}"></label><label>Website<input name="website" placeholder="ricemill.in" value="${escape(settings.website)}"></label></div><label>Address<textarea name="address" rows="2">${escape(settings.address)}</textarea></label><div class="form-grid three"><label>GSTIN<input name="gstin" maxlength="15" value="${escape(settings.gstin)}"></label><label>State<input name="state" value="${escape(settings.state)}"></label><label>State code<input name="state_code" value="${escape(settings.state_code)}"></label></div><div class="form-grid two"><label>Financial year<input name="fiscal_year" value="${escape(settings.fiscal_year)}"></label><label>Invoice prefix<input name="invoice_prefix" value="${escape(settings.invoice_prefix)}"></label></div><label>Default invoice note / terms<textarea name="invoice_terms" rows="2" placeholder="Default note printed at the bottom of A4 invoices">${escape(settings.invoice_terms)}</textarea></label><button class="primary">Save business profile</button></form></section><section class="info-card"><h2>Printer setup</h2><p>Connect the 3-inch thermal printer and A4 printer in Windows Settings. When you print a completed bill, select the correct printer in the native print dialog.</p><hr><h3>Data location</h3><p>On Windows, the encrypted local database resides under <code>%LOCALAPPDATA%\RajamaniRiceMillPOS</code>. Use USB Backup rather than copying live database files.</p></section></div>`, "Settings", "Configure your business information and invoice numbering");
}

async function render(): Promise<void> {
  try {
    let html = "";
    if (state.page === "dashboard") html = await dashboardPage();
    else if (state.page === "billing") { await loadLookups(); html = billingPage(); }
    else if (state.page === "purchase") { await loadLookups(); html = purchasePage(); }
    else if (state.page === "stock") { await loadLookups(); html = stockPage(); }
    else if (state.page === "customers") { await loadLookups(); html = customersPage(); }
    else if (state.page === "payments") { await loadLookups(); html = paymentsPage(); }
    else if (state.page === "reports") { html = reportsPage(await api<RecordData>(`/reports?from=${state.reportFrom}&to=${state.reportTo}`)); }
    else if (state.page === "backup") { html = backupPage(await api<Array<RecordData>>("/backup/drives")); }
    else html = settingsPage(await api<RecordData>("/settings"));
    app.innerHTML = html;
    bind();
    if (state.page === "payments") void renderPayments();
  } catch (error) {
    const startCommand = navigator.userAgent.includes("Windows") ? "py -3 backend\\app.py" : "python3 backend/app.py";
    app.innerHTML = `<main class="connection-error"><div class="brand-mark">R</div><h1>Local POS service is not running</h1><p>${escape(error instanceof Error ? error.message : error)}</p><code>${startCommand}</code><button class="primary" id="retry">Retry connection</button></main>`;
    input<HTMLButtonElement>("retry").onclick = () => void render();
  }
}

function addProduct(id: number): void {
  const product = state.products.find(item => item.id === id);
  if (!product) return;
  const existing = state.cart.find(item => item.product.id === id);
  if (existing) existing.quantity += 1; else state.cart.push({ product, quantity: 1, discountPercent: 0, description: "" });
  state.billingQuery = "";
  state.invoice = undefined;
  void render();
}

function formData(form: HTMLFormElement): RecordData {
  return Object.fromEntries(new FormData(form).entries());
}

function bind(): void {
  document.querySelectorAll<HTMLButtonElement>("[data-page]").forEach(button => button.onclick = () => { state.page = button.dataset.page as Page; void render(); });
  document.querySelectorAll<HTMLButtonElement>("[data-print-a4]").forEach(button => button.onclick = () => void printInvoiceById(n(button.dataset.printA4), "a4"));
  document.querySelectorAll<HTMLButtonElement>("[data-add-product]").forEach(button => button.onclick = () => addProduct(n(button.dataset.addProduct)));
  document.querySelectorAll<HTMLButtonElement>("[data-remove-cart]").forEach(button => button.onclick = () => { state.cart.splice(n(button.dataset.removeCart), 1); state.invoice = undefined; void render(); });
  document.querySelectorAll<HTMLInputElement>("[data-qty]").forEach(field => field.onchange = () => { const line = state.cart[n(field.dataset.qty)]; if (line) line.quantity = Math.max(0.01, n(field.value)); state.invoice = undefined; void render(); });
  document.querySelectorAll<HTMLInputElement>("[data-disc]").forEach(field => field.onchange = () => { const line = state.cart[n(field.dataset.disc)]; if (line) line.discountPercent = Math.min(Math.max(n(field.value), 0), 100); state.invoice = undefined; void render(); });
  document.querySelectorAll<HTMLInputElement>("[data-desc]").forEach(field => field.oninput = () => { const line = state.cart[n(field.dataset.desc)]; if (line) line.description = field.value; });

  const search = document.querySelector<HTMLInputElement>("#bill-search");
  if (search) {
    search.oninput = () => { state.billingQuery = search.value; const region = document.querySelector(".product-suggestions"); if (region) { const matches = state.products.filter(product => `${product.name} ${product.barcode} ${product.hsn}`.toLowerCase().includes(search.value.toLowerCase())).slice(0, 8); region.innerHTML = matches.map(product => `<button class="product-pick" data-add-product="${product.id}"><span>${escape(product.name)}</span><small>${escape(product.barcode || "No barcode")} · ${number(product.stock_qty)} ${escape(product.unit)}</small><b>${rupees(product.sale_price)}</b></button>`).join("") || `<p class="muted">No matching product.</p>`; region.querySelectorAll<HTMLButtonElement>("[data-add-product]").forEach(button => button.onclick = () => addProduct(n(button.dataset.addProduct))); } };
    search.onkeydown = event => { if (event.key === "Enter") { event.preventDefault(); const exact = state.products.find(product => product.barcode === search.value.trim()) || state.products.find(product => product.name.toLowerCase().includes(search.value.toLowerCase())); if (exact) addProduct(exact.id); else toast("No matching barcode or product"); } };
    input<HTMLButtonElement>("add-first").onclick = () => { const product = state.products.find(item => `${item.name} ${item.barcode} ${item.hsn}`.toLowerCase().includes(search.value.toLowerCase())); if (product) addProduct(product.id); else toast("Choose a product first"); };
  }
  const billCustomer = document.querySelector<HTMLSelectElement>("#bill-customer");
  if (billCustomer) billCustomer.onchange = () => {
    state.billingCustomerId = billCustomer.value;
    const selected = state.customers.find(customer => String(customer.id) === billCustomer.value);
    if (selected) {
      state.billingCustomerName = selected.name;
      state.billingCustomerPhone = selected.phone;
      state.billingCustomerGstin = selected.gstin || "";
      state.billingCustomerAddress = selected.address || "";
      state.billingPlaceOfSupply = selected.state || "";
    } else {
      state.billingCustomerName = "";
      state.billingCustomerPhone = "";
      state.billingCustomerGstin = "";
      state.billingCustomerAddress = "";
      state.billingPlaceOfSupply = "";
    }
    void render();
  };
  const bindVal = (id: string, onChange: (value: string) => void, rerender = false) => {
    const field = document.querySelector<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(`#${id}`);
    if (!field) return;
    const eventName = field.type === "date" || field.tagName === "SELECT" ? "onchange" : "oninput";
    field[eventName] = () => { onChange(field.value); if (rerender) void render(); };
  };
  bindVal("bill-customer-name", v => { state.billingCustomerName = v; });
  bindVal("bill-customer-phone", v => { state.billingCustomerPhone = v; });
  bindVal("bill-customer-gstin", v => { state.billingCustomerGstin = v; });
  bindVal("bill-customer-address", v => { state.billingCustomerAddress = v; });
  const saveCustCheck = document.querySelector<HTMLInputElement>("#bill-save-customer");
  if (saveCustCheck) saveCustCheck.onchange = () => { state.billingSaveCustomer = saveCustCheck.checked; };
  bindVal("bill-date", v => { state.billingDate = v; });
  bindVal("bill-due-date", v => { state.billingDueDate = v; });
  bindVal("bill-po-number", v => { state.billingPoNumber = v; });
  bindVal("bill-po-date", v => { state.billingPoDate = v; });
  bindVal("bill-contact-person", v => { state.billingContactPerson = v; });
  bindVal("bill-place-supply", v => { state.billingPlaceOfSupply = v; });
  bindVal("bill-shipping-method", v => { state.billingShippingMethod = v; });
  bindVal("bill-waybill", v => { state.billingWaybillNo = v; });
  bindVal("bill-lr", v => { state.billingLrNo = v; });
  bindVal("bill-delivery-note", v => { state.billingDeliveryNote = v; });
  bindVal("bill-vehicle", v => { state.billingVehicleNo = v; });
  bindVal("bill-shipping-charge", v => { state.billingShippingCharge = v; }, true);
  bindVal("bill-shipping-gst", v => { state.billingShippingGstRate = v; }, true);
  bindVal("bill-payment", v => { state.billingPaymentMode = v; });
  bindVal("bill-paid", v => { state.billingPaidAmount = v; });
  bindVal("bill-notes", v => { state.billingNotes = v; });
  const complete = document.querySelector<HTMLButtonElement>("#complete-bill");
  const interstateCheck = document.querySelector<HTMLInputElement>("#bill-interstate");
  if (interstateCheck) interstateCheck.onchange = () => { state.billingInterstate = interstateCheck.checked; void render(); };
  if (complete) complete.onclick = async () => {
    try {
      const invoice = await api<Invoice>("/invoices", { method: "POST", body: JSON.stringify({
        customer_id: state.billingCustomerId || null,
        customer_name: state.billingCustomerName,
        customer_phone: state.billingCustomerPhone,
        customer_gstin: state.billingCustomerGstin,
        customer_address: state.billingCustomerAddress,
        save_customer_to_directory: state.billingSaveCustomer,
        invoice_date: state.billingDate,
        due_date: state.billingDueDate,
        po_number: state.billingPoNumber,
        po_date: state.billingPoDate,
        contact_person: state.billingContactPerson,
        place_of_supply: state.billingPlaceOfSupply,
        waybill_no: state.billingWaybillNo,
        lr_no: state.billingLrNo,
        delivery_note: state.billingDeliveryNote,
        vehicle_no: state.billingVehicleNo,
        shipping_method: state.billingShippingMethod,
        shipping_charge: state.billingShippingCharge,
        shipping_gst_rate: state.billingShippingGstRate,
        payment_mode: state.billingPaymentMode,
        paid_amount: state.billingPaidAmount,
        is_interstate: state.billingInterstate,
        notes: state.billingNotes,
        items: state.cart.map(item => ({ product_id: item.product.id, quantity: item.quantity, discount_percent: item.discountPercent, description: item.description })),
      }) });
      state.invoice = invoice;
      state.cart = [];
      state.billingInterstate = false;
      state.billingCustomerId = "";
      state.billingCustomerName = "";
      state.billingCustomerPhone = "";
      state.billingCustomerGstin = "";
      state.billingCustomerAddress = "";
      state.billingSaveCustomer = true;
      state.billingDate = today();
      state.billingDueDate = "";
      state.billingPoNumber = "";
      state.billingPoDate = "";
      state.billingContactPerson = "";
      state.billingPlaceOfSupply = "";
      state.billingWaybillNo = "";
      state.billingLrNo = "";
      state.billingDeliveryNote = "";
      state.billingVehicleNo = "";
      state.billingShippingMethod = "";
      state.billingShippingCharge = "0";
      state.billingShippingGstRate = "0";
      state.billingPaymentMode = "Cash";
      state.billingPaidAmount = "0";
      state.billingNotes = "";
      toast(`Invoice ${invoice.invoice_no} saved successfully`);
      void render();
    } catch (error) { toast(error instanceof Error ? error.message : "Could not save invoice"); }
  };
  document.querySelector<HTMLButtonElement>("#print-thermal")?.addEventListener("click", () => state.invoice && printInvoice(state.invoice, "thermal"));
  document.querySelector<HTMLButtonElement>("#print-a4")?.addEventListener("click", () => state.invoice && printInvoice(state.invoice, "a4"));

  const productForm = document.querySelector<HTMLFormElement>("#product-form");
  if (productForm) productForm.onsubmit = async event => { event.preventDefault(); try { await api<Product>("/products", { method: "POST", body: JSON.stringify(formData(productForm)) }); toast("Product added"); void render(); } catch (error) { toast(error instanceof Error ? error.message : "Could not add product"); } };
  const customerForm = document.querySelector<HTMLFormElement>("#customer-form");
  if (customerForm) customerForm.onsubmit = async event => { event.preventDefault(); try { await api<Customer>("/customers", { method: "POST", body: JSON.stringify(formData(customerForm)) }); toast("Customer added"); void render(); } catch (error) { toast(error instanceof Error ? error.message : "Could not add customer"); } };
  bindFilter("stock-search", "products"); bindFilter("customer-search", "customers");

  input<HTMLButtonElement>("add-purchase-line")?.addEventListener("click", () => { const product = state.products.find(item => item.id === n(input<HTMLSelectElement>("purchase-product").value)); const quantity = n(input<HTMLInputElement>("purchase-qty").value); const unitPrice = n(input<HTMLInputElement>("purchase-rate").value); if (!product || quantity <= 0) return toast("Select a product and quantity"); state.purchaseLines.push({ product, quantity, unit_price: unitPrice, gst_rate: n(input<HTMLInputElement>("purchase-gst").value) }); void render(); });
  document.querySelectorAll<HTMLButtonElement>("[data-remove-purchase]").forEach(button => button.onclick = () => { state.purchaseLines.splice(n(button.dataset.removePurchase), 1); void render(); });
  const purchaseForm = document.querySelector<HTMLFormElement>("#purchase-form");
  if (purchaseForm) purchaseForm.onsubmit = async event => { event.preventDefault(); try { const fields = formData(purchaseForm); await api("/purchases", { method: "POST", body: JSON.stringify({ ...fields, items: state.purchaseLines.map(line => ({ product_id: line.product.id, product_name: line.product.name, quantity: line.quantity, unit_price: line.unit_price, gst_rate: line.gst_rate })) }) }); state.purchaseLines = []; toast("Purchase saved and stock updated"); void render(); } catch (error) { toast(error instanceof Error ? error.message : "Could not save purchase"); } };

  const paymentForm = document.querySelector<HTMLFormElement>("#payment-form");
  if (paymentForm) paymentForm.onsubmit = async event => { event.preventDefault(); try { await api("/payments", { method: "POST", body: JSON.stringify(formData(paymentForm)) }); toast("Payment recorded"); void render(); } catch (error) { toast(error instanceof Error ? error.message : "Could not record payment"); } };
  const reportForm = document.querySelector<HTMLFormElement>("#report-form");
  if (reportForm) reportForm.onsubmit = event => { event.preventDefault(); state.reportFrom = input<HTMLInputElement>("report-from").value; state.reportTo = input<HTMLInputElement>("report-to").value; void render(); };
  input<HTMLButtonElement>("export-report")?.addEventListener("click", () => void exportSalesCsv());
  input<HTMLButtonElement>("refresh-drives")?.addEventListener("click", () => void render());
  const backupForm = document.querySelector<HTMLFormElement>("#backup-form");
  if (backupForm) backupForm.onsubmit = async event => { event.preventDefault(); const password = input<HTMLInputElement>("backup-password").value; if (password !== input<HTMLInputElement>("backup-confirm").value) return toast("Backup passwords do not match"); try { const result = await api<RecordData>("/backup/create", { method: "POST", body: JSON.stringify({ drive_path: input<HTMLSelectElement>("backup-drive").value, password }) }); toast(`Encrypted backup created: ${result.file}`); } catch (error) { toast(error instanceof Error ? error.message : "Could not create backup"); } };
  const restoreForm = document.querySelector<HTMLFormElement>("#restore-form");
  if (restoreForm) restoreForm.onsubmit = async event => { event.preventDefault(); if (!window.confirm("Restore will replace the currently active local database. Continue?")) return; try { await api("/backup/restore", { method: "POST", body: JSON.stringify({ backup_file: input<HTMLInputElement>("restore-file").value, password: input<HTMLInputElement>("restore-password").value }) }); toast("Backup restored. Restart the app before billing."); } catch (error) { toast(error instanceof Error ? error.message : "Could not restore backup"); } };
  const settingsForm = document.querySelector<HTMLFormElement>("#settings-form");
  if (settingsForm) settingsForm.onsubmit = async event => { event.preventDefault(); try { await api("/settings", { method: "POST", body: JSON.stringify(formData(settingsForm)) }); toast("Business profile saved"); } catch (error) { toast(error instanceof Error ? error.message : "Could not save settings"); } };
}

function bindFilter(id: string, kind: "products" | "customers"): void {
  const field = document.querySelector<HTMLInputElement>(`#${id}`);
  if (!field) return;
  field.oninput = () => { const text = field.value.toLowerCase(); document.querySelectorAll<HTMLTableRowElement>("tbody tr").forEach(row => { row.hidden = !row.innerText.toLowerCase().includes(text); }); };
}

async function renderPayments(): Promise<void> {
  try {
    const payments = await api<RecordData[]>("/payments");
    const holder = document.querySelector<HTMLDivElement>("#payment-table");
    if (!holder) return;
    holder.innerHTML = payments.length ? `<div class="table-wrap"><table><thead><tr><th>Date</th><th>Customer</th><th>Mode</th><th>Reference</th><th class="right">Amount</th></tr></thead><tbody>${payments.map(payment => `<tr><td>${escape(payment.payment_date)}</td><td><b>${escape(payment.customer_name)}</b></td><td>${escape(payment.payment_mode)}</td><td>${escape(payment.reference_no || "—")}</td><td class="right"><b>${rupees(payment.amount)}</b></td></tr>`).join("")}</tbody></table></div>` : empty("No payments recorded yet");
  } catch (error) { toast(error instanceof Error ? error.message : "Could not load payments"); }
}

async function exportSalesCsv(): Promise<void> {
  try {
    const report = await api<RecordData>(`/reports?from=${state.reportFrom}&to=${state.reportTo}`);
    const rows = report.invoices as RecordData[];
    const headers = ["Invoice No", "Date", "Customer", "GSTIN", "Taxable", "CGST", "SGST", "IGST", "Grand Total"];
    const csv = [headers, ...rows.map(row => [row.invoice_no, row.invoice_date, row.customer_name, row.customer_gstin, row.subtotal, row.cgst_total, row.sgst_total, row.igst_total, row.grand_total])].map(row => row.map(value => `"${String(value ?? "").replaceAll('"', '""')}"`).join(",")).join("\n");
    const link = document.createElement("a"); link.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" })); link.download = `rajamani-sales-${state.reportFrom}-to-${state.reportTo}.csv`; link.click(); URL.revokeObjectURL(link.href);
  } catch (error) { toast(error instanceof Error ? error.message : "Could not export report"); }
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
    printInvoice(invoice, format);
  } catch (error) {
    toast(error instanceof Error ? error.message : "Could not load invoice");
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
    <script>window.onload=()=>window.print()<\/script>
  </body></html>`;
}

function buildThermalInvoiceHtml(invoice: Invoice): string {
  const business = invoice.business || {};
  const thermalRows = invoice.items.map(item => `<tr><td>${escape(item.product_name)}<br><small>${number(item.quantity)} × ${rupees(item.unit_price)}${n(item.discount_percent) > 0 ? ` (-${number(item.discount_percent)}%)` : ""}</small></td><td style="text-align:right">${rupees(item.line_total)}</td></tr>`).join("");
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escape(invoice.invoice_no)}</title><style>
    @page { size: 80mm auto; margin: 3mm; } * { box-sizing:border-box } body { font-family: Arial, sans-serif; color:#111; margin:0; font-size:11px; width:74mm } h1,h2,p { margin:0 } .center{text-align:center}.head{border-bottom:1px solid #111;padding-bottom:8px;margin-bottom:8px}.name{font-size:15px;font-weight:700}.meta{display:flex;justify-content:space-between;gap:8px;margin:9px 0}.box{border:1px solid #111;padding:6px;flex:1}.box p{line-height:1.45}table{width:100%;border-collapse:collapse;margin:8px 0}th,td{padding:5px 3px;vertical-align:top;text-align:left;border-bottom:1px dashed #777}th{text-transform:uppercase;font-size:10px}.right{text-align:right}.total{margin-left:auto;width:100%;border-top:1px solid #111;padding-top:5px}.total div{display:flex;justify-content:space-between;padding:2px 0}.grand{font-size:15px;font-weight:bold;border-top:1px solid #111;margin-top:4px;padding-top:5px}.foot{margin-top:14px;text-align:center;font-size:10px}small{color:#333}</style></head><body>
    <div class="head center"><div class="name">${escape(business.business_name || "Rajamani Rice Mill")}</div><p>${escape(business.address || "")} ${business.phone ? `· ${escape(business.phone)}` : ""}</p>${business.gstin ? `<p>GSTIN: ${escape(business.gstin)} · State: ${escape(business.state || "")}</p>` : ""}<h2>GST BILL</h2></div>
    <div class="meta"><div class="box"><b>Invoice</b><p>${escape(invoice.invoice_no)}<br>${escape(invoice.invoice_date)}</p></div><div class="box"><b>Bill to</b><p>${escape(invoice.customer_name)}${invoice.customer_phone ? `<br>${escape(invoice.customer_phone)}` : ""}${invoice.customer_gstin ? `<br>GSTIN: ${escape(invoice.customer_gstin)}` : ""}${invoice.customer_address ? `<br>${escape(invoice.customer_address)}` : ""}</p></div></div>
    <table><thead><tr><th>Item</th><th class="right">Amount</th></tr></thead><tbody>${thermalRows}</tbody></table>
    <div class="total"><div><span>Taxable value</span><span>${rupees(invoice.subtotal)}</span></div>${n(invoice.cgst_total) ? `<div><span>CGST</span><span>${rupees(invoice.cgst_total)}</span></div>` : ""}${n(invoice.sgst_total) ? `<div><span>SGST</span><span>${rupees(invoice.sgst_total)}</span></div>` : ""}${n(invoice.igst_total) ? `<div><span>IGST</span><span>${rupees(invoice.igst_total)}</span></div>` : ""}${n(invoice.discount_total) ? `<div><span>Discount</span><span>-${rupees(invoice.discount_total)}</span></div>` : ""}<div><span>Round off</span><span>${rupees(invoice.round_off)}</span></div><div class="grand"><span>Grand total</span><span>${rupees(invoice.grand_total)}</span></div>${n(invoice.paid_amount) ? `<div><span>Paid (${escape(invoice.payment_mode)})</span><span>${rupees(invoice.paid_amount)}</span></div>` : ""}${n(invoice.balance_amount) ? `<div><span>Balance due</span><span>${rupees(invoice.balance_amount)}</span></div>` : ""}</div>
    <p class="foot">Thank you for your business · Computer generated invoice</p><script>window.onload=()=>window.print()<\/script></body></html>`;
}

function printInvoice(invoice: Invoice, format: "thermal" | "a4"): void {
  const windowRef = window.open("", "_blank", "width=960,height=780");
  if (!windowRef) return toast("Allow pop-ups to print the invoice");
  windowRef.document.write(format === "a4" ? buildA4InvoiceHtml(invoice) : buildThermalInvoiceHtml(invoice));
  windowRef.document.close();
}

void render();
