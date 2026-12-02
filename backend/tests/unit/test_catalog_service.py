"""Каталог профилей: ответ считает версию фото по файлу на диске.

Контракт под тестом: файл фото могли заменить мимо приложения (синк
каталога, ручное копирование в storage), а браузер и nginx держат
``/static/`` в долгом кэше. Поэтому версия в ответе каталога считается из
``mtime`` и размера файла, а не запоминается в БД при загрузке.
"""

import os

import pytest

from app.core.config import settings
from app.db.models import Profile
from app.services.catalog_service import catalog_service


@pytest.fixture
def images_dir(tmp_path, monkeypatch):
    path = tmp_path / "images"
    path.mkdir()
    monkeypatch.setattr(settings, "IMAGES_DIR", str(path))
    return path


async def test_profile_response_version_follows_file_on_disk(images_dir, db_session):
    """Версия в ответе каталога меняется вместе с файлом, а не с записью в БД."""
    (images_dir / "1010-thumb.jpg").write_bytes(b"thumb")
    (images_dir / "1010.jpg").write_bytes(b"full")
    db_session.add(
        Profile(name="1010", photo_thumb="images/1010-thumb.jpg", photo_full="images/1010.jpg")
    )
    await db_session.flush()

    before = await catalog_service.get_profile("1010", session=db_session)
    assert before is not None
    assert before.photo_full_version is not None
    assert before.photo_thumb_version is not None

    full = images_dir / "1010.jpg"
    os.utime(full, ns=(1_700_000_000_000_000_000, 1_700_000_000_000_000_000))

    after = await catalog_service.get_profile("1010", session=db_session)
    assert after is not None
    assert after.photo_full_version != before.photo_full_version

    listed = await catalog_service.get_all_profiles(session=db_session)
    assert listed[0].photo_full_version == after.photo_full_version


async def test_profile_response_has_no_version_for_missing_photo(images_dir, db_session):
    """Фото нет на диске — версии нет, ответ при этом не падает."""
    db_session.add(Profile(name="2020", photo_thumb="images/2020-thumb.jpg", photo_full="images/2020.jpg"))
    await db_session.flush()

    profile = await catalog_service.get_profile("2020", session=db_session)

    assert profile is not None
    assert profile.photo_thumb_version is None
    assert profile.photo_full_version is None


async def test_search_profiles_matches_description(images_dir, db_session):
    """Наименование участвует в поиске наравне с артикулом и примечанием."""
    db_session.add(Profile(name="АРТ-100", description="Крючок латунный"))
    await db_session.flush()

    results = await catalog_service.search_profiles("латун", session=db_session)

    assert [result.name for result in results] == ["АРТ-100"]
    assert results[0].match_priority == 3


async def test_search_profiles_breaks_ties_by_name_not_usage_count(images_dir, db_session):
    """Одинаковый приоритет сортируется по артикулу: usage_count мёртв и не решает."""
    db_session.add(Profile(name="ЮП-200", quantity_per_hanger=1, usage_count=100))
    db_session.add(Profile(name="ЮП-100", quantity_per_hanger=1, usage_count=0))
    await db_session.flush()

    results = await catalog_service.search_profiles("юп", session=db_session)

    assert [result.name for result in results] == ["ЮП-100", "ЮП-200"]


async def test_photo_lookup_finds_article_with_size_note(images_dir, db_session):
    """Размер рядом с артикулом не мешает фото: «ЮП-2083 2,75 метра» → «ЮП-2083».

    В книге учёта размер пишут в той же ячейке, что и артикул. Каталог хранит
    артикул без размера, поэтому фото искалось по полной строке и не находилось:
    дашборд показывал заглушку вместо снимка профиля.
    """
    (images_dir / "ЮП-2083-thumb.jpg").write_bytes(b"thumb")
    db_session.add(
        Profile(
            name="ЮП-2083",
            photo_thumb="images/ЮП-2083-thumb.jpg",
            photo_full="images/ЮП-2083.jpg",
        )
    )
    await db_session.flush()

    photos = await catalog_service.get_profiles_photos_batch(
        ["ЮП-2083 2,75 метра", "ЮП-2083 1,8 метра"], session=db_session
    )

    assert set(photos) == {"ЮП-2083 2,75 метра", "ЮП-2083 1,8 метра"}
    assert {photo["name"] for photo in photos.values()} == {"ЮП-2083"}


