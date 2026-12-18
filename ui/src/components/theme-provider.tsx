import * as React from "react"
import { THEMES, ThemeProviderContext, type Theme } from "@/contexts/theme-context"

type ThemeProviderProps = {
  children: React.ReactNode
  defaultTheme?: Theme
  storageKey?: string
}

const THEME_CLASSES = ["light", "dark", "gruvbox"]

export function ThemeProvider({
  children,
  defaultTheme = "system",
  storageKey = "labnexus-theme",
  ...props
}: ThemeProviderProps) {
  const [theme, setTheme] = React.useState<Theme>(() => {
    const stored = localStorage.getItem(storageKey)
    // Migrate old "auto" value from previous ThemeContext
    if (stored === "auto") {
      localStorage.setItem(storageKey, "system")
      return "system"
    }
    return THEMES.includes(stored as Theme) ? (stored as Theme) : defaultTheme
  })

  React.useEffect(() => {
    const root = window.document.documentElement
    root.classList.remove(...THEME_CLASSES)

    if (theme === "system") {
      const apply = () => {
        root.classList.remove(...THEME_CLASSES)
        root.classList.add(
          window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light",
        )
      }
      apply()
      // Follow the OS while "system" is selected.
      const mq = window.matchMedia("(prefers-color-scheme: dark)")
      mq.addEventListener("change", apply)
      return () => mq.removeEventListener("change", apply)
    }

    // gruvbox is a dark theme: it carries `.dark` too, so every `dark:`
    // variant fires, and `.gruvbox` re-tints the tokens on top.
    root.classList.add(...(theme === "gruvbox" ? ["dark", "gruvbox"] : [theme]))
  }, [theme])

  const setThemeAndPersist = React.useCallback(
    (theme: Theme) => {
      localStorage.setItem(storageKey, theme)
      setTheme(theme)
    },
    [storageKey],
  )

  const value = React.useMemo(
    () => ({ theme, setTheme: setThemeAndPersist }),
    [theme, setThemeAndPersist],
  )

  return (
    <ThemeProviderContext.Provider {...props} value={value}>
      {children}
    </ThemeProviderContext.Provider>
  )
}
