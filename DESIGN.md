# D512 Design System

**Purpose**: High-precision, high-performance live decision engine for Binance USDT-M Futures release hunting. Dark premium trading dashboard with surgical status colors, minimal ornamentation, and terminal-like precision.

**Theme**: Dark mode only. Deep charcoal background (L 0.1), extreme contrast for extended viewing. No light mode.

**Tone**: Instrumental, urgent, technical. Every pixel serves data clarity and trader actionability. No marketing language, no decorative flourish. Brutalist trading interface.

---

## Palette (OKLCH)

| Token | Light | Dark | Purpose |
| --- | --- | --- | --- |
| Background | 0.99 0 0 | 0.1 0 0 | Page base, extends to viewport |
| Foreground | 0.15 0 0 | 0.96 0 0 | Primary text, high contrast |
| Card | 1.0 0 0 | 0.16 0 0 | Data unit elevation, bordered |
| Border | 0.9 0 0 | 0.25 0 0 | Stroke between sections |
| Primary (Accent) | 0.35 0 0 (light) | 0.85 0.1 244 (purple/blue) | Interactive, hover states, subtle depth |
| Destructive | 0.55 0.22 25 | 0.6 0.19 22 | Errors, warnings, exit signals |
| Chart 1–5 | varied | varied | UIAK gauge, ranked symbol visualization |

**Status Colors** (Release-cycle semantic):
- **Entry Now**: 0.6 0.19 22 (red, pulsing urgency)
- **Breakout**: 0.6 0.2 40 (orange, candidate activation)
- **Accumulation**: 0.75 0.18 88 (yellow, pressure building)
- **Idle**: 0.52 0.02 0 (muted gray, baseline)
- **Critical**: 0.72 0.22 265 (blue, highest tier, supervised)

**Health Dots**:
- Ready: 0.72 0.2 145 (green, live data fresh)
- Degraded: 0.75 0.18 88 (yellow, stale, retrying)
- Failed: 0.6 0.19 22 (red, fetch error, explicit mark)

---

## Typography

| Layer | Font | Scale | Weight | Use |
| --- | --- | --- | --- | --- |
| Display | BricolageGrotesque | 18–24px | 400 | Tab labels, section headers, UIAK score |
| Body | Inter | 14–16px | 400 | Card content, symbol names, labels |
| Mono | GeistMono | 12–13px | 400 | Timestamps, data feeds, diagnostics trace |

**Type Scale**: 12px (mono/diagnostic), 14px (body/label), 16px (body/default), 18px (display/header), 24px (display/section).

---

## Elevation & Depth

- **Background**: Page base, no texture.
- **Card L1**: 0.16 L dark, 1px border `0.25 0 0`, subtle inset highlight (shadow-card-dark).
- **Card L2** (hover): Slight foreground lighten, border intensity +20%.
- **Popover**: 0.2 L, floating above cards, sharper border.
- **No blur or glow**: Precision trumps softness. Depth via layering and stroke weight only.

---

## Structural Zones

| Zone | Background | Border | Height | Purpose |
| --- | --- | --- | --- | --- |
| Header | 0.16 L card | 1px bottom border | 56px | Live timestamp, refresh indicator, logo |
| Sidebar/Tabs | 0.15 L sidebar | right 1px | full height | 4 modes: Macro Core, Release TOP, Candidates, Diagnostics |
| Main Grid | 0.1 L background | none | flexible | Symbol cards in grid layout |
| Card Unit | 0.16 L card | 1px all sides | 120–160px | Symbol, UIAK gauge, state, health, time |
| Diagnostics Panel | 0.16 L card | 1px | collapsible | 8 sections, monospace trace, collapsed by default |
| Footer | 0.1 L background | 1px top border | 40px | Status line, fetch health summary |

---

## Spacing & Rhythm

- **Grid gap**: 12px (between cards, loose visual breathing).
- **Padding**: 16px (card inner), 24px (section outer).
- **Border radius**: 4px (cards, buttons), 0 (state badges, monospace blocks).
- **Line height**: 1.4 (body), 1.2 (display), 1.5 (data-mono).

---

## Component Patterns

| Component | Style | Interaction |
| --- | --- | --- |
| Card | Bordered, 0.16 L, 1px stroke | Hover: border +opacity, slight background lift |
| Button | Minimal, primary color text, 1px border | Hover: bg-primary/10, sustained border |
| Badge (Status) | px-2 py-1, 4px radius, status-specific color + bg/20 | None (informational) |
| Health Dot | 2x2 px circle, semantic color | None (passive indicator) |
| UIAK Gauge | Horizontal bar, 0–100 scale, color-mapped (red→blue gradient) | Hover: tooltip with formula breakdown |
| Timestamp | Mono font, 12px, muted-foreground | None (passive) |
| Diagnostics Row | Mono, px-3 py-2, 0.2 L background, 1px top border | Click to expand, fade-in animation |

---

## Motion

- **Transition Default**: `all 0.3s cubic-bezier(0.4, 0, 0.2, 1)` (smooth, snappy).
- **Pulse Urgent**: `pulse-urgent` 1.5s loop on ENTRY_NOW badge (opacity 1 → 0.6 → 1).
- **Slide In**: `slide-in` 0.2s on card mount or data refresh (translateY 4px down, fade in).
- **Collapse/Expand**: `accordion-down` / `accordion-up` 0.2s (height animation, diagnostics sections).

**Philosophy**: Motion signals state change or urgency, never decoration. Urgent status gets pulse. Data updates get fade-in. Sections collapse/expand smoothly.

---

## Constraints

- **No decorative gradients**: Only semantic color gradients (UIAK gauge red→blue).
- **No blur or backdrop filters**: Clarity > softness.
- **No icons beyond Radix/shadcn defaults**: Minimize visual noise.
- **Max 3 animations per page**: Prevents distraction.
- **High contrast text**: All foreground-on-background ≥ 0.7 L difference, ≥ 0.45 difference from primary.
- **Monospace for data**: Timestamps, diagnostic traces, numerical fields use GeistMono.

---

## Signature Detail

**Pulsing ENTRY_NOW Badge**: Red status badge with opacity pulse (1 → 0.6 → 1 at 1.5s cadence) signals live entry urgency. No other element pulses. This is the primary visual call-to-action for traders.

**Status Color Ladder**: Red (urgency) → Orange (candidate) → Yellow (monitoring) → Gray (idle) → Blue (critical tier). Semantic to D512's release cycle, not generic UI.

**Data Health Dot**: Passive 2×2 circle (green/yellow/red) next to each symbol indicates fetch freshness without text. Traders scan row-by-row; dots provide instant visual verdict.

**Terminal Aesthetic**: Mono font for all timestamps/traces, minimal radius, sharp borders. Dashboard reads like a trading terminal instrument, not a SaaS app.

---

## Exports

- `index.css`: OKLCH tokens (light + dark), @font-face (BricolageGrotesque, Fraunces, GeistMono), utility classes (pulse-urgent, data-mono, status-badge, health-dot, transition-smooth).
- `tailwind.config.js`: Custom shadows (card-dark, border-glow), keyframes (pulse-urgent, slide-in), animations (pulse-urgent, slide-in).
- Fonts: `/assets/fonts/BricolageGrotesque.woff2`, `/assets/fonts/Fraunces.woff2`, `/assets/fonts/GeistMono.woff2`.