async def test_photo_lookup_prefers_exact_multiword_name(images_dir, db_session):
    """Артикул с пробелом находится целиком: запасной путь по слову его не подменяет."""
    (images_dir / "Кр.труба-10мм-thumb.jpg").write_bytes(b"thumb")
    db_session.add(
        Profile(
            name="Кр.труба 10мм",
            photo_thumb="images/Кр.труба-10мм-thumb.jpg",
            photo_full="images/Кр.труба-10мм.jpg",
        )
    )
    await db_session.flush()

    photos = await catalog_service.get_profiles_photos_batch(["Кр.труба 10мм"], session=db_session)

    assert photos["Кр.труба 10мм"]["name"] == "Кр.труба 10мм"


async def test_photo_lookup_real_book_cells(images_dir, db_session):
    """Живые написания ячейки «Профиль»: размер и пометки не мешают артикулу."""
    articles = ["ЮП-1880", "ЮП-2083", "ЮП-1401", "ЮП-2900"]
    for article in articles:
        (images_dir / f"{article}-thumb.jpg").write_bytes(b"thumb")
        db_session.add(
            Profile(
                name=article,
                photo_thumb=f"images/{article}-thumb.jpg",
                photo_full=f"images/{article}.jpg",
            )
        )
    await db_session.flush()

    cells = {
        "ЮП-1880 2.5м": "ЮП-1880",
        "ЮП-2083 (1.8)": "ЮП-2083",
        "ЮП-2083 2,75 метра": "ЮП-2083",
        "юп-2083 1,85м": "ЮП-2083",
        "ЮП-1401 (3.05м)": "ЮП-1401",
        "ЮП-2900 окно (381)": "ЮП-2900",
    }
    photos = await catalog_service.get_profiles_photos_batch(list(cells), session=db_session)

    assert {cell: photos[cell]["name"] for cell in cells} == cells


async def test_photo_lookup_finds_article_after_length_is_removed(images_dir, db_session):
    """Длина ушла из имени (ADR 0012) — фото ищется по чистому артикулу.

    Многословный артикул доказывает именно точное совпадение: у
    ``Профиль RE7444 3м`` после снятия длины имя ровно ``Профиль RE7444``, а
    запасной проход по ведущему слову ``Профиль`` не нашёл бы ничего. Остальные
    ячейки — реальные записи книги; они подтверждают, что длина не мешает
    поиску, но не все проходят именно точной ступенью.
    """
    (images_dir / "ЮП-2083-thumb.jpg").write_bytes(b"thumb")
    db_session.add(
        Profile(
            name="ЮП-2083",
            photo_thumb="images/ЮП-2083-thumb.jpg",
            photo_full="images/ЮП-2083.jpg",
        )
    )
    (images_dir / "RE7444-thumb.jpg").write_bytes(b"thumb")
    db_session.add(
        Profile(
            name="Профиль RE7444",
            photo_thumb="images/RE7444-thumb.jpg",
            photo_full="images/RE7444.jpg",
        )
    )
    await db_session.flush()

    cells = {
        "ЮП-2083 2,75 метра": "ЮП-2083",
        "ЮП-2083(1.8м)": "ЮП-2083",
        "профиль ЮП-2083 (2.7)": "ЮП-2083",
        "Профиль RE7444 3м": "Профиль RE7444",
    }
    photos = await catalog_service.get_profiles_photos_batch(list(cells), session=db_session)

    assert {cell: photos[cell]["name"] for cell in cells} == cells


