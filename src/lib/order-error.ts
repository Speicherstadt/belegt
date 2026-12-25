import { SAVED_NOT_LOGGED } from "../../shared/access-log.ts";
import { m } from "../paraglide/messages.js";
import { ApiFehler } from "./api.ts";

/** Warum Tags, Dokumenttyp oder Felder nicht gesetzt sind, oder dass sie es sind und nur der Eintrag im Zugriffsprotokoll scheiterte */
export const orderErrorText = (error: Error) =>
  error instanceof ApiFehler && error.code === SAVED_NOT_LOGGED
    ? m.access_log_change_saved()
    : m.order_failed({ meldung: error.message });
