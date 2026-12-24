import { MAIL_FILTERS_PER_SEARCH, TOO_MANY_MAIL_FILTERS } from "../../shared/mail-search.ts";
import { m } from "../paraglide/messages.js";
import { ApiFehler } from "./api.ts";

/** Warum die Liste der Dokumente nicht kam, in der Sprache der Oberfläche */
export const searchErrorText = (error: Error) =>
  error instanceof ApiFehler && error.code === TOO_MANY_MAIL_FILTERS
    ? m.search_too_many_mail_filters({ anzahl: String(MAIL_FILTERS_PER_SEARCH) })
    : m.list_failed({ meldung: error.message });
