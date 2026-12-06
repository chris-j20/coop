export const defaultTint = "#f97316"
export const tintPresets = [["Orange", defaultTint], ["Green", "#b7d70e"], ["White", "#ffffff"]]
const storageKey = "coop:primary-tint"
const isTint = (color) => typeof color === "string" && /^#[0-9a-f]{6}$/i.test(color)

export function readTint() {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey))
    if (isTint(saved?.color)) return { color: saved.color.toLowerCase(), followInbox: saved.followInbox === true }
  } catch {}
  return { color: defaultTint, followInbox: false }
}

export function saveTint(preference) {
  try { localStorage.setItem(storageKey, JSON.stringify(preference)) } catch {}
}

export function tintContrast(color) {
  const [red, green, blue] = color.slice(1).match(/../g).map((pair) => {
    const channel = parseInt(pair, 16) / 255
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  })
  const luminance = 0.2126 * red + 0.7152 * green + 0.0722 * blue
  return { luminance, foreground: luminance >= 0.179 ? "#000" : "#fff" }
}

export function applyTint({ color, followInbox }, scopeColor) {
  const tint = followInbox && isTint(scopeColor) ? scopeColor : color
  const { foreground } = tintContrast(tint)
  const root = document.documentElement
  root.toggleAttribute("data-orange-tint", tint.toLowerCase() === defaultTint)
  root.style.setProperty("--action-tint", tint)
  root.style.setProperty("--action-tint-foreground", foreground)
}
