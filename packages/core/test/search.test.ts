import { describe, expect, it } from "vitest";
import {
  approximateSubstringEdits,
  createSearchIndex,
  fuzzyPrefilter,
  normalizeSearchText,
  passesPrefilter,
  searchTerms,
} from "../src/search";

const CATALOG = [
  { barcode: "1234", name: "Leche entera 1L" },
  { barcode: "5678", name: "Pan lactal 460g" },
  { barcode: "7790001000101", name: "Yerba mate 1kg" },
  { barcode: "7790001000102", name: "Azúcar 1kg" },
  { barcode: "7790001000103", name: "Aceite de girasol 900ml" },
  { barcode: "7790001000104", name: "Arroz largo fino 1kg" },
  { barcode: "7790001000105", name: "Fideos spaghetti 500g" },
  { barcode: "7790001000106", name: "Galletitas surtidas 300g" },
  { barcode: "7790001000107", name: "Gaseosa cola 2.25L" },
  { barcode: "7790001000108", name: "Queso cremoso x kg" },
  { barcode: "7790001000109", name: "Coca-Cola 1.5L" },
  { barcode: "7790001000110", name: "Coca-Cola Zero 500ml" },
  { barcode: "7790001000111", name: "Yerba Playadito 500g" },
  { barcode: "7790001000112", name: "Yerba Taragüi 1kg" },
  { barcode: "7790001000113", name: "Leche descremada La Serenísima 1L" },
  { barcode: "7790001000114", name: "Dulce de leche Sancor 400g" },
  { barcode: "7790001000115", name: "Fideos tirabuzón Matarazzo 500g" },
  { barcode: "7790001000116", name: "Jamón cocido x kg" },
  { barcode: "7790001000117", name: "Pañales Pampers M x30" },
  { barcode: "7790001000118", name: "Ñoquis de papa 500g" },
  { barcode: "7790001000119", name: "Galletitas Oreo 118g" },
];

const index = createSearchIndex(CATALOG, {
  text: (p) => p.name,
  code: (p) => p.barcode,
});
const names = (query: string, limit?: number) =>
  index.search(query, limit).map((p) => p.name);

describe("normalizeSearchText / searchTerms", () => {
  it("drops accents and ñ, lowercases and turns punctuation into spaces", () => {
    expect(normalizeSearchText("Azúcar Ñoquis  Coca-Cola")).toBe(
      "azucar noquis coca cola",
    );
    expect(searchTerms("  Dulce, de leche! ")).toEqual(["dulce", "de", "leche"]);
    expect(searchTerms(" - ")).toEqual([]);
  });

  it("keeps decimal numbers as one token whatever the separator", () => {
    expect(normalizeSearchText("Gaseosa 2.25L")).toBe("gaseosa 225l");
    expect(normalizeSearchText("2,25")).toBe("225");
  });
});

describe("fuzzyPrefilter", () => {
  it("lists the distinct letter pairs and how many must survive", () => {
    expect(fuzzyPrefilter("azucar", 1)).toEqual({
      bigrams: ["az", "zu", "uc", "ca", "ar"],
      minShared: 2,
    });
    expect(fuzzyPrefilter("galletitas", 2)).toEqual({
      bigrams: ["ga", "al", "ll", "le", "et", "ti", "it", "ta", "as"],
      minShared: 3,
    });
    expect(fuzzyPrefilter("leche", 0)).toEqual({ bigrams: [], minShared: 0 });
  });

  it("never rejects a text within the edit budget, swaps included", () => {
    const damaged = [
      "fidoes", // swap in the middle
      "ifdeos", // swap at the start
      "fideo", // deletion at the end
      "ideos", // deletion at the start
      "fixdeos", // insertion
      "fideas", // substitution
      "xxfideosxx", // inside a longer text
    ];
    const one = fuzzyPrefilter("fideos", 1);
    for (const text of damaged) {
      expect(passesPrefilter(one, text), text).toBe(true);
    }
    const two = fuzzyPrefilter("galletitas", 2);
    for (const text of ["galetita", "galletotas", "gallettias", "agllettias"]) {
      expect(passesPrefilter(two, text), text).toBe(true);
    }
  });

  it("rejects texts that share too few pairs", () => {
    const one = fuzzyPrefilter("fideos", 1);
    expect(passesPrefilter(one, "yerbamate1kg")).toBe(false);
    expect(passesPrefilter(one, "galletitas300g")).toBe(false);
  });
});

