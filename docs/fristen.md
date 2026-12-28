---
title: "Fristen und Löschen"
description: >-
  Aufbewahrungsfristen nach § 147 AO in Belegt, verlängerte Aufbewahrung je Dokument, Sperren und das Löschen nach
  Fristende mit einer zweiten Person.
---

# Fristen

Jedes Dokument bekommt beim Einordnen eine Art. Die Art bestimmt, wie lange es gesperrt bleibt.

| Art | Frist | Grundlage |
| --- | --- | --- |
| Bücher, Aufzeichnungen, Abschlüsse, Organisationsunterlagen | 10 Jahre | § 147 Abs. 1 Nr. 1, Abs. 3 AO |
| Unterlagen zum Zoll | 10 Jahre | § 147 Abs. 1 Nr. 4a, Abs. 3 AO |
| Buchungsbelege | 8 Jahre (10 Jahre für Kredit- und Wertpapierinstitute und unter Versicherungsaufsicht) | § 147 Abs. 1 Nr. 4, Abs. 3 AO; Art. 97 § 19a EGAO |
| Handels- und Geschäftsbriefe, empfangen und abgesandt | 6 Jahre | § 147 Abs. 1 Nr. 2 und 3, Abs. 3 AO |
| Sonstige Unterlagen, die für die Besteuerung von Bedeutung sind | 6 Jahre | § 147 Abs. 1 Nr. 5, Abs. 3 AO |
| Freiwillig mit Frist | bis zum gewählten Tag | – |
| Frei | keine | – |

Die Frist beginnt mit dem Schluss des Kalenderjahres, in dem das Dokument entstanden, empfangen oder abgesandt
worden ist (§ 147 Abs. 4 AO). Ein Beleg vom März 2026 bleibt also bis zum 31.12.2034.

Die acht Jahre für Buchungsbelege gelten seit dem 1. Januar 2025 für alles, dessen Frist bis Ende 2024 noch nicht
abgelaufen war; ein Beleg von 2017 darf deshalb seit dem 1. Januar 2026 gelöscht werden.

> [!IMPORTANT]
> Die Frist läuft nicht ab, solange die Unterlagen für eine Steuer von Bedeutung sind, deren Festsetzungsfrist noch
> läuft, etwa wegen einer Außenprüfung oder eines offenen Einspruchs (§ 147 Abs. 3 Satz 5 AO). Belegt kann das nicht
> wissen.
>
> Das Fristende ist deshalb der früheste Tag einer Löschung; gelöscht wird erst, wenn du bestätigst, und am besten nach
> Rücksprache mit deiner Steuerberatung.

