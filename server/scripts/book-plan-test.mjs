// Safety net for the photobook planner: plans fixed made-up books in every
// layout style and compares each spread with the recorded result, so a
// refactor can't silently change existing books.
//
//   npm run book-test --workspace server              check
//   npm run book-test --workspace server -- --update  record the current output
//                                                     (after an intended change)
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { planBook } from "../src/photobook/bookPlanner.js";
import { BOOK_LAYOUT_PACKS } from "../src/photobook/bookLayoutPacks.js";

const SNAPSHOTS = new URL("./book-plan-snapshots.json", import.meta.url);
const PRODUCTS = ["cewe-square-xl-gloss", "saal-a4-landscape"];

// --- Made-up stories (deterministic) ----------------------------------------

function makeStory(options) {
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  let stopNo = 0;
  const stop = (count, extra = {}) => {
    const n = ++stopNo;
    const photos = Array.from({ length: count }, (_, k) => {
      const portrait = rnd() < 0.35;
      return {
        id: `p${n}-${k}`,
        hash: `h${n}-${k}`,
        included: true,
        featured: rnd() < 0.05,
        width: portrait ? 3000 : 4000,
        height: portrait ? 4000 : 3000,
        thumbUrl: `/t/${n}-${k}`,
      };
    });
    return { id: `s${n}`, heading: `Abschnitt ${n}`, photos, infoCards: [], subheadings: [], embeds: [], ...extra };
  };
  const text = "Ein schöner Tag am See, an dem wir lange draußen waren. ".repeat(5);
  const card = (afterPhotoId, bookSize) => ({
    id: `c-${afterPhotoId}`,
    placeName: "Schloss Kalmar",
    summary: "Eine Burg am Wasser. Sie ist sehr alt.",
    facts: [{ label: "Gebaut", value: "1180" }],
    afterPhotoId,
    bookSize,
  });
  const sub = (id, style, afterPhotoId) => ({ id, title: `Tag ${id}`, subtitle: "Am Wasser", style, afterPhotoId });

  const stops = [
    stop(14),
    stop(9, { narrative: text }),
    stop(3),
    stop(22),
    stop(7, { pullQuote: "Nochmal!" }),
    stop(12),
  ];
  stops[0].infoCards = [card("p1-6", "full")];
  stops[3].subheadings = [sub("A", "line", "p4-7")];
  if (options === "cards") {
    // Compact info cards with a portrait photo, on either side.
    stops[0].infoCards = [{ ...card("p1-4", "compact"), bookCardStyle: "tall-left" }];
    stops[3].infoCards = [{ ...card("p4-9", "compact"), bookCardStyle: "tall-right", bookHostCount: 4 }];
  } else if (options === "opener") {
    // The tall-photo chapter opener and a rectangle heading.
    stops[1].bookChapterStyle = "tall";
    stops[3].subheadings.push(sub("D", "rect", "p4-5"));
  } else if (options) {
    stops[0].subheadings = [sub("B", "side", "p1-8")];
    stops[1].bookStartRight = true; // with a story text
    stops[2].bookStartRight = true; // photos only
    stops[3].subheadings.push(sub("C", "tile", "p4-12"));
    stops[4].infoCards = [card("p5-1", "compact")];
    stops[5].bookStartRight = true;
    stops[5].infoCards = [card("p6-11", "compact")];
  }
  return { title: "Testbuch", intro: "Hallo.", outro: "Tschüss.", stops };
}

// --- Fingerprints -----------------------------------------------------------

const round = (_, v) => (typeof v === "number" ? Math.round(v * 10) / 10 : v);

function fingerprint(spread) {
  const hash = createHash("sha256")
    .update(JSON.stringify({ elements: spread.elements, paper: spread.paper }, round))
    .digest("hex")
    .slice(0, 12);
  return `${spread.kind} ${spread.layoutId || ""} ${hash}`.replace(/ +/g, " ");
}

const results = {};
for (const product of PRODUCTS) {
  for (const pack of Object.keys(BOOK_LAYOUT_PACKS)) {
    for (const options of [false, true]) {
      const plan = planBook({ ...makeStory(options), bookLayoutPack: pack }, { product });
      results[`${product} / ${pack} / ${options ? "with section options" : "plain"}`] = [plan.cover, ...plan.spreads].map(fingerprint);
    }
    {
      const plan = planBook({ ...makeStory("cards"), bookLayoutPack: pack }, { product });
      results[`${product} / ${pack} / with portrait info cards`] = [plan.cover, ...plan.spreads].map(fingerprint);
    }
    {
      const plan = planBook({ ...makeStory("opener"), bookLayoutPack: pack }, { product });
      results[`${product} / ${pack} / with opener and rectangle options`] = [plan.cover, ...plan.spreads].map(fingerprint);
    }
  }
}

if (process.argv.includes("--update") || !existsSync(SNAPSHOTS)) {
  writeFileSync(SNAPSHOTS, JSON.stringify(results, null, 1) + "\n");
  console.log(`Recorded ${Object.keys(results).length} books.`);
} else {
  const expected = JSON.parse(readFileSync(SNAPSHOTS, "utf8"));
  let failed = 0;
  for (const name of new Set([...Object.keys(expected), ...Object.keys(results)])) {
    const a = expected[name] || [];
    const b = results[name] || [];
    const first = Array.from({ length: Math.max(a.length, b.length) }, (_, i) => i).find((i) => a[i] !== b[i]);
    if (first === undefined) continue;
    failed++;
    console.log(`CHANGED  ${name}\n         first difference at spread ${first}: expected "${a[first]}", got "${b[first]}"`);
  }
  console.log(failed ? `${failed} of ${Object.keys(results).length} books changed.` : `All ${Object.keys(results).length} books unchanged.`);
  process.exitCode = failed ? 1 : 0;
}
