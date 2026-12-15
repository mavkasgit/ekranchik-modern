import { useState, useEffect, useCallback, useRef, useMemo, useLayoutEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  RefreshCw,
  Wifi,
  WifiOff,
  FileSpreadsheet,
  Server,
  Maximize2,
  Minimize2,
  X,
  AlertTriangle,
  Inbox,
  Clock,
  Pencil,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ClickableBookPath } from "@/components/ClickableBookPath";
import {
  PHOTO_PAIR_MAX_WIDTH,
  PHOTO_SOLO_MAX_WIDTH,
  PhotoImage,
  ProfilePhoto,
  ProfilePhotoSlot,
} from "@/components/ProfilePhoto";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { Checkbox } from "@/components/ui/checkbox";

import {
  useDashboard,
  useFileStatus,
  useOPCUAStatus,
  useOPCUAMatchedUnloadEvents,
} from "@/hooks/useDashboard";
import { useRealtimeConnection } from "@/hooks/useRealtime";
import { useTestRun } from "@/hooks/useTestRun";
import { useColors } from "@/hooks/useColors";
import { DASHBOARD_KEY } from "@/lib/queryKeys";
import { SIDEBAR_FETCH_LIMIT, SIDEBAR_ROW_LIMIT } from "@/config/limits";
import { colorCellText, colorHex, colorName, type ColorSpec } from "@/lib/domain/color";
import {
  describeHangerRow,
  isBlankRow,
  mergeHangerMeta,
  needsPhotoCaption,
  profileCellInfo,
  profilesWithPhoto,
  rowClassName,
  type RowMeaning,
} from "@/lib/domain/dashboardRow";
import { buildTestRows, type TestMode } from "@/lib/domain/simRows";
import { buildStressRows } from "@/lib/domain/stressRows";
import { emptyRun, waitingRows } from "@/lib/domain/testRun";
import { photoUrl } from "@/lib/domain/photo";
import { planPhotoSlot, type PhotoSlotPlan } from "@/lib/domain/photoSlot";
import { profileText } from "@/lib/domain/profile";
import { fileName, pathHint } from "@/lib/domain/bookPath";
import { formatClock, formatLocalized } from "@/lib/domain/time";
import { scrollSurfacesToTop } from "@/lib/scrollReturn";
import { currentFullscreenElement, useFullscreenElement } from "@/lib/useFullscreenElement";
import { BathForecast } from "@/components/BathForecastTable";
import { dashboardApi } from "@/api/dashboard";
import { catalogApi } from "@/api/catalog";
import type { HangerData, RecentBookPath } from "@/types/dashboard";
// App-овский `useFullscreen` — псевдо-фуллскрин киоска (скрыть шапку и меню);
// браузерный Fullscreen API фото живёт в `@/lib/useFullscreenElement`.
import { useFullscreen } from "@/App";

const FILTERS_KEY = "ekranchik_filters";

/** Рамка тестового режима: баннер убрали, подставные строки помечает заливка. */
const TEST_FRAME = "border-purple-500/40 bg-purple-500/5";

/** Пустой прогон для витринных режимов: карточек нет, линия не подмешивается. */
const EMPTY_RUN = emptyRun();

/** Справочник ещё не пришёл: цвета показываются как неизвестные, панель живёт. */
const NO_COLORS: ColorSpec[] = [];
interface Filters {
  loadingLimit: number;
  realtimeLimit: number;
  showLoading: boolean;
  showRealtime: boolean;
  showForecast: boolean;
  showTime: boolean;
}

const defaultFilters: Filters = {
  loadingLimit: 6,
  realtimeLimit: 15,
  showLoading: true,
  showRealtime: true,
  showForecast: true,
  showTime: true,
};

function loadFilters(): Filters {
  try {
    const saved = localStorage.getItem(FILTERS_KEY);
    if (saved) {
      const parsed = JSON.parse(saved);
      return {
        ...defaultFilters,
        ...parsed,
        // Ensure limits are valid (min 1)
        loadingLimit: Math.max(1, parsed.loadingLimit || defaultFilters.loadingLimit),
        realtimeLimit: Math.max(1, parsed.realtimeLimit || defaultFilters.realtimeLimit),
      };
    }
  } catch {
    /* ignore */
  }
  return defaultFilters;
}

function saveFilters(filters: Filters) {
  localStorage.setItem(FILTERS_KEY, JSON.stringify(filters));
}

function RecentPathChips({
  paths,
  active,
  tone,
  onPick,
}: {
  paths: RecentBookPath[];
  active: string;
  tone: "main" | "reserve";
  onPick: (path: string) => void;
}) {
  if (paths.length === 0) return null;
  // Последние восемь: история хранит двадцать, но двадцать чипов под каждым
  // полем превращают модалку в свалку. Двадцать остаются доступны через API.
  const shown = paths.slice(0, 8);
  // Имя файла читается лучше папки, но у двух книг оно может совпадать
  // («Учет КПЗ 2026.xlsm» из разных папок) — тогда добавляем папку.
  const nameCounts = new Map<string, number>();
  for (const item of paths) {
    const name = fileName(item.path);
    nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1);
  }
  return (
    <div className="mt-2 flex flex-wrap items-center gap-1.5">
      <span className="text-[10px] text-muted-foreground">Последние:</span>
      {shown.map((item) => {
        const path = item.path;
        const used = item.used_at ? new Date(item.used_at).toLocaleString("ru") : "";
        const name = fileName(path);
        const label = (nameCounts.get(name) ?? 0) > 1 ? pathHint(path) : name;
        return (
          <button
            key={path}
            type="button"
            onClick={() => onPick(path)}
            title={used ? `${path} · вводился ${used}` : path}
            className={`max-w-[240px] truncate rounded-full border px-2 py-0.5 font-mono text-[10px] transition-colors ${
              path === active.trim()
                ? tone === "main"
                  ? "border-emerald-500 bg-emerald-50 text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-200"
                  : "border-amber-500 bg-amber-50 text-amber-800 dark:bg-amber-500/15 dark:text-amber-200"
                : "border-border text-slate-600 hover:bg-muted dark:text-slate-300"
            }`}
          >
            {label}
          </button>
        );
      })}
      {paths.length > shown.length && (
        <span className="text-[10px] text-muted-foreground">ещё {paths.length - shown.length}</span>
      )}
    </div>
  );
}

function BookStat({
  label,
  rows,
  growth,
  present,
}: {
  label: string;
  rows: number | null | undefined;
  growth: string | null | undefined;
  present: boolean | null | undefined;
}) {
  return (
    <div className="flex items-baseline gap-1.5 min-w-0">
      <span className="shrink-0 font-medium text-slate-700 dark:text-slate-200">{label}:</span>
      <span className="truncate">
        {rows === null || rows === undefined ? "нет данных" : `${rows.toLocaleString("ru")} стр.`}
        {growth ? ` · рост ${growthClock(growth)}` : ""}
      </span>
      {present === false && (
        <span className="shrink-0 text-amber-700 dark:text-amber-400">файл не найден</span>
      )}
    </div>
  );
}

// Format date with year 2026 (DD.MM.YY -> DD.MM.2026). null — строка книги
// не подобрана к этому проходу, показываем прочерк.
function formatDate(date: string | null | undefined): string {
  if (!date) return "—";
  // Handle formats like "28.10.26" or "29.11.2026"
  const parts = date.split(".");
  if (parts.length === 3) {
    const year = parts[2].length === 2 ? `20${parts[2]}` : parts[2];
    return `${parts[0]}.${parts[1]}.${year}`;
  }
  return date;
}

// Profile data type from catalog
interface ProfileData {
  id: number;
  name: string;
  quantity_per_hanger: number | null;
  length: number | null;
  notes: string | null;
}

