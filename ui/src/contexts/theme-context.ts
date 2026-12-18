import * as React from "react"

/**
 * `dark` is the achromatic true-dark mode, `gruvbox` the warm dark mode from
 * the Notebook design; `system` follows the OS between `light` and `dark`.
 */
export type Theme = "dark" | "light" | "gruvbox" | "system"

export const THEMES: readonly Theme[] = ["light", "dark", "gruvbox", "system"]

/** Both dark variants paint on a dark ground and take the `dark:` styles. */
export const isDarkTheme = (theme: Theme): boolean =>
  theme === "dark" || theme === "gruvbox"

export type ThemeProviderState = {
  theme: Theme
  setTheme: (theme: Theme) => void
}

const initialState: ThemeProviderState = {
  theme: "system",
  setTheme: () => null,
}

export const ThemeProviderContext = React.createContext<ThemeProviderState>(initialState)
