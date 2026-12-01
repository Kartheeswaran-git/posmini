"""Local-only API for Rajamani Rice Mill POS.

Run during development with: python3 backend/app.py
The packaged Windows version starts this API as a Tauri sidecar. It never
listens on the network; the webview talks to 127.0.0.1 only.
"""

from __future__ import annotations

import base64
import hashlib
import json
import os
import shutil
import sqlite3
import subprocess
import sys
import tempfile
from datetime import datetime
from decimal import Decimal, ROUND_HALF_UP
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Callable
from urllib.parse import parse_qs, urlparse
from zoneinfo import ZoneInfo

try:
    from cryptography.fernet import Fernet, InvalidToken
except ImportError:  # Makes non-backup POS functions usable before dependency install.
    Fernet = None  # type: ignore[assignment,misc]
    InvalidToken = ValueError

APP_NAME = "Rajamani Rice Mill POS"
PORT = int(os.environ.get("RAJAMANI_API_PORT", "8765"))
MAGIC = b"RMBK2"
IST = ZoneInfo("Asia/Kolkata")


def data_directory() -> Path:
    configured = os.environ.get("RAJAMANI_DATA_DIR")
    if configured:
        root = Path(configured)
    elif sys.platform == "win32":
        root = Path(os.environ.get("LOCALAPPDATA", Path.home())) / "RajamaniRiceMillPOS"
    else:
        root = Path(__file__).resolve().parent / "data"
    root.mkdir(parents=True, exist_ok=True)
    return root


DATA_DIR = data_directory()
DB_PATH = DATA_DIR / "rajamani_pos.db"


def india_now() -> datetime:
    return datetime.now(IST)


def now() -> str:
    return india_now().isoformat(timespec="seconds")


def money(value: Any) -> float:
    return float(Decimal(str(value or 0)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP))


def db() -> sqlite3.Connection:
    connection = sqlite3.connect(DB_PATH, timeout=30)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys = ON")
    connection.execute("PRAGMA journal_mode = WAL")
    return connection


SCHEMA = """
CREATE TABLE IF NOT EXISTS settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  business_name TEXT NOT NULL DEFAULT 'Rajamani Rice Mill',
  tagline TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '', website TEXT NOT NULL DEFAULT '',
  gstin TEXT NOT NULL DEFAULT '', state TEXT NOT NULL DEFAULT 'Tamil Nadu',
  state_code TEXT NOT NULL DEFAULT '33', fiscal_year TEXT NOT NULL DEFAULT '2026-27',
  invoice_prefix TEXT NOT NULL DEFAULT 'RRM',
  invoice_terms TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS customers (
  id INTEGER PRIMARY KEY, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '', gstin TEXT NOT NULL DEFAULT '', address TEXT NOT NULL DEFAULT '',
  state TEXT NOT NULL DEFAULT '', credit_limit REAL NOT NULL DEFAULT 0,
  outstanding REAL NOT NULL DEFAULT 0, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS products (
  id INTEGER PRIMARY KEY, barcode TEXT UNIQUE, name TEXT NOT NULL, hsn TEXT NOT NULL DEFAULT '',
  unit TEXT NOT NULL DEFAULT 'kg', stock_qty REAL NOT NULL DEFAULT 0,
  reorder_level REAL NOT NULL DEFAULT 0, purchase_price REAL NOT NULL DEFAULT 0,
  sale_price REAL NOT NULL DEFAULT 0, cgst_rate REAL NOT NULL DEFAULT 2.5,
  sgst_rate REAL NOT NULL DEFAULT 2.5, igst_rate REAL NOT NULL DEFAULT 5,
  active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS purchases (
  id INTEGER PRIMARY KEY, purchase_no TEXT NOT NULL UNIQUE, vendor_name TEXT NOT NULL,
  vendor_gstin TEXT NOT NULL DEFAULT '', bill_date TEXT NOT NULL, subtotal REAL NOT NULL,
  tax_total REAL NOT NULL, grand_total REAL NOT NULL, paid_amount REAL NOT NULL DEFAULT 0,
  notes TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS purchase_items (
  id INTEGER PRIMARY KEY, purchase_id INTEGER NOT NULL REFERENCES purchases(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES products(id), product_name TEXT NOT NULL, hsn TEXT NOT NULL DEFAULT '',
  quantity REAL NOT NULL, unit_price REAL NOT NULL, gst_rate REAL NOT NULL DEFAULT 0,
  line_total REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS invoices (
  id INTEGER PRIMARY KEY, invoice_no TEXT NOT NULL UNIQUE, invoice_date TEXT NOT NULL,
  due_date TEXT NOT NULL DEFAULT '', po_number TEXT NOT NULL DEFAULT '', po_date TEXT NOT NULL DEFAULT '',
  customer_id INTEGER REFERENCES customers(id), customer_name TEXT NOT NULL, customer_phone TEXT NOT NULL DEFAULT '',
  customer_gstin TEXT NOT NULL DEFAULT '', customer_address TEXT NOT NULL DEFAULT '',
  customer_state TEXT NOT NULL DEFAULT '', contact_person TEXT NOT NULL DEFAULT '',
  place_of_supply TEXT NOT NULL DEFAULT '', waybill_no TEXT NOT NULL DEFAULT '',
  lr_no TEXT NOT NULL DEFAULT '', delivery_note TEXT NOT NULL DEFAULT '',
  vehicle_no TEXT NOT NULL DEFAULT '', shipping_method TEXT NOT NULL DEFAULT '',
  is_interstate INTEGER NOT NULL DEFAULT 0,
  gross_total REAL NOT NULL DEFAULT 0, discount_total REAL NOT NULL DEFAULT 0,
  shipping_charge REAL NOT NULL DEFAULT 0, shipping_gst_rate REAL NOT NULL DEFAULT 0,
  shipping_tax REAL NOT NULL DEFAULT 0,
  subtotal REAL NOT NULL, cgst_total REAL NOT NULL DEFAULT 0, sgst_total REAL NOT NULL DEFAULT 0,
  igst_total REAL NOT NULL DEFAULT 0, round_off REAL NOT NULL DEFAULT 0, grand_total REAL NOT NULL,
  paid_amount REAL NOT NULL DEFAULT 0, balance_amount REAL NOT NULL DEFAULT 0,
  payment_mode TEXT NOT NULL DEFAULT 'Cash', notes TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS invoice_items (
  id INTEGER PRIMARY KEY, invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  product_id INTEGER REFERENCES products(id), barcode TEXT NOT NULL DEFAULT '', product_name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '', hsn TEXT NOT NULL DEFAULT '', quantity REAL NOT NULL, unit TEXT NOT NULL DEFAULT 'kg',
  unit_price REAL NOT NULL, discount_percent REAL NOT NULL DEFAULT 0, discount_amount REAL NOT NULL DEFAULT 0,
  taxable_value REAL NOT NULL, cgst_rate REAL NOT NULL DEFAULT 0,
  cgst_amount REAL NOT NULL DEFAULT 0, sgst_rate REAL NOT NULL DEFAULT 0, sgst_amount REAL NOT NULL DEFAULT 0,
  igst_rate REAL NOT NULL DEFAULT 0, igst_amount REAL NOT NULL DEFAULT 0, line_total REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY, payment_date TEXT NOT NULL, customer_id INTEGER REFERENCES customers(id),
  customer_name TEXT NOT NULL, invoice_id INTEGER REFERENCES invoices(id), amount REAL NOT NULL,
  payment_mode TEXT NOT NULL, reference_no TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_products_barcode ON products(barcode);
CREATE INDEX IF NOT EXISTS idx_invoices_date ON invoices(invoice_date);
CREATE INDEX IF NOT EXISTS idx_payments_date ON payments(payment_date);
"""


