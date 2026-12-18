import { useRef, useCallback } from "react"
import { useTheme } from "@/hooks/use-theme"
import type { Theme } from "@/contexts/theme-context"

interface CircularTransitionHook {
  startTransition: (coords: { x: number; y: number }, callback: () => void) => void
  toggleTheme: (event: React.MouseEvent) => void
  isTransitioning: () => boolean
}

/** The theme the header toggle moves to: light → dark → gruvbox → light. */
export function nextTheme(theme: Theme, systemDark: boolean): "light" | "dark" | "gruvbox" {
  switch (theme) {
    case "light":
      return "dark"
    case "dark":
      return "gruvbox"
    case "gruvbox":
      return "light"
    default:
      return systemDark ? "light" : "dark"
  }
}

export function useCircularTransition(): CircularTransitionHook {
  const { theme, setTheme } = useTheme()
  const isTransitioningRef = useRef(false)

  const startTransition = useCallback((coords: { x: number; y: number }, callback: () => void) => {
    if (isTransitioningRef.current) return

    isTransitioningRef.current = true

    const x = (coords.x / window.innerWidth) * 100
    const y = (coords.y / window.innerHeight) * 100

    document.documentElement.style.setProperty('--x', `${x}%`)
    document.documentElement.style.setProperty('--y', `${y}%`)

    if ('startViewTransition' in document) {
      const transition = (document as Document & { startViewTransition: (callback: () => void) => { finished: Promise<void> } }).startViewTransition(() => {
        callback()
      })

      transition.finished.finally(() => {
        isTransitioningRef.current = false
      })
    } else {
      callback()
      setTimeout(() => {
        isTransitioningRef.current = false
      }, 400)
    }
  }, [])

  const toggleTheme = useCallback((event: React.MouseEvent) => {
    const coords = {
      x: event.clientX,
      y: event.clientY
    }

    const systemDark = window.matchMedia("(prefers-color-scheme: dark)").matches
    startTransition(coords, () => {
      setTheme(nextTheme(theme, systemDark))
    })
  }, [theme, setTheme, startTransition])

  const isTransitioning = useCallback(() => {
    return isTransitioningRef.current
  }, [])

  return {
    startTransition,
    toggleTheme,
    isTransitioning
  }
}
