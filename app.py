"""FastAPI обслуживает API и разрешённые статические файлы магазина."""
import asyncio
import io
import hashlib
import json
import os
import secrets
import sqlite3
import time
from contextlib import asynccontextmanager, suppress
from pathlib import Path

from pydantic import UUID4

from fastapi import Depends, FastAPI, HTTPException, Query, Request, Response, UploadFile
from fastapi.exception_handlers import http_exception_handler
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from PIL import Image, ImageOps, UnidentifiedImageError
from starlette.exceptions import HTTPException as StarletteHTTPException

from db import ROOT, UPLOADS, connect, initialize
from audio_files import audio_extension
from telegram_reviews import configured as telegram_configured, list_reviews, moderate_review, poll_reviews, sync_reviews
from schemas import (
    AudioResponse, CartResponse, CatalogResponse, FeaturedResponse, FeedbackResponse, ImagesResponse,
    MessagesResponse, OrderResponse, OrdersResponse, ProductResponse, PublicTracksResponse, ReviewsResponse,
    ReviewSyncResponse, SessionResponse, SuccessResponse, TrackResponse, TracksResponse,
)
from schemas import CartInput, Checkout, Credentials, FeaturedProducts, Feedback, Input, OrderStatus, ProductInput, Registration, TrackInput
from security import allow_attempt, hash_password, token_hash, verify_password

STATIC = ROOT / "static"
SHOP_PAGES = {"index.html", "catalog.html", "product.html", "cart.html", "contacts.html", "account.html", "admin.html"}
COOKIE = "neformat_session"
SESSION_SECONDS = 7 * 24 * 3600
Image.MAX_IMAGE_PIXELS = 20_000_000


@asynccontextmanager
async def lifespan(app):
    initialize()
    poller = asyncio.create_task(poll_reviews()) if telegram_configured() else None
    try:
        yield
    finally:
        if poller:
            poller.cancel()
            with suppress(asyncio.CancelledError):
                await poller


# Папка нужна при создании StaticFiles; база создаётся в lifespan.
UPLOADS.mkdir(parents=True, exist_ok=True)
app = FastAPI(title="НЕФОРМАТ", lifespan=lifespan, docs_url="/api/docs", redoc_url=None)


@app.middleware("http")
async def security_headers(request: Request, call_next):
    if request.method not in ("GET", "HEAD", "OPTIONS"):
        origin = request.headers.get("origin")
        if origin and origin.rstrip("/") != str(request.base_url).rstrip("/"):
            return JSONResponse({"detail": "Запрос с другого сайта отклонён"}, status_code=403)
        length = request.headers.get("content-length", "0")
        if not length.isdigit() or int(length) > 64 * 1024 * 1024:
            return JSONResponse({"detail": "Слишком большой запрос"}, status_code=413)
    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Referrer-Policy"] = "same-origin"
    if request.url.path.startswith("/api/"):
        response.headers["Cache-Control"] = "no-store"
    elif request.url.path == "/" or Path(request.url.path).suffix in (".html", ".css", ".js"):
        # После правки проверяем свежесть страницы и стилей, а не используем старую копию.
        response.headers["Cache-Control"] = "no-cache"
    if request.url.path != "/api/docs":
        content_page = (request.url.path == "/" or request.url.path.lstrip("/") in SHOP_PAGES) and request.query_params.get("_content") == "1"
        ancestors = "'self'" if content_page else "'none'"
        response.headers["Content-Security-Policy"] = (
            "default-src 'self'; img-src 'self' blob:; style-src 'self'; script-src 'self'; "
            "connect-src 'self'; media-src 'self'; base-uri 'self'; form-action 'self'; "
            f"frame-ancestors {ancestors}"
        )
    return response


