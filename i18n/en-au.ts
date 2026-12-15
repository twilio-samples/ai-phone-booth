// English for guests who want the Australian-accented Olivia: the same words as
// `en`; what differs is the voice (see voices.ts). Kept as its own file so the
// wording can drift later (say "G'day") without touching `en`.
import { en, type StringKey } from "./en.ts";

export const enAU: Record<StringKey, string> = { ...en };
