"""
Catalog Service - read-only catalog showcase and the local profile note.

Данные артикула принадлежат каталогу-источнику (спека 0002, ADR 0010):
сервис читает профили, ищет их и обновляет одно примечание.
"""

import asyncio
import re

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.text_utils import normalize_text
from app.db.models import Profile
from app.db.session import get_session
from app.schemas.profile import ProfileResponse, ProfileSearchResult
from app.services.photo_version import photo_file_versions
from app.services.profile_name import parse_profile


async def _responses_with_photo_versions(profiles: list[Profile]) -> list[ProfileResponse]:
    """Ответы каталога с версиями файлов фото.

    ``stat`` файлов — блокирующий вызов, поэтому версии считаются в потоке
    одним пакетом на весь ответ, а не по два ``stat`` в event loop на каждый
    профиль. Версия уходит в ``?v=`` URL: замена файла мимо API (синк
    каталога, ручное копирование) тоже должна сбрасывать кэш ``/static/``.
    """
    if not profiles:
        return []

    versions = await asyncio.to_thread(
        photo_file_versions, [(profile.photo_thumb, profile.photo_full) for profile in profiles]
    )
    responses = [ProfileResponse.model_validate(profile) for profile in profiles]
    for response, version in zip(responses, versions, strict=True):
        response.photo_thumb_version = version.thumb
        response.photo_full_version = version.full
    return responses


