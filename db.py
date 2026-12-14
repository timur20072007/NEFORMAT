"""SQLite: создание таблиц и начальные пять товаров. SQL-параметры передаём отдельно."""
import json
import os
import sqlite3
from contextlib import contextmanager
from pathlib import Path
from uuid import uuid4

ROOT = Path(__file__).resolve().parent
DATA = Path(os.environ.get("NEFORMAT_DATA_DIR", ROOT / "data")).resolve()
UPLOADS = DATA / "uploads"
DATABASE = DATA / "store.sqlite3"


@contextmanager
def connect():
    con = sqlite3.connect(DATABASE, timeout=15)
    con.row_factory = sqlite3.Row
    con.execute("PRAGMA foreign_keys = ON")
    try:
        yield con
        con.commit()
    except Exception:
        con.rollback()
        raise
    finally:
        con.close()


def initialize():
    DATA.mkdir(parents=True, exist_ok=True)
    UPLOADS.mkdir(exist_ok=True)
    with connect() as con:
        con.execute("PRAGMA journal_mode = WAL")
        con.executescript("""
        CREATE TABLE IF NOT EXISTS users (
            id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT UNIQUE NOT NULL,
            password_hash TEXT NOT NULL, is_admin INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS sessions (
            token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            csrf TEXT NOT NULL, expires INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS products (
            id INTEGER PRIMARY KEY, name TEXT NOT NULL, category TEXT NOT NULL,
            price_cents INTEGER NOT NULL CHECK(price_cents > 0), description TEXT NOT NULL,
            material TEXT NOT NULL DEFAULT '', care TEXT NOT NULL DEFAULT '',
            sizes TEXT NOT NULL, images TEXT NOT NULL, size_chart TEXT NOT NULL DEFAULT '[]',
            active INTEGER NOT NULL DEFAULT 1, version INTEGER NOT NULL DEFAULT 1,
            in_stock INTEGER NOT NULL DEFAULT 1
        );
        CREATE TABLE IF NOT EXISTS cart (
            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            product_id INTEGER NOT NULL REFERENCES products(id), size TEXT NOT NULL,
            quantity INTEGER NOT NULL CHECK(quantity BETWEEN 1 AND 99),
            PRIMARY KEY(user_id, product_id, size)
        );
        CREATE TABLE IF NOT EXISTS tracks (
            id INTEGER PRIMARY KEY, title TEXT NOT NULL, artist TEXT NOT NULL DEFAULT '',
            audio_url TEXT NOT NULL, cover TEXT NOT NULL DEFAULT '',
            product_id INTEGER NOT NULL REFERENCES products(id),
            version INTEGER NOT NULL DEFAULT 1, active INTEGER NOT NULL DEFAULT 1
        );
        CREATE TABLE IF NOT EXISTS orders (
            id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id),
            request_key TEXT NOT NULL, recipient TEXT NOT NULL, phone TEXT NOT NULL,
            address TEXT NOT NULL DEFAULT '', telegram TEXT NOT NULL DEFAULT '', vk TEXT NOT NULL DEFAULT '',
            comment TEXT NOT NULL, items TEXT NOT NULL,
            total_cents INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'Новый',
            created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
            UNIQUE(user_id, request_key)
        );
        CREATE TABLE IF NOT EXISTS messages (
            id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL,
            topic TEXT NOT NULL, message TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
        );
        CREATE TABLE IF NOT EXISTS telegram_reviews (
            id INTEGER PRIMARY KEY, chat_id INTEGER NOT NULL, message_id INTEGER NOT NULL,
            body TEXT NOT NULL, posted_at INTEGER NOT NULL, url TEXT NOT NULL,
            approved INTEGER NOT NULL DEFAULT 0, UNIQUE(chat_id, message_id)
        );
        CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        """)
        con.execute("BEGIN IMMEDIATE")
        # Обновляем существующую базу без удаления аккаунтов, товаров и заказов.
        product_columns = {row["name"] for row in con.execute("PRAGMA table_info(products)")}
        if "in_stock" not in product_columns:
            con.execute("ALTER TABLE products ADD COLUMN in_stock INTEGER NOT NULL DEFAULT 1")
        order_columns = {row["name"] for row in con.execute("PRAGMA table_info(orders)")}
        for column in ("telegram", "vk"):
            if column not in order_columns:
                con.execute(f"ALTER TABLE orders ADD COLUMN {column} TEXT NOT NULL DEFAULT ''")
        initialize_uids(con)
        # Метка предотвращает повторное добавление, даже если администратор скроет все вещи.
        if not con.execute("SELECT 1 FROM settings WHERE key='seeded'").fetchone():
            for item in json.loads((ROOT / "seed/products.json").read_text(encoding="utf-8")):
                images = ["/" + image for image in item["images"]]
                cover = "/" + item["cover"]
                images = [cover] + [image for image in images if image != cover]
                con.execute("""INSERT INTO products
                    (name,category,price_cents,description,material,care,sizes,images)
                    VALUES (?,?,?,?,?,?,?,?)""", (
                    item["name"], item["category"], item["price"] * 100, item["description"],
                    item.get("material") or "", item.get("care") or "",
                    json.dumps(item["sizes"], ensure_ascii=False), json.dumps(images),
                ))
            con.execute("INSERT INTO settings VALUES ('seeded','yes')")



def initialize_uids(con):
    # Имена таблиц заданы в коде. UID создаётся один раз; внутренние ключи не меняются.
    for table in ("users", "products", "orders", "tracks", "messages", "telegram_reviews"):
        columns = {row["name"] for row in con.execute(f"PRAGMA table_info({table})")}
        if "uid" not in columns:
            con.execute(f"ALTER TABLE {table} ADD COLUMN uid TEXT")
        existing = con.execute(f"SELECT id FROM {table} WHERE uid IS NULL").fetchall()
        con.executemany(f"UPDATE {table} SET uid=? WHERE id=?",
                        [(str(uuid4()), row["id"]) for row in existing])
        con.execute(f"CREATE UNIQUE INDEX IF NOT EXISTS {table}_uid ON {table}(uid)")
        con.execute(f"""CREATE TRIGGER IF NOT EXISTS {table}_assign_uid
            AFTER INSERT ON {table} WHEN NEW.uid IS NULL
            BEGIN
                UPDATE {table} SET uid=lower(
                    hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' ||
                    substr(hex(randomblob(2)), 2) || '-' ||
                    substr('89ab', (random() & 3) + 1, 1) ||
                    substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6))
                ) WHERE id=NEW.id;
            END""")

    if con.execute("SELECT 1 FROM settings WHERE key='uid_migration_v1'").fetchone():
        return
    ids = {row["id"]: row["uid"] for row in con.execute("SELECT id, uid FROM products")}
    featured = con.execute("SELECT value FROM settings WHERE key='featured_products'").fetchone()
    if featured:
        selected = [ids.get(item) if isinstance(item, int) else item
                    for item in json.loads(featured["value"])]
        con.execute("UPDATE settings SET value=? WHERE key='featured_products'",
                    (json.dumps([item for item in selected if item is not None]),))
    for order in con.execute("SELECT id, items FROM orders").fetchall():
        items = json.loads(order["items"])
        for item in items:
            if isinstance(item.get("id"), int):
                item["id"] = ids.get(item["id"])
        con.execute("UPDATE orders SET items=? WHERE id=?",
                    (json.dumps(items, ensure_ascii=False), order["id"]))
    con.execute("INSERT INTO settings VALUES ('uid_migration_v1', 'yes')")
