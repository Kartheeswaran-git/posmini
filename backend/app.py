"""Local-only API for Rajamani Rice Mill POS.

Run during development with: python3 backend/app.py
The packaged Windows version starts this API as a Tauri sidecar. It never
listens on the network; the webview talks to 127.0.0.1 only.
"""

from __future__ import annotations

import base64
import functools
import hmac
import binascii
import hashlib
import json
import os
import sqlite3
import subprocess
import sys
import tempfile
from contextlib import contextmanager
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import re
import socket
import struct
import threading
import time
import urllib.request
import uuid
from email.utils import parsedate_to_datetime
from typing import Any, Callable, Iterator, Optional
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


def money(value: Any, label: str = "Amount") -> float:
    try:
        number = Decimal(str(value if value not in (None, "") else 0).strip())
    except (InvalidOperation, ValueError) as error:
        raise ValueError(f"{label} must be a valid number") from error
    if not number.is_finite():
        raise ValueError(f"{label} must be a valid number")
    return float(number.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP))


def non_negative(value: Any, label: str) -> float:
    amount = money(value, label)
    if amount < 0:
        raise ValueError(f"{label} cannot be negative")
    return amount


GSTIN_PATTERN = re.compile(r"^[0-9]{2}[A-Z0-9]{10}[0-9A-Z]{3}$")


def gstin(value: Any) -> str:
    text = str(value or "").upper().replace(" ", "").strip()
    if text and not GSTIN_PATTERN.match(text):
        raise ValueError("GSTIN must be 15 characters, e.g. 33AAAAA0000A1Z5")
    return text