async def test_photo_lookup_keeps_fallback_for_other_tails(images_dir, db_session):
    """Запасной проход остаётся: «381 (ЮП-2900 окно)» — артикул «381».

    Ячейка начинается с номера, а не с артикула: после снятия обработки
    («окно») и длины имя не совпадает с каталогом, и фото находит только
    поиск по ведущему слову.
    """
    (images_dir / "381-thumb.jpg").write_bytes(b"thumb")
    db_session.add(
        Profile(name="381", photo_thumb="images/381-thumb.jpg", photo_full="images/381.jpg")
    )
    await db_session.flush()

    photos = await catalog_service.get_profiles_photos_batch(
        ["381 (ЮП-2900 окно)"], session=db_session
    )

    assert photos["381 (ЮП-2900 окно)"]["name"] == "381"


def _numeric_profile(images_dir, name: str, *, with_photo: bool = True) -> Profile:
    """Профиль каталога; с фото — файл снимка тоже создаётся."""
    if not with_photo:
        return Profile(name=name)
    (images_dir / f"{name}-thumb.jpg").write_bytes(b"thumb")
    return Profile(
        name=name,
        photo_thumb=f"images/{name}-thumb.jpg",
        photo_full=f"images/{name}.jpg",
    )


def test_numeric_key_only_for_plain_digits():
    """Числовой ключ есть только у кода из одних цифр (тикет 0027)."""
    assert catalog_service._numeric_profile_key("33") == "33"
    assert catalog_service._numeric_profile_key("033") == "33"
    assert catalog_service._numeric_profile_key(" 033 ") == "33"
    assert catalog_service._numeric_profile_key("0") == "0"
    assert catalog_service._numeric_profile_key("000") == "0"
    assert catalog_service._numeric_profile_key("ЮП-033") is None
    assert catalog_service._numeric_profile_key("033-ЮП") is None
    assert catalog_service._numeric_profile_key("") is None


async def test_photo_lookup_matches_numeric_code_with_leading_zeros(images_dir, db_session):
    """Книга пишет `33`, каталог знает `033`: фото находится (тикет 0027)."""
    db_session.add(_numeric_profile(images_dir, "033"))
    await db_session.flush()

    photos = await catalog_service.get_profiles_photos_batch(["33"], session=db_session)

    assert photos["33"]["name"] == "033"


async def test_profile_card_matches_numeric_code_with_leading_zeros(images_dir, db_session):
    """`GET /api/catalog/33` отдаёт карточку профиля `033`."""
    db_session.add(_numeric_profile(images_dir, "033", with_photo=False))
    await db_session.flush()

    profile = await catalog_service.get_profile("33", session=db_session)

    assert profile is not None
    assert profile.name == "033"


async def test_photo_lookup_keeps_code_without_leading_zeros(images_dir, db_session):
    """`31` находит `31`: числовой шаг не мешает обычному коду."""
    db_session.add(_numeric_profile(images_dir, "31"))
    await db_session.flush()

    photos = await catalog_service.get_profiles_photos_batch(["31"], session=db_session)

    assert photos["31"]["name"] == "31"


async def test_numeric_twins_are_ambiguous(images_dir, db_session):
    """Есть и `33`, и `033` — третье написание не угадывает, карточки нет.

    Точное имя при этом побеждает: `33` и `033` в книге находят себя.
    """
    db_session.add(_numeric_profile(images_dir, "33"))
    db_session.add(_numeric_profile(images_dir, "033"))
    await db_session.flush()

    photos = await catalog_service.get_profiles_photos_batch(["0033", "33", "033"], session=db_session)

    assert "0033" not in photos
    assert photos["33"]["name"] == "33"
    assert photos["033"]["name"] == "033"
    assert await catalog_service.get_profile("0033", session=db_session) is None


async def test_prefixed_code_is_not_a_numeric_match(images_dir, db_session):
    """`ЮП-033` не путается с числовым кодом `33` и наоборот."""
    db_session.add(_numeric_profile(images_dir, "33"))
    db_session.add(_numeric_profile(images_dir, "ЮП-033"))
    await db_session.flush()

    photos = await catalog_service.get_profiles_photos_batch(["ЮП-033", "33"], session=db_session)

    assert photos["ЮП-033"]["name"] == "ЮП-033"
    assert photos["33"]["name"] == "33"
    assert await catalog_service.get_profile("ЮП-033", session=db_session) is not None


