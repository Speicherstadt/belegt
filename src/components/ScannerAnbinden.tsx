import { TriangleAlert } from "lucide-react";
import { m } from "../paraglide/messages.js";
import { verwaltungsKarte } from "./Ausklappbar.tsx";

export const SCANNER_DOKU_FTP = "https://belegt.store/scannen.html#ftp-einrichten";
export const SCANNER_DOKU_BROTHER = "https://belegt.store/scannen.html#brother";

const VARIABLEN = ["FTP_BENUTZER", "FTP_PASSWORT", "FTP_PASV_ADRESSE"];
const START = "docker compose --profile ftp up -d";

const link = "inline-flex min-h-6 items-center underline";
const code = "font-mono [font-variant-ligatures:none] [overflow-wrap:break-word]";
const schritt = "m-0 font-medium text-sm";
const text = "m-0 text-muted text-sm";

/** Scanner anbinden: reine Anleitung, Belegt kennt den Scanner nicht und zeigt darum keinen Zustand */
export function ScannerAnbinden() {
  return (
    <section aria-labelledby="scanner-anbinden" className={verwaltungsKarte}>
      <h2 id="scanner-anbinden" className="m-0 font-semibold text-base">
        {m.scan_connect_title()}
      </h2>
      <p className={text}>
        {m.scan_connect_intro()}{" "}
        <a href={SCANNER_DOKU_FTP} target="_blank" rel="noreferrer" className={link}>
          {m.scan_connect_docs()}
        </a>
      </p>
      <div role="note" className="flex flex-col gap-1 rounded-lg bg-subtle p-4 text-sm">
        <p className="m-0 flex items-center gap-2 font-semibold text-warn">
          <TriangleAlert aria-hidden className="size-4 shrink-0" />
          {m.scan_connect_warn_title()}
        </p>
        <p className="m-0">{m.scan_connect_warn()}</p>
      </div>
      <ol className="m-0 flex list-decimal flex-col gap-4 pl-5 text-sm marker:text-muted">
        <li className="space-y-1 pl-1">
          <h3 className={schritt}>{m.scan_connect_step1_title()}</h3>
          <p className={text}>{m.scan_connect_step1()}</p>
        </li>
        <li className="space-y-1 pl-1">
          <h3 className={schritt}>{m.scan_connect_step2_title()}</h3>
          <p className={text}>
            {m.scan_connect_step2_vars()}{" "}
            {VARIABLEN.map((v, i) => (
              <span key={v}>
                <code className={code}>{v}</code>
                {i < VARIABLEN.length - 1 ? ", " : "."}
              </span>
            ))}
          </p>
          <p className={text}>
            {m.scan_connect_step2_start()}{" "}
            <code className={code}>
              {START.split(" ").map((w, i) => (
                <span key={w}>
                  {i > 0 && " "}
                  <span className="whitespace-nowrap">{w}</span>
                </span>
              ))}
            </code>
          </p>
          <p className={text}>{m.scan_connect_step2_note()}</p>
        </li>
        <li className="space-y-1 pl-1">
          <h3 className={schritt}>{m.scan_connect_step3_title()}</h3>
          <p className={text}>
            {m.scan_connect_step3_a()} <code className={code}>{VARIABLEN[2]}</code>
          </p>
          <p className={text}>
            {m.scan_connect_step3_b()}{" "}
            <a href={SCANNER_DOKU_BROTHER} target="_blank" rel="noreferrer" className={link}>
              {m.scan_connect_brother()}
            </a>
          </p>
        </li>
      </ol>
      <p className={text}>{m.scan_connect_share()}</p>
    </section>
  );
}
