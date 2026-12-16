/**
 * Whether file mode bits mean anything on this platform. On Windows, Node
 * reports a mode synthesized from the read-only attribute (0o666 or 0o444 for
 * a file, 0o777 for a directory) whatever the ACLs actually allow, so a check
 * on the group/other bits would refuse every backup directory and warn about
 * every env file. The checks that read those bits apply on POSIX only.
 */
export const POSIX_FILE_MODES = process.platform !== "win32";
