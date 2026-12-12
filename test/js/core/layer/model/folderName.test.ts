// core/layer/model/folderName — the folder-name pure functions (single home).
//
// A folder name is a short label read on a list row; the functions here own the
// NFC/whitespace/case folding, the code-point length, and the length cap. They
// were extracted from the folder-layout domain so name logic has one home.
import { describe, expect, it } from "vitest";
import {
  FOLDER_NAME_MAX,
  folderNameLength,
  folderNameTooLong,
  normalizeFolderName,
} from "#core/layer/index.js";
import { folderDisplayName } from "#core/layer/model/folderName.js";

describe("normalizeFolderName", () => {
  it("folds NFC, whitespace and case", () => {
    expect(normalizeFolderName("  Roads\tRoads  ")).toBe("roads roads");
    expect(normalizeFolderName("ROADS")).toBe("roads");
    expect(normalizeFolderName("  roads ")).toBe("roads");
  });

  it("folds the Unicode spaces a pasted name carries", () => {
    // The JS \s class covers every Unicode White_Space code point, so a name
    // pasted from rich text or a CJK input method folds like an ASCII one.
    for (const space of [
      "\u00a0",
      "\u1680",
      "\u2003",
      "\u2028",
      "\u2029",
      "\u202f",
      "\u205f",
      "\u3000",
    ]) {
      expect(normalizeFolderName(`A${space}B`), JSON.stringify(space)).toBe("a b");
    }
  });

  it("treats the two hosts' whitespace union as one class", () => {
    // Python's \s folds U+001C-U+001F / U+0085 and keeps U+FEFF; JS's \s is
    // the other way round. A folder name is a cross-stack identity key, so
    // both sides fold the union instead of their own host default.
    for (const space of ["\uFEFF", "\u001C", "\u001D", "\u001E", "\u001F", "\u0085"]) {
      expect(normalizeFolderName(`A${space}B`), JSON.stringify(space)).toBe("a b");
    }
  });
});

describe("folderDisplayName", () => {
  it("trims the display name (the row label is never whitespace-padded)", () => {
    expect(folderDisplayName("  Roads  ")).toBe("Roads");
    expect(folderDisplayName("\uFEFF\u001C Roads \u0085")).toBe("Roads");
    expect(folderDisplayName("")).toBe("");
  });
});

describe("folderNameLength", () => {
  it("folds NFC, collapses whitespace, trims, counts code points", () => {
    expect(folderNameLength("e\u0301")).toBe(1);
    expect(folderNameLength("  Roads\tRoads  ")).toBe(11);
    expect(folderNameLength("\u{1F600}")).toBe(1);
    expect(folderNameLength("  A\u3000B  ")).toBe(3);
    const maxName = "a".repeat(FOLDER_NAME_MAX);
    expect(folderNameLength(`\uFEFF${maxName}`)).toBe(FOLDER_NAME_MAX);
    expect(folderNameLength(`\u001C${maxName}`)).toBe(FOLDER_NAME_MAX);
    expect(folderNameLength("")).toBe(0);
  });
});

describe("folderNameTooLong", () => {
  it("is the single cap decision point", () => {
    const atMax = "a".repeat(FOLDER_NAME_MAX);
    expect(folderNameTooLong(atMax)).toBe(false);
    expect(folderNameTooLong(`${atMax}b`)).toBe(true);
    // Padding in either host's whitespace cannot disguise a name at the cap.
    for (const space of ["\uFEFF", "\u001C", "\u0085"]) {
      expect(folderNameTooLong(`${space}${atMax}`), JSON.stringify(space)).toBe(false);
      expect(folderNameTooLong(`${space}${atMax}b`)).toBe(true);
    }
  });
});