MIGRATIONS: dict[str, dict[str, str]] = {
    "settings": {
        "tagline": "TEXT NOT NULL DEFAULT ''",
        "email": "TEXT NOT NULL DEFAULT ''",
        "website": "TEXT NOT NULL DEFAULT ''",
        "invoice_terms": "TEXT NOT NULL DEFAULT ''",
    },
    "invoices": {
        "due_date": "TEXT NOT NULL DEFAULT ''",
        "po_number": "TEXT NOT NULL DEFAULT ''",
        "po_date": "TEXT NOT NULL DEFAULT ''",
        "contact_person": "TEXT NOT NULL DEFAULT ''",
        "place_of_supply": "TEXT NOT NULL DEFAULT ''",
        "waybill_no": "TEXT NOT NULL DEFAULT ''",
        "lr_no": "TEXT NOT NULL DEFAULT ''",
        "delivery_note": "TEXT NOT NULL DEFAULT ''",
        "vehicle_no": "TEXT NOT NULL DEFAULT ''",
        "shipping_method": "TEXT NOT NULL DEFAULT ''",
        "gross_total": "REAL NOT NULL DEFAULT 0",
        "discount_total": "REAL NOT NULL DEFAULT 0",
        "shipping_charge": "REAL NOT NULL DEFAULT 0",
        "shipping_gst_rate": "REAL NOT NULL DEFAULT 0",
        "shipping_tax": "REAL NOT NULL DEFAULT 0",
    },
    "invoice_items": {
        "description": "TEXT NOT NULL DEFAULT ''",
        "discount_percent": "REAL NOT NULL DEFAULT 0",
        "discount_amount": "REAL NOT NULL DEFAULT 0",
    },
}


def ensure_columns(con: sqlite3.Connection) -> None:
    for table, columns in MIGRATIONS.items():
        existing = {row[1] for row in con.execute(f"PRAGMA table_info({table})")}
        for column, ddl in columns.items():
            if column not in existing:
                con.execute(f"ALTER TABLE {table} ADD COLUMN {column} {ddl}")


def initialise() -> None:
    with db() as con:
        con.executescript(SCHEMA)
        ensure_columns(con)
        con.execute("INSERT OR IGNORE INTO settings (id) VALUES (1)")


def rows(cursor: sqlite3.Cursor) -> list[dict[str, Any]]:
    return [dict(row) for row in cursor.fetchall()]


def one(cursor: sqlite3.Cursor) -> dict[str, Any] | None:
    row = cursor.fetchone()
    return dict(row) if row else None


