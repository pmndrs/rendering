# sponza.dev: the experience

Status: a draft outline, written 2026-12-18 on top of [PLAN.md](PLAN.md). It does not reopen anything in the plan's "Decided" table.

How to read the marks:

- Anything the plan doesn't decide is marked **(proposal)**. All timings, sound levels, file ids, key bindings and copy in this file are proposals unless they quote the plan.
- **[check]** means a fact still needs a source check before it goes live.

Where things are. The court centre on the floor is the origin. **+x** runs toward the entrance, **y** is up and **z** runs across the court. The court is about 30 m by 9 m, so the entrance door is near x = +15 and the fountain wall near x = −15. Take exact positions from the model, not from this file.

At launch there are five stops (proposal for ids and arch slots):

| Stop | Where | Address |
|---|---|---|
| Get Sponza | The dollhouse on its pedestal, where Intel's tree stood [check position] | `#get` |
| The palace | Near left arch (its final place, arch 1) | `#palace` |
| Ours | Middle right arch (proposal: right side, second from the entrance) | `#ours` |
| Which one to use | Far left arch (its final place, arch 7) | `#which` |
| The far wall | Lion fountain, plaque, credits | `#credits` |

---

## 1. Beat sheet

### Beat 0: the page arrives

- **Sees:** a plain HTML page with a still picture of the facade and door, plus two links that never go away: **Get the model** and **Read instead**.
- **Does:** reads, follows either link, or waits.
- **Hears:** nothing. Browsers allow no sound before a click.
- **Lasts:** under a second, until the script checks for WebGPU.
- **If idle:** nothing more happens. The page is complete as it is.
- **What runs:** a check for `navigator.gpu` and a successful `requestAdapter()`. Pass: start the 3D door. Fail: see "No WebGPU" below. This page must work with JavaScript off (proposal).

### Beat 1: the door, loading

- **Sees:** the 3D door in a small piece of sunlit facade, late afternoon. A small brass plate on the door shows the real download progress. The text is HTML placed over the plate, so it stays sharp and screen readers can read it (proposal). The two links stay under the door.
- **The plate's states (proposal):**
  1. "Bringing in the stones": megabytes received out of the total, from real byte counts.
  2. "Lighting the lamps": shader compiling, counted in real pipelines done out of the total.
  3. "Open the door": everything is ready, compiled shaders included.