@app.exception_handler(StarletteHTTPException)
async def browser_error(request: Request, exc: StarletteHTTPException):
    errors = {
        401: ("Нужен вход", "Войди в аккаунт, чтобы открыть эту страницу."),
        403: ("Доступ закрыт", "У твоего аккаунта нет доступа к этой странице."),
        404: ("Страница не найдена", "Проверь адрес или вернись на главную."),
    }
    accepts_html = any(
        item.split(";", 1)[0].strip().lower() == "text/html"
        for item in request.headers.get("accept", "").split(",")
    )
    if request.method != "GET" or not accepts_html or exc.status_code not in errors:
        return await http_exception_handler(request, exc)

    title, description = errors[exc.status_code]
    action = '<a class="button" href="/account.html">Войти</a>' if exc.status_code == 401 else '<a class="button" href="/">На главную</a>'
    headers = dict(exc.headers or {})
    headers.update({"Vary": "Accept", "Cache-Control": "no-store"})
    return HTMLResponse(f"""<!doctype html>
<html lang="ru">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <link rel="icon" href="/images/favicon.svg" type="image/svg+xml">
  <link rel="stylesheet" href="/style.css?v=20261129-2">
  <title>{exc.status_code} — {title} | НЕФОРМАТ</title>
</head>
<body class="shop-shell">
  <div class="checker" aria-hidden="true"></div>
  <main class="container">
    <section class="info-panel">
      <img src="/images/logo.svg" alt="НЕФОРМАТ" width="220" height="35">
      <p class="eyebrow">{exc.status_code}</p>
      <h1>{title}</h1>
      <p>{description}</p>
      {action}
    </section>
  </main>
</body>
</html>""", status_code=exc.status_code, headers=headers)


@app.exception_handler(RequestValidationError)
async def validation_error(request, exc):
    errors = exc.errors()
    common = [error["msg"].removeprefix("Value error, ") for error in errors if error["loc"] == ("body",)]
    labels = {"telegram": "Telegram", "vk": "VK", "phone": "Телефон", "recipient": "Имя"}
    fields = sorted({labels.get(str(error["loc"][-1]), str(error["loc"][-1])) for error in errors if error["loc"] != ("body",)})
    detail = "; ".join(common + (["Проверьте заполнение полей: " + ", ".join(fields)] if fields else []))
    return JSONResponse({"detail": detail}, status_code=422)


def public_user(row):
    return {"id": row["uid"], "name": row["name"], "email": row["email"], "is_admin": bool(row["is_admin"])}


def session(request):
    token = request.cookies.get(COOKIE, "")
    if not token:
        return None
    with connect() as con:
        row = con.execute("""SELECT u.id,u.uid,u.name,u.email,u.is_admin,s.csrf FROM sessions s
            JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires>?""",
            (token_hash(token), int(time.time()))).fetchone()
    return dict(row) if row else None


def require_user(request: Request):
    user = session(request)
    if not user:
        raise HTTPException(401, "Войдите в аккаунт")
    if request.method not in ("GET", "HEAD") and not secrets.compare_digest(request.headers.get("X-CSRF-Token", "").encode(), user["csrf"].encode()):
        raise HTTPException(403, "Обновите страницу и повторите действие")
    return user


def require_admin(user=Depends(require_user)):
    if not user["is_admin"]:
        raise HTTPException(403, "Доступ только для администратора")
    return user


def limit(request, group, maximum=15):
    address = request.client.host if request.client else "local"
    if not allow_attempt(group + ":" + address, maximum):
        raise HTTPException(429, "Слишком много запросов. Подождите минуту")


def new_session(con, user, response, request):
    old = request.cookies.get(COOKIE)
    if old:
        con.execute("DELETE FROM sessions WHERE token_hash=?", (token_hash(old),))
    con.execute("DELETE FROM sessions WHERE expires<=?", (int(time.time()),))
    token, csrf = secrets.token_urlsafe(32), secrets.token_urlsafe(32)
    con.execute("INSERT INTO sessions VALUES (?,?,?,?)", (token_hash(token), user["id"], csrf, int(time.time()) + SESSION_SECONDS))
    response.set_cookie(COOKIE, token, max_age=SESSION_SECONDS, httponly=True, samesite="lax",
                        secure=request.url.scheme == "https" or os.environ.get("SECURE_COOKIES") == "1", path="/")
    return {"user": public_user(user), "csrf": csrf}