describe("approximateSubstringEdits", () => {
  it("counts the single edit kinds", () => {
    expect(approximateSubstringEdits("azucar", "azucar", 1)).toBe(0);
    expect(approximateSubstringEdits("asucar", "azucar", 1)).toBe(1); // substitute
    expect(approximateSubstringEdits("galetitas", "galletitas", 1)).toBe(1); // missing
    expect(approximateSubstringEdits("gallletitas", "galletitas", 1)).toBe(1); // extra
    expect(approximateSubstringEdits("fidoes", "fideos", 1)).toBe(1); // swap
  });

  it("matches anywhere inside the text, cheapest alignment wins", () => {
    expect(approximateSubstringEdits("cremozo", "quesocremoso", 1)).toBe(1);
    expect(approximateSubstringEdits("leche", "dulcedeleche", 0)).toBe(0);
  });

  it("refuses when the budget is exceeded", () => {
    expect(approximateSubstringEdits("panal", "pan", 1)).toBe(-1);
    expect(approximateSubstringEdits("gato", "perro", 2)).toBe(-1);
    expect(approximateSubstringEdits("galetita", "galletitas", 0)).toBe(-1);
  });
});

describe("createSearchIndex — accents, typos and word order", () => {
  it("ignores missing accents and ñ", () => {
    expect(names("azucar")).toEqual(["Azúcar 1kg"]);
    expect(names("noquis")).toEqual(["Ñoquis de papa 500g"]);
    expect(names("taragui")).toEqual(["Yerba Taragüi 1kg"]);
  });

  it("tolerates one typo on words of five letters or more", () => {
    expect(names("asucar")).toEqual(["Azúcar 1kg"]);
    expect(names("galetitas")).toEqual([
      "Galletitas Oreo 118g",
      "Galletitas surtidas 300g",
    ]);
    expect(names("fidoes")).toEqual([
      "Fideos spaghetti 500g",
      "Fideos tirabuzón Matarazzo 500g",
    ]);
    expect(names("gaseoza")).toEqual(["Gaseosa cola 2.25L"]);
  });

  it("does not stretch short words into typos", () => {
    // "pan" is a whole word of one name and starts "pañales" in another:
    // the whole word ranks first, and no typo budget is involved.
    expect(names("pan")).toEqual(["Pan lactal 460g", "Pañales Pampers M x30"]);
    // "pañal" folds to "panal", which needs two edits to become "pan".
    expect(names("pañal")).toEqual(["Pañales Pampers M x30"]);
    // Four letters: "coca" must not reach "cola" or "cocido".
    expect(names("coca")).toEqual(["Coca-Cola 1.5L", "Coca-Cola Zero 500ml"]);
  });

  it("matches every word, in any order, skipping stop words", () => {
    expect(names("yerba 1kg")).toEqual(["Yerba mate 1kg", "Yerba Taragüi 1kg"]);
    expect(names("1kg yerba")).toEqual(["Yerba mate 1kg", "Yerba Taragüi 1kg"]);
    expect(names("dulce leche")).toEqual(["Dulce de leche Sancor 400g"]);
    expect(names("aceite girasol")).toEqual(["Aceite de girasol 900ml"]);
    expect(names("yerba 500")).toEqual(["Yerba Playadito 500g"]);
  });

  it("requires every term to match", () => {
    expect(names("yerba oreo")).toEqual([]);
    expect(names("leche 2kg")).toEqual([]);
  });
});

