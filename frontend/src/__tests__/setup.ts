import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach, vi } from "vitest";

class NoopObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

// Browser APIs the app uses and jsdom does not have
beforeEach(() => {
  vi.stubGlobal("ResizeObserver", NoopObserver);
  vi.stubGlobal("IntersectionObserver", NoopObserver);
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
  }));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
  window.history.replaceState({}, "", "/");
});
