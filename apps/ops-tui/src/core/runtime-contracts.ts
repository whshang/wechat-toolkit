export type OpsRuntimeSurface = 'chat' | 'inbox' | 'monitor' | 'reply-queue' | 'daemon' | 'macos-gui';

export type RuntimeNotificationEvent = {
  id: string;
  title: string;
  subtitle?: string;
  body: string;
  sourceSurface: OpsRuntimeSurface;
  createdAt: string;
};

export type RuntimeAlertSnapshot = {
  unresolvedCount: number;
  criticalCount: number;
  highCount: number;
  mediumCount: number;
  lowCount: number;
  updatedAt: string;
};

export type DaemonModeDesign = {
  entrypoint: 'python-watcher' | 'node-runtime-wrapper';
  responsibilities: string[];
  stateOwnership: string[];
  clientInterfaces: Array<'sqlite' | 'stdout-json' | 'unix-socket' | 'http-local'>;
};

export const DEFAULT_DAEMON_MODE_DESIGN: DaemonModeDesign = {
  entrypoint: 'python-watcher',
  responsibilities: [
    'poll WeChat data sources on a schedule',
    'evaluate monitor rules',
    'persist alerts and reply candidates',
    'emit notification events for operator clients',
  ],
  stateOwnership: [
    'SQLite remains the source of truth for alerts, reply queue, audit trail, and session state',
    'client UIs keep ephemeral presentation state only',
  ],
  clientInterfaces: ['sqlite', 'stdout-json', 'http-local'],
};
