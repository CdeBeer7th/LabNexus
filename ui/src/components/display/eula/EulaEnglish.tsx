import { Link } from "react-router-dom";
import { Separator } from "@/components/ui/separator";
import { Article, Ext, Section } from "./shared";

const EulaEnglish = () => {
    return (
        <Article>
            <div className="text-center">
                <h2 className="mb-2 text-3xl font-bold">End-User License Agreement</h2>
                <p className="text-muted-foreground">
                    LabNexus — labnexus.space · Effective 6 August 2026
                </p>
            </div>

            <p>
                This End-User License Agreement (&ldquo;<strong>Agreement</strong>&rdquo;) is a
                binding agreement between you (&ldquo;<strong>you</strong>&rdquo; or the
                &ldquo;<strong>End User</strong>&rdquo;) and Coenraad de Beer (the
                &ldquo;<strong>Author</strong>&rdquo;, &ldquo;<strong>we</strong>&rdquo;,
                &ldquo;<strong>us</strong>&rdquo;), the operator of the LabNexus laboratory
                information management service. By registering an account, signing in, or
                otherwise using the Service, you confirm that you have read, understood, and
                agree to be bound by this Agreement. If you do not agree, you must not use the
                Service.
            </p>

            <Separator />

            <Section n={1} title="Definitions">
                <ul className="ml-4 flex list-disc flex-col gap-1.5">
                    <li>
                        <strong>&ldquo;Service&rdquo;</strong> — the hosted LabNexus application
                        and every resource served from the domains{" "}
                        <strong>labnexus.space</strong> and <strong>labnexus.africa</strong>,
                        including all their subdomains, APIs, mail infrastructure, and
                        supporting systems.
                    </li>
                    <li>
                        <strong>&ldquo;Software&rdquo;</strong> — the LabNexus source code, as
                        published in its source repository and licensed separately under the
                        BSD 3-Clause License (the &ldquo;LICENSE&rdquo; file distributed with
                        the source code).
                    </li>
                    <li>
                        <strong>&ldquo;User Content&rdquo;</strong> — data, files, documents
                        (including EnzymeML documents), and other material you upload to or
                        create on the Service.
                    </li>
                </ul>
            </Section>

            <Section n={2} title="Grant of licence to use the Service">
                <p>
                    Subject to this Agreement, the Author grants you a limited, personal,
                    revocable, non-exclusive, non-transferable licence to access and use the
                    Service for lawful research, educational, and laboratory data-management
                    purposes. No other rights are granted. This licence does not permit resale
                    of the Service, provision of the Service to third parties as a bureau
                    service, or any use that circumvents access controls or quotas.
                </p>
            </Section>

            <Section n={3} title="The Service is not covered by the source-code licence">
                <p>
                    The Software&rsquo;s source code is published under the{" "}
                    <strong>BSD 3-Clause License</strong>. That licence applies to the source
                    code only.{" "}
                    <strong>
                        The Service — the labnexus.space and labnexus.africa domains, the
                        infrastructure behind them, and all data hosted on them — is expressly
                        excluded from the source-code licence
                    </strong>{" "}
                    and is governed solely by this Agreement. The BSD 3-Clause License permits
                    reuse and redistribution of the code subject to its conditions (retention
                    of the copyright notice and disclaimer, and no use of the Author&rsquo;s
                    name for endorsement), but it grants no right whatsoever to access,
                    scrape, or interfere with the hosted Service, nor to use the
                    &ldquo;LabNexus&rdquo; name or branding.
                </p>
            </Section>

            <Section n={4} title="Accounts and security">
                <ul className="ml-4 flex list-disc flex-col gap-1.5">
                    <li>
                        You must provide accurate registration information and keep your
                        credentials confidential. You are responsible for all activity under
                        your account.
                    </li>
                    <li>
                        You must notify us without undue delay at{" "}
                        <Ext href="mailto:support@mail.labnexus.africa">
                            support@mail.labnexus.africa
                        </Ext>{" "}
                        if you suspect unauthorised use of your account.
                    </li>
                    <li>
                        We may require multi-factor authentication, CAPTCHA verification, or
                        re-verification of your session as a condition of continued access.
                    </li>
                </ul>
            </Section>

            <Section n={5} title="User Content and research data">
                <p>
                    You retain all rights in your User Content. You grant the Author a limited
                    licence to store, process, transmit, and display User Content solely as
                    necessary to operate the Service (including workspace sharing you
                    initiate). You warrant that your User Content does not infringe the rights
                    of any third party and does not contain personal information you are not
                    authorised to process.
                </p>
            </Section>

            <Section n={6} title="Acceptable use — prohibition of scraping and unauthorised access">
                <p>
                    The following are <strong>strictly prohibited</strong> on or against the
                    Service and any of its domains and subdomains:
                </p>
                <ul className="ml-4 flex list-disc flex-col gap-1.5">
                    <li>
                        operating <strong>scrapers, crawlers, harvesters, spiders, bots</strong>,
                        or any other automated means of accessing or extracting data from the
                        Service, except through documented APIs used within your own authorised
                        account;
                    </li>
                    <li>
                        <strong>unauthorised network penetration</strong> or security testing of
                        any kind, including port scanning, vulnerability scanning, fuzzing,
                        credential stuffing, brute-force attacks, denial-of-service attacks,
                        interception of data, or any attempt to gain access to accounts, data,
                        or systems you are not authorised to access;
                    </li>
                    <li>
                        circumventing, disabling, or probing authentication, CAPTCHA,
                        rate-limiting, or other technical protection measures;
                    </li>
                    <li>
                        bulk-harvesting personal information of other users, or any processing
                        of personal information obtained from the Service contrary to the
                        Protection of Personal Information Act.
                    </li>
                </ul>
                <p>
                    These acts are not merely breaches of contract — they are criminal offences
                    under South African law, in particular the{" "}
                    <Ext href="https://www.gov.za/documents/cybercrimes-act-19-2020-1-jun-2021-0000">
                        Cybercrimes Act 19 of 2020
                    </Ext>{" "}
                    (sections 2&ndash;7 and 11&ndash;12: unlawful access, unlawful
                    interception, unlawful interference with data or computer systems, and
                    related offences), the{" "}
                    <Ext href="https://www.gov.za/documents/electronic-communications-and-transactions-act">
                        Electronic Communications and Transactions Act 25 of 2002
                    </Ext>{" "}
                    (Chapter XIII), and the{" "}
                    <Ext href="https://www.gov.za/documents/protection-personal-information-act">
                        Protection of Personal Information Act 4 of 2013
                    </Ext>{" "}
                    (&ldquo;POPIA&rdquo;). Copyright in the Service and its content is
                    protected by the Copyright Act 98 of 1978.
                </p>
                <p>
                    If you access the Service from outside South Africa, equivalent laws may
                    apply to you as well, including the U.S. Computer Fraud and Abuse Act (18
                    U.S.C. § 1030), the U.K. Computer Misuse Act 1990, and the offences
                    established under the{" "}
                    <Ext href="https://www.coe.int/en/web/cybercrime/the-budapest-convention">
                        Council of Europe Convention on Cybercrime (Budapest Convention, ETS
                        No. 185)
                    </Ext>
                    .
                </p>
                <p>
                    Suspected offences will be reported to the{" "}
                    <strong>South African Police Service</strong>, including its Directorate
                    for Priority Crime Investigation, and — where personal information is
                    implicated — to the{" "}
                    <Ext href="https://inforegulator.org.za/">
                        Information Regulator (South Africa)
                    </Ext>
                    . We reserve the right to preserve logs and disclose them to law
                    enforcement, and to pursue civil remedies in addition to criminal
                    complaints. Security researchers who believe they have found a
                    vulnerability must not test it against the Service; instead, report it to{" "}
                    <Ext href="mailto:support@mail.labnexus.africa">
                        support@mail.labnexus.africa
                    </Ext>
                    .
                </p>
            </Section>

            <Section n={7} title="Third-party software and attributions">
                <p>
                    The Service is built on upstream software by other authors and publishers —
                    including FastAPI (Sebastián Ramírez), SQLAlchemy (Michael Bayer), the
                    PostgreSQL Global Development Group, React (Meta Platforms), Tailwind CSS
                    (Tailwind Labs), shadcn/ui and Radix UI, PyEnzyme and the EnzymeML
                    specification (the EnzymeML project and contributors), 3Dmol.js (Rego
                    &amp; Koes), Traefik (Traefik Labs), and Postal (Krystal Hosting) — each
                    under its own licence and copyright. A curated list of scientific
                    citations and credits is available at{" "}
                    <Link to="/refs" className="text-primary hover:underline">
                        /refs
                    </Link>
                    ; the complete dependency inventories and license texts ship with the
                    source code in its &ldquo;third-party licenses&rdquo; directory.
                </p>
                <p>
                    Anyone who wishes to reuse, modify, or redistribute the Software bears the{" "}
                    <strong>sole responsibility</strong> of identifying and considering all
                    affected parties — the Author and every upstream author and publisher —
                    and of complying with each of their licences and citation requirements.
                </p>
            </Section>

            <Section n={8} title="Privacy and cookies">
                <p>
                    Personal information is processed in accordance with POPIA. The Service
                    uses strictly necessary cookies only (session, consent, theme, and OAuth
                    state), as described in the cookie notice presented before sign-in.
                    Third-party OAuth providers (Google, Microsoft, ORCID) learn only that you
                    hold a LabNexus account; they receive none of your User Content. Data
                    subjects may lodge complaints with the{" "}
                    <Ext href="https://inforegulator.org.za/">Information Regulator</Ext>, and
                    may exercise access rights under the Promotion of Access to Information
                    Act 2 of 2000 (&ldquo;PAIA&rdquo;).
                </p>
            </Section>

            <Section n={9} title="Disclaimers">
                <p>
                    The Service is provided &ldquo;<strong>as is</strong>&rdquo; and &ldquo;
                    <strong>as available</strong>&rdquo;, without warranty of any kind, express
                    or implied, including fitness for a particular purpose, accuracy of
                    computational results, or uninterrupted availability. The Service is a
                    research data-management tool; it is not a substitute for independent
                    scientific validation of your results, and it is not designed for the
                    storage of special personal information or clinical patient data. LabNexus
                    is not responsible for tracking or data collection by your Internet
                    Service Provider, DNS operators, or other network infrastructure, nor for
                    security within your own network.
                </p>
            </Section>

            <Section n={10} title="Limitation of liability">
                <p>
                    To the maximum extent permitted by law — and without excluding liability
                    that cannot lawfully be excluded, including under the Consumer Protection
                    Act 68 of 2008 where it applies — the Author shall not be liable for any
                    indirect, incidental, special, or consequential damages, loss of data,
                    loss of research output, or loss of profits arising from or in connection
                    with the Service. Your exclusive remedy for dissatisfaction with the
                    Service is to stop using it.
                </p>
            </Section>

            <Section n={11} title="Suspension and termination">
                <p>
                    We may suspend or terminate your access immediately if you breach this
                    Agreement — in particular Section 6 — or where required to protect the
                    Service, its users, or their data. You may stop using the Service and
                    request deletion of your account at any time. Sections 3, 6, 7, 9, 10, and
                    12 survive termination.
                </p>
            </Section>

            <Section n={12} title="Governing law and jurisdiction">
                <p>
                    This Agreement is governed by the laws of the{" "}
                    <strong>Republic of South Africa</strong>. The parties consent to the
                    jurisdiction of the South African courts in respect of any dispute arising
                    from this Agreement, without prejudice to mandatory consumer protections
                    of your place of residence.
                </p>
            </Section>

            <Section n={13} title="Changes to this Agreement">
                <p>
                    We may amend this Agreement from time to time. The effective date above
                    will be updated, and material changes will be announced on the Service.
                    Continued use of the Service after a change takes effect constitutes
                    acceptance of the amended Agreement.
                </p>
            </Section>

            <Section n={14} title="Contact">
                <p>
                    Questions about this Agreement, permission requests concerning the
                    Software, privacy enquiries, and vulnerability reports:{" "}
                    <Ext href="mailto:support@mail.labnexus.africa">
                        support@mail.labnexus.africa
                    </Ext>
                    .
                </p>
            </Section>
        </Article>
    );
};

export default EulaEnglish;
