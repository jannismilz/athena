/** Rules for users that the server and the browser both need. */

/** For every user, the first admin from the environment included. */
export const MIN_PASSWORD_LENGTH = 12

/** No spaces or brackets, so an AI named `Claude (jannis)` can never be taken for a user. */
export const USERNAME_PATTERN = /^[a-zA-Z0-9._-]{2,32}$/

export const USERNAME_RULE =
  'A username has 2 to 32 characters: letters a to z, digits, dot, underscore and hyphen.'
