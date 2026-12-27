import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_REASONING_EFFORT,
  parseReasoningPicker,
  reasoningConfigOptions,
  reasoningLabelFor,
  reasoningValueForLabel,
  selectedLabelFromOutput,
} from "../src/reasoning.mjs";

const DEEPSEEK_PICKER =
  "  ✕ End session    DeepSeek V4.1 Flash Fast • Reasoning" +
  "                                                                                                                            " +
  "↑↓ choose · Enter save · Esc back                                                                                                                                " +
  "Instant  › Balanced (default)    High           Max                                                                                                                                                         ";

const GENERAL_PICKER =
  "GPT Model • Reasoning    ↑↓ choose · Enter save · Esc back    Minimal    Low  › Balanced    High           Max";

test("reasoning config option is a T3 thought_level select", () => {
  const options = reasoningConfigOptions();
  assert.equal(options.length, 1);
  assert.equal(options[0].id, "reasoning_effort");
  assert.equal(options[0].category, "thought_level");
  assert.equal(options[0].type, "select");
  assert.equal(options[0].currentValue, DEFAULT_REASONING_EFFORT);
  assert.deepEqual(options[0].options.map((choice) => choice.value), ["minimal", "low", "high", "max"]);
  assert.equal(reasoningConfigOptions("high")[0].currentValue, "high");
  assert.equal(reasoningConfigOptions("bogus")[0].currentValue, DEFAULT_REASONING_EFFORT);
});

test("parseReasoningPicker reads the DeepSeek ladder and selected default", () => {
  const picker = parseReasoningPicker(DEEPSEEK_PICKER);
  assert.deepEqual(picker, {
    model: "DeepSeek V4.1 Flash Fast",
    options: ["Instant", "Balanced", "High", "Max"],
    selectedLabel: "Balanced",
    selectedIndex: 1,
    currentValue: "low",
  });
});

test("parseReasoningPicker reads a general ladder with medium labelled Balanced", () => {
  const picker = parseReasoningPicker(GENERAL_PICKER);
  assert.equal(picker.model, "GPT Model");
  assert.deepEqual(picker.options, ["Minimal", "Low", "Balanced", "High", "Max"]);
  assert.equal(picker.selectedLabel, "Balanced");
  assert.equal(picker.currentValue, "medium");
});

test("parseReasoningPicker returns null until the picker is complete", () => {
  assert.equal(parseReasoningPicker("nothing here"), null);
  assert.equal(parseReasoningPicker("Model • Reasoning ↑↓ choose"), null);
});

test("reasoningLabelFor understands DeepSeek and general ladders", () => {
  const deepseek = ["Instant", "Balanced", "High", "Max"];
  const general = ["Minimal", "Low", "Balanced", "High", "Max", "Extra high", "Ultra"];
  assert.equal(reasoningLabelFor("minimal", deepseek), "Instant");
  assert.equal(reasoningLabelFor("low", deepseek), "Balanced");
  assert.equal(reasoningLabelFor("high", deepseek), "High");
  assert.equal(reasoningLabelFor("max", deepseek), "Max");
  assert.equal(reasoningLabelFor("minimal", general), "Minimal");
  assert.equal(reasoningLabelFor("low", general), "Low");
  assert.equal(reasoningLabelFor("medium", general), "Balanced");
  assert.equal(reasoningLabelFor("xhigh", general), "Extra high");
  assert.equal(reasoningValueForLabel("Balanced", deepseek), "low");
  assert.equal(reasoningValueForLabel("Balanced", general), "medium");
  assert.equal(reasoningLabelFor("nonsense", general), null);
});

test("selectedLabelFromOutput reads arrow-key redraws", () => {
  const deepseek = ["Instant", "Balanced", "High", "Max"];
  assert.equal(selectedLabelFromOutput("› Instant  Balanced (default)", deepseek), "Instant");
  assert.equal(selectedLabelFromOutput("  Instant› Max", deepseek), "Max");
  assert.equal(selectedLabelFromOutput("  Balanced (default)› High", ["Balanced", "High"]), "High");
  assert.equal(selectedLabelFromOutput("no marker", deepseek), null);
});
