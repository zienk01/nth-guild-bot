export interface GatewayStatus {
  connected: boolean;
  pingMs: number | null;
  guildCount: number;
  updatedAt: string | null;
}

export interface DbStatus {
  connected: boolean;
  latencyMs: number | null;
  lastError: string | null;
  updatedAt: string | null;
}

export interface SheetsStatus {
  enabled: boolean;
  pendingGuilds: number;
  lastSyncAt: string | null;
  lastError: string | null;
  updatedAt: string | null;
}

export interface VoiceStatus {
  daveReady: boolean;
  activeConnections: number;
  queuedGuilds: Record<string, number>;
  lastError: string | null;
  updatedAt: string | null;
}

export interface AiStatus {
  activeProvider: string | null;
  fallbackCount: number;
  rateLimitCount: number;
  lastError: string | null;
  updatedAt: string | null;
}

export interface RuntimeSnapshot {
  startedAt: string;
  uptimeSec: number;
  gateway: GatewayStatus;
  subsystems: {
    gateway: GatewayStatus;
    db: DbStatus;
    sheets: SheetsStatus;
    voice: VoiceStatus;
    ai: AiStatus;
  };
}

/**
 * In-memory diagnostics registry tracking Discord gateway, DB, Sheets, Voice, and AI health.
 */
export class RuntimeDiagnostics {
  private readonly startedAtMs = Date.now();
  private readonly startedAtIso = new Date(this.startedAtMs).toISOString();

  private gateway: GatewayStatus = {
    connected: false,
    pingMs: null,
    guildCount: 0,
    updatedAt: null,
  };

  private db: DbStatus = {
    connected: false,
    latencyMs: null,
    lastError: null,
    updatedAt: null,
  };

  private sheets: SheetsStatus = {
    enabled: false,
    pendingGuilds: 0,
    lastSyncAt: null,
    lastError: null,
    updatedAt: null,
  };

  private voice: VoiceStatus = {
    daveReady: false,
    activeConnections: 0,
    queuedGuilds: {},
    lastError: null,
    updatedAt: null,
  };

  private ai: AiStatus = {
    activeProvider: null,
    fallbackCount: 0,
    rateLimitCount: 0,
    lastError: null,
    updatedAt: null,
  };

  setGatewayStatus(status: Partial<GatewayStatus>): void {
    this.gateway = {
      ...this.gateway,
      ...status,
      updatedAt: status.updatedAt ?? new Date().toISOString(),
    };
  }

  setDbStatus(status: Partial<DbStatus>): void {
    this.db = {
      ...this.db,
      ...status,
      updatedAt: status.updatedAt ?? new Date().toISOString(),
    };
  }

  setSheetsStatus(status: Partial<SheetsStatus>): void {
    this.sheets = {
      ...this.sheets,
      ...status,
      updatedAt: status.updatedAt ?? new Date().toISOString(),
    };
  }

  setVoiceStatus(status: Partial<VoiceStatus>): void {
    this.voice = {
      ...this.voice,
      ...status,
      queuedGuilds: status.queuedGuilds
        ? { ...status.queuedGuilds }
        : { ...this.voice.queuedGuilds },
      updatedAt: status.updatedAt ?? new Date().toISOString(),
    };
  }

  setAiStatus(status: Partial<AiStatus>): void {
    this.ai = {
      ...this.ai,
      ...status,
      updatedAt: status.updatedAt ?? new Date().toISOString(),
    };
  }

  snapshot(): RuntimeSnapshot {
    const gatewayCopy: GatewayStatus = { ...this.gateway };
    return {
      startedAt: this.startedAtIso,
      uptimeSec: Math.max(0, Math.floor((Date.now() - this.startedAtMs) / 1000)),
      gateway: gatewayCopy,
      subsystems: {
        gateway: { ...gatewayCopy },
        db: { ...this.db },
        sheets: { ...this.sheets },
        voice: {
          ...this.voice,
          queuedGuilds: { ...this.voice.queuedGuilds },
        },
        ai: { ...this.ai },
      },
    };
  }
}