async def test_prefixed_code_does_not_fall_back_to_numeric_key(images_dir, db_session):
    """`ЮП-033` не становится `33`: префикс — часть кода, а не хвост записи."""
    db_session.add(_numeric_profile(images_dir, "33"))
    await db_session.flush()

    photos = await catalog_service.get_profiles_photos_batch(["ЮП-033"], session=db_session)

    assert photos == {}
    assert await catalog_service.get_profile("ЮП-033", session=db_session) is None


async def test_numeric_match_keeps_profile_without_photo(images_dir, db_session):
    """Числовое совпадение не выдумывает фото: у `033` файла нет — заглушка."""
    db_session.add(_numeric_profile(images_dir, "033", with_photo=False))
    await db_session.flush()

    photos = await catalog_service.get_profiles_photos_batch(["33"], session=db_session)

    assert photos == {}


async def test_photo_lookup_does_not_join_numbers_across_separators(images_dir, db_session):
    """Размер из двух чисел — не код: «1-2» не становится трубой 12 мм.

    Ячейка «Панели потолочные 1-2» — заготовка без артикула. Цифровая ступень
    склеивала ``1`` и ``2`` в ``12`` и находила единственный профиль с такими
    цифрами — «Кр.труба 12мм». Заготовка должна показывать заглушку.
    """
    db_session.add(_numeric_profile(images_dir, "Кр.труба 12мм"))
    db_session.add(_numeric_profile(images_dir, "У5050"))
    await db_session.flush()

    cells = ["Панели потолочные 1-2", "панели ПТ-1-2", "1-2", "Бокс 50х50", "50х50"]

    photos = await catalog_service.get_profiles_photos_batch(cells, session=db_session)

    assert photos == {}


async def test_photo_lookup_matches_article_with_other_prefix(images_dir, db_session):
    """Префикс не проверяется: цифры важнее ЮП/АТ/ALS.

    Оператор пишет `ЮП`/`АТ`/`ALS` по привычке, каталог знает изделие под
    одним обозначением: `ЮП-1103` → `ALS-1103`, `ЮП-7314` → `АТ-7314`,
    `ЮР-081` → `ЮП-081`. Опечатка `ASL` — тоже повод найти изделие.
    """
    db_session.add(_numeric_profile(images_dir, "ALS-1103"))
    db_session.add(_numeric_profile(images_dir, "АТ-7314"))
    db_session.add(_numeric_profile(images_dir, "ЮП-081"))
    await db_session.flush()

    cells = {
        "ЮП-1103": "ALS-1103",
        "ASL-1103": "ALS-1103",
        "ЮП-7314": "АТ-7314",
        "ЮР-081": "ЮП-081",
    }

    photos = await catalog_service.get_profiles_photos_batch(list(cells), session=db_session)

    assert {cell: photos[cell]["name"] for cell in cells} == cells


async def test_photo_lookup_keeps_digit_code_inside_description(images_dir, db_session):
    """Код одним числом остаётся кодом: описание, обработка и звёздочка не мешают.

    «Профиль алюминевый 362» и «314(Обезжиривание)» — записи книги, где число
    и есть артикул; сужение цифровой ступени их не теряет.
    """
    for name in ("362", "314", "ЮП-460", "ЮП-3485"):
        db_session.add(_numeric_profile(images_dir, name))
    await db_session.flush()

    cells = {
        "Профиль алюминевый 362": "362",
        "314(Обезжиривание)": "314",
        "460": "ЮП-460",
        "ЮП-3485 *": "ЮП-3485",
        "ПТ-100 2.5м": "ПТ100",
    }
    db_session.add(_numeric_profile(images_dir, "ПТ100"))
    await db_session.flush()

    photos = await catalog_service.get_profiles_photos_batch(list(cells), session=db_session)

    assert {cell: photos[cell]["name"] for cell in cells} == cells
