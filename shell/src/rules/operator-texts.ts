// The texts that the operator of a server may give it, by their names and their addresses.

/**
 * The operator's texts: the privacy notice, the imprint and the
 * terms of use. Each is a file the operator names, read at start and shown as written at its addresses,
 * and served by the hub at `GET /api/<text>`. A further text is one more entry here and in the lists
 * that follow from it (crates/hub, shell/src/parts/Foot.tsx and Notices.tsx).
 */
export const OPERATOR_TEXTS = ['imprint', 'privacy', 'terms'] as const;
export type OperatorTextName = (typeof OPERATOR_TEXTS)[number];

/**
 * Each text's addresses: its own, and its German twin where it has one. All are reserved handles,
 * so that the hub serves them as the shell's.
 */
export const OPERATOR_TEXT_ADDRESSES: Readonly<Record<OperatorTextName, readonly string[]>> = {
  imprint: ['imprint', 'impressum'],
  privacy: ['privacy'],
  terms: ['terms', 'nutzungsbedingungen'],
};
