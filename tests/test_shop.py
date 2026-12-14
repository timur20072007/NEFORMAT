"""Проверка магазина на отдельной временной базе, без изменения данных пользователя."""
import io
import json
import os
import re
import sys
import tempfile
import unittest
import wave
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from uuid import UUID, uuid4

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
temporary = tempfile.TemporaryDirectory(prefix="neformat-tests-")
os.environ["NEFORMAT_DATA_DIR"] = temporary.name

from fastapi.testclient import TestClient
from PIL import Image
from app import app
from db import connect, initialize
from manage import create_admin
from security import attempts


class ShopTests(unittest.TestCase):
    def test_catalog_requires_session_and_rejects_non_uuid(self):
        self.assertEqual(self.client.get("/api/products").status_code, 401)
        self.assertEqual(self.client.get("/api/products/" + self.product_uid()).status_code, 401)
        buyer = self.user()
        catalog = buyer.get("/api/products").json()
        first = catalog["items"][0]["id"]
        self.assertEqual(UUID(first).version, 4)
        self.assertEqual(buyer.get("/api/products/" + first).json()["id"], first)
        self.assertEqual(buyer.get("/api/products/1").status_code, 422)
        self.assertEqual(buyer.get("/api/products/" + str(uuid4())).status_code, 404)
        self.assertEqual(buyer.post("/api/cart", json={"product_id": 1, "size": "onesize", "quantity": 1}).status_code, 422)
        self.assertEqual(buyer.get("/api/admin/products").status_code, 403)

    def test_legacy_numeric_rows_get_stable_public_uids(self):
        buyer, admin = self.user(), self.admin()
        item = {"product_id": self.product_uid(), "size": "onesize", "quantity": 1}
        buyer.post("/api/cart", json=item)
        order = buyer.post("/api/orders", json=self.checkout_data(buyer, 388800)).json()
        buyer.post("/api/cart", json=item)
        audio = self.upload_test_audio(admin)
        result = admin.post("/api/admin/tracks", json={"title": "Test", "audio_url": audio, "product_id": item["product_id"]})
        self.assertEqual(result.status_code, 201, result.text)
        with connect() as con:
            snapshot = order["items"]
            snapshot[0]["id"] = 1
            con.execute("UPDATE orders SET items=?", (json.dumps(snapshot),))
            con.execute("DELETE FROM settings WHERE key='uid_migration_v1'")
            con.execute("INSERT INTO settings VALUES ('featured_products', '[1]')")
            for table in ("users", "products", "orders", "tracks", "messages", "telegram_reviews"):
                con.execute(f"DROP TRIGGER {table}_assign_uid")
                con.execute(f"DROP INDEX {table}_uid")
                con.execute(f"ALTER TABLE {table} DROP COLUMN uid")
        initialize()
        migrated_uid = self.product_uid()
        initialize()
        self.assertEqual(UUID(migrated_uid).version, 4)
        self.assertEqual(self.product_uid(), migrated_uid)
        self.assertEqual(buyer.get("/api/products").json()["featured_ids"], [migrated_uid])
        self.assertEqual(buyer.get("/api/cart").json()["items"][0]["id"], migrated_uid)
        self.assertEqual(buyer.get("/api/orders").json()["items"][0]["items"][0]["id"], migrated_uid)
        self.assertEqual(self.client.get("/api/tracks").json()["items"][0]["product_id"], migrated_uid)

    def test_api_describes_request_and_response_models(self):
        schema = self.client.get("/openapi.json").json()
        cart = schema["paths"]["/api/cart"]["post"]
        self.assertIn("CartInput", cart["requestBody"]["content"]["application/json"]["schema"]["$ref"])
        self.assertIn("CartResponse", cart["responses"]["200"]["content"]["application/json"]["schema"]["$ref"])
        self.assertEqual(schema["components"]["schemas"]["CartInput"]["properties"]["product_id"]["format"], "uuid4")

    @classmethod
    def setUpClass(cls):
        cls.client = TestClient(app)
        cls.client.__enter__()

    @classmethod
    def tearDownClass(cls):
        cls.client.__exit__(None, None, None)
        temporary.cleanup()

    def setUp(self):
        attempts.clear()
        with connect() as con:
            if con.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='tracks'").fetchone():
                con.execute("DELETE FROM tracks")
            for table in ("cart", "orders", "sessions", "messages", "users", "products", "settings"):
                con.execute("DELETE FROM " + table)
        initialize()

    def user(self, email="test@example.com"):
        client = TestClient(app)
        self.addCleanup(client.close)
        result = client.post("/api/register", json={"name": "Тест", "email": email, "password": "test-password-123"})
        self.assertEqual(result.status_code, 201, result.text)
        client.headers["X-CSRF-Token"] = result.json()["csrf"]
        return client

    def admin(self):
        create_admin("Администратор", "admin@example.com", "test-admin-password")
        client = TestClient(app)
        self.addCleanup(client.close)
        result = client.post("/api/login", json={"email": "admin@example.com", "password": "test-admin-password"})
        self.assertEqual(result.status_code, 200, result.text)
        client.headers["X-CSRF-Token"] = result.json()["csrf"]
        return client

    def product_uid(self, key=1):
        with connect() as con:
            return con.execute("SELECT uid FROM products WHERE id=?", (key,)).fetchone()["uid"]

    def checkout_data(self, user, total, key="test-order-key-0001"):
        return {"request_key": key, "recipient": "Тестовый покупатель", "phone": "+7 999 123-45-67",
                "telegram": "https://t.me/test_user", "vk": "https://vk.com/test_user", "comment": "Тест", "expected_total": total,
                "expected_revision": user.get('/api/cart').json()['revision']}

    def product_data(self):
        return {"name": "Новый товар", "category": "Тест", "price": "1000.25", "description": "Описание нового товара",
                "sizes": ["onesize"], "images": ["/images/fur-hat/fur-hat-5.png"]}

    def upload_test_audio(self, admin):
        sound = io.BytesIO()
        with wave.open(sound, "wb") as audio:
            audio.setnchannels(1); audio.setsampwidth(2); audio.setframerate(8000)
            audio.writeframes(b"\0\0" * 800)
        result = admin.post("/api/admin/audio", files={"file": ("tone.wav", sound.getvalue(), "audio/wav")})
        self.assertEqual(result.status_code, 201, result.text)
        return result.json()["audio_url"]

    def test_music_management_permissions_and_product_links(self):
        admin, user = self.admin(), self.user()
        self.assertEqual(self.client.get("/api/tracks").json()["items"], [])
        self.assertEqual(user.get("/api/admin/tracks").status_code, 403)
        audio_url = self.upload_test_audio(admin)
        data = {"title": "Test track", "artist": "Test artist", "audio_url": audio_url,
                "cover": "/images/fur-hat/fur-hat-5.png", "product_id": self.product_uid(1)}
        self.assertEqual(user.post("/api/admin/tracks", json=data).status_code, 403)
        self.assertEqual(admin.post("/api/admin/tracks", json=data, headers={"X-CSRF-Token": "bad"}).status_code, 403)
        result = admin.post("/api/admin/tracks", json=data)
        self.assertEqual(result.status_code, 201, result.text)
        track = result.json()
        public = self.client.get("/api/tracks").json()["items"][0]
        self.assertEqual(public["product_id"], self.product_uid())
        self.assertNotIn("product_name", public)
        changed = admin.put("/api/admin/tracks/" + str(track["id"]), json={**data, "product_id": self.product_uid(3), "version": track["version"]})
        self.assertEqual(changed.status_code, 200, changed.text)
        self.assertEqual(self.client.get("/api/tracks").json()["items"][0]["product_id"], self.product_uid(3))
        self.assertEqual(admin.put("/api/admin/tracks/" + str(track["id"]), json={**data, "version": track["version"]}).status_code, 409)
        admin.delete("/api/admin/products/" + self.product_uid(3))
        self.assertEqual(self.client.get("/api/tracks").json()["items"], [])
        self.assertEqual(len(admin.get("/api/admin/tracks").json()["items"]), 1)
        self.assertEqual(admin.delete("/api/admin/tracks/" + str(track["id"])).status_code, 200)
        self.assertEqual(admin.get("/api/admin/tracks").json()["items"], [])

    def test_audio_validation_ranges_and_track_validation(self):
        admin = self.admin()
        bad = {"file": ("bad.mp3", b"not music <script>bad</script>", "audio/mpeg")}
        self.assertEqual(admin.post("/api/admin/audio", files=bad).status_code, 400)
        self.assertEqual(self.client.post("/api/admin/audio", files=bad).status_code, 401)
        audio_url = self.upload_test_audio(admin)
        response = self.client.get(audio_url, headers={"Range": "bytes=0-15"})
        self.assertEqual(response.status_code, 206)
        self.assertEqual(len(response.content), 16)
        self.assertEqual(response.headers["content-type"], "audio/wav")
        data = {"title": "Track", "audio_url": audio_url, "product_id": self.product_uid(1)}
        for update in [{"product_id": 99999}, {"audio_url": "/uploads/../../app.py"},
                       {"audio_url": "https://other.example/song.mp3"}, {"cover": "/uploads/missing.webp"}]:
            result = admin.post("/api/admin/tracks", json={**data, **update})
            self.assertIn(result.status_code, [400, 422], result.text)
        self.assertEqual(admin.post("/api/admin/tracks", json=data).status_code, 201)
        initialize()
        self.assertEqual(len(self.client.get("/api/tracks").json()["items"]), 1)

    def test_sold_out_visible_but_cannot_be_added_or_ordered(self):
        user, admin = self.user(), self.admin()
        item = {"product_id": self.product_uid(1), "size": "onesize", "quantity": 1}
        user.post("/api/cart", json=item)
        stale_order = self.checkout_data(user, 388800)
        product = admin.get("/api/admin/products").json()["items"][0]
        fields = ("name", "category", "price", "description", "material", "care", "sizes", "images", "size_chart", "active", "in_stock", "version")
        update = {key: product[key] for key in fields}
        changed = admin.put("/api/admin/products/" + self.product_uid(1), json={**update, "in_stock": False})
        self.assertEqual(changed.status_code, 200, changed.text)
        self.assertFalse(changed.json()["in_stock"])
        public = user.get("/api/products").json()["items"]
        self.assertEqual(len(public), 5)
        self.assertFalse(public[0]["in_stock"])
        self.assertEqual(user.get("/api/products/" + self.product_uid(1)).status_code, 200)
        self.assertEqual(user.post("/api/cart", json=item).status_code, 409)
        self.assertEqual(user.put("/api/cart", json={**item, "quantity": 2}).status_code, 409)
        self.assertFalse(user.get("/api/cart").json()["items"][0]["available"])
        self.assertEqual(user.post("/api/orders", json=stale_order).status_code, 409)
        self.assertEqual(user.post("/api/orders", json=self.checkout_data(user, 388800)).status_code, 409)
        self.assertEqual(user.get("/api/orders").json()["items"], [])
        self.assertEqual(user.delete("/api/cart/" + self.product_uid(1) + "?size=onesize").json()["count"], 0)
        restored = admin.put("/api/admin/products/" + self.product_uid(1), json={**update, "version": changed.json()["version"], "in_stock": True})
        self.assertEqual(restored.status_code, 200, restored.text)
        self.assertEqual(user.post("/api/cart", json=item).status_code, 200)
        self.assertEqual(user.post("/api/orders", json=self.checkout_data(user, 388800)).status_code, 201)

    def test_checkout_social_links_validation_and_storage(self):
        user = self.user()
        item = {"product_id": self.product_uid(1), "size": "onesize", "quantity": 1}
        user.post("/api/cart", json=item)
        data = self.checkout_data(user, 388800)
        invalid = [
            {"telegram": "", "vk": ""},
            {"telegram": "https://evil.example/test_user"},
            {"telegram": "javascript:alert(1)"},
            {"telegram": "https://t.me@evil.example/test_user"},
            {"vk": "https://vk.com.evil.example/test_user"},
            {"vk": "https://vk.com/test/user"},
        ]
        for contacts in invalid:
            result = user.post("/api/orders", json={**data, **contacts})
            self.assertEqual(result.status_code, 422, result.text)
        result = user.post("/api/orders", json={**data, "telegram": " @test_user ", "vk": "vk.com/test_user?from=link"})
        self.assertEqual(result.status_code, 201, result.text)
        saved = user.get("/api/orders").json()["items"][0]
        self.assertEqual(saved["telegram"], "https://t.me/test_user")
        self.assertEqual(saved["vk"], "https://vk.com/test_user")
        self.assertEqual(saved["address"], "")
        admin = self.admin()
        self.assertEqual(admin.get("/api/admin/orders").json()["items"][0]["telegram"], saved["telegram"])
        for number, contacts in enumerate([{"telegram": "", "vk": "https://vk.ru/test_user"}, {"telegram": "t.me/test_user", "vk": ""}]):
            user.post("/api/cart", json=item)
            payload = self.checkout_data(user, 388800, "social-single-000" + str(number))
            result = user.post("/api/orders", json={**payload, **contacts})
            self.assertEqual(result.status_code, 201, result.text)

    def test_existing_database_migration_preserves_data(self):
        user = self.user()
        user.post("/api/cart", json={"product_id": self.product_uid(1), "size": "onesize", "quantity": 1})
        order = user.post("/api/orders", json=self.checkout_data(user, 388800)).json()
        with connect() as con:
            con.execute("UPDATE orders SET address='Старый адрес, дом 1' WHERE uid=?", (order["id"],))
            con.execute("ALTER TABLE products DROP COLUMN in_stock")
            con.execute("ALTER TABLE orders DROP COLUMN telegram")
            con.execute("ALTER TABLE orders DROP COLUMN vk")
        initialize()
        initialize()
        self.assertIsNotNone(user.get("/api/me").json()["user"])
        products = user.get("/api/products").json()["items"]
        self.assertEqual(len(products), 5)
        self.assertTrue(all(product["in_stock"] for product in products))
        saved = user.get("/api/orders").json()["items"][0]
        self.assertEqual(saved["address"], "Старый адрес, дом 1")
        self.assertEqual(saved["telegram"], "")
        self.assertEqual(saved["vk"], "")

    def test_seed_images_and_static_boundary(self):
        items = self.user().get("/api/products").json()["items"]
        self.assertEqual(len(items), 5)
        self.assertEqual([item["price"] for item in items], [3888, 17777, 920, 3044, 1755])
        self.assertEqual(items[-1]["sizes"], ["рэперский"])
        self.assertEqual(sum(len(item["images"]) for item in items), 17)
        for item in items:
            for image in item["images"]:
                self.assertEqual(self.client.get(image).status_code, 200)
        for path in ("/db.py", "/app.py", "/data/store.sqlite3", "/seed/products.json", "/products.js"):
            self.assertEqual(self.client.get(path).status_code, 404)
        self.assertEqual(self.client.get("/account.html").status_code, 200)

    def test_updated_styles_are_revalidated_in_browser(self):
        stylesheet = re.search(r'href="(style\.css\?v=[^"\s]+)"', self.client.get('/').text)
        self.assertIsNotNone(stylesheet, 'The shell must use a versioned stylesheet')
        stylesheet = stylesheet.group(1)
        for url in ("/", "/product.html", "/" + stylesheet, "/script.js"):
            result = self.client.get(url)
            self.assertEqual(result.status_code, 200)
            self.assertEqual(result.headers.get("cache-control"), "no-cache")
        for page in ("index", "catalog", "product", "cart", "contacts", "account", "admin"):
            for query in ('', '?_content=1'):
                self.assertIn('href="' + stylesheet + '"', self.client.get('/' + page + '.html' + query).text)
        self.assertEqual(self.client.get('/api/products').headers.get('cache-control'), 'no-store')

    def test_persistent_shell_deep_links_and_frame_policy(self):
        for route in ('/', '/index.html', '/product.html?id=5', '/catalog.html?category=Футболки', '/account.html?next=cart.html', '/admin.html'):
            response = self.client.get(route)
            self.assertEqual(response.status_code, 200)
            self.assertIn('id="shop-frame"', response.text)
            self.assertIn('id="music-audio"', response.text)
            self.assertIn("frame-ancestors 'none'", response.headers['content-security-policy'])
        content = self.client.get('/product.html?id=5&_content=1')
        self.assertIn('id="product-title"', content.text)
        self.assertNotIn('id="shop-frame"', content.text)
        self.assertNotIn('id="music-audio"', content.text)
        self.assertIn("frame-ancestors 'self'", content.headers['content-security-policy'])
        self.assertIn("frame-ancestors 'none'", self.client.get('/api/products?_content=1').headers['content-security-policy'])
        for asset in ('common.js', 'navigation.js', 'player.js'):
            self.assertEqual(self.client.get('/' + asset).status_code, 200)

    def test_registration_sessions_permissions_and_csrf(self):
        user = self.user()
        profile = user.get("/api/me").json()
        self.assertFalse(profile["user"]["is_admin"])
        self.assertNotIn("password_hash", profile["user"])
        with connect() as con:
            stored = con.execute("SELECT password_hash FROM users").fetchone()[0]
        self.assertTrue(stored.startswith("pbkdf2_sha256$"))
        self.assertNotIn("test-password", stored)
        self.assertEqual(user.get("/api/admin/products").status_code, 403)
        payload = {"product_id": self.product_uid(1), "size": "onesize", "quantity": 1}
        self.assertEqual(user.post("/api/cart", json=payload, headers={"X-CSRF-Token": "bad"}).status_code, 403)
        self.assertEqual(user.post("/api/cart", json=payload, headers={"Origin": "https://other.example"}).status_code, 403)
        cookie = user.cookies.get("neformat_session")
        self.assertEqual(user.post("/api/logout").status_code, 200)
        self.assertIsNone(user.get("/api/me").json()["user"])
        replay = TestClient(app); replay.cookies.set("neformat_session", cookie)
        self.assertIsNone(replay.get("/api/me").json()["user"]); replay.close()
        result = self.client.post("/api/login", json={"email": "test@example.com", "password": "wrong-password"})
        self.assertEqual(result.status_code, 401)

    def test_cart_isolation_changes_sizes_and_limits(self):
        first, second = self.user(), self.user("second@example.com")
        item = {"product_id": self.product_uid(1), "size": "onesize", "quantity": 2}
        self.assertEqual(first.post("/api/cart", json=item).json()["count"], 2)
        self.assertEqual(first.post("/api/cart", json=item).json()["count"], 4)
        self.assertEqual(second.get("/api/cart").json()["count"], 0)
        self.assertEqual(first.put("/api/cart", json={**item, "quantity": 3}).json()["count"], 3)
        self.assertEqual(first.post("/api/cart", json={**item, "size": "M"}).status_code, 409)
        self.assertEqual(first.post("/api/cart", json={**item, "quantity": 100}).status_code, 422)
        self.assertEqual(first.post("/api/cart", json={**item, "quantity": -1}).status_code, 422)
        self.assertEqual(first.post("/api/cart", json={**item, "price": 1}).status_code, 422)
        self.assertEqual(first.delete("/api/cart/" + self.product_uid(1) + "?size=onesize").json()["count"], 0)

    def test_order_snapshot_idempotency_and_price_check(self):
        user, admin = self.user(), self.admin()
        user.post("/api/cart", json={"product_id": self.product_uid(1), "size": "onesize", "quantity": 2})
        self.assertEqual(user.post("/api/orders", json=self.checkout_data(user, 1)).status_code, 409)
        data = self.checkout_data(user, 777600)
        first = user.post("/api/orders", json=data)
        self.assertEqual(first.status_code, 201, first.text)
        self.assertEqual(user.get("/api/cart").json()["count"], 0)
        self.assertEqual(user.post("/api/orders", json=data).json()["id"], first.json()["id"])
        product = admin.get("/api/admin/products").json()["items"][0]
        update = {key: product[key] for key in ("name", "category", "price", "description", "material", "care", "sizes", "images", "size_chart", "active", "version")}
        update["price"] = "9999"
        self.assertEqual(admin.put("/api/admin/products/" + self.product_uid(1), json=update).status_code, 200)
        saved = user.get("/api/orders").json()["items"]
        self.assertEqual(len(saved), 1)
        self.assertEqual(saved[0]["items"][0]["price_cents"], 388800)
        self.assertEqual(self.user("other@example.com").get("/api/orders").json()["items"], [])

    def test_hidden_product_cannot_be_ordered(self):
        user, admin = self.user(), self.admin()
        user.post("/api/cart", json={"product_id": self.product_uid(1), "size": "onesize", "quantity": 1})
        admin.delete("/api/admin/products/" + self.product_uid(1))
        self.assertEqual(user.post("/api/orders", json=self.checkout_data(user, 388800)).status_code, 409)
        self.assertFalse(user.get("/api/cart").json()["items"][0]["available"])
        self.assertEqual(user.delete("/api/cart/" + self.product_uid(1) + "?size=onesize").json()["count"], 0)

    def test_admin_product_crud_and_versions(self):
        admin = self.admin(); data = self.product_data()
        created = admin.post("/api/admin/products", json=data)
        self.assertEqual(created.status_code, 201, created.text)
        product = created.json(); path = "/api/admin/products/" + str(product["id"])
        self.assertEqual(product["price_cents"], 100025)
        changed = admin.put(path, json={**data, "name": "Изменённый товар", "version": product["version"]})
        self.assertEqual(changed.status_code, 200, changed.text)
        self.assertEqual(admin.put(path, json={**data, "version": product["version"]}).status_code, 409)
        self.assertEqual(admin.delete(path).status_code, 200)
        self.assertEqual(admin.get("/api/products/" + str(product["id"])).status_code, 404)
        self.assertEqual(admin.post("/api/admin/products", json={**data, "images": ["/images/../../app.py"]}).status_code, 400)
        self.assertEqual(admin.post("/api/admin/products", json={**data, "sizes": ["M"], "size_chart": [{"size": "XL", "minimum": 90, "maximum": 95}]}).status_code, 422)

    def test_upload_validation(self):
        admin = self.admin()
        invalid = admin.post("/api/admin/images", files={"files": ("bad.png", b"not an image", "image/png")})
        self.assertEqual(invalid.status_code, 400)
        content = io.BytesIO(); Image.new("RGB", (12, 16), "green").save(content, "PNG")
        result = admin.post("/api/admin/images", files={"files": ("../../image.png", content.getvalue(), "image/png")})
        self.assertEqual(result.status_code, 201, result.text)
        path = result.json()["images"][0]
        self.assertTrue(path.startswith("/uploads/")); self.assertTrue(path.endswith(".webp"))
        self.assertEqual(self.client.get(path).status_code, 200)

    def test_messages_store_and_permissions(self):
        data = {"name": "Тест", "email": "test@example.com", "topic": "Другое", "message": "<script>не выполнять</script>"}
        self.assertEqual(self.client.post("/api/messages", json={**data, "email": "bad"}).status_code, 422)
        self.assertEqual(self.client.post("/api/messages", json=data).status_code, 201)
        self.assertEqual(self.user().get("/api/admin/messages").status_code, 403)
        self.assertEqual(self.admin().get("/api/admin/messages").json()["items"][0]["message"], data["message"])

    def test_parallel_cart_and_checkout(self):
        user = self.user()
        item = {"product_id": self.product_uid(1), "size": "onesize", "quantity": 1}
        with ThreadPoolExecutor(max_workers=4) as pool:
            results = list(pool.map(lambda _: user.post("/api/cart", json=item).status_code, range(4)))
        self.assertEqual(results, [200] * 4)
        self.assertEqual(user.get("/api/cart").json()["count"], 4)
        with ThreadPoolExecutor(max_workers=4) as pool:
            results = list(pool.map(lambda _: user.post("/api/orders", json=self.checkout_data(user, 1555200)).json()["id"], range(4)))
        self.assertEqual(len(set(results)), 1)
        self.assertEqual(len(user.get("/api/orders").json()["items"]), 1)

    def test_hidden_catalog_stays_empty_after_initialize(self):
        admin = self.admin()
        for product in admin.get("/api/admin/products").json()["items"]:
            admin.delete("/api/admin/products/" + str(product["id"]))
        initialize()
        self.assertEqual(admin.get("/api/products").json()["items"], [])

    def test_same_total_different_cart_requires_new_confirmation(self):
        user, admin = self.user(), self.admin()
        user.post('/api/cart', json={'product_id':self.product_uid(1),'size':'onesize','quantity':1})
        old_confirmation = self.checkout_data(user,388800)
        other = admin.post('/api/admin/products',json={**self.product_data(),'price':'3888'}).json()
        user.delete('/api/cart/' + self.product_uid(1) + '?size=onesize')
        user.post('/api/cart',json={'product_id':other['id'],'size':'onesize','quantity':1})
        self.assertEqual(user.get('/api/cart').json()['total_cents'],388800)
        self.assertEqual(user.post('/api/orders',json=old_confirmation).status_code,409)
        self.assertEqual(user.get('/api/orders').json()['items'],[])


if __name__ == "__main__":
    unittest.main(verbosity=2)