Quellen: [§ 147 AO](https://www.gesetze-im-internet.de/ao_1977/__147.html),
[Art. 97 § 19a EGAO](https://www.gesetze-im-internet.de/aoeg_1977/art_97__19a.html).

## Einordnen

Ein neues Dokument liegt im Eingang, bis es eingeordnet ist. Auf seiner Seite wählst du die Art und den Tag, an dem es
entstanden, empfangen oder abgesandt wurde; Belegt rechnet daraus die Frist und speichert sie mit.

Vor dem Speichern zeigt das Formular, bis wann das Dokument aufbewahrt wird und ob eine Sperre greift; der Server
rechnet mit denselben Regeln wie beim Speichern, und Mitarbeiter bekommen keinen Sperr-Hinweis. Jede Einordnung ist
versiegelt. Eine Änderung kommt als neue Version dazu, die alte bleibt im Verlauf; es gilt die zuletzt gespeicherte.

## Die Seite Fristen

Oben stehen die Zahlen und die Dokumente, deren Frist als nächstes endet, darunter offene Löschanträge, Sperren und
eigene Fristvorlagen. Die gesetzlichen Fristen stehen zugeklappt unten; „Sperre anlegen“ und „Vorlage anlegen“ öffnen
ihr Formular erst auf Klick.

## Eigene Vorlagen { #eigene-vorlagen }

Für Dokumente ohne gesetzliche Pflicht, die du trotzdem eine Weile behalten willst (Garantie, Mietvertrag), legst du
unter Fristen › Vorlagen und Fristen eine Vorlage mit Namen und Dauer in Monaten an.

Beim Einordnen als „Freiwillig mit Frist“ wählst du sie aus, und Belegt trägt das Fristende ein: Entstehung plus so
viele Monate (gibt es den Tag im Zielmonat nicht, der letzte Tag des Monats). Das Ende lässt sich danach noch ändern.
Vorlagen gelten nur für „freiwillig“; die Frist der übrigen Arten bleibt die gesetzliche.

Anlegen und löschen darf der Inhaber, jede Änderung steht im Audit-Log.

## Aufbewahrung verlängern { #verlaengern }

Manche Dokumente brauchst du länger, als ihre Frist reicht: einen Darlehens-, Miet- oder Leasingvertrag etwa, solange er
läuft und einige Jahre danach. Auf der Seite des Dokuments legt der Inhaber unter „Verlängerte Aufbewahrung“ fest, dass
es **mindestens bis** zu einem Tag oder **bis auf Weiteres** bleibt.

Bei einem laufenden Vertrag wählst du zuerst „bis auf Weiteres“ und trägst nach dem Vertragsende den Tag ein, den deine
Steuerberatung nennt.

| | Beispiel: Darlehensvertrag |
| --- | --- |
| Entstanden | 09.06.2023 |
| Fristende als Buchungsbeleg (unverändert) | 31.12.2031 |
| Vertragsende | 09.06.2033 |
| Verlängert, mindestens bis | 31.12.2041 |

Die Verlängerung verlängert nur. Entstehung, Art und Fristende bleiben, wie sie sind, denn die Frist beginnt nach § 147
Abs. 4 AO mit dem Schluss des Jahres, in dem das Dokument entstanden, empfangen oder abgesandt worden ist, nicht mit dem
Ende eines Vertrags. Der Tag muss deshalb nach dem Fristende liegen.

Du kannst die Verlängerung ändern oder entfernen; entfernt gilt wieder die Frist. Jede Änderung ist versiegelt und steht
mit Person und Zeitpunkt im Verlauf des Dokuments.

Frei Abgelegtes hat keine Frist, die sich verlängern ließe: Ordne es dafür als „Freiwillig mit Frist“ ein. Solange eine
Verlängerung gilt, zählt das Dokument nicht als löschbar, und die Startseite und die Benachrichtigung über endende
Fristen nennen das spätere Ende aus Frist und Verlängerung. Listen, Export und Schnittstelle zeigen weiter das Fristende
der Einordnung.

Mit S3 und Object Lock sperrt Belegt die Datei bis zum Fristende: Eine Verlängerung lässt sich ändern, eine Sperre im
Speicher nicht.

## Sperren

Eine Sperre hält alle Dokumente, die in ihrem Zeitraum entstanden sind, auch nach Fristende fest, etwa während einer
Betriebsprüfung oder eines Rechtsstreits. Grund und Zeitraum lassen sich nicht ändern; eine Sperre wird einmal
aufgehoben und bleibt mit dem Zeitpunkt im Verlauf.

Sie gilt für jedes Entstehungsdatum, das ein Dokument je hatte: Ein anderes Datum nimmt es nicht aus der Sperre. Auch
wer nur einen Tippfehler korrigiert, kann das Dokument deshalb erst löschen, wenn die Sperre aufgehoben ist. Die Seite
Fristen zählt, was im Archiv und im Eingang liegt, was gesperrt ist und was gelöscht werden dürfte.

## Löschen { #loeschen }

Ist die Frist abgelaufen, gilt keine [Verlängerung](#verlaengern) mehr und liegt keine Sperre über dem Dokument,
beantragt der Inhaber auf der Seite des Dokuments die Löschung. Eine zweite Person (die Steuerberatung) bestätigt sie
unter Fristen › Übersicht › Offene Löschungen; wer beantragt hat, kann nicht selbst bestätigen.

Wer allein arbeitet, lädt dafür unter Zugänge die Steuerberatung ein; der Hinweis mit Link steht auch bei den offenen
Löschungen, solange niemand sonst bestätigen darf. Vor dem endgültigen Schritt fragt Belegt nach (bei „Löschung
bestätigen“ mit Häkchen).

Frei Abgelegtes löscht der Inhaber mit „Jetzt löschen“ nach einer Rückfrage sofort; war es je anders eingeordnet, gilt
der normale Antrag mit zweiter Person.

Ob gelöscht werden darf, prüft Postgres bei Antrag und Bestätigung selbst: Einordnung vorhanden, Frist abgelaufen (Tag
in Deutschland) oder frei, keine Verlängerung, die noch gilt, keine offene Sperre über einem seiner bisherigen Daten,
zwei Personen. Einordnungen, Verlängerungen und Löschungen laufen dabei nacheinander: Was gespeichert ist oder gerade
gespeichert wird, hält eine spätere Bestätigung auf.

Nach der Bestätigung ist die Datei entfernt, außer ein anderes Dokument hat denselben Inhalt; endet der Server vorher
oder lehnt der Speicher ab, holt der Worker es stündlich nach; der aus ihr gelesene Text und die Kopfdaten einer
E-Rechnung sind es immer, auch in der Suche.

Absender, Empfänger, Betreff und [Zustellungen](smtp-journal.md#umschlag) einer Mail gehören zum Löschnachweis. Die
Zeile mit Hash, Angaben und Verlauf bleibt als Löschnachweis, versiegelt; das Dokument lässt sich danach nicht mehr
einordnen. Im Archiv zeigt der Filter „Gelöscht“ diese Nachweise.

**Text einer Mail:** Nach der Bestätigung zeigt und findet Belegt ihn nicht mehr, auch nicht im Z3-Export. Aus der
Datenbank verschwindet er im selben Schritt: Er liegt getrennt vom versiegelten Kopf der Mail, in Siegel und Audit-Log
steht nur eine Prüfsumme. Sie bleibt als Nachweis; der Text lässt sich daraus nicht zurückrechnen.

Auch die Prüfsumme der Originaldatei bleibt als Löschnachweis; mit ihr lässt sich nur belegen, was jemand schon genau
kennt. Grenzen:

- **Mails, die vor dieser Trennung ins Archiv kamen** (Migration `0075_mail_texts`), haben ihren Text in der versiegelten
  Zeile, im Siegel und im Audit-Log. Dort bleibt er auch nach der Löschung: Wer Zugriff auf die Datenbank hat, kann ihn lesen.
- **Sicherungen** von vor der Löschung enthalten Datei und Text, bis sie [ablaufen](sicherung.md#sichern).
- **Dateien von PostgreSQL**, auch das WAL, können nach der Löschung noch Reste enthalten, bis der Platz neu beschrieben
  ist. Abfragen und `pg_dump` liefern sie nicht.
- **PostgreSQL 16 und 17:** Auszüge aus Suchtexten von vor dem Update können in der Statistik der Datenbank (`pg_stats`)
  stehen bleiben. Ab PostgreSQL 18 entfernt das Update sie; neue entstehen nirgends.
