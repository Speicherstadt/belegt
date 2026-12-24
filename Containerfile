# Belegt – ein Image für Server und Worker. Der Server wendet beim Start die Migrationen an (mit MIGRATION_DATABASE_URL
# als eigener Schritt davor, server/start.sh) und liefert die gebaute Oberfläche aus; der Worker (bun server/worker.ts) ruft Postfächer ab, stellt Webhooks zu und liest Text.
FROM docker.io/oven/bun:1.4.5-slim AS build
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

FROM docker.io/oven/bun:1.4.5-slim
# tesseract-ocr mit Deutsch und Englisch: Texterkennung und durchsuchbare PDFs für Scans, als eigener Prozess mit
# Zeitlimit (server/inhalt/ocr.ts). PDFs liest kein Programm aus dem Image, sondern @speicherstadt/pdf (MuPDF als
# WebAssembly aus node_modules) in einem eigenen Arbeitsprozess (server/pdf/leser.ts); er braucht nur bun und /bin/sh.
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
RUN mkdir -p /var/lib/belegt/dokumente /var/lib/belegt/import && chown -R bun:bun /var/lib/belegt
USER bun
VOLUME /var/lib/belegt
EXPOSE 3000
# Ohne die Umgebung des Containers: Dieser Prozess schützt sich nicht vor Kindprozessen (server/process-memory.ts)
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s CMD exec env -i PATH="$PATH" PORT="$PORT" bun -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["sh", "server/start.sh"]