def next_number(con: sqlite3.Connection, table: str, column: str, prefix: str) -> str:
    year = india_now().strftime("%y%m")
    count = con.execute(f"SELECT COUNT(*) FROM {table} WHERE {column} LIKE ?", (f"{prefix}-{year}-%",)).fetchone()[0]
    return f"{prefix}-{year}-{count + 1:04d}"


def customer_code(con: sqlite3.Connection) -> str:
    count = con.execute("SELECT COUNT(*) FROM customers").fetchone()[0]
    return f"CUS-{count + 1:04d}"


def payload_text(handler: BaseHTTPRequestHandler) -> dict[str, Any]:
    length = int(handler.headers.get("Content-Length", "0"))
    try:
        return json.loads(handler.rfile.read(length) or b"{}")
    except json.JSONDecodeError as error:
        raise ValueError("Invalid JSON request") from error


def require(value: Any, label: str) -> str:
    if not str(value or "").strip():
        raise ValueError(f"{label} is required")
    return str(value).strip()


def get_settings() -> dict[str, Any]:
    with db() as con:
        return one(con.execute("SELECT * FROM settings WHERE id = 1")) or {}


def save_settings(data: dict[str, Any]) -> dict[str, Any]:
    allowed = ["business_name", "tagline", "address", "phone", "email", "website", "gstin", "state", "state_code", "fiscal_year", "invoice_prefix", "invoice_terms"]
    fields = {key: str(data[key]).strip() for key in allowed if key in data}
    if not fields:
        return get_settings()
    with db() as con:
        con.execute("UPDATE settings SET " + ", ".join(f"{key} = ?" for key in fields) + " WHERE id = 1", tuple(fields.values()))
    return get_settings()


def dashboard() -> dict[str, Any]:
    today = india_now().date().isoformat()
    with db() as con:
        sales = one(con.execute("SELECT COUNT(*) count, COALESCE(SUM(grand_total), 0) amount FROM invoices WHERE invoice_date = ?", (today,))) or {}
        stock = one(con.execute("SELECT COUNT(*) count, COALESCE(SUM(stock_qty * purchase_price), 0) amount FROM products WHERE active = 1")) or {}
        due = one(con.execute("SELECT COUNT(*) count, COALESCE(SUM(outstanding), 0) amount FROM customers WHERE outstanding > 0")) or {}
        low = rows(con.execute("SELECT id, name, stock_qty, reorder_level, unit FROM products WHERE active = 1 AND stock_qty <= reorder_level ORDER BY stock_qty ASC LIMIT 8"))
        recent = rows(con.execute("SELECT id, invoice_no, invoice_date, customer_name, grand_total, paid_amount, balance_amount FROM invoices ORDER BY id DESC LIMIT 8"))
    return {"today": today, "sales": sales, "stock": stock, "due": due, "low_stock": low, "recent_invoices": recent}


def list_products(query: str = "") -> list[dict[str, Any]]:
    term = f"%{query.strip()}%"
    with db() as con:
        return rows(con.execute("""SELECT * FROM products WHERE active = 1 AND
          (name LIKE ? OR barcode LIKE ? OR hsn LIKE ?) ORDER BY name""", (term, term, term)))


def save_product(data: dict[str, Any], product_id: int | None = None) -> dict[str, Any]:
    name = require(data.get("name"), "Product name")
    fields = {
        "barcode": str(data.get("barcode") or "").strip() or None, "name": name,
        "hsn": str(data.get("hsn") or "").strip(), "unit": str(data.get("unit") or "kg").strip(),
        "stock_qty": money(data.get("stock_qty")), "reorder_level": money(data.get("reorder_level")),
        "purchase_price": money(data.get("purchase_price")), "sale_price": money(data.get("sale_price")),
        "cgst_rate": money(data.get("cgst_rate", 2.5)), "sgst_rate": money(data.get("sgst_rate", 2.5)),
        "igst_rate": money(data.get("igst_rate", 5)), "updated_at": now(),
    }
    with db() as con:
        if product_id:
            found = one(con.execute("SELECT id FROM products WHERE id = ?", (product_id,)))
            if not found:
                raise ValueError("Product not found")
            con.execute("UPDATE products SET " + ", ".join(f"{key} = ?" for key in fields) + " WHERE id = ?", (*fields.values(), product_id))
        else:
            con.execute("INSERT INTO products (barcode,name,hsn,unit,stock_qty,reorder_level,purchase_price,sale_price,cgst_rate,sgst_rate,igst_rate,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)", (*fields.values(), now()))
            product_id = con.execute("SELECT last_insert_rowid()").fetchone()[0]
        result = one(con.execute("SELECT * FROM products WHERE id = ?", (product_id,)))
    return result or {}


def list_customers(query: str = "") -> list[dict[str, Any]]:
    term = f"%{query.strip()}%"
    with db() as con:
        return rows(con.execute("SELECT * FROM customers WHERE name LIKE ? OR phone LIKE ? OR gstin LIKE ? OR code LIKE ? ORDER BY name", (term, term, term, term)))