@contextmanager
def db(write: bool = False) -> Iterator[sqlite3.Connection]:
    """Open a connection that is always closed.

    Write blocks take the SQLite write lock up front (BEGIN IMMEDIATE) so
    concurrent requests cannot allocate the same invoice number.
    """
    connection = sqlite3.connect(DB_PATH, timeout=30, isolation_level=None)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys = ON")
    connection.execute("PRAGMA synchronous = NORMAL")
    try:
        if write:
            connection.execute("BEGIN IMMEDIATE")
        yield connection
        if write:
            connection.execute("COMMIT")
    except BaseException:
        if connection.in_transaction:
            connection.execute("ROLLBACK")
        raise
    finally:
        connection.close()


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
CREATE INDEX IF NOT EXISTS idx_invoice_items_invoice ON invoice_items(invoice_id);
CREATE INDEX IF NOT EXISTS idx_payments_customer ON payments(customer_id);
CREATE INDEX IF NOT EXISTS idx_customers_phone ON customers(phone);
CREATE INDEX IF NOT EXISTS idx_purchases_date ON purchases(bill_date);
"""


MIGRATIONS: dict[str, dict[str, str]] = {
    "settings": {
        "tagline": "TEXT NOT NULL DEFAULT ''",
        "email": "TEXT NOT NULL DEFAULT ''",
        "website": "TEXT NOT NULL DEFAULT ''",
        "invoice_terms": "TEXT NOT NULL DEFAULT ''",
        "thermal_printer": "TEXT NOT NULL DEFAULT ''",
        "a4_printer": "TEXT NOT NULL DEFAULT ''",
        "usb_columns": "TEXT NOT NULL DEFAULT '64'",
        "usb_margin": "TEXT NOT NULL DEFAULT '3'",
        "logo": "TEXT NOT NULL DEFAULT ''",
        "usb_cut": "TEXT NOT NULL DEFAULT '1'",
        "paper_width": "TEXT NOT NULL DEFAULT '4'",
        "bill_date_format": "TEXT NOT NULL DEFAULT 'YYYY-MM-DD'",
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
        "bill_type": "TEXT NOT NULL DEFAULT 'gst'",
    },
    "products": {
        "bag_size": "REAL NOT NULL DEFAULT 0",
        "stock_quick": "REAL NOT NULL DEFAULT 0",
    },
    "purchases": {
        "bill_type": "TEXT NOT NULL DEFAULT 'gst'",
    },
    "payments": {
        "bill_type": "TEXT NOT NULL DEFAULT 'gst'",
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
        con.execute("PRAGMA journal_mode = WAL")
    with db(write=True) as con:
        for statement in SCHEMA.split(";"):
            if statement.strip():
                con.execute(statement)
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
    last = con.execute("SELECT COALESCE(MAX(id), 0) FROM customers").fetchone()[0]
    code = f"CUS-{last + 1:04d}"
    while con.execute("SELECT 1 FROM customers WHERE code = ?", (code,)).fetchone():
        last += 1
        code = f"CUS-{last + 1:04d}"
    return code


def payload_text(handler: BaseHTTPRequestHandler) -> dict[str, Any]:
    length = int(handler.headers.get("Content-Length") or "0")
    try:
        data = json.loads(handler.rfile.read(length) or b"{}") if length > 0 else {}
    except (json.JSONDecodeError, UnicodeDecodeError) as error:
        raise ValueError("Invalid JSON request") from error
    if not isinstance(data, dict):
        raise ValueError("Invalid JSON request")
    return data


def require(value: Any, label: str) -> str:
    if not str(value or "").strip():
        raise ValueError(f"{label} is required")
    return str(value).strip()


def get_settings() -> dict[str, Any]:
    with db() as con:
        return one(con.execute("SELECT * FROM settings WHERE id = 1")) or {}


def save_settings(data: dict[str, Any]) -> dict[str, Any]:
    allowed = ["business_name", "tagline", "address", "phone", "email", "website", "gstin", "state", "state_code", "fiscal_year", "invoice_prefix", "invoice_terms", "thermal_printer", "a4_printer", "usb_columns", "usb_margin", "usb_cut", "bill_date_format", "paper_width", "logo"]
    fields = {key: str(data[key]).strip() for key in allowed if key in data}
    if "business_name" in fields:
        require(fields["business_name"], "Business name")
    if "invoice_prefix" in fields:
        prefix = require(fields["invoice_prefix"], "Invoice prefix").upper()
        if not re.fullmatch(r"[A-Z0-9]{1,10}", prefix):
            raise ValueError("Invoice prefix may use only letters and numbers (max 10)")
        fields["invoice_prefix"] = prefix
    if "gstin" in fields:
        fields["gstin"] = gstin(fields["gstin"])
    if "logo" in fields and fields["logo"]:
        if not fields["logo"].startswith("data:image/") or len(fields["logo"]) > 400_000:
            raise ValueError("The logo must be a small image")
    if "usb_columns" in fields:
        if not fields["usb_columns"].isdigit() or not 20 <= int(fields["usb_columns"]) <= 100:
            raise ValueError("Characters per line must be a number from 20 to 100")
    if "usb_margin" in fields:
        if not fields["usb_margin"].isdigit() or int(fields["usb_margin"]) > 20:
            raise ValueError("Left margin must be a number from 0 to 20")
    if "paper_width" in fields and fields["paper_width"] not in ("2", "3", "4"):
        fields["paper_width"] = "4"
    if "bill_date_format" in fields and fields["bill_date_format"] not in ("YYYY-MM-DD", "DD-MM-YYYY", "DD/MM/YYYY", "DD.MM.YYYY", "DD-MM-YY", "DD MMM YYYY"):
        fields["bill_date_format"] = "YYYY-MM-DD"
    if "usb_cut" in fields:
        fields["usb_cut"] = "1" if fields["usb_cut"] in ("1", "on", "true") else "0"
    if not fields:
        return get_settings()
    with db(write=True) as con:
        con.execute("UPDATE settings SET " + ", ".join(f"{key} = ?" for key in fields) + " WHERE id = 1", tuple(fields.values()))
    return get_settings()


MODES = ("gst", "quick", "all")


def mode_of(value: Any, default: str = "all") -> str:
    text = str(value or "").strip().lower()
    return text if text in MODES else default


def bill_filter(mode: str, column: str = "bill_type") -> tuple[str, tuple]:
    """SQL fragment (starting with AND) and parameters limiting rows to one bill type."""
    return ("", ()) if mode == "all" else (f" AND {column} = ?", (mode,))


STOCK_EXPR = {"gst": "stock_qty", "quick": "stock_quick", "all": "(stock_qty + stock_quick)"}


def dashboard(mode: str = "all") -> dict[str, Any]:
    """Everything the overview screen shows, in one read-only snapshot."""
    mode = mode_of(mode)
    current = india_now().date()
    today = current.isoformat()
    yesterday = (current - timedelta(days=1)).isoformat()
    month_start = current.replace(day=1).isoformat()
    trend_start = (current - timedelta(days=13)).isoformat()
    f, fp = bill_filter(mode)
    fi, _ = bill_filter(mode, "i.bill_type")
    stock_expr = STOCK_EXPR[mode]
    with db() as con:
        def total(sql: str, params: tuple = ()) -> dict[str, Any]:
            return one(con.execute(sql, params)) or {}

        sale_sql = f"""SELECT COUNT(*) count, COALESCE(SUM(grand_total), 0) amount, COALESCE(SUM(paid_amount), 0) paid,
          COALESCE(SUM(balance_amount), 0) credit, COALESCE(SUM(cgst_total + sgst_total + igst_total), 0) tax
          FROM invoices WHERE invoice_date BETWEEN ? AND ?{f}"""
        sales = total(sale_sql, (today, today, *fp))
        sales_yesterday = total(sale_sql, (yesterday, yesterday, *fp))
        month = total(sale_sql, (month_start, today, *fp))
        all_sales = total(sale_sql, ("0000-01-01", "9999-12-31", *fp))
        today_qty = total(f"""SELECT COALESCE(SUM(ii.quantity), 0) qty FROM invoice_items ii JOIN invoices i ON i.id = ii.invoice_id
          WHERE i.invoice_date = ?{fi}""", (today, *fp))
        collected_today = total(f"SELECT COALESCE(SUM(amount), 0) amount, COUNT(*) count FROM payments WHERE payment_date = ?{f}", (today, *fp))
        month_tax = total(f"""SELECT COALESCE(SUM(subtotal), 0) taxable, COALESCE(SUM(cgst_total), 0) cgst, COALESCE(SUM(sgst_total), 0) sgst,
          COALESCE(SUM(igst_total), 0) igst FROM invoices WHERE invoice_date BETWEEN ? AND ?{f}""", (month_start, today, *fp))
        month_cost = total(f"""SELECT COALESCE(SUM(ii.taxable_value - ii.quantity * COALESCE(p.purchase_price, 0)), 0) profit,
          COALESCE(SUM(ii.taxable_value), 0) taxable
          FROM invoice_items ii JOIN invoices i ON i.id = ii.invoice_id LEFT JOIN products p ON p.id = ii.product_id
          WHERE i.invoice_date BETWEEN ? AND ?{fi}""", (month_start, today, *fp))
        purchases_month = total(f"""SELECT COUNT(*) count, COALESCE(SUM(grand_total), 0) amount, COALESCE(SUM(grand_total - paid_amount), 0) unpaid
          FROM purchases WHERE bill_date BETWEEN ? AND ?{f}""", (month_start, today, *fp))
        purchases_all = total(f"SELECT COUNT(*) count, COALESCE(SUM(grand_total), 0) amount FROM purchases WHERE 1 = 1{f}", fp)
        payments_month = total(f"SELECT COUNT(*) count, COALESCE(SUM(amount), 0) amount FROM payments WHERE payment_date BETWEEN ? AND ?{f}", (month_start, today, *fp))
        stock = total(f"""SELECT COUNT(*) count, COALESCE(SUM({stock_expr} * purchase_price), 0) amount, COALESCE(SUM({stock_expr} * sale_price), 0) sale_value,
          COALESCE(SUM({stock_expr} > 0), 0) in_stock, COALESCE(SUM({stock_expr} <= 0), 0) out_of_stock,
          COALESCE(SUM({stock_expr} > 0 AND {stock_expr} <= reorder_level), 0) low
          FROM products WHERE active = 1""")
        customers = total("""SELECT COUNT(*) count, COALESCE(SUM(outstanding > 0), 0) with_due, COALESCE(SUM(outstanding), 0) due,
          COALESCE(SUM(credit_limit > 0 AND outstanding > credit_limit), 0) over_limit FROM customers""")
        due = {"count": customers.get("with_due", 0), "amount": customers.get("due", 0)}
        low = rows(con.execute(f"""SELECT id, name, {stock_expr} AS stock_qty, reorder_level, unit FROM products
          WHERE active = 1 AND {stock_expr} <= reorder_level ORDER BY {stock_expr} <= 0 DESC, {stock_expr} * 1.0 / MAX(reorder_level, 1) ASC LIMIT 8"""))
        recent = rows(con.execute(f"""SELECT i.id, i.invoice_no, i.invoice_date, i.customer_name, i.grand_total, i.paid_amount,
          i.balance_amount, i.payment_mode, i.created_at, i.bill_type,
          (SELECT COUNT(*) FROM invoice_items ii WHERE ii.invoice_id = i.id) AS item_count
          FROM invoices i WHERE 1 = 1{fi} ORDER BY i.id DESC LIMIT 12""", fp))
        daily = {row["day"]: row for row in rows(con.execute(f"""SELECT invoice_date day, COUNT(*) count, COALESCE(SUM(grand_total), 0) amount
          FROM invoices WHERE invoice_date BETWEEN ? AND ?{f} GROUP BY invoice_date""", (trend_start, today, *fp)))}
        trend = []
        for offset in range(13, -1, -1):
            day = (current - timedelta(days=offset)).isoformat()
            trend.append({"day": day, "count": daily.get(day, {}).get("count", 0), "amount": daily.get(day, {}).get("amount", 0)})
        pay_modes = rows(con.execute(f"""SELECT payment_mode mode, COUNT(*) count, COALESCE(SUM(grand_total), 0) amount
          FROM invoices WHERE invoice_date BETWEEN ? AND ?{f} GROUP BY payment_mode ORDER BY amount DESC""", (month_start, today, *fp)))
        top_products = rows(con.execute(f"""SELECT ii.product_name name, ii.unit unit, SUM(ii.quantity) qty, SUM(ii.line_total) amount
          FROM invoice_items ii JOIN invoices i ON i.id = ii.invoice_id WHERE i.invoice_date BETWEEN ? AND ?{fi}
          GROUP BY ii.product_name, ii.unit ORDER BY amount DESC LIMIT 6""", (month_start, today, *fp)))
        top_customers = rows(con.execute(f"""SELECT customer_name name, COUNT(*) count, SUM(grand_total) amount FROM invoices
          WHERE invoice_date BETWEEN ? AND ?{f} GROUP BY COALESCE(customer_id, customer_name) ORDER BY amount DESC LIMIT 6""", (month_start, today, *fp)))
        dues = rows(con.execute("""SELECT id, code, name, phone, outstanding, credit_limit FROM customers
          WHERE outstanding > 0 ORDER BY outstanding DESC LIMIT 6"""))
        recent_purchases = rows(con.execute(f"""SELECT id, purchase_no, vendor_name, bill_date, grand_total, paid_amount, bill_type FROM purchases
          WHERE 1 = 1{f} ORDER BY id DESC LIMIT 5""", fp))
        recent_payments = rows(con.execute(f"""SELECT id, payment_date, customer_name, amount, payment_mode, reference_no FROM payments
          WHERE 1 = 1{f} ORDER BY id DESC LIMIT 5""", fp))
        business = total("SELECT business_name, gstin, state, fiscal_year FROM settings WHERE id = 1")
    return {
        "mode": mode, "today": today, "month_start": month_start, "business": business,
        "sales": {**sales, "qty": today_qty.get("qty", 0)}, "sales_yesterday": sales_yesterday,
        "collected_today": collected_today, "month": month, "all_sales": all_sales,
        "month_tax": month_tax, "month_profit": month_cost,
        "purchases_month": purchases_month, "purchases_all": purchases_all, "payments_month": payments_month,
        "stock": stock, "customers": customers, "due": due, "low_stock": low, "recent_invoices": recent,
        "trend": trend, "pay_modes": pay_modes, "top_products": top_products, "top_customers": top_customers,
        "dues": dues, "recent_purchases": recent_purchases, "recent_payments": recent_payments,
    }


def list_products(query: str = "", mode: str = "gst") -> list[dict[str, Any]]:
    """Products with the stock figure of the chosen view in stock_qty (gst / quick / all)."""
    mode = mode_of(mode, "gst")
    term = f"%{query.strip()}%"
    with db() as con:
        products = rows(con.execute("""SELECT * FROM products WHERE active = 1 AND
          (name LIKE ? OR barcode LIKE ? OR hsn LIKE ?) ORDER BY name""", (term, term, term)))
    for product in products:
        product["stock_gst"] = product["stock_qty"]
        product["stock_all"] = money(product["stock_qty"] + product["stock_quick"])
        if mode == "quick":
            product["stock_qty"] = product["stock_quick"]
        elif mode == "all":
            product["stock_qty"] = product["stock_all"]
    return products


def product_fields(data: dict[str, Any]) -> dict[str, Any]:
    return {
        "barcode": str(data.get("barcode") or "").strip() or None,
        "name": require(data.get("name"), "Product name"),
        "hsn": str(data.get("hsn") or "").strip(),
        "unit": str(data.get("unit") or "kg").strip() or "kg",
        "bag_size": non_negative(data.get("bag_size"), "Bag size"),
        "stock_qty": non_negative(data.get("stock_qty"), "Stock"),
        "reorder_level": non_negative(data.get("reorder_level"), "Reorder level"),
        "purchase_price": non_negative(data.get("purchase_price"), "Purchase price"),
        "sale_price": non_negative(data.get("sale_price"), "Sale price"),
        "cgst_rate": non_negative(data.get("cgst_rate", 2.5), "CGST rate"),
        "sgst_rate": non_negative(data.get("sgst_rate", 2.5), "SGST rate"),
        "igst_rate": non_negative(data.get("igst_rate", 5), "IGST rate"),
    }


def delete_product(product_id: int) -> dict[str, Any]:
    """Remove a product from the catalogue. Past bills keep their own copy of the item, so it is hidden, not erased."""
    with db(write=True) as con:
        if not con.execute("SELECT 1 FROM products WHERE id = ? AND active = 1", (product_id,)).fetchone():
            raise ValueError("Product not found")
        con.execute("UPDATE products SET active = 0, barcode = NULL, updated_at = ? WHERE id = ?", (now(), product_id))
    return {"deleted": product_id}


def insert_product(con: sqlite3.Connection, fields: dict[str, Any]) -> int:
    if fields["barcode"] and con.execute("SELECT 1 FROM products WHERE barcode = ?", (fields["barcode"],)).fetchone():
        raise ValueError(f"Barcode {fields['barcode']} is already used by another product")
    stamp = now()
    columns = [*fields.keys(), "created_at", "updated_at"]
    con.execute(f"INSERT INTO products ({','.join(columns)}) VALUES ({','.join('?' for _ in columns)})", (*fields.values(), stamp, stamp))
    return int(con.execute("SELECT last_insert_rowid()").fetchone()[0])


def save_product(data: dict[str, Any], product_id: int | None = None) -> dict[str, Any]:
    fields = product_fields(data)
    mode = mode_of(data.get("mode"), "gst")
    # The stock typed on the form belongs to the view being edited; "All" is read-only for stock.
    if mode == "quick":
        fields["stock_quick"] = fields.pop("stock_qty")
    elif mode == "all":
        fields.pop("stock_qty")
    with db(write=True) as con:
        if product_id:
            if not con.execute("SELECT 1 FROM products WHERE id = ?", (product_id,)).fetchone():
                raise ValueError("Product not found")
            if fields["barcode"] and con.execute("SELECT 1 FROM products WHERE barcode = ? AND id <> ?", (fields["barcode"], product_id)).fetchone():
                raise ValueError(f"Barcode {fields['barcode']} is already used by another product")
            fields["updated_at"] = now()
            con.execute("UPDATE products SET " + ", ".join(f"{key} = ?" for key in fields) + " WHERE id = ?", (*fields.values(), product_id))
        else:
            product_id = insert_product(con, fields)
        return one(con.execute("SELECT * FROM products WHERE id = ?", (product_id,))) or {}


def list_customers(query: str = "") -> list[dict[str, Any]]:
    term = f"%{query.strip()}%"
    with db() as con:
        return rows(con.execute("SELECT * FROM customers WHERE name LIKE ? OR phone LIKE ? OR gstin LIKE ? OR code LIKE ? ORDER BY name", (term, term, term, term)))


def save_customer(data: dict[str, Any], customer_id: int | None = None) -> dict[str, Any]:
    name = require(data.get("name"), "Customer name")
    fields = {
        "name": name, "phone": str(data.get("phone") or "").strip(), "gstin": gstin(data.get("gstin")),
        "address": str(data.get("address") or "").strip(), "state": str(data.get("state") or "").strip(),
        "credit_limit": non_negative(data.get("credit_limit"), "Credit limit"),
    }
    with db(write=True) as con:
        if customer_id:
            if not con.execute("SELECT 1 FROM customers WHERE id = ?", (customer_id,)).fetchone():
                raise ValueError("Customer not found")
            con.execute("UPDATE customers SET " + ", ".join(f"{key} = ?" for key in fields) + " WHERE id = ?", (*fields.values(), customer_id))
        else:
            con.execute("INSERT INTO customers (code,name,phone,gstin,address,state,credit_limit,created_at) VALUES (?,?,?,?,?,?,?,?)", (customer_code(con), *fields.values(), now()))
            customer_id = con.execute("SELECT last_insert_rowid()").fetchone()[0]
        result = one(con.execute("SELECT * FROM customers WHERE id = ?", (customer_id,)))
    return result or {}


def quote_line(product: dict[str, Any], quantity: Any, inter_state: bool, discount_percent: Any = 0, description: str = "", rate: Any = None, taxed: bool = True) -> dict[str, Any]:
    qty = money(quantity, "Quantity")
    if qty <= 0:
        raise ValueError(f"Quantity for {product['name']} must be greater than zero")
    disc_pct = min(max(money(discount_percent, "Discount"), 0.0), 100.0)
    # The cashier may change the selling rate on the bill (daily rice prices).
    unit_price = money(product["sale_price"]) if rate is None or str(rate).strip() == "" else non_negative(rate, f"Rate for {product['name']}")
    gross = money(qty * unit_price)
    disc_amount = money(gross * disc_pct / 100)
    taxable = money(gross - disc_amount)
    cgst_rate = 0 if inter_state or not taxed else money(product["cgst_rate"])
    sgst_rate = 0 if inter_state or not taxed else money(product["sgst_rate"])
    igst_rate = money(product["igst_rate"]) if inter_state and taxed else 0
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
    quick = str(data.get("bill_type") or "").lower() == "quick"  # non-GST bill: no tax, own number series and stock
    bill_type = "quick" if quick else "gst"
    stock_col = "stock_quick" if quick else "stock_qty"
    customer_id = int(data.get("customer_id") or 0) or None
    inter_state = bool(data.get("is_interstate")) and not quick
    payment_mode = str(data.get("payment_mode") or "Cash").strip() or "Cash"
    raw_paid = data.get("paid_amount")
    # A blank "paid" field means the bill is settled in full, except on credit.
    paid_in_full = raw_paid is None or str(raw_paid).strip() == ""
    paid = 0.0 if paid_in_full else non_negative(raw_paid, "Paid amount")
    invoice_date = str(data.get("invoice_date") or india_now().date().isoformat())
    shipping_charge = non_negative(data.get("shipping_charge"), "Shipping charge")
    shipping_gst_rate = 0.0 if quick else min(non_negative(data.get("shipping_gst_rate"), "Shipping GST rate"), 100.0)
    with db(write=True) as con:
        customer: dict[str, Any] | None = None
        if customer_id:
            customer = one(con.execute("SELECT * FROM customers WHERE id = ?", (customer_id,)))
            if not customer:
                raise ValueError("Customer not found")
        customer_name = str(data.get("customer_name") or (customer or {}).get("name") or "Cash Customer").strip()
        customer_phone = str(data.get("customer_phone") or (customer or {}).get("phone") or "").strip()
        customer_gstin = "" if quick else gstin(data.get("customer_gstin") or (customer or {}).get("gstin") or "")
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
        place_of_supply = "" if quick else str(data.get("place_of_supply") or "").strip()
        if not place_of_supply and not quick:
            if customer_state:
                place_of_supply = customer_state
            elif settings.get("state"):
                place_of_supply = f"{settings['state']} ({settings['state_code']})" if settings.get("state_code") else str(settings["state"])
        lines: list[dict[str, Any]] = []
        requested: dict[int, float] = {}
        for incoming in sale_lines:
            product = one(con.execute("SELECT * FROM products WHERE id = ? AND active = 1", (incoming.get("product_id"),)))
            if not product:
                raise ValueError("A product in this bill no longer exists")
            requested[product["id"]] = money(requested.get(product["id"], 0) + money(incoming.get("quantity"), "Quantity"))
            if money(product[stock_col]) < requested[product["id"]]:
                raise ValueError(f"Insufficient {'Non-GST' if quick else 'GST'} stock for {product['name']} (available {product[stock_col]:g} {product['unit']})")
            lines.append(quote_line(product, incoming.get("quantity"), inter_state, incoming.get("discount_percent", 0), str(incoming.get("description") or ""), incoming.get("unit_price"), taxed=not quick))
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
        if paid_in_full:
            paid = 0.0 if payment_mode == "Credit" else grand_total
        if paid > grand_total:
            raise ValueError("Paid amount cannot be greater than the invoice total")
        balance = money(grand_total - paid)
        if balance > 0 and customer_id:  # a balance without a saved customer is allowed; it just isn't tracked as a receivable
            account = one(con.execute("SELECT name, outstanding, credit_limit FROM customers WHERE id = ?", (customer_id,))) or {}
            limit = money(account.get("credit_limit"))
            if limit > 0 and money(account.get("outstanding")) + balance > limit:
                raise ValueError(f"Credit limit exceeded for {account.get('name')}: limit {limit:,.2f}, outstanding {money(account.get('outstanding')):,.2f}")
        invoice_no = next_number(con, "invoices", "invoice_no", "Q" if quick else settings["invoice_prefix"])
        con.execute("""INSERT INTO invoices (
            invoice_no,invoice_date,due_date,po_number,po_date,customer_id,customer_name,customer_phone,
            customer_gstin,customer_address,customer_state,contact_person,place_of_supply,
            waybill_no,lr_no,delivery_note,vehicle_no,shipping_method,is_interstate,
            gross_total,discount_total,shipping_charge,shipping_gst_rate,shipping_tax,
            subtotal,cgst_total,sgst_total,igst_total,round_off,grand_total,paid_amount,balance_amount,
            payment_mode,notes,created_at,bill_type
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""", (
            invoice_no, invoice_date, str(data.get("due_date") or "").strip(),
            str(data.get("po_number") or "").strip(), str(data.get("po_date") or "").strip(),
            customer_id, customer_name, customer_phone, customer_gstin, customer_address, customer_state,
            str(data.get("contact_person") or "").strip(), place_of_supply,
            str(data.get("waybill_no") or "").strip(), str(data.get("lr_no") or "").strip(),
            str(data.get("delivery_note") or "").strip(), str(data.get("vehicle_no") or "").strip(),
            str(data.get("shipping_method") or "").strip(), int(inter_state),
            gross_total, discount_total, shipping_charge, shipping_gst_rate, shipping_tax,
            subtotal, cgst_total, sgst_total, igst_total, round_off, grand_total, paid, balance,
            payment_mode, str(data.get("notes") or ""), now(), bill_type,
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
            con.execute(f"UPDATE products SET {stock_col} = {stock_col} - ?, updated_at = ? WHERE id = ?", (line["quantity"], now(), line["product_id"]))
        if customer_id and balance:
            con.execute("UPDATE customers SET outstanding = outstanding + ? WHERE id = ?", (balance, customer_id))
        if paid:
            con.execute("INSERT INTO payments (payment_date,customer_id,customer_name,invoice_id,amount,payment_mode,reference_no,notes,created_at,bill_type) VALUES (?,?,?,?,?,?,?,?,?,?)", (invoice_date, customer_id, customer_name, invoice_id, paid, payment_mode, str(data.get("reference_no") or ""), "Bill payment", now(), bill_type))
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
    mode = mode_of((query.get("mode") or [""])[0])
    if mode != "all":
        clauses.append("bill_type = ?"); values.append(mode)
    where = " WHERE " + " AND ".join(clauses) if clauses else ""
    with db() as con:
        return rows(con.execute("SELECT * FROM invoices" + where + " ORDER BY id DESC LIMIT 500", values))


def create_purchase(data: dict[str, Any]) -> dict[str, Any]:
    entries = data.get("items") or []
    if not entries:
        raise ValueError("Add at least one purchase item")
    quick = str(data.get("bill_type") or "").lower() == "quick"  # non-GST purchase: no tax, own number series and stock
    stock_col = "stock_quick" if quick else "stock_qty"
    vendor_name = require(data.get("vendor_name"), "Vendor name")
    vendor_gstin = "" if quick else gstin(data.get("vendor_gstin"))
    paid_amount = non_negative(data.get("paid_amount"), "Paid amount")
    with db(write=True) as con:
        resolved = []
        for raw in entries:
            product_id = raw.get("product_id")
            product = one(con.execute("SELECT * FROM products WHERE id = ?", (product_id,))) if product_id else None
            if not product:
                rate = 5.0 if quick else non_negative(raw.get("gst_rate"), "GST rate")  # product's own GST rate, used when sold on a GST bill
                new_id = insert_product(con, product_fields({"name": raw.get("product_name"), "barcode": raw.get("barcode"), "hsn": raw.get("hsn"), "unit": raw.get("unit", "kg"), "purchase_price": raw.get("unit_price"), "sale_price": raw.get("sale_price", raw.get("unit_price")), "stock_qty": 0, "cgst_rate": rate / 2, "sgst_rate": rate / 2, "igst_rate": rate}))
                product = one(con.execute("SELECT * FROM products WHERE id = ?", (new_id,))) or {}
            qty, price, rate = money(raw.get("quantity"), "Quantity"), non_negative(raw.get("unit_price"), "Purchase rate"), 0.0 if quick else non_negative(raw.get("gst_rate"), "GST rate")
            if qty <= 0:
                raise ValueError("Purchase quantity must be greater than zero")
            taxable = money(qty * price)
            resolved.append({"product": product, "quantity": qty, "unit_price": price, "gst_rate": rate, "line_total": money(taxable * (1 + rate / 100))})
        subtotal = money(sum(item["quantity"] * item["unit_price"] for item in resolved))
        total = money(sum(item["line_total"] for item in resolved))
        settings = one(con.execute("SELECT invoice_prefix FROM settings WHERE id = 1")) or {"invoice_prefix": "RRM"}
        purchase_no = next_number(con, "purchases", "purchase_no", "QP" if quick else f"{settings['invoice_prefix']}P")
        con.execute("INSERT INTO purchases (purchase_no,vendor_name,vendor_gstin,bill_date,subtotal,tax_total,grand_total,paid_amount,notes,created_at,bill_type) VALUES (?,?,?,?,?,?,?,?,?,?,?)", (purchase_no, vendor_name, vendor_gstin, str(data.get("bill_date") or india_now().date().isoformat()), subtotal, money(total - subtotal), total, paid_amount, str(data.get("notes") or ""), now(), "quick" if quick else "gst"))
        purchase_id = con.execute("SELECT last_insert_rowid()").fetchone()[0]
        for item in resolved:
            product = item["product"]
            con.execute("INSERT INTO purchase_items (purchase_id,product_id,product_name,hsn,quantity,unit_price,gst_rate,line_total) VALUES (?,?,?,?,?,?,?,?)", (purchase_id, product["id"], product["name"], product["hsn"], item["quantity"], item["unit_price"], item["gst_rate"], item["line_total"]))
            con.execute(f"UPDATE products SET {stock_col} = {stock_col} + ?, purchase_price = ?, updated_at = ? WHERE id = ?", (item["quantity"], item["unit_price"], now(), product["id"]))
        result = one(con.execute("SELECT * FROM purchases WHERE id = ?", (purchase_id,)))
    return result or {}


def list_purchases(mode: str = "all") -> list[dict[str, Any]]:
    f, fp = bill_filter(mode_of(mode))
    with db() as con:
        return rows(con.execute(f"SELECT * FROM purchases WHERE 1 = 1{f} ORDER BY id DESC LIMIT 300", fp))


def transfer_stock(data: dict[str, Any]) -> dict[str, Any]:
    """Move quantity between a product's GST stock and its Non-GST stock."""
    direction = str(data.get("direction") or "")
    if direction not in ("gst_to_quick", "quick_to_gst"):
        raise ValueError("Choose a transfer direction")
    source, target = ("stock_qty", "stock_quick") if direction == "gst_to_quick" else ("stock_quick", "stock_qty")
    qty = money(data.get("quantity"), "Quantity")
    if qty <= 0:
        raise ValueError("Transfer quantity must be greater than zero")
    with db(write=True) as con:
        product = one(con.execute("SELECT * FROM products WHERE id = ? AND active = 1", (int(data.get("product_id") or 0),)))
        if not product:
            raise ValueError("Product not found")
        if money(product[source]) < qty:
            raise ValueError(f"Only {product[source]:g} {product['unit']} available in {'GST' if source == 'stock_qty' else 'Non-GST'} stock")
        con.execute(f"UPDATE products SET {source} = {source} - ?, {target} = {target} + ?, updated_at = ? WHERE id = ?", (qty, qty, now(), product["id"]))
        result = one(con.execute("SELECT * FROM products WHERE id = ?", (product["id"],))) or {}
    result["stock_gst"], result["stock_all"] = result["stock_qty"], money(result["stock_qty"] + result["stock_quick"])
    return result


def create_payment(data: dict[str, Any]) -> dict[str, Any]:
    customer_id = int(data.get("customer_id") or 0)
    if not customer_id:
        raise ValueError("Select a customer")
    amount = money(data.get("amount"), "Payment amount")
    if amount <= 0:
        raise ValueError("Payment amount must be greater than zero")
    with db(write=True) as con:
        customer = one(con.execute("SELECT * FROM customers WHERE id = ?", (customer_id,)))
        if not customer:
            raise ValueError("Customer not found")
        if amount > money(customer["outstanding"]):
            raise ValueError("Payment is greater than the customer's outstanding balance")
        con.execute("UPDATE customers SET outstanding = outstanding - ? WHERE id = ?", (amount, customer_id))
        con.execute("INSERT INTO payments (payment_date,customer_id,customer_name,invoice_id,amount,payment_mode,reference_no,notes,created_at,bill_type) VALUES (?,?,?,?,?,?,?,?,?,?)", (str(data.get("payment_date") or india_now().date().isoformat()), customer_id, customer["name"], data.get("invoice_id") or None, amount, str(data.get("payment_mode") or "Cash"), str(data.get("reference_no") or ""), str(data.get("notes") or ""), now(), "quick" if mode_of(data.get("mode"), "gst") == "quick" else "gst"))
        payment_id = con.execute("SELECT last_insert_rowid()").fetchone()[0]
        result = one(con.execute("SELECT * FROM payments WHERE id = ?", (payment_id,)))
    return result or {}


def list_payments(mode: str = "all") -> list[dict[str, Any]]:
    f, fp = bill_filter(mode_of(mode))
    with db() as con:
        return rows(con.execute(f"SELECT * FROM payments WHERE 1 = 1{f} ORDER BY id DESC LIMIT 500", fp))


def reports(query: dict[str, list[str]]) -> dict[str, Any]:
    date_from = (query.get("from") or [india_now().replace(day=1).date().isoformat()])[0]
    date_to = (query.get("to") or [india_now().date().isoformat()])[0]
    mode = mode_of((query.get("mode") or [""])[0])
    f, fp = bill_filter(mode)
    fi, _ = bill_filter(mode, "i.bill_type")
    with db() as con:
        sales = one(con.execute(f"SELECT COUNT(*) invoices, COALESCE(SUM(subtotal),0) taxable, COALESCE(SUM(cgst_total + sgst_total + igst_total),0) gst, COALESCE(SUM(grand_total),0) total FROM invoices WHERE invoice_date BETWEEN ? AND ?{f}", (date_from, date_to, *fp))) or {}
        purchases = one(con.execute(f"SELECT COUNT(*) bills, COALESCE(SUM(grand_total),0) total FROM purchases WHERE bill_date BETWEEN ? AND ?{f}", (date_from, date_to, *fp))) or {}
        payments = one(con.execute(f"SELECT COALESCE(SUM(amount),0) total FROM payments WHERE payment_date BETWEEN ? AND ?{f}", (date_from, date_to, *fp))) or {}
        receivable = one(con.execute("SELECT COALESCE(SUM(outstanding),0) total FROM customers")) or {}
        # The GST return table only ever covers GST bills; quick (non-GST) bills have no tax to report.
        gst = rows(con.execute("SELECT hsn, SUM(taxable_value) taxable_value, SUM(cgst_amount) cgst, SUM(sgst_amount) sgst, SUM(igst_amount) igst FROM invoice_items ii JOIN invoices i ON i.id = ii.invoice_id WHERE i.invoice_date BETWEEN ? AND ? AND i.bill_type = 'gst' GROUP BY hsn ORDER BY taxable_value DESC", (date_from, date_to))) if mode != "quick" else []
        invoices = rows(con.execute(f"SELECT id, invoice_no, invoice_date, customer_name, customer_gstin, subtotal, cgst_total, sgst_total, igst_total, grand_total, bill_type FROM invoices i WHERE invoice_date BETWEEN ? AND ?{fi} ORDER BY invoice_date DESC", (date_from, date_to, *fp)))
        by_type = rows(con.execute("SELECT bill_type, COUNT(*) invoices, COALESCE(SUM(grand_total),0) total FROM invoices WHERE invoice_date BETWEEN ? AND ? GROUP BY bill_type", (date_from, date_to)))
    return {"mode": mode, "from": date_from, "to": date_to, "sales": sales, "purchases": purchases, "payments": payments, "receivable": receivable, "gst": gst, "invoices": invoices, "by_type": by_type}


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
                    # Skip the system disk, which appears as a link to "/".
                    paths = [str(path) for path in vol.iterdir() if path.is_dir() and path.resolve() != Path("/")]
                except (PermissionError, OSError):
                    paths = []
        else:
            for base in (Path("/media"), Path("/run/media")):
                try:
                    paths += [str(path) for path in base.glob("*/*") if path.is_dir()]
                except (PermissionError, OSError):
                    continue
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


def local_backup_dir() -> Path:
    """Backups kept on this computer, outside the app's data folder so a reinstall does not remove them."""
    return Path.home() / "Documents" / "RajamaniPOS Backups"


def backup_targets() -> list[dict[str, str]]:
    return [{"path": str(local_backup_dir()), "label": "This computer"}, *removable_drives()]


def local_backups() -> list[dict[str, Any]]:
    folder = local_backup_dir()
    if not folder.is_dir():
        return []
    files = sorted(folder.glob("*.rmbk"), key=lambda item: item.stat().st_mtime, reverse=True)
    return [{"path": str(item), "name": item.name, "size": item.stat().st_size} for item in files[:30]]


def installed_printers() -> list[str]:
    """Names of printers installed on this computer (for the Settings page)."""
    if sys.platform == "win32":
        command = ["powershell", "-NoProfile", "-Command", "Get-Printer | Select-Object -ExpandProperty Name"]
    else:
        command = ["lpstat", "-e"]
    try:
        completed = subprocess.run(command, capture_output=True, text=True, timeout=8, check=False)
    except (OSError, subprocess.SubprocessError):
        return []
    return sorted({line.strip() for line in completed.stdout.splitlines() if line.strip()})


def key_from_password(password: str, salt: bytes) -> bytes:
    raw = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, 600_000, dklen=32)
    return base64.urlsafe_b64encode(raw)


