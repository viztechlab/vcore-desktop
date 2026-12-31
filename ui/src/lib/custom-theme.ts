export const wallpapers = ['aurora', 'rain', 'stars', 'sakura'] as const;
export const speeds = ['slow', 'normal', 'fast'] as const;

export interface CustomTheme {
  name: string;
  mode: 'dark' | 'light';
  bg: string;
  fg: string;
  accent: string;
  sidebar?: string;
  code?: string;
  bubble?: string;
  glow?: string;
  wallpaper?: typeof wallpapers[number] | 'svg' | 'video' | 'image';
  opacity?: number;
  // SVG source only exists in incoming previews. Saved palettes reference local blobs.
  svg?: string;
  assetId?: string;
  speed?: typeof speeds[number];
}

const hex = (v: unknown): v is string => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v);

// Chat content is untrusted. Never interpret arbitrary CSS, URLs or scripts.
export function parseTheme(input: unknown): CustomTheme | null {
  return parsePalette(input, false);
}

function parsePalette(input: unknown, incoming: boolean): CustomTheme | null {
  if (!input || typeof input !== 'object') return null;
  const { name, mode, bg, fg, accent, sidebar, code, bubble, glow, wallpaper, speed, opacity, assetId, svg } = input as CustomTheme;
  if (typeof name !== 'string' || !name.trim() || name.length > 60 ||
      (mode !== 'dark' && mode !== 'light') || !hex(bg) || !hex(fg) || !hex(accent) ||
      (opacity !== undefined && (!Number.isInteger(opacity) || opacity < 0 || opacity > 100)) ||
      (speed !== undefined && !speeds.includes(speed)) ||
      [sidebar, code, bubble, glow].some(c => c !== undefined && !hex(c))) return null;
  const palette = { name: name.trim(), mode, bg, fg, accent, sidebar, code, bubble, glow, wallpaper, speed, opacity };
  if (wallpaper === 'svg' || wallpaper === 'video' || wallpaper === 'image') {
    if (incoming) {
      if (wallpaper !== 'svg' || assetId !== undefined || typeof svg !== 'string') return null;
      const source = validateSvg(svg);
      return source ? { ...palette, svg: source } : null;
    }
    return typeof assetId === 'string' && /^[a-f0-9-]{36}$/.test(assetId) ? { ...palette, assetId } : null;
  }
  if (svg !== undefined || assetId !== undefined || (wallpaper !== undefined && !wallpapers.includes(wallpaper))) return null;
  return palette;
}

export function decodeTheme(code: string) {
  try {
    const start = code.search(/^\s*<svg[\s>]/m);
    if (start < 0) return parsePalette(JSON.parse(code), true);
    const palette = JSON.parse(code.slice(0, start));
    return parsePalette({ ...palette, wallpaper: 'svg', svg: code.slice(start).trim() }, true);
  } catch { return null; }
}

export function themePatch(theme: CustomTheme, saved: CustomTheme[]) {
  const { mode, name, bg, fg, accent } = theme;
  return {
    themeMode: mode,
    savedThemes: [theme, ...saved.filter(t => t.name !== name || t.mode !== mode)],
    ...(mode === 'dark'
      ? { darkBg: bg, darkFg: fg, darkAccent: accent, darkCustom: theme }
      : { lightBg: bg, lightFg: fg, lightAccent: accent, lightCustom: theme }),
  };
}

// Render only as an isolated image, never insert these nodes into the app DOM.
export function validateSvg(source: string): string | null {
  if (source.length > 262144 || new Blob([source]).size > 262144 ||
      /<!DOCTYPE|<!ENTITY|<\?xml-stylesheet|@import|@font-face|javascript:|data:|\\[0-9a-f]/i.test(source)) return null;
  const doc = new DOMParser().parseFromString(source, 'image/svg+xml');
  const root = doc.documentElement;
  if (root.localName !== 'svg' || root.namespaceURI !== 'http://www.w3.org/2000/svg' ||
      doc.querySelector('parsererror') || !root.hasAttribute('viewBox')) return null;
  const nodes = doc.getElementsByTagName('*');
  if (nodes.length > 4096) return null;
  for (const node of nodes) {
    if (node.namespaceURI !== root.namespaceURI ||
        /^(script|foreignObject|image|feImage|iframe|audio|video|a|object|embed|handler)$/i.test(node.localName)) return null;
    for (const attr of node.attributes) {
      if (/^(on|src|base$)/i.test(attr.localName) ||
          (attr.localName === 'href' && !attr.value.startsWith('#')) ||
          (attr.localName === 'attributeName' && /href|src|style|^on/i.test(attr.value))) return null;
    }
  }
  const xml = new XMLSerializer().serializeToString(root);
  if (/url\s*\(\s*["']?(?!["'#\s])/i.test(xml)) return null;
  return xml;
}
