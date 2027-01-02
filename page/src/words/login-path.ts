/**
 * The sign-in page's own address. A visitor's `/` shows the front page where anyone may make a board
 * (FrontPage.tsx), so every link that says "Sign in" leads here. Nobody's handle: it is reserved
 * (crates/rules/src/addresses.rs).
 */
export const LOGIN_PATH = '/login';
export const LOGIN_ROUTE = /^\/login\/?$/;
