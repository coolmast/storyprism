# Photo counts: what each number means

Several numbers called "number of photos" exist in the planner and the
preview. They differ on purpose, and mixing them up caused real bugs (Anne
spreads whose +/- button did nothing or jumped by two). This page says which
number is which, and how to test that they stay consistent.

## The numbers

| Name | Where | Counts | Used for |
| --- | --- | --- | --- |
| `photoCount` | plan spread, kind `photos` | real photos drawn on the spread | the **shown** badge ("6 📷") |
| `cellCount` | plan spread, kind `photos` | photos **plus heading squares** (Anne's square / wide "rect" sub-headings sit in the grid as cells) | what a **pin** counts, and what -/+ work on (`data-count`) |
| `bookSpreadCounts[i].count` | stop, saved | cells (= `cellCount`) of the i-th photo spread of that stop; `null` = automatic | the user's pin. Saved up to `MAX_SPREAD_PIN` (`photobook/spreadCounts.js`, the fullest layout of any style: 22 in Anne). A lower cap once dropped pins above 10 on save |
| `host.count` | plan spread, kind `info` | photos **beside** a compact info card. A portrait card that takes one of them as its own picture still counts it; otherwise the card's own picture is not counted | badge and -/+ next to a card |
| `card.bookHostCount` | info card, saved | the pin for `host.count`; min 2, max `HOST_MAX` (Anne 12, other styles 5); `NULL` = automatic | |
| `startCounts.leftMax` / `.rightMax` | plan spread, kind `shared` | how many photos each page can still take: the left page only what the previous section has in its last run, the right page what comes before the next placeholder. The preview disables "+" at that number | |
| `openerCounts.count` | plan spread, kind `chapter` (tall-photo opener) | the tall photo plus the grid beside it; `min` 3, `max` what the layout / the section allows; `pinned` once the user set `bookChapterCount` | badge and -/+ on the opener |
| `startCounts.left` / `.right` | plan spread, kind `shared` | photos on the left page (previous section's last ones) / right page (the new section's first ones; `null` when a story text takes the page) | badge and -/+ for a section that starts on the right page |
| `stop.bookStartLeftCount` / `bookStartRightCount` | stop, saved | pins for the two numbers above; max 12 in Anne, 5 elsewhere; `NULL` = automatic | |

The rule behind the table: **the number the user sees is the photos; the
number a click works on is the number the planner pins.** For most spreads
they are equal. They differ when a heading square is in the grid
(`cellCount = photoCount + squares`). A -/+ button that works on `photoCount`
asks for a count that is off by the squares, and the spread jumps or stays.

## Rules for code

1. A count shown or sent by the preview comes from a plan field
   (`photoCount`, `cellCount`, `host.count`, `startCounts`), never from
   counting elements or placeholders again in the preview.
2. Pins are positional per stop. Spreads nobody pinned are `null` in what the
   preview sends back; sending the current count of every spread would pin
   them all.
3. A pin the planner cannot honour is clamped **and** reported in
   `plan.notes` (`{ stop, spread, asked, got, why }`). Silent clamping makes a
   button look broken. If a -/+ step can never work, the preview disables the
   button (for example "-" on a two-cell spread that holds a heading square).
   The -/+ group is shown on **every** spread (intro, openers, info cards,
   route maps, blank pages too); where the count cannot be set the buttons are
   disabled, and every disabled button explains why in a tooltip (on its
   `bp-tip` wrapper: browsers show no tooltip on a disabled button itself).
   `count-test` check 3b enforces both.
4. New pin fields are nullable columns added with `ensureColumn`, `NULL` =
   automatic, so existing books plan exactly as before.
5. Planner changes stay opt-in or leave `book-test` snapshots untouched.

## "To previous" on a lone photo

A photo spread with a single photo (not the stop's first spread) shows
"◀ To previous" in the preview, unless the previous spread is already full.
It is not a new mechanism: it sends the same pin as "+" on the previous spread
(`prev.cellCount + 1`, later spreads automatic). count-test check 4b plans that
pin for every such spread and requires the count, no lost photo, and that the
preview shows the button exactly when it can work.

## How to test

```
npm run count-test --workspace server          # 60 random books, a few seconds
COUNT_TEST_BOOKS=2000 npm run count-test --workspace server   # before a bigger change
npm run book-test  --workspace server          # existing books unchanged
npm run smoke-test --workspace server          # browser: the -/+ buttons really click
```

`server/scripts/book-count-test.mjs` plans random books (1-30 photos per
section, all five layout styles, sub-headings of every kind, compact cards
with and without a portrait photo, start-on-right sections, random pins) and
checks:

0. every pin the preview can offer (up to the fullest layout, 22 in Anne) survives save and load;
1. no photo is lost, none is on two photo spreads, and no sub-heading is lost;
2. `photoCount` equals the photos really drawn; `cellCount >= photoCount`;
3. the preview's `data-count` is `cellCount`, its badge is `photoCount`, and
   a pinned spread's saved entry is `cellCount`;
4. a "+" or "-" click (pin `cellCount ± 1`, all others unpinned) yields that
   many cells, or a `plan.notes` entry says why not;
5. `host.count` is the photos beside the card (drawn, or drawn minus the
   card's own picture);
6. for a right-page start, left plus right is what is drawn.

It was checked against the old bugs: putting the +/- back on `photoCount`,
saving pins from `photoCount`, or dropping squares from `cellCount` each make
it fail.

**When you touch** the planner's spread building, `bookPreview.js` controls,
or add a pin or a count display: run `count-test` (with a few hundred books),
`book-test`, and add the new number to the table above **and** a check to the
script. A new count with no check in `book-count-test.mjs` is how this bug
came back.

## Checking by hand (Anne, in the browser)

Use a section with a heading square (sub-heading style "square" or "wide")
in an Anne book, open the book preview, and on the spread that holds the
square press "+" then "-" repeatedly. The badge must change by one each time
and return to its start; "Auto" must clear the pin. Try the same on the
spread next to it, which must not become pinned.
