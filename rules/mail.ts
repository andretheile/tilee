// The mailbox a person connects for their assistant: what the hub takes of it and the workspace's
// runner opens (hub/src/mailboxes-api.ts, runner/src/mail.ts).

/**
 * A server's name as a mailbox takes it: a host name with a letter in its last part, in lower case
 * (no address, no wildcard, no port: the port is 993 with TLS).
 */
export const MAIL_SERVER_PATTERN = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** The sealed user name and password with their JSON and the tag: what the hub takes and the runner opens at most. */
export const MAILBOX_CIPHERTEXT_MAX_BYTES = 4096;