- **Does:** nothing yet, apart from the two links. Clicking the door before it is ready does nothing, and the cursor stays normal.
- **Hears:** nothing (no click yet).
- **Lasts:** the real load. Aim for under 10 s on a home connection (proposal).
- **Slow file:** a file that sends no bytes for 8 s is asked for once more. If that fails and the walk can go on without it (a sound, ivy), the door opens without it and it keeps loading. If the building itself fails, the plate says the door won't budge (see section 4) (proposal for the numbers).
- **If idle at "Open the door":** nothing. No nagging and no countdown. The page stops drawing frames (the plan's "rest when nothing moves").

### Beat 2: opening the door

The one click opens the door and also allows sound.

| Time | Picture | Sound |
|---|---|---|
| 0 ms | The latch lifts | `door-latch`. `square-day` fades in clear over 0.6 s: you are standing in the square |
| 300 ms | The door swings inward | `door-creak` |
| 900 ms | The camera moves through the doorway (Klipp, the plan's "short move") | Footsteps from the walker's stride, 3 or 4 steps |
| ~2.6 s | You are inside, facing down the court | `court-air` fades in over 2 s |
| ~3.0 s | The door shuts behind you | `door-thud`, placed behind you. At the same moment the square drops to muffled (low-pass to 600 Hz, −10 dB, over 0.4 s) |

- **Does:** a second click or any key skips the move and cuts straight inside. The thud still plays.
- **Lasts:** about 3 s.
- **Reduced motion:** no move. The picture fades to black and back inside (0.4 s each). The latch, creak and thud play with the same timing, but there are no footsteps, because nobody walked.

### Beat 3: first look

- **Sees:** the court in late-afternoon light, arcades on both long sides lit by their lamps, the gallery above, and the open dollhouse on its pedestal ahead. Turn round and the same door is there, shut.
- **Does:** looks, walks, or presses **Next**.
- **Hint, first visit only:** "Drag to look around. WASD or click the floor to walk." It fades after the first 3 m walked, or after 12 s. Phones get their own wording (section 4).
- **Hears:** `court-air`, the muffled square behind you, the fountain faint in the distance, and birds now and then. **Music** fades in over 6 s, starting 8 s after the thud (proposal). The delay hides its loading and lets the room be heard first.
- **Lasts:** until the visitor acts.
- **If idle for 15 s:** a second hint appears once, pointing at the Next button: "Or press Next and we'll show you round." Nothing ever moves the visitor on its own.

### Beat 4: first steps

- **Sees:** the court sliding past at walking pace. The floor under the cursor shows a soft ring where a click would walk you (desktop only).
- **Hears:** footsteps tied to the stride, never the same take twice in a row. A fast turn on the spot (60 degrees or more while standing) plays `shoe-pivot`. The fountain grows louder as you near the far end. The square fades as you leave the door.
- **Lasts:** as long as they like.
- **If idle:** the walker stands. Sound carries on. Drawing rests.

### Beat 5: the pedestal and "Get Sponza"

- **Sees:** a hinged-open dollhouse of the palace, with a small light inside showing where you stand (from the plan). On hover or focus, a label: "Get Sponza".
- **Does:** clicks the dollhouse. The camera glides to the pedestal shot and the **Get Sponza** panel opens with:
  - the npm name `@pmndrs/sponza` and an install line with a copy button
  - copy-paste loading code for three.js and for React Three Fiber
  - the download sizes (Ultra-light 13.2 MB, Standard 78.9 MB, the add-ons)
  - the lit building add-on, which ships at launch (plan, step 6)
  - the licence and the credit line
- **The map (proposal):** while this panel is open, the bays of the dollhouse can be clicked. A bay click closes the panel and takes you to that arch. From any farther away, the whole dollhouse is one target that opens the panel. See "Concerns".
- **Hears:** `ui-open` from the pedestal. The music dips (see the ducking notes).
- **Copy:** the button changes to "Copied" for 2 s. There is no sound for it (proposal).
- **If idle:** the panel stays open. It never closes on a timer.

### Beats 6 to 8: the three launch arches

All three work the same way:

- **Sees:** a woven tapestry: one picture and a short woven title. Hover or focus also shows its HTML label (title and one line, section 4).
- **Does:** clicks the tapestry. If the walker is less than 8 m away, it walks there briskly with footsteps (at most about 3.6 s). From farther, the walker glides without footsteps, Klipp blends the camera for about 2 s, and the listener moves smoothly with it, so the sounds pan naturally. Either way it ends at the arch's fixed shot (from the plan), with the panel beside the tapestry.
- **Hears:** `ui-open` from the tapestry. Music and beds dip. Closing plays `ui-close` and everything comes back up.
- **Lasts:** as long as they read. Each panel opens with 60 to 80 words, then tables, links and sources below.
- **If idle:** the panel stays open. No timers.

| Beat | Arch | The visitor should come away knowing |
|---|---|---|
| 6 | The palace (near left) | This is a real building with its own history, and that is why it became a test scene |
| 7 | Ours (middle right) | Intel's model is too big for the web. Ours is 13 MB and what we fixed on the way |
| 8 | Which one to use (far left) | Start with Ultra-light. The table, the [side-by-side demo](https://pmndrs.github.io/rendering/sponza/), and a **Get it** button that opens Get Sponza |

### Beat 9: the far wall

- **Sees:** the lion fountain, and a stone plaque beside it for the credits (see "Concerns" on which plaque).
- **Does:** clicks the plaque. A **Credits** panel opens: Intel's credit line and the CC BY 4.0 link, the people named in sponza/README.md, pmndrs, the sound credits, and links to the library and the repo. It ends with the same **Get it** button.
- **Hears:** the fountain, up close and clear. It is the loudest bed anywhere in the court.
- **If idle:** nothing changes.

### Beat 10: leaving

What we want them to leave with is `@pmndrs/sponza` in their project. So there are five ways to reach Get Sponza (proposal), and each is one click away:

1. The dollhouse.
2. The stops list, where it is the first entry.
3. The **Get it** button at the end of "Which one to use".
4. The **Get it** button at the end of the credits.
5. The door, from inside. Clicking it opens a small **Leaving?** panel: the install line with a copy button, plus links to the library page and the repo. The door doesn't open again, and the visitor leaves the way they leave any page (proposal).

After the last stop, **Next** goes to Get Sponza. After that it reads "Round again" and starts back at the palace (proposal).

### The same visit, for other visitors

**Returning visitor (proposal).** We store a visit date, the mute state and which stops were seen, in local storage and never in a cookie.

- The plate says "Welcome back." over "Open the door". A smaller **Straight in** link skips the swing: one click (still needed to allow sound), a fade inside, and only the thud.
- No first-visit hints.
- The stops list ticks the stops already seen.
- Mute is remembered either way (plan).

**Arriving at an arch address, such as `sponza.dev/#palace` (proposal):**

- The door loads as usual, and its plate shows "Open the door" over "to The palace".
- After the click, the camera goes from the door straight to that arch's shot, about 3 s, and its panel opens. With reduced motion it fades there instead.
- As the visitor moves between stops, the address changes with `replaceState`, so the Back button leaves the site rather than stepping through arches.
- Addresses for arches that don't exist yet land on the nearest launch arch, with one line saying so:

| Address | Lands on | Note shown |
|---|---|---|
| `#dabrovic`, `#crytek`, `#intel` | Which one to use | "That arch opens later. Here is how the versions compare." |
| `#tests`, `#family` | Get Sponza | "That arch opens later." |
| Unknown | The entrance | None |

**Reduced motion** (`prefers-reduced-motion`):

- The entrance fades instead of moving (plan). Every Klipp glide becomes a 0.3 s crossfade.
- A click on the floor moves you there with a fade, not a walk, and plays no footsteps.
- Walking with the keys is the visitor's own motion and stays as it is.
- Tapestries don't sway on hover.
- Sound is unchanged.

**No WebGPU.** The plan sends these visitors to the Sponza library page.

- The check runs before any 3D downloads start.
- One line at the top of the library page: "This walk needs WebGPU, which this browser doesn't offer. Everything it would tell you is below." It links to a list of browsers that have WebGPU (proposal).
- The same applies when the adapter is too weak, for example when its limits are below what we need [check limits].
- If the GPU is lost during a visit, show the same line over the scene, with **Reload** and **Read instead** buttons (proposal).

**Phone (iPhone 14 Pro):**

- **Next** is the main control: a large button at the bottom centre. **Stops** sits beside it.
- Drag to look, and tap the floor to walk. There are no keys.
- Panels open as a bottom sheet over 60% of the height, with the tapestry framed in the top 40% (proposal). The arch shots must be framed for that.
- With the iPhone's ring/silent switch set to silent, the page plays no sound, and we leave it that way (proposal). If that happens, the mute button doesn't change.

---

## 2. Interaction rules

### Walking

| Input | Desktop | Phone |
|---|---|---|
| Walk | W/S or ↑/↓. A/D steps sideways. Shift is brisk | Tap the floor |
| Walk to a spot | Click the floor. The walker goes in a straight line, sliding along columns | Tap the floor |
| Speed (proposal) | Walk 1.4 m/s, brisk 2.2 m/s. Click-to-walk uses walk speed, or brisk beyond 6 m | Same |

- **Eye height** is 1.62 m (plan).
- **Collisions:** walls, columns, the pedestal and the fountain basin. The walker slides along them and never sticks.
- **Out of bounds:** stairs and the gallery are not walkable (plan). Clicks on them do nothing.
- **Footsteps** play only when the walker's own stride moves it. A glide, a fade or a teleport plays none.

### Looking

| Input | Desktop | Phone |
|---|---|---|
| Look | Drag anywhere on the scene | Drag |
| Turn with keys | ← and → turn. Q and E also turn (proposal) | |
| Pitch | Limited to ±60° | Same |

- **Fast turn:** `shoe-pivot` plays when the walker is standing (under 0.1 m/s) and turns 60° or more within 0.3 s, with at least 1.5 s between plays (plan, timings proposal).

### Next and the stops list

- **Next** shows where it goes next: "Next: The palace". The order is the palace, ours, which one to use, the far wall, then Get Sponza (proposal; see open questions).
- **Back** goes to the previous stop. It appears only after the first Next (proposal).
- **Stops** opens a list of all five stops as ordinary buttons. Ticks mark the ones seen. Choosing one goes there.
- **Keys (proposal):** N for next, B for back, L for the stops list. Tab moves through the interface buttons.
- **Screen readers:** the stops list is the keyboard and screen-reader way round the scene. Every clickable thing in 3D has a button in this list or in the interface.

### What can be clicked

At launch: the three tapestries, the dollhouse, the credits plaque and the door from inside. Nothing else in the scene reacts to a click (the floor walks you).

How it shows (proposal):

- **Desktop hover:** the cursor becomes a pointer, the HTML label appears under the object, and a tapestry sways once.
- **Phone:** nothing can show a hover, so the woven titles are the cue. The first-visit hint on a phone says "Tap a tapestry to read it."
- **Keyboard:** focusing an item's button in the stops list shows the same label. The camera does not move on focus.

### Panels

- **Opening:** the click target glides into its shot (or fades, with reduced motion), and then the panel opens.
  - Desktop: it slides in from the side away from the tapestry, about 420 px wide. Under 768 px wide it becomes a bottom sheet.
  - Sound: `ui-open`, plus the music dip.
- **Contents:** normal React HTML. Text can be selected. Links to other sites open in a new tab, so the walk isn't lost (proposal).
- **Closing:**
  - **How:** the × button, Esc, a click on the scene outside the panel, starting to walk (WASD, arrows, or a tap on the floor), or Next or Back. Next and Back swap one panel for the next one.
  - **Sound:** closing plays `ui-close`. Swapping panels plays `ui-open` only.
  - **After:** the walker stands in front of the arch, facing it, and you are free.
- **One panel at a time.** Focus moves into a panel when it opens and goes back to what opened it when it closes.

### Mute

- Always visible in the top-right corner. The M key does the same.
- It is remembered between visits (plan), and fades all sound over 150 ms.
- When the tab is hidden, sound fades out over 1 s and the audio context suspends. It resumes when the tab comes back (proposal).

### What never happens

- **Sound never carries information** that isn't also on screen (plan). Nothing goes "ding" for a success.
- **No sound before the visitor's click,** and no hover sounds.
- **The camera is never trapped.** No pointer lock, and no move the visitor didn't ask for. Any walk input breaks out of any shot.
- **Nothing is on a timer** that hides content or closes a panel.
- **The wheel doesn't zoom** and the field of view never changes. Over a panel, the wheel scrolls the panel; over the scene it does nothing.
- **No text exists only in 3D.** Every word on a tapestry or plaque is also in the HTML.
- **No fake progress.** The plate's numbers are real or absent.
- **No cookie banner,** because no tracking cookies are set (proposal).
- **No flashing light.**
- **The Back button never cycles through arches.**

---

## 3. Sound cue sheet

### How to make the files

- **Generator:** ElevenLabs text-to-sound-effects for every row except the music, which uses Eleven Music.
- **Takes:** generate about twice the variations needed and keep the best. Record each generation id in `atrium/sound/manifest.json`, as the shadow game does (plan).
- **Length limits:** the sound-effects tool takes 0.5 to 30 s [check current limits] and may offer a seamless-loop option [check].
- **Footsteps:** generate them as sequences and slice the single steps out of those. One step is shorter than the tool's minimum length, and a real sequence sounds more natural.
- **Point sounds** (door, steps, pivot, cloth, click) are generated **dry and close**. The court comes from the shared reverb, so the room is never doubled.
- **Beds** (air, square, fountain, crickets) and distant sounds (birds, bell, gulls) are generated **with their space in them**, and get little or no reverb on top.

Levels are in dB relative to one walking footstep heard at 1 m (0 dB). **When:** L = first launch, E = the evening update, X = easter eggs, later. Mono unless it says stereo.

| id | What | Prompt | Len (s) | Loop | Var | Position | Trigger | Level | When |
|---|---|---|---|---|---|---|---|---|---|
| `door-latch` | Latch lifting | A heavy iron thumb latch lifted on an old oak door: a firm metallic clack and a short rattle of the iron bar. Close-miked and dry, in a sunny stone street. | 1.0 | No | 1 | The door's latch, x ≈ +15, y 1.1 | The click on "Open the door" | −4 | L |
| `door-creak` | Door swinging open | A tall, heavy oak door swinging slowly inward on old iron hinges: a long, low wooden groan with one dry hinge squeak in the middle, easing to a stop. Close-miked and dry. | 3.0 | No | 1 | The door's hinge side | 300 ms after the click | −2 | L |
| `door-thud` | Door shutting behind you | A heavy oak door swinging shut and closing hard into a stone frame: a deep, solid wooden boom, then an iron latch dropping into place a moment later. Close-miked and dry, weighty and low. | 2.5 | No | 1 | The door, behind the listener. Full reverb send so the court rings | The door closing, about 3 s after the click (also on "Straight in") | +4 | L |
| `step-walk` | Footsteps, walking | Ten unhurried footsteps of a man in leather-soled dress shoes on smooth, polished limestone paving, about one step every 0.55 seconds: a crisp heel click and a softer sole tap each step, with slight natural variation. Close-miked and dry, nothing else audible. | 6 per generation; sliced to 0.45 each | No | 10 per foot (20) | The walker, at the feet (y 0.1) | Each stride at walk speed; alternate feet; never the same take twice running | 0 | L |
| `step-brisk` | Footsteps, brisk | Ten quick, purposeful footsteps of a man in leather-soled dress shoes on smooth limestone paving, about one step every 0.4 seconds: sharper heel strikes, a little scuff on some steps. Close-miked and dry, nothing else audible. | 5 per generation; sliced to 0.38 each | No | 8 per foot (16) | The walker | Each stride at brisk speed | +1 | L |
| `shoe-pivot` | Turning on the spot | A leather-soled shoe twisting on gritty limestone as a man standing still turns quickly on the spot: a short scuff and faint squeak of leather on stone, with a light grind of sand underfoot. Close-miked and dry. | 0.6 | No | 4 | The walker | A fast turn while standing (section 2) | −6 | L |
| `court-air` | The court's room tone | The quiet air of a large stone courtyard open to the sky on a calm, warm afternoon: a soft, even hush of distant town life beyond the rooftops, a very light breeze passing over the roof edge high above, and the airy sense of a hard, echoing stone space. Calm, steady, nothing standing out. | 31 | Yes | 1 | Non-positional, **stereo** | Fades in as you cross the threshold, and plays all visit | −18 | L |
| `square-day` | The town square outside | A lively square in an old Adriatic stone town on a summer afternoon, heard from about thirty metres away: many people talking at once with no words understandable, children laughing and calling to each other, footsteps on stone, now and then a café cup set on a saucer, pigeons. Open air between hard stone facades. No traffic and no music. | 37 | Yes | 1 | The entrance door, x ≈ +15, y 1.5. Low-passed when the door is shut, opening a little as you come within 4 m | Clear from the click, muffled from the thud on | −6 outside, −16 muffled | L |
| `fountain` | The lion fountain | A small wall fountain in a stone courtyard: a thin, steady stream of water pouring from a carved lion's mouth into a shallow stone basin about a metre below, with gentle continuous splashing and trickling and soft reflections from the hard stone walls around it. Steady and even. | 23 | Yes | 1 | The lion's mouth, x ≈ −15, y ≈ 1.2 [check]. Faint from the entrance, clear within 6 m | Starts with `court-air` | −10 at 1 m | L |
| `bird-swifts` | Swifts overhead | A small group of swifts screaming as they race past high overhead, above an open stone courtyard on a summer afternoon: thin, shrill, high calls sweeping across the sky and fading away, with a faint echo off stone walls. | 3 | No | 3 | A random point on the roof edge, y ≈ 13 [check], moving across | The bird timer (see notes) | −16 | L |
| `bird-pigeon` | A pigeon cooing | A pigeon cooing softly on a high stone ledge above a quiet courtyard: two or three low, throaty coos at medium distance, with a slight stone echo. | 2.5 | No | 3 | A random gallery ledge, y ≈ 8 to 13 | The bird timer | −18 | L |
| `bird-wings` | A pigeon taking off | A pigeon taking off from a stone ledge high above a courtyard: a quick clatter of wing flaps that fades as it flies away into open sky. | 1.5 | No | 2 | A random gallery ledge | The bird timer; sometimes right after `bird-pigeon` from the same spot | −16 | L |
| `bird-gull` | A distant gull | A seagull calling far away over the rooftops of a seaside stone town on a calm afternoon: two or three distant, plaintive cries, soft and airy. | 3 | No | 2 | Non-positional, high-passed and quiet | The bird timer, rarely | −22 | L |
| `bell-far` | A distant church bell | A single large church bell struck once, far away across the rooftops of an old stone town on a quiet afternoon: a deep, warm toll with a long, shimmering hum fading slowly, softened by distance and open air. | 7 | No | 2 | Non-positional, no reverb send | The bell timer: one to three strikes, 3.5 s apart | −20 | L |
| `ui-open` | Cloth rustle, panel opens | A heavy woven tapestry lifted and settling against a stone wall: a soft, short cloth rustle and swish, gentle and close, dry. | 0.8 | No | 3 | The tapestry, dollhouse or plaque clicked. Small reverb send | A panel opening | −10 | L |
| `ui-close` | Wooden click, panel closes | A soft, muted click of a small wooden peg settling into a wooden block: one short, warm, quiet tap, close and dry. | 0.3 | No | 3 | Non-positional | A panel closing | −12 | L |
| `music-afternoon` | The music | Slow, quiet instrumental for string quartet, warm and a little wistful, for a sunny late afternoon in an old Mediterranean stone courtyard. Gentle legato violins and viola over soft sustained cello, a simple unhurried melody, sparse texture, about 60 BPM, even dynamics from start to end, recorded in a warm, intimate room. No percussion, no vocals, no big crescendos. | Generate 120; cut a 96 s loop | Yes | 1 (keep 2 candidates) | Non-positional, **stereo**, no reverb send | Fades in 8 s after the thud. Dips under panels. Rests between plays (notes) | −16 | L |
| `crickets` | Evening crickets | Crickets chirping on a warm Mediterranean summer night, heard from inside a large stone courtyard open to the sky: a gentle, steady chorus at medium distance, calm and even, with a little stone echo. | 23 | Yes | 1 | Non-positional, **stereo** | Crossfades in over the evening fade, replacing the birds | −20 | E |
| `square-night` | The square, late evening | An old stone town square late on a summer evening, heard from about thirty metres away: a few quiet conversations with no words understandable, unhurried footsteps, a glass set down on a café table, soft laughter now and then. Mostly calm. Open air between hard stone facades. | 29 | Yes | 1 | As `square-day` | Crossfades with `square-day` over the evening fade | −8 outside, −18 muffled | E |
| `lamp-flame` | The lantern's flame | An oil lamp flame burning inside a small glass lantern, heard from very close: a soft, steady, breathy flutter with a rare tiny crackle. Very quiet, close and dry. | 11 | Yes | 1 | The evening lantern by the pedestal only, audible within 1.5 m | While that lantern is lit | −24 | E |
| `lantern-light` | Lighting the lantern | Lighting an oil lantern: a match struck on a rough striker with a brief flare, the small glass door of a metal lantern clinking shut, then the flame catching with a soft whoomp. Close and dry. | 2.5 | No | 1 | The evening lantern | Lighting it (the plan's lantern proposal) | −6 | E |
| `lantern-out` | Putting it out | Putting out a small oil lantern: a short breath, the flame snuffing with a soft puff, and a faint tick of cooling metal. Close and dry. | 1.5 | No | 1 | The evening lantern | Putting it out | −8 | E |
| `bells-peal` | Bells for finding every easter egg | Several large church bells of an old stone town ringing a joyful peal far across the rooftops on a still afternoon, overlapping tolls with long, warm, shimmering tails, softened by distance. | 20 | No | 1 | Non-positional, **stereo** | Finding all the easter eggs (plan) | −12 | X |

**Counts.** Launch: 17 rows, 65 clips once the variations are counted. Evening: 5 rows, 5 clips. Easter eggs: 1. Serve the short clips as a few sprite files (one for the door, one for steps and pivot, one for interface and birds) to save requests (proposal).

### Size against the 2 MB budget

The format is Opus (WebM) (proposal). Every browser with WebGPU should decode it [check on the iPhone]. If one doesn't, fall back to AAC (.m4a), about 25% larger, for that browser only.

| Group | Seconds | Rate | Size |
|---|---|---|---|
| Door, steps, pivot, interface | 27.3 | 48 kbps mono | 164 KB |
| Birds and bell | 39.5 | 48 kbps mono | 237 KB |
| `court-air` | 31 | 48 kbps stereo | 186 KB |
| `square-day` and `fountain` | 60 | 40 kbps mono | 300 KB |
| `music-afternoon` | 96 | 64 kbps stereo | 768 KB |
| **Launch total** | | | **≈ 1.65 MB** |
| Evening: `crickets` (stereo), `square-night`, `lamp-flame`, lantern | 67 | 40 kbps | ≈ 0.34 MB |
| **Launch and evening** | | | **≈ 1.99 MB** |
| Easter eggs: `bells-peal` | 20 | 48 kbps stereo | 0.12 MB |

- The music is nearly half the budget. Afternoon and evening share it, with no evening music. Even so, launch and evening together just meet the 2 MB. Cutting the music loop to 72 s saves 190 KB if we need room.
- **What loads when** (proposal):
  - Before the door opens, counted on the plate: door, steps, `court-air`, `square-day` (about 0.55 MB).
  - Right after the door opens: the fountain, birds, bell and interface sounds.
  - Music: fetched once the door opens. It is the plan's "loads after the door opens".

### Shared reverb (proposal)

- **One convolution reverb for the court,** as the plan asks ("one stone-room echo"). The impulse is built in code at start-up, not downloaded: about 1.8 s decay, warm (high end rolled off above 5 kHz), with a few early reflections at 15 to 30 ms for the arcades.
- **Send levels:**

| Sound | Send |
|---|---|
| Steps | −12 dB in the open court. −8 dB under the arcades, so they ring a little more there |
| Door thud | −4 dB |
| Interface | −18 dB |
| Beds | −24 dB |
| Music and bell | None |

- The square, once muffled, gets a −14 dB send, so it seems to leak in through the door.

### Ducking (proposal)

| When | What | How much | Fade down / back up |
|---|---|---|---|
| A panel is open | Music | −9 dB | 400 ms / 1.2 s |
| A panel is open | Beds | −3 dB | 400 ms / 1.2 s |
| `bell-far` strikes | Nothing | | |
| Mute | Everything | to silence | 150 ms |

Steps can't sound while a panel is open, because walking closes it.

### Keeping loops from being noticed

- **Different lengths.** The beds are 31, 37 and 23 s. These numbers share no factor, so the three line up again only after about 7 hours.
- **Seamless files.** Make each loop seamless in the file itself: generate 5 to 10 s longer than needed, then crossfade the tail into the head offline (equal-power, 1 to 2 s). Check by ear for a repeated cough, laugh or splash. Cut any that stand out, because one remembered sound gives a loop away.
- **Start points.** Start every bed at a random point in the file on each visit.
- **Rests in the music.** Play it twice through, then rest 45 to 90 s of silence before it fades back in. Loop it at a phrase end, picked by ear from the 120 s generation, not from a fixed time.
- **Birds** use a jittered timer: one event every 8 to 25 s, never the same clip twice running, never two birds at once, and the swifts no more than once a minute. Each plays at ±2 dB and ±3% speed.
- **The bell's** first strike comes no sooner than 90 s into the visit. After that, every 3 to 6 minutes.
- **Footsteps** are spread by speed as well as by take: ±1.5 dB and ±4% speed on each step. The two feet are kept as separate pools.

### Lamp flames

They are not worth it in the afternoon. A real oil lamp is nearly silent beyond a metre, and the arcades have 22 of them [check: the plan says 22 in one place and 23 in another]. For the evening, the only flame sound is the lantern you light, and only close to it. That way the sound responds to something you did.

---

## 4. Writing voice

The plan's line: "a friendly museum: short, accurate, sourced, a dry joke now and then."

### Five rules

1. **Say the point first.** One idea per sentence, short words, no preamble. A panel opens with at most 80 words before its first table or code block.
2. **Every number is exact and sourced.** Numbers come from the shared content folder. Each panel ends with its sources, and anything unchecked stays out.
3. **Name people and credit them warmly.** Each version of Sponza is someone's work. Describe what it is and when to use it, never what's wrong with its makers.
4. **At most one dry joke per panel.** It is never at a person's expense or the reader's, and never inside an instruction or an error that needs fixing.
5. **Write for developers, in plain words.** Say triangles, MB and GPU memory. No "stunning" and no "blazing". British spelling, as the plan and the README use.

### The door's plate

| State | Main line | Small line |
|---|---|---|
| Downloading | Bringing in the stones | 6.4 of 14.1 MB |
| Compiling shaders | Lighting the lamps | 31 of 48 |
| A file is slow | Bringing in the stones | One file is dawdling. Asking again. |
| Ready | Open the door | |
| Ready, without some sounds | Open the door | Some sounds will follow you in. |
| Ready, returning | Open the door | Welcome back. *Straight in* |
| Ready, arch address | Open the door | to The palace |
| Failed | The door won't budge | Something didn't load. Try again, or read instead. |
| Under the door, always | Get the model · Read instead | |

On the library page, for a visitor with no WebGPU: "This walk needs WebGPU, which this browser doesn't offer. Everything it would tell you is below."

### First-visit hints

| Where | Hint |
|---|---|
| Desktop, on arrival | Drag to look around. WASD or click the floor to walk. |
| Phone, on arrival | Drag to look. Tap the floor to walk, or press Next. |
| Any, after 15 s idle | Or press Next and we'll show you round. |
| Near the first tapestry | Click a tapestry to read it. (On a phone: Tap a tapestry to read it.) |
| A copied install line | Copied. Off you go. |

### Tapestry labels

| Tapestry | Title | One line |
|---|---|---|
| The palace | The palace | Begun in 1516 for customs, coin and more. Still standing. |
| Ours | Ours | 2.2 GB of files in, 13 MB out. |
| Which one to use | Which one to use | Start with Ultra-light. Here's when not to. |

### Panel openings

These were drafts. The text the sites use is in `content/stops.ts`, written from the research; where the two differ, that file is right.

**The palace** (75 words)

> This court is modelled on a real one: the atrium of the Sponza Palace. It was begun in 1516 as a customs house and a mint, among other jobs, and finished by 1520 or 1522, depending on whom you ask. A Latin inscription on one arch still promises honest scales. The palace came through the 1667 earthquake in its original form and now holds the state archive. Graphics people know it for another reason: a model of this courtyard has lit test renders since 2002 [check].

The research pass should add the city, Dubrovnik, with a source. It is not in PLAN.md or the README.

**Ours** (76 words)

> Intel's 2022 Sponza was matched to photographs of the real atrium. By our count it is 3.75 million triangles and 2.2 GB of files (Intel's zip is about 4 GB), which is a lot to ask of a browser. So we rebuilt it. Ultra-light is 13.2 MB and draws 0.70 million triangles, with AVIF textures. The upstairs capitals and the lion fountain became low-poly meshes with baked normal maps. On the way we repaired wrong tangents and closed a light leak behind the east door.

**Which one to use** (72 words)

> Start with Ultra-light. It is 13.2 MB, and beside Intel's original it is hard to tell apart at normal viewing distance. Move to Standard, 78.9 MB with all 3.75 million of Intel's triangles (our count), when you need to trust the geometry or study surfaces up close. Intel's original is 2.2 GB and is for offline ground truth: its textures want about 6 GB of GPU memory. Your phone would rather you didn't.

The table comes next, then this line from the README: a small download is not small in GPU memory, about 300 MB for Ultra-light once decoded.

---

## 5. Answers from Dennis (18 December 2026)

1. **Next ends at Get Sponza.** A "Get Sponza" button is also on screen at all times.
2. **The far wall carries the Latin inscription** with our translation, and the credits.
3. **There is no sound budget.** Best experience first, and sound can stream in. So the evening gets its own music, the music can be longer and at a higher rate, and the sizes in section 3 are a floor, not a limit.
4. **ElevenLabs is a paid account with commercial use.** A paid Suno account is there for music too.
5. **Counting:** npm download numbers, and install-line copies counted without cookies.
6. **The evening lantern is decided:** one unlit lantern by the pedestal brings on the evening.

---

## Concerns

- **The dollhouse has two jobs** (Get Sponza and the map), and a click can only do one. My answer is the one in beat 5: from a distance it opens Get Sponza, and only once that panel is open do its bays take you places. If that feels fussy, drop the bay clicks and keep the light-inside-the-house as a picture of where you are.
- **The lamp count** is 22; the plan is corrected.
- **The triangle count:** the README says "3.7 million" in its first line and 3.75 M in its table. Use 3.75 M everywhere.
- **The muffled square** should stay subtle. A heavy oak door lets very little through. If it is too loud, it will sound like a leak in the mix, not a town outside.
- **Panels "beside" the tapestry** can't be beside it on a phone. They become bottom sheets, and each arch's phone shot has to frame the tapestry into the top 40% of the screen.
- **The music was half the sound budget.** The budget is gone (answer 3), so the evening gets its own piece.
