// Public interface of the controller module (simulated PLC link and controller response API).
export { controllerAckSchema, controllerRouter } from "./presentation/controller-routes.js";
export { PLC_MODES, SimulatedPlc, type PlcMode } from "./infrastructure/simulated-plc.js";