def create_backup(data: dict[str, Any]) -> dict[str, Any]:
    if Fernet is None:
        raise ValueError("Backup encryption is unavailable. Run pip install -r backend/requirements.txt")
    password = require(data.get("password"), "Backup password")
    drive = require(data.get("drive_path"), "Backup location")
    if drive not in {item["path"] for item in backup_targets()}:
        raise ValueError("Choose a backup location from the list")
    Path(drive).mkdir(parents=True, exist_ok=True)
    stamp = india_now().strftime("%Y%m%d-%H%M%S")
    target = Path(drive) / f"RajamaniPOS-{stamp}.rmbk"
    salt = os.urandom(16)
    with tempfile.NamedTemporaryFile(suffix=".db", delete=False) as temp:
        temp_path = Path(temp.name)
    try:
        with db() as source:
            destination = sqlite3.connect(temp_path)
            try:
                source.backup(destination)
            finally:
                destination.close()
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
    with tempfile.NamedTemporaryFile(suffix=".db", delete=False) as temp:
        temp.write(database)
        incoming_path = Path(temp.name)
    safety_copy = DB_PATH.with_name(f"rajamani_pos.before-restore-{india_now().strftime('%Y%m%d-%H%M%S')}.db")
    try:
        incoming = sqlite3.connect(incoming_path)
        try:
            if incoming.execute("PRAGMA integrity_check").fetchone()[0] != "ok":
                raise ValueError("Backup database failed its integrity check")
            if not incoming.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'invoices'").fetchone():
                raise ValueError("Backup does not contain POS data")
            # Use SQLite's online backup API in both directions so the live
            # WAL database is never overwritten file-by-file.
            with db() as live:
                copy = sqlite3.connect(safety_copy)
                try:
                    live.backup(copy)
                finally:
                    copy.close()
                incoming.backup(live)
        finally:
            incoming.close()
    finally:
        incoming_path.unlink(missing_ok=True)
    initialise()
    return {"restored": str(backup_file), "safety_copy": str(safety_copy)}


