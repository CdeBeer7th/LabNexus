import { Link } from "react-router-dom";
import { Separator } from "@/components/ui/separator";
import { Article, Ext, Section } from "./shared";

const EulaGerman = () => {
    return (
        <Article>
            <div className="text-center">
                <h2 className="mb-2 text-3xl font-bold">Endbenutzer-Lizenzvertrag</h2>
                <p className="text-muted-foreground">
                    LabNexus — labnexus.space · Gültig ab 6. August 2026
                </p>
            </div>

            <p className="italic">
                Hinweis: Dies ist eine inoffizielle Übersetzung, die nur als
                Verständnishilfe dient. Rechtlich verbindlich ist allein die englische
                Fassung dieses Vertrags.
            </p>

            <p>
                Dieser Endbenutzer-Lizenzvertrag (&bdquo;<strong>Vertrag</strong>&ldquo;) ist
                eine verbindliche Vereinbarung zwischen Ihnen (&bdquo;<strong>Sie</strong>&ldquo;
                oder der &bdquo;<strong>Endbenutzer</strong>&ldquo;) und Coenraad de Beer (dem
                &bdquo;<strong>Autor</strong>&ldquo;, &bdquo;<strong>wir</strong>&ldquo;,
                &bdquo;<strong>uns</strong>&ldquo;), dem Betreiber des
                Laborinformationsmanagement-Dienstes LabNexus. Indem Sie ein Konto
                registrieren, sich anmelden oder den Dienst anderweitig nutzen, bestätigen
                Sie, dass Sie diesen Vertrag gelesen und verstanden haben und sich an ihn
                gebunden erklären. Wenn Sie nicht einverstanden sind, dürfen Sie den Dienst
                nicht nutzen.
            </p>

            <Separator />

            <Section n={1} title="Begriffsbestimmungen">
                <ul className="ml-4 flex list-disc flex-col gap-1.5">
                    <li>
                        <strong>&bdquo;Dienst&ldquo;</strong> — die gehostete
                        LabNexus-Anwendung und jede Ressource, die über die Domains{" "}
                        <strong>labnexus.space</strong> und <strong>labnexus.africa</strong>{" "}
                        bereitgestellt wird, einschließlich aller Subdomains, APIs,
                        Mail-Infrastruktur und unterstützender Systeme.
                    </li>
                    <li>
                        <strong>&bdquo;Software&ldquo;</strong> — der LabNexus-Quellcode, wie
                        er in seinem Quell-Repository veröffentlicht ist und separat unter der
                        BSD-3-Clause-Lizenz lizenziert wird (die mit dem Quellcode verbreitete
                        Datei &bdquo;LICENSE&ldquo;).
                    </li>
                    <li>
                        <strong>&bdquo;Nutzerinhalte&ldquo;</strong> — Daten, Dateien,
                        Dokumente (einschließlich EnzymeML-Dokumente) und sonstiges Material,
                        das Sie auf den Dienst hochladen oder dort erstellen.
                    </li>
                </ul>
            </Section>

            <Section n={2} title="Einräumung einer Lizenz zur Nutzung des Dienstes">
                <p>
                    Vorbehaltlich dieses Vertrags räumt Ihnen der Autor eine beschränkte,
                    persönliche, widerrufliche, nicht ausschließliche und nicht übertragbare
                    Lizenz ein, auf den Dienst zuzugreifen und ihn für rechtmäßige Forschungs-,
                    Bildungs- und Labordatenverwaltungszwecke zu nutzen. Weitere Rechte werden
                    nicht eingeräumt. Diese Lizenz gestattet weder den Weiterverkauf des
                    Dienstes noch die Bereitstellung des Dienstes für Dritte als
                    Dienstleistung noch eine Nutzung, die Zugangskontrollen oder Kontingente
                    umgeht.
                </p>
            </Section>

            <Section n={3} title="Der Dienst fällt nicht unter die Quellcode-Lizenz">
                <p>
                    Der Quellcode der Software ist unter der{" "}
                    <strong>BSD-3-Clause-Lizenz</strong> veröffentlicht. Diese Lizenz gilt nur
                    für den Quellcode.{" "}
                    <strong>
                        Der Dienst — die Domains labnexus.space und labnexus.africa, die
                        dahinterstehende Infrastruktur und alle darauf gehosteten Daten — ist
                        von der Quellcode-Lizenz ausdrücklich ausgenommen
                    </strong>{" "}
                    und unterliegt ausschließlich diesem Vertrag. Die BSD-3-Clause-Lizenz
                    erlaubt die Weiterverwendung und Weiterverbreitung des Codes zu ihren
                    Bedingungen (Beibehaltung des Copyright-Vermerks und des
                    Haftungsausschlusses sowie keine Verwendung des Namens des Autors zu
                    Werbezwecken), gewährt jedoch keinerlei Recht, auf den gehosteten Dienst
                    zuzugreifen, ihn zu scrapen oder zu beeinträchtigen, noch den Namen oder
                    das Branding &bdquo;LabNexus&ldquo; zu verwenden.
                </p>
            </Section>

            <Section n={4} title="Konten und Sicherheit">
                <ul className="ml-4 flex list-disc flex-col gap-1.5">
                    <li>
                        Sie müssen zutreffende Registrierungsangaben machen und Ihre
                        Zugangsdaten vertraulich behandeln. Sie sind für alle Aktivitäten
                        unter Ihrem Konto verantwortlich.
                    </li>
                    <li>
                        Sie müssen uns unverzüglich unter{" "}
                        <Ext href="mailto:support@mail.labnexus.africa">
                            support@mail.labnexus.africa
                        </Ext>{" "}
                        benachrichtigen, wenn Sie eine unbefugte Nutzung Ihres Kontos
                        vermuten.
                    </li>
                    <li>
                        Wir können Multi-Faktor-Authentifizierung, CAPTCHA-Verifizierung oder
                        eine erneute Verifizierung Ihrer Sitzung als Bedingung für den
                        fortgesetzten Zugang verlangen.
                    </li>
                </ul>
            </Section>

            <Section n={5} title="Nutzerinhalte und Forschungsdaten">
                <p>
                    Sie behalten alle Rechte an Ihren Nutzerinhalten. Sie räumen dem Autor
                    eine beschränkte Lizenz ein, Nutzerinhalte zu speichern, zu verarbeiten,
                    zu übertragen und anzuzeigen, soweit dies für den Betrieb des Dienstes
                    erforderlich ist (einschließlich von Ihnen veranlasster
                    Arbeitsbereichsfreigaben). Sie sichern zu, dass Ihre Nutzerinhalte keine
                    Rechte Dritter verletzen und keine personenbezogenen Daten enthalten, zu
                    deren Verarbeitung Sie nicht befugt sind.
                </p>
            </Section>

            <Section n={6} title="Zulässige Nutzung — Verbot von Scraping und unbefugtem Zugriff">
                <p>
                    Folgendes ist auf dem oder gegen den Dienst und alle seine Domains und
                    Subdomains <strong>streng untersagt</strong>:
                </p>
                <ul className="ml-4 flex list-disc flex-col gap-1.5">
                    <li>
                        der Betrieb von <strong>Scrapern, Crawlern, Harvestern, Spidern,
                        Bots</strong> oder sonstigen automatisierten Mitteln zum Zugriff auf
                        Daten des Dienstes oder deren Extraktion, außer über dokumentierte
                        APIs innerhalb Ihres eigenen autorisierten Kontos;
                    </li>
                    <li>
                        <strong>unbefugte Netzwerkpenetration</strong> oder Sicherheitstests
                        jeglicher Art, einschließlich Port-Scans, Schwachstellen-Scans,
                        Fuzzing, Credential Stuffing, Brute-Force-Angriffen,
                        Denial-of-Service-Angriffen, Abfangen von Daten oder jeglicher
                        Versuche, Zugriff auf Konten, Daten oder Systeme zu erlangen, für die
                        Sie nicht autorisiert sind;
                    </li>
                    <li>
                        das Umgehen, Deaktivieren oder Ausforschen von Authentifizierung,
                        CAPTCHA, Ratenbegrenzung oder anderen technischen Schutzmaßnahmen;
                    </li>
                    <li>
                        das massenhafte Sammeln personenbezogener Daten anderer Nutzer oder
                        jede Verarbeitung von aus dem Dienst gewonnenen personenbezogenen
                        Daten entgegen dem Protection of Personal Information Act.
                    </li>
                </ul>
                <p>
                    Diese Handlungen sind nicht bloß Vertragsverletzungen — sie sind
                    Straftaten nach südafrikanischem Recht, insbesondere nach dem{" "}
                    <Ext href="https://www.gov.za/documents/cybercrimes-act-19-2020-1-jun-2021-0000">
                        Cybercrimes Act 19 of 2020
                    </Ext>{" "}
                    (Abschnitte 2&ndash;7 und 11&ndash;12: unbefugter Zugriff, unbefugtes
                    Abfangen, unbefugte Eingriffe in Daten oder Computersysteme und verwandte
                    Delikte), dem{" "}
                    <Ext href="https://www.gov.za/documents/electronic-communications-and-transactions-act">
                        Electronic Communications and Transactions Act 25 of 2002
                    </Ext>{" "}
                    (Kapitel XIII) und dem{" "}
                    <Ext href="https://www.gov.za/documents/protection-personal-information-act">
                        Protection of Personal Information Act 4 of 2013
                    </Ext>{" "}
                    (&bdquo;POPIA&ldquo;). Das Urheberrecht am Dienst und seinen Inhalten ist
                    durch den Copyright Act 98 of 1978 geschützt.
                </p>
                <p>
                    Wenn Sie von außerhalb Südafrikas auf den Dienst zugreifen, können auch
                    gleichwertige Gesetze auf Sie anwendbar sein, darunter der
                    US-amerikanische Computer Fraud and Abuse Act (18 U.S.C. § 1030), der
                    britische Computer Misuse Act 1990 und die Straftatbestände des{" "}
                    <Ext href="https://www.coe.int/en/web/cybercrime/the-budapest-convention">
                        Übereinkommens des Europarats über Computerkriminalität
                        (Budapest-Konvention, ETS Nr. 185)
                    </Ext>
                    .
                </p>
                <p>
                    Verdachtsfälle werden dem{" "}
                    <strong>South African Police Service</strong> gemeldet, einschließlich
                    seiner Directorate for Priority Crime Investigation, und — soweit
                    personenbezogene Daten betroffen sind — dem{" "}
                    <Ext href="https://inforegulator.org.za/">
                        Information Regulator (Südafrika)
                    </Ext>
                    . Wir behalten uns vor, Protokolle zu sichern und an
                    Strafverfolgungsbehörden weiterzugeben sowie zivilrechtliche Ansprüche
                    zusätzlich zu Strafanzeigen geltend zu machen. Sicherheitsforscher, die
                    eine Schwachstelle gefunden zu haben glauben, dürfen diese nicht gegen
                    den Dienst testen, sondern melden sie bitte an{" "}
                    <Ext href="mailto:support@mail.labnexus.africa">
                        support@mail.labnexus.africa
                    </Ext>
                    .
                </p>
            </Section>

            <Section n={7} title="Software von Drittanbietern und Namensnennungen">
                <p>
                    Der Dienst baut auf Upstream-Software anderer Autoren und Herausgeber auf
                    — darunter FastAPI (Sebastián Ramírez), SQLAlchemy (Michael Bayer), die
                    PostgreSQL Global Development Group, React (Meta Platforms), Tailwind CSS
                    (Tailwind Labs), shadcn/ui und Radix UI, PyEnzyme und die
                    EnzymeML-Spezifikation (das EnzymeML-Projekt und seine Mitwirkenden),
                    3Dmol.js (Rego &amp; Koes), Traefik (Traefik Labs) und Postal (Krystal
                    Hosting) — jeweils unter eigener Lizenz und eigenem Urheberrecht. Eine
                    kuratierte Liste wissenschaftlicher Zitationen und Danksagungen ist unter{" "}
                    <Link to="/refs" className="text-primary hover:underline">
                        /refs
                    </Link>{" "}
                    verfügbar; die vollständigen Abhängigkeitsverzeichnisse und Lizenztexte
                    werden mit dem Quellcode im Verzeichnis &bdquo;third-party
                    licenses&ldquo; ausgeliefert.
                </p>
                <p>
                    Wer die Software weiterverwenden, verändern oder weiterverbreiten möchte,
                    trägt die <strong>alleinige Verantwortung</strong> dafür, alle betroffenen
                    Parteien — den Autor und jeden Upstream-Autor und -Herausgeber — zu
                    ermitteln und zu berücksichtigen und deren Lizenzen und
                    Zitationsanforderungen jeweils einzuhalten.
                </p>
            </Section>

            <Section n={8} title="Datenschutz und Cookies">
                <p>
                    Personenbezogene Daten werden im Einklang mit POPIA verarbeitet. Der
                    Dienst verwendet ausschließlich unbedingt erforderliche Cookies (Sitzung,
                    Einwilligung, Design und OAuth-Status), wie im vor der Anmeldung
                    angezeigten Cookie-Hinweis beschrieben. Drittanbieter-OAuth-Provider
                    (Google, Microsoft, ORCID) erfahren lediglich, dass Sie ein LabNexus-Konto
                    besitzen; sie erhalten keine Ihrer Nutzerinhalte. Betroffene Personen
                    können Beschwerden beim{" "}
                    <Ext href="https://inforegulator.org.za/">Information Regulator</Ext>{" "}
                    einlegen und Auskunftsrechte nach dem Promotion of Access to Information
                    Act 2 of 2000 (&bdquo;PAIA&ldquo;) ausüben.
                </p>
            </Section>

            <Section n={9} title="Haftungsausschlüsse">
                <p>
                    Der Dienst wird &bdquo;<strong>wie besehen</strong>&ldquo; und &bdquo;
                    <strong>wie verfügbar</strong>&ldquo; bereitgestellt, ohne jegliche
                    ausdrückliche oder stillschweigende Gewährleistung, einschließlich der
                    Eignung für einen bestimmten Zweck, der Richtigkeit von
                    Berechnungsergebnissen oder der ununterbrochenen Verfügbarkeit. Der
                    Dienst ist ein Werkzeug zur Verwaltung von Forschungsdaten; er ersetzt
                    keine unabhängige wissenschaftliche Validierung Ihrer Ergebnisse und ist
                    nicht für die Speicherung besonderer personenbezogener Daten oder
                    klinischer Patientendaten ausgelegt. LabNexus ist weder für Tracking oder
                    Datenerhebung durch Ihren Internetanbieter, DNS-Betreiber oder sonstige
                    Netzinfrastruktur verantwortlich noch für die Sicherheit innerhalb Ihres
                    eigenen Netzwerks.
                </p>
            </Section>

            <Section n={10} title="Haftungsbeschränkung">
                <p>
                    Soweit gesetzlich zulässig — und ohne Haftung auszuschließen, die von
                    Rechts wegen nicht ausgeschlossen werden kann, einschließlich nach dem
                    Consumer Protection Act 68 of 2008, soweit anwendbar — haftet der Autor
                    nicht für mittelbare, beiläufige, besondere oder Folgeschäden,
                    Datenverlust, Verlust von Forschungsergebnissen oder entgangenen Gewinn,
                    die aus dem Dienst oder im Zusammenhang mit ihm entstehen. Ihr einziger
                    Rechtsbehelf bei Unzufriedenheit mit dem Dienst besteht darin, seine
                    Nutzung einzustellen.
                </p>
            </Section>

            <Section n={11} title="Sperrung und Beendigung">
                <p>
                    Wir können Ihren Zugang mit sofortiger Wirkung sperren oder beenden, wenn
                    Sie diesen Vertrag verletzen — insbesondere Abschnitt 6 — oder soweit dies
                    zum Schutz des Dienstes, seiner Nutzer oder ihrer Daten erforderlich ist.
                    Sie können die Nutzung des Dienstes jederzeit einstellen und die Löschung
                    Ihres Kontos verlangen. Die Abschnitte 3, 6, 7, 9, 10 und 12 gelten über
                    die Beendigung hinaus fort.
                </p>
            </Section>

            <Section n={12} title="Anwendbares Recht und Gerichtsstand">
                <p>
                    Dieser Vertrag unterliegt dem Recht der{" "}
                    <strong>Republik Südafrika</strong>. Die Parteien unterwerfen sich für
                    alle Streitigkeiten aus diesem Vertrag der Zuständigkeit der
                    südafrikanischen Gerichte, unbeschadet zwingender
                    Verbraucherschutzvorschriften Ihres Wohnsitzlandes.
                </p>
            </Section>

            <Section n={13} title="Änderungen dieses Vertrags">
                <p>
                    Wir können diesen Vertrag von Zeit zu Zeit ändern. Das obenstehende
                    Gültigkeitsdatum wird aktualisiert, und wesentliche Änderungen werden auf
                    dem Dienst bekannt gegeben. Die fortgesetzte Nutzung des Dienstes nach
                    Wirksamwerden einer Änderung gilt als Annahme des geänderten Vertrags.
                </p>
            </Section>

            <Section n={14} title="Kontakt">
                <p>
                    Fragen zu diesem Vertrag, Genehmigungsanfragen zur Software,
                    Datenschutzanfragen und Schwachstellenmeldungen:{" "}
                    <Ext href="mailto:support@mail.labnexus.africa">
                        support@mail.labnexus.africa
                    </Ext>
                    .
                </p>
            </Section>
        </Article>
    );
};

export default EulaGerman;
