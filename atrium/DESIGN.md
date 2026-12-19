---
name: Sponza
description: The 2D interface around the sponza.dev walk, brass and night over a lit stone court.
colors:
  brass: "#d9b26a"
  ink: "#f3ead9"
  dim: "#cbbfa8"
  night: "#14110d"
  panel-night: "#18140f"
  code-night: "#0d0b08"
  plate-ink: "#2a1f0c"
  plate-edge: "#6d5325"
  plate-light: "#e9cf93"
  plate-deep: "#b98f43"
  plate-mid: "#d7b56e"
  on-brass: "#20170a"
typography:
  display:
    fontFamily: "Marcellus, Georgia, serif"
    fontSize: "clamp(2.2rem, 7vw, 4.2rem)"
    fontWeight: 400
    letterSpacing: "0.14em"
  headline:
    fontFamily: "Marcellus, Georgia, serif"
    fontSize: "1.7rem"
    fontWeight: 400
  title:
    fontFamily: "Marcellus, Georgia, serif"
    fontSize: "1.35rem"
    fontWeight: 400
    letterSpacing: "0.02em"
  body:
    fontFamily: "'Instrument Sans Variable', system-ui, sans-serif"
    fontSize: "1rem"
    fontWeight: 400
    lineHeight: 1.55
  label:
    fontFamily: "'Instrument Sans Variable', system-ui, sans-serif"
    fontSize: "0.8rem"
    fontWeight: 400
    letterSpacing: "0.06em"
  mono:
    fontFamily: "ui-monospace, Consolas, monospace"
    fontSize: "0.8rem"
    lineHeight: 1.5
rounded:
  plate: "4px"
  sm: "6px"
  md: "8px"
  hint: "10px"
  lg: "12px"
  sheet: "16px"
  pill: "999px"
spacing:
  chip-gap: "0.5rem"
  foot-gap: "0.6rem"
  edge: "0.8rem"
  panel: "1.4rem"
components:
  plate:
    backgroundColor: "{colors.plate-deep}"
    textColor: "{colors.plate-ink}"
    typography: "{typography.title}"
    rounded: "{rounded.plate}"
    padding: "0.9rem 1.5rem 1rem"
  chip:
    backgroundColor: "{colors.night}"
    textColor: "{colors.ink}"
    rounded: "{rounded.pill}"
    padding: "0 1rem"
    height: "2.6rem"
  chip-main:
    backgroundColor: "{colors.brass}"
    textColor: "{colors.on-brass}"
    rounded: "{rounded.pill}"
    padding: "0 1rem"
    height: "2.6rem"
  chip-icon:
    backgroundColor: "{colors.night}"
    textColor: "{colors.ink}"
    rounded: "{rounded.pill}"
    width: "2.6rem"
    height: "2.6rem"
  panel:
    backgroundColor: "{colors.panel-night}"
    textColor: "{colors.dim}"
    typography: "{typography.body}"
    padding: "1.4rem 1.4rem 2rem"
    width: "min(440px, 100vw)"
  hint:
    backgroundColor: "{colors.night}"
    textColor: "{colors.ink}"
    rounded: "{rounded.hint}"
    padding: "0.55rem 1rem"
  stops-list:
    backgroundColor: "{colors.panel-night}"
    textColor: "{colors.ink}"
    rounded: "{rounded.lg}"
    padding: "0.4rem"
    width: "min(19rem, calc(100vw - 2rem))"
  code-block:
    backgroundColor: "{colors.code-night}"
    textColor: "{colors.ink}"
    typography: "{typography.mono}"
    rounded: "{rounded.md}"
    padding: "0.75rem 0.85rem"
---

# Design System: Sponza

Recorded on 2026-12-19 from `atrium/src/style.css` and `atrium/index.html`. It covers the 2D interface of sponza.dev. The 3D scene (stone, light, tapestries) is the exhibit and is not described here.

## Overview

**Creative North Star: "The Brass Plate"**

The interface is part of the building. What sits over the scene should look as if the people who built the court fixed it to the wall: a brass plate on the door, dark glass beside an arch, a few small brass-edged controls. Its materials are the building's own, brass, warm stone-white and night, and nothing on screen comes from outside that world.

The scene is always the largest thing on screen. The interface stays at the edges, appears when it has something to say, and leaves again. Text is set like an inscription for titles (Marcellus, a Roman capital face) and like a plain label for everything else (Instrument Sans).

