import assert from "node:assert/strict";
import test from "node:test";
import { matchesQuery } from "./search.js";

const note = "제목\n영수증\n주문 번호 1,234\n전화 010-1234-5678\n금액 １２３４５원\n뒷부분 코드 998877";

test("finds numbers separated by commas and hyphens", () => {
  assert.equal(matchesQuery(note, "1234"), true);
  assert.equal(matchesQuery(note, "01012345678"), true);
  assert.equal(matchesQuery(note, "010-1234"), true);
});

test("finds fullwidth digits and numbers beyond the preview", () => {
  assert.equal(matchesQuery(note, "12345"), true);
  assert.equal(matchesQuery(note, "998877"), true);
});

test("finds tags and titles", () => {
  assert.equal(matchesQuery(note, "영수증"), true);
  assert.equal(matchesQuery(note, "없는태그"), false);
});

test("does not treat a short digit inside words as a numeric query", () => {
  assert.equal(matchesQuery("회의록 12시", "회의 99"), false);
  assert.equal(matchesQuery("회의록 12시", "회의"), true);
});
