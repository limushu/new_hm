export type Capability =
  | 'tray'
  | 'autostart'
  | 'window-theme'
  | 'system-back'
  | 'native-drop'
  | 'signed-updates'
  | 'background-maintenance'
  | 'daily-task-digest'
  | 'agent-task-scheduling'
  | 'personal-wechat'
  | 'foreground-maintenance'
  | 'file-picker'
  | 'local-file-picker'
  | 'file-export'
  | 'external-open'
  | 'material-print'
  | 'reveal-file'
  | 'skill-resources'
  | 'session-files'
  | 'choose-application'
  | 'record-audio'
  | 'transcribe-audio'
  | 'local-backup'
  | 'backup-transfer'
  | 'backup-files'
  | 'system-calendar'
  | 'system-notifications'
  | 'account-login'
  | 'local-panels'
  | 'remote-host'
  | 'remote-client'
  | 'assistant-plugins'
  | 'model-conversation';

export interface RuntimeManifest {
  version: 1;
  subsystems: Array<{
    id:
      | 'agenda'
      | 'host'
      | 'updates'
      | 'maintenance'
      | 'documents'
      | 'recording'
      | 'speech'
      | 'backup'
      | 'identity'
      | 'modelChat';
    state: 'ready' | 'unsupported';
    capabilities: Capability[];
  }>;
}

/** Capabilities are provided by the installed adapter, never inferred from screen width. */
export function supports(manifest: RuntimeManifest | null, capability: Capability): boolean {
  return (
    manifest?.version === 1 &&
    manifest.subsystems.some(
      (subsystem) => subsystem.state === 'ready' && subsystem.capabilities.includes(capability),
    )
  );
}
