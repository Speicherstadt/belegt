# Belegt – ein Image für Server und Worker. Der Server wendet beim Start die Migrationen an (mit MIGRATION_DATABASE_URL
# als eigener Schritt davor, server/start.sh) und liefert die gebaute Oberfläche aus; der Worker (bun server/worker.ts) ruft Postfächer ab, stellt Webhooks zu und liest Text.
FROM docker.io/oven/bun:1.5.0-slim AS build
WORKDIR /app
COPY bun.lock package.json ./
COPY project.inlang project.inlang
COPY messages messages
RUN bun install --frozen-lockfile
COPY . .
# Danach nur die Laufzeitabhängigkeiten; ohne Skripte, denn postinstall (Paraglide) braucht Entwicklungswerkzeuge
RUN bun run build \
 && rm -rf node_modules \
 && bun install --frozen-lockfile --production --ignore-scripts \
 # Beispieldaten von pst-extractor (fast 50 MB) gehören nicht ins Image
 && rm -rf node_modules/pst-extractor/example

FROM docker.io/oven/bun:1.5.0-slim
# tesseract-ocr mit Deutsch und Englisch: Texterkennung und durchsuchbare PDFs für Scans, als eigener Prozess mit
# Zeitlimit (server/content/ocr.ts). PDFs liest kein Programm aus dem Image, sondern @speicherstadt/pdf (MuPDF als
# WebAssembly aus node_modules) in einem eigenen Arbeitsprozess (server/pdf/reader.ts); er braucht nur bun und /bin/sh.
RUN apt-get update \
 && apt-get install -y --no-install-recommends tesseract-ocr tesseract-ocr-deu tesseract-ocr-eng tzdata \
 && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production \
    PORT=3000 \
    DOCUMENTS_DIR=/var/lib/belegt/dokumente \
    IMPORT_ORDNER=/var/lib/belegt/import \
    TZ=Europe/Berlin
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/drizzle ./drizzle
COPY --from=build /app/server ./server
COPY --from=build /app/shared ./shared
COPY --from=build /app/package.json ./package.json
# Ausführbar, aber nicht lesbar: Dann sperrt der Kernel Umgebung und Speicher jedes Bun-Prozesses vom Start an für andere
# Prozesse desselben Benutzers, auch beim Healthcheck und bei den Notfall-Skripten (server/process-memory.ts)
RUN chown root:root /usr/local/bin/bun && chmod 0711 /usr/local/bin/bun
RUN mkdir -p /var/lib/belegt/dokumente /var/lib/belegt/import && chown -R bun:bun /var/lib/belegt
USER bun
VOLUME /var/lib/belegt
EXPOSE 3000
# start-period: Der Server antwortet erst nach den Migrationen; bei einem großen Archiv dauern sie Minuten, und Compose
# startet den Worker nicht, wenn der Server bis dahin als ungesund gilt. Antwortet er früher, gilt er gleich als gesund.
# Als Liste, nicht über eine Shell: Die trüge die Umgebung des Containers lesbar für Kindprozesse
HEALTHCHECK --interval=30s --timeout=5s --start-period=15m CMD ["bun", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["sh", "server/start.sh"]
