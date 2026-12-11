"""Локальная команда владельца: python manage.py create-admin."""
import argparse
import getpass
from db import connect, initialize
from schemas import Registration
from security import hash_password


def create_admin(name, email, password):
    data = Registration(name=name, email=email, password=password)
    initialize()
    with connect() as con:
        if con.execute("SELECT 1 FROM users WHERE email=?", (data.email,)).fetchone():
            raise ValueError("Email уже используется. Введите другой email для администратора")
        con.execute("INSERT INTO users(name,email,password_hash,is_admin) VALUES (?,?,?,1)",
                    (data.name, data.email, hash_password(data.password)))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Управление НЕФОРМАТ")
    parser.add_argument("command", choices=["create-admin"])
    parser.parse_args()
    try:
        name = input("Имя администратора: ").strip()
        email = input("Email: ").strip()
        password = getpass.getpass("Пароль (8–128 символов): ")
        if password != getpass.getpass("Повтор пароля: "):
            raise ValueError("Пароли не совпадают")
        create_admin(name, email, password)
        print("Администратор создан. Войдите через страницу аккаунта.")
    except (ValueError, KeyboardInterrupt) as exc:
        print("Не создан:", exc)