@app.get("/api/me", response_model=SessionResponse)
def me(request: Request):
    user = session(request)
    return {"user": public_user(user), "csrf": user["csrf"]} if user else {"user": None, "csrf": None}


@app.post("/api/register", status_code=201, response_model=SessionResponse)
def register(data: Registration, request: Request, response: Response):
    limit(request, "register", 8)
    password = hash_password(data.password)
    with connect() as con:
        try:
            cursor = con.execute("INSERT INTO users(name,email,password_hash) VALUES (?,?,?)", (data.name, data.email, password))
        except sqlite3.IntegrityError:
            raise HTTPException(409, "Этот email уже зарегистрирован")
        user = con.execute("SELECT * FROM users WHERE id=?", (cursor.lastrowid,)).fetchone()
        return new_session(con, user, response, request)


@app.post("/api/login", response_model=SessionResponse)
def login(data: Credentials, request: Request, response: Response):
    limit(request, "login")
    with connect() as con:
        user = con.execute("SELECT * FROM users WHERE email=?", (data.email,)).fetchone()
        if not user or not verify_password(data.password, user["password_hash"]):
            raise HTTPException(401, "Неверный email или пароль")
        return new_session(con, user, response, request)


@app.post("/api/logout", response_model=SuccessResponse)
def logout(request: Request, response: Response, user=Depends(require_user)):
    with connect() as con:
        con.execute("DELETE FROM sessions WHERE token_hash=?", (token_hash(request.cookies[COOKIE]),))
    response.delete_cookie(COOKIE, path="/")
    return {"ok": True}


def product_json(row):
    result = dict(row)
    result["id"] = result.pop("uid")
    for key in ("sizes", "images", "size_chart"):
        result[key] = json.loads(result[key])
    result["price"] = result["price_cents"] / 100
    result["image"] = result["images"][0]
    result["alt"] = result["name"]
    result["active"] = bool(result["active"])
    result["in_stock"] = bool(result["in_stock"])
    return result


def featured_ids(con, active_ids):
    setting = con.execute("SELECT value FROM settings WHERE key='featured_products'").fetchone()
    if setting is None:
        return active_ids[:6]
    available = set(active_ids)
    return [item_id for item_id in json.loads(setting["value"]) if item_id in available]


@app.get("/api/products", response_model=CatalogResponse)
def products(user=Depends(require_user)):
    with connect() as con:
        items = [product_json(row) for row in con.execute("SELECT * FROM products WHERE active=1 ORDER BY id")]
        return {"items": items, "featured_ids": featured_ids(con, [item["id"] for item in items])}


@app.get("/api/products/{product_id}", response_model=ProductResponse)
def product(product_id: UUID4, user=Depends(require_user)):
    with connect() as con:
        row = con.execute("SELECT * FROM products WHERE uid=? AND active=1", (str(product_id),)).fetchone()
        if not row:
            raise HTTPException(404, "Товар не найден или скрыт из продажи")
        return product_json(row)


