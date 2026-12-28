/** Was mehrere Dateien der Website brauchen: Adresse, Repository, Sprache, Angaben für Suchmaschinen. */

export const SITE = "https://belegt.store";
export const REPO = "https://github.com/Speicherstadt/belegt";
export const DOCKER_HUB = "https://hub.docker.com/r/tristanteu/belegt";
export const DESCRIPTION =
  "Belegt, das selbst gehostete Dokumentenarchiv mit GoBD-Modus: Mails, E-Rechnungen, Scans und beliebige Dokumente, unveränderbar bis Fristende, durchsuchbar, mit Prüferzugang und Datenträger für die Betriebsprüfung.";
export const LANGUAGES = { de: "Deutsch" };

const home = `${SITE}/`;

/** Suchmaschinen erkennen Belegt als kostenlose Geschäftsanwendung und die Seite als ihre Website (schema.org) */
export const structuredData = {
  de: {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "WebSite",
        "@id": `${home}#website`,
        name: "Belegt",
        url: home,
        inLanguage: "de",
        description: DESCRIPTION,
      },
      {
        "@type": "SoftwareApplication",
        "@id": `${home}#software`,
        name: "Belegt",
        url: home,
        description: DESCRIPTION,
        applicationCategory: "BusinessApplication",
        applicationSubCategory: "Dokumentenarchiv",
        operatingSystem: "Linux, Docker, Podman",
        inLanguage: "de",
        isAccessibleForFree: true,
        license: "https://www.gnu.org/licenses/agpl-3.0.html",
        image: `${home}social-preview.png`,
        screenshot: `${home}assets/screenshot-start.png`,
        downloadUrl: DOCKER_HUB,
        installUrl: `${home}betrieb.html`,
        softwareHelp: `${home}ueberblick.html`,
        offers: { "@type": "Offer", price: "0", priceCurrency: "EUR" },
        featureList: [
          "Mails aus IMAP, JMAP, Microsoft 365, Google, SMTP-Journal und PST",
          "E-Rechnungen (XRechnung, ZUGFeRD) erkannt und geprüft",
          "Volltextsuche mit Texterkennung",
          "Fristen nach § 147 AO, Löschen mit zweiter Person",
          "Hash-Kette und Siegel in PostgreSQL",
          "Prüferzugang (Z1) und Datenträger (Z3)",
          "Verfahrensdokumentation",
          "Umzug aus Paperless-ngx",
        ],
        sameAs: [REPO],
      },
    ],
  },
};
