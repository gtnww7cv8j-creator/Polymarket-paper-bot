// Wipe paper state and trade log and start again from STARTING_CASH.
import { writeFileSync, mkdirSync } from "node:fs";
import { DATA_DIR, STATE_FILE, TRADES_FILE, freshState } from "./store.ts";
mkdirSync(DATA_DIR, { recursive: true });
writeFileSync(STATE_FILE, JSON.stringify(freshState(), null, 2));
writeFileSync(TRADES_FILE, "[]");
console.log("Paper account reset.");