def cart_json(con, user_id):
    items = []
    for row in con.execute("""SELECT p.*,c.size,c.quantity FROM cart c
        JOIN products p ON p.id=c.product_id WHERE c.user_id=? ORDER BY p.id,c.size""", (user_id,)):
        item = product_json(row)
        item["available"] = item["active"] and item["in_stock"] and item["size"] in item["sizes"]
        item["subtotal_cents"] = item["quantity"] * item["price_cents"]
        items.append(item)
    fingerprint = [{key: item[key] for key in ("id", "size", "quantity", "price_cents", "version", "in_stock")} for item in items]
    revision = hashlib.sha256(json.dumps(fingerprint, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
    return {"items": items, "total_cents": sum(item["subtotal_cents"] for item in items),
            "count": sum(item["quantity"] for item in items), "revision": revision}


@app.get("/api/cart", response_model=CartResponse)
def cart(user=Depends(require_user)):
    with connect() as con:
        return cart_json(con, user["id"])


def save_cart(data, user_id, adding):
    with connect() as con:
        con.execute("BEGIN IMMEDIATE")
        row = con.execute("SELECT * FROM products WHERE uid=? AND active=1", (str(data.product_id),)).fetchone()
        if not row or not row["in_stock"] or data.size not in json.loads(row["sizes"]):
            raise HTTPException(409, "Товар или выбранный размер сейчас недоступен")
        product_key = row["id"]
        old = con.execute("SELECT quantity FROM cart WHERE user_id=? AND product_id=? AND size=?",
                          (user_id, product_key, data.size)).fetchone()
        quantity = data.quantity + (old["quantity"] if adding and old else 0)
        if quantity > 99:
            raise HTTPException(400, "Не более 99 вещей одного размера в позиции")
        con.execute("""INSERT INTO cart VALUES (?,?,?,?) ON CONFLICT(user_id,product_id,size)
            DO UPDATE SET quantity=excluded.quantity""", (user_id, product_key, data.size, quantity))
        return cart_json(con, user_id)


@app.post("/api/cart", response_model=CartResponse)
def add_cart(data: CartInput, user=Depends(require_user)):
    return save_cart(data, user["id"], adding=True)


@app.put("/api/cart", response_model=CartResponse)
def update_cart(data: CartInput, user=Depends(require_user)):
    return save_cart(data, user["id"], adding=False)


@app.delete("/api/cart/{product_id}", response_model=CartResponse)
def remove_cart(product_id: UUID4, size: str = Query(min_length=1, max_length=40), user=Depends(require_user)):
    with connect() as con:
        con.execute("DELETE FROM cart WHERE user_id=? AND product_id=(SELECT id FROM products WHERE uid=?) AND size=?", (user["id"], str(product_id), size))
        return cart_json(con, user["id"])


def order_json(row):
    result = dict(row)
    result["id"] = result.pop("uid")
    result["items"] = json.loads(result["items"])
    return result


@app.post("/api/orders", status_code=201, response_model=OrderResponse)
def checkout(data: Checkout, user=Depends(require_user)):
    with connect() as con:
        con.execute("BEGIN IMMEDIATE")
        previous = con.execute("SELECT * FROM orders WHERE user_id=? AND request_key=?", (user["id"], data.request_key)).fetchone()
        if previous:
            return order_json(previous)
        current = cart_json(con, user["id"])
        if not current["items"]:
            raise HTTPException(400, "Корзина пуста")
        if any(not item["available"] for item in current["items"]):
            raise HTTPException(409, "Удалите из корзины недоступные товары или размеры")
        if data.expected_total != current["total_cents"] or data.expected_revision != current["revision"]:
            raise HTTPException(409, "Корзина изменилась. Обновите её и проверьте товары и сумму")
        snapshot = [{key: item[key] for key in ("id", "name", "size", "quantity", "price_cents", "image")} for item in current["items"]]
        cursor = con.execute("""INSERT INTO orders(user_id,request_key,recipient,phone,address,telegram,vk,comment,items,total_cents)
            VALUES (?,?,?,?,?,?,?,?,?,?)""", (user["id"], data.request_key, data.recipient, data.phone, "", data.telegram, data.vk,
            data.comment, json.dumps(snapshot, ensure_ascii=False), current["total_cents"]))
        con.execute("DELETE FROM cart WHERE user_id=?", (user["id"],))
        return order_json(con.execute("SELECT * FROM orders WHERE id=?", (cursor.lastrowid,)).fetchone())


@app.get("/api/orders", response_model=OrdersResponse)
def orders(user=Depends(require_user)):
    with connect() as con:
        return {"items": [order_json(row) for row in con.execute("SELECT * FROM orders WHERE user_id=? ORDER BY id DESC", (user["id"],))]}


@app.post("/api/messages", status_code=201, response_model=FeedbackResponse)
def feedback(data: Feedback, request: Request):
    limit(request, "feedback", 5)
    with connect() as con:
        cursor = con.execute("INSERT INTO messages(name,email,topic,message) VALUES (?,?,?,?)", (data.name, data.email, data.topic, data.message))
        uid = con.execute("SELECT uid FROM messages WHERE id=?", (cursor.lastrowid,)).fetchone()["uid"]
        return {"id": uid, "message": "Обращение получено магазином"}


def validate_images(images):
    for image in images:
        base = STATIC if image.startswith("/images/") else UPLOADS.parent if image.startswith("/uploads/") else None
        if base is None or "\\" in image or ".." in Path(image).parts or "?" in image or "#" in image:
            raise HTTPException(400, "Выберите загруженные фотографии")
        target = (base / image.lstrip("/")).resolve()
        allowed = STATIC / "images" if image.startswith("/images/") else UPLOADS
        if not target.is_relative_to(allowed.resolve()) or not target.is_file():
            raise HTTPException(400, "Фотография не найдена")


@app.get("/api/admin/products", response_model=CatalogResponse)
def admin_products(user=Depends(require_admin)):
    with connect() as con:
        items = [product_json(row) for row in con.execute("SELECT * FROM products ORDER BY id")]
        return {"items": items, "featured_ids": featured_ids(con, [item["id"] for item in items if item["active"]])}


@app.put("/api/admin/featured", response_model=FeaturedResponse)
def save_featured(data: FeaturedProducts, user=Depends(require_admin)):
    ids = list(dict.fromkeys(map(str, data.ids)))
    with connect() as con:
        con.execute("BEGIN IMMEDIATE")
        active = {row["uid"] for row in con.execute("SELECT uid FROM products WHERE active=1")}
        if any(item_id not in active for item_id in ids):
            raise HTTPException(409, "Один из товаров скрыт или недоступен. Обновите страницу.")
        con.execute("""
            INSERT INTO settings(key, value) VALUES ('featured_products', ?)
            ON CONFLICT(key) DO UPDATE SET value=excluded.value
        """, (json.dumps(ids),))
    return {"featured_ids": ids}


def product_values(data):
    validate_images(data.images)
    return (data.name, data.category, int(data.price * 100), data.description, data.material, data.care,
            json.dumps(data.sizes, ensure_ascii=False), json.dumps(data.images),
            json.dumps([row.model_dump() for row in data.size_chart]), int(data.active), int(data.in_stock))


@app.post("/api/admin/products", status_code=201, response_model=ProductResponse)
def create_product(data: ProductInput, user=Depends(require_admin)):
    values = product_values(data)
    with connect() as con:
        cursor = con.execute("""INSERT INTO products(name,category,price_cents,description,material,care,sizes,images,size_chart,active,in_stock)
            VALUES (?,?,?,?,?,?,?,?,?,?,?)""", values)
        return product_json(con.execute("SELECT * FROM products WHERE id=?", (cursor.lastrowid,)).fetchone())


@app.put("/api/admin/products/{product_id}", response_model=ProductResponse)
def edit_product(product_id: UUID4, data: ProductInput, user=Depends(require_admin)):
    values = product_values(data)
    with connect() as con:
        changed = con.execute("""UPDATE products SET name=?,category=?,price_cents=?,description=?,material=?,care=?,sizes=?,images=?,size_chart=?,active=?,in_stock=?,version=version+1
            WHERE uid=? AND version=?""", values + (str(product_id), data.version))
        if not changed.rowcount:
            raise HTTPException(409, "Товар уже изменён. Заново откройте его для редактирования")
        return product_json(con.execute("SELECT * FROM products WHERE uid=?", (str(product_id),)).fetchone())


@app.delete("/api/admin/products/{product_id}", response_model=SuccessResponse)
def hide_product(product_id: UUID4, user=Depends(require_admin)):
    with connect() as con:
        changed = con.execute("UPDATE products SET active=0,version=version+1 WHERE uid=?", (str(product_id),))
        if not changed.rowcount:
            raise HTTPException(404, "Товар не найден")
        return {"ok": True}


@app.post("/api/admin/images", status_code=201, response_model=ImagesResponse)
def upload_images(files: list[UploadFile], user=Depends(require_admin)):
    if not 1 <= len(files) <= 12:
        raise HTTPException(400, "Выберите от 1 до 12 фотографий")
    created = []
    try:
        for file in files:
            raw = file.file.read(8 * 1024 * 1024 + 1)
            if len(raw) > 8 * 1024 * 1024:
                raise HTTPException(413, "Каждая фотография должна быть не больше 8 МБ")
            with Image.open(io.BytesIO(raw)) as source:
                if source.format not in ("JPEG", "PNG", "WEBP"):
                    raise HTTPException(400, "Разрешены JPEG, PNG и WebP")
                if source.width * source.height > 20_000_000:
                    raise HTTPException(400, "Фотография слишком большая по разрешению")
                source.load()
                image = ImageOps.exif_transpose(source).convert("RGB")
                image.thumbnail((1200, 1600))
                path = UPLOADS / (secrets.token_hex(16) + ".webp")
                image.save(path, "WEBP", quality=88)
                created.append(path)
    except Exception as exc:
        for path in created:
            path.unlink(missing_ok=True)
        if isinstance(exc, HTTPException):
            raise
        if isinstance(exc, (UnidentifiedImageError, OSError, ValueError, Image.DecompressionBombError, Image.DecompressionBombWarning)):
            raise HTTPException(400, "Не удалось прочитать фотографию")
        raise
    return {"images": ["/uploads/" + path.name for path in created]}


@app.get("/api/admin/orders", response_model=OrdersResponse)
def admin_orders(user=Depends(require_admin)):
    with connect() as con:
        return {"items": [order_json(row) for row in con.execute("SELECT * FROM orders ORDER BY id DESC")]}


@app.put("/api/admin/orders/{order_id}", response_model=SuccessResponse)
def update_status(order_id: UUID4, data: OrderStatus, user=Depends(require_admin)):
    with connect() as con:
        if not con.execute("UPDATE orders SET status=? WHERE uid=?", (data.status, str(order_id))).rowcount:
            raise HTTPException(404, "Заказ не найден")
        return {"ok": True}


@app.get("/api/admin/messages", response_model=MessagesResponse)
def admin_messages(user=Depends(require_admin)):
    with connect() as con:
        return {"items": [dict(row) for row in con.execute("SELECT uid AS id, name, email, topic, message, created_at FROM messages ORDER BY messages.id DESC")]}


TRACK_QUERY = """SELECT t.uid AS id,t.title,t.artist,t.audio_url,t.cover,t.version,t.active,
    p.uid AS product_id,p.name AS product_name,p.active AS product_active
    FROM tracks t JOIN products p ON p.id=t.product_id WHERE t.active=1"""


@app.get("/api/tracks", response_model=PublicTracksResponse)
def tracks():
    with connect() as con:
        return {"items": [dict(row) for row in con.execute(TRACK_QUERY + " AND p.active=1 ORDER BY t.id")]}


@app.get("/api/admin/tracks", response_model=TracksResponse)
def admin_tracks(user=Depends(require_admin)):
    with connect() as con:
        return {"items": [dict(row) for row in con.execute(TRACK_QUERY + " ORDER BY t.id")]}


def track_values(data, con):
    product = con.execute("SELECT id FROM products WHERE uid=? AND active=1", (str(data.product_id),)).fetchone()
    if not product:
        raise HTTPException(400, "Выберите товар, который показывается в каталоге")
    audio = (UPLOADS / data.audio_url.removeprefix("/uploads/")).resolve()
    if not audio.is_relative_to(UPLOADS.resolve()) or not audio.is_file():
        raise HTTPException(400, "Аудиофайл не найден. Загрузите его ещё раз")
    if data.cover:
        validate_images([data.cover])
        if Path(data.cover).suffix.lower() not in (".png", ".jpg", ".jpeg", ".webp"):
            raise HTTPException(400, "Обложка должна быть изображением")
    return data.title, data.artist, data.audio_url, data.cover, product["id"]


@app.post("/api/admin/tracks", status_code=201, response_model=TrackResponse)
def create_track(data: TrackInput, user=Depends(require_admin)):
    with connect() as con:
        con.execute("BEGIN IMMEDIATE")
        values = track_values(data, con)
        row = con.execute("INSERT INTO tracks(title,artist,audio_url,cover,product_id) VALUES (?,?,?,?,?)", values)
        return dict(con.execute(TRACK_QUERY + " AND t.id=?", (row.lastrowid,)).fetchone())


@app.put("/api/admin/tracks/{track_id}", response_model=TrackResponse)
def edit_track(track_id: UUID4, data: TrackInput, user=Depends(require_admin)):
    with connect() as con:
        con.execute("BEGIN IMMEDIATE")
        values = track_values(data, con)
        changed = con.execute("""UPDATE tracks SET title=?,artist=?,audio_url=?,cover=?,product_id=?,version=version+1
            WHERE uid=? AND active=1 AND version=?""", values + (str(track_id), data.version))
        if not changed.rowcount:
            raise HTTPException(409, "Трек уже изменён или удалён. Обновите список и откройте его заново")
        return dict(con.execute(TRACK_QUERY + " AND t.uid=?", (str(track_id),)).fetchone())


@app.delete("/api/admin/tracks/{track_id}", response_model=SuccessResponse)
def remove_track(track_id: UUID4, user=Depends(require_admin)):
    with connect() as con:
        if not con.execute("UPDATE tracks SET active=0,version=version+1 WHERE uid=? AND active=1", (str(track_id),)).rowcount:
            raise HTTPException(404, "Трек не найден")
    return {"ok": True}


@app.post("/api/admin/audio", status_code=201, response_model=AudioResponse)
def upload_audio(file: UploadFile, user=Depends(require_admin)):
    raw = file.file.read(25 * 1024 * 1024 + 1)
    if len(raw) > 25 * 1024 * 1024:
        raise HTTPException(413, "Аудиофайл должен быть не больше 25 МБ")
    extension = audio_extension(raw)
    if not extension or Path(file.filename or "").suffix.lower() != extension:
        raise HTTPException(400, "Выберите исправный файл MP3, OGG или WAV")
    path = UPLOADS / (secrets.token_hex(16) + extension)
    path.write_bytes(raw)
    return {"audio_url": "/uploads/" + path.name}


class ReviewModeration(Input):
    approved: bool


@app.get("/api/reviews", response_model=ReviewsResponse)
def public_reviews():
    return list_reviews()


@app.get("/api/admin/reviews", response_model=ReviewsResponse)
def admin_reviews(user=Depends(require_admin)):
    return list_reviews(admin=True)


@app.post("/api/admin/reviews/sync", response_model=ReviewSyncResponse)
def sync_telegram_reviews(request: Request, user=Depends(require_admin)):
    limit(request, "telegram-reviews", 10)
    return sync_reviews()


@app.put("/api/admin/reviews/{review_id}", response_model=SuccessResponse)
def change_review_visibility(review_id: UUID4, data: ReviewModeration, user=Depends(require_admin)):
    return moderate_review(str(review_id), data.approved)


app.mount("/images", StaticFiles(directory=STATIC / "images"), name="images")
app.mount("/uploads", StaticFiles(directory=UPLOADS), name="uploads")


@app.get("/")
def home(request: Request):
    return FileResponse(STATIC / ("index.html" if request.query_params.get("_content") == "1" else "frame.html"))


@app.get("/{page}")
def static_page(page: str, request: Request):
    # Не публикуем Python, seed и SQLite через общий mount('/').
    allowed = SHOP_PAGES | {"script.js", "common.js", "navigation.js", "admin.js", "player.js", "track-admin.js", "reviews.js", "style.css"}
    if page not in allowed or not (STATIC / page).is_file():
        raise HTTPException(404, "Страница не найдена")
    target = "frame.html" if page in SHOP_PAGES and request.query_params.get("_content") != "1" else page
    return FileResponse(STATIC / target)
