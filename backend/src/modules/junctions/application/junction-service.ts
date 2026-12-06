import type { QueueSnapshot } from "../../telemetry/index.js";
import type {
  ControllerStatus,
  Direction,
  OperatingMode,
  Phase,
  SignalColor,
  SignalSet,
  VehicleType,
} from "../../traffic-control/index.js";

export interface NewJunction {
  id: string;
  name: string;
  minGreenSeconds?: number;
  starvationThresholdSeconds?: number;
  manualOverrideSeconds?: number;
  commandTimeoutSeconds?: number;
}

export interface JunctionSummary {
  id: string;
  name: string;
  mode: OperatingMode;
  controllerStatus: ControllerStatus;
  aspect: { stage: "GREEN" | "YELLOW" | "ALL_RED"; phase: Phase | null };
  waitingVehicles: number;
  version: number;
  createdAt: Date;
}

/** Everything an operator console needs about one junction (read model). */
export interface JunctionView extends JunctionSummary {
  config: {
    minGreenSeconds: number;
    starvationThresholdSeconds: number;
    manualOverrideSeconds: number;
    commandTimeoutSeconds: number;
  };
  aspectSince: Date;
  targetPhase: Phase | null;
  nextEvaluationAt: Date | null;
  signals: Record<Direction, { desired: SignalColor; actual: SignalColor | null; actualConfirmedAt: Date | null }>;
  queues: QueueSnapshot;
  pendingCommand: {
    id: string;
    targetSignals: SignalSet;
    sentAt: Date;
    timeoutAt: Date;
    responseReceivedAt: Date | null;
  } | null;
  degradedReason: string | null;
  /** Waiting vehicles, oldest first (capped); clearance events need their id and last sequence_no. */
  waiting: Array<{ vehicleId: string; vehicleType: VehicleType; direction: Direction; arrivedAt: Date; lastSequenceNo: number }>;
  manual: { phase: Phase; expiresAt: Date | null } | null;
  updatedAt: Date;
}

export interface JunctionRepository {
  /** Creates the junction with four RED approaches; returns null if the id is already taken. */
  create(input: NewJunction): Promise<JunctionView | null>;
  list(): Promise<JunctionSummary[]>;
  view(id: string): Promise<JunctionView | null>;
  version(id: string): Promise<number | null>;
}

export type CreateJunctionResult = { kind: "CREATED"; junction: JunctionView } | { kind: "ALREADY_EXISTS"; id: string };

/** Junction configuration and retrieval. Junction A is only seed data; any number can be created. */
export class JunctionService {
  constructor(
    private readonly repository: JunctionRepository,
    /** Called after a junction is created (e.g. to synchronise it with its controller). */
    private readonly onCreated: (junctionId: string) => void = () => {},
  ) {}

  async create(input: NewJunction): Promise<CreateJunctionResult> {
    const junction = await this.repository.create(input);
    if (!junction) return { kind: "ALREADY_EXISTS", id: input.id };
    this.onCreated(junction.id);
    return { kind: "CREATED", junction };
  }

  list(): Promise<JunctionSummary[]> {
    return this.repository.list();
  }

  view(id: string): Promise<JunctionView | null> {
    return this.repository.view(id);
  }

  version(id: string): Promise<number | null> {
    return this.repository.version(id);
  }
}
