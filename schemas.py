"""Ограничения входных данных проверяются и в браузере, и на сервере."""
import re
from decimal import Decimal
from typing import Annotated, Literal
from urllib.parse import urlsplit
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator, model_validator

Text = Annotated[str, StringConstraints(strip_whitespace=True)]


class Input(BaseModel):
    model_config = ConfigDict(extra="forbid")


class FeaturedProducts(Input):
    ids: list[int] = Field(max_length=1000)


class Credentials(Input):
    email: Text = Field(min_length=3, max_length=254)
    password: str = Field(min_length=8, max_length=128)

    @field_validator("email")
    @classmethod
    def email_valid(cls, value):
        if not re.fullmatch(r"[^\s@]+@[^\s@]+\.[^\s@]+", value):
            raise ValueError("Укажите корректный email")
        return value.casefold()


class Registration(Credentials):
    name: Text = Field(min_length=2, max_length=50)


class SizeRange(Input):
    size: Text = Field(min_length=1, max_length=40)
    minimum: float = Field(gt=0, le=250, allow_inf_nan=False)
    maximum: float = Field(gt=0, le=250, allow_inf_nan=False)

    @model_validator(mode="after")
    def ordered(self):
        if self.minimum > self.maximum:
            raise ValueError("Нижняя мерка не может превышать верхнюю")
        return self


class ProductInput(Input):
    name: Text = Field(min_length=2, max_length=150)
    category: Text = Field(min_length=2, max_length=60)
    price: Decimal = Field(gt=0, le=10000000, decimal_places=2, allow_inf_nan=False)
    description: Text = Field(min_length=5, max_length=3000)
    material: Text = Field(default="", max_length=300)
    care: Text = Field(default="", max_length=500)
    sizes: list[Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=40)]] = Field(min_length=1, max_length=20)
    images: list[str] = Field(min_length=1, max_length=12)
    size_chart: list[SizeRange] = Field(default_factory=list, max_length=20)
    active: bool = True
    in_stock: bool = True
    version: int | None = Field(default=None, ge=1)

    @model_validator(mode="after")
    def unique_sizes(self):
        if len(set(self.sizes)) != len(self.sizes):
            raise ValueError("Размеры не должны повторяться")
        if any(row.size not in self.sizes for row in self.size_chart):
            raise ValueError("В мерках указан отсутствующий размер")
        ranges = sorted(self.size_chart, key=lambda row: row.minimum)
        if any(a.maximum >= b.minimum for a, b in zip(ranges, ranges[1:])):
            raise ValueError("Диапазоны мерок не должны пересекаться")
        return self


class TrackInput(Input):
    title: Text = Field(min_length=1, max_length=150)
    artist: Text = Field(default="", max_length=100)
    audio_url: str = Field(pattern=r"^/uploads/[a-f0-9]{32}\.(mp3|ogg|wav)$")
    cover: str = Field(default="", max_length=300)
    product_id: int = Field(gt=0, strict=True)
    version: int | None = Field(default=None, ge=1)


class CartInput(Input):
    product_id: int = Field(gt=0, strict=True)
    size: Text = Field(min_length=1, max_length=40)
    quantity: int = Field(ge=1, le=99, strict=True)


class Checkout(Input):
    request_key: Text = Field(min_length=16, max_length=80, pattern=r"^[a-zA-Z0-9-]+$")
    recipient: Text = Field(min_length=2, max_length=80)
    phone: Text = Field(min_length=10, max_length=30)
    telegram: Text = Field(default="", max_length=200)
    vk: Text = Field(default="", max_length=200)
    comment: Text = Field(default="", max_length=1000)
    expected_total: int = Field(gt=0, strict=True)
    expected_revision: str = Field(pattern=r"^[a-f0-9]{64}$")

    @field_validator("phone")
    @classmethod
    def phone_valid(cls, value):
        if not 10 <= len(re.sub(r"\D", "", value)) <= 15 or not re.fullmatch(r"[+\d ()-]+", value):
            raise ValueError("Укажите телефон из 10–15 цифр")
        return value

    @field_validator("telegram", "vk")
    @classmethod
    def social_link(cls, value, info):
        if not value:
            return value
        if info.field_name == "telegram" and value.startswith("@"):
            value = "https://t.me/" + value[1:]
        if value.startswith(("t.me/", "telegram.me/", "vk.com/", "vk.ru/", "m.vk.com/")):
            value = "https://" + value
        parsed = urlsplit(value)
        hosts = {"t.me", "telegram.me"} if info.field_name == "telegram" else {"vk.com", "vk.ru", "m.vk.com"}
        profile = parsed.path.strip("/")
        pattern = r"[A-Za-z][A-Za-z0-9_]{4,31}" if info.field_name == "telegram" else r"[A-Za-z0-9_.-]{1,100}"
        if parsed.scheme != "https" or parsed.netloc.lower() not in hosts or not re.fullmatch(pattern, profile):
            raise ValueError("Укажите HTTPS-ссылку на свой профиль")
        return "https://" + parsed.netloc.lower() + "/" + profile

    @model_validator(mode="after")
    def contact_required(self):
        if not self.telegram and not self.vk:
            raise ValueError("Укажите ссылку хотя бы на один профиль: Telegram или VK")
        return self


class Feedback(Input):
    name: Text = Field(min_length=2, max_length=50)
    email: Text = Field(min_length=3, max_length=254)
    topic: Literal["Подбор размера", "Вопрос о товаре", "Другое"]
    message: Text = Field(min_length=10, max_length=1000)

    @field_validator("email")
    @classmethod
    def email_valid(cls, value):
        return Credentials.email_valid(value)


class OrderStatus(Input):
    status: Literal["Новый", "Подтверждён", "Отправлен", "Завершён", "Отменён"]
