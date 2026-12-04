export function themeEngineEnabled(): boolean {
  return import.meta.env.VITE_THEME_ENGINE !== "off";
}
