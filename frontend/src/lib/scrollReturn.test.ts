import { describe, expect, it, vi } from "vitest";
import { scrollSurfacesToTop, type ScrollSurface } from "./scrollReturn";

describe("scrollSurfacesToTop", () => {
  it("возвращает наверх каждую область прокрутки: страницу, таблицы и очередь", () => {
    const calls: ScrollToOptions[] = [];
    const surface = () => ({
      scrollTop: 240,
      scrollLeft: 12,
      scrollTo: (options: ScrollToOptions) => calls.push(options),
    });
    const page = surface();
    const loading = surface();
    const unloading = surface();
    const sidebar = surface();

    scrollSurfacesToTop([page, loading, unloading, sidebar]);

    for (const item of [page, loading, unloading, sidebar]) {
      expect(item.scrollTop).toBe(0);
      expect(item.scrollLeft).toBe(0);
    }
    expect(calls).toEqual([
      { top: 0, left: 0 },
      { top: 0, left: 0 },
      { top: 0, left: 0 },
      { top: 0, left: 0 },
    ]);
  });

  it("элемент без scrollTo всё равно прокручивается через scrollTop", () => {
    // WebView2 киоска может не понимать объект опций в scrollTo — прямое
    // присваивание scrollTop обязано сбросить прокрутку само по себе.
    const table: ScrollSurface = { scrollTop: 180, scrollLeft: 0 };

    scrollSurfacesToTop([table]);

    expect(table.scrollTop).toBe(0);
  });

  it("пропускает отсутствующие области: скрытая таблица или пустая очередь", () => {
    const surface = vi.fn<(options: ScrollToOptions) => void>();

    expect(() => scrollSurfacesToTop([null, { scrollTo: surface }, undefined])).not.toThrow();
    expect(surface).toHaveBeenCalledTimes(1);
    expect(surface).toHaveBeenCalledWith({ top: 0, left: 0 });
  });
});