Three looks are ruled out, confirmed with Dennis on 2026-12-19. It is not a game HUD: no minimaps, bars, neon outlines or sci-fi frames. It is not a SaaS landing page: no gradient hero, feature cards, big rounded buttons or bright white sections. It is not tech-demo chrome: no debug panels, stats readouts or sliders left on screen.

**Key Characteristics:**
- Brass is the only accent, and it marks what can be acted on or what counts.
- Dark, warm surfaces; there is no light theme.
- Inscription serif for names and titles, plain sans for reading.
- Controls are small pills at the screen edges; the centre belongs to the scene, except for the plate on the door.
- Motion is short fades and slides (0.3 to 0.6 seconds), all switched off under reduced motion.

## Colors

A warm, dark palette with one metal: night for surfaces, stone-white for text, brass for emphasis.

### Primary
- **Brass** (`#d9b26a`): the single accent. The main "Get Sponza" chip's fill, the focus ring, the hover border on chips, the stop counter, and the rule beside a quotation.

### Neutral
- **Ink** (`#f3ead9`): main text and icons on dark surfaces, and the large title over the door.
- **Dim** (`#cbbfa8`): running text in panels, captions, table headings, and secondary lines in lists.
- **Night** (`#14110d`): the page background, the veil, the browser theme colour, and at 62 to 70% opacity the fill of chips and hints.
- **Panel Night** (`#18140f`): the panel and the stops list, at 94 to 96% opacity.
- **Code Night** (`#0d0b08`): the background of code blocks.
- **Edge** (Ink at 22% opacity): every hairline border and divider.

### The plate's brass
Used only on the door plate, as one object:
- **Plate Light** (`#e9cf93`), **Plate Deep** (`#b98f43`), **Plate Mid** (`#d7b56e`): the three stops of its 160 degree gradient.
- **Plate Edge** (`#6d5325`): its border.
- **Plate Ink** (`#2a1f0c`): its engraved text.
- **On Brass** (`#20170a`): text on the main brass chip.

### Named Rules
**The One Metal Rule.** Brass is the only colour that is not night or stone. A second accent colour does not belong here.

**The Dark Text on Brass Rule.** Text on a brass fill is always near-black brown (Plate Ink or On Brass), never Ink.

## Typography

**Display Font:** Marcellus, with Georgia as fallback. A single-weight face modelled on Roman inscriptions. It is used for the name over the door, panel titles, the plate's main line and quotations.

**Body Font:** Instrument Sans Variable, with system-ui as fallback. Everything that is read or pressed.

**Mono Font:** ui-monospace, with Consolas as fallback. Code blocks only.

### Hierarchy
- **Display** (400, `clamp(2.2rem, 7vw, 4.2rem)`, tracking 0.14em, uppercase): the word "Sponza" over the door, with a soft dark text shadow so it reads over the scene.
- **Headline** (400, 1.7rem): the title of a stop panel.
- **Title** (400, 1.35rem, tracking 0.02em): the plate's main line. Quotations use the same face at 1.1rem.
- **Body** (400, 1rem, line-height 1.55, in Dim): panel paragraphs. The panel is at most 440px wide, which keeps lines short.
- **Label** (400, 0.8rem, tracking 0.06em, uppercase, in Brass): the stop counter above a panel title.
- **Small text** (0.8 to 0.95rem): chips at 0.92rem, hints at 0.95rem, lists and facts at 0.88rem, the plate's second line at 0.86rem with tabular figures, tables and captions at 0.8 to 0.82rem.
- **Mono** (0.8rem, line-height 1.5): code.

Weight 600 is used for the main chip, table headings and the names in the stops list. Marcellus is never bolded.

## Layout

There is no page grid. The scene fills the window (`position: fixed; inset: 0`) and the page does not scroll. Everything else is fixed to an edge:

- **Top right:** the bar of icon chips (gap 0.5rem, inset 0.8rem or the safe area, whichever is larger).
- **Bottom centre:** the foot, a row of chips (gap 0.6rem, 1rem from the bottom or the safe area). On screens 768px and wider it shifts left by the panel's width when a panel is open, so it sits beside the panel and not under it.
- **Above the foot:** the hint, centred, 5.2rem from the bottom.
- **Right edge:** the panel, full height, `min(440px, 100vw)` wide, scrolling inside itself.
- **Centre:** only the door plate (54% down) and the title (9vh from the top), and only before the visitor is inside.

One breakpoint, at 768px. Below it the panel becomes a bottom sheet (full width, at most 78vh tall, top corners 16px) and chips drop their wide labels.