def save_customer(data: dict[str, Any], customer_id: int | None = None) -> dict[str, Any]:
    name = require(data.get("name"), "Customer name")
    fields = {
        "name": name, "phone": str(data.get("phone") or "").strip(), "gstin": str(data.get("gstin") or "").upper().strip(),
        "address": str(data.get("address") or "").strip(), "state": str(data.get("state") or "").strip(),
        "credit_limit": money(data.get("credit_limit")),
    }
    with db() as con:
        if customer_id:
            con.execute("UPDATE customers SET " + ", ".join(f"{key} = ?" for key in fields) + " WHERE id = ?", (*fields.values(), customer_id))
        else:
            con.execute("INSERT INTO customers (code,name,phone,gstin,address,state,credit_limit,created_at) VALUES (?,?,?,?,?,?,?,?)", (customer_code(con), *fields.values(), now()))
            customer_id = con.execute("SELECT last_insert_rowid()").fetchone()[0]
        result = one(con.execute("SELECT * FROM customers WHERE id = ?", (customer_id,)))
    return result or {}


def quote_line(product: dict[str, Any], quantity: Any, inter_state: bool, discount_percent: Any = 0, description: str = "") -> dict[str, Any]:
    qty = money(quantity)
    if qty <= 0:
        raise ValueError(f"Quantity for {product['name']} must be greater than zero")
    disc_pct = min(max(money(discount_percent), 0.0), 100.0)
    unit_price = money(product["sale_price"])
    gross = money(qty * unit_price)
    disc_amount = money(gross * disc_pct / 100)
    taxable = money(gross - disc_amount)
    cgst_rate = 0 if inter_state else money(product["cgst_rate"])
    sgst_rate = 0 if inter_state else money(product["sgst_rate"])
    igst_rate = money(product["igst_rate"]) if inter_state else 0
    cgst_amount = money(taxable * cgst_rate / 100)
    sgst_amount = money(taxable * sgst_rate / 100)
    igst_amount = money(taxable * igst_rate / 100)
    return {
        "product_id": product["id"], "barcode": product["barcode"] or "", "product_name": product["name"],
        "description": description.strip(), "hsn": product["hsn"], "unit": product["unit"], "quantity": qty,
        "unit_price": unit_price, "discount_percent": disc_pct, "discount_amount": disc_amount,
        "taxable_value": taxable, "cgst_rate": cgst_rate, "cgst_amount": cgst_amount,
        "sgst_rate": sgst_rate, "sgst_amount": sgst_amount, "igst_rate": igst_rate, "igst_amount": igst_amount,
        "line_total": money(taxable + cgst_amount + sgst_amount + igst_amount),
    }