// Photo Modal - with fullscreen support
function PhotoModal({
  open,
  onClose,
  photoUrl,
  profileName,
}: {
  open: boolean;
  onClose: () => void;
  photoUrl: string | null;
  profileName: string;
}) {
  const [imageSize, setImageSize] = useState<{ width: number; height: number } | null>(null);
  const [profileData, setProfileData] = useState<ProfileData | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  // Браузерный фуллскрин оверлея: хук владеет ссылкой на него, сам просит
  // режим промисом (отказ виден в `onError`) и сообщает, когда браузер вышел
  // (Esc, F11), — тогда оверлей закрывается.
  const {
    ref: overlayRef,
    enter: enterFullscreen,
    exit: exitFullscreen,
  } = useFullscreenElement<HTMLDivElement>({
    onEnter: () => setIsFullscreen(true),
    onExit: () => setIsFullscreen(false),
    onError: () => setIsFullscreen(false),
  });

  // Load image dimensions
  useEffect(() => {
    setImageSize(null);
    if (!photoUrl) return;

    const img = new window.Image();
    img.onload = () => {
      setImageSize({ width: img.naturalWidth, height: img.naturalHeight });
    };
    img.src = photoUrl;

    return () => {
      img.onload = null;
    };
  }, [photoUrl]);

  // Load profile data from catalog API
  useEffect(() => {
    setProfileData(null);
    if (!open || !profileName) return;

    fetch(`/api/catalog/${encodeURIComponent(profileName)}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => setProfileData(data))
      .catch(() => setProfileData(null));
  }, [open, profileName]);

  // Reset fullscreen when dialog closes
  useEffect(() => {
    if (!open) {
      setIsFullscreen(false);
    }
  }, [open]);

  // Handle ESC key
  useEffect(() => {
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (isFullscreen) {
          setIsFullscreen(false);
        } else {
          onClose();
        }
      }
    };

    if (open) {
      window.addEventListener("keydown", handleEsc);
      return () => window.removeEventListener("keydown", handleEsc);
    }
  }, [open, isFullscreen, onClose]);

  // Просим фуллскрин, только когда оверлей уже смонтирован. Чужой режим
  // (киоск) не перебиваем: если что-то уже в фуллскрине — не наш ход.
  useEffect(() => {
    if (!isFullscreen || currentFullscreenElement()) return;
    void enterFullscreen().catch(() => {});
  }, [isFullscreen, enterFullscreen]);

  // Закрытие оверлея выходит из фуллскрина только своего элемента.
  const closeFullscreen = () => {
    setIsFullscreen(false);
    void exitFullscreen().catch(() => {});
  };

  // Calculate dialog size based on actual image pixels (like Catalog)
  const dialogSize = useMemo(() => {
    // На узком экране правая панель скрыта, фото занимает всю ширину диалога
    const rightPanelWidth = typeof window !== "undefined" && window.innerWidth >= 768 ? 280 : 0;
    const maxDialogHeight = typeof window !== "undefined" ? window.innerHeight - 100 : 800;
    const maxDialogWidth = typeof window !== "undefined" ? window.innerWidth - 100 : 1200;
    // На низком окне минимум не должен выталкивать диалог за нижнюю границу экрана
    const minHeight = Math.min(400, maxDialogHeight);

    if (!imageSize) {
      return { width: Math.min(900, maxDialogWidth), height: minHeight };
    }

    let imgDisplayWidth = imageSize.width;
    let imgDisplayHeight = imageSize.height;

    // Scale down if image is too tall
    if (imgDisplayHeight > maxDialogHeight) {
      const scale = maxDialogHeight / imgDisplayHeight;
      imgDisplayWidth = imgDisplayWidth * scale;
      imgDisplayHeight = maxDialogHeight;
    }

    // Scale down if dialog would be too wide
    const dialogWidth = imgDisplayWidth + rightPanelWidth;
    if (dialogWidth > maxDialogWidth) {
      const scale = (maxDialogWidth - rightPanelWidth) / imgDisplayWidth;
      imgDisplayWidth = imgDisplayWidth * scale;
      imgDisplayHeight = imgDisplayHeight * scale;
    }

    return {
      width: Math.max(600, imgDisplayWidth + rightPanelWidth),
      height: Math.min(maxDialogHeight, Math.max(minHeight, imgDisplayHeight)),
    };
  }, [imageSize]);

  if (!photoUrl) return null;

  // Fullscreen mode - using browser fullscreen API (rendered at end of component)

  return (
    <>
      <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
        <DialogContent
          className="p-0 gap-0 top-[5%] translate-y-0"
          style={{
            width: `${dialogSize.width}px`,
            height: `${dialogSize.height}px`,
            maxWidth: "calc(100vw - 100px)",
            maxHeight: "95dvh",
          }}
          onOpenAutoFocus={(e) => e.preventDefault()}
        >
          <div className="flex h-full min-h-0">
            {/* Photo area - left side */}
            <div className="flex-1 min-h-0 min-w-0 bg-muted flex items-center justify-center overflow-auto relative">
              <Button
                variant="ghost"
                size="icon"
                className="absolute top-2 right-2 z-10"
                onClick={() => setIsFullscreen(true)}
                title="Развернуть на весь экран"
              >
                <Maximize2 className="h-5 w-5" />
              </Button>
              <div
                className="relative w-full h-full min-h-0 flex items-center justify-center select-none cursor-pointer"
                onClick={() => setIsFullscreen(true)}
              >
                <img
                  src={photoUrl}
                  alt={profileName}
                  className="max-w-full max-h-full object-contain pointer-events-none"
                />
              </div>
            </div>

            {/* Right panel - info (like Catalog view mode) */}
            <div
              className="hidden md:flex border-l bg-background p-4 flex-col"
              style={{ width: "280px" }}
            >
              <div className="flex-1 space-y-4 overflow-y-auto">
                <h2 className="text-xl font-semibold">{profileName}</h2>
                <div className="space-y-3 text-sm">
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Кол-во на подвесе:</span>
                    <span className="font-medium">{profileData?.quantity_per_hanger ?? "—"}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Длина:</span>
                    <span className="font-medium">
                      {profileData?.length ? `${profileData.length} мм` : "—"}
                    </span>
                  </div>
                </div>
                {profileData?.notes && (
                  <div className="pt-2 border-t">
                    <span className="text-sm text-muted-foreground">Примечания:</span>
                    <p className="mt-1 text-sm">{profileData.notes}</p>
                  </div>
                )}
              </div>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Fullscreen overlay - desktop only */}
      {isFullscreen && photoUrl && typeof window !== "undefined" && window.innerWidth >= 768 && (
        <div
          ref={overlayRef}
          id="fullscreen-photo-container"
          className="fixed inset-0 z-[100] bg-black flex items-center justify-center"
          onClick={closeFullscreen}
        >
          {/* Large close area for mobile - top-left corner */}
          {typeof window !== "undefined" && window.innerWidth < 768 && (
            <div
              className="absolute top-0 left-0 w-16 h-16 z-20 cursor-pointer"
              onClick={(e) => {
                e.stopPropagation();
                closeFullscreen();
              }}
            />
          )}

          <Button
            variant="ghost"
            size="icon"
            className="absolute top-4 right-4 text-white hover:bg-white/20 z-10"
            onClick={(e) => {
              e.stopPropagation();
              closeFullscreen();
            }}
          >
            <Minimize2 className="h-6 w-6" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="absolute top-4 right-16 text-white hover:bg-white/20 z-10"
            onClick={(e) => {
              e.stopPropagation();
              onClose();
              closeFullscreen();
            }}
          >
            <X className="h-6 w-6" />
          </Button>
          <img
            src={photoUrl}
            alt={profileName}
            className="max-w-full max-h-full object-contain cursor-pointer"
            onClick={(e) => e.stopPropagation()}
          />
        </div>
      )}
    </>
  );
}

/**
 * Ширина колонки «Фото», px.
 *
 * Горизонталь колонки — единственный потолок снимка: пара занимает 70 + 8 + 70
 * = 148 px, одиночный снимок — те же 148 px на всю колонку (потолки живут в
 * `ProfilePhoto.tsx`, `PHOTO_SOLO_MAX_WIDTH`). Отсюда правило строки: пара
 * остаётся в первой строке, три и больше уходят на второй ряд. Потолок диктует
 * киоск: на экране 1024×768 таблица получает ~773 px (боковая очередь стоит
 * рядом), и 170 px под фото уже отрезали «Цвет». Трек не тянется намеренно:
 * строки — subgrid, и ширину по содержимому растянула бы одна широкая строка,
 * а таблица дёргалась бы на её приходе.
 */
const PHOTO_COLUMN_WIDTH = 150;

/** Сколько строк строить для `?stress` без числа: хватает, чтобы увидеть все случаи. */
const STRESS_DEFAULT_COUNT = 100;

// Ячейка «Фото»: потолок ширины — сама колонка (PHOTO_COLUMN_WIDTH), фото
// центрируются; лишнего по ширине здесь уже не бывает — 3+ профиля уходят
// на второй ряд.
function PhotoCell({
  hanger,
  onPhotoClick,
  markShortPhotos = false,
}: {
  hanger: HangerData;
  onPhotoClick: (url: string, name: string) => void;
  /** ?stress: обвести снимки, у которых ширина слота отняла высоту. */
  markShortPhotos?: boolean;
}) {
  const profilesInfo = hanger.profiles_info || [];
  // Заглушки не рисуем: остаются только профили, которым есть что показать.
  const withPhoto = profilesWithPhoto(profilesInfo);
  const solo = withPhoto.length === 1;
  // Подпись у кадра нужна, только когда снимков меньше, чем профилей: тогда по
  // «Профилю» не понять, чей это снимок. Если кадр есть у каждого, порядок
  // кадров совпадает с порядком артикулов, и подпись лишь растит строку.
  const showNames = needsPhotoCaption(profilesInfo);

  // Подпись и бейджи сначала встают сбоку от снимка. Если сбоку чуть не
  // хватает, кадр поджимается — ужать кадр дешевле, чем вырастить строку.
  // Под кадр подпись уходит только когда места нет уже совсем. Решение
  // принимает `planPhotoSlot`; ячейка только меряет ширину подписи.
  const [plans, setPlans] = useState<PhotoSlotPlan[]>([]);
  const [sizeRevision, setSizeRevision] = useState(0);
  const rowRef = useRef<HTMLDivElement>(null);
  const signature = withPhoto
    .map((prof) => `${prof.name}|${prof.processing.join("+")}|${prof.length_text ?? ""}`)
    .join(";");
  const slotWidth = solo ? PHOTO_SOLO_MAX_WIDTH : PHOTO_PAIR_MAX_WIDTH;

  // Новый набор профилей — новое решение по каждому слоту.
  useLayoutEffect(() => setPlans([]), [signature]);

  useLayoutEffect(() => {
    const row = rowRef.current;
    if (!row) return;
    const slots = [...row.querySelectorAll<HTMLElement>("[data-photo-slot]")];
    const measurements = slots.map((slot) => {
      const image = slot.querySelector("img");
      const side = slot.querySelector<HTMLElement>("[data-photo-side]");
      if (!image?.naturalWidth || !side) return null;
      return planPhotoSlot({
        naturalWidth: image.naturalWidth,
        naturalHeight: image.naturalHeight,
        sideWidth: side.getBoundingClientRect().width,
        slotWidth,
      });
    });
    setPlans((prev) =>
      measurements.map((plan, index) =>
        // Решение «вниз» не пересматриваем: иначе раскладка зациклится
        // (под кадром подпись уже, снова «влезает», снова вниз).
        prev[index]?.compact || !plan ? (prev[index] ?? { compact: false }) : plan,
      ),
    );
  }, [signature, sizeRevision, slotWidth]);

  if (withPhoto.length > 0) {
    // Профиль, снимок и бейджи — один слот. Снимок стоит в полосе фиксированной
    // высоты (пара прижата к низу, одиночный — по центру полосы), подпись и
    // бейджи — сбоку, поэтому снимки строки стоят на одной линии, а подпись не
    // растягивает кадр по высоте.
    return (
      // Центрируем содержимое в колонке: иначе узкий снимок липнет к левому
      // краю под центрированным заголовком «Фото». Обрезки по ширине здесь нет
      // намеренно: пара (148 px) и одиночный снимок (148 px) влезают целиком, а
      // `overflow-x` съедал бы 6 px под полосу прокрутки от hover:scale.
      <div ref={rowRef} className="flex w-full items-start justify-center gap-2 px-0.5 py-1">
        {/* Артикул и длина уже стоят в «Профиле»: подпись дублировала бы их.
            Исключение — подвес, где снимок есть не у каждого профиля: там она
            отвечает, чей это кадр. */}
        {withPhoto.map((prof, index) => (
          <ProfilePhotoSlot
            key={index}
            profile={prof}
            onPhotoClick={onPhotoClick}
            solo={solo}
            markShort={markShortPhotos}
            showName={showNames}
            compact={plans[index]?.compact ?? false}
            photoMax={plans[index]?.photoMax}
            onSized={() => setSizeRevision((count) => count + 1)}
          />
        ))}
      </div>
    );
  }

  const thumbUrl = photoUrl(hanger.profile_photo_thumb, hanger.profile_photo_thumb_version);
  if (!thumbUrl) {
    // Заглушки здесь не бывает: строку без единого снимка правило отдаёт
    // профилю (`profileOwnsPhotoColumn`), и ячейка «Фото» не рисуется вовсе.
    return null;
  }

  return (
    <div className="flex items-center justify-center gap-1.5" style={{ maxWidth: "800px" }}>
      <div className="flex items-center">
        <PhotoImage
          src={thumbUrl}
          alt={hanger.profile}
          solo
          markShort={markShortPhotos}
          onClick={() =>
            onPhotoClick(
              photoUrl(
                hanger.profile_photo_full || hanger.profile_photo_thumb,
                hanger.profile_photo_full
                  ? hanger.profile_photo_full_version
                  : hanger.profile_photo_thumb_version,
              ) || "",
              hanger.profile,
            )
          }
        />
      </div>
    </div>
  );
}

function StatusBar({ onOpenPathModal }: { onOpenPathModal: () => void }) {
  const { data: fileStatus } = useFileStatus();
  const { data: opcuaStatus } = useOPCUAStatus();
  const { isConnected, lastMessage } = useRealtimeConnection();

  const fileIsOpen = fileStatus?.is_open;
  const statusColor = fileStatus?.error
    ? "bg-yellow-500"
    : fileIsOpen
      ? "bg-green-500"
      : "bg-destructive";

  // Полный путь: имя файла его не содержит, а оператору нужен — по нему
  // видно, что сервер читает действительно тот файл и с сетевого диска.
  const filePath = fileStatus?.file_path;

  // Роль книги. Режим выключен — на пилюле так и написано: «основная» без
  // альтернативы ничего не сообщает, а оператор не узнает, что режим есть.
  const role = fileStatus?.role ?? null;
  const standbyEnabled = Boolean(fileStatus?.reserve_file_path);
  const activeName = fileStatus?.file_name || "—";
  const pillTone = !standbyEnabled
    ? "border-dashed border-amber-500 text-amber-800 hover:bg-amber-50 dark:text-amber-300 dark:hover:bg-amber-500/10"
    : role === "reserve"
      ? "border-amber-500 bg-amber-50 text-amber-900 hover:bg-amber-100 dark:bg-amber-500/15 dark:text-amber-200 dark:hover:bg-amber-500/20"
      : "border-border bg-background text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800";

  return (
    <Card>
      <CardContent className="py-3">
        <div className="flex flex-wrap items-center justify-between gap-6 text-sm">
          <div className="flex flex-wrap items-center gap-6">
            <div className="flex items-center gap-2">
              <FileSpreadsheet className="w-4 h-4 text-muted-foreground" />
              <div className={`w-2 h-2 rounded-full ${statusColor}`} />
              <span className="font-medium">{fileStatus?.status_text || "—"}</span>

              {/* Путь — кнопка: нажатие в любом месте открывает список книг. */}
              {filePath && (
                <button
                  type="button"
                  onClick={onOpenPathModal}
                  title="Изменить книги учёта"
                  className="group flex min-w-0 max-w-[380px] items-center gap-1 text-muted-foreground hover:text-foreground"
                >
                  <span className="truncate font-mono text-xs">{filePath}</span>
                  <Pencil className="w-3 h-3 shrink-0 opacity-40 group-hover:opacity-100" />
                </button>
              )}

              <button
                type="button"
                onClick={onOpenPathModal}
                title="Изменить книги учёта"
                className={`flex items-center gap-2 rounded-full border px-3 py-1 text-xs transition-colors ${pillTone}`}
              >
                <FileSpreadsheet className="w-3.5 h-3.5" />
                <span className="font-semibold">
                  {!standbyEnabled
                    ? "Запасная не настроена"
                    : role === "reserve"
                      ? "ЗАПАСНАЯ"
                      : "Основная"}
                </span>
                {standbyEnabled && (
                  <span className="max-w-[180px] truncate font-mono text-[11px] opacity-70">
                    {activeName}
                  </span>
                )}
                <Pencil className="w-3 h-3 opacity-50" />
              </button>

              {fileStatus?.last_modified && (
                <span className="text-muted-foreground text-xs">
                  ({new Date(fileStatus.last_modified).toLocaleString("ru")})
                </span>
              )}
            </div>

            <div className="w-px h-4 bg-border" />

            <div className="flex items-center gap-2">
              <Server className="w-4 h-4 text-muted-foreground" />
              <div
                className={`w-2 h-2 rounded-full ${opcuaStatus?.is_open ? "bg-green-500" : "bg-destructive"}`}
              />
              <span>OPC UA: {opcuaStatus?.is_open ? "OK" : "Откл"}</span>
              {opcuaStatus?.last_modified && (
                <span className="text-muted-foreground text-xs">
                  ({formatLocalized(opcuaStatus.last_modified)})
                </span>
              )}
            </div>

            <div className="w-px h-4 bg-border" />

            <div className="flex items-center gap-2">
              {isConnected ? (
                <Wifi className="w-4 h-4 text-green-500" />
              ) : (
                <WifiOff className="w-4 h-4 text-destructive" />
              )}
              <span>WS: {isConnected ? "Онлайн" : "Офлайн"}</span>
              {lastMessage?.timestamp && (
                <span className="text-muted-foreground text-xs">
                  ({formatLocalized(lastMessage.timestamp)})
                </span>
              )}
            </div>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

function ClockInline() {
  const [time, setTime] = useState(new Date());

  useEffect(() => {
    const timer = setInterval(() => setTime(new Date()), 1000);
    return () => clearInterval(timer);
  }, []);

  return <span>{formatLocalized(time, "ru-RU")}</span>;
}

// Data table
/**
 * Содержимое ячейки «Профиль»: артикул строкой, рядом — длина и обработки
 * бейджами. Бейджи садятся справа от текста, пока влезают: короткая запись
 * остаётся одной строкой, а не двумя. Длинный текст их не пускает — тогда
 * бейджи переносятся под текст. Профилей нет (клюшки, старая строка) —
 * печатаем подпись книги и переносим её, а не обрезаем: на киоске нет
 * наведения, спрятанный хвост оператор не восстановит.
 */
function ProfileCell({
  hanger,
  label,
  fullWidthProfile = false,
  textRef,
}: {
  hanger: HangerData;
  label: string;
  /** Колонка «Фото» отдана профилю: артикулы идут по строке на каждый. */
  fullWidthProfile?: boolean;
  /** Блок текста — для замера: влез ли профиль в три строки. */
  textRef?: React.Ref<HTMLDivElement>;
}) {
  const info = profileCellInfo(hanger);
  if (!info) {
    return <span className="min-w-0 break-words">{label}</span>;
  }

  return (
    // Текст и бейджи — одна строка с переносом: сначала пробуем поставить
    // бейджи справа (короткая запись остаётся одной строкой), и только когда
    // текст их не пускает — переносим под него.
    <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5">
      <div ref={textRef} className="flex min-w-0 flex-col justify-center leading-tight">
        {fullWidthProfile && info.articles.length > 1 && info.articles.length <= 3 ? (
          // До трёх артикулов на широкой ячейке читаются как записи — по строке
          // на каждую. Плюс остаётся в конце строки, чтобы текст читался как
          // одна запись, а не список, и чтобы e2e видел тот же разделитель, что
          // в книге. Четыре и больше — сплошной текст: по строке на каждый
          // выходит слишком высоко, а справа места хватает.
          info.articles.map((article, index) => (
            <span key={`${article}-${index}`} className="break-words font-semibold" title={label}>
              {index < info.articles.length - 1 ? `${article} +` : article}
            </span>
          ))
        ) : (
          <span className="break-words font-semibold" title={label}>
            {info.article}
          </span>
        )}
      </div>
      {(info.processing.length > 0 || info.lengths.length > 0) && (
        <div className="flex flex-wrap items-center gap-1">
          {info.processing.map((proc) => (
            <Badge
              key={proc}
              className="px-1 py-0 text-[10px] bg-yellow-400 text-yellow-900 hover:bg-yellow-500"
            >
              {proc}
            </Badge>
          ))}
          {info.lengths.map((length) => (
            <Badge
              key={length}
              className="whitespace-nowrap border-indigo-300 bg-indigo-100 px-1 py-0 text-[10px] text-indigo-900 hover:bg-indigo-200"
            >
              {length}
            </Badge>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Пометки строки: задержка, ошибка цикла, брак. Стоят в ячейке «Тип» рядом с
 * видом детали — отдельная строка под пометку оставляла под текстом пустую
 * полосу и делала строку выше соседних. У подвесов с 3+ профилями пометки и
 * фото уезжают на второй ряд вместе.
 */
function RowBadges({ badges, hanger }: { badges: RowMeaning["badges"]; hanger: HangerData }) {
  return (
    <>
      {badges.map((badge) => (
        <span
          key={badge.code}
          className={`${badge.className} font-bold text-[10px] px-1 py-0.5 rounded whitespace-nowrap inline-block border`}
          title={badge.code === "DEFECT" ? undefined : (hanger.time_warning ?? undefined)}
        >
          {badge.label}
        </span>
      ))}
    </>
  );
}

/** Сколько строк профиля считаем нормой: дальше колонка «Фото» отдаётся тексту. */
const PROFILE_LINES_BEFORE_WIDE = 3;

/**
 * С какого текста вообще стоит мерить: короткая запись в три строки не влезет
 * только в вырожденном случае, а ref на каждой строке — лишняя работа.
 */
const PROFILE_CHARS_TO_MEASURE = 24;

/**
 * Плашка режима раскладки на карточке таблицы: говорит, что строки
 * синтетические и как читать красную рамку вокруг снимка.
 */
function StressBadge({ count }: { count: number }) {
  return (
    <span
      className="absolute -top-3 left-3 z-50 rounded-full bg-slate-700 px-3 py-0.5 text-xs font-bold text-white shadow"
      title="Красная рамка — снимок сжат по ширине слота: в него влезает только часть кадра"
    >
      РАСКЛАДКА {count} · красная рамка = снимок сжат по ширине
    </span>
  );
}

function HangerRow({
  hanger,
  idx,
  colors,
  showEntryExit,
  onPhotoClick,
  markShortPhotos = false,
  layoutKey = "",
}: {
  hanger: HangerData;
  idx: number;
  colors: readonly ColorSpec[];
  showEntryExit: boolean;
  onPhotoClick: (url: string, name: string) => void;
  /** ?stress: обводить снимки, у которых ширина слота отняла высоту. */
  markShortPhotos?: boolean;
  /** Смена раскладки (полный экран): ширина треков другая — перемерить текст. */
  layoutKey?: string;
}) {
  // Профиль не влез в три строки — строке нужен широкий текст. Замер даёт
  // только браузер, поэтому флаг живёт здесь и уходит в правило строки.
  // Защёлка обязательна: без неё раскладка зациклится (расширили → текст влез
  // в две строки → сжали → снова четыре строки).
  const [profileOverflows, setProfileOverflows] = useState(false);
  const profileTextRef = useRef<HTMLDivElement>(null);
  const meaning = describeHangerRow(hanger, idx, { profileOverflows });
  const profilesInfo = hanger.profiles_info || [];
  // Второй ряд показывает только снимки: профиль без фото там повторял свой же
  // артикул подписью и занимал полстроки. Считаем и якорь группы по ним же.
  const photoProfiles = profilesWithPhoto(profilesInfo);
  // Четыре и больше снимков не влезают в симметричный запас вокруг
  // центра «Фото»: такие группы раскладываются от правого края колонки.
  const widePhotos = photoProfiles.length > 3;

  useLayoutEffect(() => {
    if (profileOverflows || meaning.photosBelow || meaning.profileOwnsPhotoColumn) return;
    if ((hanger.profile?.length ?? 0) < PROFILE_CHARS_TO_MEASURE) return;
    const text = profileTextRef.current;
    if (!text) return;
    const lineHeight = Number.parseFloat(getComputedStyle(text).lineHeight) || 16;
    if (text.scrollHeight > lineHeight * PROFILE_LINES_BEFORE_WIDE + 1) {
      setProfileOverflows(true);
    }
    // Пересчёт по смене раскладки: на киоске ширина трека меняется только при
    // переходе в полный экран. Следить за каждым resize пришлось бы через
    // ResizeObserver, а ручные примитивы в проекте запрещены гейтом.
  }, [
    hanger.profile,
    profileOverflows,
    meaning.photosBelow,
    meaning.profileOwnsPhotoColumn,
    layoutKey,
  ]);

  return (
    <div
      role="row"
      className={`grid col-span-full border-b border-slate-200 dark:border-slate-800 group ${meaning.className}`}
      style={{ gridTemplateColumns: "subgrid", display: "grid" }}
    >
      {/* Дата и Время (с вертикальным объединением) */}
      {showEntryExit ? (
        <>
          <div
            role="cell"
            data-column="date"
            className="text-center py-1 text-sm flex items-center justify-center"
            style={{
              gridColumn: "date",
              gridRow: meaning.photosBelow ? "1" : `span ${meaning.rowSpan}`,
            }}
          >
            {formatDate(hanger.entry_date) === formatDate(hanger.exit_date) ? (
              <span>{formatDate(hanger.entry_date)}</span>
            ) : (
              <div className="flex flex-col">
                <span className="text-blue-600">{formatDate(hanger.entry_date)}</span>
                <span className="text-green-600">{formatDate(hanger.exit_date)}</span>
              </div>
            )}
          </div>
          <div
            role="cell"
            data-column="time"
            className="text-center py-1 text-sm flex items-center justify-center"
            style={{
              gridColumn: "time",
              gridRow: meaning.photosBelow ? "1" : `span ${meaning.rowSpan}`,
            }}
          >
            <div className="flex flex-col">
              <span className="text-blue-600">{formatClock(hanger.entry_time)}</span>
              <span className="text-green-600">{formatClock(hanger.exit_time)}</span>
            </div>
          </div>
        </>
      ) : (
        <div
          role="cell"
          data-column="date"
          className="text-center py-1 flex items-center justify-center"
          style={{
            gridColumn: "date",
            gridRow: meaning.photosBelow ? "1" : `span ${meaning.rowSpan}`,
          }}
        >
          {hanger.date}
        </div>
      )}

      {/* Номер вешалки */}
      <div
        role="cell"
        data-column="num"
        className="text-center font-bold py-1 flex items-center justify-center"
        style={{
          gridColumn: "num",
          gridRow: meaning.photosBelow ? "1" : `span ${meaning.rowSpan}`,
        }}
      >
        {hanger.number}
      </div>

      {/* Основные параметры детали (Тип, КПЗ, Клиент) */}
      <div
        role="cell"
        data-column="type"
        className="text-center py-1 flex flex-wrap items-center justify-center gap-1"
        style={{ gridColumn: "type", gridRow: "1" }}
      >
        <span>{hanger.material_type}</span>
        {/* У подвесов с 3+ профилями пометки уезжают на второй ряд
                    вместе с фото: в первой строке там нет места. */}
        {!meaning.photosBelow && <RowBadges badges={meaning.badges} hanger={hanger} />}
      </div>
      <div
        role="cell"
        data-column="kpz"
        className="text-center py-1 flex items-center justify-center"
        style={{ gridColumn: "kpz", gridRow: "1" }}
      >
        {hanger.kpz_number}
      </div>
      <div
        role="cell"
        data-column="client"
        className="text-left py-1 flex items-center justify-start truncate min-w-0 px-1"
        style={{ gridColumn: "client", gridRow: "1" }}
        title={hanger.client}
      >
        {hanger.client}
      </div>

      {/* Профиль и Фото: много профилей — фото уходят на второй ряд; снимков
          нет — колонка «Фото» отдаётся тексту, заглушки не рисуются. */}
      {meaning.photosBelow || meaning.profileOwnsPhotoColumn ? (
        <div
          role="cell"
          data-column="profile"
          className="text-left py-1 flex items-center justify-start min-w-0 px-1"
          style={{ gridColumn: "profile / lamels", gridRow: "1" }}
          title={hanger.profile}
        >
          <ProfileCell
            hanger={hanger}
            label={meaning.profileLabel}
            fullWidthProfile={meaning.profileOwnsPhotoColumn}
          />
        </div>
      ) : (
        <>
          <div
            role="cell"
            data-column="profile"
            className="text-left py-1 flex items-center justify-start min-w-0 px-1"
            style={{ gridColumn: "profile", gridRow: "1" }}
            title={hanger.profile}
          >
            <ProfileCell hanger={hanger} label={meaning.profileLabel} textRef={profileTextRef} />
          </div>
          <div
            role="cell"
            data-column="photo"
            className="py-1 flex items-center justify-center"
            style={{ gridColumn: "photo", gridRow: `span ${meaning.rowSpan}` }}
          >
            <PhotoCell
              hanger={hanger}
              onPhotoClick={onPhotoClick}
              markShortPhotos={markShortPhotos}
            />
          </div>
        </>
      )}

      {/* Ламели */}
      <div
        role="cell"
        data-column="lamels"
        className="text-center font-bold py-1 flex items-center justify-center"
        style={{
          gridColumn: "lamels",
          gridRow: meaning.photosBelow ? "1" : `span ${meaning.rowSpan}`,
        }}
      >
        {hanger.lamels_qty}
      </div>

      {/* Цвет */}
      <div
        role="cell"
        data-column="color"
        className="text-center py-1 flex items-center justify-center"
        style={{
          gridColumn: "color",
          gridRow: meaning.photosBelow ? "1" : `span ${meaning.rowSpan}`,
        }}
      >
        {/* В ячейке — код справочника: оператор сверяет строку с книгой по
            коду, а полное название («Тёмная бронза») остаётся алиасом и
            показывается в подсказке. */}
        <div
          className="inline-flex flex-col items-center max-w-[150px]"
          title={colorName(colors, hanger.color)}
        >
          <span className="text-sm leading-tight text-center break-words">
            {colorCellText(colors, hanger.color)}
          </span>
          {/* Обводка держит край светлых цветов (серебро, шампань) на
                      светлой строке: без неё полоска сливается с фоном. */}
          <div
            className="w-full h-2 rounded-full mt-1 ring-1 ring-inset ring-black/30 dark:ring-white/40"
            style={{ backgroundColor: colorHex(colors, hanger.color), minWidth: "56px" }}
          />
        </div>
      </div>

      {/* Второй ряд подвеса: пометки слева и фото профилей (3+ профиля).
                  Пока группа влезает в симметричный запас вокруг центра «Фото»
                  (photo/2 + ламели + цвет ≈ 227 px вправо, столько же влево),
                  она стоит по центру колонки. Четвёртый и пятый снимки в этот
                  запас не влезают — тогда центрирование отменяется и группа
                  прижимается правым краем к правому краю колонки, уходя влево:
                  переносить фотографии на третью строку хуже, чем сдвинуть
                  группу от центра. */}
      {meaning.photosBelow && (
        <div
          role="cell"
          data-column="detail"
          className="py-1.5 grid"
          style={{
            gridRow: "2",
            gridColumn: "1 / -1",
            gridTemplateColumns: "subgrid",
          }}
        >
          <div
            className="flex items-center gap-1.5 px-1"
            style={{ gridColumn: "type / photo", gridRow: "1" }}
          >
            <RowBadges badges={meaning.badges} hanger={hanger} />
          </div>
          <div
            className="flex w-max flex-wrap items-center gap-x-4 gap-y-1.5"
            style={{
              gridColumn: "photo",
              // Снимки второго ряда прижаты правым краем к правому краю
              // колонки и уходят влево: текст профиля уже занял верхнюю
              // строку, и группа читается как продолжение колонки «Фото».
              // 4+ снимков в симметричный запас не влезают — они переезжают
              // на строку ниже пометок, чтобы не наезжать на них.
              gridRow: widePhotos ? "2" : "1",
              justifySelf: "end",
              // Потолок группы: без него длинные имена (сторонний заказ без
              // каталога, «Панель HOOK-ON H-100 600*1800мм») растягивали
              // группу на 530 px и упирались в край таблицы. Лишнее
              // переносится, а не режется.
              maxWidth: widePhotos ? 700 : 440,
            }}
          >
            {photoProfiles.map((prof, pIdx) => (
              <ProfilePhoto
                key={pIdx}
                profile={prof}
                onPhotoClick={onPhotoClick}
                markShort={markShortPhotos}
              />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function DataTable({
  data,
  colors,
  onPhotoClick,
  isFullscreen = false,
  showEntryExit = false,
  ariaLabel,
  markShortPhotos = false,
  scrollRef,
}: {
  data: HangerData[];
  /** Справочник цветов из API: код в ячейке, название в подсказке. */
  colors: readonly ColorSpec[];
  onPhotoClick: (url: string, name: string) => void;
  isFullscreen?: boolean;
  showEntryExit?: boolean;
  /** Имя таблицы: две таблицы дашборда различаются только содержимым. */
  ariaLabel?: string;
  /** ?stress: обвести снимки, сжатые по ширине слота. */
  markShortPhotos?: boolean;
  /** Область прокрутки таблицы — для возврата наверх при обновлении. */
  scrollRef?: React.Ref<HTMLDivElement>;
}) {
  // Бюджет колонок считан под киоск 1024×768: таблице достаётся 773 px, и
  // сумма треков не должна её превышать, иначе «Цвет» уезжает за край.
  // «Клиент» и «Профиль» делят остаток: клиент обрезается, профиль переносится.
  // Потолки подписей — «№ КПЗ» 47 px, «Ламели» 52 px, «Нержавеющая» 95 px,
  // «ГорКомплекс» 86 px: ниже этих значений заголовок или слово не влезают.
  const flexible = "[client] minmax(94px, 1fr) [profile] minmax(88px, 1fr)";
  const fixed = `[photo] ${PHOTO_COLUMN_WIDTH}px [lamels] 52px [color] 100px`;
  // «Тип» — 104px: в этой ячейке стоит и вид детали, и пометка оператору.
  const gridTemplateColumns = showEntryExit
    ? `[date] 68px [time] 46px [num] 24px [type] 104px [kpz] 47px ${flexible} ${fixed}`
    : `[date] 68px [num] 24px [type] 104px [kpz] 47px ${flexible} ${fixed}`;

  return (
    <div
      ref={scrollRef}
      className={`overflow-auto text-sm border border-slate-200 dark:border-slate-800 ${isFullscreen ? "max-h-screen rounded-none border-none" : "rounded-md max-h-[500px]"}`}
    >
      {/* Роли ARIA поверх grid-рисования: экранный диктор и e2e читают строку
          дашборда как таблицу, хотя раскладку задаёт grid. */}
      <div
        className="grid w-full text-sm"
        role="table"
        aria-label={ariaLabel}
        style={{ gridTemplateColumns }}
      >
        {/* Шапка таблицы. Строки — subgrid: иначе каждая строка считает ширину
            колонок сама, и «Профиль» по содержимому сдвигает фото в своей строке. */}
        <div
          role="row"
          className="sticky top-0 bg-muted z-20 text-[14px] font-semibold text-foreground/85 tracking-tight border-b border-slate-300 dark:border-slate-700 grid col-span-full"
          style={{ gridTemplateColumns: "subgrid", display: "grid" }}
        >
          <div
            role="columnheader"
            className="text-center py-1.5 flex items-center justify-center"
            style={{ gridColumn: "date" }}
          >
            Дата
          </div>
          {showEntryExit && (
            <div
              role="columnheader"
              className="text-center py-1.5 flex items-center justify-center"
              style={{ gridColumn: "time" }}
            >
              Время
            </div>
          )}
          <div
            role="columnheader"
            className="text-center py-1.5 flex items-center justify-center"
            style={{ gridColumn: "num" }}
          >
            №
          </div>
          <div
            role="columnheader"
            className="text-center py-1.5 flex items-center justify-center"
            style={{ gridColumn: "type" }}
          >
            Тип
          </div>
          <div
            role="columnheader"
            className="text-center py-1.5 flex items-center justify-center"
            style={{ gridColumn: "kpz" }}
          >
            № КПЗ
          </div>
          <div
            role="columnheader"
            className="text-left py-1.5 px-1 flex items-center justify-start"
            style={{ gridColumn: "client" }}
          >
            Клиент
          </div>
          <div
            role="columnheader"
            className="text-left py-1.5 px-1 flex items-center justify-start"
            style={{ gridColumn: "profile" }}
          >
            Профиль
          </div>
          <div
            role="columnheader"
            className="text-center py-1.5 flex items-center justify-center"
            style={{ gridColumn: "photo" }}
          >
            Фото
          </div>
          <div
            role="columnheader"
            className="text-center py-1.5 flex items-center justify-center"
            style={{ gridColumn: "lamels" }}
          >
            Ламели
          </div>
          <div
            role="columnheader"
            className="text-center py-1.5 flex items-center justify-center"
            style={{ gridColumn: "color" }}
          >
            Цвет
          </div>
        </div>

        {/* Тело таблицы */}
        {data.map((hanger, idx) => (
          <HangerRow
            key={`${hanger.number}-${idx}`}
            hanger={hanger}
            idx={idx}
            colors={colors}
            showEntryExit={showEntryExit}
            onPhotoClick={onPhotoClick}
            markShortPhotos={markShortPhotos}
            layoutKey={isFullscreen ? "fullscreen" : "window"}
          />
        ))}
      </div>
    </div>
  );
}

function SidebarQueueTable({
  data,
  colors,
  isLoading,
  isFullscreen = false,
  scrollRef,
}: {
  data?: HangerData[];
  /** Справочник цветов из API: точка в строке и её подсказка. */
  colors: readonly ColorSpec[];
  isLoading: boolean;
  isFullscreen?: boolean;
  /** Область прокрутки очереди — для возврата наверх при обновлении. */
  scrollRef?: React.Ref<HTMLDivElement>;
}) {
  const filteredData = useMemo(() => {
    const nonEmpty = data?.filter((hanger) => !isBlankRow(hanger)) || [];

    const withoutTime = nonEmpty.filter(
      (h) => !h.time || h.time.trim() === "—" || h.time.trim() === "",
    );
    const withTime = nonEmpty.filter(
      (h) => h.time && h.time.trim() !== "—" && h.time.trim() !== "",
    );

    // Ограничиваем планируемые/активные (без времени) до 6 ближайших к выгрузке:
    // остальные вытеснили бы историю.
    const recentWithoutTime = withoutTime.slice(-6);

    // Потолок карточки держим по числу строк, а не по ответу API: строки без
    // времени иначе оставляли внизу карточки просвет вместо строк.
    return [...recentWithoutTime, ...withTime].slice(0, SIDEBAR_ROW_LIMIT);
  }, [data]);

  return (
    <Card
      className={`border border-slate-200 dark:border-slate-800 shadow-sm flex flex-col w-full ${isFullscreen ? "max-h-screen h-screen rounded-none border-none" : "max-h-[500px] xl:max-h-[600px]"}`}
    >
      <CardContent className="p-0 overflow-hidden flex flex-col flex-1">
        {isLoading ? (
          <div className="space-y-1.5 p-3">
            {[...Array(6)].map((_, i) => (
              <Skeleton key={i} className="h-8 w-full" />
            ))}
          </div>
        ) : filteredData.length > 0 ? (
          <div ref={scrollRef} className="overflow-auto text-[11px] flex-1 min-h-0 h-full">
            <Table>
              <TableHeader className="sticky top-0 bg-muted z-10 text-[12px] font-semibold text-foreground/85 tracking-tight">
                <TableRow>
                  <TableHead className="w-12 text-center py-1.5 px-2">Время</TableHead>
                  <TableHead className="w-10 text-center py-1.5 px-2">№</TableHead>
                  <TableHead className="text-left py-1.5 px-2">Профиль</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filteredData.map((hanger, idx) => {
                  const meaning = describeHangerRow(hanger, idx);
                  // Боковая очередь узкая: «Клюшки» уже короткие, остальное
                  // сжимаем до цифр книги. Режет CSS, а не `slice`: восемь
                  // символов обрезали даже «2083(1.8)», влезающее в ячейку.
                  const displayProfile = meaning.sticks
                    ? meaning.profileLabel
                    : profileText(hanger.profile);
                  return (
                    <TableRow
                      key={`sidebar-${hanger.number}-${idx}`}
                      className={rowClassName(hanger, idx)}
                    >
                      <TableCell className="text-center py-1.5 px-2 font-mono whitespace-nowrap">
                        {hanger.time || "—"}
                      </TableCell>
                      <TableCell className="text-center py-1.5 px-2 font-bold font-mono">
                        {hanger.number || "—"}
                      </TableCell>
                      <TableCell
                        className="text-left py-1.5 px-2 font-semibold truncate max-w-[120px]"
                        title={hanger.profile}
                      >
                        <div className="flex items-center gap-1.5">
                          {hanger.color &&
                            hanger.color.trim() !== "—" &&
                            hanger.color.trim() !== "" && (
                              <span
                                className="w-3 h-3 rounded-full inline-block shrink-0 ring-1 ring-inset ring-black/30 dark:ring-white/40"
                                style={{ backgroundColor: colorHex(colors, hanger.color) }}
                                title={colorName(colors, hanger.color)}
                              />
                            )}
                          <span className="truncate">{displayProfile}</span>
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        ) : (
          <div className="flex flex-col items-center justify-center py-8 text-center text-muted-foreground text-xs">
            <span>Очередь пуста</span>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function TableSkeleton() {
  return (
    <div className="space-y-2 p-4">
      {[...Array(5)].map((_, i) => (
        <Skeleton key={i} className="h-16 w-full" />
      ))}
    </div>
  );
}

// Filters
function FiltersPanel({
  filters,
  onChange,
  onApply,
  onReset,
  onToggleLast100,
  isLast100Mode,
  onToggleTestMode,
  testMode,
  testError,
}: {
  filters: Filters;
  onChange: (filters: Filters) => void;
  onApply: () => void;
  onReset: () => void;
  onToggleLast100: () => void;
  isLast100Mode: boolean;
  onToggleTestMode: (mode: TestMode) => void;
  testMode: TestMode | null;
  testError: string | null;
}) {
  // В режиме симуляции фильтры остаются живыми: окно загрузки и выгрузки
  // берётся из них. В режимах «Все профили» и «Все цвета» витрина показывает
  // весь круг, поэтому потолок «Загрузка» к нему не относится и число гасится;
  // галка остаётся живой — она включает и выключает саму таблицу.
  const otherFiltersDisabled = isLast100Mode;
  const loadingLimitDisabled =
    otherFiltersDisabled || testMode === "catalog" || testMode === "colors";

  return (
    <Card>
      <CardContent className="py-4">
        <div className="space-y-4">
          {/* Top row - Filters */}
          <div className="flex items-center gap-4">
            {/* Loading */}
            <div
              className={`flex items-center gap-2 border rounded-md px-2 py-1.5 ${otherFiltersDisabled ? "opacity-50" : "border-blue-500/50 bg-blue-500/10"}`}
            >
              <Checkbox
                id="show-loading"
                className="h-3.5 w-3.5"
                checked={filters.showLoading}
                onCheckedChange={(c) => onChange({ ...filters, showLoading: !!c })}
                disabled={otherFiltersDisabled}
              />
              <Label
                htmlFor="show-loading"
                className={`text-sm cursor-pointer whitespace-nowrap ${otherFiltersDisabled ? "cursor-not-allowed" : ""}`}
              >
                Загрузка:
              </Label>
              <Input
                type="number"
                value={filters.loadingLimit}
                onChange={(e) => {
                  const val = e.target.value;
                  onChange({ ...filters, loadingLimit: val === "" ? ("" as any) : Number(val) });
                }}
                onBlur={(e) => {
                  const val = e.target.value;
                  if (val === "" || Number(val) < 1) {
                    onChange({ ...filters, loadingLimit: 1 });
                  }
                }}
                className="w-12 h-7 text-center text-xs px-1"
                min={1}
                max={500}
                disabled={loadingLimitDisabled}
              />
            </div>

            {/* Realtime */}
            <div
              className={`flex items-center gap-2 border rounded-md px-2 py-1.5 ${otherFiltersDisabled ? "opacity-50" : "border-green-500/50 bg-green-500/10"}`}
            >
              <Checkbox
                id="show-realtime"
                className="h-3.5 w-3.5"
                checked={filters.showRealtime}
                onCheckedChange={(c) => onChange({ ...filters, showRealtime: !!c })}
                disabled={otherFiltersDisabled}
              />
              <Label
                htmlFor="show-realtime"
                className={`text-sm cursor-pointer whitespace-nowrap ${otherFiltersDisabled ? "cursor-not-allowed" : ""}`}
              >
                Выгрузка:
              </Label>
              <Input
                type="number"
                value={filters.realtimeLimit}
                onChange={(e) => {
                  const val = e.target.value;
                  onChange({ ...filters, realtimeLimit: val === "" ? ("" as any) : Number(val) });
                }}
                onBlur={(e) => {
                  const val = e.target.value;
                  if (val === "" || Number(val) < 1) {
                    onChange({ ...filters, realtimeLimit: 1 });
                  }
                }}
                className="w-12 h-7 text-center text-xs px-1"
                min={1}
                max={500}
                disabled={otherFiltersDisabled}
              />
            </div>

            {/* Forecast */}
            <div className="flex items-center gap-2 border rounded-md px-2 py-1.5 border-purple-500/50 bg-purple-500/10">
              <Checkbox
                id="show-forecast"
                className="h-3.5 w-3.5"
                checked={filters.showForecast}
                onCheckedChange={(c) => onChange({ ...filters, showForecast: !!c })}
              />
              <Label htmlFor="show-forecast" className="text-sm cursor-pointer whitespace-nowrap">
                Прогноз выхода
              </Label>
            </div>
          </div>

          {/* Bottom row - Buttons */}
          <div className="flex flex-wrap gap-4 items-center justify-between">
            <div className="flex gap-4">
              <Button variant={isLast100Mode ? "default" : "outline"} onClick={onToggleLast100}>
                Последние 100
              </Button>

              <Button
                variant={testMode === "catalog" ? "default" : "outline"}
                onClick={() => onToggleTestMode("catalog")}
                className={testMode === "catalog" ? "bg-purple-600 hover:bg-purple-700" : ""}
              >
                Все профили
              </Button>

              <Button
                variant={testMode === "colors" ? "default" : "outline"}
                onClick={() => onToggleTestMode("colors")}
                className={testMode === "colors" ? "bg-purple-600 hover:bg-purple-700" : ""}
              >
                Все цвета
              </Button>

              <Button
                variant={testMode === "sim" ? "default" : "outline"}
                onClick={() => onToggleTestMode("sim")}
                className={testMode === "sim" ? "bg-purple-600 hover:bg-purple-700" : ""}
              >
                Симуляция дашборда
              </Button>
            </div>

            {testError && (
              <span className="text-sm text-red-600 dark:text-red-400">{testError}</span>
            )}

            <div className="flex gap-2">
              <Button onClick={onApply} disabled={otherFiltersDisabled}>
                Применить
              </Button>
              <Button variant="outline" onClick={onReset} disabled={otherFiltersDisabled}>
                Сбросить
              </Button>
            </div>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

const formatLastModified = (isoString?: string) => {
  if (!isoString) return "—";
  try {
    const d = new Date(isoString);
    if (isNaN(d.getTime())) return isoString;
    const day = String(d.getDate()).padStart(2, "0");
    const month = String(d.getMonth() + 1).padStart(2, "0");
    const year = d.getFullYear();
    const hours = String(d.getHours()).padStart(2, "0");
    const minutes = String(d.getMinutes()).padStart(2, "0");
    const seconds = String(d.getSeconds()).padStart(2, "0");
    return `${day}.${month}.${year}, ${hours}:${minutes}:${seconds}`;
  } catch {
    return isoString;
  }
};
// Текст ошибки API: detail от FastAPI (HTTPException) либо message транспорта.
function apiErrorMessage(err: unknown, fallback: string): string {
  if (typeof err === "object" && err !== null) {
    if ("response" in err && typeof err.response === "object" && err.response !== null) {
      const response = err.response;
      if ("data" in response && typeof response.data === "object" && response.data !== null) {
        const data = response.data;
        if ("detail" in data && typeof data.detail === "string") return data.detail;
      }
    }
    if ("message" in err && typeof err.message === "string") return err.message;
  }
  return fallback;
}

// Время последнего роста основной книги для баннера: оператору нужны часы и
// минуты, а formatLocalized отдаёт HH:MM:SS.
function growthClock(value?: string | null): string | null {
  const localized = formatLocalized(value);
  if (localized === "—") return null;
  const [hours, minutes] = localized.split(":");
  return hours && minutes ? `${hours}:${minutes}` : localized;
}

// Main
export default function Dashboard() {
  const [filters, setFilters] = useState<Filters>(loadFilters);
  const { isFullscreen, setIsFullscreen } = useFullscreen();
  const [photoModal, setPhotoModal] = useState<{ url: string; name: string } | null>(null);
  const [isPathModalOpen, setIsPathModalOpen] = useState(false);
  // Две книги: основная и запасная. Какую читать сейчас, решает сервер по
  // росту строк (ADR 0009), поэтому здесь только пути, без выбора источника.
  const [mainPathInput, setMainPathInput] = useState("");
  const [reservePathInput, setReservePathInput] = useState("");
  const [pathError, setPathError] = useState<string | null>(null);
  // История введённых путей живёт на сервере: киоск меняется, профиль
  // браузера чистится, а «какие книги были раньше» должно остаться.
  const [recentBookPaths, setRecentBookPaths] = useState<RecentBookPath[]>([]);
  const [hasNewRows, setHasNewRows] = useState(false);
  const [hasNewUnloadEvents, setHasNewUnloadEvents] = useState(false);
  const lastModifiedRef = useRef<string | null>(null);
  const prevDataRef = useRef<HangerData[]>([]);
  const prevUnloadDataRef = useRef<any[]>([]);
  const prevSimLoadingKeyRef = useRef("");
  const prevSimUnloadKeyRef = useRef("");
  const loadingTableScrollRef = useRef<HTMLDivElement>(null);
  const unloadTableScrollRef = useRef<HTMLDivElement>(null);
  const sidebarScrollRef = useRef<HTMLDivElement>(null);

  // Новая строка приходит сверху очереди: в полноэкранном режиме возвращаем
  // наверх страницу и все области прокрутки дашборда, иначе прокрутка остаётся
  // внизу и строку не видно. В окне прокрутку не трогаем: там оператор листает
  // фильтры и «Последние 100» намеренно.
  // Сам сброс делаем в useLayoutEffect после вставки строк в DOM: браузерное
  // «scroll anchoring» иначе возвращает прежнюю позицию, удерживая старую строку.
  const [scrollResetRevision, setScrollResetRevision] = useState(0);
  const returnDashboardToTop = useCallback(() => {
    if (!isFullscreen) return;
    setScrollResetRevision((revision) => revision + 1);
  }, [isFullscreen]);

  useLayoutEffect(() => {
    if (scrollResetRevision === 0) return;
    const page = typeof document !== "undefined" ? document : null;
    scrollSurfacesToTop([
      typeof window !== "undefined" ? window : null,
      page?.scrollingElement ?? null,
      page?.documentElement ?? null,
      page?.body ?? null,
      loadingTableScrollRef.current,
      unloadTableScrollRef.current,
      sidebarScrollRef.current,
    ]);
  }, [scrollResetRevision]);

  // Таймер автовозврата в fullscreen
  const [autoReturnCountdown, setAutoReturnCountdown] = useState<number | null>(null);
  const autoReturnTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const countdownIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // State for "Последние 100" toggle
  const [isLast100Mode, setIsLast100Mode] = useState(false);
  const [preLast100Filters, setPreLast100Filters] = useState<Filters | null>(null);

  // Режим витрины: null — боевые данные, остальные три подменяют таблицы дашборда.
  const [testMode, setTestMode] = useState<TestMode | null>(null);
  const [testRows, setTestRows] = useState<HangerData[]>([]);
  const [testError, setTestError] = useState<string | null>(null);

  // Раскладка на тысяче строк: синтетическая книга для ручной проверки вёрстки.
  // В интерфейсе её нет — только в dev и только по адресу `?stress=100`.
  const [stressRows, setStressRows] = useState<HangerData[] | null>(null);
  const [stressPending, setStressPending] = useState(false);

  // Тестовый прогон витрины: подвесы идут по ваннам и уходят в выгрузку
  const run = useTestRun(testMode === "sim" ? testRows : undefined, filters.realtimeLimit);

  // Determine if the API should filter for loading_only rows
  const loadingOnly = !isLast100Mode;

  const queryClient = useQueryClient();
  const { data, isLoading, refetch, isFetching } = useDashboard(
    7,
    filters.loadingLimit,
    loadingOnly,
  );
  const {
    data: recentAllData,
    isLoading: isLoadingAll,
    refetch: refetchRecentAll,
    isFetching: isRecentAllFetching,
  } = useDashboard(7, SIDEBAR_FETCH_LIMIT, false);
  const { data: fileStatus } = useFileStatus();
  const { data: matchedEvents } = useOPCUAMatchedUnloadEvents(filters.realtimeLimit);
  // Справочник цветов: пока он грузится или упал, панель не блокируется —
  // цвета показываются как неизвестные, список остаётся пустым.
  const { data: colors = NO_COLORS } = useColors();

  // Раскладка на синтетических строках: `?stress` подменяет обе таблицы книгой
  // из `stressRows.ts`, `?stress=500` задаёт их число (по умолчанию 100 — этого
  // хватает, чтобы увидеть все случаи раскладки). Только dev: на киоске и в
  // сборке ветка мертва, поэтому оператору этот адрес ничего не меняет.
  // Собирается один раз и уже с готовым справочником цветов: иначе каждое
  // обновление справочника тянуло бы каталог заново и пересобирало строки.
  const stressBuiltRef = useRef(false);
  useEffect(() => {
    if (stressBuiltRef.current || colors.length === 0) return;
    stressBuiltRef.current = true;

    const raw = new URLSearchParams(window.location.search).get("stress");
    if (raw === null || !import.meta.env.DEV) return;
    const parsed = Number.parseInt(raw, 10);
    const count = Number.isFinite(parsed) && parsed > 0 ? parsed : STRESS_DEFAULT_COUNT;

    // Пока каталог едет и строки собираются, таблицы показывают скелетон:
    // иначе на их месте успевают мигнуть боевые строки.
    setStressPending(true);
    void (async () => {
      try {
        const profiles = await catalogApi.getAll(1000);
        setStressRows(buildStressRows(profiles, colors, count));
      } catch (e) {
        console.error("Стресс-раскладка: каталог не загрузился:", e);
      } finally {
        setStressPending(false);
      }
    })();
  }, [colors]);

  // Роли книг — единственное, что задаёт оператор: какую книгу читать сейчас,
  // решает правило `standby_book` по росту строк.
  const handleSaveBookRoles = async (
    mainPath: string,
    reservePath: string | null,
  ): Promise<boolean> => {
    try {
      setPathError(null);
      const res = await dashboardApi.saveBookRoles(mainPath, reservePath);
      if (res.success) {
        // Строка статуса берёт имя книги из /status/file: тот же префикс ключа.
        queryClient.invalidateQueries({ queryKey: DASHBOARD_KEY });
      }
      return res.success;
    } catch (err: unknown) {
      console.error("Ошибка сохранения ролей книг:", err);
      // Диалог не закрываем: оператор поправит путь здесь же. Ошибку держим
      // в диалоге, потому что alert поверх киоска оператор часто не читает.
      setPathError(apiErrorMessage(err, "Ошибка сохранения ролей книг"));
      return false;
    }
  };

  // Открытие диалога: поля сразу из строки статуса (без пустого мигания),
  // затем точные книги и история путей с сервера.
  const openPathModal = async () => {
    setPathError(null);
    setMainPathInput(fileStatus?.main_file_path || fileStatus?.file_path || "");
    setReservePathInput(fileStatus?.reserve_file_path || "");
    setIsPathModalOpen(true);

    try {
      const state = await dashboardApi.getBookPaths();
      setMainPathInput(state.main || fileStatus?.main_file_path || fileStatus?.file_path || "");
      setReservePathInput(state.reserve || fileStatus?.reserve_file_path || "");
      setRecentBookPaths(state.recent ?? []);
    } catch (err: unknown) {
      // История — не повод не открыть диалог: поля уже заполнены статусом.
      console.error("Не удалось загрузить историю путей книг:", err);
      setRecentBookPaths([]);
    }
  };

  // Сохранить пути: основная обязательна, пустая запасная выключает режим.
  const applyBookPaths = async () => {
    const main = mainPathInput.trim();
    if (!main) return;
    const reserve = reservePathInput.trim();
    const accepted = await handleSaveBookRoles(main, reserve || null);
    if (!accepted) return;

    setIsPathModalOpen(false);
    setMainPathInput("");
    setReservePathInput("");
  };

  const [now, setNow] = useState(new Date());

  // Обновление текущего времени каждые 10 секунд для актуализации разницы времени
  useEffect(() => {
    const timer = setInterval(() => {
      setNow(new Date());
    }, 10000);
    return () => clearInterval(timer);
  }, []);

  const isDataOutdated = useMemo(() => {
    if (!fileStatus) return false;

    // 1. Если бэкенд возвращает seconds_since_modified (безопасно к таймзонам)
    if (
      fileStatus.seconds_since_modified !== undefined &&
      fileStatus.seconds_since_modified !== null
    ) {
      return fileStatus.seconds_since_modified > 1800; // 30 минут
    }

    // 2. Резервный расчет на клиенте
    if (!fileStatus.last_modified) return false;
    const lastMod = new Date(fileStatus.last_modified).getTime();
    if (isNaN(lastMod)) return false;
    const diffMin = (now.getTime() - lastMod) / (1000 * 60);
    return diffMin > 30;
  }, [fileStatus, now]);

  const renderWarning = () => {
    if (!isDataOutdated) return null;
    return (
      <div className="bg-gradient-to-r from-red-600 via-rose-600 to-red-600 border border-red-500 text-white p-3 rounded-lg flex items-center justify-center gap-3 animate-pulse shadow-md">
        <AlertTriangle className="w-5 h-5 text-white shrink-0 animate-bounce" />
        <div className="text-xs md:text-sm text-center font-medium">
          <strong>Внимание!</strong> Файл не сохранялся более 30 минут. Отображаемые данные могут
          быть неверными! (Последнее сохранение: {formatLastModified(fileStatus?.last_modified)}).
          Настройте сохранение файла либо выберите другую книгу учёта.
        </div>
      </div>
    );
  };

  const hangerMetaByNumber = useMemo(
    () => mergeHangerMeta(data?.products ?? [], matchedEvents ?? []),
    [data?.products, matchedEvents],
  );

  // Выгрузка: события линии, а в режиме симуляции — подвесы, сошедшие с линии по прогону.
  const unloadRows = useMemo<HangerData[]>(() => {
    if (stressRows) return stressRows;
    if (testMode) return testMode === "sim" ? run.unloaded : [];

    return (matchedEvents ?? []).map((event) => ({
      number: String(event.hanger),
      date: event.exit_date,
      time: event.exit_time,
      client: event.client,
      profile: event.profile,
      profiles_info: event.profiles_info,
      color: event.color,
      lamels_qty: event.lamels_qty,
      kpz_number: event.kpz_number,
      material_type: event.material_type,
      entry_date: event.entry_date,
      entry_time: event.entry_time,
      exit_date: event.exit_date,
      exit_time: event.exit_time,
      current_bath: event.current_bath,
      bath_entry_time: event.bath_entry_time,
      bath_processing_time: event.bath_processing_time,
      time_warning: event.time_warning,
      time_warning_code: event.time_warning_code,
      is_defect: event.is_defect,
    }));
  }, [stressRows, testMode, run.unloaded, matchedEvents]);

  const leaveTestMode = () => {
    setTestMode(null);
    setTestRows([]);
    setTestError(null);
    prevSimLoadingKeyRef.current = "";
    prevSimUnloadKeyRef.current = "";
  };

  const handleToggleLast100 = () => {
    // Тестовые режимы не смешиваются с «последними 100»
    if (testMode) leaveTestMode();

    if (isLast100Mode) {
      // Turn OFF: Restore previous filters
      if (preLast100Filters) {
        setFilters(preLast100Filters);
      }
      setIsLast100Mode(false);
      setPreLast100Filters(null);
    } else {
      // Turn ON: Save current filters and apply "Last 100"
      setPreLast100Filters(filters);
      setFilters({
        ...defaultFilters,
        showLoading: true,
        loadingLimit: 100,
      });
      setIsLast100Mode(true);
    }
  };

  const loadTestRows = async (mode: TestMode) => {
    // Turn off "Last 100" if active
    if (isLast100Mode) {
      setIsLast100Mode(false);
      if (preLast100Filters) setFilters(preLast100Filters);
    }

    setTestError(null);

    // «Все цвета» показывает справочник: если он ещё не пришёл или упал,
    // витрине нечего показывать, и это не ошибка каталога.
    if (mode === "colors" && colors.length === 0) {
      setTestRows([]);
      setTestMode(null);
      setTestError("Справочник цветов не загрузился — витрина недоступна");
      return;
    }

    try {
      const profiles = await catalogApi.getAll(1000);

      const rows = buildTestRows(profiles, mode, colors);
      if (rows.length === 0) {
        setTestRows([]);
        setTestMode(null);
        setTestError("В каталоге нет профилей — витрине нечего показывать");
        return;
      }

      setTestRows(rows);
      setTestMode(mode);
    } catch (e) {
      console.error("Error loading catalog for test mode:", e);
      setTestRows([]);
      setTestMode(null);
      setTestError("Каталог не загрузился — витрина недоступна");
    }
  };

  const handleToggleTestMode = async (mode: TestMode) => {
    if (testMode === mode) {
      leaveTestMode();
      return;
    }
    await loadTestRows(mode);
  };

  // Track file changes and auto-refresh
  useEffect(() => {
    if (testMode) return;
    if (fileStatus?.last_modified) {
      const newModified = fileStatus.last_modified;
      if (lastModifiedRef.current && lastModifiedRef.current !== newModified) {
        // File was modified - refetch data
        refetchRecentAll();
        refetch().then((result) => {
          const newData = result.data?.products ?? [];
          const prevData = prevDataRef.current;

          // Deep compare function for rows
          const rowsEqual = (r1: HangerData, r2: HangerData): boolean => {
            return (
              r1.number === r2.number &&
              r1.date === r2.date &&
              r1.time === r2.time &&
              r1.profile === r2.profile &&
              r1.color === r2.color &&
              r1.client === r2.client &&
              r1.kpz_number === r2.kpz_number &&
              r1.material_type === r2.material_type &&
              r1.lamels_qty === r2.lamels_qty
            );
          };

          // Check if there are actual changes in rows
          const hasActualChanges =
            newData.length !== prevData.length ||
            newData.some((newRow, idx) => {
              const prevRow = prevData[idx];
              return !prevRow || !rowsEqual(newRow, prevRow);
            });

          if (hasActualChanges) {
            // Show blue highlight only if there are actual changes
            setHasNewRows(true);
            returnDashboardToTop();
            prevDataRef.current = newData;
            // Auto-hide highlight after 3 seconds
            setTimeout(() => setHasNewRows(false), 3000);
          }
        });
      }
      lastModifiedRef.current = newModified;
    }
  }, [fileStatus?.last_modified, refetch, returnDashboardToTop]);

  // Track unload events changes
  useEffect(() => {
    if (testMode) return;
    if (matchedEvents && matchedEvents.length > 0) {
      const prevUnloadData = prevUnloadDataRef.current;

      // Deep compare function for unload events
      const eventsEqual = (e1: any, e2: any): boolean => {
        return (
          e1.hanger === e2.hanger &&
          e1.exit_date === e2.exit_date &&
          e1.exit_time === e2.exit_time &&
          e1.entry_date === e2.entry_date &&
          e1.entry_time === e2.entry_time &&
          e1.profile === e2.profile &&
          e1.color === e2.color &&
          e1.client === e2.client
        );
      };

      // Check if there are actual changes
      const hasActualChanges =
        matchedEvents.length !== prevUnloadData.length ||
        matchedEvents.some((newEvent, idx) => {
          const prevEvent = prevUnloadData[idx];
          return !prevEvent || !eventsEqual(newEvent, prevEvent);
        });

      if (hasActualChanges) {
        setHasNewUnloadEvents(true);
        prevUnloadDataRef.current = matchedEvents;
        // Auto-hide highlight after 3 seconds
        setTimeout(() => setHasNewUnloadEvents(false), 3000);
      }
    }
  }, [matchedEvents]);

  // Очередь загрузки в режиме симуляции: окно фильтра, а не весь круг прогона.
  const simLoadingRows = useMemo(
    () => (testMode === "sim" ? waitingRows(run, filters.loadingLimit) : []),
    [testMode, run, filters.loadingLimit],
  );

  // Таблица загрузки: в симуляции — окно очереди прогона, в «Все профили» и
  // «Все цвета» — весь круг витрины. Потолок «Загрузка» к витрине не
  // относится: назначение этих кнопок — показать всё, иначе половина
  // справочника не попадает на экран.
  const loadingRows = useMemo(() => {
    if (stressRows) return stressRows;
    if (testMode === "sim") return simLoadingRows;
    if (testMode) return testRows;
    return data?.products ?? [];
  }, [stressRows, testMode, simLoadingRows, testRows, data?.products]);

  const onLineRows = useMemo(() => run.line.map((hanger) => hanger.row), [run]);

  // Боковая очередь — общий список подвесов, как последние строки книги учёта:
  // сверху очередь загрузки, ниже кто стоит на ваннах, ниже кто уже сошёл.
  const sidebarRows = useMemo(() => {
    if (!testMode) return recentAllData?.products;
    if (testMode !== "sim") return [];
    // Очередь загрузки в боковой очереди — без времени: на живой линии прочерк
    // значит «ещё не встал», и витрина показывает то же. В таблице загрузки
    // время остаётся — там витринные строки доигрывают роль строк книги.
    const queued = simLoadingRows.map((row) => ({ ...row, time: "" }));
    return [...queued, ...onLineRows, ...run.unloaded]
      .sort((a, b) => Number(b.number) - Number(a.number))
      .slice(0, SIDEBAR_ROW_LIMIT);
  }, [testMode, simLoadingRows, onLineRows, run.unloaded, recentAllData?.products]);

  // Плашки «Обновление» в режиме симуляции реагируют на прогон, а не на файл Excel.
  // Ключи — состав строк: эффект перезапускается только когда состав действительно
  // изменился, иначе гашение плашки каждый тик сбрасывалось бы.
  // Гашение короче боевого: строка в симуляции приходит каждые 5 секунд, и
  // полутора секунд хватает, чтобы плашка мигнула и не горела постоянно.
  const SIM_BLINK_MS = 1500;
  const simLoadingKey = simLoadingRows.map((row) => row.number).join(",");
  const simUnloadKey = run.unloaded.map((row) => row.number).join(",");

  useEffect(() => {
    if (testMode !== "sim" || simLoadingKey === prevSimLoadingKeyRef.current) return;
    prevSimLoadingKeyRef.current = simLoadingKey;

    setHasNewRows(true);
    returnDashboardToTop();
    setTimeout(() => setHasNewRows(false), SIM_BLINK_MS);
  }, [testMode, simLoadingKey, returnDashboardToTop]);

  useEffect(() => {
    if (testMode !== "sim" || simUnloadKey === prevSimUnloadKeyRef.current) return;
    prevSimUnloadKeyRef.current = simUnloadKey;

    setHasNewUnloadEvents(true);
    setTimeout(() => setHasNewUnloadEvents(false), SIM_BLINK_MS);
  }, [testMode, simUnloadKey]);

  // ESC обработчик удален - не закрываем окно по ESC, чтобы работники не могли случайно закрыть киоск

  // Автоматический псевдо-фуллскрин для киоска при загрузке
  useEffect(() => {
    // Проверяем, запущен ли дашборд в окне pywebview (наш киоск)
    // или размеры окна совпадают с экраном
    const isKioskMode =
      (window as any).pywebview ||
      (window.innerHeight === screen.height && window.innerWidth === screen.width);

    if (isKioskMode && !isFullscreen) {
      // Автоматически включаем псевдо-фуллскрин
      setIsFullscreen(true);
    }
  }, []);

  useEffect(() => {
    saveFilters(filters);
  }, [filters]);

  // Автовозврат в fullscreen через 30 секунд
  useEffect(() => {
    // Очищаем предыдущие таймеры
    if (autoReturnTimerRef.current) {
      clearTimeout(autoReturnTimerRef.current);
      autoReturnTimerRef.current = null;
    }
    if (countdownIntervalRef.current) {
      clearInterval(countdownIntervalRef.current);
      countdownIntervalRef.current = null;
    }

    // Если вышли из fullscreen, запускаем таймер
    if (!isFullscreen) {
      setAutoReturnCountdown(30);

      // Обратный отсчет каждую секунду
      countdownIntervalRef.current = setInterval(() => {
        setAutoReturnCountdown((prev) => {
          if (prev === null || prev <= 1) return null;
          return prev - 1;
        });
      }, 1000);

      // Автовозврат через 30 секунд
      autoReturnTimerRef.current = setTimeout(() => {
        setIsFullscreen(true);
        setAutoReturnCountdown(null);
      }, 30000);
    } else {
      setAutoReturnCountdown(null);
    }

    // Cleanup
    return () => {
      if (autoReturnTimerRef.current) {
        clearTimeout(autoReturnTimerRef.current);
      }
      if (countdownIntervalRef.current) {
        clearInterval(countdownIntervalRef.current);
      }
    };
  }, [isFullscreen, setIsFullscreen]);

  const handleCancelAutoReturn = useCallback(() => {
    if (autoReturnTimerRef.current) {
      clearTimeout(autoReturnTimerRef.current);
      autoReturnTimerRef.current = null;
    }
    if (countdownIntervalRef.current) {
      clearInterval(countdownIntervalRef.current);
      countdownIntervalRef.current = null;
    }
    setAutoReturnCountdown(null);
  }, []);

  // Псевдо-фуллскрин: просто переключаем состояние React без браузерного fullscreen API
  const toggleFullscreen = useCallback(() => {
    setIsFullscreen(!isFullscreen);
  }, [isFullscreen, setIsFullscreen]);

  // Обработчик применения фильтров - сбрасывает таймер автовозврата
  const handleApplyFilters = useCallback(() => {
    // Сбрасываем таймер
    handleCancelAutoReturn();

    // Применяем фильтры
    refetch();
    refetchRecentAll();
  }, [refetch, refetchRecentAll, handleCancelAutoReturn]);

  const handlePhotoClick = useCallback((url: string, name: string) => {
    setPhotoModal({ url, name });
  }, []);

  return (
    <div className={`${isFullscreen ? "p-0" : "container mx-auto p-6 space-y-4"}`}>
      {/* Header */}
      {!isFullscreen && (
        <div className="flex items-center justify-between">
          <h1 className="text-2xl font-bold">📊 Учет КПЗ - Подвесы</h1>
          <div className="flex items-center gap-4">
            <Badge variant="secondary">Всего: {data?.total_all ?? "—"}</Badge>
            <Badge variant="outline">Показано: {data?.total ?? "—"}</Badge>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                refetch();
                refetchRecentAll();
              }}
              disabled={isFetching || isRecentAllFetching}
            >
              <RefreshCw
                className={`w-4 h-4 mr-2 ${isFetching || isRecentAllFetching ? "animate-spin" : ""}`}
              />
              Обновить
            </Button>
            <Button variant="outline" size="sm" onClick={toggleFullscreen}>
              {isFullscreen ? (
                <Minimize2 className="w-4 h-4 mr-1" />
              ) : (
                <Maximize2 className="w-4 h-4 mr-1" />
              )}
              {isFullscreen ? "Свернуть" : "На весь экран"}
            </Button>
          </div>
        </div>
      )}

      {isFullscreen && (
        <div className="fixed top-2 right-2 z-50">
          <Button variant="secondary" size="sm" onClick={toggleFullscreen}>
            <X className="w-4 h-4 mr-1" /> Выход
          </Button>
        </div>
      )}

      {/* Уведомление об автовозврате в fullscreen */}
      {!isFullscreen && autoReturnCountdown !== null && (
        <div className="fixed top-4 left-1/2 transform -translate-x-1/2 z-50">
          <Card className="bg-orange-500 border-orange-600 shadow-lg relative pr-10">
            <CardContent className="py-3 pl-6 pr-2">
              <div className="flex items-center gap-3 text-white">
                <div className="text-2xl font-bold">{autoReturnCountdown}</div>
                <div className="text-sm">
                  <div className="font-semibold">Автовозврат в полноэкранный режим</div>
                  <div className="text-xs opacity-90">Нажмите "Применить" чтобы остаться</div>
                </div>
              </div>
            </CardContent>
            <button
              onClick={handleCancelAutoReturn}
              className="absolute top-1/2 right-3 transform -translate-y-1/2 text-white/80 hover:text-white transition-colors"
              aria-label="Закрыть"
            >
              <X className="w-5 h-5" />
            </button>
          </Card>
        </div>
      )}

      {!isFullscreen && <StatusBar onOpenPathModal={openPathModal} />}

      {!isFullscreen && (
        <FiltersPanel
          filters={filters}
          onChange={setFilters}
          onApply={handleApplyFilters}
          onReset={() => setFilters(defaultFilters)}
          onToggleLast100={handleToggleLast100}
          isLast100Mode={isLast100Mode}
          onToggleTestMode={handleToggleTestMode}
          testMode={testMode}
          testError={testError}
        />
      )}

      <div
        className={`grid ${isFullscreen ? "grid-cols-5" : "grid-cols-1 xl:grid-cols-5"} gap-4 items-start relative`}
      >
        <div className={`${isFullscreen ? "col-span-4 space-y-4" : "xl:col-span-4 space-y-4"}`}>
          {filters.showLoading && (
            <div className="flex flex-col gap-0">
              {renderWarning()}
              <Card
                className={`border-8 relative ${testMode && testMode !== "sim" ? TEST_FRAME : "border-blue-500"}`}
              >
                {testMode === "sim" && (
                  <span className="absolute -top-3 right-3 z-50 rounded-full bg-purple-600 px-3 py-0.5 text-xs font-bold text-white shadow">
                    СИМУЛЯЦИЯ
                  </span>
                )}
                {stressRows && <StressBadge count={stressRows.length} />}
                {hasNewRows && testMode !== "catalog" && testMode !== "colors" && (
                  <div className="absolute inset-0 bg-blue-500 z-50 rounded-md flex items-center justify-center">
                    <span className="text-white text-3xl font-bold">Обновление</span>
                  </div>
                )}
                <CardContent className="p-0">
                  {stressPending ? (
                    <TableSkeleton />
                  ) : isLoading && !testMode ? (
                    <TableSkeleton />
                  ) : loadingRows?.length ? (
                    <DataTable
                      data={loadingRows}
                      colors={colors}
                      onPhotoClick={handlePhotoClick}
                      isFullscreen={isFullscreen}
                      ariaLabel="Очередь загрузки"
                      markShortPhotos={Boolean(stressRows)}
                      scrollRef={loadingTableScrollRef}
                    />
                  ) : (
                    <div className="flex flex-col items-center justify-center py-8 text-center">
                      <Inbox className="w-8 h-8 text-muted-foreground/30 mb-2" />
                      <span className="text-sm text-muted-foreground">Очередь загрузки пуста</span>
                    </div>
                  )}
                </CardContent>
              </Card>
            </div>
          )}

          {filters.showRealtime && (
            <>
              {console.log("[Dashboard] matchedEvents:", matchedEvents)}
              {matchedEvents && matchedEvents.length > 0 && (
                <>
                  {console.log("[Dashboard] First event:", matchedEvents[0])}
                  {console.log("[Dashboard] Rendering table with", matchedEvents.length, "events")}
                </>
              )}

              {/* Forecast Row - Outside the green border */}
              {filters.showForecast && (
                <BathForecast
                  colors={colors}
                  hangerMetaByNumber={hangerMetaByNumber}
                  testRun={testMode ? (testMode === "sim" ? run : EMPTY_RUN) : undefined}
                />
              )}

              <div className="flex flex-col gap-0">
                {renderWarning()}
                <Card
                  className={`border-8 relative ${testMode && testMode !== "sim" ? TEST_FRAME : "border-green-500"}`}
                >
                  {testMode === "sim" && (
                    <span className="absolute -top-3 right-3 z-50 rounded-full bg-purple-600 px-3 py-0.5 text-xs font-bold text-white shadow">
                      СИМУЛЯЦИЯ
                    </span>
                  )}
                  {stressRows && <StressBadge count={stressRows.length} />}
                  {hasNewUnloadEvents && testMode !== "catalog" && testMode !== "colors" && (
                    <div className="absolute inset-0 bg-green-500 z-50 rounded-md flex items-center justify-center">
                      <span className="text-white text-3xl font-bold">Обновление</span>
                    </div>
                  )}
                  <CardContent className="p-0">
                    {stressPending ? (
                      <TableSkeleton />
                    ) : unloadRows.length > 0 ? (
                      <DataTable
                        data={unloadRows}
                        colors={colors}
                        onPhotoClick={handlePhotoClick}
                        isFullscreen={isFullscreen}
                        showEntryExit
                        ariaLabel="Выгрузка"
                        markShortPhotos={Boolean(stressRows)}
                        scrollRef={unloadTableScrollRef}
                      />
                    ) : (
                      <div className="flex flex-col items-center justify-center py-8 text-center">
                        <Inbox className="w-8 h-8 text-muted-foreground/30 mb-2" />
                        <span className="text-sm text-muted-foreground">Нет событий выгрузки</span>
                      </div>
                    )}
                  </CardContent>
                </Card>
              </div>
            </>
          )}
        </div>

        <div className={`${isFullscreen ? "col-span-1" : "xl:col-span-1"} w-full`}>
          <SidebarQueueTable
            data={sidebarRows}
            colors={colors}
            isLoading={testMode ? false : isLoadingAll}
            isFullscreen={isFullscreen}
            scrollRef={sidebarScrollRef}
          />
        </div>
      </div>

      <PhotoModal
        open={!!photoModal}
        onClose={() => setPhotoModal(null)}
        photoUrl={photoModal?.url || null}
        profileName={photoModal?.name || ""}
      />

      <Dialog
        open={isPathModalOpen}
        onOpenChange={(open) => {
          if (!open) {
            setIsPathModalOpen(false);
            setMainPathInput("");
            setReservePathInput("");
            setPathError(null);
          }
        }}
      >
        <DialogContent className="max-h-[92dvh] max-w-2xl gap-0 overflow-x-hidden overflow-y-auto border-border bg-background p-0 text-foreground shadow-2xl">
          <DialogHeader className="min-w-0 space-y-1.5 px-6 pb-3 pt-6">
            <DialogTitle className="flex items-center gap-2 text-xl font-bold text-emerald-600">
              <FileSpreadsheet className="h-5 w-5" />
              Книги учёта
            </DialogTitle>
            <DialogDescription className="text-xs text-muted-foreground">
              Две книги: основная и запасная. Нажмите на путь, чтобы изменить его на месте.
            </DialogDescription>
          </DialogHeader>

          <div className="min-w-0 px-6">
            <div className="space-y-1 rounded-md border bg-muted/40 px-3 py-2 text-[11px]">
              <div>
                <span className="text-muted-foreground">Читается сейчас: </span>
                <span className="font-medium text-slate-800 dark:text-slate-200">
                  {!fileStatus?.reserve_file_path
                    ? "только основная"
                    : fileStatus.role === "reserve"
                      ? "запасная"
                      : fileStatus.role === "main"
                        ? "основная"
                        : "не определена"}
                </span>
              </div>
              {fileStatus?.standby_reason && (
                <div className="text-muted-foreground">Почему: {fileStatus.standby_reason}</div>
              )}
              <div className="grid gap-1 pt-0.5 sm:grid-cols-2">
                <BookStat
                  label="Основная"
                  rows={fileStatus?.main_rows}
                  growth={fileStatus?.main_last_growth}
                  present={fileStatus?.main_present}
                />
                {fileStatus?.reserve_file_path ? (
                  <BookStat
                    label="Запасная"
                    rows={fileStatus?.reserve_rows}
                    growth={fileStatus?.reserve_last_growth}
                    present={fileStatus?.reserve_present}
                  />
                ) : (
                  <div className="flex items-baseline gap-1.5">
                    <span className="font-medium text-slate-700 dark:text-slate-200">
                      Запасная:
                    </span>
                    <span className="text-muted-foreground">не задана</span>
                  </div>
                )}
              </div>
              {fileStatus?.observed_since && (
                <div className="text-muted-foreground">
                  Наблюдение с {formatLocalized(fileStatus.observed_since)}
                </div>
              )}
            </div>
          </div>

          <div className="grid min-w-0 gap-3 px-6 py-4 md:grid-cols-2">
            <section className="min-w-0 rounded-lg border border-emerald-500/50 p-3">
              <div className="mb-2 flex items-center gap-2 text-xs font-semibold text-slate-800 dark:text-slate-200">
                <span className="h-2 w-2 rounded-full bg-emerald-500" />
                Основная книга
              </div>
              <ClickableBookPath
                value={mainPathInput}
                onChange={setMainPathInput}
                tone="main"
                placeholder="Нажмите, чтобы указать основную книгу"
              />
              <RecentPathChips
                paths={recentBookPaths.filter((item) => item.path !== reservePathInput.trim())}
                active={mainPathInput}
                tone="main"
                onPick={setMainPathInput}
              />
              <p className="mt-2 text-[10px] text-muted-foreground">
                Без основной книги сохранить нельзя.
              </p>
            </section>

            <section className="min-w-0 rounded-lg border border-amber-500/50 p-3">
              <div className="mb-2 flex items-center gap-2 text-xs font-semibold text-slate-800 dark:text-slate-200">
                <span className="h-2 w-2 rounded-full bg-amber-500" />
                Запасная книга
              </div>
              <ClickableBookPath
                value={reservePathInput}
                onChange={setReservePathInput}
                tone="reserve"
                placeholder="Пусто — режим выключен"
              />
              <RecentPathChips
                paths={recentBookPaths.filter((item) => item.path !== mainPathInput.trim())}
                active={reservePathInput}
                tone="reserve"
                onPick={setReservePathInput}
              />
              <p className="mt-2 text-[10px] text-muted-foreground">
                Пустое поле выключает режим. Система перейдёт на запасную, если основная перестанет
                пополняться.
              </p>
            </section>
          </div>

          {pathError && (
            <div className="mx-6 flex min-w-0 items-start gap-2 rounded border border-red-300 bg-red-50 px-2 py-1.5 text-[11px] text-red-700 dark:border-red-500/40 dark:bg-red-500/10 dark:text-red-300">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span className="break-all">{pathError}</span>
            </div>
          )}

          <div className="mt-3 flex min-w-0 items-center justify-end gap-3 border-t px-6 py-3">
            <span className="mr-auto min-w-0 flex-1 truncate text-[11px] text-muted-foreground">
              {reservePathInput.trim()
                ? `запасная: ${pathHint(reservePathInput.trim())}`
                : "режим запасной выключен"}
            </span>
            <div className="flex shrink-0 items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setIsPathModalOpen(false);
                  setMainPathInput("");
                  setReservePathInput("");
                  setPathError(null);
                }}
                className="h-9 text-xs"
              >
                <X className="mr-1 h-4 w-4" /> Отмена
              </Button>
              <Button
                onClick={applyBookPaths}
                disabled={isFetching || !mainPathInput.trim()}
                className="h-9 bg-emerald-600 px-5 text-sm font-semibold text-white hover:bg-emerald-700"
              >
                Сохранить
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Фиксированные часы в правом нижнем углу */}
      <div className="fixed bottom-4 right-4 z-50 bg-background/95 dark:bg-slate-900/95 backdrop-blur-sm border border-slate-200 dark:border-slate-800 rounded-lg px-4 py-2 shadow-lg flex items-center gap-2">
        <Clock className="w-5 h-5 text-slate-500" />
        <span className="font-mono text-2xl font-bold text-foreground tracking-wider">
          <ClockInline />
        </span>
      </div>
    </div>
  );
}
