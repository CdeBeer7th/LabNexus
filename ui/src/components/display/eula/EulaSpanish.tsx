import { Link } from "react-router-dom";
import { Separator } from "@/components/ui/separator";
import { Article, Ext, Section } from "./shared";

const EulaSpanish = () => {
    return (
        <Article>
            <div className="text-center">
                <h2 className="mb-2 text-3xl font-bold">
                    Contrato de Licencia de Usuario Final
                </h2>
                <p className="text-muted-foreground">
                    LabNexus — labnexus.space · En vigor desde el 6 de agosto de 2026
                </p>
            </div>

            <p className="italic">
                Aviso: Esta es una traducción no oficial, proporcionada únicamente como ayuda
                a la comprensión. La única versión legalmente vinculante de este contrato es
                la versión en inglés.
            </p>

            <p>
                Este Contrato de Licencia de Usuario Final (el &laquo;<strong>Contrato</strong>&raquo;)
                es un acuerdo vinculante entre usted (&laquo;<strong>usted</strong>&raquo; o el
                &laquo;<strong>Usuario Final</strong>&raquo;) y Coenraad de Beer (el
                &laquo;<strong>Autor</strong>&raquo;, &laquo;<strong>nosotros</strong>&raquo;),
                operador del servicio de gestión de información de laboratorio LabNexus. Al
                registrar una cuenta, iniciar sesión o utilizar el Servicio de cualquier otro
                modo, usted confirma que ha leído y comprendido este Contrato y que acepta
                quedar obligado por él. Si no está de acuerdo, no debe utilizar el Servicio.
            </p>

            <Separator />

            <Section n={1} title="Definiciones">
                <ul className="ml-4 flex list-disc flex-col gap-1.5">
                    <li>
                        <strong>&laquo;Servicio&raquo;</strong> — la aplicación LabNexus
                        alojada y todos los recursos servidos desde los dominios{" "}
                        <strong>labnexus.space</strong> y <strong>labnexus.africa</strong>,
                        incluidos todos sus subdominios, API, infraestructura de correo y
                        sistemas de apoyo.
                    </li>
                    <li>
                        <strong>&laquo;Software&raquo;</strong> — el código fuente de
                        LabNexus, tal como se publica en su repositorio y se licencia por
                        separado bajo la Licencia BSD de 3 cláusulas (el archivo
                        &laquo;LICENSE&raquo; distribuido con el código fuente).
                    </li>
                    <li>
                        <strong>&laquo;Contenido del Usuario&raquo;</strong> — datos,
                        archivos, documentos (incluidos los documentos EnzymeML) y demás
                        material que usted cargue o cree en el Servicio.
                    </li>
                </ul>
            </Section>

            <Section n={2} title="Concesión de licencia de uso del Servicio">
                <p>
                    Con sujeción a este Contrato, el Autor le concede una licencia limitada,
                    personal, revocable, no exclusiva e intransferible para acceder al
                    Servicio y utilizarlo con fines lícitos de investigación, educación y
                    gestión de datos de laboratorio. No se concede ningún otro derecho. Esta
                    licencia no permite la reventa del Servicio, su prestación a terceros
                    como servicio externalizado, ni ningún uso que eluda los controles de
                    acceso o las cuotas.
                </p>
            </Section>

            <Section n={3} title="El Servicio no está cubierto por la licencia del código fuente">
                <p>
                    El código fuente del Software se publica bajo la{" "}
                    <strong>Licencia BSD de 3 cláusulas</strong>. Dicha licencia se aplica
                    únicamente al código fuente.{" "}
                    <strong>
                        El Servicio — los dominios labnexus.space y labnexus.africa, la
                        infraestructura que los sustenta y todos los datos alojados en ellos —
                        queda expresamente excluido de la licencia del código fuente
                    </strong>{" "}
                    y se rige exclusivamente por este Contrato. La Licencia BSD de 3 cláusulas
                    permite la reutilización y redistribución del código con arreglo a sus
                    condiciones (conservación del aviso de copyright y del descargo de
                    responsabilidad, y prohibición de usar el nombre del Autor con fines de
                    promoción), pero no otorga derecho alguno a acceder al Servicio alojado,
                    extraer datos de él o interferir con él, ni a utilizar el nombre o la
                    marca &laquo;LabNexus&raquo;.
                </p>
            </Section>

            <Section n={4} title="Cuentas y seguridad">
                <ul className="ml-4 flex list-disc flex-col gap-1.5">
                    <li>
                        Debe proporcionar información de registro veraz y mantener la
                        confidencialidad de sus credenciales. Usted es responsable de toda la
                        actividad realizada con su cuenta.
                    </li>
                    <li>
                        Debe notificarnos sin demora indebida en{" "}
                        <Ext href="mailto:support@mail.labnexus.africa">
                            support@mail.labnexus.africa
                        </Ext>{" "}
                        si sospecha de un uso no autorizado de su cuenta.
                    </li>
                    <li>
                        Podemos exigir autenticación multifactor, verificación CAPTCHA o la
                        reverificación de su sesión como condición para el acceso continuado.
                    </li>
                </ul>
            </Section>

            <Section n={5} title="Contenido del Usuario y datos de investigación">
                <p>
                    Usted conserva todos los derechos sobre su Contenido del Usuario. Concede
                    al Autor una licencia limitada para almacenar, procesar, transmitir y
                    mostrar el Contenido del Usuario únicamente en la medida necesaria para
                    operar el Servicio (incluido el uso compartido de espacios de trabajo que
                    usted inicie). Usted garantiza que su Contenido del Usuario no infringe
                    los derechos de terceros y no contiene información personal que usted no
                    esté autorizado a tratar.
                </p>
            </Section>

            <Section n={6} title="Uso aceptable — prohibición del scraping y del acceso no autorizado">
                <p>
                    Queda <strong>estrictamente prohibido</strong> en el Servicio, o contra
                    él y cualquiera de sus dominios y subdominios, lo siguiente:
                </p>
                <ul className="ml-4 flex list-disc flex-col gap-1.5">
                    <li>
                        operar <strong>scrapers, rastreadores, recolectores, arañas,
                        bots</strong> o cualquier otro medio automatizado de acceso o
                        extracción de datos del Servicio, salvo a través de las API
                        documentadas utilizadas dentro de su propia cuenta autorizada;
                    </li>
                    <li>
                        la <strong>penetración de red no autorizada</strong> o cualquier tipo
                        de prueba de seguridad, incluidos el escaneo de puertos, el escaneo de
                        vulnerabilidades, el fuzzing, el credential stuffing, los ataques de
                        fuerza bruta, los ataques de denegación de servicio, la interceptación
                        de datos o cualquier intento de acceder a cuentas, datos o sistemas
                        para los que no esté autorizado;
                    </li>
                    <li>
                        eludir, desactivar o sondear la autenticación, el CAPTCHA, la
                        limitación de tasa u otras medidas técnicas de protección;
                    </li>
                    <li>
                        la recolección masiva de información personal de otros usuarios, o
                        cualquier tratamiento de información personal obtenida del Servicio
                        contrario a la Protection of Personal Information Act.
                    </li>
                </ul>
                <p>
                    Estos actos no son meros incumplimientos contractuales: constituyen
                    delitos según el derecho sudafricano, en particular la{" "}
                    <Ext href="https://www.gov.za/documents/cybercrimes-act-19-2020-1-jun-2021-0000">
                        Cybercrimes Act 19 of 2020 (Ley de Ciberdelitos)
                    </Ext>{" "}
                    (artículos 2&ndash;7 y 11&ndash;12: acceso ilícito, interceptación
                    ilícita, interferencia ilícita con datos o sistemas informáticos y delitos
                    conexos), la{" "}
                    <Ext href="https://www.gov.za/documents/electronic-communications-and-transactions-act">
                        Electronic Communications and Transactions Act 25 of 2002
                    </Ext>{" "}
                    (Capítulo XIII) y la{" "}
                    <Ext href="https://www.gov.za/documents/protection-personal-information-act">
                        Protection of Personal Information Act 4 of 2013
                    </Ext>{" "}
                    (&laquo;POPIA&raquo;). Los derechos de autor sobre el Servicio y su
                    contenido están protegidos por la Copyright Act 98 of 1978.
                </p>
                <p>
                    Si accede al Servicio desde fuera de Sudáfrica, también pueden aplicársele
                    leyes equivalentes, incluidas la Computer Fraud and Abuse Act de EE. UU.
                    (18 U.S.C. § 1030), la Computer Misuse Act 1990 del Reino Unido y los
                    delitos establecidos en el{" "}
                    <Ext href="https://www.coe.int/en/web/cybercrime/the-budapest-convention">
                        Convenio del Consejo de Europa sobre la Ciberdelincuencia (Convenio de
                        Budapest, ETS n.º 185)
                    </Ext>
                    .
                </p>
                <p>
                    Los presuntos delitos se denunciarán al{" "}
                    <strong>Servicio de Policía de Sudáfrica</strong>, incluida su Dirección
                    de Investigación de Delitos Prioritarios, y — cuando esté implicada
                    información personal — al{" "}
                    <Ext href="https://inforegulator.org.za/">
                        Information Regulator (Sudáfrica)
                    </Ext>
                    . Nos reservamos el derecho de conservar registros y facilitarlos a las
                    autoridades, así como de ejercer acciones civiles además de las denuncias
                    penales. Los investigadores de seguridad que crean haber encontrado una
                    vulnerabilidad no deben probarla contra el Servicio; en su lugar, deben
                    comunicarla a{" "}
                    <Ext href="mailto:support@mail.labnexus.africa">
                        support@mail.labnexus.africa
                    </Ext>
                    .
                </p>
            </Section>

            <Section n={7} title="Software de terceros y atribuciones">
                <p>
                    El Servicio se basa en software desarrollado por otros autores y editores
                    — incluidos FastAPI (Sebastián Ramírez), SQLAlchemy (Michael Bayer), el
                    PostgreSQL Global Development Group, React (Meta Platforms), Tailwind CSS
                    (Tailwind Labs), shadcn/ui y Radix UI, PyEnzyme y la especificación
                    EnzymeML (el proyecto EnzymeML y sus colaboradores), 3Dmol.js (Rego
                    &amp; Koes), Traefik (Traefik Labs) y Postal (Krystal Hosting) — cada uno
                    bajo su propia licencia y copyright. Hay una lista seleccionada de citas
                    científicas y créditos disponible en{" "}
                    <Link to="/refs" className="text-primary hover:underline">
                        /refs
                    </Link>
                    ; los inventarios completos de dependencias y los textos de las licencias
                    se distribuyen con el código fuente en su directorio &laquo;third-party
                    licenses&raquo;.
                </p>
                <p>
                    Quien desee reutilizar, modificar o redistribuir el Software asume la{" "}
                    <strong>responsabilidad exclusiva</strong> de identificar y tener en
                    cuenta a todas las partes afectadas — el Autor y cada autor y editor
                    original — y de cumplir con cada una de sus licencias y requisitos de
                    citación.
                </p>
            </Section>

            <Section n={8} title="Privacidad y cookies">
                <p>
                    La información personal se trata de conformidad con la POPIA. El Servicio
                    utiliza únicamente cookies estrictamente necesarias (sesión,
                    consentimiento, tema y estado de OAuth), tal como se describe en el aviso
                    de cookies mostrado antes de iniciar sesión. Los proveedores de OAuth de
                    terceros (Google, Microsoft, ORCID) solo saben que usted posee una cuenta
                    de LabNexus; no reciben nada de su Contenido del Usuario. Los interesados
                    pueden presentar reclamaciones ante el{" "}
                    <Ext href="https://inforegulator.org.za/">Information Regulator</Ext> y
                    ejercer derechos de acceso en virtud de la Promotion of Access to
                    Information Act 2 of 2000 (&laquo;PAIA&raquo;).
                </p>
            </Section>

            <Section n={9} title="Exenciones de responsabilidad">
                <p>
                    El Servicio se presta &laquo;<strong>tal cual</strong>&raquo; y &laquo;
                    <strong>según disponibilidad</strong>&raquo;, sin garantía de ningún tipo,
                    expresa o implícita, incluidas la idoneidad para un fin determinado, la
                    exactitud de los resultados computacionales o la disponibilidad
                    ininterrumpida. El Servicio es una herramienta de gestión de datos de
                    investigación; no sustituye la validación científica independiente de sus
                    resultados y no está diseñado para almacenar información personal
                    especial ni datos clínicos de pacientes. LabNexus no es responsable del
                    rastreo o la recopilación de datos por parte de su proveedor de acceso a
                    Internet, los operadores de DNS u otra infraestructura de red, ni de la
                    seguridad dentro de su propia red.
                </p>
            </Section>

            <Section n={10} title="Limitación de responsabilidad">
                <p>
                    En la máxima medida permitida por la ley — y sin excluir la
                    responsabilidad que no pueda excluirse legalmente, incluida la derivada de
                    la Consumer Protection Act 68 of 2008 cuando sea aplicable — el Autor no
                    será responsable de ningún daño indirecto, incidental, especial o
                    consecuente, pérdida de datos, pérdida de resultados de investigación o
                    lucro cesante que surja del Servicio o en relación con él. Su único
                    remedio en caso de insatisfacción con el Servicio es dejar de utilizarlo.
                </p>
            </Section>

            <Section n={11} title="Suspensión y terminación">
                <p>
                    Podemos suspender o terminar su acceso de inmediato si incumple este
                    Contrato — en particular la cláusula 6 — o cuando sea necesario para
                    proteger el Servicio, a sus usuarios o sus datos. Usted puede dejar de
                    utilizar el Servicio y solicitar la eliminación de su cuenta en cualquier
                    momento. Las cláusulas 3, 6, 7, 9, 10 y 12 subsisten tras la terminación.
                </p>
            </Section>

            <Section n={12} title="Ley aplicable y jurisdicción">
                <p>
                    Este Contrato se rige por las leyes de la{" "}
                    <strong>República de Sudáfrica</strong>. Las partes se someten a la
                    jurisdicción de los tribunales sudafricanos para cualquier controversia
                    derivada de este Contrato, sin perjuicio de las protecciones imperativas
                    del consumidor de su lugar de residencia.
                </p>
            </Section>

            <Section n={13} title="Modificaciones de este Contrato">
                <p>
                    Podemos modificar este Contrato ocasionalmente. La fecha de entrada en
                    vigor indicada arriba se actualizará y los cambios sustanciales se
                    anunciarán en el Servicio. El uso continuado del Servicio después de que
                    un cambio entre en vigor constituye la aceptación del Contrato modificado.
                </p>
            </Section>

            <Section n={14} title="Contacto">
                <p>
                    Preguntas sobre este Contrato, solicitudes de permiso relativas al
                    Software, consultas de privacidad e informes de vulnerabilidades:{" "}
                    <Ext href="mailto:support@mail.labnexus.africa">
                        support@mail.labnexus.africa
                    </Ext>
                    .
                </p>
            </Section>
        </Article>
    );
};

export default EulaSpanish;