def create_invoice(data: dict[str, Any]) -> dict[str, Any]:
    sale_lines = data.get("items") or []
    if not sale_lines:
        raise ValueError("Add at least one item to the bill")
    customer_id = data.get("customer_id")
    inter_state = bool(data.get("is_interstate"))
    paid = money(data.get("paid_amount"))
    invoice_date = str(data.get("invoice_date") or india_now().date().isoformat())
    shipping_charge = max(money(data.get("shipping_charge")), 0.0)
    shipping_gst_rate = min(max(money(data.get("shipping_gst_rate")), 0.0), 100.0)
    with db() as con:
        customer: dict[str, Any] | None = None
        if customer_id:
            customer = one(con.execute("SELECT * FROM customers WHERE id = ?", (customer_id,)))
            if not customer:
                raise ValueError("Customer not found")
        customer_name = str(data.get("customer_name") or (customer or {}).get("name") or "Cash Customer").strip()
        customer_phone = str(data.get("customer_phone") or (customer or {}).get("phone") or "").strip()
        customer_gstin = str(data.get("customer_gstin") or (customer or {}).get("gstin") or "").upper().strip()
        customer_address = str(data.get("customer_address") or (customer or {}).get("address") or "").strip()
        customer_state = str(data.get("customer_state") or (customer or {}).get("state") or "").strip()

        # If it's a new named customer and auto-save is requested or customer isn't linked yet:
        save_to_directory = data.get("save_customer_to_directory")
        if save_to_directory is None:
            # Default behavior: automatically save if a name is provided and not "Cash Customer" / "Walk-in"
            save_to_directory = not customer_id and customer_name and customer_name.lower() not in {"cash customer", "walk-in", "walk-in customer", "cash"}

        if not customer_id and save_to_directory and customer_name and customer_name.lower() not in {"cash customer", "walk-in", "walk-in customer", "cash"}:
            # Check if customer already exists by phone or name
            existing_cus = None
            if customer_phone:
                existing_cus = one(con.execute("SELECT * FROM customers WHERE phone = ? LIMIT 1", (customer_phone,)))
            if not existing_cus:
                existing_cus = one(con.execute("SELECT * FROM customers WHERE LOWER(name) = LOWER(?) LIMIT 1", (customer_name,)))

            if existing_cus:
                customer_id = existing_cus["id"]
                # Update any missing details if provided
                updates = {}
                if customer_phone and not existing_cus.get("phone"):
                    updates["phone"] = customer_phone
                if customer_gstin and not existing_cus.get("gstin"):
                    updates["gstin"] = customer_gstin
                if customer_address and not existing_cus.get("address"):
                    updates["address"] = customer_address
                if customer_state and not existing_cus.get("state"):
                    updates["state"] = customer_state
                if updates:
                    con.execute("UPDATE customers SET " + ", ".join(f"{k} = ?" for k in updates) + " WHERE id = ?", (*updates.values(), customer_id))
            else:
                code = customer_code(con)
                con.execute("INSERT INTO customers (code,name,phone,gstin,address,state,credit_limit,outstanding,created_at) VALUES (?,?,?,?,?,?,?,0,?)", (
                    code, customer_name, customer_phone, customer_gstin, customer_address, customer_state, 0.0, now()
                ))
                customer_id = con.execute("SELECT last_insert_rowid()").fetchone()[0]
        settings = one(con.execute("SELECT * FROM settings WHERE id = 1")) or {"invoice_prefix": "RRM", "state": "Tamil Nadu", "state_code": "33"}
        place_of_supply = str(data.get("place_of_supply") or "").strip()
        if not place_of_supply:
            if customer_state:
                place_of_supply = customer_state
            elif settings.get("state"):
                place_of_supply = f"{settings['state']} ({settings['state_code']})" if settings.get("state_code") else str(settings["state"])
        lines: list[dict[str, Any]] = []
        for incoming in sale_lines:
            product = one(con.execute("SELECT * FROM products WHERE id = ? AND active = 1", (incoming.get("product_id"),)))
            if not product:
                raise ValueError("A product in this bill no longer exists")
            if money(product["stock_qty"]) < money(incoming.get("quantity")):
                raise ValueError(f"Insufficient stock for {product['name']} (available {product['stock_qty']} {product['unit']})")
            lines.append(quote_line(product, incoming.get("quantity"), inter_state, incoming.get("discount_percent", 0), str(incoming.get("description") or "")))
        items_gross = money(sum(line["quantity"] * line["unit_price"] for line in lines))
        gross_total = money(items_gross + shipping_charge)
        discount_total = money(sum(line["discount_amount"] for line in lines))
        shipping_tax = money(shipping_charge * shipping_gst_rate / 100) if shipping_charge else 0.0
        shipping_cgst = 0.0 if inter_state else money(shipping_tax / 2)
        shipping_sgst = 0.0 if inter_state else money(shipping_tax - shipping_cgst)
        shipping_igst = shipping_tax if inter_state else 0.0
        subtotal = money(sum(line["taxable_value"] for line in lines) + shipping_charge)
        cgst_total = money(sum(line["cgst_amount"] for line in lines) + shipping_cgst)
        sgst_total = money(sum(line["sgst_amount"] for line in lines) + shipping_sgst)
        igst_total = money(sum(line["igst_amount"] for line in lines) + shipping_igst)
        pre_round = subtotal + cgst_total + sgst_total + igst_total
        grand_total = money(Decimal(str(pre_round)).quantize(Decimal("1"), rounding=ROUND_HALF_UP))
        round_off = money(grand_total - pre_round)
        if paid > grand_total:
            raise ValueError("Paid amount cannot be greater than the invoice total")
        balance = money(grand_total - paid)
        invoice_no = next_number(con, "invoices", "invoice_no", settings["invoice_prefix"])
        con.execute("""INSERT INTO invoices (
            invoice_no,invoice_date,due_date,po_number,po_date,customer_id,customer_name,customer_phone,
            customer_gstin,customer_address,customer_state,contact_person,place_of_supply,
            waybill_no,lr_no,delivery_note,vehicle_no,shipping_method,is_interstate,
            gross_total,discount_total,shipping_charge,shipping_gst_rate,shipping_tax,
            subtotal,cgst_total,sgst_total,igst_total,round_off,grand_total,paid_amount,balance_amount,
            payment_mode,notes,created_at
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""", (
            invoice_no, invoice_date, str(data.get("due_date") or "").strip(),
            str(data.get("po_number") or "").strip(), str(data.get("po_date") or "").strip(),
            customer_id, customer_name, customer_phone, customer_gstin, customer_address, customer_state,
            str(data.get("contact_person") or "").strip(), place_of_supply,
            str(data.get("waybill_no") or "").strip(), str(data.get("lr_no") or "").strip(),
            str(data.get("delivery_note") or "").strip(), str(data.get("vehicle_no") or "").strip(),
            str(data.get("shipping_method") or "").strip(), int(inter_state),
            gross_total, discount_total, shipping_charge, shipping_gst_rate, shipping_tax,
            subtotal, cgst_total, sgst_total, igst_total, round_off, grand_total, paid, balance,
            str(data.get("payment_mode") or "Cash"), str(data.get("notes") or ""), now(),
        ))
        invoice_id = con.execute("SELECT last_insert_rowid()").fetchone()[0]
        for line in lines:
            con.execute("""INSERT INTO invoice_items (
                invoice_id,product_id,barcode,product_name,description,hsn,quantity,unit,unit_price,
                discount_percent,discount_amount,taxable_value,cgst_rate,cgst_amount,sgst_rate,sgst_amount,
                igst_rate,igst_amount,line_total
            ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""", (
                invoice_id, line["product_id"], line["barcode"], line["product_name"], line["description"],
                line["hsn"], line["quantity"], line["unit"], line["unit_price"], line["discount_percent"],
                line["discount_amount"], line["taxable_value"], line["cgst_rate"], line["cgst_amount"],
                line["sgst_rate"], line["sgst_amount"], line["igst_rate"], line["igst_amount"], line["line_total"],
            ))
            con.execute("UPDATE products SET stock_qty = stock_qty - ?, updated_at = ? WHERE id = ?", (line["quantity"], now(), line["product_id"]))
        if customer_id and balance:
            con.execute("UPDATE customers SET outstanding = outstanding + ? WHERE id = ?", (balance, customer_id))
        if paid:
            con.execute("INSERT INTO payments (payment_date,customer_id,customer_name,invoice_id,amount,payment_mode,reference_no,notes,created_at) VALUES (?,?,?,?,?,?,?,?,?)", (invoice_date, customer_id, customer_name, invoice_id, paid, str(data.get("payment_mode") or "Cash"), str(data.get("reference_no") or ""), "Bill payment", now()))
        result = invoice_detail(con, invoice_id)
    return result


