// Reasoning-level (thinking effort) support for the Freebuff ACP adapter.
//
// Freebuff exposes reasoning through its /reasoning picker. The picker labels
// depend on the current model's ladder: DeepSeek V4 models use Instant /
// Balanced / High / Max for minimal / low / high / max, while other models
// use the general Minimal / Low / Balanced / High / Extra high / Max / Ultra.

export const REASONING_CONFIG_ID = "reasoning_effort";
export const REASONING_OPTION_NAME = "Reasoning effort";
export const DEFAULT_REASONING_EFFORT = "low";

// ACP option value -> label shown by T3 Code. The four levels below are the
// ladder of Freebuff's default free models. If another model lacks the chosen
// level, the session returns a clear error when it tries to apply it.
export const REASONING_CHOICES = Object.freeze([
  {
    value: "minimal",
    name: "Instant",
    description: "Turns thinking off. Freebuff answers as fast as it can.",
  },
  {
    value: "low",
    name: "Balanced",
    description: "Freebuff's usual balance of speed and thinking.",
  },
  {
    value: "high",
    name: "High",
    description: "More thinking for harder tasks.",
  },
  {
    value: "max",
    name: "Max",
    description: "Most thinking. Slowest.",
  },
]);

const DEEPSEEK_LABELS = Object.freeze({
  minimal: "Instant",
  low: "Balanced",
  medium: "Balanced",
  high: "High",
  xhigh: "Extra high",
  max: "Max",
  ultra: "Ultra",
});

const GENERAL_LABELS = Object.freeze({
  minimal: "Minimal",
  low: "Low",
  medium: "Balanced",
  high: "High",
  xhigh: "Extra high",
  max: "Max",
  ultra: "Ultra",
});

const KNOWN_LABELS = ["Extra high", "Minimal", "Instant", "Balanced", "High", "Low", "Max", "Ultra"];
const LABEL_PATTERN = new RegExp(`(${KNOWN_LABELS.join("|")})(?: \\(default\\))?`, "g");

export function isReasoningEffort(value) {
  return REASONING_CHOICES.some((choice) => choice.value === value);
}

/** ACP session/new and session/set_config_option payload for T3 Code. */
export function reasoningConfigOptions(currentValue = DEFAULT_REASONING_EFFORT) {
  const current = isReasoningEffort(currentValue) ? currentValue : DEFAULT_REASONING_EFFORT;
  return [
    {
      type: "select",
      id: REASONING_CONFIG_ID,
      name: REASONING_OPTION_NAME,
      description: "How much Freebuff thinks before it answers.",
      category: "thought_level",
      currentValue: current,
      options: REASONING_CHOICES.map((choice) => ({ ...choice })),
    },
  ];
}

export function isDeepSeekReasoningLadder(pickerLabels) {
  if (pickerLabels.includes("Instant")) return true;
  return (
    pickerLabels.includes("Balanced") &&
    !pickerLabels.includes("Low") &&
    !pickerLabels.includes("Minimal")
  );
}

/** Translate an ACP/Freebuff effort value to the label on this model's ladder. */
export function reasoningLabelFor(effort, pickerLabels) {
  const table = isDeepSeekReasoningLadder(pickerLabels) ? DEEPSEEK_LABELS : GENERAL_LABELS;
  return table[effort] ?? null;
}

/** Reverse translation, used to report the picker's current value back to T3. */
export function reasoningValueForLabel(label, pickerLabels) {
  const table = isDeepSeekReasoningLadder(pickerLabels) ? DEEPSEEK_LABELS : GENERAL_LABELS;
  return Object.keys(table).find((key) => table[key] === label) ?? null;
}

/**
 * Parse the fresh output produced after sending /reasoning. The picker renders
 * a header (`<model> • Reasoning`), a key hint, then the option labels in
 * order. The current option has a leading `›` and the model default may carry
 * a ` (default)` suffix.
 */
export function parseReasoningPicker(text) {
  const marker = "• Reasoning";
  const markerIndex = text.lastIndexOf(marker);
  if (markerIndex < 0) return null;
  const tail = text.slice(markerIndex + marker.length);
  const hint = tail.indexOf("Esc back");
  if (hint < 0) return null;

  const beforeMarker = text.slice(0, markerIndex);
  const lineStart = Math.max(beforeMarker.lastIndexOf("\n"), beforeMarker.lastIndexOf("\r")) + 1;
  const segments = beforeMarker
    .slice(lineStart)
    .split(/\s{2,}|▍/)
    .map((part) => part.trim())
    .filter(Boolean);
  const model = (segments.at(-1) || "Freebuff").replace(/^\/reasoning\s*/, "");

  const frame = tail.slice(hint + "Esc back".length);
  const options = [];
  let selectedLabel = null;
  LABEL_PATTERN.lastIndex = 0;
  let match;
  while ((match = LABEL_PATTERN.exec(frame)) !== null) {
    const label = match[1];
    const before = frame.slice(Math.max(0, match.index - 3), match.index);
    const selected = before.includes("›");
    if (!options.includes(label)) options.push(label);
    if (selected) selectedLabel = label;
  }
  if (options.length === 0) return null;
  return {
    model,
    options,
    selectedLabel,
    selectedIndex: selectedLabel === null ? -1 : options.indexOf(selectedLabel),
    currentValue: selectedLabel === null ? null : reasoningValueForLabel(selectedLabel, options),
  };
}

/** Read the selected label from the small redraw produced by an arrow key. */
export function selectedLabelFromOutput(delta, pickerLabels) {
  const marker = delta.lastIndexOf("›");
  if (marker < 0) return null;
  const rest = delta.slice(marker + 1).trimStart();
  const candidates = [...pickerLabels].sort((a, b) => b.length - a.length);
  return candidates.find((label) => rest.startsWith(label)) ?? null;
}
