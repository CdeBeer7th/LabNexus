import { Link } from "react-router-dom";
import { Separator } from "@/components/ui/separator";
import { Article, Ext, Section } from "./shared";

const EulaAfrikaans = () => {
    return (
        <Article>
            <div className="text-center">
                <h2 className="mb-2 text-3xl font-bold">Eindgebruikerlisensie-ooreenkoms</h2>
                <p className="text-muted-foreground">
                    LabNexus — labnexus.space · In werking vanaf 6 Augustus 2026
                </p>
            </div>

            <p className="italic">
                Let wel: Hierdie is 'n nie-amptelike vertaling wat slegs as hulpmiddel dien.
                Slegs die Engelse weergawe van hierdie ooreenkoms is regtens bindend.
            </p>

            <p>
                Hierdie Eindgebruikerlisensie-ooreenkoms (&ldquo;<strong>Ooreenkoms</strong>&rdquo;)
                is 'n bindende ooreenkoms tussen u (&ldquo;<strong>u</strong>&rdquo; of die
                &ldquo;<strong>Eindgebruiker</strong>&rdquo;) en Coenraad de Beer (die
                &ldquo;<strong>Outeur</strong>&rdquo;, &ldquo;<strong>ons</strong>&rdquo;), die
                bedrywer van die LabNexus-diens vir laboratoriuminligtingsbestuur. Deur 'n rekening
                te registreer, aan te meld of die Diens andersins te gebruik, bevestig u dat u
                hierdie Ooreenkoms gelees en verstaan het en instem om daaraan gebonde te wees.
                Indien u nie instem nie, mag u die Diens nie gebruik nie.
            </p>

            <Separator />

            <Section n={1} title="Woordomskrywings">
                <ul className="ml-4 flex list-disc flex-col gap-1.5">
                    <li>
                        <strong>&ldquo;Diens&rdquo;</strong> — die gehuisveste
                        LabNexus-toepassing en elke hulpbron wat vanaf die domeine{" "}
                        <strong>labnexus.space</strong> en <strong>labnexus.africa</strong>{" "}
                        bedien word, insluitend al hul subdomeine, API's, posinfrastruktuur en
                        ondersteunende stelsels.
                    </li>
                    <li>
                        <strong>&ldquo;Sagteware&rdquo;</strong> — die LabNexus-bronkode, soos
                        gepubliseer in sy bronbewaarplek en afsonderlik gelisensieer onder die
                        BSD 3-Klousule-Lisensie (die &ldquo;LICENSE&rdquo;-lêer wat saam met
                        die bronkode versprei word).
                    </li>
                    <li>
                        <strong>&ldquo;Gebruikerinhoud&rdquo;</strong> — data, lêers, dokumente
                        (insluitend EnzymeML-dokumente) en ander materiaal wat u na die Diens
                        oplaai of daarop skep.
                    </li>
                </ul>
            </Section>

            <Section n={2} title="Verlening van lisensie om die Diens te gebruik">
                <p>
                    Onderworpe aan hierdie Ooreenkoms verleen die Outeur aan u 'n beperkte,
                    persoonlike, herroepbare, nie-eksklusiewe, nie-oordraagbare lisensie om
                    toegang tot die Diens te verkry en dit te gebruik vir regmatige navorsings-,
                    opvoedkundige en laboratoriumdatabestuursdoeleindes. Geen ander regte word
                    verleen nie. Hierdie lisensie laat nie toe dat die Diens herverkoop word,
                    dat dit as 'n uitkontrakteerde diens aan derde partye aangebied word, of
                    dat dit op enige wyse gebruik word wat toegangsbeheer of kwotas omseil
                    nie.
                </p>
            </Section>

            <Section n={3} title="Die Diens word nie deur die bronkodelisensie gedek nie">
                <p>
                    Die Sagteware se bronkode word onder die{" "}
                    <strong>BSD 3-Klousule-Lisensie</strong> gepubliseer. Daardie lisensie geld
                    slegs vir die bronkode.{" "}
                    <strong>
                        Die Diens — die labnexus.space- en labnexus.africa-domeine, die
                        infrastruktuur daaragter en alle data wat daarop gehuisves word — word
                        uitdruklik van die bronkodelisensie uitgesluit
                    </strong>{" "}
                    en word uitsluitlik deur hierdie Ooreenkoms beheer. Die BSD
                    3-Klousule-Lisensie laat hergebruik en herverspreiding van die kode toe
                    onderworpe aan sy voorwaardes (behoud van die kopieregkennisgewing en
                    vrywaring, en geen gebruik van die Outeur se naam vir onderskrywing nie),
                    maar dit verleen hoegenaamd geen reg om toegang tot die gehuisveste Diens
                    te verkry, dit te skraap of daarmee in te meng nie, en ook nie om die
                    &ldquo;LabNexus&rdquo;-naam of handelsmerk te gebruik nie.
                </p>
            </Section>

            <Section n={4} title="Rekeninge en sekuriteit">
                <ul className="ml-4 flex list-disc flex-col gap-1.5">
                    <li>
                        U moet akkurate registrasie-inligting verskaf en u aanmeldbesonderhede
                        vertroulik hou. U is verantwoordelik vir alle aktiwiteit onder u
                        rekening.
                    </li>
                    <li>
                        U moet ons sonder onnodige vertraging by{" "}
                        <Ext href="mailto:support@mail.labnexus.africa">
                            support@mail.labnexus.africa
                        </Ext>{" "}
                        in kennis stel indien u ongemagtigde gebruik van u rekening vermoed.
                    </li>
                    <li>
                        Ons mag multifaktor-verifikasie, CAPTCHA-verifikasie of herverifikasie
                        van u sessie as 'n voorwaarde vir voortgesette toegang vereis.
                    </li>
                </ul>
            </Section>

            <Section n={5} title="Gebruikerinhoud en navorsingsdata">
                <p>
                    U behou alle regte op u Gebruikerinhoud. U verleen aan die Outeur 'n
                    beperkte lisensie om Gebruikerinhoud te stoor, te verwerk, oor te dra en te
                    vertoon, uitsluitlik soos nodig om die Diens te bedryf (insluitend
                    werkruimte-deling wat u inisieer). U waarborg dat u Gebruikerinhoud nie die
                    regte van enige derde party skend nie en nie persoonlike inligting bevat
                    wat u nie gemagtig is om te verwerk nie.
                </p>
            </Section>

            <Section n={6} title="Aanvaarbare gebruik — verbod op skraping en ongemagtigde toegang">
                <p>
                    Die volgende is <strong>streng verbode</strong> op of teen die Diens en
                    enige van sy domeine en subdomeine:
                </p>
                <ul className="ml-4 flex list-disc flex-col gap-1.5">
                    <li>
                        die gebruik van <strong>skrapers, webkruipers, data-oesprogramme
                        (harvesters), spiders of bots</strong> of enige ander geoutomatiseerde
                        middele om data van die Diens te bekom of te onttrek, behalwe deur
                        gedokumenteerde API's wat binne u eie gemagtigde rekening gebruik
                        word;
                    </li>
                    <li>
                        <strong>ongemagtigde netwerkpenetrasie</strong> of sekuriteitstoetsing
                        van enige aard, insluitend poortskandering, kwesbaarheidskandering,
                        fuzzing, credential stuffing, brute-krag-aanvalle,
                        diensweieringsaanvalle, onderskepping van data, of enige poging om
                        toegang te verkry tot rekeninge, data of stelsels waarvoor u nie
                        gemagtig is nie;
                    </li>
                    <li>
                        die omseiling, deaktivering of aftasting van verifikasie, CAPTCHA,
                        tempobeperking of ander tegniese beskermingsmaatreëls;
                    </li>
                    <li>
                        die massa-insameling van persoonlike inligting van ander gebruikers, of
                        enige verwerking van persoonlike inligting wat van die Diens verkry is
                        in stryd met die Wet op die Beskerming van Persoonlike Inligting.
                    </li>
                </ul>
                <p>
                    Hierdie handelinge is nie bloot kontrakbreuk nie — hulle is strafregtelike
                    misdrywe ingevolge Suid-Afrikaanse reg, in die besonder die{" "}
                    <Ext href="https://www.gov.za/documents/cybercrimes-act-19-2020-1-jun-2021-0000">
                        Wet op Kubermisdade 19 van 2020 (Cybercrimes Act)
                    </Ext>{" "}
                    (artikels 2&ndash;7 en 11&ndash;12: onregmatige toegang, onregmatige
                    onderskepping, onregmatige inmenging met data of rekenaarstelsels, en
                    verwante misdrywe), die{" "}
                    <Ext href="https://www.gov.za/documents/electronic-communications-and-transactions-act">
                        Wet op Elektroniese Kommunikasie en Transaksies 25 van 2002
                    </Ext>{" "}
                    (Hoofstuk XIII), en die{" "}
                    <Ext href="https://www.gov.za/documents/protection-personal-information-act">
                        Wet op die Beskerming van Persoonlike Inligting 4 van 2013
                    </Ext>{" "}
                    (&ldquo;POPIA&rdquo;). Kopiereg op die Diens en sy inhoud word deur die
                    Wet op Kopiereg 98 van 1978 beskerm.
                </p>
                <p>
                    Indien u van buite Suid-Afrika toegang tot die Diens verkry, kan
                    gelykwaardige wette ook op u van toepassing wees, insluitend die
                    Amerikaanse Computer Fraud and Abuse Act (18 U.S.C. § 1030), die Britse
                    Computer Misuse Act 1990, en die misdrywe ingestel kragtens die{" "}
                    <Ext href="https://www.coe.int/en/web/cybercrime/the-budapest-convention">
                        Raad van Europa se Konvensie oor Kubermisdaad (Boedapest-konvensie,
                        ETS Nr. 185)
                    </Ext>
                    .
                </p>
                <p>
                    Vermoedelike misdrywe sal by die{" "}
                    <strong>Suid-Afrikaanse Polisiediens</strong> aangemeld word — insluitend
                    sy Direktoraat vir Prioriteitsmisdaadondersoek (die Valke) — en, waar
                    persoonlike inligting betrokke is, by die{" "}
                    <Ext href="https://inforegulator.org.za/">
                        Inligtingsreguleerder (Suid-Afrika)
                    </Ext>
                    . Ons behou die reg voor om logboeke te bewaar en aan
                    wetstoepassingsowerhede beskikbaar te stel, en om benewens strafregtelike
                    klagtes ook siviele stappe te doen. Sekuriteitsnavorsers wat meen hulle
                    het 'n kwesbaarheid gevind, mag dit nie teen die Diens toets nie; meld dit
                    eerder aan by{" "}
                    <Ext href="mailto:support@mail.labnexus.africa">
                        support@mail.labnexus.africa
                    </Ext>
                    .
                </p>
            </Section>

            <Section n={7} title="Derdeparty-sagteware en erkennings">
                <p>
                    Die Diens is gebou op sagteware van ander outeurs en uitgewers —
                    insluitend FastAPI (Sebastián Ramírez), SQLAlchemy (Michael Bayer), die
                    PostgreSQL Global Development Group, React (Meta Platforms), Tailwind CSS
                    (Tailwind Labs), shadcn/ui en Radix UI, PyEnzyme en die
                    EnzymeML-spesifikasie (die EnzymeML-projek en bydraers), 3Dmol.js (Rego
                    &amp; Koes), Traefik (Traefik Labs) en Postal (Krystal Hosting) — elk
                    onder sy eie lisensie en kopiereg. 'n Saamgestelde lys wetenskaplike
                    verwysings en erkennings is beskikbaar by{" "}
                    <Link to="/refs" className="text-primary hover:underline">
                        /refs
                    </Link>
                    ; die volledige afhanklikheidslyste en lisensietekste word saam met
                    die bronkode in sy &ldquo;third-party licenses&rdquo;-gids versprei.
                </p>
                <p>
                    Enigiemand wat die Sagteware wil hergebruik, wysig of herversprei, dra die{" "}
                    <strong>uitsluitlike verantwoordelikheid</strong> om alle betrokke partye —
                    die Outeur en elke oorspronklike outeur en uitgewer — te identifiseer en in ag
                    te neem, en om aan elkeen van hul lisensies en verwysingsvereistes te
                    voldoen.
                </p>
            </Section>

            <Section n={8} title="Privaatheid en koekies">
                <p>
                    Persoonlike inligting word ooreenkomstig POPIA verwerk. Die Diens gebruik
                    slegs streng noodsaaklike koekies (sessie, toestemming, tema en
                    OAuth-status), soos beskryf in die koekiekennisgewing wat voor aanmelding
                    vertoon word. Derdeparty-OAuth-verskaffers (Google, Microsoft, ORCID) kom
                    slegs te wete dat u 'n LabNexus-rekening het; hulle ontvang niks van u
                    Gebruikerinhoud nie. Datasubjekte kan klagtes indien by die{" "}
                    <Ext href="https://inforegulator.org.za/">Inligtingsreguleerder</Ext>, en
                    kan toegangsregte uitoefen kragtens die Wet op die Bevordering van Toegang
                    tot Inligting 2 van 2000 (&ldquo;PAIA&rdquo;).
                </p>
            </Section>

            <Section n={9} title="Vrywarings">
                <p>
                    Die Diens word &ldquo;<strong>voetstoots</strong>&rdquo; en &ldquo;
                    <strong>soos beskikbaar</strong>&rdquo; verskaf, sonder waarborg van enige
                    aard, uitdruklik of geïmpliseer, insluitend geskiktheid vir 'n bepaalde
                    doel, akkuraatheid van berekeningsresultate of ononderbroke
                    beskikbaarheid. Die Diens is 'n navorsingsdatabestuursinstrument; dit is
                    nie 'n plaasvervanger vir onafhanklike wetenskaplike validering van u
                    resultate nie, en dit is nie ontwerp vir die stoor van spesiale
                    persoonlike inligting of kliniese pasiëntdata nie. LabNexus is nie
                    verantwoordelik vir volging of data-insameling deur u
                    internetdiensverskaffer, DNS-operateurs of ander netwerkinfrastruktuur
                    nie, en ook nie vir sekuriteit binne u eie netwerk nie.
                </p>
            </Section>

            <Section n={10} title="Beperking van aanspreeklikheid">
                <p>
                    Tot die maksimum mate wat regtens toegelaat word — en sonder om
                    aanspreeklikheid uit te sluit wat nie regtens uitgesluit kan word nie,
                    insluitend kragtens die Wet op Verbruikersbeskerming 68 van 2008 waar dit
                    van toepassing is — is die Outeur nie aanspreeklik vir enige indirekte,
                    toevallige, spesiale of gevolglike skade, verlies van data, verlies van
                    navorsingsuitsette of winsverlies wat uit of in verband met die Diens
                    ontstaan nie. As u ontevrede is met die Diens, is u enigste remedie om
                    die gebruik daarvan te staak.
                </p>
            </Section>

            <Section n={11} title="Opskorting en beëindiging">
                <p>
                    Ons mag u toegang onmiddellik opskort of beëindig indien u hierdie
                    Ooreenkoms verbreek — in die besonder Artikel 6 — of waar dit nodig is om
                    die Diens, sy gebruikers of hul data te beskerm. U mag te eniger tyd ophou
                    om die Diens te gebruik en die verwydering van u rekening versoek.
                    Artikels 3, 6, 7, 9, 10 en 12 bly na beëindiging van krag.
                </p>
            </Section>

            <Section n={12} title="Toepaslike reg en jurisdiksie">
                <p>
                    Hierdie Ooreenkoms word beheer deur die reg van die{" "}
                    <strong>Republiek van Suid-Afrika</strong>. Die partye onderwerp hulle aan
                    die jurisdiksie van die Suid-Afrikaanse howe ten opsigte van enige geskil
                    wat uit hierdie Ooreenkoms ontstaan, sonder om afbreuk te doen aan
                    dwingende verbruikersbeskerming wat in u woonland geld.
                </p>
            </Section>

            <Section n={13} title="Wysigings van hierdie Ooreenkoms">
                <p>
                    Ons mag hierdie Ooreenkoms van tyd tot tyd wysig. Die
                    inwerkingtredingsdatum hierbo sal bygewerk word, en wesenlike veranderinge
                    sal op die Diens aangekondig word. Voortgesette gebruik van die Diens nadat
                    'n verandering in werking getree het, geld as aanvaarding van die gewysigde
                    Ooreenkoms.
                </p>
            </Section>

            <Section n={14} title="Kontak">
                <p>
                    Vrae oor hierdie Ooreenkoms, toestemmingsversoeke rakende die Sagteware,
                    privaatheidsnavrae en kwesbaarheidsverslae:{" "}
                    <Ext href="mailto:support@mail.labnexus.africa">
                        support@mail.labnexus.africa
                    </Ext>
                    .
                </p>
            </Section>
        </Article>
    );
};

export default EulaAfrikaans;