def invoice_detail(con: sqlite3.Connection, invoice_id: int) -> dict[str, Any]:
    result = one(con.execute("SELECT * FROM invoices WHERE id = ?", (invoice_id,)))
    if not result:
        raise ValueError("Invoice not found")
    result["items"] = rows(con.execute("SELECT * FROM invoice_items WHERE invoice_id = ? ORDER BY id", (invoice_id,)))
    result["business"] = one(con.execute("SELECT * FROM settings WHERE id = 1"))
    return result


def list_invoices(query: dict[str, list[str]]) -> list[dict[str, Any]]:
    clauses, values = [], []
    if query.get("from"):
        clauses.append("invoice_date >= ?"); values.append(query["from"][0])
    if query.get("to"):
        clauses.append("invoice_date <= ?"); values.append(query["to"][0])
    where = " WHERE " + " AND ".join(clauses) if clauses else ""
    with db() as con:
        return rows(con.execute("SELECT * FROM invoices" + where + " ORDER BY id DESC LIMIT 500", values))


def create_purchase(data: dict[str, Any]) -> dict[str, Any]:
    entries = data.get("items") or []
    if not entries:
        raise ValueError("Add at least one purchase item")
    with db() as con:
        resolved = []
        for raw in entries:
            product_id = raw.get("product_id")
            product = one(con.execute("SELECT * FROM products WHERE id = ?", (product_id,))) if product_id else None
            if not product:
                product = save_product({"name": raw.get("product_name"), "barcode": raw.get("barcode"), "hsn": raw.get("hsn"), "unit": raw.get("unit", "kg"), "purchase_price": raw.get("unit_price"), "sale_price": raw.get("sale_price", raw.get("unit_price")), "stock_qty": 0, "cgst_rate": raw.get("gst_rate", 0) / 2, "sgst_rate": raw.get("gst_rate", 0) / 2, "igst_rate": raw.get("gst_rate", 0)})
            qty, price, rate = money(raw.get("quantity")), money(raw.get("unit_price")), money(raw.get("gst_rate"))
            if qty <= 0:
                raise ValueError("Purchase quantity must be greater than zero")
            taxable = money(qty * price)
            resolved.append({"product": product, "quantity": qty, "unit_price": price, "gst_rate": rate, "line_total": money(taxable * (1 + rate / 100))})
        subtotal = money(sum(item["quantity"] * item["unit_price"] for item in resolved))
        total = money(sum(item["line_total"] for item in resolved))
        settings = one(con.execute("SELECT invoice_prefix FROM settings WHERE id = 1")) or {"invoice_prefix": "RRM"}
        purchase_no = next_number(con, "purchases", "purchase_no", f"{settings['invoice_prefix']}P")
        con.execute("INSERT INTO purchases (purchase_no,vendor_name,vendor_gstin,bill_date,subtotal,tax_total,grand_total,paid_amount,notes,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)", (purchase_no, require(data.get("vendor_name"), "Vendor name"), str(data.get("vendor_gstin") or "").upper(), str(data.get("bill_date") or india_now().date().isoformat()), subtotal, money(total - subtotal), total, money(data.get("paid_amount")), str(data.get("notes") or ""), now()))
        purchase_id = con.execute("SELECT last_insert_rowid()").fetchone()[0]
        for item in resolved:
            product = item["product"]
            con.execute("INSERT INTO purchase_items (purchase_id,product_id,product_name,hsn,quantity,unit_price,gst_rate,line_total) VALUES (?,?,?,?,?,?,?,?)", (purchase_id, product["id"], product["name"], product["hsn"], item["quantity"], item["unit_price"], item["gst_rate"], item["line_total"]))
            con.execute("UPDATE products SET stock_qty = stock_qty + ?, purchase_price = ?, updated_at = ? WHERE id = ?", (item["quantity"], item["unit_price"], now(), product["id"]))
        result = one(con.execute("SELECT * FROM purchases WHERE id = ?", (purchase_id,)))
    return result or {}


def list_purchases() -> list[dict[str, Any]]:
    with db() as con:
        return rows(con.execute("SELECT * FROM purchases ORDER BY id DESC LIMIT 300"))


