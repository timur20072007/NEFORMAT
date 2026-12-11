"""Пароли хешируются с отдельной солью; в cookie хранится случайный ключ сессии."""
import hashlib
import hmac
import secrets
import time
from collections import defaultdict, deque
from threading import Lock

attempts = defaultdict(deque)
lock = Lock()


def hash_password(password):
    salt = secrets.token_hex(16)
    value = hashlib.pbkdf2_hmac("sha256", password.encode(), bytes.fromhex(salt), 600_000).hex()
    return f"pbkdf2_sha256$600000${salt}${value}"


def verify_password(password, stored):
    try:
        algorithm, rounds, salt, expected = stored.split("$")
        if algorithm != "pbkdf2_sha256":
            return False
        actual = hashlib.pbkdf2_hmac("sha256", password.encode(), bytes.fromhex(salt), int(rounds)).hex()
        return hmac.compare_digest(actual, expected)
    except (ValueError, TypeError):
        return False


def token_hash(token):
    return hashlib.sha256(token.encode()).hexdigest()


def allow_attempt(key, limit=15):
    """Простой лимит для учебного сервера, на один процесс."""
    now = time.monotonic()
    with lock:
        queue = attempts[key]
        while queue and queue[0] < now - 60:
            queue.popleft()
        if len(queue) >= limit:
            return False
        queue.append(now)
        return True