# ---------- license ----------
# Licenses are created by licensor/licensor.py (not shipped). The POS holds only
# the public key, so it can verify a license file but never create one.
LICENSE_REQUIRED = False  # set to True to make the POS ask for a license again
LICENSE_PRODUCT = "rajamani-pos"
LICENSE_PUBLIC_KEY = b"""-----BEGIN PUBLIC KEY-----
MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEVor/Uq2lhfw9f3zpt+2f40nacyn2
WZ0TcwizXCFZJZBKECokFuIgs7UJ4JMF3/0vjHqJExz6ZMuObsVm5R2lKw==
-----END PUBLIC KEY-----
"""
LICENSE_PATH = DATA_DIR / "license.lic"
LICENSE_SEEN_PATH = DATA_DIR / "license.seen"  # latest GMT time the app ran; catches clock roll-back when offline
OPEN_ROUTES = {"/health", "/license", "/license/renew"}
# Admin password that may set a new expiry date from Settings. Only a PBKDF2 hash lives here.
# This is the first password. The admin changes it in Settings → Admin password (kept in the data folder).
ADMIN_PASSWORD_HASH = "pbkdf2$f32410e28435c12aa48c42e91bf6f4d4$f5f9ff39b5de5910b302d10911266ef1bbfe7f02ec4ffe1653c6200b29d03e11"
ADMIN_PASSWORD_PATH = DATA_DIR / "admin.pw"  # set by "Change admin password"; overrides the hash above
LICENSE_EXT_PATH = DATA_DIR / "license.ext"  # local renewal: {"expires": "YYYY-MM-DD", "mac": ...}
_renew_failures = 0
_license: dict[str, Any] | None = None  # verified payload of the installed license