def create_payment(data: dict[str, Any]) -> dict[str, Any]:
    customer_id = int(data.get("customer_id") or 0)
    amount = money(data.get("amount"))
    if amount <= 0:
        raise ValueError("Payment amount must be greater than zero")
    with db() as con:
        customer = one(con.execute("SELECT * FROM customers WHERE id = ?", (customer_id,)))
        if not customer:
            raise ValueError("Customer not found")
        if amount > money(customer["outstanding"]):
            raise ValueError("Payment is greater than the customer's outstanding balance")
        con.execute("UPDATE customers SET outstanding = outstanding - ? WHERE id = ?", (amount, customer_id))
        con.execute("INSERT INTO payments (payment_date,customer_id,customer_name,invoice_id,amount,payment_mode,reference_no,notes,created_at) VALUES (?,?,?,?,?,?,?,?,?)", (str(data.get("payment_date") or india_now().date().isoformat()), customer_id, customer["name"], data.get("invoice_id") or None, amount, str(data.get("payment_mode") or "Cash"), str(data.get("reference_no") or ""), str(data.get("notes") or ""), now()))
        payment_id = con.execute("SELECT last_insert_rowid()").fetchone()[0]
        result = one(con.execute("SELECT * FROM payments WHERE id = ?", (payment_id,)))
    return result or {}


def list_payments() -> list[dict[str, Any]]:
    with db() as con:
        return rows(con.execute("SELECT * FROM payments ORDER BY id DESC LIMIT 500"))


def reports(query: dict[str, list[str]]) -> dict[str, Any]:
    date_from = (query.get("from") or [india_now().replace(day=1).date().isoformat()])[0]
    date_to = (query.get("to") or [india_now().date().isoformat()])[0]
    with db() as con:
        sales = one(con.execute("SELECT COUNT(*) invoices, COALESCE(SUM(subtotal),0) taxable, COALESCE(SUM(cgst_total + sgst_total + igst_total),0) gst, COALESCE(SUM(grand_total),0) total FROM invoices WHERE invoice_date BETWEEN ? AND ?", (date_from, date_to))) or {}
        purchases = one(con.execute("SELECT COUNT(*) bills, COALESCE(SUM(grand_total),0) total FROM purchases WHERE bill_date BETWEEN ? AND ?", (date_from, date_to))) or {}
        payments = one(con.execute("SELECT COALESCE(SUM(amount),0) total FROM payments WHERE payment_date BETWEEN ? AND ?", (date_from, date_to))) or {}
        receivable = one(con.execute("SELECT COALESCE(SUM(outstanding),0) total FROM customers")) or {}
        gst = rows(con.execute("SELECT hsn, SUM(taxable_value) taxable_value, SUM(cgst_amount) cgst, SUM(sgst_amount) sgst, SUM(igst_amount) igst FROM invoice_items ii JOIN invoices i ON i.id = ii.invoice_id WHERE i.invoice_date BETWEEN ? AND ? GROUP BY hsn ORDER BY taxable_value DESC", (date_from, date_to)))
        invoices = rows(con.execute("SELECT id, invoice_no, invoice_date, customer_name, customer_gstin, subtotal, cgst_total, sgst_total, igst_total, grand_total FROM invoices WHERE invoice_date BETWEEN ? AND ? ORDER BY invoice_date DESC", (date_from, date_to)))
    return {"from": date_from, "to": date_to, "sales": sales, "purchases": purchases, "payments": payments, "receivable": receivable, "gst": gst, "invoices": invoices}


def removable_drives() -> list[dict[str, str]]:
    paths: list[str] = []
    try:
        if sys.platform == "win32":
            script = "Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=2' | ForEach-Object {$_.DeviceID + '\\'}"
            completed = subprocess.run(["powershell", "-NoProfile", "-Command", script], capture_output=True, text=True, timeout=8, check=False)
            paths = [line.strip() for line in completed.stdout.splitlines() if line.strip()]
        elif sys.platform == "darwin":
            vol = Path("/Volumes")
            if vol.exists():
                try:
                    paths = [str(path) for path in vol.iterdir()]
                except (PermissionError, OSError):
                    paths = []
        else:
            media = Path("/media")
            if media.exists():
                try:
                    paths = [str(path) for path in media.glob("*/**") if path.is_dir()]
                except (PermissionError, OSError):
                    paths = []
    except Exception:
        paths = []
    result = []
    for path in paths:
        try:
            p = Path(path)
            if p.exists():
                result.append({"path": path, "label": p.name or path})
        except (PermissionError, OSError):
            continue
    return result


def key_from_password(password: str, salt: bytes) -> bytes:
    raw = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, 600_000, dklen=32)
    return base64.urlsafe_b64encode(raw)


def create_backup(data: dict[str, Any]) -> dict[str, Any]:
    if Fernet is None:
        raise ValueError("Backup encryption is unavailable. Run pip install -r backend/requirements.txt")
    password = require(data.get("password"), "Backup password")
    drive = require(data.get("drive_path"), "USB drive")
    approved = {item["path"] for item in removable_drives()}
    if drive not in approved:
        raise ValueError("Choose a detected removable USB drive")
    stamp = india_now().strftime("%Y%m%d-%H%M%S")
    target = Path(drive) / f"RajamaniPOS-{stamp}.rmbk"
    salt = os.urandom(16)
    with tempfile.NamedTemporaryFile(suffix=".db", delete=False) as temp:
        temp_path = Path(temp.name)
    try:
        with db() as source, sqlite3.connect(temp_path) as destination:
            source.backup(destination)
        payload = {"app": "Rajamani Rice Mill POS", "format": 2, "created_at": now(), "database": base64.b64encode(temp_path.read_bytes()).decode("ascii")}
        encrypted = Fernet(key_from_password(password, salt)).encrypt(json.dumps(payload, separators=(",", ":")).encode("utf-8"))
        target.write_bytes(MAGIC + salt + encrypted)
    finally:
        temp_path.unlink(missing_ok=True)
    return {"file": str(target), "created_at": now()}


