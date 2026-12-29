# Thin Windows — Hybrid v1 Spec
Goal: Help an ADHD/autistic brain recover from zoning out and daydreaming without guilt, and track daily basics.

Architecture (Three-Way Hybrid, Zero Build Tools):
- Plain HTML, CSS, and vanilla JavaScript at repo root (index.html, styles.css, app.js, manifest.json, sw.js).
- Must work identically on localhost and on a GitHub Pages subpath using relative paths (./) everywhere.
- Local-first using localStorage so every edit works immediately offline.
- Built-in Sync Settings drawer (no hardcoded URLs or secrets in source) that syncs JSON state via GET/POST to a user-provided Google Apps Script Web App URL.

Three Calm Tabs (Bottom Tab Bar, 48px+ tap targets, iPhone 16 Pro Max 430x932 safe-area padding + slim desktop side-strip friendly):
1. NOW (Default Thin Window):
   - Shows ONLY two cards: NOW (active task, 2-minute first step, last breadcrumb, optional countdown bar) and NEXT (muted preview).
   - Buttons: Start / Done (promotes NEXT into NOW), Pause (prompts for next tiny breadcrumb and saves it), Drifted (5-minute gentle reset), Add (task + optional first step + energy tag), and Fresh Start (moves pending items quietly into a collapsed Later drawer).
   - Energy filter pills: All, Low Battery, Steady, Deep Focus.
2. DAY + BODY (Everyday Basics):
   - Simple Today Time Blocks (Fixed vs Flexible) with a calm Shift +30m button for flexible blocks.
   - Water tracker (+250 mL button + daily progress bar).
   - Meds checklist with double-dose cooldown lock (stores timestamp and shows Taken at HH:MM - cooldown active).
   - Simple Meal toggles (Breakfast, Lunch, Dinner, Snack).
3. SETTINGS (Sync & Sensory):
   - Google Drive Bridge fields (Web App URL + Secret stored only in localStorage), Sync Now button, last-synced status, and Export/Import JSON backup.
   - Sensory Reset button (dims UI, starts calm 2-minute breathing timer, optional Web Audio brown noise toggle).

Visual & Sensory Rules:
- Pure OLED black (#000000) background, matte dark cards (#121418), muted sage/amber/slate accents.
- ZERO red colors, ZERO overdue counters, ZERO streaks, ZERO bouncing animations.
- Include iOS PWA meta tags (apple-mobile-web-app-capable, black-translucent, viewport-fit=cover) and PNG app icons (icon-180.png, icon-512.png) for iPhone Home Screen.
