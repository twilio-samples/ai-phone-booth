// English for guests who want the British-accented Olivia (the original booth
// voice): the same words as `en`; what differs is the voice (see voices.ts).
// Kept as its own file so the wording can drift later (say British spellings)
// without touching `en`.
import { en, type StringKey } from "./en.ts";

export const enUK: Record<StringKey, string> = { ...en };
