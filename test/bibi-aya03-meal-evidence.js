"use strict";
// AYA03: synthetic post-extraction evidence boundary, not live OCR/import or E2E acceptance.
const assert = require("node:assert/strict");
const {test} = require("node:test");
const {importedMealEvidence} = require("../server/smart-import-hotel-review");
const {compactMealLabel} = require("../gt63-core/presentation-view-model");

const cases = [
  ["Breakfast included", "Breakfast included", "Breakfast included", "Закуска"],
  ["Half Board", "Half Board", "Half Board", "Полупансион"],
  ["Breakfast and dinner", "Breakfast and dinner included", "Breakfast and dinner", "Закуска и вечеря"],
  [null, null, "", "Хранене за потвърждение"],
  ["Breakfast and dinner", "Breakfast and dinner", "", "Хранене за потвърждение"],
  ["Breakfast included", null, "", "Хранене за потвърждение"]
];
for (const [meal, quote, expected, label] of cases) {
  test(`AYA03 source evidence: ${JSON.stringify([meal,quote])}`, () => {
    const hotel = {id:"synthetic-hotel",meal};
    const result = importedMealEvidence(hotel,{mealSourceText:quote});
    assert.equal(result.meal,expected);
    assert.equal(result.mealSourceText,expected ? quote : undefined);
    assert.equal(compactMealLabel(result.meal),label);
    assert.equal(result.id,hotel.id);
    assert.equal(hotel.meal,meal);
  });
}
