# Overseer Mobile

Open the HTML file with its sibling repo fonts available. Use the layers button beside the clock on phones. Selecting a screen preview resets the sample sessions. Changing the theme keeps the current screen.

## Components

- **Sessions** uses a PC switcher, short-window meters, collapsible groups, session rows and a bottom action bar. Needs you moves rows out of their desktop groups until handled. The outlined badge shows the user's workflow status.
- **Chat** uses a pinned title bar, message history, markdown table, horizontally scrolling code and diff, tool disclosures, jump control and composer. The command card repeats the folder and command in a confirmation sheet. A second tap grants one run. Question cards use radio buttons, checkboxes or text.
- **Other views** share the top bar, full-width list items, form fields, bottom sheets and action bar. Pairing adds a camera viewport. The terminal adds a key strip. Usage and updates share progress bars. Lock screen alerts omit session details.

## Helmet

- **Placement.** Reserve 80 × 64 dp at the right of each top bar, before the menu. The head is about 54 dp tall. Home uses 136 × 100 dp over the Comic skyline or a plain header. Pair, pairing, empty and update views use one centered 228 × 200 dp slot in the 220 dp illustration. The lock screen belongs to Android.
- **State.** Follow the displayed session in chat. Elsewhere, talk while any session works. When none works, a pending answer takes precedence over idle. Face forward and hold for an answer. Drop 0.25 model units, close the jaw and dim to 48% when unreachable. Keep the labels and exclude the decoration from touch and accessibility.
- **Motion.** At distance 10 and scale 1.8, sway around yaw −0.7 and pitch 0.1 rad by ±0.16 and ±0.06 at 0.5 and 0.8 rad/s. Bob ±0.05 at 2.6 rad/s. Dart ±0.18 horizontally and ±0.06 vertically every 2.2–4 s with stiffness 26 and damping 8. Give idle darts a 40% chance of a 1.6 s glance. Ease speech over 0.6 s from 0.04 jaw opening, peaking at 0.9 with 11 and 3.7 rad/s beats.
- **Android.** Keep one transparent OpenGL ES 3.0 surface above the backdrop. Reuse `helmet.glb`, the jaw hinge and both shader passes from `viewer.js`. Scale between slots and settle into held poses in 180 ms. Cap drawing at 30 fps and pause when hidden. Reduced motion uses still three-quarter poses per state. Fall back to the flat head without WebGL 2.

## Session states

| State | Visual and action |
|---|---|
| Needs answer | Question bubble, accent label, pinned. Open the pending decision. |
| Ready | Bell, good label, pinned. Read the response. |
| Working | Static activity marks, info label. Stop replaces Send. |
| Idle | Clock, muted label. Send another prompt. |
| Suspended | Pause bars, muted label. Resume replaces the composer. |
| Outside host | Eye, warning label, read-only footer. Controls stay on the PC. |

## Contrast

Each triple gives the WCAG ratio to 1 on **bg / surface / raised**, in that order. Values use sRGB relative luminance before rounding. Icons share these foreground roles. Comic status bubbles use ink on text (18.15:1). The attention banner uses the button pair. Parchment uses the theme's darker bracket gold to keep small text legible.

| Role | Comic | Obsidian | Hoard | Ember | Frost | Parchment |
|---|---|---|---|---|---|---|
| text | 16.84 / 15.70 / 12.84 | 14.90 / 15.61 / 13.61 | 15.71 / 15.16 / 14.10 | 15.80 / 15.30 / 14.11 | 16.01 / 15.26 / 13.66 | 13.71 / 12.60 / 14.42 |
| muted | 11.35 / 10.58 / 8.65 | 6.15 / 6.45 / 5.62 | 5.54 / 5.34 / 4.97 | 5.55 / 5.38 / 4.96 | 6.11 / 5.83 / 5.22 | 5.58 / 5.13 / 5.87 |
| accent | 12.25 / 11.42 / 9.34 | 9.12 / 9.56 / 8.33 | 8.22 / 7.93 / 7.38 | 6.91 / 6.70 / 6.17 | 7.86 / 7.49 / 6.71 | 5.05 / 4.64 / 5.31 |
| good | 11.65 / 10.86 / 8.88 | 9.62 / 10.08 / 8.78 | 8.63 / 8.33 / 7.74 | 10.97 / 10.63 / 9.80 | 11.23 / 10.71 / 9.58 | 5.06 / 4.65 / 5.32 |
| bad | 8.16 / 7.61 / 6.22 | 6.43 / 6.74 / 5.88 | 5.61 / 5.41 / 5.04 | 5.61 / 5.44 / 5.01 | 6.55 / 6.25 / 5.59 | 5.11 / 4.69 / 5.37 |
| info | 10.59 / 9.87 / 8.07 | 10.32 / 10.82 / 9.43 | 12.08 / 11.66 / 10.84 | 12.15 / 11.77 / 10.85 | 7.41 / 7.07 / 6.33 | 5.04 / 4.63 / 5.30 |
| warn | 12.64 / 11.79 / 9.64 | 10.94 / 11.46 / 9.99 | 11.67 / 11.26 / 10.47 | 11.72 / 11.36 / 10.47 | 13.30 / 12.68 / 11.36 | 5.70 / 5.24 / 6.00 |
| onAccent on accent | 12.54 | 9.12 | 8.23 | 6.92 | 7.86 | 5.31 |

## Compose details

Use a stable message ID to keep the scroll anchor when tools expand, text streams or the keyboard opens. Give code its own horizontal scroll. Keep commands wrapped. Clamp titles to two lines and let metadata wrap at larger font scales. Use a clipped Canvas for the banner and speech tails. Rasterize the skyline pattern at device density. Disable the 160 ms ready cut for reduced motion.

This offline prototype simulates pairing, PC activity, dictation, photos, terminal input and updates. Android supplies the real status bar, gesture inset and notification layout. Keep notification content generic on the device.