describe("createSearchIndex — typing and ranking", () => {
  it("matches prefixes while typing and puts names that start with the term first", () => {
    expect(names("lech")).toEqual([
      "Leche entera 1L",
      "Leche descremada La Serenísima 1L",
      "Dulce de leche Sancor 400g",
    ]);
    expect(names("queso crem")).toEqual(["Queso cremoso x kg"]);
  });

  it("only matches word starts for one- and two-letter terms", () => {
    expect(names("le")).toEqual([
      "Leche entera 1L",
      "Leche descremada La Serenísima 1L",
      "Dulce de leche Sancor 400g",
    ]);
    // "co" starts "coca", "cola" and "cocido" but is inside "cremoso" etc.
    // Names starting with the term come first, then the shorter name.
    expect(names("co")).toEqual([
      "Coca-Cola 1.5L",
      "Coca-Cola Zero 500ml",
      "Jamón cocido x kg",
      "Gaseosa cola 2.25L",
    ]);
  });

  it("ranks whole-word matches above prefixes and prefixes above infixes", () => {
    // "cola" is the second word of all three, so the shorter name wins.
    expect(names("cola")).toEqual([
      "Coca-Cola 1.5L",
      "Gaseosa cola 2.25L",
      "Coca-Cola Zero 500ml",
    ]);
    // "yerb" starts a word (0.9) in the yerbas; "erba" is only inside (0.6).
    const hits = index.searchWithScores("erba");
    expect(hits.map((hit) => hit.score)).toEqual([0.6, 0.6, 0.6]);
    expect(index.searchWithScores("yerb")[0]!.score).toBe(0.9);
  });

  it("finds words typed without the space between them", () => {
    expect(names("cocacola")).toEqual(["Coca-Cola 1.5L", "Coca-Cola Zero 500ml"]);
    expect(names("coca cola")).toEqual(["Coca-Cola 1.5L", "Coca-Cola Zero 500ml"]);
    expect(names("yerbamate")).toEqual(["Yerba mate 1kg"]);
    expect(names("cocakola")).toEqual(["Coca-Cola 1.5L", "Coca-Cola Zero 500ml"]);
  });

  it("honours the limit and exposes scores", () => {
    expect(names("yerba", 2)).toHaveLength(2);
    const hits = index.searchWithScores("yerba");
    expect(hits).toHaveLength(3);
    expect(hits[0]!.score).toBe(1);
    expect(hits.every((hit) => hit.item.name.startsWith("Yerba"))).toBe(true);
  });

  it("returns nothing for an empty query", () => {
    expect(names("")).toEqual([]);
    expect(names("   ")).toEqual([]);
    expect(names("-")).toEqual([]);
  });
});

describe("createSearchIndex — product codes", () => {
  it("puts an exact barcode first, then codes starting with the digits, then names", () => {
    expect(names("1234")).toEqual(["Leche entera 1L"]);
    // Codes 7790001000101 … 7790001000109, listed in code order.
    expect(names("779000100010")).toEqual([
      "Yerba mate 1kg",
      "Azúcar 1kg",
      "Aceite de girasol 900ml",
      "Arroz largo fino 1kg",
      "Fideos spaghetti 500g",
      "Galletitas surtidas 300g",
      "Gaseosa cola 2.25L",
      "Queso cremoso x kg",
      "Coca-Cola 1.5L",
    ]);
    const hits = index.searchWithScores("7790001000101");
    expect(hits[0]!.item.name).toBe("Yerba mate 1kg");
    expect(hits[0]!.score).toBe(2);
  });

  it("still matches numbers inside names", () => {
    // All prefixes of "500g"/"500ml": earlier word first, then shorter name.
    expect(names("500")).toEqual([
      "Yerba Playadito 500g",
      "Fideos spaghetti 500g",
      "Ñoquis de papa 500g",
      "Coca-Cola Zero 500ml",
      "Fideos tirabuzón Matarazzo 500g",
    ]);
    // A short number only matches word starts ("1kg", "1.5L", "118g"), never
    // the "1" inside "x30" or "500g"; earlier word first, then shorter name.
    expect(names("1")).toEqual([
      "Azúcar 1kg",
      "Coca-Cola 1.5L",
      "Yerba mate 1kg",
      "Leche entera 1L",
      "Yerba Taragüi 1kg",
      "Galletitas Oreo 118g",
      "Arroz largo fino 1kg",
      "Leche descremada La Serenísima 1L",
    ]);
  });

  it("hits an alphanumeric code typed whole, but never narrows by its prefix", () => {
    const skus = createSearchIndex(
      [
        { name: "Pañales Pampers M x30", sku: "AB-123" },
        { name: "Pañales Pampers G x30", sku: "AB-124" },
      ],
      { text: (p) => p.name, code: (p) => p.sku },
    );
    expect(skus.searchWithScores("AB-123")).toEqual([
      { item: { name: "Pañales Pampers M x30", sku: "AB-123" }, score: 2 },
    ]);
    expect(skus.search("ab 123")).toHaveLength(1);
    expect(skus.search("AB-12")).toEqual([]);
    expect(skus.search("AB")).toEqual([]);
  });

  it("works without a code accessor and with aliases in the text", () => {
    const withAliases = createSearchIndex(
      [
        { name: "Gaseosa cola 2.25L", aliases: ["coca"] },
        { name: "Yerba mate 1kg", aliases: [] },
      ],
      { text: (p) => [p.name, ...p.aliases] },
    );
    expect(withAliases.search("coca").map((p) => p.name)).toEqual([
      "Gaseosa cola 2.25L",
    ]);
    expect(withAliases.search("1234")).toEqual([]);
  });
});
