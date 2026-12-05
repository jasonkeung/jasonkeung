import { useLayoutEffect, useState } from 'react';

const themeKey = 'personal-agent-theme';
const themeColors = { light: '#F9F4EC', dark: '#02020A', jaycee: '#FCEEF6' };

export type Theme = keyof typeof themeColors;

export function isTheme(value: unknown): value is Theme {
  return typeof value === 'string' && Object.hasOwn(themeColors, value);
}

function readTheme(): Theme {
  try {
    const saved = localStorage.getItem(themeKey);
    if (isTheme(saved)) return saved;
  } catch {
    // Theme changes still work when browser privacy settings block storage.
  }
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function useTheme() {
  const [theme, setTheme] = useState(readTheme);

  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', themeColors[theme]);
  }, [theme]);

  function changeTheme(next: Theme) {
    setTheme(next);
    try {
      localStorage.setItem(themeKey, next);
    } catch {
      // The current selection remains active for this session.
    }
  }

  return [theme, changeTheme] as const;
}