The plain page (`.plain`) is a single column, at most 34rem wide, starting 18vh down.

## Elevation & Depth

This section records what exists. Dennis asked on 2026-12-19 that it be treated as provisional, so later design work may change it.

Surfaces over the scene are dark translucent glass: a Night or Panel Night fill at 62 to 96% opacity with a backdrop blur (8px on chips and hints, 14px on the panel and the stops list) and a hairline Edge border. They carry no shadow; the blur and the border separate them from the scene.

The door plate is the one object with a shadow.

**Shadow Vocabulary**
- Plate: `0 1px 0 #f7e6b8 inset, 0 10px 30px rgb(0 0 0 / 0.45)`. A bright top edge and a soft drop, so it reads as metal standing off the door.
- Title: `text-shadow: 0 2px 18px rgb(0 0 0 / 0.55)`. Legibility over the scene.

## Shapes

Small, quiet corners that get rounder as things get softer in purpose:

- **Plate:** 4px, nearly square, like cut metal.
- **Small controls inside panels** (the copy button): 6px.
- **Code blocks and list rows:** 8px.
- **Hint:** 10px.
- **Stops list:** 12px.
- **Bottom sheet's top corners** (phones): 16px.
- **Chips:** full pills (999px).

Borders are 1px hairlines in Edge. The one heavier line is the 2px Brass rule to the left of a quotation. The focus ring is a 2px Brass outline, offset 3px, on every focusable element.

## Components

### The plate
The brass label on the door, and the signature component. It shows real loading progress, then becomes the "Open the door" button. Brass gradient, Plate Edge border, 4px corners, Plate Ink text: a Marcellus line at 1.35rem over a small sans line. At least 15rem wide. Hover brightens it by 7%. It leaves by fading and rising slightly over 0.35 seconds.

### Chips
The only buttons outside the panel. Pills at least 2.6rem tall with 1rem side padding, translucent Night fill with blur, Edge border, 0.92rem text, an optional icon with a 0.45rem gap.
- **Hover:** the border turns Brass.
- **Main chip** (Get Sponza): solid Brass fill, On Brass text, weight 600, no visible border.
- **Icon chip:** a 2.6rem circle with no padding.

### Panel
Where a stop's text is read. Panel Night glass on the right edge with a left hairline, 1.4rem padding. It slides in over 0.3 seconds. Inside, in order: the Brass counter label, the Marcellus title, a close icon chip in the top right corner, then blocks: paragraphs in Dim, code blocks with a caption row and a copy button, fact lists as a two-column grid, tables with hairline rows, quotations with the Brass rule, and link lists. It ends with a row of previous and next chips above a hairline.

### Stops list
A menu that opens upward from its chip in the foot. Panel Night glass, 12px corners, 0.4rem padding. Each row has a name (weight 600) over a Dim line; the hovered row and the current row get an Ink fill at 10% opacity.

### Hint
A single line of guidance above the foot. Translucent Night glass, 10px corners, 0.95rem centred text. It fades out over 0.6 seconds.

### Title
The word "Sponza" in Display type over the door. It does not take clicks and fades out when the visitor goes in.

### Plain page
What shows before the scene loads, without JavaScript, or without WebGPU: a Marcellus heading, one sentence, and two text links, on Night.

## Do's and Don'ts

### Do:
- **Do** use Brass (`#d9b26a`) as the only accent, for actions, focus and the few things that count.
- **Do** set names and titles in Marcellus at weight 400, and everything else in Instrument Sans.
- **Do** keep controls at the screen edges as pills at least 2.6rem tall, and leave the centre to the scene.
- **Do** put dark brown text (`#2a1f0c` or `#20170a`) on brass fills.
- **Do** keep the 2px Brass focus ring with its 3px offset on every focusable element.
- **Do** respect the safe-area insets on the bar and the foot.
- **Do** switch transitions off under `prefers-reduced-motion: reduce`.

### Don't:
- **Don't** make it a game HUD: no minimaps, bars, neon outlines or sci-fi frames.
- **Don't** make it a SaaS landing page: no gradient hero, feature cards, big rounded buttons or bright white sections.
- **Don't** leave tech-demo chrome on screen: no debug panels, stats readouts or sliders.
- **Don't** add a second accent colour or a light theme.
- **Don't** bold Marcellus or use it for running text.
- **Don't** put the brass gradient on anything but the door plate.
- **Don't** cover the centre of the scene once the visitor is inside.
