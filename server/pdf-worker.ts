/*
 * Einstieg des Arbeitsprozesses, der fremde PDFs liest (server/pdf/reader.ts startet ihn): MuPDF als WebAssembly, mit
 * Zeit- und Speichergrenze, von der Umgebung der App nur PATH. Eine eigene Datei, damit der Befehl nicht davon
 * abhängt, wo das Paket liegt und womit die App läuft (im Image Bun, in den Tests Vitest unter Node).
 */
import "@speicherstadt/pdf/worker";
