// docs/ als Website unter https://belegt.store/; das meiste kommt aus @speicherstadt/docs (Speicherstadt/bausteine).
// .github/workflows/docs.yml veröffentlicht und legt die Demo unter /demo/ dazu.
import { docsConfig } from "@speicherstadt/docs";
import { defineConfig } from "astro/config";
import { version } from "../package.json";
import { footer } from "./src/footer.ts";
import { movedAnchors } from "./src/moved-anchors.ts";
import { nav } from "./src/nav.ts";
import { DESCRIPTION, DOCKER_HUB, LANGUAGES, REPO, SITE, structuredData } from "./src/site.ts";
import { symbols } from "./src/symbols.ts";

export default defineConfig(
  docsConfig({
    site: SITE,
    title: "Belegt",
    description: DESCRIPTION,
    languages: LANGUAGES,
    // Grün wie das Häkchen im Zeichen, auch am Hauptknopf; als Text auf Weiß 5,0:1, auf dem dunklen Grund 11,4:1
    accent: { light: "#15803d", dark: "#4ade80", button: true },
    version,
    repo: REPO,
    nav,
    movedAnchors,
    symbols,
    footer,
    // Wie bisher: Umlaute bleiben in den Ankern (#zurück-auf-die-vorige-version)
    anchors: "unicode",
    files: ["*.png", "assets/**"],
    pictures: "assets/screenshot-*.png",
    previewImage: "social-preview.png",
    structuredData,
    starlight: {
      logo: { src: "../docs/assets/icon.svg" },
      favicon: "/assets/icon.svg",
      social: [
        { icon: "github", label: "Quellcode auf GitHub", href: REPO },
        { icon: "seti:docker", label: "Image auf Docker Hub", href: DOCKER_HUB },
      ],
      head: [
        { tag: "meta", attrs: { property: "og:image:width", content: "1280" } },
        { tag: "meta", attrs: { property: "og:image:height", content: "640" } },
        {
          tag: "meta",
          attrs: { property: "og:image:alt", content: "Belegt: Open-Source-Dokumentenarchiv, selbst gehostet" },
        },
      ],
      // Shiki kennt Caddyfiles nicht; die Blöcke sehen mit der Grammatik von nginx am ähnlichsten aus
      expressiveCode: { shiki: { langAlias: { caddyfile: "nginx" } } },
    },
  }),
);
