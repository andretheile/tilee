// Model names: what the hub keeps as a
// setting and what the runner passes to a CLI after its own model switch. The hub
// (hub/src/shared/model-names.ts) and the runner (runner/src/model-names.ts) each have this file,
// the same byte for byte (runner/test/model-names.test.ts compares them), so that a name the hub
// keeps is a name the runner runs, and the other way round.

/** The longest model name, in characters. */
export const MODEL_NAME_MAX = 128;
/** At most this many parts between slashes (`openrouter/anthropic/claude-sonnet-4` has three). */
export const MODEL_NAME_PARTS = 4;

/**
 * One part of a name: it starts with a letter or a digit, so that it is never read as an option;
 * then letters, digits, ".", "_", ":", "-", and brackets for names such as `sonnet[1m]`.
 */
const PART = /^[A-Za-z0-9][A-Za-z0-9._:[\]-]*$/;

/**
 * The agents that take a name of the form `provider/model`, and which such names: OpenCode always
 * (its `--model` is `provider/model`); Codex only for its local providers (`--oss`). Every other
 * agent takes no "/" at all.
 */
const WITH_PROVIDER: Readonly<Record<string, RegExp>> = {
  opencode: /^[^/]+\/./,
  codex: /^(?:ollama|lmstudio)\/./,
};

/** Why a name is refused: its form, its length, a "/" where the agent takes none, or no provider where it needs one. */
export type ModelNameProblem = 'form' | 'length' | 'slash' | 'provider';

/** Null when `name` is a model name for `agent`; else what is wrong with it. */
export function modelNameProblem(agent: string, name: string): ModelNameProblem | null {
  if (name.length === 0 || name.length > MODEL_NAME_MAX) return 'length';
  const parts = name.split('/');
  // No empty part (no leading, trailing or double "/"), none that starts with "." or "-", no
  // whitespace or control character, no "..", and nothing that looks like a scheme (`http:/x`).
  if (parts.length > MODEL_NAME_PARTS || !parts.every((part) => PART.test(part))) return 'form';
  if (name.includes('..') || name.includes(':/')) return 'form';
  const rule = Object.hasOwn(WITH_PROVIDER, agent) ? WITH_PROVIDER[agent]! : null;
  if (parts.length > 1 && !rule?.test(name)) return 'slash';
  if (agent === 'opencode' && parts.length === 1) return 'provider';
  return null;
}

/** Whether `name` is a model name for `agent`. */
export function isModelName(agent: string, name: unknown): boolean {
  return typeof name === 'string' && modelNameProblem(agent, name) === null;
}

/** The refusal's sentence (English; the hub's and the runner's messages for developers and logs). */
export function modelNameText(agent: string, problem: ModelNameProblem): string {
  switch (problem) {
    case 'length':
      return `a model name has 1 to ${MODEL_NAME_MAX} characters`;
    case 'slash':
      return agent === 'codex'
        ? 'Codex takes a "/" only for its local providers: ollama/<model> or lmstudio/<model>'
        : 'this agent takes a model name without "/"';
    case 'provider':
      return 'OpenCode takes a model as provider/model, such as openrouter/anthropic/claude-sonnet-4';
    default:
      return `letters, digits, ".", "_", ":", "-", "[" and "]", each part starting with a letter or digit, at most ${MODEL_NAME_PARTS} parts with "/" between them, no ".." and no ":/"`;
  }
}
