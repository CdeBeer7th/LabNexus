import * as React from "react"
import { Flame, Moon, Sun } from "lucide-react"

import { Button } from "@/components/ui/button"
import { useTheme } from "@/hooks/use-theme"
import { useCircularTransition, nextTheme } from "@/hooks/use-circular-transition"
import "./theme-customizer/circular-transition.css"

interface ModeToggleProps {
  variant?: "outline" | "ghost" | "default"
}

const LABELS = { light: "light", dark: "dark", gruvbox: "gruvbox" } as const

/**
 * Cycles light → dark → gruvbox → light. Under "system" the first click
 * lands on whichever of light/dark the OS is not showing. The Appearance
 * settings page offers the same choices as a list, plus "follow system".
 */
export function ModeToggle({ variant = "outline" }: ModeToggleProps) {
  const { theme } = useTheme()
  const { toggleTheme } = useCircularTransition()

  const [systemDark, setSystemDark] = React.useState(false)
  React.useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)")
    const update = () => setSystemDark(mq.matches)
    update()
    mq.addEventListener("change", update)
    return () => mq.removeEventListener("change", update)
  }, [])

  const next = nextTheme(theme, systemDark)
  const Icon = theme === "gruvbox" ? Flame : theme === "dark" || (theme === "system" && systemDark) ? Moon : Sun

  return (
    <Button
      variant={variant}
      size="icon"
      onClick={toggleTheme}
      title={`Switch to ${LABELS[next]} mode`}
      className="mode-toggle-button relative cursor-pointer overflow-hidden"
    >
      <Icon className="size-[1.1rem] transition-transform duration-300" />
      <span className="sr-only">Switch to {LABELS[next]} mode</span>
    </Button>
  )
}