def restore_backup(data: dict[str, Any]) -> dict[str, Any]:
    if Fernet is None:
        raise ValueError("Backup encryption is unavailable. Run pip install -r backend/requirements.txt")
    password = require(data.get("password"), "Backup password")
    backup_file = Path(require(data.get("backup_file"), "Backup file"))
    if backup_file.suffix.lower() != ".rmbk" or not backup_file.is_file():
        raise ValueError("Select a valid .rmbk backup file")
    blob = backup_file.read_bytes()
    if not blob.startswith(MAGIC) or len(blob) < len(MAGIC) + 17:
        raise ValueError("This is not a Rajamani POS backup")
    try:
        decoded = json.loads(Fernet(key_from_password(password, blob[5:21])).decrypt(blob[21:]))
        if decoded.get("app") != APP_NAME or decoded.get("format") != 2:
            raise ValueError("This backup belongs to another application")
        database = base64.b64decode(decoded["database"])
        if not database.startswith(b"SQLite format 3"):
            raise ValueError("Backup database validation failed")
    except (InvalidToken, KeyError, json.JSONDecodeError, ValueError) as error:
        raise ValueError("Could not open backup. Check the backup password.") from error
    safety_copy = DB_PATH.with_suffix(f".before-restore-{india_now().strftime('%Y%m%d-%H%M%S')}.db")
    if DB_PATH.exists():
        shutil.copy2(DB_PATH, safety_copy)
    DB_PATH.write_bytes(database)
    return {"restored": str(backup_file), "safety_copy": str(safety_copy) if safety_copy.exists() else None}


HandlerFn = Callable[[dict[str, list[str]], dict[str, Any]], Any]


class API(BaseHTTPRequestHandler):
    server_version = "RajamaniPOS/0.1"

    def log_message(self, _: str, *__: Any) -> None:
        return

    def respond(self, data: Any, status: HTTPStatus = HTTPStatus.OK) -> None:
        body = json.dumps(data, default=str).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        # Tauri uses a tauri:// origin in production; the server is loopback-only.
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self) -> None:
        self.respond({}, HTTPStatus.NO_CONTENT)

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        query = parse_qs(parsed.query)
        try:
            route = parsed.path
            if route == "/health": result = {"ok": True, "data_directory": str(DATA_DIR)}
            elif route == "/dashboard": result = dashboard()
            elif route == "/products": result = list_products((query.get("q") or [""])[0])
            elif route == "/customers": result = list_customers((query.get("q") or [""])[0])
            elif route == "/invoices": result = list_invoices(query)
            elif route == "/invoices/detail":
                with db() as con: result = invoice_detail(con, int((query.get("id") or ["0"])[0]))
            elif route == "/purchases": result = list_purchases()
            elif route == "/payments": result = list_payments()
            elif route == "/reports": result = reports(query)
            elif route == "/settings": result = get_settings()
            elif route == "/backup/drives": result = removable_drives()
            else: raise LookupError("Route not found")
            self.respond(result)
        except LookupError as error:
            self.respond({"error": str(error)}, HTTPStatus.NOT_FOUND)
        except (ValueError, sqlite3.Error) as error:
            self.respond({"error": str(error)}, HTTPStatus.BAD_REQUEST)
        except Exception as error:  # pragma: no cover - unexpected errors are not shown to users
            self.respond({"error": f"Unexpected error: {error}"}, HTTPStatus.INTERNAL_SERVER_ERROR)

    def do_POST(self) -> None:
        parsed = urlparse(self.path)
        try:
            data = payload_text(self)
            route = parsed.path
            if route == "/products": result = save_product(data)
            elif route.startswith("/products/"): result = save_product(data, int(route.rsplit("/", 1)[1]))
            elif route == "/customers": result = save_customer(data)
            elif route.startswith("/customers/"): result = save_customer(data, int(route.rsplit("/", 1)[1]))
            elif route == "/invoices": result = create_invoice(data)
            elif route == "/purchases": result = create_purchase(data)
            elif route == "/payments": result = create_payment(data)
            elif route == "/settings": result = save_settings(data)
            elif route == "/backup/create": result = create_backup(data)
            elif route == "/backup/restore": result = restore_backup(data)
            else: raise LookupError("Route not found")
            self.respond(result, HTTPStatus.CREATED)
        except LookupError as error:
            self.respond({"error": str(error)}, HTTPStatus.NOT_FOUND)
        except (ValueError, sqlite3.Error) as error:
            self.respond({"error": str(error)}, HTTPStatus.BAD_REQUEST)
        except Exception as error:  # pragma: no cover
            self.respond({"error": f"Unexpected error: {error}"}, HTTPStatus.INTERNAL_SERVER_ERROR)


if __name__ == "__main__":
    initialise()
    print(f"{APP_NAME} local service listening on http://127.0.0.1:{PORT}")
    ThreadingHTTPServer(("127.0.0.1", PORT), API).serve_forever()
