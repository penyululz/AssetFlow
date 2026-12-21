// These messages also identify failures in existing backup journals.
export const backupProblems={
  local:"The automatic backup was not made. Check free space and backup storage.",
  quota:"Free space in Google Drive and retry.",
  reconnect:"Reconnect Google Drive.",
} as const;