# ---------- clock check (all license times are GMT/UTC) ----------
# A background thread fetches the real GMT time from the internet. The POS
# refuses to work while the computer clock differs from it by more than
# CLOCK_TOLERANCE. With no internet, the computer clock is used but may not go
# back before the last time the app ran.
CLOCK_TOLERANCE = timedelta(minutes=5)
NTP_SERVERS = ("time.google.com", "time.cloudflare.com", "pool.ntp.org")
_internet_time: tuple[datetime, float] | None = None  # (GMT time from internet, time.monotonic() when fetched)
_recheck_clock = threading.Event()


def fetch_internet_gmt() -> datetime | None:
    for host in NTP_SERVERS:
        try:
            with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
                sock.settimeout(2)
                sock.sendto(b"\x1b" + 47 * b"\0", (host, 123))
                reply = sock.recv(48)
            if len(reply) == 48:
                return datetime.fromtimestamp(struct.unpack("!I", reply[40:44])[0] - 2208988800, timezone.utc)
        except OSError:
            continue
    try:  # networks that block NTP usually still allow HTTPS
        with urllib.request.urlopen(urllib.request.Request("https://www.google.com", method="HEAD"), timeout=4) as response:
            return parsedate_to_datetime(response.headers["Date"]).astimezone(timezone.utc)
    except (OSError, ValueError, TypeError):
        return None