class CatalogService:
    """
    Service for reading the profile catalog and storing its local notes.

    Provides:
    - Profile search with Latin/Cyrillic normalization
    - Read-only access to profiles
    - Note update (the only catalog write)
    """

    async def search_profiles(
        self, query: str, limit: int = 50, session: AsyncSession | None = None
    ) -> list[ProfileSearchResult]:
        """
        Search profiles using normalized text comparison.

        Supports Latin/Cyrillic equivalence - searching for 'ALS' will find 'АЛС'.
        Results are prioritized: name matches first, then description, then notes,
        then quantity/length. Equal priorities are ordered by name so the answer
        does not depend on row order or the dead ``usage_count`` column.

        Args:
            query: Search query (can be Latin or Cyrillic)
            limit: Maximum number of results
            session: Optional database session

        Returns:
            List of matching profiles with search metadata
        """
        if not query or not query.strip():
            return []

        normalized_query = normalize_text(query)

        async def _search(sess: AsyncSession) -> list[ProfileSearchResult]:
            # Get all profiles and filter in Python for normalized comparison
            stmt = select(Profile).limit(500)  # Reasonable limit for in-memory filtering
            result = await sess.execute(stmt)
            profiles = result.scalars().all()

            matches = []
            for profile in profiles:
                match_priority = self._calculate_match_priority(profile, normalized_query)
                if match_priority is not None:
                    matches.append((profile, match_priority))

            # Sort by priority (lower is better), then by article code. usage_count
            # is dead: no scenario increments it, so it must not decide the order.
            matches.sort(key=lambda x: (x[1], normalize_text(x[0].name)))

            # Convert to response schema with metadata
            selected = matches[:limit]
            versions = await asyncio.to_thread(
                photo_file_versions,
                [(profile.photo_thumb, profile.photo_full) for profile, _ in selected],
            )
            results = []
            for (profile, priority), version in zip(selected, versions, strict=True):
                result = ProfileSearchResult.model_validate(profile)
                result.match_priority = priority
                result.photo_thumb_version = version.thumb
                result.photo_full_version = version.full
                results.append(result)

            return results

        if session:
            return await _search(session)
        else:
            async with get_session() as sess:
                return await _search(sess)

    def _calculate_match_priority(self, profile: Profile, normalized_query: str) -> int | None:
        """
        Calculate match priority for a profile against a query.

        Priority levels:
        - 1: Exact name match
        - 2: Name contains query
        - 3: Description contains query
        - 4: Notes contain query
        - 5: Quantity or length match

        Returns None if no match.
        """
        normalized_name = normalize_text(profile.name)

        # Priority 1: Exact name match
        if normalized_name == normalized_query:
            return 1

        # Priority 2: Name contains query
        if normalized_query in normalized_name:
            return 2

        # Priority 3: Description contains query
        if profile.description:
            normalized_description = normalize_text(profile.description)
            if normalized_query in normalized_description:
                return 3

        # Priority 4: Notes contain query
        if profile.notes:
            normalized_notes = normalize_text(profile.notes)
            if normalized_query in normalized_notes:
                return 4

        # Priority 5: Quantity or length match (numeric search)
        query_digits = "".join(c for c in normalized_query if c.isdigit())
        if query_digits:
            if profile.quantity_per_hanger is not None and query_digits in str(profile.quantity_per_hanger):
                return 5
            if profile.length is not None and query_digits in str(int(profile.length)):
                return 5

        return None

    async def get_profile(self, name: str, session: AsyncSession | None = None) -> ProfileResponse | None:
        """
        Карточка по имени: точное совпадение, затем числовой эквивалент кода.

        Точное имя всегда побеждает. Если такого имени нет, чисто цифровой код
        ищется по числу (``33`` → ``033``, тикет 0027). Когда на один числовой
        ключ приходится несколько профилей, карточка не угадывает: ``None``.

        Args:
            name: Profile name
            session: Optional database session

        Returns:
            Profile if found, None otherwise
        """

        async def _get(sess: AsyncSession) -> ProfileResponse | None:
            stmt = select(Profile).where(Profile.name == name)
            result = await sess.execute(stmt)
            profile = result.scalar_one_or_none()
            if profile:
                return (await _responses_with_photo_versions([profile]))[0]

            numeric_key = self._numeric_profile_key(name)
            if numeric_key is None:
                return None

            # Числовой ключ считается в Python: ведущие нули — не часть кода,
            # и SQL по имени их не сравнит. Каталог — витрина на ~1000 строк.
            result = await sess.execute(select(Profile))
            matches = [p for p in result.scalars().all() if self._numeric_profile_key(p.name) == numeric_key]
            if len(matches) != 1:
                return None
            return (await _responses_with_photo_versions([matches[0]]))[0]

        if session:
            return await _get(session)
        else:
            async with get_session() as sess:
                return await _get(sess)

    async def get_all_profiles(self, limit: int = 500, session: AsyncSession | None = None) -> list[ProfileResponse]:
        """
        Get all profiles.

        Args:
            limit: Maximum number of results
            session: Optional database session

        Returns:
            List of all profiles
        """

        async def _get(sess: AsyncSession) -> list[ProfileResponse]:
            stmt = select(Profile).order_by(Profile.name).limit(limit)
            result = await sess.execute(stmt)
            profiles = result.scalars().all()
            return await _responses_with_photo_versions(list(profiles))

        if session:
            return await _get(session)
        else:
            async with get_session() as sess:
                return await _get(sess)

    async def update_notes(
        self, profile_id: int, notes: str | None, session: AsyncSession | None = None
    ) -> ProfileResponse | None:
        """Обновить примечание профиля — единственную локальную запись каталога.

        Поля артикула принадлежат каталогу-источнику, поэтому здесь меняется
        только примечание: обработчик PATCH не должен уметь править остальное.
        Пустая строка и ``None`` очищают примечание, чтобы в базе не жили два
        разных «пусто».

        Args:
            profile_id: Profile ID
            notes: New note; ``None`` or blank clears it
            session: Optional database session

        Returns:
            Updated profile if found, None otherwise
        """

        async def _update(sess: AsyncSession) -> ProfileResponse | None:
            stmt = select(Profile).where(Profile.id == profile_id)
            result = await sess.execute(stmt)
            profile = result.scalar_one_or_none()

            if not profile:
                return None

            profile.notes = notes or None
            await sess.flush()
            await sess.refresh(profile)
            return (await _responses_with_photo_versions([profile]))[0]

        if session:
            return await _update(session)
        else:
            async with get_session() as sess:
                return await _update(sess)

    def _extract_digits(self, text: str) -> str:
        """Extract all digits from text."""
        return "".join(re.findall(r"\d", str(text)))

    def _numeric_profile_key(self, name: str) -> str | None:
        """Числовой ключ чисто цифрового кода: ``33`` и ``033`` — один код.

        Ведущие нули не значимы только у имён из одних цифр (тикет 0027):
        ``ЮП-033`` и ``033`` остаются разными кодами, поэтому ключа у первого
        нет. Ключ — цифры без ведущих нулей; ``0`` и ``000`` тоже один код.
        """
        text = (name or "").strip()
        if not text.isdigit():
            return None
        return text.lstrip("0") or "0"

    async def get_profiles_photos_batch(
        self, profile_names: list[str], session: AsyncSession | None = None
    ) -> dict[str, dict]:
        """
        Get photo URLs for multiple profiles at once (batch lookup).

        Ступени поиска:
        1. точное совпадение (без учёта регистра);
        2. нормализованное (латиница → кириллица);
        3. префикс + цифры;
        4. числовой код без ведущих нулей (``33`` → ``033``) — только если на
           числовой ключ приходится ровно один профиль во всём каталоге;
        5. только цифры — одно число подряд (последняя ступень, с той же защитой
           от неоднозначности). Склейка чисел через разделитель запрещена:
           ``Панели потолочные 1-2`` — это размер, а не код ``12``. Буквенный
           префикс не проверяется: оператор пишет ``ЮП``/``АТ``/``ALS`` по
           привычке, а каталог знает изделие под одним обозначением.

        Args:
            profile_names: List of profile names from Excel
            session: Optional database session

        Returns:
            Dict mapping profile name to photo info
        """
        if not profile_names:
            return {}

        async def _get_batch(sess: AsyncSession) -> dict[str, dict]:
            # Get ALL profiles (with and without photos) to know which ones exist
            stmt_all = select(Profile)
            result_all = await sess.execute(stmt_all)
            all_profiles = result_all.scalars().all()

            # Get only profiles with photos for photo lookup
            stmt_photos = select(Profile).where(Profile.photo_thumb.isnot(None))
            result_photos = await sess.execute(stmt_photos)
            profiles_with_photos = result_photos.scalars().all()

            # Build lookup dicts
            exact_lookup = {}  # lowercase name → photo_info
            normalized_lookup = {}  # normalized name → photo_info
            prefix_digits_lookup = {}  # (prefix, digits) → photo_info
            numeric_lookup = {}  # numeric key → [photo_info, ...]
            digits_lookup = {}  # digits → [photo_info, ...]

            # Track all profile names that exist in DB (with or without photos)
            all_profile_names = {p.name.lower() for p in all_profiles}
            all_profile_names_normalized = {normalize_text(p.name) for p in all_profiles}

            # Track how many profiles (with or without photos) have each digit sequence
            # This prevents "80" from matching when multiple profiles have "80" (ПТ80, СРЛ80, etc.)
            all_digits_count = {}  # digits → count of ALL profiles with these digits
            for profile in all_profiles:
                digits = self._extract_digits(profile.name)
                if digits:
                    all_digits_count[digits] = all_digits_count.get(digits, 0) + 1

            # Сколько профилей (с фото и без) приходится на числовой ключ.
            # Два профиля «33» и «033» — неоднозначность: молча не выбираем.
            all_numeric_count: dict[str, int] = {}
            for profile in all_profiles:
                key = self._numeric_profile_key(profile.name)
                if key is not None:
                    all_numeric_count[key] = all_numeric_count.get(key, 0) + 1

            versions = await asyncio.to_thread(
                photo_file_versions,
                [(profile.photo_thumb, profile.photo_full) for profile in profiles_with_photos],
            )

            for profile, version in zip(profiles_with_photos, versions, strict=True):
                photo_info = {
                    "thumb": profile.photo_thumb,
                    "full": profile.photo_full,
                    "name": profile.name,
                    "photo_thumb_version": version.thumb,
                    "photo_full_version": version.full,
                    "updated_at": profile.updated_at.isoformat() if profile.updated_at else None,
                }

                # Exact (lowercase)
                exact_lookup[profile.name.lower()] = photo_info

                # Normalized
                norm_name = normalize_text(profile.name)
                normalized_lookup[norm_name] = photo_info

                # Extract prefix and digits for prefix+digits matching
                # e.g., "СРЛ80" → prefix="срл", digits="80"
                match = re.match(r"^([А-Яа-яA-Za-z]+)(\d+)", profile.name)
                if match:
                    prefix = normalize_text(match.group(1))  # Normalize prefix
                    digits = match.group(2)
                    prefix_digits_lookup[(prefix, digits)] = photo_info

                # Числовой ключ (для кодов, которые в книге пишут без нулей)
                key = self._numeric_profile_key(profile.name)
                if key is not None:
                    numeric_lookup.setdefault(key, []).append(photo_info)

                # Digits only (for last resort fallback)
                digits = self._extract_digits(profile.name)
                if digits:
                    if digits not in digits_lookup:
                        digits_lookup[digits] = []
                    digits_lookup[digits].append(photo_info)

            def _lookup(clean_name: str) -> dict | None:
                """Найти фото по чистому имени: от точного совпадения к цифрам."""
                # Stage 1: Exact match
                if clean_name.lower() in exact_lookup:
                    return exact_lookup[clean_name.lower()]

                # Stage 2: Normalized match
                norm_input = normalize_text(clean_name)
                if norm_input in normalized_lookup:
                    return normalized_lookup[norm_input]

                # Stage 3: Prefix + digits match (most specific)
                match = re.match(r"^([А-Яа-яA-Za-z]+)(\d+)", clean_name)
                if match:
                    prefix = normalize_text(match.group(1))  # Normalize prefix
                    digits = match.group(2)
                    if (prefix, digits) in prefix_digits_lookup:
                        return prefix_digits_lookup[(prefix, digits)]

                # Stage 4: Number only — числовой код без ведущих нулей.
                # В книге «33», в каталоге «033» (тикет 0027). Числовое
                # совпадение допустимо, только если такой ключ во всём
                # каталоге один: «33» и «033» вместе — неоднозначность.
                key = self._numeric_profile_key(clean_name)
                if key is not None and all_numeric_count.get(key) == 1:
                    matches = numeric_lookup.get(key, [])
                    if len(matches) == 1:
                        return matches[0]

                # Stage 5: Digits match (LAST RESORT - only if unique AND profile doesn't exist in DB)
                # This prevents false positives: if ПТ80 exists in DB, don't match it to СРЛ80
                # Also prevents "80" from matching when multiple profiles have "80" (ПТ80, СРЛ80, СРМ480, etc.)
                # Склеивать несколько чисел нельзя: «1-2» — это размер панели,
                # а не код «12». Буквенный префикс не проверяется: ЮП/АТ/ALS
                # оператор пишет по привычке, изделие в каталоге одно.
                runs = re.findall(r"\d+", clean_name)
                if len(runs) == 1:
                    digits = runs[0]
                    if digits in digits_lookup:
                        matches = digits_lookup[digits]
                        # Only use digits matching if:
                        # 1. There's exactly one profile WITH PHOTOS with these digits
                        # 2. There's exactly one profile IN TOTAL (with or without photos) with these digits
                        # 3. The input name doesn't exist in DB (so it's not a known profile)
                        if len(matches) == 1 and all_digits_count.get(digits, 0) == 1:
                            input_lower = clean_name.lower()
                            input_norm = normalize_text(clean_name)
                            # Check if this exact profile name exists in DB
                            if input_lower not in all_profile_names and input_norm not in all_profile_names_normalized:
                                return matches[0]

                return None

            # Match input names to profiles using 5-stage search
            result_dict = {}
            for name in profile_names:
                if not name or name == "—":
                    continue

                # Чистое имя — единый разбор (app.services.profile_name)
                clean_name = parse_profile(name).name
                if not clean_name:
                    continue

                photo = _lookup(clean_name)

                # В книге размер пишут рядом с артикулом: «ЮП-2083 2,75 метра».
                # Каталог знает артикул «ЮП-2083», поэтому вторым заходом ищем
                # по ведущему слову. Запасной путь, а не замена: точное имя
                # вроде «Кр.труба 10мм» должно побеждать без него.
                if photo is None:
                    article = clean_name.split(maxsplit=1)[0]
                    if article != clean_name:
                        photo = _lookup(article)

                if photo is not None:
                    result_dict[name] = photo

            return result_dict

        if session:
            return await _get_batch(session)
        else:
            async with get_session() as sess:
                return await _get_batch(sess)


# Singleton instance
catalog_service = CatalogService()
