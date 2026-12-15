// Автовозврат областей прокрутки дашборда наверх при появлении новых строк.

/**
 * Минимальная поверхность прокрутки: окно или элемент. Элементу scrollTop
 * присваивается напрямую (это работает и в старых WebView2), окну — scrollTo.
 */
export interface ScrollSurface {
  scrollTop?: number;
  scrollLeft?: number;
  scrollTo?(options: ScrollToOptions): void;
}

/**
 * Вернуть наверх все области прокрутки дашборда. В полноэкранном режиме
 * страница, таблицы и боковая очередь прокручиваются независимо, поэтому
 * сбрасываются все сразу, а отсутствующие (скрытая таблица, пустая очередь)
 * пропускаются.
 */
export function scrollSurfacesToTop(
  surfaces: ReadonlyArray<ScrollSurface | null | undefined>,
): void {
  for (const surface of surfaces) {
    if (!surface) continue;
    // Прямое присваивание — основной путь для элементов: scrollTo с объектом
    // опций поддерживается не везде и молча оставляет позицию на месте.
    if (typeof surface.scrollTop === "number") surface.scrollTop = 0;
    if (typeof surface.scrollLeft === "number") surface.scrollLeft = 0;
    surface.scrollTo?.({ top: 0, left: 0 });
  }
}
