"""Telegram is read only; the administrator decides which messages become reviews."""
import asyncio
import json
import os
import re
from threading import Lock
from urllib.error import URLError
from urllib.request import Request, urlopen

from fastapi import HTTPException

from db import ROOT, connect

SYNC_LOCK = Lock()


def telegram_setting(name):
    if name in os.environ:
        return os.environ[name].strip()
    path = ROOT / ".env"
    if path.is_file():
        for line in path.read_text(encoding="utf-8-sig").splitlines():
            key, separator, value = line.partition("=")
            if separator and key.strip() == name:
                return value.strip()
    return ""


def group_name():
    name = telegram_setting("TELEGRAM_REVIEWS_GROUP").removeprefix("https://t.me/").strip("/")
    return name if re.fullmatch(r"[A-Za-z][A-Za-z0-9_]{4,31}", name) else ""


def configured():
    return bool(group_name() and re.fullmatch(
        r"[0-9]+:[A-Za-z0-9_-]+", telegram_setting("TELEGRAM_REVIEWS_BOT_TOKEN")
    ))


async def poll_reviews():
    while True:
        try:
            result = await asyncio.to_thread(sync_reviews)
            delay = 1 if result["more"] else 30
        except HTTPException:
            delay = 30
        await asyncio.sleep(delay)


def list_reviews(admin=False):
    with connect() as con:
        rows = con.execute("""
            SELECT uid AS id, body, posted_at, url, approved FROM telegram_reviews
            WHERE approved = 1 OR ? = 1 ORDER BY posted_at DESC, telegram_reviews.id DESC LIMIT 100
        """, (admin,))
        return {"items": [dict(row) for row in rows],
                "group_url": "https://t.me/" + group_name() if group_name() else "",
                "configured": configured()}


def sync_reviews():
    group = group_name()
    token = telegram_setting("TELEGRAM_REVIEWS_BOT_TOKEN")
    if not group or not re.fullmatch(r"[0-9]+:[A-Za-z0-9_-]+", token):
        raise HTTPException(503, "Настройте токен бота и публичную группу отзывов")
    with SYNC_LOCK:
        key = "telegram_reviews_offset_" + token.split(":", 1)[0]
        with connect() as con:
            row = con.execute("SELECT value FROM settings WHERE key = ?", (key,)).fetchone()
        offset = int(row["value"]) if row else 0
        request = Request(
            "https://api.telegram.org/bot" + token + "/getUpdates",
            data=json.dumps({"offset": offset, "limit": 100, "timeout": 0,
                             "allowed_updates": ["message", "edited_message"]}).encode(),
            headers={"Content-Type": "application/json"},
        )
        try:
            with urlopen(request, timeout=8) as response:
                payload = json.load(response)
        except (OSError, URLError, ValueError):
            raise HTTPException(502, "Telegram не ответил. Проверьте настройки бота и повторите.") from None
        if not payload.get("ok"):
            raise HTTPException(502, "Не удалось получить отзывы из Telegram")
        count = 0
        with connect() as con:
            for update in payload["result"]:
                offset = max(offset, update["update_id"] + 1)
                message = update.get("message") or update.get("edited_message") or {}
                chat = message.get("chat", {})
                if chat.get("username", "").lower() != group.lower() or chat.get("type") != "supergroup":
                    continue
                if message.get("from", {}).get("is_bot"):
                    continue
                body = (message.get("text") or message.get("caption") or "").strip()
                if not body or body.startswith("/"):
                    continue
                message_id = message["message_id"]
                changed = con.execute("""
                    INSERT INTO telegram_reviews(chat_id, message_id, body, posted_at, url)
                    VALUES (?, ?, ?, ?, ?)
                    ON CONFLICT(chat_id, message_id) DO UPDATE SET body=excluded.body, approved=0
                    WHERE telegram_reviews.body <> excluded.body
                """, (chat["id"], message_id, body, message["date"], f"https://t.me/{group}/{message_id}"))
                count += changed.rowcount
            con.execute("""
                INSERT INTO settings(key, value) VALUES (?, ?)
                ON CONFLICT(key) DO UPDATE SET value=excluded.value
            """, (key, str(offset)))
        return {"count": count, "more": len(payload["result"]) == 100}


def moderate_review(review_id, approved):
    with connect() as con:
        changed = con.execute("UPDATE telegram_reviews SET approved=? WHERE uid=?", (approved, review_id))
        if not changed.rowcount:
            raise HTTPException(404, "Отзыв не найден")
    return {"ok": True}
