# LOGIN UI ORDER FROM MEGAH (2026-12-25)

Screenshot instruction: login form on the LEFT. From center to right: the earth image as background, edited, circling/rotating video.

Assets already in repo: public/earth-rotating.mp4 (60s slow rotation loop, black bg), public/earth.png (poster/fallback).

Build:
- Login + signup pages: split layout. Left panel = existing login card/form (email, password, Sign in, GitHub, Create one, Forgot) unchanged functionally. Right side (center to right edge, ~55-60% width) = full-height earth video background: autoplay muted loop playsInline, object-cover/centered globe, dark blend into page bg, no controls.
- Mobile: stack - earth as top/background strip behind/above form, form fully usable, no overflow.
- Keep TheTool title/branding with left panel. No generic gradients/emoji. Dark, lime accent stays.
- Respect prefers-reduced-motion: show earth.png poster instead of playing.
- Push, confirm Vercel READY, update REPORTS.md, report commit. Live proof: /login screenshot description left form + right rotating earth.
