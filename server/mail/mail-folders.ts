import { specialUse } from "imapflow/lib/special-use.js";
import type { ListedFolder } from "./sent-folders.ts";
import { isTrashFolderName } from "./trash-folders.ts";

/*
 * Welche Ordner ein Postfach „mit allen Ordnern“ abruft. Ausgenommen sind Entwürfe, Papierkorb, Spam, Postausgang und
 * was keine Mails enthält, samt Unterordnern. Kennzeichnet der Server einen Ordner (SPECIAL-USE, RFC 6154), gilt das auf
 * jeder Ebene. Exchange tut es nicht; dann entscheidet der Name, aber nur ganz oben, wo Exchange seine eigenen Ordner
 * anlegt: „Projekt/Notizen“ hat jemand selbst angelegt. Im Zweifel wird abgerufen.
 */

export interface MailFolder {
  pfad: string;
  ausgenommen: boolean;
}

const EXCLUDED_USE = new Set(["\\Drafts", "\\Trash", "\\Junk"]);

/** Namen, die Outlook in der Sprache des Postfachs vergibt; Entwürfe, Spam und Papierkorb kennt imapflow */
const EXCLUDED_NAMES = new Set(
  [
    // Postausgang
    ["Postausgang", "Outbox", "Boîte d'envoi", "Boîte d’envoi", "Posta in uscita", "Bandeja de salida", "Postvak UIT"],
    [
      "Caixa de saída",
      "A Enviar",
      "Skrzynka nadawcza",
      "Udbakke",
      "Utkorgen",
      "Utboks",
      "Lähtevät",
      "Pošta k odeslání",
    ],
    ["Giden Kutusu", "Postázandó üzenetek", "Исходящие", "送信トレイ", "发件箱"],
    // Kalender
    ["Kalender", "Calendar", "Calendrier", "Calendario", "Agenda", "Calendário", "Kalendarz", "Kalenteri", "Kalendář"],
    ["Takvim", "Naptár", "Календарь", "予定表", "日历"],
    // Kontakte
    ["Kontakte", "Contacts", "Contatti", "Contactos", "Contactpersonen", "Contatos", "Kontakty", "Kontakter"],
    ["Kontaktpersoner", "Yhteystiedot", "Kişiler", "Névjegyek", "Контакты", "連絡先", "联系人"],
    // Aufgaben
    ["Aufgaben", "Tasks", "Tâches", "Attività", "Tareas", "Taken", "Tarefas", "Zadania", "Opgaver", "Uppgifter"],
    ["Oppgaver", "Tehtävät", "Úkoly", "Görevler", "Feladatok", "Задачи", "タスク", "仕事", "任务"],
    // Notizen
    ["Notizen", "Notes", "Note", "Notas", "Notities", "Anotações", "Notatki", "Noter", "Anteckningar", "Notater"],
    ["Muistiinpanot", "Poznámky", "Notlar", "Feljegyzések", "Заметки", "メモ", "便笺"],
  ]
    .flat()
    .map(normalize),
);

function normalize(name: string): string {
  return name.trim().toLowerCase().normalize("NFKC");
}

function isExcluded(o: ListedFolder): boolean {
  if (o.path.toUpperCase() === "INBOX") return false;
  const { flag, source } = specialUse(true, o);
  const ausnahme = EXCLUDED_USE.has(flag ?? "");
  if (source === "extension") return ausnahme;
  return o.parent.length === 0 && (ausnahme || isTrashFolderName(o.name) || EXCLUDED_NAMES.has(normalize(o.name)));
}

/** Alle Ordner, die Mails enthalten können, der Posteingang zuerst; Ordner, die nur andere enthalten, fehlen */
export function mailFolders(liste: ListedFolder[]): MailFolder[] {
  const schluessel = (teile: string[]) => teile.join("\0");
  const ausnahmen = new Set(liste.filter(isExcluded).map((o) => schluessel([...o.parent, o.name])));
  const darin = (o: ListedFolder) => {
    const teile = [...o.parent, o.name];
    return teile.some((_, i) => ausnahmen.has(schluessel(teile.slice(0, i + 1))));
  };
  const rang = (o: ListedFolder) => (o.path.toUpperCase() === "INBOX" ? 0 : 1);
  return liste
    .filter((o) => !o.flags.has("\\Noselect") && !o.flags.has("\\NonExistent"))
    .toSorted((a, b) => rang(a) - rang(b))
    .map((o) => ({ pfad: o.path, ausgenommen: darin(o) }));
}