def clock_monitor() -> None:
    global _internet_time
    while True:
        fetched = fetch_internet_gmt()
        if fetched:
            _internet_time = (fetched, time.monotonic())
        _recheck_clock.wait(600 if fetched else 60)
        _recheck_clock.clear()


def last_seen() -> datetime | None:
    text = LICENSE_SEEN_PATH.read_text().strip() if LICENSE_SEEN_PATH.exists() else ""
    if not text:
        return None
    seen = datetime.fromisoformat(text)
    return seen if seen.tzinfo else seen.replace(tzinfo=timezone.utc)


def gmt_now() -> tuple[datetime, str]:
    """Return (trusted GMT now, problem with the computer clock or "")."""
    device = datetime.now(timezone.utc)
    if _internet_time:
        fetched, at = _internet_time
        real = fetched + timedelta(seconds=time.monotonic() - at)
        if abs(device - real) > CLOCK_TOLERANCE:
            _recheck_clock.set()  # re-sync in case the computer was asleep; "Try again" picks it up
            return real, (f"The computer date/time is wrong. Correct GMT time is {real:%d %b %Y %H:%M}. "
                          "Turn on 'Set time automatically' in Windows date & time settings, then try again.")
        return real, ""
    seen = last_seen()
    if seen and device < seen - CLOCK_TOLERANCE:
        return device, f"The computer date/time ({device:%d %b %Y %H:%M} GMT) is earlier than the last use. Correct the date and time."
    return device, ""


