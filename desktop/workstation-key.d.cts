import type { KeyObject } from "node:crypto";
export function loadWorkstationKey(keyFile: string, pairing: boolean): Promise<KeyObject | null>;
