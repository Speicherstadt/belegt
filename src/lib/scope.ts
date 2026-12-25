import { MAX_SCOPE_ADDRESSES, type Scope, scopeAddress } from "../../shared/roles.ts";

/** Zeilen im Feld der Mailadressen, die keine Adresse sind */
export const invalidAddresses = (scope: Scope): string[] =>
  (scope.mailadressen ?? []).map((line) => line.trim()).filter((line) => line && !scopeAddress(line));

/**
 * Der Sichtbereich, wie ihn der Server speichert: Adressen klein und einmal, mit „nur eigene Mails“ ohne die übrige
 * Auswahl. Der Editor behält sie, falls der Inhaber es wieder ausschaltet
 */
export function scopeToSave(scope: Scope): Scope {
  const mailadressen = [...new Set((scope.mailadressen ?? []).map(scopeAddress).filter((a) => a !== null))];
  const nurEigeneMails = !!scope.nurEigeneMails;
  if (!nurEigeneMails) return { ...scope, mailadressen, nurEigeneMails };
  return {
    tags: [],
    dokumenttypen: [],
    korrespondenten: [],
    ohneTags: scope.ohneTags,
    ohneOrdnung: false,
    mailadressen,
    nurEigeneMails,
  };
}

/** Ob sich der Sichtbereich speichern lässt; sonst zeigt der Editor, was fehlt */
export function isScopeComplete(scope: Scope): boolean {
  const count = scopeToSave(scope).mailadressen?.length ?? 0;
  return !invalidAddresses(scope).length && count <= MAX_SCOPE_ADDRESSES && (count > 0 || !scope.nurEigeneMails);
}