def b64decode(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


# ECDSA P-256 / SHA-256 signature check in plain Python, so the POS needs no
# extra package to read a license. Only verification lives here; signing needs
# the private key, which stays with licensor/licensor.py.
EC_P = 0xFFFFFFFF00000001000000000000000000000000FFFFFFFFFFFFFFFFFFFFFFFF
EC_A = EC_P - 3
EC_B = 0x5AC635D8AA3A93E7B3EBBD55769886BC651D06B0CC53B0F63BCE3C3E27D2604B
EC_N = 0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551
EC_G = (0x6B17D1F2E12C4247F8BCE6E563A440F277037D812DEB33A0F4A13945D898C296,
        0x4FE342E2FE1A7F9B8EE7EB4A7C0F9E162BCE33576B315ECECBB6406837BF51F5)
Point = Optional[tuple[int, int]]


def ec_add(p1: Point, p2: Point) -> Point:
    if p1 is None: return p2
    if p2 is None: return p1
    (x1, y1), (x2, y2) = p1, p2
    if x1 == x2 and (y1 + y2) % EC_P == 0:
        return None
    if p1 == p2:
        slope = (3 * x1 * x1 + EC_A) * pow(2 * y1, -1, EC_P) % EC_P
    else:
        slope = (y2 - y1) * pow(x2 - x1, -1, EC_P) % EC_P
    x3 = (slope * slope - x1 - x2) % EC_P
    return x3, (slope * (x1 - x3) - y1) % EC_P


def ec_multiply(k: int, point: Point) -> Point:
    result: Point = None
    while k:
        if k & 1:
            result = ec_add(result, point)
        point = ec_add(point, point)
        k >>= 1
    return result


def pem_public_point(pem: bytes) -> tuple[int, int]:
    der = base64.b64decode(b"".join(line for line in pem.split(b"\n") if line and not line.startswith(b"-----")))
    if len(der) != 91 or der[-65] != 4:
        raise ValueError("LICENSE_PUBLIC_KEY must be an uncompressed P-256 public key")
    x, y = int.from_bytes(der[-64:-32], "big"), int.from_bytes(der[-32:], "big")
    if (y * y - x * x * x - EC_A * x - EC_B) % EC_P:
        raise ValueError("LICENSE_PUBLIC_KEY is not on the P-256 curve")
    return x, y


def der_signature(signature: bytes) -> tuple[int, int]:
    """Read the DER SEQUENCE { INTEGER r, INTEGER s } that the licensor writes."""
    if len(signature) < 8 or signature[0] != 0x30 or signature[1] != len(signature) - 2:
        raise ValueError("bad signature")
    values, index = [], 2
    for _ in range(2):
        if signature[index] != 0x02:
            raise ValueError("bad signature")
        length = signature[index + 1]
        values.append(int.from_bytes(signature[index + 2:index + 2 + length], "big"))
        index += 2 + length
    if index != len(signature):
        raise ValueError("bad signature")
    return values[0], values[1]


def ecdsa_sha256_valid(public: tuple[int, int], message: bytes, signature: bytes) -> bool:
    r, s = der_signature(signature)
    if not (1 <= r < EC_N and 1 <= s < EC_N):
        return False
    e = int.from_bytes(hashlib.sha256(message).digest(), "big")
    w = pow(s, -1, EC_N)
    point = ec_add(ec_multiply(e * w % EC_N, EC_G), ec_multiply(r * w % EC_N, public))
    return point is not None and point[0] % EC_N == r


LICENSE_PUBLIC_POINT = pem_public_point(LICENSE_PUBLIC_KEY)


def verify_license(text: str) -> dict[str, Any]:
    try:
        body, signature = text.strip().split(".")
        payload_bytes = b64decode(body)
        if not ecdsa_sha256_valid(LICENSE_PUBLIC_POINT, payload_bytes, b64decode(signature)):
            raise ValueError("signature mismatch")
        payload = json.loads(payload_bytes)
        date.fromisoformat(payload["expires"])
    except (ValueError, KeyError, TypeError, IndexError, binascii.Error) as error:
        raise ValueError("This is not a valid license file") from error
    if payload.get("product") != LICENSE_PRODUCT:
        raise ValueError("This license is for a different product")
    return payload


def license_state(payload: dict[str, Any]) -> dict[str, Any]:
    now_gmt, clock_problem = gmt_now()
    info = {"customer": payload["customer"], "expires": payload["expires"], "clock_verified": _internet_time is not None}
    if clock_problem:
        return {**info, "valid": False, "reason": clock_problem}
    seen = last_seen()
    if not seen or now_gmt - seen > timedelta(hours=1) or (info["clock_verified"] and seen > now_gmt):
        LICENSE_SEEN_PATH.write_text(now_gmt.isoformat(timespec="seconds"))
    today = now_gmt.date()
    expires = date.fromisoformat(payload["expires"])
    if today > expires:
        return {**info, "valid": False, "reason": f"The license expired on {payload['expires']} (GMT). The admin can renew it in Settings with the admin password."}
    return {**info, "valid": True, "days_left": (expires - today).days}


@functools.lru_cache(maxsize=1)
def machine_id() -> str:
    """A stable identifier of this computer (Windows MachineGuid)."""
    try:
        if sys.platform == "win32":
            import winreg
            with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\Microsoft\Cryptography", 0, winreg.KEY_READ | winreg.KEY_WOW64_64KEY) as key:
                return str(winreg.QueryValueEx(key, "MachineGuid")[0])
        if sys.platform == "darwin":
            output = subprocess.run(["ioreg", "-rd1", "-c", "IOPlatformExpertDevice"], capture_output=True, text=True, timeout=5).stdout
            match = re.search(r'"IOPlatformUUID" = "([^"]+)"', output)
            if match:
                return match.group(1)
        return Path("/etc/machine-id").read_text().strip()
    except (OSError, subprocess.SubprocessError):
        return str(uuid.getnode())


def license_binding(payload: dict[str, Any]) -> str:
    """Ties an installed license to this computer, so copying the data folder to another PC does not carry it."""
    return hashlib.sha256(f"{LICENSE_PRODUCT}|{payload.get('id', '')}|{machine_id()}".encode()).hexdigest()


def current_admin_hash() -> str:
    try:
        text = ADMIN_PASSWORD_PATH.read_text(encoding="ascii").strip()
        if text.count("$") == 2 and text.startswith("pbkdf2$"):
            return text
    except OSError:
        pass
    return ADMIN_PASSWORD_HASH


def admin_password_ok(password: str) -> bool:
    _, salt, expected = current_admin_hash().split("$")
    actual = hashlib.pbkdf2_hmac("sha256", password.encode(), bytes.fromhex(salt), 200_000).hex()
    return hmac.compare_digest(actual, expected)


def extension_mac(expires: str) -> str:
    key = hashlib.sha256(f"{LICENSE_PRODUCT}|expiry|{machine_id()}".encode()).digest()  # independent of the password, so changing it keeps the renewal
    return hmac.new(key, f"{LICENSE_PRODUCT}|{expires}".encode(), hashlib.sha256).hexdigest()


def read_extension() -> Optional[date]:
    """Expiry date set by the admin in Settings, or None. A file that was edited by hand or copied from another PC is ignored."""
    try:
        data = json.loads(LICENSE_EXT_PATH.read_text(encoding="ascii"))
        if hmac.compare_digest(str(data["mac"]), extension_mac(str(data["expires"]))):
            return date.fromisoformat(str(data["expires"]))
    except (OSError, ValueError, KeyError, TypeError):
        pass
    return None


def change_admin_password(data: dict[str, Any]) -> dict[str, Any]:
    global _renew_failures
    if _renew_failures >= 3:
        time.sleep(min(2 ** (_renew_failures - 2), 30))
    if not admin_password_ok(str(data.get("current") or "")):
        _renew_failures += 1
        raise ValueError("Current admin password is wrong")
    _renew_failures = 0
    new = str(data.get("new") or "")
    if len(new) < 6:
        raise ValueError("The new password must be at least 6 characters")
    salt = os.urandom(16)
    ADMIN_PASSWORD_PATH.write_text(f"pbkdf2${salt.hex()}${hashlib.pbkdf2_hmac('sha256', new.encode(), salt, 200_000).hex()}", encoding="ascii")
    return {"changed": True}


def renew_license(data: dict[str, Any]) -> dict[str, Any]:
    """Admin password + new expiry date. No license file is needed."""
    global _renew_failures
    if _renew_failures >= 3:
        time.sleep(min(2 ** (_renew_failures - 2), 30))  # slow down guessing
    if not admin_password_ok(str(data.get("password") or "")):
        _renew_failures += 1
        raise ValueError("Wrong admin password")
    _renew_failures = 0
    try:
        expires = date.fromisoformat(str(data.get("expires") or ""))
    except ValueError:
        raise ValueError("Choose the new expiry date") from None
    today_gmt = gmt_now()[0].date()
    if expires <= today_gmt:
        raise ValueError("The expiry date must be after today")
    if expires > today_gmt + timedelta(days=3660):
        raise ValueError("The expiry date is too far away")
    LICENSE_EXT_PATH.write_text(json.dumps({"expires": expires.isoformat(), "mac": extension_mac(expires.isoformat())}), encoding="ascii")
    status = license_status()
    if not status["valid"]:
        raise ValueError(status["reason"])
    return status


def license_status() -> dict[str, Any]:
    global _license
    if not LICENSE_REQUIRED:
        extension = read_extension()
        return {"valid": True, "required": False, "expires": extension.isoformat() if extension else "",
                "days_left": (extension - gmt_now()[0].date()).days if extension else None}
    problem = ""
    if _license is None and LICENSE_PATH.exists():  # a license file from an earlier version still works
        lines = LICENSE_PATH.read_text(encoding="ascii", errors="replace").split()
        try:
            payload = verify_license(lines[0] if lines else "")
            if len(lines) < 2 or lines[1] != license_binding(payload):
                problem = "This license is locked to another computer."
            else:
                _license = payload
        except ValueError as error:
            problem = str(error)
    payload = _license
    extension = read_extension()
    if payload is None:
        if extension is None:
            return {"valid": False, "reason": (problem + " " if problem else "") + "The POS is not activated. The admin can activate it with the admin password and an expiry date."}
        try:
            with db() as con:
                name = (one(con.execute("SELECT business_name FROM settings WHERE id = 1")) or {}).get("business_name")
        except sqlite3.Error:
            name = ""
        payload = {"customer": name or "Rajamani Rice Mill", "expires": extension.isoformat()}
    elif extension and extension > date.fromisoformat(payload["expires"]):
        payload = {**payload, "expires": extension.isoformat()}
    return license_state(payload)


def install_license(data: dict[str, Any]) -> dict[str, Any]:
    """Install a license, lock it to this computer and, when given a file path,
    delete that file so the same file cannot be installed again."""
    global _license
    source = Path(str(data["path"])) if data.get("path") else None
    if source:
        if source.suffix.lower() != ".lic" or not source.is_file():
            raise ValueError("Select a .lic license file")
        text = source.read_text(encoding="ascii", errors="replace")
    else:
        text = require(data.get("content"), "License file")
    payload = verify_license(text)
    status = license_state(payload)
    if not status["valid"]:
        raise ValueError(status["reason"])  # keep the current license untouched
    LICENSE_PATH.write_text(f"{text.strip()}\n{license_binding(payload)}\n", encoding="ascii")
    _license = payload
    if source:
        try:
            source.unlink()
            status["file_removed"] = True
        except OSError:
            status["file_removed"] = False
    return status


HandlerFn = Callable[[dict[str, list[str]], dict[str, Any]], Any]


class API(BaseHTTPRequestHandler):
    server_version = "RajamaniPOS/1.0"
    protocol_version = "HTTP/1.1"  # keep-alive: the UI reuses one connection

    def log_message(self, _: str, *__: Any) -> None:
        return

    def respond(self, data: Any, status: HTTPStatus = HTTPStatus.OK) -> None:
        body = b"" if status == HTTPStatus.NO_CONTENT else json.dumps(data, default=str).encode("utf-8")
        self.send_response(status)
        if body:
            self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        # Tauri uses a tauri:// origin in production; the server is loopback-only.
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Access-Control-Max-Age", "86400")
        self.end_headers()
        if body:
            self.wfile.write(body)

    def fail(self, error: Exception) -> None:
        if isinstance(error, LookupError):
            self.respond({"error": str(error)}, HTTPStatus.NOT_FOUND)
        elif isinstance(error, sqlite3.IntegrityError):
            self.respond({"error": "This record conflicts with existing data (duplicate value)"}, HTTPStatus.BAD_REQUEST)
        elif isinstance(error, sqlite3.OperationalError) and "locked" in str(error):
            self.respond({"error": "The database is busy. Please try again."}, HTTPStatus.SERVICE_UNAVAILABLE)
        elif isinstance(error, (ValueError, sqlite3.Error)):
            self.respond({"error": str(error)}, HTTPStatus.BAD_REQUEST)
        else:
            sys.stderr.write(f"Unexpected error: {error!r}\n")
            self.respond({"error": f"Unexpected error: {error}"}, HTTPStatus.INTERNAL_SERVER_ERROR)

    def licensed(self, route: str) -> bool:
        if route in OPEN_ROUTES:
            return True
        status = license_status()
        if not status["valid"]:
            self.respond({"error": status["reason"], "license": True}, HTTPStatus.FORBIDDEN)
        return bool(status["valid"])

    def do_OPTIONS(self) -> None:
        self.respond({}, HTTPStatus.NO_CONTENT)

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        query = parse_qs(parsed.query)
        try:
            route = parsed.path
            if not self.licensed(route): return
            if route == "/health": result = {"ok": True, "data_directory": str(DATA_DIR)}
            elif route == "/license": result = license_status()
            elif route == "/dashboard": result = dashboard((query.get("mode") or ["all"])[0])
            elif route == "/products": result = list_products((query.get("q") or [""])[0], (query.get("mode") or ["gst"])[0])
            elif route == "/customers": result = list_customers((query.get("q") or [""])[0])
            elif route == "/invoices": result = list_invoices(query)
            elif route == "/invoices/detail":
                with db() as con: result = invoice_detail(con, int((query.get("id") or ["0"])[0]))
            elif route == "/purchases": result = list_purchases((query.get("mode") or ["all"])[0])
            elif route == "/payments": result = list_payments((query.get("mode") or ["all"])[0])
            elif route == "/reports": result = reports(query)
            elif route == "/settings": result = get_settings()
            elif route == "/backup/drives": result = backup_targets()
            elif route == "/backup/local": result = local_backups()
            elif route == "/printers": result = installed_printers()
            else: raise LookupError("Route not found")
            self.respond(result)
        except Exception as error:
            self.fail(error)

    def do_POST(self) -> None:
        parsed = urlparse(self.path)
        try:
            data = payload_text(self)
            route = parsed.path
            if not self.licensed(route): return
            if route == "/admin/password": result = change_admin_password(data)
            elif route == "/license/renew": result = renew_license(data)
            elif route == "/license": result = install_license(data)
            elif route == "/products": result = save_product(data)
            elif route.startswith("/products/") and route.endswith("/delete"): result = delete_product(int(route.split("/")[2]))
            elif route.startswith("/products/"): result = save_product(data, int(route.rsplit("/", 1)[1]))
            elif route == "/customers": result = save_customer(data)
            elif route.startswith("/customers/"): result = save_customer(data, int(route.rsplit("/", 1)[1]))
            elif route == "/invoices": result = create_invoice(data)
            elif route == "/purchases": result = create_purchase(data)
            elif route == "/payments": result = create_payment(data)
            elif route == "/stock/transfer": result = transfer_stock(data)
            elif route == "/settings": result = save_settings(data)
            elif route == "/backup/create": result = create_backup(data)
            elif route == "/backup/restore": result = restore_backup(data)
            else: raise LookupError("Route not found")
            self.respond(result, HTTPStatus.CREATED)
        except Exception as error:
            self.fail(error)


if __name__ == "__main__":
    initialise()
    threading.Thread(target=clock_monitor, name="clock-monitor", daemon=True).start()
    print(f"{APP_NAME} local service listening on http://127.0.0.1:{PORT}")
    server = ThreadingHTTPServer(("127.0.0.1", PORT), API)
    server.daemon_threads = True
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
